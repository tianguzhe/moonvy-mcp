import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { suggestCodeMap, writeCodeMap } from "../../src/core/codeMap";
import { collapseMapped, readComponentMap, resolveComponents } from "../../src/core/components";
import { diffDesign } from "../../src/core/diff";
import { createGenomeReader } from "../../src/core/genome/reader";
import type { DesignData, GenomeNode } from "../../src/types/moonvy";
import { DEFAULT_UNIT_CONFIG, type LayerTreeNode } from "../../src/types/style";

let dir: string;
const dataFile = (name: string) => join(dir, ".moonvy-mcp", name);

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "moonvy-workspace-"));
  await mkdir(join(dir, ".moonvy-mcp"));
});
afterEach(() => rm(dir, { recursive: true, force: true }));

describe("component mapping", () => {
  const node = (component: string, children: LayerTreeNode[] = []) =>
    ({
      id: component,
      name: "",
      type: "instance",
      component,
      children,
    }) as unknown as LayerTreeNode;

  it("prefers exact names, then the longest wildcard, and lists the rest", async () => {
    await writeFile(
      dataFile("components.json"),
      JSON.stringify({
        "Button/*": { import: "@/Button", component: "Button", usage: "<Button />" },
        "Button/Icon/*": "@/IconButton",
        "Button/Link": "@/Link",
      }),
    );
    const mappings = await readComponentMap(dir);
    const tree = [
      node("Button/Primary", [node("Button/Icon/Small"), node("Button/Link"), node("Avatar")]),
      node("Button/Primary"),
    ];
    expect(resolveComponents(tree, mappings)).toEqual({
      codeComponents: [
        { name: "Button/Primary", import: "@/Button", component: "Button", usage: "<Button />" },
        { name: "Button/Icon/Small", import: "@/IconButton" },
        { name: "Button/Link", import: "@/Link" },
      ],
      unmappedComponents: ["Avatar"],
    });
  });

  it("treats a missing file as empty and reports a broken one", async () => {
    expect((await readComponentMap(dir)).size).toBe(0);
    await writeFile(dataFile("components.json"), "{");
    await expect(readComponentMap(dir)).rejects.toThrow(/not valid JSON/);
    await writeFile(dataFile("components.json"), '{"Button": {"path": "x"}}');
    await expect(readComponentMap(dir)).rejects.toThrow(/"Button" must be/);
    await expect(readComponentMap("relative")).rejects.toThrow(/absolute/);
  });
});

describe("design diff", () => {
  const layer = (id: string, extra: object = {}): GenomeNode => ({
    id,
    name: id,
    type: "layer",
    rect: { x: 0, y: 0, w: 10, h: 10 },
    fills: [{ type: "color", color: { r: 255, g: 0, b: 0 } }],
    ...extra,
  });
  const design = (children: GenomeNode[], version = 1): DesignData => ({
    ids: {
      projectId: "p",
      dirId: "d",
      fileId: "f/1",
      cleanUrl: "https://moonvy.com/project/p/d/f",
    },
    node: { name: "登录页", versionLastNo: version },
    genome: {
      pages: [
        {
          id: "page",
          name: "page",
          type: "artboard",
          rect: { x: 0, y: 0, w: 375, h: 100 },
          children,
        },
      ],
    },
  });
  const slice = (hash: string) => layer("icon", { slices: { base: { id: hash } } });
  const before = design([
    layer("a"),
    layer("b"),
    slice("h1"),
    layer("old", { children: [layer("old-1")] }),
  ]);
  const after = design(
    [
      layer("a", { rect: { x: 5, y: 0, w: 10, h: 10 } }),
      layer("b", { fills: [{ type: "color", color: { r: 0, g: 0, b: 255 } }] }),
      slice("h2"),
      layer("new", { children: [layer("new-1"), layer("new-2")] }),
    ],
    2,
  );

  it("saves a baseline first and then reports only real changes", async () => {
    const first = await diffDesign(dir, before);
    expect(first).toMatchObject({ status: "baseline_created", baselineSaved: true });
    expect(first.snapshotPath).toBe(dataFile("snapshots/f%2F1.json"));
    expect(await diffDesign(dir, before)).toMatchObject({ status: "unchanged" });

    const result = await diffDesign(dir, after);
    expect(result).toMatchObject({
      status: "changed",
      baselineSaved: false,
      version: { from: { number: 1 }, to: { number: 2 } },
      counts: { added: 1, removed: 1, changed: 3 },
    });
    // 整组增删只列最外层。
    expect(result.diff.added).toEqual([{ id: "new", name: "new", path: "page / new", layers: 3 }]);
    expect(result.diff.removed).toEqual([
      { id: "old", name: "old", path: "page / old", layers: 2 },
    ]);
    expect(result.diff.changed.map(({ id, changes }) => [id, changes])).toEqual([
      ["a", { x: { from: 0, to: 5 } }],
      ["b", { background: { from: "#ff0000", to: "#0000ff" } }],
      ["icon", { slice: { from: "h1", to: "h2" } }],
    ]);
  });

  it("keeps the baseline until told to replace it", async () => {
    await diffDesign(dir, before);
    const saved = await readFile(dataFile("snapshots/f%2F1.json"), "utf8");
    await diffDesign(dir, after);
    expect(await readFile(dataFile("snapshots/f%2F1.json"), "utf8")).toBe(saved);
    expect(await diffDesign(dir, after, true)).toMatchObject({
      status: "changed",
      baselineSaved: true,
    });
    expect(await diffDesign(dir, after)).toMatchObject({ status: "unchanged" });
  });

  it("does not overwrite a damaged baseline", async () => {
    await mkdir(dataFile("snapshots"));
    await writeFile(dataFile("snapshots/f%2F1.json"), "[]");
    await expect(diffDesign(dir, before, true)).rejects.toThrow(/unexpected format/);
  });
});

describe("collapseMapped", () => {
  const layer = (id: string, extra: object = {}) =>
    ({ id, name: id, type: "layer", ...extra }) as unknown as LayerTreeNode;

  it("keeps only the wording of mapped components, except for the requested layer", () => {
    const button = layer("button", {
      component: "Button",
      children: [layer("bg"), layer("wrap", { children: [layer("label", { text: "提交" })] })],
    });
    const card = layer("card", { component: "Card", children: [button] });
    const mappings = new Map([["Button", { import: "@/Button" }]]);
    const [collapsed] = collapseMapped([card], mappings);
    expect(collapsed?.children?.[0]).toMatchObject({ childCount: 2, texts: ["提交"] });
    expect(collapsed?.children?.[0]).not.toHaveProperty("children");
    // 读取器会缓存图层树，不能改动原对象。
    expect(button.children).toHaveLength(2);
    expect(collapseMapped([button], mappings)[0]?.children).toHaveLength(2);
  });
});

describe("code mapping", () => {
  const genome = {
    styles: {},
    pages: [
      {
        id: "p",
        name: "p",
        type: "artboard",
        rect: { x: 0, y: 0, w: 375, h: 812 },
        children: [],
      },
    ],
  };
  const reader = createGenomeReader(genome, DEFAULT_UNIT_CONFIG);
  const styled = {
    ...reader,
    buildTree: () => ({
      tree: [
        {
          id: "root",
          children: [
            { id: "a", component: "Button/Primary" },
            { id: "b", component: "支付弹窗" },
            { id: "c", style: { styleNames: { fill: "Brand/Main" } } },
          ],
        } as unknown as LayerTreeNode,
      ],
      nodeCount: 4,
      truncated: false,
      maxDepth: 1,
      maxNodes: 4,
    }),
    extractTokens: () => ({
      ...reader.extractTokens(),
      namedStyles: [
        { kind: "fill" as const, name: "Brand/Main", css: { background: "#FFAA00" }, count: 1 },
      ],
    }),
  };

  it("suggests project files and variables without reading dependencies", async () => {
    await mkdir(join(dir, "src/components/PrimaryButton"), { recursive: true });
    await mkdir(join(dir, "node_modules/lib"), { recursive: true });
    await writeFile(join(dir, "src/components/PrimaryButton/index.vue"), "");
    await writeFile(join(dir, "node_modules/lib/PrimaryButton.vue"), "");
    await writeFile(join(dir, "src/theme.css"), ":root { --accent: #fa0; --size: 4px }");
    expect(await suggestCodeMap(dir, styled, {})).toEqual({
      unmappedComponents: [
        { name: "Button/Primary", candidates: ["src/components/PrimaryButton/index.vue"] },
        { name: "支付弹窗", candidates: [] },
      ],
      unmappedTokens: [
        {
          name: "Brand/Main",
          values: ["#FFAA00"],
          candidates: [{ code: "var(--accent)", value: "#fa0", file: "src/theme.css" }],
        },
      ],
    });
  });

  it("merges saved entries, reports replaced ones and stops suggesting them", async () => {
    await writeFile(dataFile("components.json"), '{"Avatar": "@/Avatar", "Button/*": "@/Old"}');
    const saved = await Promise.all([
      writeCodeMap(dir, { components: { "Button/*": "@/Button" } }),
      writeCodeMap(dir, { tokens: { "Brand/Main": "var(--accent)" } }),
      writeCodeMap(dir, { components: { 支付弹窗: { import: "@/Pay" } } }),
    ]);
    expect(saved[0].components).toMatchObject({
      added: [],
      replaced: [{ name: "Button/*", previous: "@/Old" }],
    });
    expect([...(await readComponentMap(dir)).keys()]).toEqual(["Avatar", "Button/*", "支付弹窗"]);
    expect(await suggestCodeMap(dir, styled, {})).toEqual({
      unmappedComponents: [],
      unmappedTokens: [],
    });
  });

  it("never overwrites a broken file", async () => {
    await writeFile(dataFile("tokens.json"), "{ my notes");
    await expect(writeCodeMap(dir, { components: { A: "@/A" } })).rejects.toThrow(/not valid JSON/);
    expect(await readFile(dataFile("tokens.json"), "utf8")).toBe("{ my notes");
    await expect(readFile(dataFile("components.json"))).rejects.toThrow(/ENOENT/);
  });
});
