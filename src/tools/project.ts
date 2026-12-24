import { z } from "zod";

import { auditDesign, type DesignAudit } from "../core/audit";
import { toErrorMessage } from "../errors";
import { DOWNLOAD_CONCURRENCY, mapConcurrent } from "../utils/concurrency";
import { trimLists } from "./budget";
import { loadDesign } from "./load";
import { tool } from "./response";
import {
  designUrlSchema,
  listingLimitSchema,
  maxApiPagesSchema,
  maxCharsSchema,
  platformSchema,
} from "./schemas";
import type { ToolModule } from "./types";

/** 为每个设计稿的 `omittedItems` 预留的长度。 */
const OMITTED_CHARS = 200;

/** `moonvy_parse_url`、`moonvy_list_pages`：项目导航。 */
export const registerProjectTools: ToolModule = (server, context) => {
  const { client } = context;
  server.registerTool(
    "moonvy_audit_project",
    {
      title: "Audit Moonvy project designs",
      description:
        "Run one bounded audit over a design file, folder or project URL. Returns files, frame sizes and orientation, units, duplicate names, out-of-bounds layers, text overflow risks, missing assets with source/slice/snapshot status, available slices and cache context. truncated is true when files, layers or designs were left out; omittedItems counts shortened lists and omittedDesigns whole designs dropped by maxChars: audit those files one at a time. A project or folder URL is scanned through moonvy_list_pages.",
      inputSchema: {
        url: designUrlSchema,
        limit: listingLimitSchema,
        maxApiPages: maxApiPagesSchema,
        maxFiles: z.number().int().min(1).max(50).default(20),
        platform: platformSchema,
        maxChars: maxCharsSchema,
      },
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    tool(async ({ url, limit, maxApiPages, maxFiles, platform, maxChars }) => {
      const ids = client.parseUrl(url);
      const directFile = ids.fileId ? [{ id: ids.fileId, name: "", type: "design", url }] : [];
      const listed = ids.fileId ? null : await client.listProjectNodes(url, { limit, maxApiPages });
      const candidates = (listed?.nodes ?? directFile).filter(
        (file) => /design|file|sketch/i.test(file.type) || ids.fileId,
      );
      const files = candidates
        .slice(0, maxFiles)
        .map((file) => ({ id: file.id, name: file.name, type: file.type, url: file.url ?? url }));
      const results = await mapConcurrent(
        files,
        DOWNLOAD_CONCURRENCY,
        async (file): Promise<DesignAudit | { id: string; reason: string }> => {
          try {
            const loaded = await loadDesign(context, ids.fileId ? url : file.url, platform);
            return auditDesign(loaded.design, loaded.reader, platform ?? context.defaultPlatform);
          } catch (error) {
            return { id: file.id, reason: toErrorMessage(error) };
          }
        },
      );
      const audits = results.filter((result) => "summary" in result);
      const skipped = results.filter((result) => "reason" in result);
      const summary = {
        url,
        files: files.map(({ id, name, type }) => ({ id, name, type })),
        totalFiles: candidates.length,
        scanned: audits.length,
        skipped,
        cache: client.getCacheStats(),
      };
      // 额度在剩余设计稿间平分，内容少的设计稿用不完的部分留给后面。
      let remaining = maxChars - JSON.stringify(summary).length - OMITTED_CHARS;
      const designs: object[] = [];
      for (const [index, audit] of audits.entries()) {
        const share = remaining / (audits.length - index) - OMITTED_CHARS;
        const { value, omitted } = trimLists(audit, share);
        const entry = Object.keys(omitted).length > 0 ? { ...value, omittedItems: omitted } : value;
        const size = JSON.stringify(entry).length + 1;
        if (designs.length > 0 && size > remaining) break;
        designs.push(entry);
        remaining -= size;
      }
      const omittedDesigns = audits.length - designs.length;
      return {
        ...summary,
        truncated:
          listed?.truncated === true ||
          candidates.length > files.length ||
          audits.some((audit) => audit.summary.truncated) ||
          omittedDesigns > 0,
        ...(omittedDesigns > 0 ? { omittedDesigns } : {}),
        designs,
      };
    }),
  );

  server.registerTool(
    "moonvy_parse_url",
    {
      title: "Parse Moonvy URL",
      description:
        "Validate a Moonvy URL and return its project, directory and file IDs. Does not require authentication.",
      inputSchema: { url: designUrlSchema },
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    tool(async ({ url }) => client.parseUrl(url)),
  );

  server.registerTool(
    "moonvy_list_pages",
    {
      title: "List Moonvy project pages",
      description:
        "List folders and design files below a Moonvy project or directory URL. Call this first when only a project URL is known, then pick a design file URL for the other tools.",
      inputSchema: {
        url: designUrlSchema,
        limit: listingLimitSchema,
        maxApiPages: maxApiPagesSchema,
      },
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    tool(async ({ url, limit, maxApiPages }) =>
      client.listProjectNodes(url, { limit, maxApiPages }),
    ),
  );
};
