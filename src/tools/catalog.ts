import { z } from "zod";

import { TRAVERSAL_LIMITS } from "../constants";
import { searchCatalog, syncCatalog } from "../core/catalog";
import { compactTree } from "../core/genome/compact";
import { recordMissingImages } from "../core/missingImages";
import { MoonvyError } from "../errors";
import { loadDesign } from "./load";
import { tool } from "./response";
import {
  designUrlSchema,
  detailSchema,
  frameIdSchema,
  listingLimitSchema,
  maxApiPagesSchema,
  platformSchema,
  scopeNodeIdSchema,
} from "./schemas";
import type { ToolModule } from "./types";

const workspaceDirSchema = z
  .string()
  .min(1)
  .describe("Absolute path of the app project root; index lives in <workspaceDir>/.moonvy-mcp/.");

/** 项目索引工具：sync / search / get_tree_by_name。 */
export const registerCatalogTools: ToolModule = (server, context) => {
  server.registerTool(
    "moonvy_sync_project",
    {
      title: "Sync Moonvy project index",
      description:
        "Scan a Moonvy project and write a design index to <workspaceDir>/.moonvy-mcp/catalog.json (whitelisted fields only, no credentials). Preserves user aliases/tags on re-sync and never overwrites aliases.json. When the listing is truncated, previously indexed designs that were not reached are kept (retained).",
      inputSchema: {
        projectUrl: designUrlSchema,
        workspaceDir: workspaceDirSchema,
        types: z
          .array(z.string())
          .default(["design"])
          .describe('Node types to index (default ["design"]).'),
        limit: listingLimitSchema,
        maxApiPages: maxApiPagesSchema,
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    },
    tool(async ({ projectUrl, workspaceDir, types, limit, maxApiPages }) => {
      const listing = await context.client.listProjectNodes(projectUrl, { limit, maxApiPages });
      const result = await syncCatalog(workspaceDir, projectUrl, listing.nodes, types, {
        truncated: listing.truncated,
      });
      return { ...result, scanned: listing.nodes.length, truncated: listing.truncated };
    }),
  );

  server.registerTool(
    "moonvy_search_designs",
    {
      title: "Search indexed Moonvy designs",
      description:
        "Search the local .moonvy-mcp catalog by design name, alias (code file path mapping) or tag. Offline; run moonvy_sync_project first.",
      inputSchema: {
        query: z
          .string()
          .min(1)
          .describe("Design name, alias or keyword, e.g. 首页 or pages/index/index.vue."),
        workspaceDir: workspaceDirSchema,
        limit: z.number().int().min(1).max(100).default(20),
      },
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    tool(async ({ query, workspaceDir, limit }) => ({
      query,
      matches: await searchCatalog(workspaceDir, query, limit),
    })),
  );

  server.registerTool(
    "moonvy_get_tree_by_name",
    {
      title: "Get Moonvy layer tree by design name",
      description:
        "Resolve a design by name/alias from the local catalog and return its styled layer tree. Returns not_found or ambiguous candidates instead of guessing.",
      inputSchema: {
        name: z.string().min(1).describe("Design name or alias from the catalog."),
        workspaceDir: workspaceDirSchema,
        frameId: frameIdSchema,
        nodeId: scopeNodeIdSchema,
        withStyle: z.boolean().default(true),
        detail: detailSchema,
        platform: platformSchema,
        maxDepth: z.number().int().min(0).max(TRAVERSAL_LIMITS.hardMaxDepth).default(8),
        maxNodes: z.number().int().min(1).max(TRAVERSAL_LIMITS.hardMaxNodes).default(2_000),
      },
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    tool(
      async ({
        name,
        workspaceDir,
        frameId,
        nodeId,
        withStyle,
        detail,
        platform,
        maxDepth,
        maxNodes,
      }) => {
        const matches = await searchCatalog(workspaceDir, name, 20);
        const top = matches[0];
        if (!top) return { status: "not_found", name, candidates: [] };
        const tied = matches.filter((match) => match.score === top.score);
        if (tied.length > 1) {
          return {
            status: "ambiguous",
            name,
            candidates: tied.map((match) => ({
              id: match.id,
              name: match.name,
              url: match.url,
              score: match.score,
            })),
          };
        }
        if (!top.url) throw new MoonvyError("NOT_FOUND", `Catalog entry ${top.name} has no URL.`);
        const { reader } = await loadDesign(context, top.url, platform);
        const tree = reader.buildTree({
          frameId,
          nodeId,
          withStyle,
          maxDepth,
          maxNodes,
          collapseSlices: detail === "compact",
        });
        return {
          status: "ok",
          design: { id: top.id, name: top.name, url: top.url },
          ...(detail === "full" ? tree : compactTree(tree)),
        };
      },
    ),
  );

  server.registerTool(
    "moonvy_record_missing_images",
    {
      title: "Record Moonvy images without a source file",
      description:
        "Record every picture (image:unknown) and vector icon that was not marked as a slice in <workspaceDir>/.moonvy-mcp/missing-images.json, so the UI designer can supply them. Icons are detected by layer name; pass nodeIds for any the detection missed. Never substitute a lookalike. Re-running replaces this design's entry and removes it once every picture is available.",
      inputSchema: {
        url: designUrlSchema,
        workspaceDir: workspaceDirSchema,
        nodeIds: z
          .array(z.string().min(1))
          .optional()
          .describe(
            "Extra layer IDs whose artwork is missing but was not detected automatically. Kept on re-runs until the layer becomes a slice.",
          ),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    },
    tool(async ({ url, workspaceDir, nodeIds }) => {
      const { design, reader } = await loadDesign(context, url);
      return recordMissingImages(workspaceDir, design, reader, nodeIds);
    }),
  );
};
