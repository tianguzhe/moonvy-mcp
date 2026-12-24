import { describe, expect, it } from "vitest";

import { compactTree } from "../../src/core/genome/compact";
import { createGenomeReader } from "../../src/core/genome/reader";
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
