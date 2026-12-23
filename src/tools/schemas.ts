import { z } from "zod";

import {
  ASSET_TYPES,
  LISTING_LIMITS,
  PLATFORMS,
  SLICE_FORMATS,
  SLICE_SCALES,
  TRAVERSAL_LIMITS,
} from "../constants";

/** 月维链接，具体校验见 `parseMoonvyUrl`。 */
export const designUrlSchema = z
  .string()
  .min(1)
  .describe(
    "Moonvy URL such as https://moonvy.com/project/<projectId>/<dirId>/<fileId>. " +
      "A project or directory URL works for moonvy_list_pages only.",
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
