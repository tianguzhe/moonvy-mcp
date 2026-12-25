import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { loadConfig } from "../../src/config";
import { MISSING_DESIGN_RULE, SERVER_NAME, SERVER_VERSION } from "../../src/constants";
import { createMcpServer } from "../../src/server";
import type { Genome, JsonObject } from "../../src/types/moonvy";
import { nativeGenome, sampleGenome, sketchGenome, SKETCH_IDS } from "../fixtures/genome";
import { createFakeFetch, jsonResponse, type RecordedRequest } from "../helpers/fakeFetch";
import { pngDataUrl } from "../helpers/resources";

const API = "https://api.test/v2";
const FILE_URL = "https://moonvy.com/project/p/d/f";
const GENOME_URL = "https://fs.moonvy.com/genome.json";

const fileNode: JsonObject = {
  id: "f",
  name: "登录页",
  files: { genome: { url: GENOME_URL } },
  // 带签名的链接，查询串不能返回给模型。
  preview: { large: "https://fs.moonvy.com/preview.png?token=preview-secret" },
};

type Responder = (request: RecordedRequest) => Response | undefined | Promise<Response | undefined>;

/** 用假的月维 API 创建服务，并连接 MCP 客户端。 */
const connect = async (respond: Responder = () => undefined, token = "t0ken", env = {}) => {
  const fetchImpl = createFakeFetch(async (request) => {
    const custom = await respond(request);
    if (custom) return custom;
    if (request.url === `${API}/anynode/get`) return jsonResponse({ data: { node: fileNode } });
    if (request.url === GENOME_URL) return jsonResponse(sampleGenome);
    return new Response("not found", { status: 404 });
  }).fetch;

  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const server = createMcpServer({
    config: loadConfig({
      MOONVY_TOKEN: token,
      MOONVY_API_BASE: API,
      MOONVY_ALLOW_CUSTOM_API: "1",
      MOONVY_CACHE_TTL_MS: "60000",
      ...env,
    }),
    fetchImpl,
  });
  await server.connect(serverTransport);
  const client = new Client({ name: "test-client", version: "0.0.0" });
  await client.connect(clientTransport);
  return client;
};

type ToolResult = Awaited<ReturnType<Client["callTool"]>>;

/** 工具结果中的文本内容。 */
const text = (result: ToolResult): string =>
  (result.content as { type: string; text?: string }[]).find((block) => block.type === "text")
    ?.text ?? "";

/** 工具结果的 JSON 内容。 */
const payload = <T>(result: ToolResult): T => JSON.parse(text(result)) as T;

const TOOL_NAMES = [
  "moonvy_audit_project",
  "moonvy_list_pages",
  "moonvy_get_design",
  "moonvy_list_layers",
  "moonvy_get_node_style",
  "moonvy_get_tree",
  "moonvy_extract_tokens",
  "moonvy_get_ui_spec",
  "moonvy_compare_designs",
  "moonvy_get_folder_layers",
  "moonvy_compare_screenshot",
  "moonvy_list_slices",
  "moonvy_export_slices",
  "moonvy_download_asset",
  "moonvy_get_screenshot",
  "moonvy_inspect_region",
  "moonvy_review_designs",
  "moonvy_sync_project",
  "moonvy_search_designs",
  "moonvy_get_tree_by_name",
  "moonvy_record_missing_images",
  "moonvy_diff_design",
  "moonvy_map_code",
];

const DEBUG = { MOONVY_DEBUG: "1" };

describe("MCP server", () => {
  it("announces itself and exposes all tools with annotations", async () => {
    const client = await connect();
    expect(client.getServerVersion()).toEqual({ name: SERVER_NAME, version: SERVER_VERSION });
    expect(client.getInstructions()).toContain("moonvy_list_pages");

    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name)).toEqual(TOOL_NAMES);
    for (const tool of tools) {
      expect(tool.description).toBeTruthy();
      expect(tool.inputSchema.type).toBe("object");
    }
    expect(tools.find((t) => t.name === "moonvy_get_design")?.annotations).toMatchObject({
      readOnlyHint: true,
    });
    expect(tools.find((t) => t.name === "moonvy_download_asset")?.annotations).toMatchObject({
      destructiveHint: false,
    });
    await client.close();
  });

  it("offers troubleshooting tools only in debug mode", async () => {
    const client = await connect(undefined, "t0ken", DEBUG);
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name)).toEqual([
      ...TOOL_NAMES,
      "moonvy_parse_url",
      "moonvy_cache_stats",
      "moonvy_clear_cache",
    ]);
    await client.close();
  });

  it("offers prompts that only mention existing tools", async () => {
    const client = await connect();
    const { prompts } = await client.listPrompts();
    expect(prompts.map((prompt) => prompt.name)).toEqual([
      "implement_design",
      "review_design",
      "update_design",
    ]);
    const args = { url: FILE_URL, workspaceDir: "/app", outputDir: "/out" };
    for (const { name } of prompts) {
      const { messages } = await client.getPrompt({ name, arguments: args });
      const content = JSON.stringify(messages);
      expect(content).toContain(FILE_URL);
      for (const [tool] of content.matchAll(/moonvy_[a-z_]+/g)) expect(TOOL_NAMES).toContain(tool);
    }
    // 旧版 Claude Code 只保留服务说明的前 2048 字符，新版为 4096。
    expect(client.getInstructions()?.length).toBeLessThan(3_000);
    await client.close();
  });

  it("finds layers by name, text or type", async () => {
    const client = await connect();
    const find = async (query: string) =>
      payload<{ nodes: { id: string; text?: string }[] }>(
        await client.callTool({
          name: "moonvy_list_layers",
          arguments: { url: FILE_URL, query },
        }),
      ).nodes;
    expect((await find("按钮")).map((node) => node.id)).toEqual(["1:4"]);
    expect(await find("TEXT")).toMatchObject([{ id: "1:3", text: "新增学生" }]);
    expect(await find("没有")).toEqual([]);
    await client.close();
  });

  it("reports missing artwork from every tool that returns styles", async () => {
    const icon = {
      id: "7:2",
      name: "Path",
      type: "layer",
      rect: { x: 10, y: 10, w: 24, h: 24 },
      fills: [{ type: "color", color: { r: 1, g: 2, b: 3 } }],
    };
    const genome = {
      pages: [
        {
          id: "7:1",
          name: "首页",
          type: "artboard",
          rect: { x: 0, y: 0, w: 375, h: 812 },
          children: [icon],
        },
      ],
    };
    const client = await connect((request) =>
      request.url === GENOME_URL ? jsonResponse(genome) : undefined,
    );
    const call = async (name: string, args: object = {}) =>
      payload<Record<string, unknown>>(
        await client.callTool({ name, arguments: { url: FILE_URL, ...args } }),
      );
    for (const result of [
      await call("moonvy_get_ui_spec"),
      await call("moonvy_get_tree"),
      await call("moonvy_get_node_style", { nodeId: "7:2" }),
    ]) {
      expect(result.missingImagesError).toMatch(/ERROR/);
      expect(result.missingImages).toMatchObject([{ nodeId: "7:2" }]);
    }
    expect(await call("moonvy_get_tree", { withStyle: false })).not.toHaveProperty("missingImages");
    await client.close();
  });

  it("leaves mapped components closed but still reports pictures inside them", async () => {
    const workspaceDir = await mkdtemp(join(tmpdir(), "moonvy-mapped-"));
    await mkdir(join(workspaceDir, ".moonvy-mcp"));
    await writeFile(
      join(workspaceDir, ".moonvy-mcp", "components.json"),
      '{"Card": "@/components/Card"}',
    );
    const box = { x: 20, y: 20, w: 40, h: 40 };
    const path = {
      id: "8:3",
      name: "Path",
      type: "layer",
      rect: box,
      fills: [{ type: "color", color: { r: 1, g: 2, b: 3 } }],
    };
    const photo = { id: "8:4", name: "封面", type: "layer", rect: box, fills: [{ type: "image" }] };
    const card = {
      id: "8:2",
      name: "卡片",
      type: "layer",
      masterName: "Card",
      rect: { x: 10, y: 10, w: 200, h: 100 },
      children: [path, photo],
    };
    const page = {
      id: "8:1",
      name: "P",
      type: "artboard",
      rect: { x: 0, y: 0, w: 375, h: 812 },
      children: [card],
    };
    const client = await connect((request) =>
      request.url === GENOME_URL ? jsonResponse({ pages: [page] }) : undefined,
    );
    const read = async (args: object) =>
      payload<{ missingImages: { nodeId: string }[]; tree: { children: object[] }[] }>(
        await client.callTool({
          name: "moonvy_get_tree",
          arguments: { url: FILE_URL, workspaceDir, ...args },
        }),
      );
    try {
      const whole = await read({});
      expect(whole).toMatchObject({ codeComponents: [{ name: "Card" }] });
      expect(whole.tree[0]?.children[0]).toMatchObject({ component: "Card", childCount: 2 });
      expect(whole.tree[0]?.children[0]).not.toHaveProperty("children");
      expect(whole.missingImages.map((image) => image.nodeId)).toEqual(["8:4"]);
      // 直接打开该组件时内部图层会返回，缺失的图标也要提示。
      const opened = await read({ nodeId: "8:2" });
      expect(opened.tree[0]?.children).toHaveLength(2);
      expect(opened.missingImages.map((image) => image.nodeId)).toEqual(["8:3", "8:4"]);
    } finally {
      await client.close();
      await rm(workspaceDir, { recursive: true, force: true });
    }
  });

  it("reports progress and stops when the request is cancelled", async () => {
    const nodes = Array.from({ length: 12 }, (_, index) => ({
      id: `file-${index}`,
      name: `稿 ${index}`,
      type: "design",
      parentId: "d",
    }));
    let loads = 0;
    const abort = new AbortController();
    const open = (cancelAt: number) =>
      connect(async (request) => {
        if (request.url === `${API}/anynode/list`) {
          return jsonResponse({ list: nodes, hasNext: false });
        }
        if (request.url === `${API}/anynode/get`) {
          loads += 1;
          if (loads === cancelAt) abort.abort();
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
        return undefined;
      });
    const request = {
      name: "moonvy_audit_project",
      arguments: { url: "https://moonvy.com/project/p/d" },
    };
    const seen: number[] = [];
    const client = await open(Infinity);
    await client.callTool(request, undefined, {
      onprogress: ({ progress }) => seen.push(progress),
    });
    expect(seen).toEqual(Array.from({ length: 12 }, (_, index) => index + 1));
    await client.close();

    // 换一个服务，避免命中上一轮的缓存。
    loads = 0;
    const cancelled = await open(2);
    await expect(cancelled.callTool(request, undefined, { signal: abort.signal })).rejects.toThrow(
      /abort/i,
    );
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(loads).toBeLessThan(12);
    await cancelled.close();
  });

  it("validates tool arguments against the JSON schema", async () => {
    const client = await connect();
    const result = await client.callTool({
      name: "moonvy_list_layers",
      arguments: { url: FILE_URL, maxNodes: 999_999 },
    });
    expect(result.isError).toBe(true);
    expect(text(result)).toMatch(/maxNodes|999999/);

    const badFormat = await client.callTool({
      name: "moonvy_export_slices",
      arguments: { url: FILE_URL, outputDir: "/tmp/x", formats: ["gif"] },
    });
    expect(badFormat.isError).toBe(true);
    expect(text(badFormat)).toMatch(/Invalid option/);
    await client.close();
  });

  it("serves unauthenticated tools without a token", async () => {
    const client = await connect(undefined, "", DEBUG);
    expect(
      payload(await client.callTool({ name: "moonvy_parse_url", arguments: { url: FILE_URL } })),
    ).toMatchObject({
      projectId: "p",
      fileId: "f",
    });
    expect(payload(await client.callTool({ name: "moonvy_clear_cache", arguments: {} }))).toEqual({
      cleared: true,
    });
    const denied = await client.callTool({
      name: "moonvy_get_design",
      arguments: { url: FILE_URL },
    });
    expect(denied.isError).toBe(true);
    expect(text(denied)).toContain("MOONVY_TOKEN is missing");
    await client.close();
  });

  it("reads design metadata, layers, styles and tokens", async () => {
    const client = await connect();

    const design = payload<{ title: string; frames: { id: string }[]; preview: string }>(
      await client.callTool({ name: "moonvy_get_design", arguments: { url: FILE_URL } }),
    );
    expect(design.title).toBe("登录页");
    expect(design.frames[0]?.id).toBe("1:1");
    // 查询串在返回前被移除。
    expect(design.preview).toBe("https://fs.moonvy.com/preview.png");

    const layers = payload<{ nodes: { id: string; depth: number }[] }>(
      await client.callTool({ name: "moonvy_list_layers", arguments: { url: FILE_URL } }),
    );
    expect(layers.nodes.map((node) => node.id)).toEqual(["1:1", "1:2", "1:3", "1:4"]);

    const style = payload<{
      name: string;
      parentId: string | null;
      style: { css: Record<string, string> };
    }>(
      await client.callTool({
        name: "moonvy_get_node_style",
        arguments: { url: FILE_URL, nodeId: "1:4" },
      }),
    );
    expect(style).toMatchObject({ name: "确认按钮", parentId: "1:2" });
    expect(style.style.css).toMatchObject({ width: "240rpx", background: "#1677ff" });

    const tokens = payload<{ colors: string[]; fontSizes: number[] }>(
      await client.callTool({ name: "moonvy_extract_tokens", arguments: { url: FILE_URL } }),
    );
    expect(tokens.colors).toContain("#1677ff");
    expect(tokens.fontSizes).toEqual([18]);

    const spec = payload<{
      design: { title: string };
      tokens: { colors: string[] };
      tree: unknown[];
      nodeCount: number;
      implementationNotes: string[];
    }>(
      await client.callTool({
        name: "moonvy_get_ui_spec",
        arguments: { url: FILE_URL, maxDepth: 4, maxNodes: 50 },
      }),
    );
    expect(spec).toMatchObject({ design: { title: "登录页" }, nodeCount: 4 });
    expect(spec.tokens.colors).toContain("#1677ff");
    expect(spec.tree).toHaveLength(1);
    expect(spec.implementationNotes.length).toBeGreaterThan(0);
    // 铁律必须排在最前，并同时出现在服务说明里，不读 UI 规格的客户端也能看到。
    expect(spec.implementationNotes[0]).toBe(MISSING_DESIGN_RULE);
    expect(client.getInstructions()?.startsWith(MISSING_DESIGN_RULE)).toBe(true);
    await client.close();
  });

  it("audits a design and compares an implementation screenshot", async () => {
    const image = await pngDataUrl(100, 100);
    const bytes = Buffer.from(image.split(",")[1] ?? "", "base64");
    const client = await connect((request) =>
      request.url.startsWith("https://fs.moonvy.com/preview.png")
        ? new Response(bytes, { headers: { "content-type": "image/png" } })
        : undefined,
    );
    const audit = payload<Record<string, unknown>>(
      await client.callTool({ name: "moonvy_audit_project", arguments: { url: FILE_URL } }),
    );
    expect(audit).toMatchObject({ scanned: 1, designs: [{ summary: { nodes: 4 } }] });
    const comparisonResult = await client.callTool({
      name: "moonvy_compare_screenshot",
      arguments: { url: FILE_URL, implementationImage: image },
    });
    const comparison = payload<Record<string, unknown>>(comparisonResult);
    expect(comparison).toHaveProperty("similarity");
    expect(comparison).toHaveProperty("renderedScope");
    expect(comparison).toHaveProperty("placeholderRatio", 0);
    await client.close();
  });

  it("leaves missing-artwork placeholders out of whole-design comparisons", async () => {
    const photo = { id: "9:1", name: "photo", type: "layer", rect: { x: 0, y: 0, w: 100, h: 60 } };
    const genome = {
      pages: [
        {
          id: "9:0",
          type: "artboard",
          rect: { x: 0, y: 0, w: 100, h: 100 },
          children: [{ ...photo, fills: [{ type: "image" }] }],
        },
      ],
    };
    const decode = (url: string) => Buffer.from(url.split(",")[1] ?? "", "base64");
    const preview = decode(await pngDataUrl(100, 100, "#ffffff"));
    let hasGenome = true;
    const connectDesign = () =>
      connect((request) => {
        if (request.url.startsWith("https://fs.moonvy.com/preview.png")) {
          return new Response(preview, { headers: { "content-type": "image/png" } });
        }
        if (request.url === GENOME_URL && hasGenome) return jsonResponse(genome);
        if (request.url === `${API}/anynode/get` && !hasGenome) {
          return jsonResponse({ data: { node: { ...fileNode, files: {} } } });
        }
        return undefined;
      });
    const compare = async (client: Client, implementationImage: string) =>
      payload<Record<string, unknown>>(
        await client.callTool({
          name: "moonvy_compare_screenshot",
          arguments: { url: FILE_URL, implementationImage },
        }),
      );
    const red = await pngDataUrl(100, 100, "#ff0000");

    const client = await connectDesign();
    // 画板全红，但只有上方 60% 是缺图；其余 40% 仍是真实差异。
    const result = await compare(client, red);
    expect(result.placeholderRatio).toBeCloseTo(0.6, 1);
    expect(result.similarity).toBe(0);
    await client.close();

    // 没有图层数据的文件仍可比较，只是无法排除占位。
    hasGenome = false;
    const plain = await connectDesign();
    expect(await compare(plain, red)).toMatchObject({ placeholderRatio: 0, similarity: 0 });
    await plain.close();
  });

  it("keeps long lists in UI specs and audits within the character budget", async () => {
    const files = Array.from({ length: 4 }, (_, i) => ({
      id: `f${i}`,
      type: "design",
      name: `N${i}`,
      parentId: "d",
    }));
    const pictures = Array.from({ length: 600 }, (_, i) => ({
      id: `9:${i}`,
      name: `picture ${i}`,
      type: "layer",
      rect: { x: 0, y: i * 20, w: 20, h: 20 },
      fills: [{ type: "image" }],
    }));
    const client = await connect((request) => {
      if (request.url === `${API}/anynode/list`)
        return jsonResponse({ list: files, hasNext: false });
      if (request.url !== GENOME_URL) return undefined;
      return jsonResponse({
        pages: [
          {
            id: "1:1",
            name: "P",
            type: "artboard",
            rect: { x: 0, y: 0, w: 375, h: 12_000 },
            children: pictures,
          },
        ],
      });
    });

    const spec = await client.callTool({
      name: "moonvy_get_ui_spec",
      arguments: { url: FILE_URL, maxChars: 30_000 },
    });
    expect(text(spec).length).toBeLessThanOrEqual(30_000);
    const { missingImages, missingImagesError, omittedItems, nodeCount } = payload<{
      missingImagesError: string;
      missingImages: unknown[];
      omittedItems: Record<string, number>;
      nodeCount: number;
    }>(spec);
    expect(missingImages.length).toBeGreaterThan(0);
    expect(omittedItems.missingImages).toBe(600 - missingImages.length);
    // The list is cut by maxChars, so the error must still carry the real total.
    expect(missingImagesError).toMatch(/^ERROR \[.+\] 600 layers/);
    expect(nodeCount).toBeGreaterThan(10);

    const audit = await client.callTool({
      name: "moonvy_audit_project",
      arguments: { url: "https://moonvy.com/project/p/d", maxFiles: 3, maxChars: 20_000 },
    });
    expect(text(audit).length).toBeLessThanOrEqual(20_000);
    expect(payload(audit)).toMatchObject({
      totalFiles: 4,
      scanned: 3,
      truncated: true,
      designs: [{ summary: { issueCount: 600 } }, {}, {}],
    });
    await client.close();
  });

  it("audits files concurrently in listing order and isolates failures", async () => {
    let active = 0;
    let peak = 0;
    const list = Array.from({ length: 8 }, (_, i) => ({
      id: `f${i}`,
      type: "design",
      name: `N${i}`,
      parentId: "d",
    }));
    const client = await connect(async (request) => {
      if (request.url === `${API}/anynode/list`) return jsonResponse({ list, hasNext: false });
      if (request.url !== `${API}/anynode/get`) return undefined;
      const { id } = request.body as { id: string };
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 20));
      active -= 1;
      return id === "f2"
        ? new Response("gone", { status: 404 })
        : jsonResponse({ data: { node: { ...fileNode, id, name: id } } });
    });
    const audit = payload<{ designs: { design: { id: string } }[]; skipped: { id: string }[] }>(
      await client.callTool({
        name: "moonvy_audit_project",
        arguments: { url: "https://moonvy.com/project/p/d" },
      }),
    );
    expect(peak).toBeGreaterThan(1);
    expect(peak).toBeLessThanOrEqual(6);
    expect(audit.designs.map(({ design }) => design.id)).toEqual([
      "f0",
      "f1",
      "f3",
      "f4",
      "f5",
      "f6",
      "f7",
    ]);
    expect(audit.skipped).toMatchObject([{ id: "f2" }]);
    await client.close();
  });

  it("returns partial name matches as candidates instead of guessing", async () => {
    const workspaceDir = await mkdtemp(join(tmpdir(), "moonvy-by-name-"));
    const client = await connect((request) =>
      request.url === `${API}/anynode/list`
        ? jsonResponse({
            list: [{ id: "f", type: "design", name: "首页弹窗", parentId: "d" }],
            hasNext: false,
          })
        : undefined,
    );
    await client.callTool({
      name: "moonvy_sync_project",
      arguments: { projectUrl: "https://moonvy.com/project/p", workspaceDir },
    });
    const find = async (name: string) =>
      payload(
        await client.callTool({
          name: "moonvy_get_tree_by_name",
          arguments: { name, workspaceDir },
        }),
      );
    expect(await find("首页")).toMatchObject({
      status: "ambiguous",
      candidates: [{ id: "f", name: "首页弹窗" }],
    });
    expect(await find("首页弹窗")).toMatchObject({ status: "ok", design: { id: "f" } });
    expect(await find("不存在")).toMatchObject({ status: "not_found" });
    await client.close();
    await rm(workspaceDir, { recursive: true, force: true });
  });

  it("describes same-named designs so the right one can be picked", async () => {
    const workspaceDir = await mkdtemp(join(tmpdir(), "moonvy-same-name-"));
    const updatedAt = "2026-11-17T08:15:15.678Z";
    const list = [
      { id: "d", type: "dir", name: "旧版" },
      ...["f1", "f2"].map((id) => ({ id, type: "design", name: "搜索", parentId: "d", updatedAt })),
      { id: "f3", type: "design", name: "搜索结果", parentId: "d", updatedAt },
    ];
    const loaded: string[] = [];
    const client = await connect((request) => {
      if (request.url === `${API}/anynode/list`) {
        const isRoot = !(request.body as { id?: string }).id;
        return jsonResponse({ list: isRoot ? list : [], hasNext: false });
      }
      if (request.url !== `${API}/anynode/get`) return undefined;
      const { id } = request.body as { id: string };
      loaded.push(id);
      return id === "f2" ? new Response("gone", { status: 404 }) : undefined;
    });
    await client.callTool({
      name: "moonvy_sync_project",
      arguments: { projectUrl: "https://moonvy.com/project/p", workspaceDir },
    });
    const find = async (name: string) =>
      payload<{ status: string; candidates: Record<string, unknown>[] }>(
        await client.callTool({
          name: "moonvy_get_tree_by_name",
          arguments: { name, workspaceDir },
        }),
      );
    const { status, candidates } = await find("搜索");
    expect(status).toBe("ambiguous");
    expect(candidates).toMatchObject([
      { id: "f1", folder: "旧版", updatedAt, width: 375, orientation: "portrait" },
      { id: "f2", folder: "旧版", updatedAt, sizeError: expect.stringContaining("404") },
    ]);
    // 名称不同的候选不需要尺寸，也就不必下载。
    loaded.length = 0;
    expect((await find("结果")).candidates).toMatchObject([{ id: "f3", folder: "旧版" }]);
    expect(loaded).toEqual([]);
    await client.close();
    await rm(workspaceDir, { recursive: true, force: true });
  });

  it("reads every design in a folder with bounded output", async () => {
    const folderUrl = "https://moonvy.com/project/p/d";
    const client = await connect((request) => {
      if (request.url === `${API}/anynode/list`) {
        return jsonResponse({
          list: [
            { id: "f1", type: "design", name: "A", parentId: "d" },
            { id: "f2", type: "design", name: "B", parentId: "d" },
          ],
          hasNext: false,
        });
      }
      if (request.url === `${API}/anynode/get`) {
        const id = (request.body as { id?: string }).id ?? "f";
        return jsonResponse({
          data: { node: { ...fileNode, id, name: id, files: { genome: { url: GENOME_URL } } } },
        });
      }
      return undefined;
    });

    const result = payload<{
      totalFiles: number;
      succeeded: number;
      failed: number;
      totalNodes: number;
      truncated: boolean;
      files: { layers?: unknown[]; truncated?: boolean }[];
    }>(
      await client.callTool({
        name: "moonvy_get_folder_layers",
        arguments: {
          url: folderUrl,
          maxNodesPerFile: 2,
          maxTotalNodes: 3,
          concurrency: 2,
        },
      }),
    );
    expect(result).toMatchObject({
      totalFiles: 2,
      succeeded: 2,
      failed: 0,
      totalNodes: 3,
      truncated: true,
    });
    expect(result.files.map((file) => file.layers?.length).sort()).toEqual([1, 2]);
    expect(result.files.every((file) => file.truncated)).toBe(true);
    await client.close();
  });

  it("applies unit conversion and frame scoping", async () => {
    const client = await connect((request) =>
      request.url === GENOME_URL ? jsonResponse(nativeGenome) : undefined,
    );
    const style = payload<{ style: { units: { relation: string }; css: Record<string, string> } }>(
      await client.callTool({
        name: "moonvy_get_node_style",
        arguments: { url: FILE_URL, nodeId: "1462:20618" },
      }),
    );
    expect(style.style.units.relation).toBe("1px = 2rpx");
    expect(style.style.css.border).toBe("2rpx solid #ffffff");

    const scoped = payload<{ tree: unknown[] }>(
      await client.callTool({
        name: "moonvy_get_tree",
        arguments: { url: FILE_URL, frameId: "1462:20496" },
      }),
    );
    expect(scoped.tree).toHaveLength(1);

    const missing = await client.callTool({
      name: "moonvy_get_tree",
      arguments: { url: FILE_URL, frameId: "nope" },
    });
    expect(missing.isError).toBe(true);
    expect(text(missing)).toContain("Frame nope was not found");
    // 列出可用画板，不必再调用一次 moonvy_get_design。
    expect(text(missing)).toContain("1462:20496 (学生档案-详情)");
    await client.close();
  });

  it("returns compact trees by default and full styles on request", async () => {
    const client = await connect();
    type Tree = { tree: { css?: object; style?: { units: object } }[]; nodeCount: number };
    const call = async (args: object) =>
      payload<Tree>(
        await client.callTool({ name: "moonvy_get_tree", arguments: { url: FILE_URL, ...args } }),
      );
    const compact = await call({ nodeId: "1:4" });
    expect(compact).toMatchObject({ nodeCount: 1, tree: [{ css: { background: "#1677ff" } }] });
    expect(compact.tree[0]?.style).toBeUndefined();
    const full = await call({ nodeId: "1:4", detail: "full" });
    expect(full.tree[0]?.style?.units).toBeTruthy();

    const spec = payload<{ tokens: { colors: string[] } }>(
      await client.callTool({
        name: "moonvy_get_ui_spec",
        arguments: { url: FILE_URL, nodeId: "1:4" },
      }),
    );
    expect(spec.tokens.colors).toEqual(["#1677ff"]);
    await client.close();
  });

  it("keeps large designs within the character budget", async () => {
    const children = Array.from({ length: 1_500 }, (_, index) => ({
      id: `9:${index}`,
      name: `图层-${index}`,
      type: "layer",
      rect: { x: 0, y: index * 10, w: 100, h: 8 },
      fills: [{ type: "color", color: { r: index % 256, g: 2, b: 3 } }],
    }));
    const pages = [
      { id: "9:p", name: "长页", type: "artboard", rect: { x: 0, y: 0, w: 375, h: 1 }, children },
    ];
    const client = await connect((request) =>
      request.url === GENOME_URL ? jsonResponse({ pages }) : undefined,
    );
    const call = async (name: string, args: object = {}) =>
      text(await client.callTool({ name, arguments: { url: FILE_URL, ...args } }));
    for (const name of ["moonvy_get_ui_spec", "moonvy_get_tree", "moonvy_list_layers"]) {
      const result = await call(name);
      expect(result.length).toBeLessThanOrEqual(46_000);
      expect(result.length).toBeGreaterThan(30_000);
      expect(JSON.parse(result)).toMatchObject({ truncated: true, truncatedBy: "maxChars" });
    }
    const raised = JSON.parse(await call("moonvy_get_tree", { maxChars: 500_000 })) as object;
    expect(raised).toMatchObject({ nodeCount: 1_501, truncated: false });
    expect(raised).not.toHaveProperty("truncatedBy");
    await client.close();
  });

  it("gives each platform only the notes that apply to it", async () => {
    const client = await connect();
    const notesOf = async (platform: string) =>
      payload<{ implementationNotes: string[] }>(
        await client.callTool({
          name: "moonvy_get_ui_spec",
          arguments: { url: FILE_URL, platform },
        }),
      ).implementationNotes.join("\n");
    const [web, ios] = [await notesOf("web"), await notesOf("ios")];
    // Web 页面按设计图宽度 1:1 显示，不随桌面窗口放大。
    expect(web).toContain("min(100vw, 750px)");
    // 与该设计稿无关的说明不返回。
    expect(web).not.toContain("CSS border or outline cannot reproduce");
    expect(ios).not.toContain("100vw");
    expect(ios).not.toContain("CSS border or outline cannot reproduce");
    for (const notes of [web, ios]) expect(notes).toContain("tokens.fonts");
    await client.close();
  });

  it("returns a line-based tree without notes on request", async () => {
    const client = await connect();
    const result = text(
      await client.callTool({
        name: "moonvy_get_ui_spec",
        arguments: { url: FILE_URL, format: "tree", includeNotes: false },
      }),
    );
    const [header = "", marker, ...lines] = result.split("\n");
    expect(marker).toBe("TREE");
    expect(lines).toHaveLength(4);
    expect(lines[0]).toMatch(/^\[frame\] "新增学生" #1:1 /);
    const spec = JSON.parse(header) as { tokens: object };
    expect(spec).not.toHaveProperty("implementationNotes");
    expect(spec).not.toHaveProperty("tree");
    expect(spec.tokens).not.toHaveProperty("colorCounts");
    // 签名同样不能出现在这种格式里。
    expect(result).not.toContain("preview-secret");
    await client.close();
  });

  it("switches every design tool to native output", async () => {
    const genome = { ...sketchGenome, meta: { designRatio: 2 } };
    const client = await connect((request) =>
      request.url === GENOME_URL ? jsonResponse(genome) : undefined,
    );
    const call = async (name: string, args: object = {}) =>
      payload<Record<string, unknown>>(
        await client.callTool({
          name,
          arguments: { url: FILE_URL, platform: "android", ...args },
        }),
      );
    const spec = await call("moonvy_get_ui_spec");
    expect(spec).toMatchObject({ units: "1px = 0.5dp", tokens: { units: { cssUnit: "dp" } } });
    expect(JSON.stringify(spec)).not.toMatch(/"css":\{"(width|left)/);
    expect(await call("moonvy_get_node_style", { nodeId: SKETCH_IDS.button })).toMatchObject({
      units: "1px = 0.5dp",
      frame: { width: 212, height: 44 },
      style: { backgroundBlur: 16 },
    });
    // 不同平台的结果各自缓存，互不影响。
    expect(await call("moonvy_get_tree", { platform: "web" })).toMatchObject({
      units: "1px = 1rpx",
    });
    await client.close();
  });

  it("stops downloading folder designs once the layer budget is spent", async () => {
    let loads = 0;
    const client = await connect((request) => {
      if (request.url === `${API}/anynode/list`) {
        const list = ["f1", "f2", "f3"].map((id) => ({ id, type: "design", name: id }));
        return jsonResponse({ list, hasNext: false });
      }
      if (request.url === `${API}/anynode/get`) loads += 1;
      return undefined;
    });
    const result = payload<{
      truncated: boolean;
      files: { truncatedBy?: string; layers?: unknown[] }[];
      skippedFiles: number;
      succeeded: number;
      truncatedFiles: number;
      budgetExhaustedBy?: string;
    }>(
      await client.callTool({
        name: "moonvy_get_folder_layers",
        arguments: { url: "https://moonvy.com/project/p/d", maxTotalNodes: 1, concurrency: 1 },
      }),
    );
    expect(loads).toBe(1);
    expect(result.truncated).toBe(true);
    expect(result.files).toHaveLength(3);
    expect(result).toMatchObject({
      skippedFiles: 2,
      succeeded: 1,
      truncatedFiles: 3,
      budgetExhaustedBy: "maxTotalNodes",
    });
    expect(result.files.slice(1).every((file) => file.truncatedBy === "maxTotalNodes")).toBe(true);
    await client.close();
  });

  it("counts file entries towards the folder character budget", async () => {
    const list = Array.from({ length: 120 }, (_, index) => ({
      id: `file-${index}`,
      type: "design",
      name: `设计稿 ${index}`,
    }));
    const client = await connect((request) =>
      request.url === `${API}/anynode/list` ? jsonResponse({ list, hasNext: false }) : undefined,
    );
    const result = await client.callTool({
      name: "moonvy_get_folder_layers",
      arguments: { url: "https://moonvy.com/project/p/d", maxChars: 25_000 },
    });
    expect(text(result).length).toBeLessThanOrEqual(25_000);
    expect(payload(result)).toMatchObject({ totalFiles: 120, truncated: true });
    await client.close();
  });

  it("keeps layer lists within the character budget including their summary", async () => {
    const children = Array.from({ length: 300 }, (_, i) => ({
      id: `9:${i}`,
      name: "n",
      type: "layer",
      rect: { x: 0, y: 0, w: 1, h: 1 },
    }));
    const client = await connect((request) =>
      request.url === GENOME_URL ? jsonResponse({ pages: [{ id: "1:1", children }] }) : undefined,
    );
    // 逐个字符移动上限，总会遇到恰好填满的情况。
    for (let maxChars = 8_000; maxChars < 8_200; maxChars += 7) {
      const result = await client.callTool({
        name: "moonvy_list_layers",
        arguments: { url: FILE_URL, maxChars },
      });
      expect(text(result).length).toBeLessThanOrEqual(maxChars);
      expect(payload(result)).toMatchObject({ truncatedBy: "maxChars" });
    }
    await client.close();
  });

  it("lists project pages", async () => {
    const client = await connect((request) =>
      request.url === `${API}/anynode/list`
        ? jsonResponse({ list: [{ id: "file-1", type: "file", name: "登录页" }], hasNext: false })
        : undefined,
    );
    const listing = payload<{ nodes: { id: string; url: string }[]; truncated: boolean }>(
      await client.callTool({
        name: "moonvy_list_pages",
        arguments: { url: "https://moonvy.com/project/p" },
      }),
    );
    expect(listing).toMatchObject({ truncated: false });
    expect(listing.nodes[0]?.url).toBe("https://moonvy.com/project/p/file-1");
    await client.close();
  });

  it("returns tool errors as isError results and keeps serving", async () => {
    const client = await connect(
      (request) =>
        request.url === `${API}/anynode/get`
          ? jsonResponse({ message: "Forbidden Bearer t0ken" }, 403)
          : undefined,
      "t0ken",
      DEBUG,
    );
    const failed = await client.callTool({
      name: "moonvy_get_design",
      arguments: { url: FILE_URL },
    });
    expect(failed.isError).toBe(true);
    expect(text(failed)).toContain("HTTP 403");
    expect(text(failed)).not.toContain("t0ken");
    expect(
      payload(await client.callTool({ name: "moonvy_parse_url", arguments: { url: FILE_URL } })),
    ).toHaveProperty("projectId", "p");
    await client.close();
  });
});

describe("asset tools over MCP", () => {
  let dir: string;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "mcp-server-moonvy-it-"));
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  /** 返回包含一个切图和一个画板快照的设计稿。 */
  const connectWithSlice = async (png: string, large: string) => {
    const genome: Genome = {
      pages: [
        {
          id: "frame",
          name: "Board",
          snapshot: "snap-hash",
          children: [
            {
              id: "2:1",
              name: "Search Icon",
              slices: { base: { id: "small", ratio: 1 }, max: { id: "large", ratio: 2 } },
            },
          ],
        },
      ],
    };
    return connect((request) => {
      if (request.url === `${API}/anynode/get`) {
        const node = { ...fileNode, meta: { assets: { small: png, large, "snap-hash": png } } };
        return jsonResponse({ data: { node } });
      }
      return request.url === GENOME_URL ? jsonResponse(genome) : undefined;
    });
  };

  it("writes a review report, lists the problems and always reads the latest design", async () => {
    const page = await pngDataUrl(200, 400, "#ffffff");
    let icon = "形状";
    const client = await connect((request) => {
      if (request.url === "https://fs.moonvy.com/page.png") {
        return new Response(Buffer.from(page.split(",")[1] ?? "", "base64"), {
          headers: { "content-type": "image/png" },
        });
      }
      if (request.url !== GENOME_URL) return undefined;
      const rect = { x: 20, y: 200, w: 24, h: 28 };
      return jsonResponse({
        meta: { designRatio: 2 },
        images: { page: { url: "https://fs.moonvy.com/page.png" } },
        pages: [
          {
            id: "page",
            name: "登录页",
            type: "artboard",
            isFrame: true,
            rect: { x: 0, y: 0, w: 200, h: 400 },
            snapshot: "page",
            children: icon
              ? [
                  {
                    id: "icon",
                    name: "铃铛",
                    type: "group",
                    rect,
                    children: [{ id: "shape", name: icon, type: "layer", rect }],
                  },
                ]
              : [],
          },
        ],
      });
    });
    interface Review {
      report: string;
      must: number;
      failed: number;
      problems: object[];
    }
    const outputDir = await mkdtemp(join(tmpdir(), "moonvy-reviews-"));
    const review = async () =>
      payload<Review>(
        await client.callTool({
          name: "moonvy_review_designs",
          arguments: { url: FILE_URL, outputDir },
        }),
      );
    const first = await review();
    expect(first).toMatchObject({
      must: 1,
      failed: 0,
      problems: [{ level: "must", problem: "图标漏标切图", layer: "铃铛", designs: ["登录页"] }],
    });
    const html = await readFile(first.report, "utf8");
    expect(html).toContain("1 个要改");
    expect(html).toContain('class="sheet"><img src="data:image/jpeg;base64,');

    // UI 重新上传后立即复查，不能读到缓存里的旧稿，也不能覆盖上一份报告。
    icon = "";
    const second = await review();
    expect(second).toMatchObject({ must: 0, problems: [] });
    expect((await readdir(outputDir)).length).toBe(2);

    await rm(outputDir, { recursive: true, force: true });
    await client.close();
  });

  it("keeps the project index when the API answers with something else", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "moonvy-drift-"));
    let body: object = { list: [{ id: "f", type: "design", name: "首页" }], hasNext: false };
    const client = await connect(
      (request) => (request.url === `${API}/anynode/list` ? jsonResponse(body) : undefined),
      "t0ken",
      { MOONVY_CACHE_TTL_MS: "1" },
    );
    const sync = () =>
      client.callTool({
        name: "moonvy_sync_project",
        arguments: { projectUrl: "https://moonvy.com/project/p", workspaceDir: workspace },
      });
    const catalog = () => readFile(join(workspace, ".moonvy-mcp", "catalog.json"), "utf8");
    expect((await sync()).isError).toBeUndefined();
    const before = await catalog();
    await new Promise((resolve) => setTimeout(resolve, 10));
    body = { code: 401, message: "token expired" };
    const failed = await sync();
    expect(failed.isError).toBe(true);
    expect(text(failed)).toContain("token expired");
    expect(await catalog()).toBe(before);
    await rm(workspace, { recursive: true, force: true });
    await client.close();
  });

  it("writes reports to an ignored workspace folder unless told otherwise", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "moonvy-workspace-"));
    const client = await connect();
    const review = (args: object) =>
      client.callTool({ name: "moonvy_review_designs", arguments: { url: FILE_URL, ...args } });
    const folder = join(workspace, ".moonvy-mcp", "review");
    const { report } = payload<{ report: string }>(await review({ workspaceDir: workspace }));
    expect(dirname(report)).toBe(folder);
    expect(await readFile(join(folder, ".gitignore"), "utf8")).toBe("*\n");
    // 用户改过的忽略规则不能被覆盖。
    await writeFile(join(folder, ".gitignore"), "custom\n");
    await review({ workspaceDir: workspace });
    expect(await readFile(join(folder, ".gitignore"), "utf8")).toBe("custom\n");

    const elsewhere = join(workspace, "out");
    await review({ workspaceDir: workspace, outputDir: elsewhere });
    expect(await readdir(elsewhere)).toHaveLength(1);
    expect(text(await review({}))).toContain("workspaceDir or outputDir");
    await rm(workspace, { recursive: true, force: true });
    await client.close();
  });

  it("lets the AI judge unclear layers from pictures before the final report", async () => {
    const page = Buffer.from((await pngDataUrl(200, 400, "#ffffff")).split(",")[1] ?? "", "base64");
    const client = await connect((request) => {
      if (request.url === "https://fs.moonvy.com/page.png") {
        return new Response(page, { headers: { "content-type": "image/png" } });
      }
      if (request.url !== GENOME_URL) return undefined;
      const tag = (id: string, w: number) => ({
        id,
        name: "矩形",
        type: "layer",
        subType: "vector",
        borderRadius: 0,
        rect: { x: 20, y: 100, w, h: 42 },
        fills: [{ type: "color", color: { r: 255, g: 77, b: 181 } }],
      });
      return jsonResponse({
        meta: { from: "sketch" },
        images: { page: { url: "https://fs.moonvy.com/page.png" } },
        pages: [
          {
            id: "page",
            name: "登录页",
            type: "artboard",
            isFrame: true,
            rect: { x: 0, y: 0, w: 200, h: 400 },
            snapshot: "page",
            children: [tag("bent", 88), tag("plain", 120)],
          },
        ],
      });
    });
    const outputDir = await mkdtemp(join(tmpdir(), "moonvy-checks-"));
    const review = (extra: object = {}) =>
      client.callTool({
        name: "moonvy_review_designs",
        arguments: { url: FILE_URL, outputDir, ...extra },
      });
    const first = await review();
    const { checks, confirm } = payload<{ confirm: number; checks: { id: string }[] }>(first);
    expect(confirm).toBe(2);
    expect(checks).toMatchObject([{ number: 1 }, { number: 2 }]);
    expect(first.content).toMatchObject([{ type: "text" }, { type: "image" }]);

    const verdicts = [
      { id: checks[0]?.id, result: "fix", reason: "左下角是弯角" },
      { id: checks[1]?.id, result: "ignore", reason: "普通矩形" },
      { id: "gone", result: "ignore", reason: "已不存在" },
    ];
    const second = await review({ verdicts });
    expect(second.content).toHaveLength(1);
    const final = payload<{ report: string }>(second);
    expect(final).toMatchObject({ must: 1, confirm: 0, unlikely: 1, unknownVerdicts: ["gone"] });
    expect(final).not.toHaveProperty("checks");
    expect(await readFile(final.report, "utf8")).toContain("AI 判断：左下角是弯角");

    await rm(outputDir, { recursive: true, force: true });
    await client.close();
  });

  it("lists, exports and downloads assets", async () => {
    const client = await connectWithSlice(await pngDataUrl(8, 8), await pngDataUrl(16, 16));

    const slices = payload<{ count: number; slices: { nodeId: string }[] }>(
      await client.callTool({ name: "moonvy_list_slices", arguments: { url: FILE_URL } }),
    );
    expect(slices).toMatchObject({ count: 1 });
    expect(slices.slices[0]?.nodeId).toBe("2:1");

    const exported = payload<{ saved: number; files: { filename: string }[] }>(
      await client.callTool({
        name: "moonvy_export_slices",
        arguments: {
          url: FILE_URL,
          outputDir: dir,
          formats: ["png", "webp"],
          scales: [1, 2],
          rename: { "2:1": "search" },
        },
      }),
    );
    expect(exported.saved).toBe(4);
    expect(exported.files.map((file) => file.filename).sort()).toEqual([
      "search.png",
      "search.webp",
      "search@2x.png",
      "search@2x.webp",
    ]);
    expect((await readdir(dir)).sort()).toEqual([
      "search.png",
      "search.webp",
      "search@2x.png",
      "search@2x.webp",
    ]);

    const downloaded = payload<{ success: boolean; path: string; type: string }>(
      await client.callTool({
        name: "moonvy_download_asset",
        arguments: { url: FILE_URL, nodeId: "2:1", type: "snapshot", outputDir: dir },
      }),
    );
    expect(downloaded).toMatchObject({ success: true, type: "snapshot" });
    expect(downloaded.path).toBe(join(dir, "Board.png"));
    await client.close();
  });

  it("returns layer snapshots and file previews as images", async () => {
    const png = await pngDataUrl(2000, 1000);
    const client = await connectWithSlice(png, png);
    const result = await client.callTool({
      name: "moonvy_get_screenshot",
      arguments: { url: FILE_URL, nodeId: "2:1", maxDimension: 500 },
    });
    // 图层自身没有快照，返回的是祖先画板的图。
    expect(payload(result)).toMatchObject({
      sourceNodeId: "frame",
      exact: false,
      width: 500,
      height: 250,
    });
    const blocks = result.content as { type: string; mimeType?: string; data?: string }[];
    expect(blocks[1]).toMatchObject({ type: "image", mimeType: "image/jpeg" });
    expect(Buffer.from(blocks[1]?.data ?? "", "base64").subarray(0, 2)).toEqual(
      Buffer.from([0xff, 0xd8]),
    );
    await client.close();

    const urls: string[] = [];
    const bytes = Buffer.from(png.split(",")[1] ?? "", "base64");
    const previewClient = await connect((request) => {
      urls.push(request.url);
      return request.url.startsWith("https://fs.moonvy.com/preview.png")
        ? new Response(bytes, { headers: { "content-type": "image/png" } })
        : undefined;
    });
    const preview = await previewClient.callTool({
      name: "moonvy_get_screenshot",
      arguments: { url: FILE_URL },
    });
    expect(payload(preview)).toMatchObject({ exact: true, width: 1024 });
    // 签名只用于下载，不返回给模型。
    expect(urls).toContain("https://fs.moonvy.com/preview.png?token=preview-secret");
    expect(text(preview)).not.toContain("preview-secret");
    expect(urls).not.toContain(GENOME_URL);
    await previewClient.close();
  });

  it("opens a design with its outline and the whole picture", async () => {
    const png = await pngDataUrl(750, 1624);
    const bytes = Buffer.from(png.split(",")[1] ?? "", "base64");
    let broken = false;
    const client = await connect(
      (request) =>
        !broken && request.url.startsWith("https://fs.moonvy.com/preview.png")
          ? new Response(bytes, { headers: { "content-type": "image/png" } })
          : undefined,
      "t0ken",
      DEBUG,
    );
    const open = async (args: object = {}) => {
      const result = await client.callTool({
        name: "moonvy_get_design",
        arguments: { url: FILE_URL, ...args },
      });
      return result.content as { type: string; text?: string }[];
    };
    const [meta, outline, image] = await open();
    expect(JSON.parse(meta?.text ?? "")).toMatchObject({
      title: "登录页",
      screenshot: { width: 473, height: 1024, scale: 1.2613 },
    });
    expect(outline?.text).toContain('[rect] "确认按钮" #1:4 32,160 120x40');
    expect(image?.type).toBe("image");
    expect(await open({ overview: false })).toHaveLength(1);

    // 预览图取不到时仍能靠大纲继续。
    broken = true;
    await client.callTool({ name: "moonvy_clear_cache", arguments: {} });
    const partial = await open();
    expect(partial).toHaveLength(2);
    expect(
      partial
        .filter((block): block is { type: "text"; text: string } => block.type === "text")
        .filter((block) => block.text.trimStart().startsWith("{"))
        .map((block) => JSON.parse(block.text) as Record<string, unknown>)
        .find(
          (value) =>
            (value.previewAsset as { available?: boolean } | undefined)?.available === false,
        ),
    ).toMatchObject({ previewAsset: { available: false } });
    await client.close();
  });

  it("treats UUID layer IDs from Sketch designs as layers", async () => {
    const png = await pngDataUrl(48, 48);
    const client = await connect((request) => {
      if (request.url === `${API}/anynode/get`) {
        const node = { ...fileNode, meta: { assets: { "icon-hash": png, "snap-hash": png } } };
        return jsonResponse({ data: { node } });
      }
      return request.url === GENOME_URL ? jsonResponse(sketchGenome) : undefined;
    });
    const asset = await client.callTool({
      name: "moonvy_download_asset",
      arguments: { url: FILE_URL, nodeId: SKETCH_IDS.icon, outputDir: dir },
    });
    expect(payload(asset)).toMatchObject({ type: "slice", filename: "Icon.png" });
    const shot = async (nodeId: string) =>
      payload(
        await client.callTool({
          name: "moonvy_get_screenshot",
          arguments: { url: FILE_URL, nodeId },
        }),
      );
    expect(await shot(SKETCH_IDS.board)).toMatchObject({ exact: true });

    // `tree` 格式中的短 ID 可直接用于其他工具；测试数据的前 8 位相同，因此会自动加长。
    const spec = text(
      await client.callTool({
        name: "moonvy_get_ui_spec",
        arguments: { url: FILE_URL, format: "tree" },
      }),
    );
    const shortId = /"Icon" #(\S+)/.exec(spec)?.[1] ?? "";
    expect(SKETCH_IDS.icon.startsWith(shortId)).toBe(true);
    const exported = await client.callTool({
      name: "moonvy_export_slices",
      arguments: {
        url: FILE_URL,
        nodeIds: [shortId],
        outputDir: join(dir, "short"),
        rename: { [shortId]: "play" },
      },
    });
    expect(payload(exported)).toMatchObject({ saved: 1, files: [{ filename: "play.png" }] });
    expect(await shot(SKETCH_IDS.icon)).toMatchObject({
      exact: false,
      sourceNodeId: SKETCH_IDS.board,
    });
    await client.close();
  });

  it("records unsliced pictures in the workspace", async () => {
    const client = await connect((request) =>
      request.url === GENOME_URL ? jsonResponse(sketchGenome) : undefined,
    );
    const result = await client.callTool({
      name: "moonvy_record_missing_images",
      arguments: { url: FILE_URL, workspaceDir: dir },
    });
    expect(payload(result)).toMatchObject({
      path: join(dir, ".moonvy-mcp", "missing-images.json"),
      count: 1,
      images: [{ nodeId: SKETCH_IDS.cover }],
      error: expect.stringMatching(/^ERROR \[登录页 \/ 登录页\] 1 layer .*#ff0000.*MOONVY_MISSING/),
    });
    // 不需要额外调用，读取规格时就能看到缺图。
    const spec = payload(
      await client.callTool({ name: "moonvy_get_ui_spec", arguments: { url: FILE_URL } }),
    );
    expect(spec).toMatchObject({ missingImages: [{ nodeId: SKETCH_IDS.cover, kind: "image" }] });
    await client.close();
  });

  it("locates missing artwork by folder and design name", async () => {
    const vector = { type: "layer", subType: "vector", borderRadius: 0, fills: [] };
    const rect = { x: 0, y: 0, w: 20, h: 20 };
    const genome: Genome = {
      meta: { from: "figma" },
      pages: [
        { id: "1:1", name: "书架-追更", children: [{ ...vector, id: "1:2", name: "蒙版", rect }] },
      ],
    };
    let folderFails = false;
    const client = await connect((request) => {
      if (request.url === GENOME_URL) return jsonResponse(genome);
      if (request.url !== `${API}/anynode/get`) return undefined;
      if ((request.body as JsonObject).id === "f") {
        const node = { ...fileNode, name: "书架-追更", parentId: "dir" };
        return jsonResponse({ data: { node } });
      }
      if (folderFails) return jsonResponse({ message: "no access" }, 403);
      return jsonResponse({ data: { node: { id: "dir", name: "短剧3.0" } } });
    });
    const spec = async () =>
      payload<JsonObject>(
        await client.callTool({
          name: "moonvy_get_ui_spec",
          arguments: { url: FILE_URL, workspaceDir: dir },
        }),
      );
    // Only an unverified outline: worth a check, but not an error yet.
    expect(await spec()).toMatchObject({
      missingImagesError: expect.stringMatching(/^CHECK \[短剧3\.0 \/ 书架-追更\] 1 layer /),
      unverifiedShapes: [{ nodeId: "1:2", path: "书架-追更 / 蒙版" }],
    });
    const saved = JSON.parse(await readFile(join(dir, ".moonvy-mcp/missing-images.json"), "utf8"));
    expect(saved).toMatchObject({
      designs: { f: { folder: "短剧3.0", name: "书架-追更", unverified: [{ nodeId: "1:2" }] } },
    });
    await client.callTool({
      name: "moonvy_record_missing_images",
      arguments: { url: FILE_URL, workspaceDir: dir, nodeIds: ["1:2"] },
    });
    const confirmed = await spec();
    expect(confirmed).toMatchObject({
      missingImagesError: expect.stringMatching(/^ERROR \[短剧3\.0 \/ 书架-追更\] 1 layer /),
      missingImages: [{ nodeId: "1:2", kind: "reported" }],
    });
    expect(confirmed).not.toHaveProperty("unverifiedShapes");

    // The folder name is a convenience: losing it must not hide the report.
    folderFails = true;
    expect(await spec()).toMatchObject({
      missingImagesError: expect.stringMatching(/^ERROR \[书架-追更\] 1 layer /),
    });
    await client.close();
  });

  it("maps components to code and diffs against fresh data", async () => {
    let genome: Genome = sketchGenome;
    const client = await connect((request) =>
      request.url === GENOME_URL ? jsonResponse(genome) : undefined,
    );
    const workspaceDir = join(dir, "app");
    await mkdir(join(workspaceDir, ".moonvy-mcp"), { recursive: true });
    await writeFile(
      join(workspaceDir, ".moonvy-mcp", "components.json"),
      '{"video/*": "@/components/VideoIcon"}',
    );
    const call = async (name: string) =>
      payload(await client.callTool({ name, arguments: { url: FILE_URL, workspaceDir } }));
    expect(await call("moonvy_get_ui_spec")).toMatchObject({
      codeComponents: [{ name: "video/play", import: "@/components/VideoIcon" }],
      unmappedComponents: [],
      missingImagesFile: { count: 1 },
    });
    expect(
      JSON.parse(await readFile(join(workspaceDir, ".moonvy-mcp/missing-images.json"), "utf8")),
    ).toMatchObject({ designs: { f: { images: [{ snapshotAvailable: true }] } } });

    expect(await call("moonvy_diff_design")).toMatchObject({ status: "baseline_created" });
    // 缓存仍在有效期内，也必须读到新版本。
    genome = { ...sketchGenome, pages: [] };
    expect(await call("moonvy_diff_design")).toMatchObject({
      status: "changed",
      counts: { removed: 1 },
    });
    await client.close();
  });

  it("compares two layers or designs, but not a design with itself", async () => {
    const client = await connect();
    const compare = (args: object) =>
      client.callTool({ name: "moonvy_compare_designs", arguments: { url: FILE_URL, ...args } });
    expect(payload(await compare({ nodeId: "1:3", otherNodeId: "1:4" }))).toMatchObject({
      status: "different",
      from: { id: "1:3" },
      to: { id: "1:4" },
    });
    expect(payload(await compare({ otherUrl: `${FILE_URL}2` }))).toMatchObject({
      status: "identical",
    });
    expect(text(await compare({}))).toContain("Both sides are the same");
    await client.close();
  });

  it("returns a region with numbered layers as two pictures", async () => {
    const bytes = Buffer.from((await pngDataUrl(750, 1624)).split(",")[1] ?? "", "base64");
    const client = await connect((request) =>
      request.url.startsWith("https://fs.moonvy.com/preview.png")
        ? new Response(bytes, { headers: { "content-type": "image/png" } })
        : undefined,
    );
    const inspect = (args: object) =>
      client.callTool({ name: "moonvy_inspect_region", arguments: { url: FILE_URL, ...args } });
    const result = await inspect({ region: { x: 16, y: 100, width: 343, height: 200 } });
    expect(payload(result)).toMatchObject({
      frame: { id: "1:1" },
      layers: [
        { number: 1, id: "1:3", text: "新增学生", x: 32, y: 120 },
        { number: 2, id: "1:4", x: 32, y: 160, width: 120, height: 40 },
      ],
      omittedLayers: 0,
    });
    expect((result.content as { type: string }[]).map(({ type }) => type)).toEqual([
      "text",
      "image",
      "image",
    ]);
    expect(text(await inspect({}))).toContain("either region or nodeIds");
    await client.close();
  });

  it("downloads whole files and previews by top-level file ID", async () => {
    const client = await connect((request) => {
      if (request.url === `${API}/anynode/get`) {
        const requested = (request.body as { id?: string }).id;
        const node = {
          id: "file-uuid",
          name: "source file",
          files: { file: { url: "https://fs.moonvy.com/design.sketch" } },
          preview: { large: "https://fs.moonvy.com/large.png?sign=secret" },
        };
        return jsonResponse({ data: { node: requested === "file-uuid" ? node : {} } });
      }
      if (request.url === "https://fs.moonvy.com/design.sketch") {
        return new Response("binary", { headers: { "content-type": "application/octet-stream" } });
      }
      return undefined;
    });

    const file = payload<{ filename: string; type: string; bytes: number }>(
      await client.callTool({
        name: "moonvy_download_asset",
        arguments: { url: FILE_URL, nodeId: "file-uuid", outputDir: dir },
      }),
    );
    // 空格被替换；无法识别 Content-Type 时不追加扩展名。
    expect(file).toMatchObject({ filename: "source_file", type: "file", bytes: 6 });

    const missing = await client.callTool({
      name: "moonvy_download_asset",
      arguments: { url: FILE_URL, nodeId: "unknown-id", outputDir: dir },
    });
    expect(missing.isError).toBe(true);
    await client.close();
  });

  it("rejects relative output directories", async () => {
    const client = await connect();
    const result = await client.callTool({
      name: "moonvy_export_slices",
      arguments: { url: FILE_URL, outputDir: "assets" },
    });
    expect(result.isError).toBe(true);
    expect(text(result)).toContain("absolute");
    await client.close();
  });
});
