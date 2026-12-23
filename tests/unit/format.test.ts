import { describe, expect, it } from "vitest";

import { formatOutline, formatTree } from "../../src/core/genome/format";
import { renderWithinBudget, takeWithinBudget } from "../../src/tools/budget";
import type { LayerTree } from "../../src/types/style";

const card = (id: string, top: string, title = "标题") => ({
  id,
  name: `Frame ${id}`,
  type: "group",
  css: { width: "10px", left: "0px", top },
  children: [
    { id: `${id}-t`, name: title, type: "text", text: title, css: { left: "1px", top: "1px" } },
    { id: `${id}-i`, name: "icon/play", type: "instance", css: { left: "5px", top: "1px" } },
  ],
});

describe("formatTree", () => {
  it("writes one indented line per layer and omits names that carry no information", () => {
    expect(formatTree([card("1", "0px")]).split("\n")).toEqual([
      '[group] #1 css={"width":"10px","left":"0px","top":"0px"}',
      '  [text] #1-t text="标题" css={"left":"1px","top":"1px"}',
      '  [instance] "icon/play" #1-i css={"left":"5px","top":"1px"}',
    ]);
  });

  it("expands identical subtrees once", () => {
    const root = {
      id: "r",
      name: "列表",
      type: "artboard",
      children: [card("1", "0px"), card("2", "20px"), card("3", "40px", "其他")],
    };
    const lines = formatTree([root]).split("\n");
    expect(lines).toHaveLength(8);
    expect(lines[4]).toBe('  [group] #2 sameAs=#1 at={"left":"0px","top":"20px"}');
    expect(lines[5]).toContain("#3 css=");
  });

  it("keeps path names, which missing icon checks rely on", () => {
    expect(formatTree([{ id: "1", name: "Path", type: "layer" }])).toContain('"Path"');
    for (const name of ["矩形 12", "矩形复制 2", "矩形备份", "编组 4备份 3", "Rectangle Copy 2"]) {
      expect(formatTree([{ id: "1", name, type: "layer" }])).toBe("[layer] #1");
    }
  });

  it("does not let layer names or IDs forge extra lines", () => {
    const text = formatTree([{ id: "1\n[text] #9", name: "a\n[text] #8", type: "x y" }]);
    expect(text.split("\n")).toHaveLength(1);
  });
});

describe("formatOutline", () => {
  it("lists names with positions relative to the artboard", () => {
    const layer = (id: string, x: number, y: number, extra: object) =>
      ({
        id,
        name: id,
        type: "group",
        x: 0,
        y: 0,
        relativeX: x,
        relativeY: y,
        width: 10.4,
        height: 20,
        ...extra,
      }) as unknown as LayerTree["tree"][number];
    const inner = layer("2", 5, 6, { name: "矩形", type: "text", text: "字".repeat(60) });
    const icon = layer("3", 1, 1, { hasSlice: true, childCount: 4, component: "icon/play" });
    const section = layer("1", 20, 30, { name: "banner", children: [inner, icon] });
    // 画板自身在画布上的位置不计入。
    const root = layer("0", 0, 0, { name: "首页", type: "artboard", x: 900, children: [section] });
    expect(formatOutline([root]).split("\n")).toEqual([
      '[artboard] "首页" #0 0,0 10x20',
      '  [group] "banner" #1 20,30 10x20',
      `    [text] #2 25,36 10x20 text="${"字".repeat(40)}"`,
      '    [group] "3" #3 21,31 10x20 component="icon/play" slice children=4',
    ]);
  });
});

describe("response budget", () => {
  const tree = (nodeCount: number): LayerTree => ({
    tree: [],
    nodeCount,
    truncated: false,
    maxDepth: 1,
    maxNodes: nodeCount,
  });
  const build = (maxNodes = 1000): LayerTree => tree(maxNodes);
  const render = ({ nodeCount }: LayerTree, cut: boolean): string =>
    `${cut ? "cut" : "all"}:${"h".repeat(500)}${"n".repeat(nodeCount * 10)}`;

  it("leaves small responses alone and fills most of the budget otherwise", () => {
    expect(renderWithinBudget(build, render, 20_000)).toMatch(/^all:/);
    const text = renderWithinBudget(build, render, 5_000);
    expect(text).toMatch(/^cut:/);
    expect(text.length).toBeLessThanOrEqual(5_000);
    expect(text.length).toBeGreaterThan(4_000);
  });

  it("falls back to a single layer when the fixed part alone is too large", () => {
    expect(renderWithinBudget(build, render, 100)).toHaveLength(514);
  });

  it("takes at least one item", () => {
    expect(takeWithinBudget(["aaaa", "bbbb"], 1).items).toEqual(["aaaa"]);
    expect(takeWithinBudget(["aaaa", "bbbb", "cccc"], 14).items).toEqual(["aaaa", "bbbb"]);
  });
});
