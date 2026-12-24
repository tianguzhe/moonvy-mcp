import { describe, expect, it } from "vitest";

import { compactTree } from "../../src/core/genome/compact";
import { createGenomeReader } from "../../src/core/genome/reader";
import { findMissingImages } from "../../src/core/missingImages";
import type { GenomeNode } from "../../src/types/moonvy";
import { DEFAULT_UNIT_CONFIG } from "../../src/types/style";

const black = [{ type: "color", color: { r: 0, g: 0, b: 0 } }];
const box = (id: string, extra: GenomeNode = {}): GenomeNode => ({
  id,
  name: id,
  type: "layer",
  rect: { x: 0, y: 0, w: 100, h: 40 },
  fills: black,
  ...extra,
});
const read = (children: GenomeNode[], from = "figma", platform: "web" | "android" = "web") => {
  const page = { id: "page", name: "page", type: "artboard", isFrame: true, children };
  const reader = createGenomeReader(
    { meta: { from }, pages: [{ ...page, rect: { x: 0, y: 0, w: 375, h: 812 } }] },
    { ...DEFAULT_UNIT_CONFIG, cssUnit: "px", platform },
  );
  const { tree, sharedStyles } = compactTree(reader.buildTree());
  const byId = new Map(tree[0]?.children?.map((node) => [node.id, node]));
  const cssOf = (id: string) => {
    const node = byId.get(id);
    return { ...(node?.styleRef ? sharedStyles[node.styleRef] : {}), ...node?.css };
  };
  return { reader, byId, cssOf };
};

describe("masks", () => {
  const mask = (id: string, pure: boolean, extra: GenomeNode = {}): GenomeNode =>
    box(id, {
      borderRadius: 20,
      strokes: [{ w: 2, align: "inside", fills: black }],
      blend: { isMask: true, ...(pure ? { isPureMask: true } : {}) },
      ...extra,
    });

  it("never paints a pure mask but keeps its shape and what it clips", () => {
    const { reader, byId, cssOf } = read([
      box("below"),
      mask("mask", true),
      box("a", { borderRadius: 1 }),
      box("hidden", { visible: false }),
      box("b", { borderRadius: 2 }),
    ]);
    expect(cssOf("mask")).toEqual({
      width: "100px",
      height: "40px",
      left: "0px",
      top: "0px",
      borderRadius: "20px",
    });
    expect(byId.get("mask")?.masksNext).toBe(2);
    expect(byId.get("below")).not.toHaveProperty("masksNext");
    expect(reader.extractNodeStyle(mask("other", true)).fills).toEqual([]);
  });

  it("exposes a mask painted by a picture that has no source", () => {
    const image = { fills: [{ type: "image" }] };
    const slices = { base: { id: "h", ratio: 2 } };
    const { reader, byId, cssOf } = read([
      mask("picture", true, image),
      box("a"),
      mask("sliced", true, { ...image, slices }),
      mask("plain", true),
    ]);
    expect(byId.get("picture")).toMatchObject({ masksNext: 1, maskImage: true });
    expect(cssOf("picture")).toMatchObject({ width: "100px", borderRadius: "20px" });
    expect(byId.get("sliced")).not.toHaveProperty("maskImage");
    expect(byId.get("plain")).not.toHaveProperty("maskImage");
    expect(findMissingImages(reader).images).toMatchObject([{ nodeId: "picture", kind: "image" }]);
  });

  it("does the same for native platforms", () => {
    const { byId } = read([mask("mask", true), box("a")], "figma", "android");
    expect(byId.get("mask")).toMatchObject({ masksNext: 1, style: { cornerRadius: 20 } });
    expect(byId.get("mask")?.style).not.toHaveProperty("fills");
    expect(byId.get("mask")?.style).not.toHaveProperty("borders");
  });

  it("paints Sketch masks and ends the clipped run where the chain breaks", () => {
    const { byId, cssOf } = read(
      [
        mask("first", false),
        box("a"),
        mask("second", false, { blend: { isMask: true, breaksMaskChain: true } }),
        box("b"),
        box("free", { blend: { breaksMaskChain: true } }),
        box("c"),
      ],
      "sketch",
    );
    expect(cssOf("first")).toMatchObject({ background: "#000000" });
    expect(byId.get("first")?.masksNext).toBe(1);
    expect(byId.get("second")?.masksNext).toBe(1);
  });
});

describe("sliced vectors", () => {
  const sliced = { slices: { base: { id: "h", ratio: 2 } } };

  it("does not describe a sliced Figma path as a filled rectangle", () => {
    const { cssOf } = read([
      box("path", { ...sliced, subType: "vector", borderRadius: 1 }),
      box("rect", { ...sliced, borderRadius: 2 }),
    ]);
    expect(cssOf("path")).not.toHaveProperty("background");
    expect(cssOf("rect")).toMatchObject({ background: "#000000" });
    // Sketch 的矩形同样标为 vector，不能据此丢弃填充。
    const sketch = read([box("rect", { ...sliced, subType: "vector" })], "sketch");
    expect(sketch.cssOf("rect")).toMatchObject({ background: "#000000" });
  });
});

describe("irregular paths", () => {
  // 取自真实设计稿：图层名是“矩形”，实际带弧边，只有圆角标记能看出来。
  const irregular = { subType: "vector", borderRadius: "figma.mixed" };

  it("reports the missing outline instead of describing a rectangle", () => {
    const { reader, byId, cssOf } = read([
      box("矩形", irregular),
      box("plain", { subType: "vector" }),
      box("sliced", { ...irregular, slices: { base: { id: "h", ratio: 2 } } }),
    ]);
    expect(byId.get("矩形")?.irregularShape).toBe(true);
    expect(cssOf("矩形")).not.toHaveProperty("background");
    expect(byId.get("plain")).not.toHaveProperty("irregularShape");
    expect(byId.get("sliced")).not.toHaveProperty("irregularShape");
    expect(findMissingImages(reader).images).toMatchObject([{ nodeId: "矩形", kind: "shape" }]);
  });

  it("does the same for native platforms", () => {
    const { byId } = read([box("矩形", irregular)], "figma", "android");
    expect(byId.get("矩形")?.irregularShape).toBe(true);
    expect(byId.get("矩形")).not.toHaveProperty("style.fills");
  });
});

describe("paths that look like rectangles in the data", () => {
  // A real rating star is stored exactly like a square: vector, radius 0, layer name "蒙版".
  const vector = { subType: "vector", borderRadius: 0 };
  const slices = { base: { id: "h", ratio: 2 } };

  it("says the outline is unverified but keeps the appearance", () => {
    const { byId, cssOf } = read([
      box("star", vector),
      box("rect", { borderRadius: 0 }),
      box("rounded", { ...vector, borderRadius: 12 }),
      box("sliced", { ...vector, slices }),
      box("line", { ...vector, rect: { x: 0, y: 0, w: 100, h: 1 } }),
    ]);
    expect(byId.get("star")?.outlineUnverified).toBe(true);
    expect(cssOf("star").background).toBe("#000000");
    for (const id of ["rect", "rounded", "sliced", "line"]) {
      expect(byId.get(id)).not.toHaveProperty("outlineUnverified");
    }
  });

  // An ellipse has no subType and radius 0, so only its default name tells it from a rectangle.
  it("doubts layers named as ellipses, which are stored like plain rectangles", () => {
    const names = ["椭圆形", "椭圆形备份 4", "Oval 1 copy", "Ellipse 12"];
    const { byId, cssOf } = read([
      ...names.map((name) => box(name, { borderRadius: 0 })),
      box("Removal", { borderRadius: 0 }),
      box("Oval rounded", { borderRadius: 50 }),
    ]);
    for (const name of names) {
      expect(byId.get(name)?.outlineUnverified).toBe(true);
      expect(cssOf(name)).not.toHaveProperty("borderRadius");
    }
    expect(byId.get("Removal")).not.toHaveProperty("outlineUnverified");
    expect(byId.get("Oval rounded")).not.toHaveProperty("outlineUnverified");
  });

  // Real Sketch data: tags with bent corners and a round avatar mask look exactly like rectangles.
  it("doubts Sketch paths that are painted or clip other layers", () => {
    const { byId } = read(
      [
        box("tag", vector),
        box("mask", { ...vector, blend: { isMask: true } }),
        box("hit area", { ...vector, fills: [] }),
        box("rounded", { ...vector, borderRadius: 12 }),
        box("sliced", { ...vector, slices }),
        box("line", { ...vector, rect: { x: 0, y: 0, w: 100, h: 2 } }),
      ],
      "sketch",
    );
    for (const id of ["tag", "mask"]) expect(byId.get(id)?.outlineUnverified).toBe(true);
    for (const id of ["hit area", "rounded", "sliced", "line"]) {
      expect(byId.get(id)).not.toHaveProperty("outlineUnverified");
    }
  });

  // List rows are clipped by an invisible mask as large as the row, which cuts nothing off.
  it("doubts an invisible Sketch mask only when its outline can cut something off", () => {
    const mask = { ...vector, fills: [], blend: { isMask: true } };
    const doubted = (rect: object, extra: GenomeNode = {}): boolean =>
      read([box("mask", { ...mask, ...extra }), box("content", { rect })], "sketch").byId.get(
        "mask",
      )?.outlineUnverified === true;
    expect(doubted({ x: 0, y: 10, w: 100, h: 20 })).toBe(false);
    expect(doubted({ x: 0, y: 0, w: 30, h: 20 })).toBe(true);
    expect(doubted({ x: 70, y: 20, w: 30, h: 20 })).toBe(true);
    expect(doubted({ x: 20, y: 10, w: 100, h: 20 })).toBe(true);
    // A painted mask shows its own outline whatever it clips.
    expect(doubted({ x: 0, y: 10, w: 100, h: 20 }, { fills: black })).toBe(true);
  });

  it("measures nothing for rotated content, whose bounds are not its rect", () => {
    const { byId } = read(
      [
        box("mask", { ...vector, fills: [], blend: { isMask: true } }),
        box("content", { rect: { x: 0, y: 10, w: 90, h: 20 }, transform: { rotate: 30 } }),
      ],
      "sketch",
    );
    expect(byId.get("mask")?.outlineUnverified).toBe(true);
  });

  it("does not doubt a Sketch layer covering the whole artboard, such as an overlay", () => {
    const overlay = box("蒙层", { ...vector, rect: { x: 0, y: 0, w: 5000, h: 5000 } });
    expect(read([overlay], "sketch").byId.get("蒙层")).not.toHaveProperty("outlineUnverified");
  });
});

describe("blurs", () => {
  const effects = [
    { type: "filterBlur", blur: 20 },
    { type: "filterBackdropBlur", blur: 8 },
    { type: "shadow", blur: 6, color: { r: 0, g: 0, b: 0 } },
  ];

  it("halves Figma blur radii for CSS but not shadows", () => {
    const { reader, cssOf } = read([box("a", { effects })]);
    expect(cssOf("a")).toMatchObject({ filter: "blur(10px)", backdropFilter: "blur(4px)" });
    expect(cssOf("a").boxShadow).toContain("6px");
    expect(reader.extractNodeStyle(box("a", { effects })).effects[0]?.blur).toBe(20);
  });

  it("keeps Sketch background blur radii", () => {
    expect(read([box("a", { effects })], "sketch").cssOf("a").backdropFilter).toBe("blur(8px)");
  });

  // Real check-in cards carry a visible 8px filterBlur in the data but are sharp in the design.
  it("reports a Sketch layer blur as unverified instead of blurring the layer", () => {
    const web = read([box("a", { effects })], "sketch");
    expect(web.cssOf("a")).not.toHaveProperty("filter");
    expect(web.byId.get("a")?.unverifiedBlur).toBe("20px");
    const native = read([box("a", { effects })], "sketch", "android").byId.get("a");
    expect(native).not.toHaveProperty("style.layerBlur");
    expect(native?.unverifiedBlur).toBe(20);
    expect(read([box("a", { effects })]).byId.get("a")).not.toHaveProperty("unverifiedBlur");
  });
});

describe("strokes CSS cannot express", () => {
  const stroke = (extra: GenomeNode) => [{ w: 3, align: "center", fills: black, ...extra }];
  const line = (id: string, extra: GenomeNode) =>
    box(id, { fills: [], rect: { x: 0, y: 0, w: 1, h: 138 }, strokes: stroke(extra) });

  it("returns a thin line as one stroke with its dash pattern, not as a box outline", () => {
    const { byId, cssOf } = read([
      line("dashed", { dash: [4, 8], cap: "round" }),
      line("solid", { dash: [], cap: "none" }),
    ]);
    expect(cssOf("dashed")).not.toHaveProperty("outline");
    expect(byId.get("dashed")?.stroke).toEqual({
      color: "#000000",
      width: "3px",
      position: "center",
      line: true,
      dash: ["4px", "8px"],
      cap: "round",
    });
    expect(cssOf("solid")).not.toHaveProperty("outline");
    expect(byId.get("solid")?.stroke).toMatchObject({ width: "3px", line: true });
  });

  it("adds the dash pattern to dashed boxes and leaves solid ones alone", () => {
    const { byId, cssOf } = read([
      box("dashed", { strokes: stroke({ align: "inside", dash: [6, 2] }) }),
      box("solid", { strokes: stroke({ align: "inside" }) }),
    ]);
    expect(cssOf("dashed")).toMatchObject({ border: "3px dashed #000000" });
    expect(byId.get("dashed")?.stroke).toMatchObject({ dash: ["6px", "2px"] });
    expect(byId.get("solid")).not.toHaveProperty("stroke");
  });

  it("keeps dash and cap in native borders", () => {
    const { byId } = read([line("dashed", { dash: [4, 8], cap: "round" })], "figma", "android");
    expect(byId.get("dashed")).toMatchObject({
      style: { borders: [{ width: 3, dash: [4, 8], cap: "round" }] },
    });
  });
});

describe("rich text", () => {
  const text = (id: string, value: string, segments: GenomeNode[], extra: GenomeNode = {}) =>
    box(id, { type: "text", fills: undefined, textbox: { text: value, segments, ...extra } });
  const plain = { start: 0, end: 6, fontSize: 26, textDecoration: "none" };
  const link = { start: 6, end: 11, fontSize: 26, textDecoration: "underline" };

  it("keeps the decoration on the segment it belongs to", () => {
    const { byId, cssOf } = read([
      text("last", "Agree Terms", [plain, link]),
      text("first", "Terms. more", [
        { ...link, start: 0, end: 6 },
        { ...plain, start: 6, end: 11 },
      ]),
      text("whole", "Terms", [{ ...link, start: 0, end: 5 }]),
    ]);
    expect(byId.get("last")?.segments).toMatchObject([
      { text: "Agree " },
      { text: "Terms", textDecoration: "underline" },
    ]);
    expect(byId.get("last")?.segments?.[0]).not.toHaveProperty("textDecoration");
    // 装饰会作用于整个元素，子元素无法取消，因此不一致时只写在片段上。
    expect(cssOf("first")).not.toHaveProperty("textDecoration");
    expect(cssOf("whole")).toMatchObject({ textDecoration: "underline" });
  });

  it("writes strikethrough as valid CSS but keeps the design name for native platforms", () => {
    const price = { start: 0, end: 3, fontSize: 26, textDecoration: "strikethrough" };
    const children = [
      text("whole", "9.9", [price]),
      text("part", "9.9 now", [price, { ...plain, start: 3, end: 7 }]),
    ];
    const { byId, cssOf } = read(children);
    expect(cssOf("whole")).toMatchObject({ textDecoration: "line-through" });
    expect(byId.get("part")?.segments?.[0]).toMatchObject({ textDecoration: "line-through" });
    const native = read(children, "figma", "android");
    expect(native.byId.get("whole")).toMatchObject({
      style: { text: { decoration: "strikethrough" } },
    });
    expect(native.byId.get("part")?.segments?.[0]).toMatchObject({
      textDecoration: "strikethrough",
    });
  });

  it("keeps italics, on the segments when only some are italic", () => {
    const italic = { fontSize: 26, fontName: { family: "Akrobat", style: "Bold Italic" } };
    const upright = { fontSize: 26, fontName: { family: "Akrobat", style: "Bold" } };
    const children = [
      text("all", "Reader", [{ ...italic, start: 0, end: 6 }]),
      text("none", "Reader", [{ ...upright, start: 0, end: 6 }]),
      text("some", "ab", [
        { ...italic, start: 0, end: 1 },
        { ...upright, start: 1, end: 2 },
      ]),
    ];
    const { byId, cssOf } = read(children);
    expect(cssOf("all")).toMatchObject({ fontStyle: "italic", fontWeight: "700" });
    expect(cssOf("none")).not.toHaveProperty("fontStyle");
    expect(cssOf("some")).not.toHaveProperty("fontStyle");
    expect(byId.get("some")?.segments?.map((segment) => segment.italic)).toEqual([true, undefined]);
    const native = read(children, "figma", "android");
    expect(native.byId.get("all")).toMatchObject({ style: { text: { italic: true } } });
  });

  it("keeps consecutive spaces that nowrap would collapse", () => {
    const height = { fontSize: 26, lineHeight: { value: 32 } };
    const { cssOf } = read([
      text("double", "2020.12.07  16.45", [height]),
      text("single", "2020.12.07 16.45", [height]),
      text("wrapped", "a  b", [{ fontSize: 10, lineHeight: { value: 12 } }]),
    ]);
    expect(cssOf("double").whiteSpace).toBe("pre");
    expect(cssOf("single").whiteSpace).toBe("nowrap");
    expect(cssOf("wrapped").whiteSpace).toBe("pre-wrap");
  });

  it("returns line height and letter spacing per segment only when they differ", () => {
    const small = { start: 0, end: 4, fontSize: 26, lineHeight: { value: 32 }, letterSpacing: 0 };
    const large = { start: 4, end: 8, fontSize: 44, lineHeight: { value: 55 }, letterSpacing: 1 };
    const children = [
      text("mixed", "US$ 6.99", [small, large]),
      text("same", "US$ 6.99", [small, { ...small, start: 4, end: 8 }]),
    ];
    const { byId } = read(children);
    expect(byId.get("mixed")?.segments).toMatchObject([
      { lineHeight: "32px", letterSpacing: "0px" },
      { lineHeight: "55px", letterSpacing: "1px" },
    ]);
    expect(byId.get("same")?.segments?.[0]).not.toHaveProperty("lineHeight");
    expect(byId.get("same")?.segments?.[0]).not.toHaveProperty("letterSpacing");
    const native = read(children, "figma", "android");
    expect(native.byId.get("mixed")?.segments?.[1]).toMatchObject({
      lineHeight: 55,
      letterSpacing: 1,
    });
  });

  it("reports paragraph spacing only when there are several paragraphs", () => {
    const children = [
      text("two", "one\ntwo", [plain], { spacing: 12 }),
      text("one", "single", [plain], { spacing: 12 }),
    ];
    const web = read(children);
    expect(web.byId.get("two")?.paragraphSpacing).toBe("12px");
    expect(web.byId.get("one")).not.toHaveProperty("paragraphSpacing");
    const native = read(children, "figma", "android");
    expect(native.byId.get("two")).toMatchObject({ paragraphSpacing: 12 });
  });
});

// Sketch reports the font's default line height including its line gap (Poppins: 1.5x), but lays text
// out without it (1.4x), so the layer box is the only place that has the real line pitch.
describe("Sketch line heights", () => {
  const label = (id: string, h: number, value: string, segments: GenomeNode[], spacing = 0) => ({
    id,
    name: id,
    type: "text",
    rect: { x: 0, y: 0, w: 300, h },
    textbox: { text: value, spacing, segments },
  });
  const poppins = (lineHeight = 30, fontSize = 20) => ({
    fontSize,
    lineHeight: { value: lineHeight },
  });
  const heightOf = (node: GenomeNode, from = "sketch") => read([node], from).cssOf("t").lineHeight;

  it("uses the line pitch of the layer box", () => {
    expect(heightOf(label("t", 28, "Renewal", [poppins()]))).toBe("28px");
    expect(heightOf(label("t", 280, "long ".repeat(80), [poppins()]))).toBe("28px");
    expect(heightOf(label("t", 316, "a\nb\nc\nd", [poppins()], 12))).toBe("28px");
  });

  it("corrects only the segments with the tallest line height", () => {
    const { byId } = read(
      [label("t", 316, "a\nb\nc→d", [poppins(), poppins(23), poppins()], 18)],
      "sketch",
    );
    expect(byId.get("t")?.segments?.map((segment) => segment.lineHeight)).toEqual([
      "28px",
      "23px",
      "28px",
    ]);
  });

  it("keeps the reported value when the box does not prove another one", () => {
    // An explicit line height, a box with spare room, and one that is slightly off by rounding.
    expect(heightOf(label("t", 153, "a b c", [poppins(51, 32)]))).toBe("51px");
    expect(heightOf(label("t", 50, "a", [poppins()]))).toBe("30px");
    expect(heightOf(label("t", 300.4, "a b c", [poppins()]))).toBe("30px");
    // Too many lines to tell 20 lines of 28 from 19 lines of 29.5.
    expect(heightOf(label("t", 560, "a b c", [poppins()]))).toBe("30px");
    // Lines of different sizes have no common pitch.
    expect(heightOf(label("t", 280, "a b c", [poppins(), poppins(24, 16)]))).toBe("30px");
    expect(heightOf(label("t", 28, "Renewal", [poppins()]), "figma")).toBe("30px");
  });
});
