import type { ImageContent } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

import {
  MISSING_DESIGN_RULE,
  OUTLINE_LIMITS,
  SCREENSHOT_DIMENSION,
  TRAVERSAL_LIMITS,
} from "../constants";
import { compactTree } from "../core/genome/compact";
import { formatOutline } from "../core/genome/format";
import type { GenomeReader } from "../core/genome/reader";
import {
  countDistinct,
  findMissingImages,
  missingImagesError,
  recordMissingImages as writeMissingImages,
} from "../core/missingImages";
import { getScreenshot } from "../core/screenshot";
import { toErrorMessage } from "../errors";
import type { DesignData } from "../types/moonvy";
import type { DesignMeta, Platform } from "../types/style";
import { roundTo } from "../utils/number";
import { redactSecrets } from "../utils/redact";
import { renderWithinBudget, takeWithinBudget, trimLists } from "./budget";
import { loadDesign, loadFolderName } from "./load";
import { fail, ok, textTool, tool } from "./response";
import {
  componentsWorkspaceSchema,
  designUrlSchema,
  detailSchema,
  formatSchema,
  frameIdSchema,
  includeHiddenSchema,
  maxCharsSchema,
  maxNodesSchema,
  platformSchema,
  scopeNodeIdSchema,
} from "./schemas";
import { renderTree } from "./tree";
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

/** 仅适用于 CSS 输出的说明。 */
const WEB_NOTES = [
  "textStroke is a text outline missing from css because the text or the outline is a gradient: repeat the text in a ::before placed behind it with -webkit-text-stroke (double the width when outside). Use the color for a solid outline; for a gradient one, make the stroke and text transparent, clip the gradient background to text, and add padding of the outline width with an equal negative offset, or the outline is cut off at the box.",
  "In compact output every node except the artboard is position: absolute inside its parent (left/top are parent-relative). Where layout is present, build that container with flex instead.",
  "In compact output a node's final CSS is sharedStyles[styleRef] merged with its own css.",
  "Show the page at the design width: in a browser, cap it at the artboard width (750px for rpx designs) and center it, so it matches the design 1:1 on a desktop screen and only shrinks on narrower ones. Never scale it with the full window width. Browsers do not support rpx: use 1rpx = min(100vw, 750px) / 750, for example html { font-size: calc(min(100vw, 750px) / 7.5) } with 100rpx = 1rem. Take comparison screenshots at that width. Mini programs use rpx as is.",
  "Layout numbers use source px; `units` describes the CSS length conversion. Mobile artboards default to rpx, e.g. a 375px artboard maps onto 750rpx (1px = 2rpx).",
  "borderImage carries a gradient stroke and ignores borderRadius; for rounded corners draw the ring with a masked pseudo-element instead.",
  "stroke appears when CSS border or outline cannot reproduce the stroke. dash is the real pattern (alternating dash and gap lengths) and cap the line ending: CSS dashed uses its own pattern, so draw an SVG stroke with exactly these values. line: true means the layer is a single straight line along the longer side of its box, not an outlined box.",
  "Percentage line heights and gradient positions are ratios and are not multiplied by the px/rpx scale.",
] as const;

/** 仅适用于 Android / iOS 输出的说明。 */
const NATIVE_NOTES = [
  "frame, style and sharedStyles are already in dp (Android) or pt (iOS); use sp for Android font sizes. frame is relative to the parent layer. A node's final style is sharedStyles[styleRef] or its own style.",
  "Where layout is present, use Row/Column, HStack/VStack or constraints instead of hard-coding frames.",
  "Token lists such as fontSizes, radii and spacing are source px: multiply by units.scale.",
  "Colors are #rrggbb or rgba(r, g, b, alpha 0-1). Android ARGB literals put alpha first. fills are ordered bottom to top.",
  "Gradient from/to are unit points of the layer (0,0 top left to 1,1 bottom right), matching SwiftUI startPoint/endPoint; multiply by the size for Compose offsets. For angular gradients from is the center, and position 0 lies toward to, running clockwise. A border color can be a gradient too, in the same form.",
  "letterSpacing is an absolute length: divide by fontSize for Android em values. iOS custom fonts need postScriptName.",
  "borders on a text layer outline its glyphs, not its box.",
  "singleLine text must not wrap: maxLines = 1 or lineLimit(1).",
  "Call moonvy_export_slices with the same platform to get drawable-<density> folders or @2x/@3x files.",
] as const;

/** 随 UI 规格返回的使用说明。 */
const COMMON_NOTES = [
  "The artboard's height is the designed screen height, for reference only: let the page fill the real screen and scroll instead of fixing it.",
  "codeComponents lists design components that already exist in the project: import and reuse them for layers with that component name instead of rebuilding them. For unmappedComponents, look for an existing match and suggest adding it to .moonvy-mcp/components.json.",
  "layout is inferred from geometry. items lists children in visual order by 0-based index; a nested object is a wrapper to add yourself; children missing from items are backgrounds filling the container. gap is uniform, gaps lists each one; padding is top, right, bottom, left. A very large gap usually means space-between. A single item with justify center is a button or tag: size it with padding rather than a fixed width so other text lengths fit. No layout means layers overlap or the arrangement is unclear: check the coordinates and screenshot.",
  "Map tokens.namedStyles and styleNames (variable is a design variable) to the project's existing theme variables when they match.",
  "childCount is the total number of children when some were left out by maxDepth, maxNodes or because the layer is an exportable slice or a system status bar (drawn by the OS, do not build it). Request that layer with nodeId instead of raising the limits; a hasSlice layer usually only needs exporting.",
  "tokens.fonts lists every font file the design needs, one per family and weight (postScriptName only when the design provides it). sliceOnly marks a font used only inside exported slices: skip it unless you draw that text in code. Check that the project bundles each of the others; report a missing family or weight under ERROR as a font gap instead of switching to a similar font or a nearby weight.",
  "Prefer the returned exact values over visual guessing.",
  "relativeX/relativeY are relative to the parent layer; `coordinateSpace` tells whether they were already local.",
  "Spacing tokens are inferred from parent padding and positive gaps between siblings.",
  "masksNext marks a mask: its shape and radius clip that many of the visible layers after it in the same children list, and 0 means none. Wrap those layers in a container with the mask's bounds, borderRadius and overflow hidden. Draw a mask itself only when it has a background or fills of its own.",
  "segments carry the style of each text run and override the node's own text style; textDecoration and italic appear only on the runs that have them, lineHeight and letterSpacing only when the runs differ. paragraphSpacing is extra space between paragraphs, which are separated by line breaks in text: render each one as its own block.",
  "An exported slice already contains the layer's fill, border, shadow and opacity: use either the image or the style, never both. sliceOpacity is the opacity inside the image: apply it only if you draw the layer in code instead. When a parent has opacity below 1, check the exported image first, because it may already include that opacity too.",
  "Nodes with hasSlice have exportable artwork: use moonvy_export_slices for icons and illustrations, but build plain shapes in code when the style already describes them (solid or gradient fill, radius, no images). Use moonvy_download_asset for snapshots and image fills.",
  "missingImages lists pictures (image:unknown), icons and irregular shapes whose original source is unavailable because they were not marked as slices. snapshotAvailable only means a rendered Moonvy snapshot exists for visual comparison; it does not make the original asset available. Call moonvy_record_missing_images with the project root as workspaceDir, and repeat missingImagesError with every gap at the end of your final reply, so the UI designer can supply them. Icon detection relies on layer names: if the screenshot shows artwork that is neither hasSlice nor listed, pass its layer ID in nodeIds.",
  "transform (rotate, flipH, flipV) is the raw design value and is not applied to the style. rotate is clockwise degrees around the top left corner of the layer, not its center. Exported slices are the exception: they are already in their final orientation, including flips of the layers above, so mirror only their position and never the image.",
  "Letter case may be wrong: an uppercase transform set in the design tool is not exported, so text can read Special Gift while the design shows SPECIAL GIFT. Check moonvy_get_screenshot for headings and buttons.",
  "unverifiedDecoration marks a text decoration that Sketch designs often report wrongly: it may be a strikethrough (such as an old price) or not exist at all. Draw nothing unless moonvy_get_screenshot shows it.",
  "unverifiedBlur is a layer blur radius that Sketch designs may report although the layer is sharp. Apply it only if moonvy_get_screenshot shows the layer blurred.",
  "maskImage marks a mask painted by a picture without a source, also listed in missingImages. The clipping outline may be the picture's transparency, which is not in the data: check the screenshot. Unless the clipped layers visibly fill the mask's bounds, draw the mask as a missing placeholder instead of drawing them as full rectangles.",
  "irregularShape marks a path whose outline is not a rectangle and is not in the data, whatever its layer name says. Its fill, border and effects are withheld on purpose; it is also listed in missingImages with kind shape. If it is a mask, the clipping outline is unknown too.",
  "outlineUnverified (also listed in unverifiedShapes) marks a path whose outline is not in the data: it may be a plain rectangle or any other shape, such as a star. Check the screenshot before drawing it. If the screenshot shows a plain oval, use border-radius 50%, also when it is a mask. If it is any other shape, draw it as a missing placeholder and report its ID with moonvy_record_missing_images (nodeIds).",
  "Paths have no geometry: layers without hasSlice named like Path, Shape, Combined Shape, Fill 1, Stroke 1, Oval, 路径, 形状 or 椭圆形 only carry a bounding box with fill or border. Never draw them as rectangles; treat them as missing images. A plain oval is border-radius 50%.",
] as const;

const notesFor = (platform: Platform): string[] => [
  MISSING_DESIGN_RULE,
  ...(platform === "web" ? WEB_NOTES : NATIVE_NOTES),
  ...COMMON_NOTES,
];

/** 设计稿读取工具。 */
export const registerDesignTools: ToolModule = (server, context) => {
  /** 整稿预览图；取图失败时大纲仍然可用，因此只在结果中说明原因，不让整个调用失败。 */
  const loadPreview = async (
    design: DesignData,
    reader: GenomeReader,
    { frames }: DesignMeta,
  ): Promise<{ info: object; image?: ImageContent }> => {
    const fileId = design.ids.fileId ?? design.ids.dirId ?? "";
    try {
      const { width, height, data, mimeType } = await getScreenshot(
        design,
        fileId,
        SCREENSHOT_DIMENSION.default,
        {
          reader,
          fetchImpl: context.fetchImpl,
          assetCache: context.assetCache,
          assetInflight: context.assetInflight,
        },
      );
      const [frame] = frames;
      // 多个画板时预览图与坐标没有固定的换算关系。
      const scale = frames.length === 1 && frame?.width ? roundTo(width / frame.width, 4) : null;
      return {
        info: {
          screenshot: { width, height, scale },
          previewAsset: {
            available: true,
            type: "snapshot",
            nodeId: fileId,
            downloadWith: "moonvy_download_asset",
          },
        },
        image: { type: "image", data: data.toString("base64"), mimeType },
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
      };
    }
  };

  server.registerTool(
    "moonvy_get_design",
    {
      title: "Get Moonvy design overview",
      description:
        'Start here for any design URL. Returns the metadata (title, version, frame IDs and sizes), an outline of layer names, and a picture of the whole design. IDs may be shortened; every tool accepts them as they are. Outline lines are [type] "name" #id x,y WxH in source px from the artboard\'s top left; multiply by screenshot.scale to find them in the picture. previewAsset describes how to download the same rendered preview if the image block is not convenient. Pick the sections you need, then pass their IDs as nodeId to moonvy_get_ui_spec.',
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
        const { info, image } = await loadPreview(design, reader, meta);
        return {
          content: [
            ...ok({ ...meta, ...info }).content,
            { type: "text", text: `OUTLINE\n${outline}` },
            ...(image ? [image] : []),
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
        "Return a flat layer index with node IDs, names, types, depth and source bounds. Use it to find a node ID before requesting its exact style.",
      inputSchema: {
        url: designUrlSchema,
        frameId: frameIdSchema,
        nodeId: scopeNodeIdSchema,
        maxNodes: maxNodesSchema,
        includeHidden: includeHiddenSchema,
        maxChars: maxCharsSchema,
      },
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    tool(async ({ url, frameId, nodeId, maxNodes, includeHidden, maxChars }) => {
      const { reader } = await loadDesign(context, url);
      const flat = reader.flatten({ frameId, nodeId, maxNodes, includeHidden });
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
      const { reader } = await loadDesign(context, url, platform);
      const found = reader.findNode(nodeId);
      if (!found) throw reader.nodeNotFound(nodeId);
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
        format: formatSchema,
        maxChars: maxCharsSchema,
        workspaceDir: componentsWorkspaceSchema,
      },
      annotations: { readOnlyHint: true, idempotentHint: true },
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
        const { reader } = await loadDesign(context, url, platform);
        return renderTree(
          reader,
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
            "Include implementationNotes. They never change for a platform: pass false once you have read them in this conversation.",
          ),
        recordMissingImages: z
          .boolean()
          .default(true)
          .describe(
            "When workspaceDir is provided, update <workspaceDir>/.moonvy-mcp/missing-images.json automatically (default true). Set false to keep this call read-only.",
          ),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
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
        const found = findMissingImages(reader, { frameId, nodeId }, design);
        const withOutputId = <T extends { nodeId: string }>({ nodeId: id, ...item }: T) => ({
          ...item,
          nodeId: format === "tree" ? reader.shortId(id) : id,
        });
        const shouldRecord = workspaceDir !== undefined && recordMissingImages;
        const folder =
          shouldRecord || found.images.length + found.unverified.length > 0
            ? await loadFolderName(context, design)
            : null;
        const missingImagesFile = shouldRecord
          ? await writeMissingImages(workspaceDir, design, reader, [], folder)
          : undefined;
        // 人工登记过的图层已确认是缺图，不能再算作待确认。
        const reported = new Map(
          missingImagesFile?.images
            .filter((image) => image.kind === "reported")
            .map((image) => [image.nodeId, image]),
        );
        const confirmed = found.unverified.flatMap((shape) => reported.get(shape.nodeId) ?? []);
        const missingImages = [...found.images, ...confirmed].map(withOutputId);
        const unverifiedShapes = found.unverified
          .filter((shape) => !reported.has(shape.nodeId))
          .map(withOutputId);
        const imagesError = missingImagesError({
          missing: missingImages.length,
          distinct: countDistinct(missingImages),
          unverified: unverifiedShapes.length,
          folder,
          name: String(design.node.name),
          url: design.ids.cleanUrl,
          path: missingImagesFile?.path,
        });
        // 频次与取值列表重复，需要时由 moonvy_extract_tokens 提供。
        const {
          colorCounts: _colors,
          fontSizeCounts: _sizes,
          spacingCounts: _spacing,
          ...tokens
        } = reader.extractTokens({ frameId, nodeId });
        const notes = includeNotes ? notesFor(platform ?? context.defaultPlatform) : [];
        // 图层树只能裁剪自身；列表不设限会挤掉全部图层并突破 `maxChars`。
        const listBudget = Math.max((maxChars - JSON.stringify(notes).length) / 2, maxChars / 4);
        const { value: lists, omitted } = trimLists(
          {
            design: reader.extractDesignMeta(design.node),
            tokens,
            ...(missingImages.length > 0 ? { missingImages } : {}),
            ...(unverifiedShapes.length > 0 ? { unverifiedShapes } : {}),
          },
          listBudget,
        );
        return renderTree(
          reader,
          { frameId, nodeId, withStyle: true, maxDepth, maxNodes, includeHidden },
          { detail, format, maxChars, workspaceDir },
          {
            source: design.ids,
            ...(imagesError ? { missingImagesError: imagesError } : {}),
            ...lists,
            ...(Object.keys(omitted).length > 0 ? { omittedItems: omitted } : {}),
            ...(missingImagesFile
              ? {
                  missingImagesFile: {
                    path: missingImagesFile.path,
                    count: missingImagesFile.count,
                    truncated: missingImagesFile.truncated,
                  },
                }
              : {}),
            ...(includeNotes ? { implementationNotes: notes } : {}),
          },
        );
      },
    ),
  );
};
