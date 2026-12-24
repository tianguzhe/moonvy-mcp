import { z } from "zod";

import { FOLDER_READ_LIMITS } from "../constants";
import { toErrorMessage } from "../errors";
import { takeWithinBudget } from "./budget";
import { loadDesign } from "./load";
import { taskControl, tool } from "./response";
import {
  designUrlSchema,
  includeHiddenSchema,
  LARGE_RESULT_META,
  listingLimitSchema,
  maxApiPagesSchema,
  maxCharsSchema,
  maxNodesSchema,
} from "./schemas";
import type { ToolModule } from "./types";

const concurrencySchema = z
  .number()
  .int()
  .min(1)
  .max(FOLDER_READ_LIMITS.hardConcurrency)
  .default(FOLDER_READ_LIMITS.defaultConcurrency)
  .describe(`Concurrent design loads (default ${FOLDER_READ_LIMITS.defaultConcurrency}).`);

const maxTotalNodesSchema = z
  .number()
  .int()
  .min(1)
  .max(FOLDER_READ_LIMITS.hardMaxTotalNodes)
  .default(FOLDER_READ_LIMITS.defaultMaxTotalNodes)
  .describe(
    `Maximum layers returned across the folder (default ${FOLDER_READ_LIMITS.defaultMaxTotalNodes}).`,
  );

/** 每个文件条目中 `nodeCount`、`truncated`、`truncatedBy`、`layers` 等固定字段的长度，按最长的 `truncatedBy` 预留。 */
const ENTRY_OVERHEAD_CHARS = 85;
/** 汇总字段的长度，含来源链接。 */
const SUMMARY_CHARS = 600;

const DESIGN_TYPES = new Set(["design", "file", "page", "document"]);

interface FolderFileResult {
  id: string;
  name: string;
  url: string;
  nodeCount?: number;
  truncated?: boolean;
  truncatedBy?: "maxChars" | "maxTotalNodes" | "maxNodesPerFile";
  layers?: unknown[];
  error?: string;
}

/** 文件夹下的设计文件，限制并发读取并保持目录顺序。 */
export const registerFolderTools: ToolModule = (server, context) => {
  server.registerTool(
    "moonvy_get_folder_layers",
    {
      title: "Read all Moonvy folder layers",
      description:
        "Read every design file below a Moonvy project or directory and return its flat layer index. Loads are concurrent but bounded, errors are isolated per file, and maxTotalNodes and maxChars protect the response size.",
      inputSchema: {
        url: designUrlSchema,
        limit: listingLimitSchema,
        maxApiPages: maxApiPagesSchema,
        maxNodesPerFile: maxNodesSchema,
        maxTotalNodes: maxTotalNodesSchema,
        concurrency: concurrencySchema,
        includeHidden: includeHiddenSchema,
        maxChars: maxCharsSchema,
      },
      annotations: { readOnlyHint: true, idempotentHint: true },
      _meta: LARGE_RESULT_META,
    },
    tool(
      async (
        {
          url,
          limit,
          maxApiPages,
          maxNodesPerFile,
          maxTotalNodes,
          concurrency,
          includeHidden,
          maxChars,
        },
        extra,
      ) => {
        const { signal, onProgress } = taskControl(extra);
        const startedAt = Date.now();
        const listing = await context.client.listProjectNodes(url, { limit, maxApiPages });
        const files = listing.nodes.filter((node) => DESIGN_TYPES.has(node.type.toLowerCase()));
        const results: FolderFileResult[] = new Array(files.length);
        let cursor = 0;
        let finished = 0;
        let remaining = maxTotalNodes;
        // 每个文件无论是否读取都会占一个条目，需先从预算中扣除，剩余部分才用于图层。
        const entryChars = files.reduce(
          (total, { id, name, url: fileUrl }) =>
            total + JSON.stringify({ id, name, url: fileUrl }).length + ENTRY_OVERHEAD_CHARS,
          SUMMARY_CHARS,
        );
        let remainingChars = Math.max(1, maxChars - entryChars);
        let budgetExhausted = false;
        let budgetExhaustedBy: "maxChars" | "maxTotalNodes" | undefined;

        const readNext = async (): Promise<void> => {
          for (let isFirst = true; ; isFirst = false) {
            // 循环体有多处 `continue`，因此在取下一个文件时才记上一个已完成。
            if (!isFirst) {
              finished += 1;
              onProgress?.(finished, files.length);
            }
            signal?.throwIfAborted();
            const index = cursor;
            cursor += 1;
            const file = files[index];
            if (!file) return;
            const skipForBudget = (reason: "maxChars" | "maxTotalNodes"): void => {
              budgetExhausted = true;
              budgetExhaustedBy ??= reason;
              results[index] = {
                id: file.id,
                name: file.name,
                url: file.url,
                nodeCount: 0,
                truncated: true,
                truncatedBy: reason,
                layers: [],
              };
            };
            // 额度用完后不再下载，避免无用的网络请求。
            if (remaining <= 0) {
              skipForBudget("maxTotalNodes");
              continue;
            }
            try {
              const { reader } = await loadDesign(context, file.url);
              // 等待下载期间，其他并发任务可能已用完额度。
              if (remaining <= 0) {
                skipForBudget("maxTotalNodes");
                continue;
              }
              const nodeBudget = Math.min(maxNodesPerFile, remaining);
              const flat = reader.flatten({
                maxNodes: nodeBudget,
                includeHidden,
              });
              const { items: layers, chars } = takeWithinBudget(
                flat.nodes.slice(0, remaining),
                remainingChars,
              );
              let truncatedBy: FolderFileResult["truncatedBy"];
              if (flat.truncated) {
                truncatedBy = maxNodesPerFile <= remaining ? "maxNodesPerFile" : "maxTotalNodes";
              }
              if (layers.length < flat.nodes.length) truncatedBy = "maxChars";
              remaining -= layers.length;
              remainingChars -= chars;
              // 字符预算用完后其余文件同样不再读取。
              if (remainingChars <= 0 || layers.length < flat.nodes.length) {
                remaining = 0;
                budgetExhaustedBy = "maxChars";
              }
              if (remaining <= 0 && !budgetExhaustedBy) budgetExhaustedBy = "maxTotalNodes";
              if (remaining <= 0) budgetExhausted = true;
              results[index] = {
                id: file.id,
                name: file.name,
                url: file.url,
                nodeCount: layers.length,
                truncated: Boolean(truncatedBy),
                ...(truncatedBy ? { truncatedBy } : {}),
                layers,
              };
            } catch (error) {
              results[index] = {
                id: file.id,
                name: file.name,
                url: file.url,
                error: toErrorMessage(error),
              };
            }
          }
        };

        await Promise.all(
          Array.from({ length: Math.min(concurrency, files.length) }, () => readNext()),
        );

        const totalNodes = results.reduce(
          (total, result) => total + (result.layers?.length ?? 0),
          0,
        );
        const truncated =
          listing.truncated || budgetExhausted || results.some((result) => result.truncated);

        // 因额度用完而未读取的文件；本身没有图层的设计稿仍算读取成功。
        const skipped = results.filter((result) => result.truncated && result.nodeCount === 0);
        const failed = results.filter((result) => result.error !== undefined);

        return {
          source: context.client.parseUrl(url),
          files: results,
          totalFiles: files.length,
          succeeded: results.length - failed.length - skipped.length,
          failed: failed.length,
          totalNodes,
          truncated,
          apiPages: listing.apiPages,
          concurrency,
          maxChars,
          maxTotalNodes,
          loadedFiles: results.filter((result) => result.layers && result.layers.length > 0).length,
          skippedFiles: skipped.length,
          truncatedFiles: results.filter((result) => result.truncated).length,
          budgetExhaustedBy,
          durationMs: Date.now() - startedAt,
        };
      },
    ),
  );
};
