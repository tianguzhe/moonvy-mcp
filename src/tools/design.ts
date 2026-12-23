import { z } from "zod";

import { TRAVERSAL_LIMITS } from "../constants";
import { compactTree } from "../core/genome/compact";
import { findMissingImages } from "../core/missingImages";
import { MoonvyError } from "../errors";
import type { Platform } from "../types/style";
import { loadDesign } from "./load";
import { tool } from "./response";
import {
  designUrlSchema,
  detailSchema,
  frameIdSchema,
  includeHiddenSchema,
  maxNodesSchema,
  platformSchema,
  scopeNodeIdSchema,
} from "./schemas";
import type { ToolModule } from "./types";

const nodeIdSchema = z
  .string()
  .min(1)
  .describe("Layer ID such as 4:1224 or a UUID, taken from moonvy_list_layers or moonvy_get_tree.");

const maxDepthSchema = z
  .number()
  .int()
  .min(0)
  .max(TRAVERSAL_LIMITS.hardMaxDepth)
  .default(TRAVERSAL_LIMITS.defaultMaxDepth)
  .describe(`Maximum nesting depth to return (default ${TRAVERSAL_LIMITS.defaultMaxDepth}).`);

/** 仅适用于 CSS 输出的说明。 */
const WEB_NOTES = [
  "In compact output every node except the artboard is position: absolute inside its parent (left/top are parent-relative). Where layout is present, build that container with flex instead.",
  "In compact output a node's final CSS is sharedStyles[styleRef] merged with its own css.",
  "Layout numbers use source px; `units` describes the CSS length conversion. Mobile artboards default to rpx, e.g. a 375px artboard maps onto 750rpx (1px = 2rpx).",
  "borderImage carries a gradient stroke and ignores borderRadius; for rounded corners draw the ring with a masked pseudo-element instead.",
  "Percentage line heights and gradient positions are ratios and are not multiplied by the px/rpx scale.",
] as const;

/** 仅适用于 Android / iOS 输出的说明。 */
const NATIVE_NOTES = [
  "frame, style and sharedStyles are already in dp (Android) or pt (iOS); use sp for Android font sizes. frame is relative to the parent layer. A node's final style is sharedStyles[styleRef] or its own style.",
  "Where layout is present, use Row/Column, HStack/VStack or constraints instead of hard-coding frames.",
  "Token lists such as fontSizes, radii and spacing are source px: multiply by units.scale.",
  "Colors are #rrggbb or rgba(r, g, b, alpha 0-1). Android ARGB literals put alpha first. fills are ordered bottom to top.",
  "Gradient from/to are unit points of the layer (0,0 top left to 1,1 bottom right), matching SwiftUI startPoint/endPoint; multiply by the size for Compose offsets.",
  "letterSpacing is an absolute length: divide by fontSize for Android em values. iOS custom fonts need postScriptName.",
  "singleLine text must not wrap: maxLines = 1 or lineLimit(1).",
  "Call moonvy_export_slices with the same platform to get drawable-<density> folders or @2x/@3x files.",
] as const;

/** 随 UI 规格返回的使用说明。 */
const COMMON_NOTES = [
  "layout is inferred from geometry. items lists children in visual order by 0-based index; a nested object is a wrapper to add yourself; children missing from items are backgrounds filling the container. gap is uniform, gaps lists each one; padding is top, right, bottom, left. A very large gap usually means space-between. A single item with justify center is a button or tag: size it with padding rather than a fixed width so other text lengths fit. No layout means layers overlap or the arrangement is unclear: check the coordinates and screenshot.",
  "Map tokens.namedStyles and styleNames to the project's existing theme variables when they match.",
  "childCount is the total number of children when some were left out by maxDepth, maxNodes or because the layer is an exportable slice. Request that layer with nodeId instead of raising the limits; a hasSlice layer usually only needs exporting.",
  "Prefer the returned exact values over visual guessing.",
  "relativeX/relativeY are relative to the parent layer; `coordinateSpace` tells whether they were already local.",
  "Spacing tokens are inferred from parent padding and positive gaps between siblings.",
  "Nodes with hasSlice have exportable artwork: use moonvy_export_slices for icons and illustrations, but build plain shapes in code when the style already describes them (solid or gradient fill, radius, no images). Use moonvy_download_asset for snapshots and image fills.",
  "missingImages lists pictures (image:unknown) and icons that have no source file because they were not marked as slices. Never make a lookalike: no CSS drawing, hand-written SVG, emoji, icon library, generated image, screenshot crop or similar project icon. Leave an empty box of the same size, call moonvy_record_missing_images with the project root as workspaceDir, and list the gaps in your reply so the UI designer can supply them. Icon detection relies on layer names: if the screenshot shows artwork that is neither hasSlice nor listed, pass its layer ID in nodeIds.",
  "transform (rotate, flipH, flipV) is the raw design value and is not applied to the style. rotate is clockwise degrees around the top left corner of the layer, not its center.",
  "Text underlines may be wrong: designs from Sketch report strikethrough (such as an old price) as underline. Check moonvy_get_screenshot before drawing one.",
  "Paths have no geometry: layers without hasSlice named like Path, Shape, Combined Shape, Oval, 路径, 形状 or 椭圆形 only carry a bounding box with fill or border. Never draw them as rectangles; treat them as missing images. A plain oval is border-radius 50%.",
] as const;

const notesFor = (platform: Platform): string[] => [
  ...(platform === "web" ? WEB_NOTES : NATIVE_NOTES),
  ...COMMON_NOTES,
];

/** 设计稿读取工具。 */
export const registerDesignTools: ToolModule = (server, context) => {
  server.registerTool(
    "moonvy_get_design",
    {
      title: "Get Moonvy design metadata",
      description:
        "Return the design title, genome version, frame (artboard) IDs, frame dimensions and child counts for a Moonvy design URL. Call it first to discover frameId values.",
      inputSchema: { url: designUrlSchema },
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    tool(async ({ url }) => {
      const { design, reader } = await loadDesign(context, url);
      return reader.extractDesignMeta(design.node);
    }),
  );

  server.registerTool(
    "moonvy_list_layers",
    {
      title: "List Moonvy layers",
      description:
        "Return a flat layer index with node IDs, names, types, depth and source bounds. Use it to find a node ID before requesting its exact style.",
      inputSchema: {
        url: designUrlSchema,
        frameId: frameIdSchema,
        nodeId: scopeNodeIdSchema,
        maxNodes: maxNodesSchema,
        includeHidden: includeHiddenSchema,
      },
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    tool(async ({ url, frameId, nodeId, maxNodes, includeHidden }) => {
      const { reader } = await loadDesign(context, url);
      return reader.flatten({ frameId, nodeId, maxNodes, includeHidden });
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
      const { reader } = await loadDesign(context, url, platform);
      const found = reader.findNode(nodeId);
      if (!found) throw new MoonvyError("NOT_FOUND", `Node ${nodeId} was not found in the design.`);
      if ((platform ?? context.defaultPlatform) !== "web") {
        // 复用精简结构，保证与图层树返回的字段一致。
        const { tree, units } = compactTree(
          reader.buildTree({ nodeId, maxDepth: 0, includeHidden: true }),
        );
        return { units, ...tree[0] };
      }
      return {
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
        "Return the nested layer tree. Compact by default: exact parent-relative geometry and style per node, with repeated styles in sharedStyles (merge sharedStyles[styleRef]). Set platform for Android or iOS. Pass nodeId to read one subtree. Limit depth and node count to keep the model context compact.",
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
      },
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    tool(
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
      }) => {
        const { reader } = await loadDesign(context, url, platform);
        const tree = reader.buildTree({
          frameId,
          nodeId,
          withStyle,
          maxDepth,
          maxNodes,
          includeHidden,
          collapseSlices: detail === "compact",
        });
        return detail === "full" ? tree : compactTree(tree);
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
        "Recommended for UI implementation on web, Android and iOS: return design metadata, design tokens and a styled layer tree in one response. Use nodeId, frameId, maxDepth and maxNodes to control the response size.",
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
      },
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    tool(async ({ url, frameId, nodeId, maxDepth, maxNodes, detail, platform, includeHidden }) => {
      const { design, reader } = await loadDesign(context, url, platform);
      const tree = reader.buildTree({
        frameId,
        nodeId,
        withStyle: true,
        maxDepth,
        maxNodes,
        includeHidden,
        collapseSlices: detail === "compact",
      });
      const missingImages = findMissingImages(reader, { frameId, nodeId }).images.map(
        ({ nodeId: id, name, kind }) => ({ nodeId: id, name, kind }),
      );
      return {
        source: design.ids,
        design: reader.extractDesignMeta(design.node),
        tokens: reader.extractTokens({ frameId, nodeId }),
        ...(missingImages.length > 0 ? { missingImages } : {}),
        ...(detail === "full" ? tree : compactTree(tree)),
        implementationNotes: notesFor(platform ?? context.defaultPlatform),
      };
    }),
  );
};
