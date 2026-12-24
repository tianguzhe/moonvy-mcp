import { z } from "zod";

import { auditDesign } from "../core/audit";
import { loadDesign } from "./load";
import { tool } from "./response";
import { designUrlSchema, listingLimitSchema, maxApiPagesSchema, platformSchema } from "./schemas";
import type { ToolModule } from "./types";

/** `moonvy_parse_url`、`moonvy_list_pages`：项目导航。 */
export const registerProjectTools: ToolModule = (server, context) => {
  const { client } = context;
  server.registerTool(
    "moonvy_audit_project",
    {
      title: "Audit Moonvy project designs",
      description:
        "Run one bounded audit over a design file, folder or project URL. Returns files, frame sizes and orientation, units, duplicate names, out-of-bounds layers, text overflow risks, missing assets with source/slice/snapshot status, available slices and cache context. A project or folder URL is scanned through moonvy_list_pages.",
      inputSchema: {
        url: designUrlSchema,
        limit: listingLimitSchema,
        maxApiPages: maxApiPagesSchema,
        maxFiles: z.number().int().min(1).max(50).default(20),
        platform: platformSchema,
      },
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    tool(async ({ url, limit, maxApiPages, maxFiles, platform }) => {
      const ids = client.parseUrl(url);
      const directFile = ids.fileId ? [{ id: ids.fileId, name: "", type: "design", url }] : [];
      const listed = ids.fileId ? null : await client.listProjectNodes(url, { limit, maxApiPages });
      const candidates = (listed?.nodes ?? directFile).filter(
        (file) => /design|file|sketch/i.test(file.type) || ids.fileId,
      );
      const files = candidates
        .slice(0, maxFiles)
        .map((file) => ({ id: file.id, name: file.name, type: file.type, url: file.url ?? url }));
      const audits = [];
      const skipped: { id: string; reason: string }[] = [];
      for (const file of files) {
        const fileUrl = ids.fileId ? url : file.url;
        try {
          const loaded = await loadDesign(context, fileUrl, platform);
          audits.push(
            auditDesign(loaded.design, loaded.reader, platform ?? context.defaultPlatform, files),
          );
        } catch (error) {
          skipped.push({
            id: file.id,
            reason: error instanceof Error ? error.message : String(error),
          });
        }
      }
      return {
        url,
        scanned: audits.length,
        skipped,
        truncated: Boolean(listed?.truncated),
        designs: audits,
        cache: client.getCacheStats(),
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
