import { gzipSync } from "node:zlib";

import { describe, expect, it } from "vitest";

import { loadConfig } from "../../src/config";
import {
  createMoonvyClient,
  parseGenome,
  type MoonvyClientDependencies,
} from "../../src/core/client";
import { sampleGenome } from "../fixtures/genome";
import { createFakeFetch, jsonResponse } from "../helpers/fakeFetch";

const API = "https://api.test/v2";
const FILE_URL = "https://moonvy.com/project/p/d/f";
const GENOME_URL = "https://fs.moonvy.com/genome.json";

const fileNode = {
  id: "f",
  name: "登录页",
  files: { genome: { url: GENOME_URL } },
  preview: { large: "https://fs.moonvy.com/preview.png" },
};

const deps = (fetchImpl: MoonvyClientDependencies["fetchImpl"]): MoonvyClientDependencies => ({
  config: {
    ...loadConfig({ MOONVY_TOKEN: "t0ken", MOONVY_API_BASE: API, MOONVY_ALLOW_CUSTOM_API: "1" }),
    cacheTtlMs: 60_000,
  },
  fetchImpl,
});

/** 按真实服务的方式响应 API 与 genome 请求。 */
const moonvyFetch = (overrides: Record<string, () => Response> = {}) =>
  createFakeFetch((request) => {
    const responder = overrides[request.url];
    if (responder) return responder();
    if (request.url === `${API}/anynode/get`) return jsonResponse({ data: { node: fileNode } });
    if (request.url === GENOME_URL) return jsonResponse(sampleGenome);
    return new Response("not found", { status: 404 });
  });

describe("createMoonvyClient", () => {
  it("parses URLs without touching the network or requiring a token", () => {
    const { fetch, requests } = moonvyFetch();
    const client = createMoonvyClient({
      ...deps(fetch),
      config: { ...deps(fetch).config, token: "" },
    });
    expect(client.parseUrl(FILE_URL)).toMatchObject({ projectId: "p", dirId: "d", fileId: "f" });
    expect(requests).toHaveLength(0);
  });

  it("sends the bearer token and unwraps the node envelope", async () => {
    const { fetch, requests } = moonvyFetch();
    const node = await createMoonvyClient(deps(fetch)).fetchNodeFull("p", "f");
    expect(node).toEqual(fileNode);
    expect(requests[0]).toMatchObject({
      url: `${API}/anynode/get`,
      method: "POST",
      headers: { authorization: "Bearer t0ken" },
      body: { projectId: "p", id: "f", lv: "full" },
    });
  });

  it("sends the optional web client ID when configured", async () => {
    const { fetch, requests } = moonvyFetch();
    const base = deps(fetch);
    await createMoonvyClient({
      ...base,
      config: { ...base.config, clientId: "web:test-client" },
    }).fetchNodeFull("p", "f");
    expect(requests[0]?.headers).toMatchObject({ "x-client-id": "web:test-client" });
  });

  it("fails with AUTH_MISSING before any request when no token is set", async () => {
    const { fetch, requests } = moonvyFetch();
    const base = deps(fetch);
    const client = createMoonvyClient({ ...base, config: { ...base.config, token: "" } });
    await expect(client.fetchNodeFull("p", "f")).rejects.toMatchObject({ code: "AUTH_MISSING" });
    expect(requests).toHaveLength(0);
  });

  it("surfaces API errors as API_ERROR", async () => {
    const { fetch } = moonvyFetch({
      [`${API}/anynode/get`]: () => jsonResponse({ message: "no access" }, 403),
    });
    await expect(createMoonvyClient(deps(fetch)).fetchNodeFull("p", "f")).rejects.toMatchObject({
      code: "API_ERROR",
      status: 403,
    });
  });

  it("tells the user how to fix a rejected token, but only for HTTP 401", async () => {
    const failWith = (status: number) => {
      const { fetch } = moonvyFetch({
        [`${API}/anynode/get`]: () => jsonResponse({ message: "denied" }, status),
      });
      return createMoonvyClient(deps(fetch)).fetchNodeFull("p", "f");
    };
    await expect(failWith(401)).rejects.toMatchObject({
      code: "API_ERROR",
      status: 401,
      message: expect.stringMatching(/denied.*MOONVY_TOKEN.*restart.*MOONVY_CLIENT_ID/s),
    });
    await expect(failWith(403)).rejects.toMatchObject({
      message: expect.not.stringContaining("MOONVY_TOKEN"),
    });
  });

  it("does not blame the token when the API cannot be reached", async () => {
    const { fetch } = createFakeFetch(() => {
      throw new TypeError("fetch failed");
    });
    await expect(createMoonvyClient(deps(fetch)).fetchNodeFull("p", "f")).rejects.toMatchObject({
      code: "HTTP_ERROR",
      message: expect.stringMatching(/fetch failed.*network.*not a token problem/s),
    });
  });

  it("requires both identifiers", async () => {
    const { fetch } = moonvyFetch();
    await expect(createMoonvyClient(deps(fetch)).fetchNodeFull("p", "")).rejects.toMatchObject({
      code: "VALIDATION",
    });
  });
});

describe("getDesignData", () => {
  it("caches metadata and genome across calls", async () => {
    const { fetch, requests } = moonvyFetch();
    const client = createMoonvyClient(deps(fetch));

    const first = await client.getDesignData(FILE_URL);
    expect(first.node).toEqual(fileNode);
    expect(first.ids).toMatchObject({ projectId: "p", fileId: "f" });
    expect(first.genome).toEqual(sampleGenome);

    await client.getDesignData(FILE_URL);
    const genomeRequests = requests.filter((r) => r.url === GENOME_URL);
    expect(genomeRequests).toHaveLength(1);
    expect(requests.filter((r) => r.url.endsWith("/anynode/get"))).toHaveLength(1);

    client.clearCache();
    await client.getDesignData(FILE_URL);
    expect(requests.filter((r) => r.url.endsWith("/anynode/get"))).toHaveLength(2);
    expect(requests.filter((r) => r.url === GENOME_URL)).toHaveLength(2);
  });

  it("deduplicates concurrent design loads", async () => {
    const { fetch, requests } = moonvyFetch();
    const client = createMoonvyClient(deps(fetch));
    await Promise.all([client.getDesignData(FILE_URL), client.getDesignData(FILE_URL)]);
    expect(requests.filter((r) => r.url.endsWith("/anynode/get"))).toHaveLength(1);
    expect(requests.filter((r) => r.url === GENOME_URL)).toHaveLength(1);
  });

  it("reports cache hits and in-flight deduplication without exposing data", async () => {
    const { fetch } = moonvyFetch();
    const client = createMoonvyClient(deps(fetch));
    await Promise.all([client.getDesignData(FILE_URL), client.getDesignData(FILE_URL)]);
    await client.getDesignData(FILE_URL);
    const stats = client.getCacheStats();
    expect(stats).toMatchObject({
      design: { entries: 1, misses: 2, hits: 1, inflightDedupes: 1 },
      listing: { entries: 0, misses: 0, hits: 0, inflightDedupes: 0 },
    });
    expect(JSON.stringify(stats)).not.toMatch(/登录页|genome/);
  });

  it("expires cached genomes after the configured TTL", async () => {
    let now = 0;
    const { fetch, requests } = moonvyFetch();
    const client = createMoonvyClient({ ...deps(fetch), now: () => now });
    await client.getDesignData(FILE_URL);
    now = 60_000;
    await client.getDesignData(FILE_URL);
    expect(requests.filter((r) => r.url === GENOME_URL)).toHaveLength(2);
  });

  it("rechecks the design version and only downloads the genome again when it changed", async () => {
    let now = 0;
    let node: object = { ...fileNode, meta: { fileMD5: "a" }, name: "v1" };
    const { fetch, requests } = moonvyFetch({
      [`${API}/anynode/get`]: () => jsonResponse({ data: { node } }),
    });
    const client = createMoonvyClient({ ...deps(fetch), now: () => now });
    const count = (url: string) => requests.filter((request) => request.url === url).length;
    const first = await client.getDesignData(FILE_URL);

    // 刚确认过版本，短时间内不再请求。
    now = 4_999;
    await client.getDesignData(FILE_URL);
    expect(count(`${API}/anynode/get`)).toBe(1);

    // 内容未变：元数据更新，genome 沿用同一对象（读取器缓存以它为键）。
    now = 5_000;
    node = { ...node, name: "renamed" };
    const same = await client.getDesignData(FILE_URL);
    expect(same.node.name).toBe("renamed");
    expect(same.genome).toBe(first.genome);
    expect(count(GENOME_URL)).toBe(1);

    now = 10_000;
    node = { ...node, meta: { fileMD5: "b" } };
    expect((await client.getDesignData(FILE_URL)).genome).not.toBe(first.genome);
    expect(count(GENOME_URL)).toBe(2);
    expect(client.getCacheStats().design).toMatchObject({ entries: 1, hits: 2, misses: 2 });
  });

  it("downloads the genome again after the TTL even if the version looks unchanged", async () => {
    let now = 0;
    const { fetch, requests } = moonvyFetch();
    const client = createMoonvyClient({ ...deps(fetch), now: () => now });
    // 反复确认版本不能延长有效期，否则版本字段失灵时会一直返回旧稿。
    for (now = 0; now <= 60_000; now += 10_000) await client.getDesignData(FILE_URL);
    expect(requests.filter((request) => request.url === GENOME_URL)).toHaveLength(2);
  });

  it("ignores changing signatures in the genome URL", async () => {
    let now = 0;
    const { fetch, requests } = createFakeFetch((request) =>
      request.url.startsWith(GENOME_URL)
        ? jsonResponse(sampleGenome)
        : jsonResponse({
            data: {
              node: { ...fileNode, files: { genome: { url: `${GENOME_URL}?sign=${now}` } } },
            },
          }),
    );
    const client = createMoonvyClient({ ...deps(fetch), now: () => now });
    await client.getDesignData(FILE_URL);
    now = 10_000;
    await client.getDesignData(FILE_URL);
    expect(requests.filter((request) => request.url.startsWith(GENOME_URL))).toHaveLength(1);
  });

  it("reloads only the requested design when fresh data is required", async () => {
    const { fetch, requests } = moonvyFetch();
    const client = createMoonvyClient(deps(fetch));
    const other = "https://moonvy.com/project/p/d/other";
    await client.getDesignData(FILE_URL);
    await client.getDesignData(other);
    await client.getDesignData(FILE_URL, { fresh: true });
    expect(requests.filter((request) => request.url === GENOME_URL)).toHaveLength(3);
    await client.getDesignData(other);
    expect(requests).toHaveLength(6);
  });

  it("does not cache a load that was in flight when the cache was cleared", async () => {
    let name = "old";
    let release = (): void => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { fetch } = createFakeFetch(async (request) => {
      if (request.url !== GENOME_URL) return jsonResponse({ data: { node: fileNode } });
      const body = { pages: [{ id: "1:1", name }] };
      if (name === "old") await gate;
      return jsonResponse(body);
    });
    const client = createMoonvyClient(deps(fetch));
    const stale = client.getDesignData(FILE_URL);
    await new Promise((resolve) => setTimeout(resolve, 10));
    name = "new";
    client.clearCache();
    release();
    await stale;
    expect((await client.getDesignData(FILE_URL)).genome).toMatchObject({
      pages: [{ name: "new" }],
    });
  });

  it("rejects project roots and folders without a genome", async () => {
    const { fetch } = moonvyFetch();
    const client = createMoonvyClient(deps(fetch));
    await expect(client.getDesignData("https://moonvy.com/project/p")).rejects.toMatchObject({
      code: "INVALID_URL",
    });

    const folder = moonvyFetch({
      [`${API}/anynode/get`]: () => jsonResponse({ data: { node: { id: "d" } } }),
    });
    await expect(
      createMoonvyClient(deps(folder.fetch)).getDesignData("https://moonvy.com/project/p/d"),
    ).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });

  it("reports a changed API instead of returning an empty design", async () => {
    const load = (node: object, genome: object = sampleGenome) => {
      const { fetch } = moonvyFetch({
        [`${API}/anynode/get`]: () => jsonResponse(node),
        [GENOME_URL]: () => jsonResponse(genome),
      });
      return createMoonvyClient(deps(fetch)).getDesignData(FILE_URL);
    };
    const drift = { code: "DECODE_ERROR", message: expect.stringContaining("may have changed") };
    await expect(load({ code: 500, message: "token expired" })).rejects.toMatchObject({
      code: "DECODE_ERROR",
      message: expect.stringContaining("token expired"),
    });
    await expect(load({ data: { entity: fileNode } })).rejects.toMatchObject(drift);
    await expect(load({ data: { node: fileNode } }, { artboards: [] })).rejects.toMatchObject(
      drift,
    );
    // 空白设计稿不是接口变更。
    await expect(load({ data: { node: fileNode } }, { pages: [] })).resolves.toBeDefined();
  });

  it("records request latency and parse errors in cache telemetry", async () => {
    const { fetch } = moonvyFetch();
    const client = createMoonvyClient({ ...deps(fetch), now: () => 1_000 });
    await expect(client.getDesignData("not-a-moonvy-url")).rejects.toMatchObject({
      code: "INVALID_URL",
    });
    expect(client.getCacheStats().design).toMatchObject({
      requests: 1,
      errors: 1,
      averageLatencyMs: 0,
      lastLatencyMs: 0,
      lastActivityAt: new Date(1_000).toISOString(),
    });
  });
});

describe("parseGenome", () => {
  it("decodes plain, gzipped and deflated JSON", () => {
    const text = JSON.stringify(sampleGenome);
    expect(parseGenome(new TextEncoder().encode(text))).toEqual(sampleGenome);
    expect(parseGenome(gzipSync(text))).toEqual(sampleGenome);
    expect(parseGenome(new TextEncoder().encode(`\uFEFF${text}`))).toEqual(sampleGenome);
  });

  it("rejects payloads that are not JSON", () => {
    for (const bytes of [new TextEncoder().encode("<html>"), new Uint8Array(0)]) {
      expect(() => parseGenome(bytes)).toThrowError(/Could not decode Moonvy genome JSON/);
    }
  });
});

describe("genome download limits", () => {
  it("rejects genomes larger than maxGenomeBytes", async () => {
    const { fetch } = moonvyFetch({ [GENOME_URL]: () => jsonResponse({ pad: "x".repeat(64) }) });
    const base = deps(fetch);
    const client = createMoonvyClient({ ...base, config: { ...base.config, maxGenomeBytes: 32 } });
    await expect(client.getDesignData(FILE_URL)).rejects.toMatchObject({ code: "LIMIT_EXCEEDED" });
  });
});

describe("listProjectNodes", () => {
  const item = (id: string, type: string, parentId: string | null, name = id) => ({
    id,
    type,
    name,
    parentId,
    updatedAt: 1_700_000_000,
  });

  /** 根目录返回两页，子目录返回一页。 */
  const pagedFetch = () =>
    createFakeFetch((request) => {
      const body = request.body as { id?: string; pageIndex: number };
      if (body.id === "dir") {
        return jsonResponse({
          list: body.pageIndex === 0 ? [item("file-1", "file", "dir", "登录页")] : [],
        });
      }
      if (body.pageIndex === 0) {
        return jsonResponse({
          data: { list: [item("dir", "dir", null, "文件夹")], hasNext: true, pageSize: 1 },
        });
      }
      return jsonResponse({ data: { list: [item("file-0", "file", null)], hasNext: false } });
    });

  it("walks pagination and nested folders breadth-first", async () => {
    const { fetch, requests } = pagedFetch();
    const listing = await createMoonvyClient(deps(fetch)).listProjectNodes(
      "https://moonvy.com/project/p",
    );

    expect(listing.nodes.map((node) => node.id)).toEqual(["dir", "file-0", "file-1"]);
    expect(listing).toMatchObject({ truncated: false, apiPages: 4 });
    expect(listing.nodes[0]).toMatchObject({
      name: "文件夹",
      type: "dir",
      parentId: null,
      projectId: "p",
      url: "https://moonvy.com/project/p/dir",
      updatedAt: "2023-11-14T22:13:20.000Z",
    });
    expect(listing.nodes[2]?.url).toBe("https://moonvy.com/project/p/dir/file-1");
    expect(requests.map((r) => (r.body as { pageIndex: number }).pageIndex)).toEqual([0, 1, 0, 1]);
  });

  it("stops at the limit and reports truncation", async () => {
    const { fetch } = pagedFetch();
    const listing = await createMoonvyClient(deps(fetch)).listProjectNodes(
      "https://moonvy.com/project/p",
      {
        limit: 2,
      },
    );
    expect(listing.nodes).toHaveLength(2);
    expect(listing.truncated).toBe(true);
  });

  it("reports truncation when the last page holds more items than the limit", async () => {
    const { fetch } = createFakeFetch(() =>
      jsonResponse({
        list: ["a", "b", "c"].map((id) => item(id, "file", null)),
        hasMore: false,
      }),
    );
    const list = (limit: number) =>
      createMoonvyClient(deps(fetch)).listProjectNodes("https://moonvy.com/project/p", { limit });
    expect(await list(2)).toMatchObject({ truncated: true, nodes: [{ id: "a" }, { id: "b" }] });
    expect((await list(3)).truncated).toBe(false);
  });

  it("stops after maxApiPages", async () => {
    const { fetch, requests } = createFakeFetch(() =>
      jsonResponse({ list: [item(`f-${requests.length}`, "file", null)] }),
    );
    const listing = await createMoonvyClient(deps(fetch)).listProjectNodes(
      "https://moonvy.com/project/p",
      {
        maxApiPages: 3,
        limit: 100,
      },
    );
    expect(listing.apiPages).toBe(3);
    expect(listing.truncated).toBe(true);
    expect(listing.nodes).toHaveLength(3);
  });

  it("skips items without an identifier", async () => {
    const { fetch } = createFakeFetch(() =>
      jsonResponse({ list: [{ name: "anonymous" }, item("a", "file", null)] }),
    );
    const listing = await createMoonvyClient(deps(fetch)).listProjectNodes(
      "https://moonvy.com/project/p",
    );
    expect(listing.nodes.map((node) => node.id)).toEqual(["a"]);
  });

  it("rejects a first response it does not recognize", async () => {
    for (const body of [
      { data: { entries: [item("a", "file", null)] } },
      { code: 401, message: "token expired" },
      { list: [{ uid: "a", name: "首页" }] },
    ]) {
      const { fetch } = createFakeFetch(() => jsonResponse(body));
      await expect(
        createMoonvyClient(deps(fetch)).listProjectNodes("https://moonvy.com/project/p"),
      ).rejects.toMatchObject({ code: "DECODE_ERROR" });
    }
    const { fetch } = createFakeFetch(() => jsonResponse({ data: { list: [] } }));
    expect(
      await createMoonvyClient(deps(fetch)).listProjectNodes("https://moonvy.com/project/p"),
    ).toMatchObject({ nodes: [], truncated: false });
  });

  it("marks the listing incomplete when a later response is not recognized", async () => {
    const { fetch } = createFakeFetch((request) =>
      (request.body as { id?: string }).id === "dir"
        ? jsonResponse({ data: null })
        : jsonResponse({ list: [item("dir", "dir", null)], hasMore: false }),
    );
    expect(
      await createMoonvyClient(deps(fetch)).listProjectNodes("https://moonvy.com/project/p"),
    ).toMatchObject({ nodes: [{ id: "dir" }], truncated: true });
  });

  it("caches and deduplicates directory listings briefly", async () => {
    const { fetch, requests } = pagedFetch();
    const client = createMoonvyClient(deps(fetch));
    const url = "https://moonvy.com/project/p";
    await Promise.all([client.listProjectNodes(url), client.listProjectNodes(url)]);
    await client.listProjectNodes(url);
    expect(requests).toHaveLength(4);
    client.clearCache();
    await client.listProjectNodes(url);
    expect(requests).toHaveLength(8);
  });
});
