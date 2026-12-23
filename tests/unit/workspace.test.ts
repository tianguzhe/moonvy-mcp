import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { readComponentMap, resolveComponents } from "../../src/core/components";
import { diffDesign } from "../../src/core/diff";
import type { DesignData, GenomeNode } from "../../src/types/moonvy";
import type { LayerTreeNode } from "../../src/types/style";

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
