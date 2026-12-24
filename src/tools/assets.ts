import { z } from "zod";

import { SCREENSHOT_DIMENSION } from "../constants";
import { downloadAsset } from "../core/assets";
import { compareScreenshot } from "../core/compare";
import { inspectRegion, MAX_MARKS } from "../core/inspect";
import { findMissingImages } from "../core/missingImages";
import { getSegmentedScreenshot } from "../core/screenshot";
import { exportSlices, listSlices } from "../core/slices";
import { MoonvyError } from "../errors";
import {
  assetDependencies,
  loadAssetDesign,
  loadDesign,
  loadDesignIfPresent,
  resolveAssetTarget,
} from "./load";
import { fail, imageBlock, ok, tool } from "./response";
import {
  assetTypeSchema,
  designUrlSchema,
  frameIdSchema,
  outputDirSchema,
  platformSchema,
  implementationImageSchema,
  sliceFormatSchema,
  sliceScaleSchema,
} from "./schemas";
import type { ToolContext, ToolModule } from "./types";

/** 切图与资源工具。 */
export const registerAssetTools: ToolModule = (server, context: ToolContext) => {
  server.registerTool(
    "moonvy_compare_screenshot",
    {
      title: "Compare implementation with Moonvy screenshot",
      description:
        "Compare a local implementation screenshot with the rendered Moonvy preview. The screenshot is scaled to the design width without distortion. Judge by contentSimilarity (share of matching pixels where either image shows content) and worstRegions: the areas that differ most, in comparedSize pixels, with the design layers they overlap. The returned picture shows those regions, one per row, design on the left and implementation on the right. similarity also counts empty space, so blank pages score high. Long pages add sections: contentSimilarity from top to bottom. Red placeholders drawn for missing artwork are left out: placeholderRatio is the share of the page they cover, and similarity describes only the rest (null when nothing is left). statusBarIgnored means the system status bar at the top was left out: keep its space empty in the implementation instead of drawing it or moving the page up. This is a first-pass check, not a semantic diff.",
      inputSchema: {
        url: designUrlSchema,
        nodeId: z
          .string()
          .min(1)
          .optional()
          .describe("Optional layer ID. Omit to compare the whole design preview."),
        implementationImage: implementationImageSchema,
        maxDimension: z
          .number()
          .int()
          .min(64)
          .max(SCREENSHOT_DIMENSION.max)
          .default(SCREENSHOT_DIMENSION.default)
          .describe(
            `Maximum compared width in pixels (default ${SCREENSHOT_DIMENSION.default}); long pages keep their full height.`,
          ),
      },
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async ({ url, nodeId, implementationImage, maxDimension }) => {
      try {
        const { ids, target } = resolveAssetTarget(context, url, nodeId);
        // 整稿对比也需要图层数据，才能知道哪些区域是缺图占位。
        const whole =
          target === (ids.fileId ?? ids.dirId) ? await loadDesignIfPresent(context, url) : null;
        const { design, reader } = whole ?? (await loadAssetDesign(context, url, target));
        const { images, unverified } = findMissingImages(reader);
        const { diffImage, ...comparison } = await compareScreenshot(
          design,
          target,
          implementationImage,
          maxDimension,
          assetDependencies(context, reader),
          [...images, ...unverified].map((layer) => layer.nodeId),
        );
        return {
          content: [...ok(comparison).content, ...(diffImage ? [imageBlock(diffImage)] : [])],
        };
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    "moonvy_list_slices",
    {
      title: "List marked Moonvy slices",
      description:
        "List slices marked in the design, with their exact node IDs, frame and available source variants and ratios.",
      inputSchema: { url: designUrlSchema, frameId: frameIdSchema },
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    tool(async ({ url, frameId }) => {
      const { reader } = await loadDesign(context, url);
      const slices = listSlices(reader, frameId);
      return { count: slices.length, slices };
    }),
  );

  server.registerTool(
    "moonvy_export_slices",
    {
      title: "Batch export Moonvy slices",
      description:
        "Export marked slices as PNG, JPEG, WebP, AVIF, JPEG XL, SVG and single-page PDF at the requested scales. Returns per-file paths, dimensions and status. layerFit appears when the image does not match the layer box (layerWidth x layerHeight, in the same pixels): never stretch it to the box. cropped is smaller, because the artboard edge cut it or only visible pixels were kept; overflow includes shadows outside the box. The offset is not in the data: find it in moonvy_get_screenshot, and report content cut off by the artboard as missing. Existing files are never overwritten: identical ones are reused with status unchanged, so scales can be added later under the same name, and a name taken by a different picture at any scale gets a numeric suffix.",
      inputSchema: {
        url: designUrlSchema,
        frameId: frameIdSchema,
        nodeIds: z
          .array(z.string().min(1))
          .min(1)
          .optional()
          .describe("Exact node IDs to export; omit to export every marked slice in scope."),
        outputDir: outputDirSchema.describe(
          "Absolute directory the exported files are written to.",
        ),
        formats: z
          .array(sliceFormatSchema)
          .min(1)
          .default(["png"])
          .describe("Output formats (default png). SVG is exported once per slice."),
        scales: z
          .array(sliceScaleSchema)
          .min(1)
          .optional()
          .describe(
            "Density factors for raster and PDF output, relative to logical size (a 28px icon in a @2x design is 14px at 1). Defaults: web [1], ios [2, 3], android [2, 3, 4]. For web, include 2 or 3 so phones stay sharp.",
          ),
        platform: platformSchema.describe(
          "Target platform. android writes drawable-<density>/ folders with valid resource names (one raster format per call); web and ios use @2x style suffixes.",
        ),
        rename: z
          .record(z.string(), z.string().min(1))
          .optional()
          .describe("Map of node ID to filename stem, without extension."),
        groupByFrame: z
          .boolean()
          .default(false)
          .describe("Write each frame's slices into a <frameName>_<frameId> subdirectory."),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    tool(
      async ({
        url,
        frameId,
        nodeIds,
        outputDir,
        formats,
        scales,
        rename,
        groupByFrame,
        platform,
      }) => {
        const { design, reader } = await loadDesign(context, url);
        return exportSlices(
          design,
          {
            frameId,
            // 模型看到的可能是短 ID，导出逻辑只认完整 ID。
            nodeIds: nodeIds?.map(reader.fullId),
            outputDir,
            formats,
            scales,
            rename:
              rename &&
              Object.fromEntries(
                Object.entries(rename).map(([id, name]) => [reader.fullId(id), name]),
              ),
            groupByFrame,
            platform: platform ?? context.defaultPlatform,
          },
          assetDependencies(context, reader),
        );
      },
    ),
  );

  server.registerTool(
    "moonvy_download_asset",
    {
      title: "Download Moonvy asset",
      description:
        "Download a slice, a layer snapshot, an image fill, or a whole design file/preview into a local directory.",
      inputSchema: {
        url: designUrlSchema,
        nodeId: z
          .string()
          .min(1)
          .describe(
            "Layer ID (such as 4:1224, or a UUID in Sketch designs), or a top-level Moonvy file UUID.",
          ),
        type: assetTypeSchema
          .optional()
          .describe("Asset kind; inferred from the layer when omitted."),
        sliceFormat: z
          .string()
          .min(1)
          .optional()
          .describe("Slice variant such as svg, base or max (only for type 'slice')."),
        filename: z.string().min(1).optional().describe("Optional local filename."),
        outputDir: outputDirSchema.describe(
          "Absolute directory the asset is written to. Existing files are preserved and a numeric suffix is used on collision.",
        ),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    tool(async ({ url, nodeId, type, sliceFormat, filename, outputDir }) => {
      const { design, reader } = await loadAssetDesign(context, url, nodeId);
      return downloadAsset(
        design,
        nodeId,
        { type, sliceFormat, filename, outputDir },
        assetDependencies(context, reader),
      );
    }),
  );

  server.registerTool(
    "moonvy_get_screenshot",
    {
      title: "Get Moonvy screenshot",
      description:
        "Return a rendered image of a layer, or of the whole design when nodeId is omitted, to check the overall look before and after implementing. The result includes renderedScope: node, ancestor-crop, ancestor-full or file-preview, plus sourceNodeId and exact. If the layer has no snapshot of its own, it is cropped out of the nearest ancestor's (renderedScope=ancestor-crop), so overlapping layers are visible too. exact=false means the image shows more or less than the layer: it is partly outside the artboard, or could not be located and the whole ancestor is returned. A page too long to read at this size is split into several images from top to bottom: images gives the y of each one, and nextSegment is set when more remain. This image is for visual comparison, never a replacement source asset.",
      inputSchema: {
        url: designUrlSchema,
        nodeId: z
          .string()
          .min(1)
          .optional()
          .describe("Optional layer ID from moonvy_list_layers or moonvy_get_tree."),
        maxDimension: z
          .number()
          .int()
          .min(64)
          .max(SCREENSHOT_DIMENSION.max)
          .default(SCREENSHOT_DIMENSION.default)
          .describe(
            `Longest edge in pixels (default ${SCREENSHOT_DIMENSION.default}); long pages are split into segments of this height.`,
          ),
        fromSegment: z
          .number()
          .int()
          .min(1)
          .default(1)
          .describe("First segment to return for a long page (default 1)."),
      },
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async ({ url, nodeId, maxDimension, fromSegment }) => {
      try {
        const { target } = resolveAssetTarget(context, url, nodeId);
        const { design, reader } = await loadAssetDesign(context, url, target);
        const { images, segments, ...info } = await getSegmentedScreenshot(
          design,
          target,
          maxDimension,
          assetDependencies(context, reader),
          fromSegment,
        );
        const next = fromSegment + images.length;
        return {
          content: [
            ...ok({
              ...info,
              ...(segments > 1
                ? {
                    segments,
                    images: images.map(({ y, height }) => ({ y, height })),
                    ...(next <= segments ? { nextSegment: next } : {}),
                  }
                : {}),
            }).content,
            ...images.map(({ data }) => imageBlock(data)),
          ],
        };
      } catch (error) {
        return fail(error);
      }
    },
  );

  server.registerTool(
    "moonvy_inspect_region",
    {
      title: "Inspect a region of a Moonvy design",
      description: `Find out which layer is which in the picture. Returns one area twice, clean and with numbered boxes, plus the matching layers with ID, name, text and bounds in source px from the artboard's top left. Pass either region, to number the innermost layers in it, or nodeIds, to show those layers together. At most ${MAX_MARKS} layers are numbered: follow hint when it is present. notMarked lists rotated layers whose area is unknown. Then read exact styles with moonvy_get_ui_spec. For visual reference only, never a source asset.`,
      inputSchema: {
        url: designUrlSchema,
        region: z
          .object({
            x: z.number(),
            y: z.number(),
            width: z.number().positive(),
            height: z.number().positive(),
          })
          .optional()
          .describe(
            "Area in source px from the artboard's top left, the same coordinates as the outline of moonvy_get_design.",
          ),
        frameId: frameIdSchema.describe(
          "Artboard that region refers to; required when the design has several.",
        ),
        nodeIds: z
          .array(z.string().min(1))
          .min(1)
          .max(MAX_MARKS)
          .optional()
          .describe("Layers of one artboard to show and number, in this order."),
        maxDimension: z
          .number()
          .int()
          .min(64)
          .max(SCREENSHOT_DIMENSION.max)
          .default(SCREENSHOT_DIMENSION.default)
          .describe(`Longest edge in pixels (default ${SCREENSHOT_DIMENSION.default}).`),
      },
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async ({ url, region, frameId, nodeIds, maxDimension }) => {
      try {
        const target = nodeIds ? { nodeIds } : region && { region, frameId };
        if (!target || (nodeIds && region)) {
          throw new MoonvyError("VALIDATION", "Pass either region or nodeIds, not both.");
        }
        const { design, reader } = await loadDesign(context, url);
        const { clean, marked, ...info } = await inspectRegion(
          design,
          target,
          maxDimension,
          assetDependencies(context, reader),
        );
        return {
          content: [...ok(info).content, ...[clean, marked].map(imageBlock)],
        };
      } catch (error) {
        return fail(error);
      }
    },
  );
};
