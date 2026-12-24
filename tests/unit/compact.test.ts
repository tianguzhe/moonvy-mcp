import { describe, expect, it } from "vitest";

import { compactTree } from "../../src/core/genome/compact";
import { createGenomeReader } from "../../src/core/genome/reader";
import { DEFAULT_UNIT_CONFIG } from "../../src/types/style";
import { sketchGenome, SKETCH_IDS } from "../fixtures/genome";

const blue = { type: "color", color: { r: 22, g: 119, b: 255 } };
const button = (id: string, x: number) => ({
  id,
  name: id,
  type: "rect",
  rect: { x, y: 0, w: 10, h: 10 },
  fills: [blue],
  borderRadius: 8,
});
const reader = createGenomeReader(
  {
    pages: [
      {
        id: "1:1",
        name: "page",
        type: "artboard",
        rect: { x: 0, y: 0, w: 1440, h: 900 },
        children: [
          button("1:2", 0),
          button("1:3", 20),
          {
            id: "1:4",
            name: "photo",
            type: "rect",
            rect: { x: 40, y: 0, w: 10, h: 10 },
            fills: [{ type: "image", imageHash: "img" }],
          },
          {
            id: "1:5",
            name: "rich",
            type: "text",
            rect: { x: 60, y: 0, w: 10, h: 10 },
            textbox: { text: "ab", segments: [{ text: "a", fontSize: 12 }, { text: "b" }] },
          },
          { id: "1:6", name: "off", visible: false },
        ],
      },
    ],
  },
  DEFAULT_UNIT_CONFIG,
);

describe("compactTree", () => {
  it("keeps slice, component and transform hints", () => {
    const sketch = createGenomeReader(sketchGenome, DEFAULT_UNIT_CONFIG);
    const children = compactTree(sketch.buildTree()).tree[0]?.children ?? [];
    expect(children.find((node) => node.id === SKETCH_IDS.icon)).toMatchObject({
      hasSlice: true,
      component: "video/play",
    });
    // 旋转已写入 CSS，不再重复返回原始值，避免被应用两次。
    const rotated = children.find((node) => node.id === SKETCH_IDS.button);
    expect(rotated?.css?.transform).toBe("rotate(-90deg)");
    expect(rotated).not.toHaveProperty("transform");
    const native = createGenomeReader(sketchGenome, { ...DEFAULT_UNIT_CONFIG, platform: "ios" });
    const [iosButton] = compactTree(native.buildTree({ nodeId: SKETCH_IDS.button })).tree;
    expect(iosButton?.transform).toEqual({ rotate: -90 });
  });

  it("hoists repeated styles and keeps geometry on each node", () => {
    const { tree, sharedStyles } = compactTree(reader.buildTree());
    const [first, second] = tree[0]?.children ?? [];
    expect(sharedStyles).toEqual({ s1: { background: "#1677ff", borderRadius: "8px" } });
    expect(first).toEqual({
      id: "1:2",
      name: "1:2",
      type: "rect",
      css: { width: "10px", height: "10px", left: "0px", top: "0px" },
      styleRef: "s1",
    });
    expect(second).toMatchObject({ styleRef: "s1", css: { left: "20px" } });
  });

  it("keeps information that CSS cannot express", () => {
    const { tree } = compactTree(reader.buildTree({ includeHidden: true }));
    const children = tree[0]?.children ?? [];
    expect(children[2]?.images).toEqual(["image:img"]);
    expect(children[3]?.segments).toHaveLength(2);
    expect(children[4]?.hidden).toBe(true);
  });

  it("separates opacity that exported slices already contain", () => {
    const layer = (id: string, extra: object) => ({
      id,
      type: "layer",
      rect: { x: 0, y: 0, w: 10, h: 10 },
      blend: { opacity: 0.4 },
      ...extra,
    });
    const genome = {
      pages: [
        {
          id: "p",
          children: [
            layer("slice", { slices: { base: { id: "h", ratio: 2 } } }),
            layer("plain", {}),
          ],
        },
      ],
    };
    for (const platform of ["web", "ios"] as const) {
      const { tree } = compactTree(
        createGenomeReader(genome, { ...DEFAULT_UNIT_CONFIG, platform }).buildTree(),
      );
      const [slice, plain] = tree[0]?.children ?? [];
      expect(slice).toMatchObject({ sliceOpacity: 0.4 });
      expect(JSON.stringify([slice?.css, slice?.style])).not.toContain("opacity");
      expect(plain).not.toHaveProperty("sliceOpacity");
      expect(platform === "web" ? plain?.css : plain?.style).toHaveProperty("opacity");
    }
  });

  it("falls back to relative geometry when styles are omitted", () => {
    const { tree, sharedStyles } = compactTree(reader.buildTree({ withStyle: false }));
    expect(sharedStyles).toEqual({});
    expect(tree[0]?.children?.[1]).toEqual({
      id: "1:3",
      name: "1:3",
      type: "rect",
      relativeX: 20,
      relativeY: 0,
      width: 10,
      height: 10,
    });
  });
});
