import { gunzipSync, inflateSync } from "node:zlib";

import type { MoonvyConfig } from "../config";
import {
  API_TIMEOUT_MS,
  DEFAULT_MAX_DESIGN_CACHE_ENTRIES,
  DESIGN_RECHECK_MS,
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
import { createCacheTelemetry, type CacheBucketStats } from "./cacheTelemetry";
import { assertAllowedDownloadUrl, requestBytes, postJson, type Fetch } from "./http";
import { buildMoonvyUrl, parseMoonvyUrl } from "./url";

export type { CacheBucketStats } from "./cacheTelemetry";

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
  /**
   * 加载设计文件的元数据与 genome。genome 会缓存，版本变化时重新下载；
   * `fresh` 为 true 时丢弃该设计稿的缓存，直接重新下载。
   */
  getDesignData: (url: string, options?: { fresh?: boolean }) => Promise<DesignData>;
  /** 清空 genome 缓存。 */
  clearCache: () => void;
  /** 返回缓存命中与并发去重统计，不包含设计内容或凭据。 */
  getCacheStats: () => CacheStats;
}

export interface CacheStats {
  design: CacheBucketStats;
  listing: CacheBucketStats;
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

/** 响应结构与预期不符。附上接口自带的说明，HTTP 200 里包着错误时可以看出原因。 */
const unexpectedResponse = (what: string, response?: unknown): MoonvyError => {
  const { code, message, msg } = asRecord(response);
  const detail = [code, message ?? msg].filter(
    (value) => typeof value === "string" || typeof value === "number",
  );
  const said = detail.length > 0 ? ` It said: ${detail.join(" ").slice(0, 200)}.` : "";
  return new MoonvyError(
    "DECODE_ERROR",
    `Moonvy returned ${what} in an unknown format.${said} The Moonvy API may have changed: do not treat this as an empty design or folder. Tell the user to upgrade this MCP server, or to report the problem if it is already the latest version.`,
  );
};

/** `{ data: { node: {} } }` 表示节点不存在，格式本身没有变。 */
const isEmptyNode = (response: JsonObject): boolean => {
  const { node } = asRecord(response.data);
  return isRecord(node) && Object.keys(node).length === 0;
};

/** 从各种列表响应结构中取出数组；没有可识别的列表时返回 null，不能当成空目录。 */
const extractItems = (response: unknown): unknown[] | null => {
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
  return candidates.find(Array.isArray) ?? null;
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

/** 取出 genome 的下载地址，目录等没有 genome 的节点返回 null。 */
const genomeUrlOf = (node: JsonObject): string | null =>
  getString(asRecord(asRecord(asRecord(node.files).genome)).url) ??
  getString(asRecord(asRecord(asRecord(node.file).genome)).url);

/**
 * 设计稿内容的版本标识。`versionLastNo` 只有部分设计稿才有，因此同时比较地址与文件摘要；
 * 地址去掉查询参数，避免签名变化被当成新版本。
 */
const revisionOf = (node: JsonObject, genomeUrl: string): string =>
  JSON.stringify([
    genomeUrl.split("?")[0],
    asRecord(node.meta).fileMD5 ?? null,
    node.versionLastNo ?? null,
  ]);

/** 画板列表是否存在；空白设计稿的列表为空，但仍然存在。 */
const hasPages = (genome: Genome): boolean =>
  Array.isArray(genome.pages) || Array.isArray(asRecord(genome.document).children);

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
  /** 刚确认过版本的设计稿，有效期内直接返回。 */
  const designCache: TtlCache<string, DesignData> = createTtlCache<string, DesignData>({
    ttlMs: Math.min(config.cacheTtlMs, DESIGN_RECHECK_MS),
    maxEntries: DEFAULT_MAX_DESIGN_CACHE_ENTRIES,
    now,
  });
  /** 已下载的 genome，有效期从下载时算起、不因确认版本而延长，以防版本标识失灵时一直返回旧稿。 */
  const genomeCache = createTtlCache<string, { revision: string; genome: Genome }>({
    ttlMs: config.cacheTtlMs,
    maxEntries: DEFAULT_MAX_DESIGN_CACHE_ENTRIES,
    now,
  });
  const designInflight = new Map<string, Promise<DesignData>>();
  const designTelemetry = createCacheTelemetry(now);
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
  const listingTelemetry = createCacheTelemetry(now);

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
        const listed = (items ?? []).flatMap((item) => normalizeListItem(item, ids, scopeId) ?? []);
        if (!items || (items.length > 0 && listed.length === 0)) {
          if (apiPages === 1) throw unexpectedResponse("the project list", response);
          // Keep what was read, but never as a complete list: callers delete designs missing from it.
          hitLimit = true;
          break;
        }
        if (items.length === 0) break;

        for (const node of listed) {
          // 必须在丢弃时标记：调用方会把完整列表中缺少的设计稿视为已删除。
          if (nodes.length >= limit && !seen.has(node.id)) {
            hitLimit = true;
            break;
          }
          if (CONTAINER_TYPES.has(node.type.toLowerCase()) && !queued.has(node.id)) {
            queued.add(node.id);
            queue.push(node.id);
          }
          if (!seen.has(node.id)) {
            seen.add(node.id);
            nodes.push(node);
          }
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
    const startedAt = listingTelemetry.startRequest();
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
        listingTelemetry.recordHit();
        return cached;
      }
      listingTelemetry.recordMiss();
      const pending = listingInflight.get(cacheKey);
      if (pending) {
        listingTelemetry.recordInflightDedupe();
        return pending;
      }
      const load = fetchProjectNodes(url, { limit, maxApiPages });
      listingInflight.set(cacheKey, load);
      try {
        const listing = await load;
        // 加载期间缓存被清空时，这份结果可能已经过期，不能写回。
        if (listingInflight.get(cacheKey) === load) listingCache.set(cacheKey, listing);
        return listing;
      } finally {
        if (listingInflight.get(cacheKey) === load) listingInflight.delete(cacheKey);
      }
    } catch (error) {
      failed = true;
      throw error;
    } finally {
      listingTelemetry.finishRequest(startedAt, failed);
    }
  };

  const getDesignData = async (
    url: string,
    { fresh = false }: { fresh?: boolean } = {},
  ): Promise<DesignData> => {
    const startedAt = designTelemetry.startRequest();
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
      if (fresh) {
        designCache.delete(cacheKey);
        genomeCache.delete(cacheKey);
        designInflight.delete(cacheKey);
      }
      const cached = designCache.get(cacheKey);
      if (cached) {
        designTelemetry.recordHit();
        return cached;
      }
      const pending = designInflight.get(cacheKey);
      if (pending) {
        designTelemetry.recordMiss();
        designTelemetry.recordInflightDedupe();
        return pending;
      }
      const loadLatest = async (): Promise<DesignData> => {
        const node = await fetchNodeFull(ids.projectId, nodeId);
        const genomeUrl = genomeUrlOf(node);
        if (!genomeUrl) {
          if (!node.id && !node.nodeId && !isEmptyNode(node)) {
            throw unexpectedResponse("the design file", node);
          }
          throw new MoonvyError(
            "NOT_FOUND",
            "The selected Moonvy node has no genome file. It may be a folder instead of a design file.",
          );
        }
        const revision = revisionOf(node, genomeUrl);
        const known = genomeCache.get(cacheKey);
        if (known?.revision === revision) {
          designTelemetry.recordHit();
          return { ids, node, genome: known.genome };
        }
        designTelemetry.recordMiss();
        const genome = await fetchGenome(genomeUrl);
        if (!hasPages(genome)) throw unexpectedResponse("the design layers");
        // 同目录列表：清空缓存之前发起的加载不能写回。
        if (designInflight.get(cacheKey) === load) genomeCache.set(cacheKey, { revision, genome });
        return { ids, node, genome };
      };
      const load: Promise<DesignData> = loadLatest();
      designInflight.set(cacheKey, load);
      try {
        const design = await load;
        if (designInflight.get(cacheKey) === load) designCache.set(cacheKey, design);
        return design;
      } finally {
        if (designInflight.get(cacheKey) === load) designInflight.delete(cacheKey);
      }
    } catch (error) {
      failed = true;
      throw error;
    } finally {
      designTelemetry.finishRequest(startedAt, failed);
    }
  };

  return {
    parseUrl: parseMoonvyUrl,
    fetchNodeFull,
    listProjectNodes,
    getDesignData,
    clearCache: () => {
      designCache.clear();
      genomeCache.clear();
      designInflight.clear();
      listingCache.clear();
      listingInflight.clear();
    },
    getCacheStats: () => ({
      design: designTelemetry.snapshot(genomeCache.size),
      listing: listingTelemetry.snapshot(listingCache.size),
    }),
  };
};
