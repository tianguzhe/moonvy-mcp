import { describe, expect, it } from "vitest";

import { colorToCss, fillToCss } from "../../src/core/genome/fill";
import { toNativeStyle } from "../../src/core/genome/native";
import { createGenomeReader, type GenomeReader } from "../../src/core/genome/reader";
import { styleToCss } from "../../src/core/genome/style";
import { inferDesignUnits } from "../../src/core/genome/units";
import type { Genome, GenomeNode } from "../../src/types/moonvy";
import type { UnitConfig } from "../../src/types/style";
import {
  buttonGradient,
  nativeGenome,
  sampleGenome,
  sketchGenome,
  SKETCH_IDS,
} from "../fixtures/genome";

const reader = (genome: unknown, unit: Partial<UnitConfig> = {}): GenomeReader =>
  createGenomeReader(genome, { cssUnit: "auto", rpxBaseWidth: 750, rpxScale: null, ...unit });

/** 把节点放进 375px 的画板。 */
const styleForNode = (
  node: GenomeNode,
  unit: Partial<UnitConfig> = {},
): { design: Genome; style: ReturnType<GenomeReader["extractNodeStyle"]> } => {
  const frame = {
    id: "frame",
    type: "artboard",
    rect: { x: 0, y: 0, w: 375, h: 812 },
    children: [node],
  };
  const design = { pages: [frame] };
  return { design, style: reader(design, unit).extractNodeStyle(node, frame) };
};

const gradientStyle = (gradient: object, extra: Record<string, unknown> = {}) =>
  styleForNode({
    id: "gradient",
    rect: { x: 0, y: 0, w: 112, h: 34 },
    fills: [{ type: "gradient", gradient, ...extra }],
  });

describe("inferDesignUnits", () => {
  it("maps a 375px mobile artboard onto 750rpx", () => {
    const units = inferDesignUnits(375, { cssUnit: "auto", rpxBaseWidth: 750, rpxScale: null });
    expect(units).toMatchObject({ cssUnit: "rpx", scale: 2, relation: "1px = 2rpx" });
    expect(units.strategy).toBe("auto-from-artboard-width");
    expect(units.rpxBaseWidth).toBe(750);
  });

  it("keeps px for wide artboards and honors forced units", () => {
    const auto = { cssUnit: "auto", rpxBaseWidth: 750, rpxScale: null } as const;
    expect(inferDesignUnits(1440, auto)).toMatchObject({
      cssUnit: "px",
      scale: 1,
      rpxBaseWidth: null,
    });
    expect(inferDesignUnits(1440, { ...auto, cssUnit: "rpx" }).cssUnit).toBe("rpx");
    expect(inferDesignUnits(375, { ...auto, cssUnit: "px" }).cssUnit).toBe("px");
  });

  it("applies a fixed rpx scale and falls back for unknown widths", () => {
    const fixed = inferDesignUnits(375, { cssUnit: "rpx", rpxBaseWidth: 750, rpxScale: 3 });
    expect(fixed.scale).toBe(3);
    expect(inferDesignUnits(0, { cssUnit: "rpx", rpxBaseWidth: 750, rpxScale: null }).scale).toBe(
      2,
    );
  });
});

describe("colorToCss", () => {
  it("supports both 0-255 and normalized channels", () => {
    expect(colorToCss({ r: 22, g: 119, b: 255 })).toBe("#1677ff");
    expect(colorToCss({ r: 1, g: 0, b: 0 }, 0.5)).toBe("rgba(255, 0, 0, 0.5)");
    expect(colorToCss({ r: 158, g: 122, b: 212, alpha: 0.1 })).toBe("rgba(158, 122, 212, 0.1)");
  });

  it("returns null for non-color input", () => {
    expect(colorToCss(null)).toBeNull();
    expect(colorToCss("#fff")).toBeNull();
    expect(fillToCss({ visible: false, color: { r: 1, g: 2, b: 3 } })).toBeNull();
  });
});

describe("extractNodeStyle", () => {
  it("memoizes derived traversal results for identical options", () => {
    const designReader = reader(sampleGenome);

    expect(designReader.flatten()).toBe(designReader.flatten());
    expect(designReader.buildTree({ maxDepth: 3, maxNodes: 20 })).toBe(
      designReader.buildTree({ maxDepth: 3, maxNodes: 20 }),
    );
    expect(designReader.extractTokens()).toBe(designReader.extractTokens());
    expect(designReader.flatten({ maxNodes: 2 })).not.toBe(designReader.flatten());
  });

  it("includes parent-relative metrics and CSS", () => {
    const found = reader(sampleGenome).findNode("1:4");
    expect(found).not.toBeNull();
    const style = reader(sampleGenome).extractNodeStyle(found!.node, found!.parent);

    expect(style.layout).toMatchObject({ relativeX: 16, relativeY: 60, right: 207 });
    expect(style.background).toBe("#1677ff");
    expect(style.borderRadius).toBe(8);
    expect(style.css).toMatchObject({ background: "#1677ff", width: "240rpx" });
    expect(style.units.relation).toBe("1px = 2rpx");
  });

  it("normalizes native gradients, strokes, shadows and artboard coordinates", () => {
    const found = reader(nativeGenome).findNode("1462:20618");
    const style = reader(nativeGenome).extractNodeStyle(found!.node, found!.parent);

    expect(style.layout).toMatchObject({
      relativeX: 16,
      relativeY: 268,
      right: 16,
      bottom: 480,
      coordinateSpace: "parent",
    });
    expect(style.background).toBe(
      "radial-gradient(192.34% 97.67% at 2.53% 2.33%, #f4edff 0%, #dff1ff 80.45%, #ffffff 100%)",
    );
    expect(style.fillDetails[0]?.gradient?.type).toBe("radial");
    expect(style.borders[0]).toMatchObject({ width: 1, css: "2rpx solid #ffffff" });
    expect(style.effects[0]).toMatchObject({
      offsetX: 0,
      offsetY: 4,
      blur: 5.8,
      spread: 0,
      color: "rgba(158, 122, 212, 0.1)",
      unit: "px",
      css: "0rpx 8rpx 11.6rpx 0rpx rgba(158, 122, 212, 0.1)",
    });
    expect(style.css).toMatchObject({
      boxShadow: "0rpx 8rpx 11.6rpx 0rpx rgba(158, 122, 212, 0.1)",
      border: "2rpx solid #ffffff",
      boxSizing: "border-box",
      left: "32rpx",
      top: "536rpx",
    });
  });

  it("matches native linear gradient handles and stays consistent across readers", () => {
    const { style, design } = gradientStyle(buttonGradient);
    const expected = "linear-gradient(109.1deg, #38d5f1 0.98%, #9494ff 99.44%)";

    expect(style.background).toBe(expected);
    expect(style.fillDetails[0]?.css).toBe(expected);
    expect(style.fillDetails[0]?.gradient).toMatchObject({ angle: 0, onlyAngle: false });
    expect(reader(design).extractTokens().gradients).toEqual([expected]);
    expect(reader(design).buildTree().tree[0]?.children?.[0]?.style).toEqual(style);
  });

  it("keeps onlyAngle semantics and out-of-range stop ratios", () => {
    const gradient = {
      ...buttonGradient,
      onlyAngle: true,
      angle: 45,
      stops: buttonGradient.stops.map((stop, index) => ({ ...stop, position: index ? 1.2 : -0.2 })),
    };
    expect(gradientStyle(gradient).style.background).toBe(
      "linear-gradient(45deg, #38d5f1 -20%, #9494ff 120%)",
    );
    expect(gradientStyle(gradient, { opacity: 0.5 }).style.background).toBe(
      "linear-gradient(45deg, rgba(56, 213, 241, 0.5) -20%, rgba(148, 148, 255, 0.5) 120%)",
    );
  });

  it("projects linear handles on every axis", () => {
    const cases: [object, object, object, number][] = [
      [{ x: 0, y: 0.5 }, { x: 1, y: 0.5 }, { x: 0, y: 1 }, 90],
      [{ x: 1, y: 0.5 }, { x: 0, y: 0.5 }, { x: 1, y: 0 }, 270],
      [{ x: 0.5, y: 1 }, { x: 0.5, y: 0 }, { x: 1, y: 1 }, 0],
      [{ x: 0.5, y: 0 }, { x: 0.5, y: 1 }, { x: 0, y: 0 }, 180],
    ];
    for (const [from, to, aspect, angle] of cases) {
      expect(gradientStyle({ ...buttonGradient, from, to, aspect }).style.background).toBe(
        `linear-gradient(${angle}deg, #38d5f1 0%, #9494ff 100%)`,
      );
    }
  });

  it("projects skewed handles with the real layer proportions", () => {
    // Handles and size of a real 516x96 button, checked against its rendered pixels.
    const node = {
      id: "button",
      rect: { x: 0, y: 0, w: 516, h: 96 },
      fills: [
        {
          type: "gradient",
          gradient: {
            ...buttonGradient,
            from: { x: 1.5, y: 0.5 },
            to: { x: 0.5, y: -0.5 },
            aspect: { x: 2, y: 0 },
          },
        },
      ],
    };
    expect(styleForNode(node).style.background).toBe(
      "linear-gradient(349.46deg, #38d5f1 0%, #9494ff 100%)",
    );
    // Native gradients run perpendicular to from-to in real lengths, so `to` is projected.
    const [fill] = toNativeStyle(styleForNode(node).style).fills ?? [];
    expect(fill).toMatchObject({ from: { x: 1.5, y: 0.5 }, to: { x: 1.4331, y: -1.4331 } });
  });

  it("falls back to a finite angle for incomplete gradient handles", () => {
    const degenerate = [
      { aspect: null },
      { from: {} },
      { to: buttonGradient.from },
      { aspect: buttonGradient.from },
    ];
    for (const extra of degenerate) {
      expect(gradientStyle({ ...buttonGradient, angle: 37, ...extra }).style.background).toBe(
        "linear-gradient(37deg, #38d5f1 0%, #9494ff 100%)",
      );
    }
    expect(
      gradientStyle({ ...buttonGradient, type: "radial", aspect: null }).style.background,
    ).toBe("radial-gradient(circle at 0% 10.29%, #38d5f1 0%, #9494ff 100%)");
  });
});

describe("CSS validity", () => {
  const solid = (r: number, g: number, b: number, opacity = 1) => ({
    type: "color",
    opacity,
    color: { r, g, b },
  });
  const linear = {
    type: "gradient",
    gradient: { type: "linear", angle: 90, stops: [{ color: { r: 255, g: 0, b: 0 } }] },
  };

  it("only leaves a bare color in the last background layer", () => {
    const { style } = styleForNode({
      id: "n",
      rect: { w: 10, h: 10 },
      // 数组从底到顶，CSS 则从顶到底。
      fills: [solid(255, 0, 0), linear, solid(0, 0, 255, 0.5)],
    });
    expect(style.css.background).toBe(
      "linear-gradient(rgba(0, 0, 255, 0.5), rgba(0, 0, 255, 0.5)), linear-gradient(90deg, #ff0000), #ff0000",
    );
    expect(style.fills).toEqual([
      "#ff0000",
      "linear-gradient(90deg, #ff0000)",
      "rgba(0, 0, 255, 0.5)",
    ]);
  });

  it("clips gradient fills to text and never emits them as a color", () => {
    const text = (fill: object) =>
      styleForNode({
        id: "t",
        type: "text",
        rect: { w: 10, h: 10 },
        textbox: { text: "a", segments: [{ fontSize: 12, fills: [fill] }] },
      }).style.css;
    expect(text(linear)).toMatchObject({
      background: "linear-gradient(90deg, #ff0000)",
      backgroundClip: "text",
      WebkitBackgroundClip: "text",
      color: "transparent",
    });
    expect(text({ type: "image", imageHash: "h" }).color).toBeUndefined();
    expect(text(solid(255, 0, 0)).color).toBe("#ff0000");
  });

  it.each(["filterBackdropBlur", "backgroundBlur", "BACKGROUND_BLUR"])(
    "maps a %s effect to backdrop-filter",
    (type) => {
      const { style } = styleForNode({
        id: "n",
        rect: { w: 10, h: 10 },
        effects: [{ type, blur: 20 }],
      });
      expect(style.css.backdropFilter).toBe("blur(40rpx)");
      expect(style.css.boxShadow).toBeUndefined();
      expect(style.effects[0]?.css).toBe("blur(40rpx)");
    },
  );
});

describe("Sketch designs", () => {
  const r = reader(sketchGenome);
  const styleOf = (id: string) => {
    const found = r.findNode(id);
    if (!found) throw new Error(`missing ${id}`);
    return r.extractNodeStyle(found.node, found.parent);
  };

  it("paints later fills above earlier ones", () => {
    expect(styleOf(SKETCH_IDS.button).css.background).toBe(
      "linear-gradient(270deg, #fd7524 0%, #ff3636 100%), #fe582d",
    );
  });

  it("maps inset shadows, blurs, style names and transforms", () => {
    const style = styleOf(SKETCH_IDS.button);
    expect(style.css).toMatchObject({
      boxShadow: "inset 0rpx 0rpx 1rpx 0rpx #ffffff",
      backdropFilter: "blur(32rpx)",
      filter: "blur(11rpx)",
    });
    expect(style.styleNames).toEqual({ layer: "Theme Gradient" });
    expect(style.transform).toEqual({ rotate: -90 });
    expect(r.extractTokens().namedStyles).toMatchObject([
      { kind: "layer", name: "Theme Gradient", count: 1 },
    ]);
  });

  it("derives the font weight, decoration and segment text", () => {
    const style = styleOf(SKETCH_IDS.title);
    expect(style.css).toMatchObject({ fontWeight: "800", textDecoration: "underline" });
    expect(style.typography?.segments).toMatchObject([
      { text: "Ep.1", fontWeight: 800, color: "#ff0000" },
      { text: " | 36", fontWeight: 800, color: "#000000" },
    ]);
  });

  it("flags image fills whose source is missing", () => {
    const style = styleOf(SKETCH_IDS.cover);
    expect(style.fills).toEqual(["image:unknown"]);
    expect(style.css.background).toBeUndefined();
  });

  it("honors blend.visible", () => {
    expect(r.flatten().nodes.map((node) => node.id)).not.toContain(SKETCH_IDS.hidden);
  });

  it("exposes slices and component names in the tree", () => {
    const icon = r.buildTree().tree[0]?.children?.find((node) => node.id === SKETCH_IDS.icon);
    expect(icon).toMatchObject({ hasSlice: true, component: "video/play" });
  });
});

describe("line heights", () => {
  const textNode = (lineHeight: unknown): GenomeNode => ({
    id: "text",
    type: "text",
    textbox: { text: "王三", segments: [{ fontSize: 16, lineHeight }] },
  });

  it("distinguishes percentage, pixel, automatic and missing line heights", () => {
    const cases: [unknown, number | null, string | null, string | undefined][] = [
      [{ value: 150, unit: "per" }, 150, "%", "150%"],
      [{ value: 150, unit: "%" }, 150, "%", "150%"],
      [{ value: 24, unit: "px" }, 24, "px", "48rpx"],
      [{ value: 24 }, 24, "px", "48rpx"],
      [24, 24, "px", "48rpx"],
      [{ value: 0, unit: "px" }, 0, "px", "0rpx"],
      ["auto", null, "auto", "normal"],
      [null, null, null, undefined],
      [undefined, null, null, undefined],
    ];
    for (const [lineHeight, value, unit, css] of cases) {
      const node = textNode(lineHeight);
      const { style, design } = styleForNode(node);
      expect(style.typography).toMatchObject({ lineHeight: value, lineHeightUnit: unit });
      expect(style.css.lineHeight).toBe(css);
      const details = unit === null ? [] : [{ value, unit, css: css ?? null }];
      expect(reader(design).extractTokens().lineHeightDetails).toEqual(details);
      expect(reader(design).buildTree().tree[0]?.children?.[0]?.style).toEqual(style);
    }
  });

  it("resolves linked text styles with local overrides", () => {
    const node: GenomeNode = {
      id: "text",
      type: "text",
      textLink: "shared",
      textbox: { text: "标题", segments: [] },
    };
    const { design } = styleForNode(node);
    design.styles = {
      textStyles: [
        { id: "shared", data: { fontSize: 16, lineHeight: { value: 150, unit: "per" } } },
      ],
    };
    const r = reader(design);
    expect(r.extractNodeStyle(node).css.lineHeight).toBe("150%");
    node.textbox = {
      ...(node.textbox as Record<string, unknown>),
      segments: [{ lineHeight: { value: 24, unit: "px" } }],
    };
    expect(r.extractNodeStyle(node).css.lineHeight).toBe("48rpx");
  });

  it("scales lengths but never percentages or gradients", () => {
    const pxUnits = { cssUnit: "px", scale: 1 } as const;
    const gradient = gradientStyle(buttonGradient).style;
    const pxGradient = styleToCss({ ...gradient, units: { ...gradient.units, ...pxUnits } });
    expect(pxGradient.width).toBe("112px");
    expect(pxGradient.background).toBe(gradient.css.background);

    const text = styleForNode(textNode({ value: 150, unit: "per" })).style;
    const pxText = styleToCss({ ...text, units: { ...text.units, ...pxUnits } });
    expect(pxText.fontSize).toBe("16px");
    expect(pxText.lineHeight).toBe("150%");
  });

  it("keeps line heights with identical values but different units apart", () => {
    const nodes = ["per", "px"].map((unit) => ({
      id: unit,
      type: "text",
      textbox: { text: "标题", segments: [{ lineHeight: { value: 150, unit } }] },
    }));
    const design: Genome = {
      pages: [{ id: "frame", type: "artboard", rect: { w: 375, h: 812 }, children: nodes }],
    };
    const tokens = reader(design).extractTokens();
    expect(tokens.lineHeights).toEqual([150]);
    expect(tokens.lineHeightDetails).toHaveLength(2);
    expect(tokens.lineHeightDetails.some((t) => t.unit === "%" && t.css === "150%")).toBe(true);
    expect(tokens.lineHeightDetails.some((t) => t.unit === "px" && t.css === "300rpx")).toBe(true);
  });

  it("omits radius declarations that have no effect", () => {
    const css = (borderRadius: unknown) => styleForNode({ id: "radius", borderRadius }).style.css;
    expect(css(0)).not.toHaveProperty("borderRadius");
    expect(css([0, 0, 0, 0])).not.toHaveProperty("borderRadius");
    expect(css([0, 4, 0, 0]).borderRadius).toBe("0rpx 8rpx 0rpx 0rpx");
  });

  it("rotates around the top left corner, which is what rect describes", () => {
    const css = (extra: object) => styleForNode({ id: "ribbon", ...extra }).style.css;
    expect(css({ transform: { rotate: 45 } })).toMatchObject({
      transform: "rotate(45deg)",
      transformOrigin: "0 0",
    });
    // 翻转的基准点未经确认，切图则可能已包含旋转：都只保留原始值。
    for (const extra of [
      { transform: { rotate: 0 } },
      { transform: { rotate: 45, flipH: true } },
      { transform: { rotate: 45 }, slices: { base: { id: "hash" } } },
    ]) {
      expect(css(extra)).not.toHaveProperty("transform");
    }
  });

  it("emits valid CSS for gradient strokes and none for image strokes", () => {
    const stroke = (fill: object) =>
      styleForNode(
        { id: "border", strokes: [{ w: 1, align: "inside", fills: [fill] }] },
        { cssUnit: "px" },
      ).style;
    const stops = [
      { color: { r: 255, g: 0, b: 0 }, position: 0 },
      { color: { r: 0, g: 0, b: 255 }, position: 1 },
    ];
    const gradient = stroke({ type: "gradient", gradient: { type: "linear", angle: 90, stops } });
    expect(gradient.css).toMatchObject({
      border: "1px solid transparent",
      borderImage: "linear-gradient(90deg, #ff0000 0%, #0000ff 100%) 1",
      boxSizing: "border-box",
    });
    expect(gradient.borders[0]?.css).toBeNull();

    const image = stroke({ type: "image", imageHash: "img" });
    expect(image.css).not.toHaveProperty("border");
    expect(image.css).not.toHaveProperty("borderImage");
  });

  it("uses border-box only for inside strokes", () => {
    for (const align of ["inside", "outside", "center"]) {
      const { style } = styleForNode({
        id: "border",
        strokes: [{ w: 1, align, fills: [{ type: "color", color: { r: 255, g: 255, b: 255 } }] }],
      });
      expect(style.css.boxSizing).toBe(align === "inside" ? "border-box" : undefined);
    }
    expect(styleForNode({ id: "empty" }).style.css.boxSizing).toBeUndefined();
  });
});

describe("traversal", () => {
  it("builds metadata, a flat index, a tree and tokens", () => {
    const r = reader(sampleGenome);
    const meta = r.extractDesignMeta({ id: "file-1", name: "学校小程序" });
    expect(meta.frameCount).toBe(1);
    expect(meta.frames[0]?.width).toBe(375);
    expect(meta).toMatchObject({ id: "file-1", title: "学校小程序", genomeVersion: 12 });

    const flat = r.flatten({ maxNodes: 20 });
    expect(flat.nodes).toHaveLength(4);
    expect(flat.nodes.find((node) => node.id === "1:3")?.depth).toBe(2);

    const tree = r.buildTree({ withStyle: true, maxDepth: 4, maxNodes: 20 });
    expect(tree.nodeCount).toBe(4);
    expect(tree.tree[0]?.children?.[0]?.children?.[0]?.text).toBe("新增学生");

    const tokens = r.extractTokens();
    expect(tokens.colors).toContain("#1677ff");
    expect(tokens.fontSizes).toContain(18);
    expect(tokens.fontFamilies).toContain("PingFang SC");
    expect(tokens.radii).toEqual(expect.arrayContaining([8, 12]));
    expect(tokens.spacing).toEqual(expect.arrayContaining([16, 20]));
    expect(tokens.shadows).toHaveLength(1);
  });

  it("extracts version and update fields from file metadata", () => {
    const meta = reader(nativeGenome).extractDesignMeta({
      id: "file-1",
      name: "学生档案",
      _updateDate: "2026-09-01T02:55:08.483Z",
      versionId: "version-1",
      versionLastNo: 7,
      versionLen: 9,
    });
    expect(meta.updatedAt).toBe("2026-09-01T02:55:08.483Z");
    expect(meta.version).toEqual({ id: "version-1", number: 7, count: 9 });
  });

  it("finds nodes by full or short ID and rejects unknown frames", () => {
    const r = reader(sampleGenome);
    expect(r.findNode("1:3")?.node.id).toBe("1:3");
    expect(r.findNode("page;1:3")?.node.id).toBe("1:3");
    expect(r.findNode("9:9")).toBeNull();
    expect(() => r.buildTree({ frameId: "9:9" })).toThrowError(/Frame 9:9 was not found/);
  });

  it("truncates by node count and depth", () => {
    const r = reader(sampleGenome);
    const limited = r.flatten({ maxNodes: 2 });
    expect(limited.nodes).toHaveLength(2);
    expect(limited.truncated).toBe(true);

    const shallow = r.buildTree({ maxDepth: 1 });
    expect(shallow.truncated).toBe(false);
    expect(shallow.tree[0]?.children?.[0]?.childCount).toBe(2);
  });

  it("excludes hidden layers unless requested", () => {
    const hidden: Genome = {
      pages: [
        {
          id: "f",
          rect: { w: 375, h: 812 },
          children: [{ id: "a", visible: false }, { id: "b", hidden: true }, { id: "c" }],
        },
      ],
    };
    expect(
      reader(hidden)
        .flatten()
        .nodes.map((node) => node.id),
    ).toEqual(["f", "c"]);
    expect(reader(hidden).flatten({ includeHidden: true }).nodes).toHaveLength(4);
  });

  it("excludes descendants of hidden layers, matching the tree", () => {
    const r = reader({
      pages: [
        {
          id: "f",
          rect: { w: 375, h: 812 },
          children: [{ id: "a", visible: false, children: [{ id: "a1" }] }, { id: "b" }],
        },
      ],
    });
    expect(r.flatten().nodes.map((node) => node.id)).toEqual(["f", "b"]);
    expect(r.flatten({ includeHidden: true }).nodes.map((node) => node.id)).toEqual([
      "f",
      "a",
      "a1",
      "b",
    ]);
  });

  it("scopes traversal and tokens to a nested layer", () => {
    const r = reader(sampleGenome);
    const scoped = r.buildTree({ nodeId: "1:2" });
    expect(scoped.nodeCount).toBe(3);
    expect(scoped.tree[0]).toMatchObject({ id: "1:2", relativeX: 16, relativeY: 100 });
    expect(r.flatten({ nodeId: "1:4" }).nodes.map((node) => node.id)).toEqual(["1:4"]);
    expect(r.extractTokens({ nodeId: "1:4" }).colors).toEqual(["#1677ff"]);
    expect(r.extractTokens().colors.length).toBeGreaterThan(1);
    expect(() => r.buildTree({ nodeId: "9:9" })).toThrowError(/Node 9:9 was not found/);
  });

  it("keeps the names of linked styles", () => {
    const r = reader({
      styles: {
        fillStyles: [
          {
            id: "F1",
            name: "Brand/Primary",
            data: [{ type: "color", color: { r: 255, g: 0, b: 0 } }],
          },
        ],
        textStyles: [{ id: "T1", name: "Heading/H1", data: { fontSize: 20, fontWeight: 600 } }],
      },
      pages: [
        {
          id: "f",
          rect: { w: 1440, h: 900 },
          children: [
            { id: "a", fillLink: "F1" },
            { id: "b", fillLink: "F1" },
            { id: "c", type: "text", textLink: "T1", textbox: { text: "x" } },
          ],
        },
      ],
    });
    expect(r.buildTree().tree[0]?.children?.map((node) => node.style?.styleNames)).toEqual([
      { fill: "Brand/Primary" },
      { fill: "Brand/Primary" },
      { text: "Heading/H1" },
    ]);
    expect(r.extractTokens().namedStyles).toEqual([
      { kind: "fill", name: "Brand/Primary", css: { background: "#ff0000" }, count: 2 },
      { kind: "text", name: "Heading/H1", css: { fontSize: "20px", fontWeight: "600" }, count: 1 },
    ]);
  });

  it("reports gradient text as a gradient token", () => {
    const gradient = { type: "gradient", gradient: buttonGradient };
    const { design } = styleForNode({
      id: "t",
      type: "text",
      textbox: { text: "a", segments: [{ fills: [gradient] }] },
    });
    const tokens = reader(design).extractTokens();
    expect(tokens.colors).toEqual([]);
    expect(tokens.gradients).toHaveLength(1);
  });
});

describe("buildTree limits", () => {
  const layer = (id: string, children: object[] = [], extra: object = {}) => ({
    id,
    name: id,
    type: "group",
    rect: { x: 0, y: 0, w: 10, h: 10 },
    children,
    ...extra,
  });
  const text = (id: string, extra: object = {}) =>
    layer(id, [], { type: "text", textbox: { text: id }, ...extra });
  const slices = { base: { id: "hash", ratio: 2 } };
  const read = (...children: object[]) => reader({ pages: [layer("page", children)] });

  it("keeps every top-level section and marks cut subtrees when maxNodes is hit", () => {
    const sections = ["a", "b", "c"].map((id) => layer(id, [layer(`${id}1`), layer(`${id}2`)]));
    const result = read(...sections).buildTree({ maxNodes: 5 });
    expect(result).toMatchObject({ nodeCount: 5, truncated: true });
    const [a, b, c] = result.tree[0]?.children ?? [];
    expect(a).toMatchObject({ id: "a", childCount: 2, children: [{ id: "a1" }] });
    expect(b).toMatchObject({ id: "b", childCount: 2 });
    expect(c).toMatchObject({ id: "c", childCount: 2 });
    expect(b).not.toHaveProperty("children");
  });

  it("is not truncated when the design fits exactly and omits childCount", () => {
    const result = read(layer("a", [layer("a1")])).buildTree({ maxNodes: 3 });
    expect(result).toMatchObject({ nodeCount: 3, truncated: false });
    expect(result.tree[0]?.children?.[0]).not.toHaveProperty("childCount");
  });

  it("does not count hidden children", () => {
    const hidden = { visible: false };
    const r = read(
      layer("a", [layer("a1", [], hidden)]),
      layer("b", [layer("b1"), text("b2", hidden)]),
    );
    const children = r.buildTree({ maxDepth: 1 }).tree[0]?.children;
    expect(children?.[0]).not.toHaveProperty("childCount");
    expect(children?.[1]?.childCount).toBe(1);
    expect(
      r.buildTree({ maxDepth: 1, includeHidden: true }).tree[0]?.children?.[1]?.childCount,
    ).toBe(2);
  });

  it("collapses artwork inside slices but keeps text and nested slices", () => {
    const r = read(
      layer("icon", [layer("path"), text("off", { visible: false })], { slices }),
      layer("banner", [text("title")], { slices }),
      layer("group", [layer("wrap", [layer("nested", [], { slices })])], { slices }),
    );
    const children = r.buildTree({ collapseSlices: true }).tree[0]?.children ?? [];
    expect(children[0]).toMatchObject({ id: "icon", hasSlice: true, childCount: 1 });
    expect(children[0]).not.toHaveProperty("children");
    expect(children[1]?.children).toMatchObject([{ text: "title" }]);
    expect(children[2]?.children?.[0]?.children).toMatchObject([{ id: "nested" }]);

    expect(r.buildTree().tree[0]?.children?.[0]?.children).toHaveLength(1);
    // 明确请求该图层时仍可展开。
    expect(r.buildTree({ nodeId: "icon", collapseSlices: true }).tree[0]?.children).toMatchObject([
      { id: "path" },
    ]);
  });
});

describe("short layer IDs", () => {
  const tail = "-0000-4000-8000-000000000000";
  const layer = (id: string, children: GenomeNode[] = []) => ({ id, type: "layer", children });
  const ids = [
    `AAAAAAAA${tail}`,
    "BBBBBBBB-1000-4000-8000-000000000000",
    "BBBBBBBB-2000-4000-8000-000000000000",
    "4:1224",
  ];
  const r = reader({
    pages: [{ id: `CCCCCCCC${tail}`, type: "artboard", children: ids.map((id) => layer(id)) }],
  });

  it("shortens UUIDs just enough to stay unique and leaves other IDs alone", () => {
    expect(ids.map(r.shortId)).toEqual(["AAAAAAAA", "BBBBBBBB-1", "BBBBBBBB-2", "4:1224"]);
    for (const id of ids) expect(r.findNode(r.shortId(id))?.node.id).toBe(id);
    expect(r.findNode("aaaaaaaa")?.node.id).toBe(ids[0]);
    expect(r.fullId("AAAAAAAA")).toBe(ids[0]);
    expect(r.fullId("unknown")).toBe("unknown");
  });

  it("refuses to guess and accepts short frame IDs", () => {
    expect(() => r.findNode("BBBBBBBB")).toThrowError(/ambiguous \(2 matches\)/);
    expect(r.findNode("AAAA")).toBeNull();
    expect(r.buildTree({ frameId: "CCCCCCCC" }).nodeCount).toBe(5);
    expect(r.pagesInScope("CCCCCCCC")).toHaveLength(1);
  });
});

describe("status bars", () => {
  it("collapses them in compact trees only", () => {
    const text = { id: "t", type: "text", textbox: { text: "9:41", segments: [{ fontSize: 12 }] } };
    const bar = { id: "s", name: "状态栏-透", type: "group", children: [text] };
    const r = reader({ pages: [{ id: "p", type: "artboard", children: [bar] }] });
    const child = (collapseSlices: boolean) =>
      r.buildTree({ collapseSlices }).tree[0]?.children?.[0];
    expect(child(true)).toMatchObject({ childCount: 1 });
    expect(child(true)).not.toHaveProperty("children");
    expect(child(false)?.children).toHaveLength(1);
  });
});
