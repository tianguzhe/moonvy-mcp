import { gunzipSync, inflateSync } from "node:zlib";

import type { MoonvyConfig } from "../config";
import {
  API_TIMEOUT_MS,
  DEFAULT_MAX_DESIGN_CACHE_ENTRIES,
  DOWNLOAD_STALL_MS,
  DOWNLOAD_TIMEOUT_MS,
  LISTING_LIMITS,
  MAX_API_RESPONSE_BYTES,
} from "../constants";
import { MoonvyError } from "../errors";
import type {
  DesignData,
  Genome,
  JsonObject,
  MoonvyIds,
  ProjectNode,
  ProjectNodeListing,
} from "../types/moonvy";
import { toPositiveInteger } from "../utils/number";
import { asRecord, getString, isRecord, pickDefined, stringify } from "../utils/record";
import { createTtlCache, type TtlCache } from "./cache";
import { assertAllowedDownloadUrl, requestBytes, postJson, type Fetch } from "./http";
import { buildMoonvyUrl, parseMoonvyUrl } from "./url";

export interface ListingOptions {
  /** 返回的节点数量上限。 */
  limit?: number;
  /** API 请求次数上限。 */
  maxApiPages?: number;
}

/** 客户端依赖，`fetchImpl` 与 `now` 可注入。 */
export interface MoonvyClientDependencies {
  config: MoonvyConfig;
  fetchImpl?: Fetch;
  now?: () => number;
}

/** 月维 API 客户端。 */
export interface MoonvyClient {
  /** 校验链接并提取 ID，不需要令牌。 */
  parseUrl: (url: string) => MoonvyIds;
  /** 获取单个节点的完整详情。 */
  fetchNodeFull: (projectId: string, nodeId: string) => Promise<JsonObject>;
  /** 列出项目或目录下的文件夹与文件。 */
  listProjectNodes: (url: string, options?: ListingOptions) => Promise<ProjectNodeListing>;
  /** 加载设计文件的元数据与 genome，genome 会缓存。 */
  getDesignData: (url: string) => Promise<DesignData>;
  /** 清空 genome 缓存。 */
  clearCache: () => void;
  /** 返回缓存命中与并发去重统计，不包含设计内容或凭据。 */
  getCacheStats: () => CacheStats;
}

export interface CacheStats {
  design: CacheBucketStats;
  listing: CacheBucketStats;
}

export interface CacheBucketStats {
  entries: number;
  hits: number;
  misses: number;
  hitRate: number | null;
  inflightDedupes: number;
  requests: number;
  errors: number;
  averageLatencyMs: number | null;
  lastLatencyMs: number | null;
  lastActivityAt: string | null;
}

/** 需要继续列出子节点的类型。 */
const CONTAINER_TYPES = new Set(["any", "dir", "directory", "folder"]);
const BOM = /^\uFEFF/;

/** 区分秒级与毫秒级时间戳的阈值。 */
const MAX_UNIX_SECONDS = 10_000_000_000;

const normalizeTime = (value: unknown): string | null => {
  if (typeof value === "number" && Number.isFinite(value)) {
    const millis = value > MAX_UNIX_SECONDS ? value : value * 1000;
    return new Date(millis).toISOString();
  }
  return typeof value === "string" && value !== "" ? value : null;
};

/** 从 `{ data: { node } }` 之类的响应结构中取出节点。 */
const unwrapNode = (value: unknown): JsonObject => {
  const root = asRecord(value);
  const data = asRecord(root.data);
  const result = asRecord(root.result);
  const candidates = [
    root,
    data,
    result,
    asRecord(data.data),
    asRecord(result.data),
    asRecord(root.node),
    asRecord(data.node),
  ].filter(isRecord);
  const meaningful = candidates.find(
    (candidate) => candidate.files || candidate.preview || candidate.meta,
  );
  return meaningful ?? candidates.find((candidate) => candidate.id || candidate.nodeId) ?? root;
};

/** 从各种列表响应结构中取出数组。 */
const extractItems = (response: unknown): unknown[] => {
  const root = asRecord(response);
  const data = asRecord(root.data);
  const result = asRecord(root.result);
  const candidates: unknown[] = [
    response,
    root.data,
    root.result,
    root.list,
    root.items,
    root.records,
    root.rows,
    data.list,
    data.items,
    data.records,
    data.rows,
    result.list,
    result.items,
    result.records,
  ];
  return candidates.find(Array.isArray) ?? [];
};

/** 判断是否还有下一页。 */
const hasMorePages = (response: unknown, pageIndex: number, itemCount: number): boolean => {
  for (const container of [
    asRecord(response),
    asRecord(asRecord(response).data),
    asRecord(asRecord(response).result),
  ]) {
    if (container.hasNext === false || container.hasMore === false) return false;
    const totalPages = Number(container.totalPages ?? container.pageCount);
    if (Number.isFinite(totalPages) && totalPages > 0 && pageIndex + 1 >= totalPages) return false;
    const pageSize = Number(container.pageSize ?? container.limit);
    if (Number.isFinite(pageSize) && pageSize > 0 && itemCount < pageSize) return false;
  }
  return itemCount > 0;
};

/** 规范化列表项，没有 ID 时返回 null。 */
const normalizeListItem = (
  item: unknown,
  ids: MoonvyIds,
  scopeId: string | null,
): ProjectNode | null => {
  const record = asRecord(item);
  const rawId = pickDefined(record, ["id", "nodeId", "fileId", "_id", "uuid"]);
  if (rawId === null) return null;

  const id = stringify(rawId);
  const parent = pickDefined(record, ["parentId", "pid", "dirId", "folderId", "parent_id"]);
  const parentId = parent === null ? scopeId : stringify(parent);

  return {
    id,
    name: stringify(pickDefined(record, ["name", "title", "displayName"])),
    type: stringify(pickDefined(record, ["type", "nodeType", "kind", "fileType"])),
    parentId,
    projectId: ids.projectId,
    url: buildMoonvyUrl(ids.projectId, parentId, id),
    createdAt: normalizeTime(
      pickDefined(record, ["createdAt", "created_at", "createTime", "ctime", "createDate"]),
    ),
    updatedAt: normalizeTime(
      pickDefined(record, ["updatedAt", "updated_at", "updateTime", "mtime", "modifDate"]),
    ),
  };
};

/** 解码 genome，依次尝试原文、gzip、deflate。 */
export const parseGenome = (
  bytes: Uint8Array,
  maxUncompressedBytes = 200 * 1024 * 1024,
): Genome => {
  const attempts: (() => Uint8Array)[] = [
    () => bytes,
    () => gunzipSync(bytes, { maxOutputLength: maxUncompressedBytes }),
    () => inflateSync(bytes, { maxOutputLength: maxUncompressedBytes }),
  ];
  let lastError: unknown;

  for (const attempt of attempts) {
    try {
      const text = new TextDecoder().decode(attempt()).replace(BOM, "").trim();
      if (!text.startsWith("{") && !text.startsWith("[")) continue;
      return JSON.parse(text) as Genome;
    } catch (error) {
      lastError = error;
    }
  }
  const reason = lastError instanceof Error ? `: ${lastError.message}` : "";
  throw new MoonvyError("DECODE_ERROR", `Could not decode Moonvy genome JSON${reason}.`, {
    cause: lastError,
  });
};

/** 创建月维 API 客户端，genome 按 `cacheTtlMs` 缓存。 */
export const createMoonvyClient = ({
  config,
  fetchImpl = globalThis.fetch,
  now = Date.now,
}: MoonvyClientDependencies): MoonvyClient => {
  const designCache: TtlCache<string, DesignData> = createTtlCache<string, DesignData>({
    ttlMs: config.cacheTtlMs,
    maxEntries: DEFAULT_MAX_DESIGN_CACHE_ENTRIES,
    now,
  });
  const designInflight = new Map<string, Promise<DesignData>>();
  const designMetrics = {
    hits: 0,
    misses: 0,
    inflightDedupes: 0,
    requests: 0,
    errors: 0,
    totalLatencyMs: 0,
    lastLatencyMs: null as number | null,
    lastActivityAt: null as string | null,
  };
  // 目录变化频率高于设计文件，使用短 TTL，避免连续批量读取重复 BFS 请求。
  const listingCache: TtlCache<string, ProjectNodeListing> = createTtlCache<
    string,
    ProjectNodeListing
  >({
    ttlMs: Math.min(config.cacheTtlMs, 30_000),
    maxEntries: 32,
    now,
  });
  const listingInflight = new Map<string, Promise<ProjectNodeListing>>();
  const listingMetrics = {
    hits: 0,
    misses: 0,
    inflightDedupes: 0,
    requests: 0,
    errors: 0,
    totalLatencyMs: 0,
    lastLatencyMs: null as number | null,
    lastActivityAt: null as string | null,
  };
  const startMetric = (metrics: typeof designMetrics): number => {
    metrics.requests += 1;
    const startedAt = now();
    metrics.lastActivityAt = new Date(startedAt).toISOString();
    return startedAt;
  };
  const finishMetric = (
    metrics: typeof designMetrics,
    startedAt: number,
    failed: boolean,
  ): void => {
    const duration = Math.max(0, now() - startedAt);
    metrics.totalLatencyMs += duration;
    metrics.lastLatencyMs = duration;
    if (failed) metrics.errors += 1;
  };
  const statsFor = (size: number, metrics: typeof designMetrics): CacheBucketStats => ({
    entries: size,
    hits: metrics.hits,
    misses: metrics.misses,
    hitRate:
      metrics.hits + metrics.misses === 0
        ? null
        : Number((metrics.hits / (metrics.hits + metrics.misses)).toFixed(4)),
    inflightDedupes: metrics.inflightDedupes,
    requests: metrics.requests,
    errors: metrics.errors,
    averageLatencyMs:
      metrics.requests === 0
        ? null
        : Number((metrics.totalLatencyMs / metrics.requests).toFixed(2)),
    lastLatencyMs: metrics.lastLatencyMs,
    lastActivityAt: metrics.lastActivityAt,
  });

  const requireToken = (): string => {
    if (!config.token) {
      throw new MoonvyError(
        "AUTH_MISSING",
        "MOONVY_TOKEN is missing. Copy the token from a logged-in Moonvy page (copy(window.app?.api?.$options?.token)) and set MOONVY_TOKEN in the MCP server env.",
      );
    }
    return config.token;
  };

  const callApi = (path: string, body: unknown): Promise<unknown> =>
    postJson(
      `${config.apiBase}${path}`,
      {
        token: requireToken(),
        clientId: config.clientId,
        body,
        path,
        timeoutMs: API_TIMEOUT_MS,
        maxBytes: MAX_API_RESPONSE_BYTES,
      },
      fetchImpl,
    );

  const fetchNodeFull = async (projectId: string, nodeId: string): Promise<JsonObject> => {
    if (!projectId || !nodeId) {
      throw new MoonvyError("VALIDATION", "projectId and nodeId are required.");
    }
    return unwrapNode(await callApi("/anynode/get", { projectId, id: nodeId, lv: "full" }));
  };

  const fetchGenome = async (genomeUrl: string): Promise<Genome> => {
    assertAllowedDownloadUrl(genomeUrl);
    const response = await requestBytes(
      genomeUrl,
      {
        timeoutMs: DOWNLOAD_TIMEOUT_MS,
        stallMs: DOWNLOAD_STALL_MS,
        maxBytes: config.maxGenomeBytes,
        label: "Genome download",
      },
      fetchImpl,
    );
    return parseGenome(response.bytes, config.maxGenomeUncompressedBytes);
  };

  const fetchProjectNodes = async (
    url: string,
    options: ListingOptions = {},
  ): Promise<ProjectNodeListing> => {
    const ids = parseMoonvyUrl(url);
    const limit = Math.min(
      toPositiveInteger(options.limit, LISTING_LIMITS.defaultLimit),
      LISTING_LIMITS.hardMaxLimit,
    );
    const maxApiPages = Math.min(
      toPositiveInteger(options.maxApiPages, LISTING_LIMITS.defaultMaxApiPages),
      LISTING_LIMITS.hardMaxApiPages,
    );

    // 从目录开始列出。
    const initialScope = ids.dirId;
    const queue: (string | null)[] = [initialScope];
    const queued = new Set<string>([initialScope ?? "project"]);
    const seen = new Set<string>();
    const nodes: ProjectNode[] = [];
    let apiPages = 0;

    let hitLimit = false;
    while (queue.length > 0 && nodes.length < limit && apiPages < maxApiPages) {
      const scopeId = queue.shift() ?? null;
      for (let pageIndex = 0; nodes.length < limit && apiPages < maxApiPages; pageIndex += 1) {
        apiPages += 1;
        const body: JsonObject = { projectId: ids.projectId, pageIndex };
        if (scopeId) body.id = scopeId;

        const response = await callApi("/anynode/list", body);
        const items = extractItems(response);
        if (items.length === 0) break;

        for (const item of items) {
          const node = normalizeListItem(item, ids, scopeId);
          if (!node) continue;
          if (CONTAINER_TYPES.has(node.type.toLowerCase()) && !queued.has(node.id)) {
            queued.add(node.id);
            queue.push(node.id);
          }
          if (!seen.has(node.id)) {
            seen.add(node.id);
            nodes.push(node);
          }
          if (nodes.length >= limit) break;
        }
        if (!hasMorePages(response, pageIndex, items.length)) break;
        if (nodes.length >= limit || apiPages >= maxApiPages) hitLimit = true;
      }
    }

    return {
      nodes,
      truncated: hitLimit || queue.length > 0,
      apiPages,
    };
  };

  const listProjectNodes = async (
    url: string,
    options: ListingOptions = {},
  ): Promise<ProjectNodeListing> => {
    const startedAt = startMetric(listingMetrics);
    let failed = false;
    try {
      const ids = parseMoonvyUrl(url);
      const limit = Math.min(
        toPositiveInteger(options.limit, LISTING_LIMITS.defaultLimit),
        LISTING_LIMITS.hardMaxLimit,
      );
      const maxApiPages = Math.min(
        toPositiveInteger(options.maxApiPages, LISTING_LIMITS.defaultMaxApiPages),
        LISTING_LIMITS.hardMaxApiPages,
      );
      const cacheKey = `${ids.cleanUrl}|${limit}|${maxApiPages}`;
      const cached = listingCache.get(cacheKey);
      if (cached) {
        listingMetrics.hits += 1;
        return cached;
      }
      listingMetrics.misses += 1;
      const pending = listingInflight.get(cacheKey);
      if (pending) {
        listingMetrics.inflightDedupes += 1;
        return pending;
      }
      const load = fetchProjectNodes(url, { limit, maxApiPages });
      listingInflight.set(cacheKey, load);
      try {
        const listing = await load;
        listingCache.set(cacheKey, listing);
        return listing;
      } finally {
        if (listingInflight.get(cacheKey) === load) listingInflight.delete(cacheKey);
      }
    } catch (error) {
      failed = true;
      throw error;
    } finally {
      finishMetric(listingMetrics, startedAt, failed);
    }
  };

  const getDesignData = async (url: string): Promise<DesignData> => {
    const startedAt = startMetric(designMetrics);
    let failed = false;
    try {
      const ids = parseMoonvyUrl(url);
      const nodeId = ids.fileId ?? ids.dirId;
      if (!nodeId) {
        throw new MoonvyError(
          "INVALID_URL",
          "The URL points to a project root; a design file URL is required.",
        );
      }

      const cacheKey = ids.cleanUrl;
      const cached = designCache.get(cacheKey);
      if (cached) {
        designMetrics.hits += 1;
        return cached;
      }
      designMetrics.misses += 1;
      const pending = designInflight.get(cacheKey);
      if (pending) {
        designMetrics.inflightDedupes += 1;
        return pending;
      }
      const load = (async (): Promise<DesignData> => {
        const node = await fetchNodeFull(ids.projectId, nodeId);
        const genomeUrl =
          getString(asRecord(asRecord(asRecord(node.files).genome)).url) ??
          getString(asRecord(asRecord(asRecord(node.file).genome)).url);
        if (!genomeUrl) {
          throw new MoonvyError(
            "NOT_FOUND",
            "The selected Moonvy node has no genome file. It may be a folder instead of a design file.",
          );
        }
        const design = { ids, node, genome: await fetchGenome(genomeUrl) };
        designCache.set(cacheKey, design);
        return design;
      })();
      designInflight.set(cacheKey, load);
      try {
        return await load;
      } finally {
        if (designInflight.get(cacheKey) === load) designInflight.delete(cacheKey);
      }
    } catch (error) {
      failed = true;
      throw error;
    } finally {
      finishMetric(designMetrics, startedAt, failed);
    }
  };

  return {
    parseUrl: parseMoonvyUrl,
    fetchNodeFull,
    listProjectNodes,
    getDesignData,
    clearCache: () => {
      designCache.clear();
      designInflight.clear();
      listingCache.clear();
      listingInflight.clear();
    },
    getCacheStats: () => ({
      design: statsFor(designCache.size, designMetrics),
      listing: statsFor(listingCache.size, listingMetrics),
    }),
  };
};
