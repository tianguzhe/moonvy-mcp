import { describe, expect, it } from "vitest";

import { compareDesigns } from "../../src/core/designCompare";
import type { DesignData, GenomeNode } from "../../src/types/moonvy";

const layer = (
  id: string,
  name: string,
  [x, y, w, h]: number[],
  extra: object = {},
): GenomeNode => ({ id, name, type: "layer", rect: { x, y, w, h }, ...extra });

const label = (id: string, value: string, rect: number[], name = value): GenomeNode => ({
  ...layer(id, name, rect),
  type: "text",
  textbox: { text: value, segments: [{ fontSize: 14 }] },
});

const fill = (r: number, g: number, b: number) => ({
  fills: [{ type: "color", color: { r, g, b } }],
});

const board = (id: string, name: string, children: GenomeNode[]): GenomeNode => ({
  ...layer(id, name, [0, 0, 375, 800]),
  type: "artboard",
  children,
});

const design = (pages: GenomeNode[], fileId = "f"): DesignData => ({
  ids: {
    projectId: "p",
    dirId: "d",
    fileId,
    cleanUrl: `https://moonvy.com/project/p/d/${fileId}`,
  },
  node: { name: fileId },
  genome: { pages },
});

const row = (id: string, title: string, y: number): GenomeNode =>
  layer(id, "row", [0, y, 375, 50], {
    isFrame: true,
    children: [label(`${id}-t`, title, [16, 15, 100, 20], "title")],
  });

describe("compareDesigns", () => {
  it("pairs layers of two states although every ID differs", () => {
    const normal = design([
      board("a", "普通", [
        layer("a1", "button", [16, 100, 100, 40], fill(255, 255, 255)),
        label("a2", "确认", [40, 110, 50, 20]),
      ]),
    ]);
    const selected = design(
      [
        board("b", "选中", [
          layer("b1", "button", [16, 100, 100, 40], fill(255, 0, 0)),
          label("b2", "已选", [40, 110, 50, 20]),
          layer("b3", "check", [90, 100, 10, 10]),
        ]),
      ],
      "g",
    );
    const result = compareDesigns({ design: normal }, { design: selected });
    expect(result).toMatchObject({
      status: "different",
      from: { url: normal.ids.cleanUrl, id: "a", name: "普通", width: 375 },
      to: { url: selected.ids.cleanUrl, id: "b", name: "选中" },
      counts: { added: 1, removed: 0, changed: 2, moved: 0 },
      truncated: false,
    });
    expect(result.added).toEqual([{ id: "b3", name: "check", path: "选中 / check", layers: 1 }]);
    expect(result.changed.map(({ id, otherId, changes }) => [id, otherId, changes])).toEqual([
      ["a1", "b1", { background: { from: "#ffffff", to: "#ff0000" } }],
      ["a2", "b2", { text: { from: "确认", to: "已选" } }],
    ]);
  });

  it("follows the content when a row is inserted, and groups the rows it pushes down", () => {
    const before = design([board("a", "列表", [row("r1", "甲", 0), row("r2", "乙", 50)])]);
    const after = design([
      board("b", "列表", [row("s0", "新", 0), row("s1", "甲", 50), row("s2", "乙", 100)]),
    ]);
    const result = compareDesigns({ design: before }, { design: after });
    expect(result.added).toMatchObject([{ id: "s0", layers: 2 }]);
    expect(result.changed).toEqual([]);
    expect(result.moved).toEqual([
      {
        dx: 0,
        dy: 50,
        count: 2,
        layers: [
          { id: "r1", otherId: "s1", name: "row" },
          { id: "r2", otherId: "s2", name: "row" },
        ],
      },
    ]);
  });

  it("recognizes layers that were only wrapped in a new group", () => {
    const title = (id: string, x: number, y: number) => label(id, "标题", [x, y, 100, 20]);
    const before = design([board("a", "页", [title("t1", 16, 100)])]);
    const after = design([
      board("b", "页", [
        layer("w", "wrap", [0, 90, 375, 40], { isFrame: true, children: [title("t2", 16, 10)] }),
      ]),
    ]);
    const result = compareDesigns({ design: before }, { design: after });
    expect(result.removed).toEqual([]);
    expect(result.added).toEqual([{ id: "w", name: "wrap", path: "页 / wrap", layers: 1 }]);
    // 在画板中的位置没变，不能因为换了父图层就报成移动。
    expect(result).toMatchObject({ changed: [], moved: [] });
  });

  it("compares two layers of one design and ignores where they are", () => {
    const both = design([
      board("a", "按钮", [
        layer("n", "默认", [0, 0, 100, 40], fill(1, 1, 1)),
        layer("h", "悬停", [0, 300, 100, 40], fill(1, 1, 1)),
      ]),
    ]);
    expect(
      compareDesigns({ design: both, nodeId: "n" }, { design: both, nodeId: "h" }),
    ).toMatchObject({ status: "identical", from: { id: "n" }, to: { id: "h" } });
    expect(() =>
      compareDesigns({ design: both, nodeId: "n" }, { design: both, nodeId: "x" }),
    ).toThrow(/was not found/);
  });

  it("treats slices sharing one exported file as the same picture", () => {
    // 每次导出 SVG 时内部 ID 都会变，PNG 却完全相同。
    const icon = (id: string, png: string, svg: string) =>
      layer(id, "icon", [0, 0, 24, 24], { slices: { base: { id: png }, svg: { id: svg } } });
    const page = (id: string, png: string, svg: string) => ({
      design: design([board(id, "页", [icon(`${id}1`, png, svg)])]),
    });
    expect(compareDesigns(page("a", "png", "svg1"), page("b", "png", "svg2")).status).toBe(
      "identical",
    );
    expect(compareDesigns(page("a", "png", "svg1"), page("b", "png2", "svg2"))).toMatchObject({
      counts: { changed: 1 },
    });
  });

  it("does not pair unrelated groups that only share a generic name", () => {
    const icon = layer("a1", "编组", [20, 100, 48, 48], { type: "instance" });
    const card = layer("b1", "编组", [96, 700, 200, 268], {
      type: "artboard",
      children: [label("b2", "Coins", [10, 10, 80, 20])],
    });
    expect(
      compareDesigns(
        { design: design([board("a", "页", [icon])]) },
        { design: design([board("b", "页", [card])]) },
      ).counts,
    ).toEqual({ added: 1, removed: 1, changed: 0, moved: 0 });
  });

  it("warns when the two sides look like different pages, but not for an empty state", () => {
    const texts = (prefix: string, words: string[]) =>
      words.map((word, index) => label(`${prefix}${index}`, word, [16, index * 100, 100, 20]));
    const list = design([board("a", "书架", texts("a", ["甲", "乙", "丙", "丁", "戊", "己"]))]);
    const other = design([
      board(
        "b",
        "充值",
        ["1", "2", "3", "4", "5", "6"].map((name, index) =>
          layer(`b${index}`, name, [200, 50 + index * 100, 60, 60]),
        ),
      ),
    ]);
    expect(compareDesigns({ design: list }, { design: other }).hint).toMatch(
      /popup.*different pages/,
    );

    const long = design([board("c", "书架", texts("c", [..."甲乙丙丁戊己庚辛壬癸子丑寅卯"]))]);
    expect(compareDesigns({ design: long }, { design: list })).not.toHaveProperty("hint");
  });

  it("refuses hidden layers instead of calling them identical", () => {
    const hidden = design([
      board("a", "页", [
        layer("n", "默认", [0, 0, 100, 40], { visible: false }),
        layer("h", "悬停", [0, 300, 100, 40], { visible: false }),
      ]),
    ]);
    expect(() =>
      compareDesigns({ design: hidden, nodeId: "n" }, { design: hidden, nodeId: "h" }),
    ).toThrow(/hidden/);
  });
});
