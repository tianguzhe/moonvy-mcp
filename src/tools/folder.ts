import { z } from "zod";

import { FOLDER_READ_LIMITS } from "../constants";
import { toErrorMessage } from "../errors";
import { loadDesign } from "./load";
import { tool } from "./response";
import {
  designUrlSchema,
  includeHiddenSchema,
  listingLimitSchema,
  maxApiPagesSchema,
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

const DESIGN_TYPES = new Set(["design", "file", "page", "document"]);

interface FolderFileResult {
  id: string;
  name: string;
  url: string;
  nodeCount?: number;
  truncated?: boolean;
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
        "Read every design file below a Moonvy project or directory and return its flat layer index. Loads are concurrent but bounded, errors are isolated per file, and maxTotalNodes protects the response size.",
      inputSchema: {
        url: designUrlSchema,
        limit: listingLimitSchema,
        maxApiPages: maxApiPagesSchema,
        maxNodesPerFile: maxNodesSchema,
        maxTotalNodes: maxTotalNodesSchema,
        concurrency: concurrencySchema,
        includeHidden: includeHiddenSchema,
      },
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    tool(
      async ({
        url,
        limit,
        maxApiPages,
        maxNodesPerFile,
        maxTotalNodes,
        concurrency,
        includeHidden,
      }) => {
        const startedAt = Date.now();
        const listing = await context.client.listProjectNodes(url, { limit, maxApiPages });
        const files = listing.nodes.filter((node) => DESIGN_TYPES.has(node.type.toLowerCase()));
        const results: FolderFileResult[] = new Array(files.length);
        let cursor = 0;
        let remaining = maxTotalNodes;
        let budgetExhausted = false;

        const readNext = async (): Promise<void> => {
          for (;;) {
            const index = cursor;
            cursor += 1;
            const file = files[index];
            if (!file) return;
            const skipForBudget = (): void => {
              budgetExhausted = true;
              results[index] = {
                id: file.id,
                name: file.name,
                url: file.url,
                nodeCount: 0,
                truncated: true,
                layers: [],
              };
            };
            // 额度用完后不再下载，避免无用的网络请求。
            if (remaining <= 0) {
              skipForBudget();
              continue;
            }
            try {
              const { reader } = await loadDesign(context, file.url);
              // 等待下载期间，其他并发任务可能已用完额度。
              if (remaining <= 0) {
                skipForBudget();
                continue;
              }
              const flat = reader.flatten({
                maxNodes: Math.min(maxNodesPerFile, remaining),
                includeHidden,
              });
              const layers = flat.nodes.slice(0, remaining);
              remaining -= layers.length;
              if (remaining <= 0) budgetExhausted = true;
              results[index] = {
                id: file.id,
                name: file.name,
                url: file.url,
                nodeCount: layers.length,
                truncated: flat.truncated || layers.length < flat.nodes.length,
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

        return {
          source: context.client.parseUrl(url),
          files: results,
          totalFiles: files.length,
          succeeded: results.filter((result) => !result.error).length,
          failed: results.filter((result) => Boolean(result.error)).length,
          totalNodes,
          truncated,
          apiPages: listing.apiPages,
          concurrency,
          durationMs: Date.now() - startedAt,
        };
      },
    ),
  );
};
