import { describe, expect, it } from "vitest";

import { compactTree } from "../../src/core/genome/compact";
import { createGenomeReader } from "../../src/core/genome/reader";
import type { GenomeNode } from "../../src/types/moonvy";
import { DEFAULT_UNIT_CONFIG, type UnitConfig } from "../../src/types/style";
import { sketchGenome, SKETCH_IDS } from "../fixtures/genome";

const genome = { ...sketchGenome, meta: { designRatio: 2, designPlatform: "iOS" } };
const read = (source: object, unit: Partial<UnitConfig> = {}) =>
  createGenomeReader(source, { ...DEFAULT_UNIT_CONFIG, platform: "ios", ...unit });
const nodeOf = (source: object, id: string, unit: Partial<UnitConfig> = {}) =>
  compactTree(read(source, unit).buildTree({ nodeId: id })).tree[0];

describe("native platforms", () => {
  it("reads the scale from the design and labels the unit per platform", () => {
    expect(read(genome).unitsFor(null)).toMatchObject({
      relation: "1px = 0.5pt",
      strategy: "design-ratio",
    });
    expect(read(genome, { platform: "android" }).unitsFor(null).relation).toBe("1px = 0.5dp");
    expect(read(genome, { designRatio: 4 }).unitsFor(null)).toMatchObject({
      scale: 0.25,
      strategy: "configured",
    });
    expect(read(sketchGenome).unitsFor(null)).toMatchObject({ scale: 1, strategy: "assumed-1x" });
  });

  it("returns structured styles without CSS", () => {
    const button = nodeOf(genome, SKETCH_IDS.button);
    expect(button).not.toHaveProperty("css");
    expect(button).toMatchObject({
      frame: { x: 5, y: 10, width: 212, height: 44 },
      style: {
        fills: ["#fe582d", { type: "linear", from: { x: 1, y: 0.5 }, to: { x: 0, y: 0.5 } }],
        shadows: [{ color: "#ffffff", x: 0, y: 0, blur: 0.5, spread: 0, inset: true }],
        backgroundBlur: 16,
        layerBlur: 5.5,
      },
    });
  });

  it("returns text attributes in logical units", () => {
    const title = nodeOf(genome, SKETCH_IDS.title);
    expect(title?.style).toEqual({
      text: {
        fontFamily: "Akrobat",
        postScriptName: "Akrobat-ExtraBold",
        fontSize: 16,
        fontWeight: 800,
        lineHeight: 20,
        align: undefined,
        decoration: "underline",
        fill: "#ff0000",
        singleLine: true,
      },
    });
    expect(title?.segments?.[0]).toMatchObject({ text: "Ep.1", fontSize: 16 });
  });

  it("reports the design scale and platform in the metadata", () => {
    expect(read(genome).extractDesignMeta()).toMatchObject({
      designRatio: 2,
      designPlatform: "iOS",
    });
  });
});

describe("single-line text", () => {
  const text = (value: string, h: number): GenomeNode => ({
    id: "t",
    type: "text",
    rect: { x: 0, y: 0, w: 100, h },
    textbox: { text: value, segments: [{ fontSize: 28, lineHeight: { unit: "px", value: 34 } }] },
  });
  const cssOf = (node: GenomeNode) =>
    createGenomeReader({ pages: [node] }, DEFAULT_UNIT_CONFIG).extractNodeStyle(node).css;

  it("prevents wrapping only when the design shows one line", () => {
    expect(cssOf(text("Try Again", 34)).whiteSpace).toBe("nowrap");
    expect(cssOf(text("Two lines", 68)).whiteSpace).toBeUndefined();
    expect(cssOf(text("a\nb", 34)).whiteSpace).toBeUndefined();
  });
});

describe("unsliced bitmaps", () => {
  const layer = (id: string, extra: object) => ({
    id,
    type: "layer",
    rect: { x: 0, y: 0, w: 10, h: 10 },
    fills: [],
    strokes: [],
    ...extra,
  });
  const imagesOf = (children: object[]) => {
    const { tree } = createGenomeReader(
      { pages: [{ id: "p", type: "artboard", children }] },
      DEFAULT_UNIT_CONFIG,
    ).buildTree();
    return (tree[0]?.children ?? [])
      .filter((node) => node.style?.fills.includes("image:unknown"))
      .map((node) => node.id);
  };

  it("matches bitmaps but not shapes, transparent layers or slices", () => {
    expect(
      imagesOf([
        layer("bitmap", {}),
        layer("transparent", { subType: "vector" }),
        layer("outlined-shape", { strokes: [{ w: 1 }] }),
        layer("filled-shape", { fills: [{ type: "color", color: { r: 0, g: 0, b: 0 } }] }),
        layer("slice", { slices: { base: { id: "h", ratio: 2 } } }),
      ]),
    ).toEqual(["bitmap"]);
  });

  it("does not guess when the design never provides subType", () => {
    expect(imagesOf([layer("empty", {})])).toEqual([]);
  });
});
