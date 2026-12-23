import { z } from "zod";

import { downloadAsset } from "../core/assets";
import { exportSlices, listSlices } from "../core/slices";
import { loadAssetDesign, loadDesign } from "./load";
import { tool } from "./response";
import {
  assetTypeSchema,
  designUrlSchema,
  frameIdSchema,
  outputDirSchema,
  sliceFormatSchema,
  sliceScaleSchema,
} from "./schemas";
import type { ToolContext, ToolModule } from "./types";

/** 切图与资源工具。 */
export const registerAssetTools: ToolModule = (server, context: ToolContext) => {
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
        "Export marked slices as PNG, JPEG, WebP, AVIF, JPEG XL, SVG and single-page PDF at the requested scales. Returns per-file paths, dimensions and status. Existing files are never overwritten; colliding names get a numeric suffix.",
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
          .default([1])
          .describe("Scale factors for raster and PDF output (default 1)."),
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
    tool(async ({ url, frameId, nodeIds, outputDir, formats, scales, rename, groupByFrame }) => {
      const { design, reader } = await loadDesign(context, url);
      return exportSlices(
        design,
        { frameId, nodeIds, outputDir, formats, scales, rename, groupByFrame },
        { reader, fetchImpl: context.fetchImpl },
      );
    }),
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
          .describe("Layer ID such as 4:1224, or a top-level Moonvy file UUID."),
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
        { reader, fetchImpl: context.fetchImpl },
      );
    }),
  );
};
