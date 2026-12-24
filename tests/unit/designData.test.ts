import { describe, expect, it } from "vitest";

import { compactTree } from "../../src/core/genome/compact";
import { createGenomeReader } from "../../src/core/genome/reader";
import type { GenomeNode } from "../../src/types/moonvy";
import { DEFAULT_UNIT_CONFIG } from "../../src/types/style";

const box = (id: string, [x, y, w, h]: number[], extra: object = {}): GenomeNode => ({
  id,
  name: id,
  type: "layer",
  rect: { x, y, w, h },
  ...extra,
});
const readerOf = (children: GenomeNode[], extra: object = {}) =>
  createGenomeReader(
    {
      genomeVer: 2,
      pages: [box("page", [0, 0, 400, 800], { type: "artboard", children })],
      ...extra,
    },
    { ...DEFAULT_UNIT_CONFIG, cssUnit: "px" },
  );

describe("native auto layout", () => {
  const container = {
    isAutoLayoutContainer: true,
    direction: "HORIZONTAL",
    position: "AUTO",
    mainAxisGap: 8,
    padding: [4, 12, 4, 10],
    mainAxisAlignItems: "MIN",
    crossAxisAlignItems: "CENTER",
    mainAxisSize: "AUTO",
    crossAxisSize: "FIXED",
  };
  const children = [
    box("b", [38, 4, 60, 20], { autoLayout: { position: "AUTO", grow: 1 } }),
    box("a", [10, 4, 20, 20], { autoLayout: { position: "AUTO", alignSelf: "STRETCH" } }),
    box("badge", [100, 0, 10, 10], { autoLayout: { position: "ABSOLUTE" } }),
  ];
  const rowOf = (autoLayout: object, extra: object = {}, items = children) =>
    compactTree(
      readerOf(
        [box("row", [0, 0, 110, 28], { isFrame: true, autoLayout, children: items })],
        extra,
      ).buildTree({ nodeId: "row" }),
    ).tree[0];

  it("prefers the designer's layout and reports how layers resize", () => {
    const row = rowOf(container);
    expect(row?.layout).toEqual({
      source: "design",
      mode: "row",
      gap: "8px",
      align: "center",
      padding: ["4px", "12px", "4px", "10px"],
      // 角标单独定位，不参与排列；顺序按画面而不是绘制顺序。
      items: [1, 0],
    });
    expect(row?.sizing).toEqual({ width: "hug" });
    expect(row?.children?.map(({ sizing }) => sizing)).toEqual([
      { width: "fill" },
      { height: "fill" },
      undefined,
    ]);
  });

  it("drops the gap when items are spread to both ends and keeps wrapping", () => {
    const spread = rowOf({ ...container, mainAxisAlignItems: "SPACE_BETWEEN", mainAxisGap: 99 });
    expect(spread?.layout).toMatchObject({ source: "design", justify: "space-between" });
    expect(spread?.layout).not.toHaveProperty("gap");
    const wrapped = rowOf(
      { ...container, crossAxisAlignItems: "MIN", wrap: "WRAP", crossAxisGap: 6 },
      {},
      [box("c", [10, 30, 20, 20]), ...children.slice(0, 2)],
    );
    expect(wrapped?.layout).toMatchObject({ wrap: true, crossGap: "6px", items: [2, 1, 0] });
  });

  it("reads the padding order of old genomes", () => {
    const old = rowOf({ ...container, padding: [10, 4, 12, 4] }, { genomeVer: 1.4 });
    expect(old?.layout?.padding).toEqual(["4px", "12px", "4px", "10px"]);
  });

  it("falls back to coordinates when the data contradicts them", () => {
    for (const wrong of [{ mainAxisGap: 20 }, { padding: [4, 10, 4, 40] }, { mainAxisGap: -8 }]) {
      expect(rowOf({ ...container, ...wrong })?.layout?.source).toBeUndefined();
    }
    const plain = rowOf({ ...container, ...{ mainAxisGap: 20 } }, {}, children.slice(0, 2));
    expect(plain?.layout).toMatchObject({ mode: "row", gap: "8px" });
  });
});

describe("component variants", () => {
  it("names the component set and lists variant properties", () => {
    const common = {
      m1: { name: "Size=Large, State=Default", componentSetId: "s1", varsProps: { Icon: true } },
      s1: { name: "Button" },
    };
    const reader = readerOf(
      [
        box("set", [0, 0, 10, 10], { masterId: "m1", varsProps: { State: { value: "Hover" } } }),
        box("plain", [0, 0, 10, 10], { masterName: "video/play" }),
        box("lost", [0, 0, 10, 10], { masterName: "Size=Small", masterId: "gone" }),
      ],
      { common },
    );
    const nodes = reader.buildTree().tree[0]?.children ?? [];
    expect(nodes.map(({ component, variant }) => ({ component, variant }))).toEqual([
      { component: "Button", variant: { Size: "Large", State: "Hover", Icon: "true" } },
      { component: "video/play", variant: undefined },
      // 组件集缺失时保留原名，不编造组件名。
      { component: "Size=Small", variant: { Size: "Small" } },
    ]);
  });
});

describe("variable modes", () => {
  const rgb = (r: number, g: number, b: number) => ({ r, g, b, alpha: 1 });
  const variables = {
    collections: {
      theme: {
        defaultModeId: "l",
        modes: [
          { modeId: "l", name: "Light" },
          { modeId: "d", name: "Dark" },
        ],
      },
      base: { defaultModeId: "0", modes: { "0": { name: "Value" } } },
    },
    all: {
      text: {
        name: "Text/Primary",
        collectionId: "theme",
        valuesByMode: { l: { id: "black" }, d: rgb(255, 255, 255) },
      },
      black: { name: "Black", collectionId: "base", valuesByMode: { "0": rgb(20, 20, 20) } },
      radius: { name: "Radius/M", collectionId: "base", valuesByMode: { "0": 8 } },
      loop: { name: "Loop", collectionId: "base", valuesByMode: { "0": { id: "loop" } } },
    },
  };
  const fill = (color: object, variableId: string) => ({
    fills: [{ type: "color", color, varBind: { color: { variableId } } }],
  });

  it("resolves aliases per mode and ignores overridden values", () => {
    const reader = readerOf(
      [
        box("title", [0, 0, 10, 10], fill(rgb(20, 20, 20), "text")),
        box("changed", [0, 0, 10, 10], fill(rgb(1, 200, 3), "text")),
        box("card", [0, 0, 10, 10], {
          borderRadius: 8,
          varBind: { borderRadius: { variableId: "radius" } },
        }),
        box("loop", [0, 0, 10, 10], fill(rgb(1, 1, 200), "loop")),
      ],
      { variables },
    );
    const { variables: used, namedStyles } = reader.extractTokens();
    expect(used).toEqual([
      { name: "Text/Primary", modes: { Light: "#141414", Dark: "#ffffff" }, count: 1 },
      { name: "Radius/M", modes: { Value: 8 }, count: 1 },
    ]);
    expect(namedStyles).toMatchObject([{ kind: "variable", name: "Text/Primary" }]);
  });
});

describe("text case", () => {
  const text = (cases: (string | undefined)[]) =>
    readerOf([
      box("t", [0, 0, 100, 20], {
        type: "text",
        textbox: {
          text: "ab",
          segments: cases.map((textCase, index) => ({
            start: index,
            end: index + 1,
            fontSize: 14,
            textCase,
          })),
        },
      }),
    ]);
  const styleOf = (cases: (string | undefined)[]) => {
    const reader = text(cases);
    return reader.extractNodeStyle(reader.findNode("t")?.node ?? {});
  };

  it("applies one transform to the layer and mixed ones to segments", () => {
    expect(styleOf(["UPPER"]).css.textTransform).toBe("uppercase");
    expect(styleOf([undefined]).css).not.toHaveProperty("textTransform");
    const mixed = styleOf(["upper", undefined]);
    expect(mixed.css).not.toHaveProperty("textTransform");
    expect(mixed.typography?.segments?.map((segment) => segment.textTransform)).toEqual([
      "uppercase",
      undefined,
    ]);
  });
});
