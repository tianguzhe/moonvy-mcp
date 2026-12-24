import type { ImageContent } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

import {
  OUTLINE_LIMITS,
  RESPONSE_CHARS,
  SCREENSHOT_DIMENSION,
  TRAVERSAL_LIMITS,
} from "../constants";
import { compareDesigns } from "../core/designCompare";
import { compactTree } from "../core/genome/compact";
import { formatOutline } from "../core/genome/format";
import type { GenomeReader } from "../core/genome/reader";
import { getSegmentedScreenshot } from "../core/screenshot";
import { MoonvyError, toErrorMessage } from "../errors";
import type { DesignData } from "../types/moonvy";
import type { DesignMeta, FlatLayerIndex, LayerTreeNode, TraversalOptions } from "../types/style";
import { roundTo } from "../utils/number";
import { redactSecrets } from "../utils/redact";
import { renderWithinBudget, takeWithinBudget, trimLists } from "./budget";
import { assetDependencies, loadDesign } from "./load";
import { describeMissing } from "./missing";
import { notesFor } from "./notes";
import { fail, imageBlock, ok, textTool, tool } from "./response";
import {
  componentsWorkspaceSchema,
  designUrlSchema,
  detailSchema,
  formatSchema,
  frameIdSchema,
  includeHiddenSchema,
  LARGE_RESULT_META,
  maxCharsSchema,
  maxNodesSchema,
  platformSchema,
  scopeNodeIdSchema,
} from "./schemas";
import { renderDesignTree, renderTree } from "./tree";
import type { ToolModule } from "./types";

const nodeIdSchema = z
  .string()
  .min(1)
  .describe(
    "Layer ID such as 4:1224, a UUID or its shortened form, exactly as returned by the other tools.",
  );

const maxDepthSchema = z
  .number()
  .int()
  .min(0)
  .max(TRAVERSAL_LIMITS.hardMaxDepth)
  .default(TRAVERSAL_LIMITS.defaultMaxDepth)
  .describe(`Maximum nesting depth to return (default ${TRAVERSAL_LIMITS.defaultMaxDepth}).`);

/** 按名称、文字或类型查找图层；命中文字图层时附上文字。 */
const searchLayers = (
  reader: GenomeReader,
  scope: TraversalOptions,
  query: string,
  maxNodes: number,
): FlatLayerIndex => {
  const all = { ...scope, maxNodes: TRAVERSAL_LIMITS.hardMaxNodes };
  const texts = new Map<string, string>();
  const collect = (node: LayerTreeNode): void => {
    if (node.text) texts.set(node.id, node.text);
    node.children?.forEach(collect);
  };
  reader
    .buildTree({ ...all, maxDepth: TRAVERSAL_LIMITS.hardMaxDepth, withStyle: false })
    .tree.forEach(collect);
  const { nodes, truncated } = reader.flatten(all);
  const wanted = query.toLowerCase();
  const matches = nodes.flatMap((node) => {
    const text = texts.get(node.id);
    const isMatch = [node.name, node.type, text].some((value) =>
      value?.toLowerCase().includes(wanted),
    );
    return isMatch ? [{ ...node, ...(text ? { text } : {}) }] : [];
  });
  return {
    nodes: matches.slice(0, maxNodes),
    truncated: truncated || matches.length > maxNodes,
    maxNodes,
  };
};

/** 单个图层的缺图列表长度上限；查询的是整个画板时列表可能很长。 */
const NODE_MISSING_CHARS = 10_000;

/** 设计稿读取工具。 */
export const registerDesignTools: ToolModule = (server, context) => {
  /** 整稿预览图；取图失败时大纲仍然可用，因此只在结果中说明原因，不让整个调用失败。 */
  const loadPreview = async (
    design: DesignData,
    reader: GenomeReader,
    { frames }: DesignMeta,
  ): Promise<{ info: object; images: ImageContent[] }> => {
    const fileId = design.ids.fileId ?? design.ids.dirId ?? "";
    try {
      const { width, height, images, segments } = await getSegmentedScreenshot(
        design,
        fileId,
        SCREENSHOT_DIMENSION.default,
        assetDependencies(context, reader),
      );
      const [frame] = frames;
      // 多个画板时预览图与坐标没有固定的换算关系。
      const scale = frames.length === 1 && frame?.width ? roundTo(width / frame.width, 4) : null;
      return {
        info: {
          screenshot: {
            width,
            height,
            scale,
            ...(segments > 1
              ? { segments, images: images.map(({ y, height: size }) => ({ y, height: size })) }
              : {}),
          },
          previewAsset: {
            available: true,
            type: "snapshot",
            nodeId: fileId,
            downloadWith: "moonvy_download_asset",
          },
        },
        images: images.map(({ data }) => imageBlock(data)),
      };
    } catch (error) {
      return {
        info: {
          screenshotError: redactSecrets(toErrorMessage(error)),
          previewAsset: {
            available: false,
            type: "snapshot",
            nodeId: fileId,
            downloadWith: "moonvy_download_asset",
          },
        },
        images: [],
      };
    }
  };

  server.registerTool(
    "moonvy_get_design",
    {
      title: "Get Moonvy design overview",
      description:
        'Start here for any design URL. Returns the metadata (title, version, frame IDs and sizes), an outline of layer names, and a picture of the whole design. IDs may be shortened; every tool accepts them as they are. Outline lines are [type] "name" #id x,y WxH in source px from the artboard\'s top left; multiply by screenshot.scale to find them in the picture. A long page comes as several pictures from top to bottom: subtract the y in screenshot.images; if segments is larger than the number of pictures, get the rest with moonvy_get_screenshot and fromSegment. previewAsset describes how to download the same rendered preview if the image block is not convenient. Pick the sections you need, then pass their IDs as nodeId to moonvy_get_ui_spec.',
      inputSchema: {
        url: designUrlSchema,
        overview: z
          .boolean()
          .default(true)
          .describe("Include the outline and the picture; false returns the metadata only."),
      },
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async ({ url, overview }) => {
      try {
        const { design, reader } = await loadDesign(context, url);
        const meta = reader.extractDesignMeta(design.node);
        if (!overview) return ok(meta);

        const outline = renderWithinBudget(
          (maxNodes) =>
            reader.buildTree({
              withStyle: false,
              maxDepth: OUTLINE_LIMITS.maxDepth,
              maxNodes,
              collapseSlices: true,
            }),
          ({ tree }) => redactSecrets(formatOutline(tree, reader.shortId)),
          OUTLINE_LIMITS.maxChars,
        );
        const { info, images } = await loadPreview(design, reader, meta);
        return {
          content: [
            ...ok({ ...meta, ...info }).content,
            { type: "text", text: `OUTLINE\n${outline}` },
            ...images,
          ],
        };
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    "moonvy_list_layers",
    {
      title: "List Moonvy layers",
      description:
        "Return a flat layer index with node IDs, names, types, depth and source bounds. Pass query to find layers by name, text or type and get their node IDs before requesting exact styles.",
      inputSchema: {
        url: designUrlSchema,
        frameId: frameIdSchema,
        nodeId: scopeNodeIdSchema,
        query: z
          .string()
          .min(1)
          .optional()
          .describe(
            "Only return layers whose name, text or type contains this, ignoring case. Searches the whole scope; maxNodes then limits the matches.",
          ),
        maxNodes: maxNodesSchema,
        includeHidden: includeHiddenSchema,
        maxChars: maxCharsSchema,
      },
      annotations: { readOnlyHint: true, idempotentHint: true },
      _meta: LARGE_RESULT_META,
    },
    tool(async ({ url, frameId, nodeId, query, maxNodes, includeHidden, maxChars }) => {
      const { reader } = await loadDesign(context, url);
      const scope = { frameId, nodeId, includeHidden };
      const flat = query
        ? searchLayers(reader, scope, query, maxNodes)
        : reader.flatten({ ...scope, maxNodes });
      const cut = { ...flat, truncated: true, truncatedBy: "maxChars" };
      const summaryChars = JSON.stringify({ ...cut, nodes: [] }).length;
      const { items } = takeWithinBudget(flat.nodes, maxChars - summaryChars);
      return items.length === flat.nodes.length ? flat : { ...cut, nodes: items };
    }),
  );

  server.registerTool(
    "moonvy_get_node_style",
    {
      title: "Get exact Moonvy node style",
      description:
        "Return one layer's size, parent-relative position, fills, typography, borders, radius and effects, with CSS declarations for web or dp/pt values for android and ios.",
      inputSchema: { url: designUrlSchema, nodeId: nodeIdSchema, platform: platformSchema },
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    tool(async ({ url, nodeId, platform }) => {
      const { design, reader } = await loadDesign(context, url, platform);
      const found = reader.findNode(nodeId);
      if (!found) throw reader.nodeNotFound(nodeId);
      const { value: missing, omitted } = trimLists(
        await describeMissing(context, design, reader, { nodeId }),
        NODE_MISSING_CHARS,
      );
      const header = {
        ...missing,
        ...(Object.keys(omitted).length > 0 ? { omittedItems: omitted } : {}),
      };
      if ((platform ?? context.defaultPlatform) !== "web") {
        // 复用精简结构，保证与图层树返回的字段一致。
        const { tree, units } = compactTree(
          reader.buildTree({ nodeId, maxDepth: 0, includeHidden: true }),
        );
        return { ...header, units, ...tree[0] };
      }
      return {
        ...header,
        id: String(found.node.id ?? found.node.nodeId ?? ""),
        name: String(found.node.name ?? ""),
        type: String(found.node.type ?? ""),
        parentId: found.parent ? String(found.parent.id ?? found.parent.nodeId ?? "") : null,
        style: reader.extractNodeStyle(found.node, found.parent),
      };
    }),
  );

  server.registerTool(
    "moonvy_get_tree",
    {
      title: "Get Moonvy layer tree",
      description:
        "Return the nested layer tree. Compact by default: exact parent-relative geometry and style per node, with repeated styles in sharedStyles (merge sharedStyles[styleRef]). Set platform for Android or iOS. Pass nodeId to read one subtree. Limit depth and node count to keep the model context compact. missingImagesError and missingImages list artwork without a source in this scope: never draw it yourself.",
      inputSchema: {
        url: designUrlSchema,
        frameId: frameIdSchema,
        nodeId: scopeNodeIdSchema,
        withStyle: z.boolean().default(true).describe("Include the style of every node."),
        detail: detailSchema,
        platform: platformSchema,
        maxDepth: maxDepthSchema,
        maxNodes: maxNodesSchema,
        includeHidden: includeHiddenSchema,
        format: formatSchema,
        maxChars: maxCharsSchema,
        workspaceDir: componentsWorkspaceSchema,
      },
      annotations: { readOnlyHint: true, idempotentHint: true },
      _meta: LARGE_RESULT_META,
    },
    textTool(
      async ({
        url,
        frameId,
        nodeId,
        withStyle,
        detail,
        platform,
        maxDepth,
        maxNodes,
        includeHidden,
        format,
        maxChars,
        workspaceDir,
      }) => {
        return renderDesignTree(
          context,
          await loadDesign(context, url, platform),
          { frameId, nodeId, withStyle, maxDepth, maxNodes, includeHidden },
          { detail, format, maxChars, workspaceDir },
        );
      },
    ),
  );

  server.registerTool(
    "moonvy_extract_tokens",
    {
      title: "Extract Moonvy design tokens",
      description:
        "Extract named styles and reusable colors, gradients, fonts, text metrics, radii, inferred spacing and shadows. Covers the whole design unless frameId or nodeId is given.",
      inputSchema: {
        url: designUrlSchema,
        frameId: frameIdSchema,
        nodeId: scopeNodeIdSchema,
        platform: platformSchema,
      },
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    tool(async ({ url, frameId, nodeId, platform }) =>
      (await loadDesign(context, url, platform)).reader.extractTokens({ frameId, nodeId }),
    ),
  );

  server.registerTool(
    "moonvy_get_ui_spec",
    {
      title: "Get frontend-ready Moonvy UI spec",
      description:
        "Exact values for implementing one section on web, Android or iOS: design tokens and a styled layer tree. Call moonvy_get_design first to see the whole design, then pass the section's layer ID as nodeId; omit nodeId only for small designs.",
      inputSchema: {
        url: designUrlSchema,
        frameId: frameIdSchema,
        nodeId: scopeNodeIdSchema,
        maxDepth: z
          .number()
          .int()
          .min(0)
          .max(TRAVERSAL_LIMITS.hardMaxDepth)
          .default(6)
          .describe("Maximum nesting depth (default 6)."),
        maxNodes: z
          .number()
          .int()
          .min(1)
          .max(TRAVERSAL_LIMITS.hardMaxNodes)
          .default(1_000)
          .describe("Maximum number of layers (default 1000)."),
        detail: detailSchema,
        platform: platformSchema,
        includeHidden: includeHiddenSchema,
        format: formatSchema,
        maxChars: maxCharsSchema,
        workspaceDir: componentsWorkspaceSchema,
        includeNotes: z
          .boolean()
          .default(true)
          .describe(
            "Include implementationNotes, limited to the ones this section needs. Pass false when you have already read them for similar sections; other sections may need further notes.",
          ),
        recordMissingImages: z
          .boolean()
          .default(true)
          .describe(
            "When workspaceDir is provided, update <workspaceDir>/.moonvy-mcp/missing-images.json automatically (default true). Set false to keep this call read-only.",
          ),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
      _meta: LARGE_RESULT_META,
    },
    textTool(
      async ({
        url,
        frameId,
        nodeId,
        maxDepth,
        maxNodes,
        detail,
        platform,
        includeHidden,
        format,
        maxChars,
        workspaceDir,
        includeNotes,
        recordMissingImages,
      }) => {
        const { design, reader } = await loadDesign(context, url, platform);
        const { missingImagesError, missingImagesFile, ...missing } = await describeMissing(
          context,
          design,
          reader,
          { frameId, nodeId },
          { format, workspaceDir, record: recordMissingImages },
        );
        // 频次与取值列表重复，需要时由 moonvy_extract_tokens 提供。
        const {
          colorCounts: _colors,
          fontSizeCounts: _sizes,
          spacingCounts: _spacing,
          ...tokens
        } = reader.extractTokens({ frameId, nodeId });
        const options = { frameId, nodeId, withStyle: true, maxDepth, maxNodes, includeHidden };
        const relevantNotes = (): string[] => {
          const tree = reader.buildTree({ ...options, collapseSlices: detail === "compact" });
          const content = [
            compactTree(tree),
            tokens,
            missing,
            ...(detail === "full" ? [tree] : []),
          ];
          return notesFor(platform ?? context.defaultPlatform, JSON.stringify(content));
        };
        const notes = includeNotes ? relevantNotes() : [];
        // 图层树只能裁剪自身；列表不设限会挤掉全部图层并突破 `maxChars`。
        const listBudget = Math.max((maxChars - JSON.stringify(notes).length) / 2, maxChars / 4);
        const { value: lists, omitted } = trimLists(
          {
            design: reader.extractDesignMeta(design.node),
            tokens,
            ...missing,
          },
          listBudget,
        );
        return renderTree(
          reader,
          options,
          { detail, format, maxChars, workspaceDir },
          {
            source: design.ids,
            ...(missingImagesError ? { missingImagesError } : {}),
            ...lists,
            ...(Object.keys(omitted).length > 0 ? { omittedItems: omitted } : {}),
            ...(missingImagesFile ? { missingImagesFile } : {}),
            ...(includeNotes ? { implementationNotes: notes } : {}),
          },
        );
      },
    ),
  );

  server.registerTool(
    "moonvy_compare_designs",
    {
      title: "Compare two Moonvy designs",
      description:
        "Show how two designs or two layers differ, such as the normal and selected state of one page: added and removed layers, changed layers with both values in source px, and layers that only moved, grouped by distance. Pass otherUrl for another design, or nodeId and otherNodeId for two layers of one design. from is url/nodeId, to is the other one; in changed and moved, id belongs to from and otherId to to. Layers are paired by name, text and position because their IDs differ, so confirm surprising pairs with moonvy_get_screenshot. Follow hint when it is present. To see what a designer updated in one design, use moonvy_diff_design instead.",
      inputSchema: {
        url: designUrlSchema,
        nodeId: nodeIdSchema
          .optional()
          .describe("Layer or frame to compare; omit for the whole design."),
        otherUrl: designUrlSchema
          .optional()
          .describe("Moonvy URL of the design to compare with. Defaults to url."),
        otherNodeId: nodeIdSchema
          .optional()
          .describe("Layer or frame in the other design; omit for the whole design."),
      },
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    tool(async ({ url, nodeId, otherUrl = url, otherNodeId }) => {
      const [one, other] = await Promise.all([
        loadDesign(context, url),
        loadDesign(context, otherUrl),
      ]);
      const [id, otherId] = [
        nodeId && one.reader.fullId(nodeId),
        otherNodeId && other.reader.fullId(otherNodeId),
      ];
      if (one.design.ids.cleanUrl === other.design.ids.cleanUrl && id === otherId) {
        throw new MoonvyError(
          "VALIDATION",
          "Both sides are the same. Pass otherUrl, or a different nodeId and otherNodeId.",
        );
      }
      const { value, omitted } = trimLists(
        compareDesigns(
          { design: one.design, nodeId: id },
          { design: other.design, nodeId: otherId },
        ),
        RESPONSE_CHARS.default,
      );
      return Object.keys(omitted).length > 0
        ? { ...value, truncated: true, omittedItems: omitted }
        : value;
    }),
  );
};
