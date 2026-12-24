import { z } from "zod";

import {
  ASSET_TYPES,
  LISTING_LIMITS,
  PLATFORMS,
  RESPONSE_CHARS,
  SLICE_FORMATS,
  SLICE_SCALES,
  TRAVERSAL_LIMITS,
} from "../constants";

/**
 * Claude Code 默认把较长的工具结果转存为文件；该声明让调用方提高 `maxChars` 后
 * 结果仍直接进入上下文。其他客户端会忽略。
 */
export const LARGE_RESULT_META = { "anthropic/maxResultSizeChars": RESPONSE_CHARS.max };

/** 月维链接，具体校验见 `parseMoonvyUrl`。 */
export const designUrlSchema = z
  .string()
  .min(1)
  .describe(
    "Moonvy URL such as https://moonvy.com/project/<projectId>/<dirId>/<fileId>. " +
      "A project or directory URL only works for moonvy_list_pages, moonvy_audit_project, moonvy_review_designs, moonvy_get_folder_layers and moonvy_sync_project.",
  );

export const frameIdSchema = z
  .string()
  .min(1)
  .optional()
  .describe(
    "Optional frame (artboard) ID from moonvy_get_design; restricts the scope to that frame.",
  );

export const scopeNodeIdSchema = z
  .string()
  .min(1)
  .optional()
  .describe(
    "Optional layer ID; restricts the scope to that layer's subtree and takes precedence over frameId.",
  );

export const platformSchema = z
  .enum(PLATFORMS)
  .optional()
  .describe(
    "Target platform. web: CSS in px/rpx. android / ios: structured styles in dp / pt, no CSS. Defaults to the server's MOONVY_PLATFORM (web unless configured).",
  );

export const detailSchema = z
  .enum(["compact", "full"])
  .default("compact")
  .describe(
    "compact (default): one style per node, repeated styles hoisted into sharedStyles and referenced by styleRef, artwork inside slices collapsed to childCount. full: every layer and raw style field, roughly 5-10x larger.",
  );

export const formatSchema = z
  .enum(["json", "tree"])
  .default("json")
  .describe(
    'tree is recommended for reading and much smaller: one JSON line with every other field, then "TREE" and one indented line per layer as [type] "name" #id key=value. Omitted names were auto-generated or equal the text. IDs may be shortened; every tool accepts them as they are. sameAs=#id means identical to that layer except for IDs, names and position (at); pass its own ID as nodeId to expand it.',
  );

export const maxCharsSchema = z
  .number()
  .int()
  .min(RESPONSE_CHARS.min)
  .max(RESPONSE_CHARS.max)
  .default(RESPONSE_CHARS.default)
  .describe(
    `Maximum response size in characters (default ${RESPONSE_CHARS.default}). When reached, the deepest layers are left out first and truncatedBy is "maxChars"; read those layers with nodeId instead of raising it. Long lists may be shortened too: omittedItems counts the entries left out of each.`,
  );

export const workspaceDirSchema = z
  .string()
  .min(1)
  .describe("Absolute path of the app project root; index lives in <workspaceDir>/.moonvy-mcp/.");

export const componentsWorkspaceSchema = z
  .string()
  .min(1)
  .optional()
  .describe(
    "Optional absolute path of the app project root. Adds codeComponents and codeTokens: design components and named styles mapped to existing code in <workspaceDir>/.moonvy-mcp/ (see moonvy_map_code), plus unmappedComponents and unmappedTokens. In compact output mapped components are not expanded.",
  );

export const maxNodesSchema = z
  .number()
  .int()
  .min(1)
  .max(TRAVERSAL_LIMITS.hardMaxNodes)
  .default(TRAVERSAL_LIMITS.defaultMaxNodes)
  .describe(`Maximum number of layers to return (default ${TRAVERSAL_LIMITS.defaultMaxNodes}).`);

export const includeHiddenSchema = z
  .boolean()
  .default(false)
  .describe("Include layers hidden in the design.");

export const outputDirSchema = z
  .string()
  .min(1)
  .describe("Absolute path of an existing or creatable local directory.");

export const sliceFormatSchema = z.enum(SLICE_FORMATS);
export const sliceScaleSchema = z.literal([...SLICE_SCALES]);
export const assetTypeSchema = z.enum(ASSET_TYPES);

export const listingLimitSchema = z
  .number()
  .int()
  .min(1)
  .max(LISTING_LIMITS.hardMaxLimit)
  .default(LISTING_LIMITS.defaultLimit)
  .describe(`Maximum number of entries to return (default ${LISTING_LIMITS.defaultLimit}).`);

export const maxApiPagesSchema = z
  .number()
  .int()
  .min(1)
  .max(LISTING_LIMITS.hardMaxApiPages)
  .default(LISTING_LIMITS.defaultMaxApiPages)
  .describe(
    `Maximum number of API pages to request (default ${LISTING_LIMITS.defaultMaxApiPages}).`,
  );

export const implementationImageSchema = z
  .string()
  .min(1)
  .describe(
    "Implementation screenshot as an absolute local image path, data URL or base64 string.",
  );
