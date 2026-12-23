import { z } from "zod";

import { TRAVERSAL_LIMITS } from "../constants";
import { MoonvyError } from "../errors";
import { loadDesign } from "./load";
import { tool } from "./response";
import { designUrlSchema, frameIdSchema, includeHiddenSchema, maxNodesSchema } from "./schemas";
import type { ToolModule } from "./types";

const nodeIdSchema = z
  .string()
  .min(1)
  .describe("Layer ID such as 4:1224, taken from moonvy_list_layers or moonvy_get_tree.");

const maxDepthSchema = z
  .number()
  .int()
  .min(0)
  .max(TRAVERSAL_LIMITS.hardMaxDepth)
  .default(TRAVERSAL_LIMITS.defaultMaxDepth)
  .describe(`Maximum nesting depth to return (default ${TRAVERSAL_LIMITS.defaultMaxDepth}).`);

/** 随 UI 规格返回的使用说明。 */
const IMPLEMENTATION_NOTES = [
  "Prefer the returned exact CSS values over visual guessing.",
  "Layout numbers use source px; `units` describes the CSS length conversion. Mobile artboards default to rpx, e.g. a 375px artboard maps onto 750rpx (1px = 2rpx).",
  "Percentage line heights and gradient positions are ratios and are not multiplied by the px/rpx scale.",
  "relativeX/relativeY are relative to the parent layer; `coordinateSpace` tells whether they were already local.",
  "Spacing tokens are inferred from parent padding and positive gaps between siblings.",
  "Use moonvy_download_asset for slice, snapshot or image-fill nodes.",
] as const;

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
        maxNodes: maxNodesSchema,
        includeHidden: includeHiddenSchema,
      },
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    tool(async ({ url, frameId, maxNodes, includeHidden }) => {
      const { reader } = await loadDesign(context, url);
      return reader.flatten({ frameId, maxNodes, includeHidden });
    }),
  );

  server.registerTool(
    "moonvy_get_node_style",
    {
      title: "Get exact Moonvy node style",
      description:
        "Return one layer's size, parent-relative position, fills, typography, borders, radius, effects and directly usable CSS declarations.",
      inputSchema: { url: designUrlSchema, nodeId: nodeIdSchema },
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    tool(async ({ url, nodeId }) => {
      const { reader } = await loadDesign(context, url);
      const found = reader.findNode(nodeId);
      if (!found) throw new MoonvyError("NOT_FOUND", `Node ${nodeId} was not found in the design.`);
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
        "Return the nested layer tree. Styles include exact values and CSS. Limit depth and node count to keep the model context compact.",
      inputSchema: {
        url: designUrlSchema,
        frameId: frameIdSchema,
        withStyle: z.boolean().default(true).describe("Include the full style of every node."),
        maxDepth: maxDepthSchema,
        maxNodes: maxNodesSchema,
        includeHidden: includeHiddenSchema,
      },
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    tool(async ({ url, frameId, withStyle, maxDepth, maxNodes, includeHidden }) => {
      const { reader } = await loadDesign(context, url);
      return reader.buildTree({ frameId, withStyle, maxDepth, maxNodes, includeHidden });
    }),
  );

  server.registerTool(
    "moonvy_extract_tokens",
    {
      title: "Extract Moonvy design tokens",
      description:
        "Extract reusable colors, gradients, fonts, text metrics, radii, inferred spacing and shadows from a whole design.",
      inputSchema: { url: designUrlSchema },
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    tool(async ({ url }) => (await loadDesign(context, url)).reader.extractTokens()),
  );

  server.registerTool(
    "moonvy_get_ui_spec",
    {
      title: "Get frontend-ready Moonvy UI spec",
      description:
        "Recommended for frontend development: return design metadata, design tokens and a styled layer tree in one response. Use frameId, maxDepth and maxNodes to control the response size.",
      inputSchema: {
        url: designUrlSchema,
        frameId: frameIdSchema,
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
        includeHidden: includeHiddenSchema,
      },
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    tool(async ({ url, frameId, maxDepth, maxNodes, includeHidden }) => {
      const { design, reader } = await loadDesign(context, url);
      const tree = reader.buildTree({
        frameId,
        withStyle: true,
        maxDepth,
        maxNodes,
        includeHidden,
      });
      return {
        source: design.ids,
        design: reader.extractDesignMeta(design.node),
        tokens: reader.extractTokens(),
        ...tree,
        implementationNotes: IMPLEMENTATION_NOTES,
      };
    }),
  );
};
