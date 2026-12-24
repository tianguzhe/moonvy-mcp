import { mkdir } from "node:fs/promises";
import { extname, join } from "node:path";

import { DOWNLOAD_STALL_MS, DOWNLOAD_TIMEOUT_MS, MAX_ASSET_BYTES } from "../constants";
import { isMoonvyError, MoonvyError } from "../errors";
import type { AssetType, DesignData, GenomeNode } from "../types/moonvy";
import { sanitizeFilename } from "../utils/filename";
import { resolveOutputDir, writeFileExclusive } from "../utils/fs";
import { asRecord, getString, isRecord, records, stringify } from "../utils/record";
import { createTtlCache, type TtlCache } from "./cache";
import { fillToCss } from "./genome/fill";
import type { GenomeReader } from "./genome/reader";
import { isUnslicedBitmap } from "./genome/style";
import { assertAllowedDownloadUrl, requestBytes, type BytesResponse, type Fetch } from "./http";

/** 月维文件存储地址，数据中缺少 URL 时使用。 */
const FILE_STORAGE_ORIGIN = "https://fs.moonvy.com";
const EXTENSION_RE = /\.(svg|png|jpe?g|webp|gif|avif|jxl)$/i;

/** Content-Type 到扩展名的映射。 */
const CONTENT_TYPE_EXTENSIONS: readonly [string, string][] = [
  ["svg", ".svg"],
  ["png", ".png"],
  ["jpeg", ".jpg"],
  ["webp", ".webp"],
  ["avif", ".avif"],
  ["jxl", ".jxl"],
];

const MAX_CACHED_ASSET_BYTES = 10 * 1024 * 1024;

export interface AssetCacheStats {
  entries: number;
  hits: number;
  misses: number;
  inflightDedupes: number;
  requests: number;
  errors: number;
  averageLatencyMs: number | null;
  lastLatencyMs: number | null;
  lastActivityAt: string | null;
}

export interface AssetCache {
  get: (url: string) => BytesResponse | undefined;
  set: (url: string, response: BytesResponse) => void;
  recordInflightDedupe: () => void;
  recordRequest: () => number;
  recordResult: (startedAt: number, failed: boolean) => void;
  clear: () => void;
  stats: () => AssetCacheStats;
}

export const createAssetCache = (ttlMs: number, maxEntries = 16): AssetCache => {
  const cache: TtlCache<string, BytesResponse> = createTtlCache({ ttlMs, maxEntries });
  const metrics = {
    hits: 0,
    misses: 0,
    inflightDedupes: 0,
    requests: 0,
    errors: 0,
    totalLatencyMs: 0,
    lastLatencyMs: null as number | null,
    lastActivityAt: null as string | null,
  };
  return {
    get: (url) => {
      const value = cache.get(url);
      if (value) metrics.hits += 1;
      else metrics.misses += 1;
      return value;
    },
    set: (url, response) => {
      if (response.bytes.byteLength <= MAX_CACHED_ASSET_BYTES) cache.set(url, response);
    },
    recordInflightDedupe: () => {
      metrics.inflightDedupes += 1;
    },
    recordRequest: () => {
      const startedAt = Date.now();
      metrics.requests += 1;
      metrics.lastActivityAt = new Date(startedAt).toISOString();
      return startedAt;
    },
    recordResult: (startedAt, failed) => {
      const duration = Math.max(0, Date.now() - startedAt);
      metrics.totalLatencyMs += duration;
      metrics.lastLatencyMs = duration;
      if (failed) metrics.errors += 1;
    },
    clear: () => cache.clear(),
    stats: () => ({
      entries: cache.size,
      hits: metrics.hits,
      misses: metrics.misses,
      inflightDedupes: metrics.inflightDedupes,
      requests: metrics.requests,
      errors: metrics.errors,
      averageLatencyMs:
        metrics.requests === 0
          ? null
          : Number((metrics.totalLatencyMs / metrics.requests).toFixed(2)),
      lastLatencyMs: metrics.lastLatencyMs,
      lastActivityAt: metrics.lastActivityAt,
    }),
  };
};

/** 资源的下载地址与文件名。 */
export interface AssetSource {
  type: AssetType;
  name: string;
  /** 实际持有资源的图层；快照可能来自祖先图层，文件资源为 null。 */
  ownerId: string | null;
  url: string;
  /** 按资源类型推断的扩展名，响应的 Content-Type 优先。 */
  extension: string;
}

export interface DownloadAssetOptions {
  /** 资源类型，省略时按图层推断。 */
  type?: AssetType;
  /** 切图变体，默认 `svg`。 */
  sliceFormat?: string;
  /** 本地文件名，省略时取图层名。 */
  filename?: string;
  /** 输出目录的绝对路径。 */
  outputDir: string;
}

export interface DownloadedAsset {
  success: true;
  path: string;
  filename: string;
  bytes: number;
  contentType: string;
  type: AssetType;
}

/** 可注入的依赖。 */
export interface AssetDependencies {
  /** 用于定位图层及其父图层。 */
  reader: Pick<GenomeReader, "findNode">;
  fetchImpl?: Fetch;
  assetCache?: AssetCache;
  assetInflight?: Map<string, Promise<BytesResponse>>;
}

/** 解析文件哈希对应的下载地址。 */
export const assetUrl = (nodeMeta: unknown, genome: unknown, hash: string): string => {
  const metaAssets = asRecord(asRecord(asRecord(nodeMeta).meta).assets);
  const images = asRecord(asRecord(genome).images);
  return (
    getString(metaAssets[hash]) ??
    getString(asRecord(images[hash]).url) ??
    `${FILE_STORAGE_ORIGIN}/${encodeURIComponent(hash)}`
  );
};

/** 依次从 Content-Type、URL 中推断扩展名。 */
export const assetExtension = (url: string, contentType: string, fallback = ""): string => {
  for (const [hint, extension] of CONTENT_TYPE_EXTENSIONS) {
    if (contentType.includes(hint)) return extension;
  }
  try {
    return EXTENSION_RE.exec(new URL(url).pathname)?.[0]?.toLowerCase() ?? fallback;
  } catch {
    return fallback;
  }
};

const readHash = (source: unknown): string | null =>
  getString(asRecord(source).id) ?? getString(asRecord(source).hash);

/** 定位实际持有资源的图层；快照通常存放在祖先图层上，需要逐级向上查找。 */
const resolveLayerAsset = (
  design: Pick<DesignData, "genome"> & { node: GenomeNode },
  layer: GenomeNode,
  reader: Pick<GenomeReader, "findNode">,
  requestedType?: AssetType,
  sliceFormat?: string,
): AssetSource => {
  if (requestedType === "file") {
    throw new MoonvyError(
      "VALIDATION",
      'Asset type "file" is only available for top-level Moonvy file IDs.',
    );
  }

  const type: AssetType =
    requestedType ??
    (isRecord(layer.slices)
      ? "slice"
      : layer.snapshot || layer.snapshotPreview
        ? "snapshot"
        : "image");

  let hash: string | null = null;
  let extension = "";
  let owner = layer;

  if (type === "slice") {
    const format = sliceFormat ?? "svg";
    const slices = asRecord(layer.slices);
    const source = slices[format] ?? slices.max ?? slices.base;
    hash = readHash(source);
    extension = format === "svg" ? ".svg" : ".png";
  } else if (type === "snapshot") {
    hash = getString(layer.snapshot) ?? getString(layer.snapshotPreview);
    while (!hash) {
      const parent = reader.findNode(stringify(owner.id ?? owner.nodeId))?.parent;
      if (!parent) break;
      owner = parent;
      hash = getString(parent.snapshot) ?? getString(parent.snapshotPreview);
    }
    extension = ".png";
  } else {
    const fill = records(layer.fills).find((candidate) => candidate.type === "image");
    hash = fill ? (getString(fill.imageHash) ?? readHash(fill)) : null;
    const imageType = hash
      ? getString(asRecord(asRecord(asRecord(design.genome).images)[hash]).type)
      : null;
    extension = imageType ? `.${imageType}` : ".png";
  }

  if (!hash) {
    if (
      type === "image" &&
      (isUnslicedBitmap(layer) ||
        records(layer.fills).some((fill) => fillToCss(fill) === "image:unknown"))
    ) {
      throw new MoonvyError(
        "NOT_FOUND",
        `The picture in node ${stringify(layer.id ?? layer.nodeId)} has no source file because the layer is not marked as a slice in Moonvy. Do not substitute a lookalike: record it with moonvy_record_missing_images so the UI designer can mark it as a slice and re-upload.`,
      );
    }
    throw new MoonvyError(
      "NOT_FOUND",
      `Node ${stringify(layer.id ?? layer.nodeId)} does not expose a ${type} asset.`,
    );
  }

  return {
    type,
    name: stringify(owner.name ?? layer.name, "asset"),
    ownerId: stringify(owner.id ?? owner.nodeId),
    url: assetUrl(design.node, design.genome, hash),
    extension,
  };
};

/** 解析顶层文件（源文件或预览图）的下载地址。 */
const resolveFileAsset = (node: GenomeNode, requestedType: AssetType): AssetSource => {
  const preview = asRecord(node.preview);
  const url =
    requestedType === "snapshot"
      ? (getString(preview.large) ?? getString(preview.normal))
      : (getString(asRecord(asRecord(node.files).file).url) ??
        getString(preview.large) ??
        getString(preview.normal));
  if (!url) {
    throw new MoonvyError("NOT_FOUND", "The Moonvy node has no downloadable file or preview.");
  }
  return {
    type: requestedType,
    name: stringify(node.name, "asset"),
    ownerId: null,
    url,
    extension: "",
  };
};

/** 先按图层查找，找不到再视为文件 ID；Sketch 图层与文件都用 UUID，无法从格式区分。 */
export const resolveAssetSource = (
  design: Pick<DesignData, "genome"> & { node: GenomeNode },
  nodeId: string,
  options: Pick<DownloadAssetOptions, "type" | "sliceFormat">,
  reader: Pick<GenomeReader, "findNode">,
): AssetSource => {
  const found = reader.findNode(nodeId);
  if (!found && !nodeId.includes(":")) {
    const type = options.type ?? "file";
    if (type !== "file" && type !== "snapshot") {
      throw new MoonvyError(
        "VALIDATION",
        `Asset type "${type}" requires a layer ID such as 4:1224; only "file" and "snapshot" apply to file IDs.`,
      );
    }
    return resolveFileAsset(design.node, type);
  }

  if (!found)
    throw new MoonvyError("NOT_FOUND", `Node ${nodeId} was not found in the design genome.`);
  return resolveLayerAsset(design, found.node, reader, options.type, options.sliceFormat);
};

/** 从白名单域名下载资源。 */
export const fetchAsset = async (
  url: string,
  fetchImpl: Fetch = globalThis.fetch,
  assetCache?: AssetCache,
  assetInflight?: Map<string, Promise<BytesResponse>>,
): Promise<BytesResponse> => {
  const startedAt = assetCache?.recordRequest();
  let failed = false;
  try {
    assertAllowedDownloadUrl(url);
    const cached = assetCache?.get(url);
    if (cached) return cached;
    const pending = assetInflight?.get(url);
    if (pending) {
      assetCache?.recordInflightDedupe();
      return pending;
    }
    const load = requestBytes(
      url,
      {
        timeoutMs: DOWNLOAD_TIMEOUT_MS,
        stallMs: DOWNLOAD_STALL_MS,
        maxBytes: MAX_ASSET_BYTES,
        label: "Asset download",
      },
      fetchImpl,
    );
    assetInflight?.set(url, load);
    try {
      const response = await load;
      assetCache?.set(url, response);
      return response;
    } finally {
      if (assetInflight?.get(url) === load) assetInflight.delete(url);
    }
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    if (startedAt !== undefined) assetCache?.recordResult(startedAt, failed);
  }
};

/** `writeFileExclusive` 会包装系统错误，原始错误码在 `cause` 上。 */
const isFileExistsError = (error: unknown): boolean =>
  isMoonvyError(error) && asRecord(error.cause).code === "EEXIST";

/** 下载切图、快照、图片填充或整个文件到本地目录。抛出 `VALIDATION`、`NOT_FOUND`、`HTTP_ERROR`、`LIMIT_EXCEEDED`。 */
export const downloadAsset = async (
  design: Pick<DesignData, "genome"> & { node: GenomeNode },
  nodeId: string,
  options: DownloadAssetOptions,
  deps: AssetDependencies,
): Promise<DownloadedAsset> => {
  const outputDir = resolveOutputDir(options.outputDir);
  const asset = resolveAssetSource(design, nodeId, options, deps.reader);

  const response = await fetchAsset(asset.url, deps.fetchImpl, deps.assetCache, deps.assetInflight);

  const ALLOWED_EXT = new Set([
    ".png",
    ".jpg",
    ".jpeg",
    ".webp",
    ".avif",
    ".svg",
    ".pdf",
    ".jxl",
    ".json",
    ".gif",
  ]);
  let extension = assetExtension(asset.url, response.contentType, asset.extension);
  if (extension && !ALLOWED_EXT.has(extension.toLowerCase())) extension = "";
  let filename = sanitizeFilename(options.filename ?? asset.name);
  const givenExt = extname(filename).toLowerCase();
  if (givenExt && !ALLOWED_EXT.has(givenExt))
    filename = filename.slice(0, -givenExt.length) + (extension || ".bin");
  else if (!givenExt) filename += extension;

  await mkdir(outputDir, { recursive: true });
  // 不覆盖已有文件：重名自动加后缀。
  const ext = extname(filename);
  const stem = ext ? filename.slice(0, -ext.length) : filename;
  let outputPath = join(outputDir, filename);
  for (let i = 1; ; i += 1) {
    try {
      await writeFileExclusive(outputPath, response.bytes);
      break;
    } catch (e) {
      if (!isFileExistsError(e) || i > 999) throw e;
      filename = `${stem}_${i}${ext}`;
      outputPath = join(outputDir, filename);
    }
  }

  return {
    success: true,
    path: outputPath,
    filename,
    bytes: response.bytes.byteLength,
    contentType: response.contentType,
    type: asset.type,
  };
};
