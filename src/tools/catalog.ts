import { z } from "zod";

import { TRAVERSAL_LIMITS } from "../constants";
import { orientationOf } from "../core/audit";
import { searchCatalog, syncCatalog, type CatalogMatch } from "../core/catalog";
import { diffDesign } from "../core/diff";
import { recordMissingImages } from "../core/missingImages";
import { MoonvyError, toErrorMessage } from "../errors";
import { DOWNLOAD_CONCURRENCY, mapConcurrent } from "../utils/concurrency";
import { loadDesign, loadFolderName } from "./load";
import { mappedComponents } from "./missing";
import { serialize, textTool, tool } from "./response";
import {
  designUrlSchema,
  detailSchema,
  formatSchema,
  frameIdSchema,
  LARGE_RESULT_META,
  listingLimitSchema,
  maxApiPagesSchema,
  maxCharsSchema,
  platformSchema,
  scopeNodeIdSchema,
  workspaceDirSchema,
} from "./schemas";
import { renderDesignTree } from "./tree";
import type { ToolContext, ToolModule } from "./types";

/** 列出供模型挑选的候选。只有同名的设计稿才读取画板尺寸，其余凭名称即可区分，不必下载。 */
const describeCandidates = (
  context: ToolContext,
  matches: readonly CatalogMatch[],
): Promise<object[]> =>
  mapConcurrent(matches, DOWNLOAD_CONCURRENCY, async (match) => {
    const { id, name, url, score, folder, updatedAt } = match;
    const candidate = { id, name, url, score, folder, updatedAt };
    if (matches.filter((other) => other.name === name).length < 2) return candidate;
    try {
      const { design, reader } = await loadDesign(context, url);
      const { frames, frameCount } = reader.extractDesignMeta(design.node);
      const [frame] = frames;
      if (!frame) return { ...candidate, frameCount };
      const { width, height } = frame;
      return { ...candidate, frameCount, width, height, orientation: orientationOf(frame) };
    } catch (error) {
      // 尺寸只是辅助信息，读取失败不应让其他候选也无法返回。
      return { ...candidate, sizeError: toErrorMessage(error) };
    }
  });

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
        "Resolve a design by name/alias from the local catalog and return its styled layer tree, with missingImagesError when artwork has no source. Returns not_found, or ambiguous with candidates when several designs match or the name only matches partially; call again with the exact name or ID of a candidate. Candidates sharing a name also carry folder, updatedAt, width, height and orientation; if that does not settle it, compare them with moonvy_get_screenshot or ask the user.",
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
        format: formatSchema,
        maxChars: maxCharsSchema,
      },
      annotations: { readOnlyHint: true, idempotentHint: true },
      _meta: LARGE_RESULT_META,
    },
    textTool(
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
        format,
        maxChars,
      }) => {
        const matches = await searchCatalog(workspaceDir, name, 20);
        const top = matches[0];
        if (!top) return serialize({ status: "not_found", name, candidates: [] });
        const tied = matches.filter((match) => match.score === top.score);
        // 只有部分匹配时，即使仅一个候选也可能是另一张稿（搜「首页」命中「首页弹窗」）。
        if (tied.length > 1 || top.matchedBy === "contains") {
          return serialize({
            status: "ambiguous",
            name,
            candidates: await describeCandidates(context, tied),
          });
        }
        if (!top.url) throw new MoonvyError("NOT_FOUND", `Catalog entry ${top.name} has no URL.`);
        return renderDesignTree(
          context,
          await loadDesign(context, top.url, platform),
          { frameId, nodeId, withStyle, maxDepth, maxNodes },
          { detail, format, maxChars, workspaceDir },
          { status: "ok", design: { id: top.id, name: top.name, url: top.url } },
        );
      },
    ),
  );

  server.registerTool(
    "moonvy_record_missing_images",
    {
      title: "Record Moonvy images without a source file",
      description:
        "Record every picture (image:unknown) and vector icon that was not marked as a slice in <workspaceDir>/.moonvy-mcp/missing-images.json, so the UI designer can supply the original assets. Icons are detected by layer name; pass nodeIds for any the detection missed. Layers whose outline is unknown are saved separately under unverified. Entries carry the folder and design name for locating them in Moonvy. Never substitute a lookalike or a rendered snapshot. Re-running replaces this design's entry and removes it once nothing is left.",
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
      const folder = await loadFolderName(context, design);
      const isMapped = await mappedComponents(workspaceDir);
      return recordMissingImages(workspaceDir, design, reader, nodeIds, folder, isMapped);
    }),
  );

  server.registerTool(
    "moonvy_diff_design",
    {
      title: "Diff a Moonvy design against the last baseline",
      description:
        "Show which layers were added, removed or changed since the baseline saved in <workspaceDir>/.moonvy-mcp/snapshots/, with old and new values in source px. The first call saves the baseline. Use it when a designer updates a design that is already implemented; after applying the changes, call it again with saveBaseline=true. Always reads the latest version. If nearly every layer is both added and removed, the layer IDs were regenerated: compare screenshots instead.",
      inputSchema: {
        url: designUrlSchema,
        workspaceDir: workspaceDirSchema,
        saveBaseline: z
          .boolean()
          .default(false)
          .describe("Replace the baseline with the current version after comparing."),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    },
    tool(async ({ url, workspaceDir, saveBaseline }) => {
      // 对比的目的就是发现刚上传的改动，不能使用缓存。
      const design = await context.client.getDesignData(url, { fresh: true });
      return diffDesign(workspaceDir, design, saveBaseline);
    }),
  );
};
