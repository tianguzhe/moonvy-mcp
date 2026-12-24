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

  it("closes angular gradients inside the 0-1 range native platforms accept", () => {
    const stop = (position: number, r: number) => ({ position, color: { r, g: 0, b: 0 } });
    const stopsOf = (stops: unknown[], type = "angular") => {
      const gradient = { type, stops, from: { x: 0.5, y: 0.5 }, to: { x: 1, y: 0.5 } };
      const paint = { type: "gradient", gradient };
      const ring = {
        id: "ring",
        type: "layer",
        rect: { x: 0, y: 0, w: 20, h: 20 },
        fills: [paint],
        strokes: [{ w: 2, align: "inside", fills: [paint] }],
      };
      const style = nodeOf({ pages: [{ id: "p", children: [ring] }] }, "ring")?.style;
      const expected = expect.objectContaining({ stops: expect.anything() });
      expect(style).toMatchObject({ fills: [expected], borders: [{ color: expected }] });
      const { fills, borders } = style as {
        fills: { stops: unknown }[];
        borders: { color: { stops: unknown } }[];
      };
      expect(borders[0]?.color.stops).toEqual(fills[0]?.stops);
      return fills[0]?.stops;
    };
    // 接缝从 0.75 的 200 过渡到下一圈 0.25 的 100，正中为 150。
    for (const type of ["angular", "conic"]) {
      expect(stopsOf([stop(0.25, 100), stop(0.75, 200)], type)).toEqual([
        { color: "#960000", position: 0 },
        { color: "#640000", position: 0.25 },
        { color: "#c80000", position: 0.75 },
        { color: "#960000", position: 1 },
      ]);
    }
    expect(stopsOf([stop(0, 100), stop(1, 200)])).toEqual([
      { color: "#640000", position: 0 },
      { color: "#c80000", position: 1 },
    ]);
  });

  it("keeps control points of gradient strokes and drops strokes that draw nothing", () => {
    const stops = [
      { color: { r: 255, g: 0, b: 0 }, position: 0 },
      { color: { r: 0, g: 0, b: 255 }, position: 1 },
    ];
    const gradient = {
      type: "linear",
      stops,
      from: { x: 0, y: 0 },
      to: { x: 1, y: 0 },
      aspect: { x: 0, y: 1 },
      angle: 0,
    };
    const card = {
      id: "card",
      type: "layer",
      rect: { x: 0, y: 0, w: 40, h: 20 },
      strokes: [
        { w: 2, align: "inside", fills: [{ type: "gradient", gradient }] },
        { w: 0, align: "center", fills: [] },
      ],
    };
    const source = { meta: { designRatio: 2 }, pages: [{ id: "p", children: [card] }] };
    expect(nodeOf(source, "card")?.style).toHaveProperty("borders", [
      {
        color: {
          type: "linear",
          stops: [
            { color: "#ff0000", position: 0 },
            { color: "#0000ff", position: 1 },
          ],
          from: { x: 0, y: 0 },
          to: { x: 1, y: 0 },
        },
        width: 1,
        position: "inside",
        style: "solid",
      },
    ]);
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
