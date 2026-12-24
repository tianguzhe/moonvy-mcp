import { describe, expect, it } from "vitest";

import { compactTree } from "../../src/core/genome/compact";
import { createGenomeReader } from "../../src/core/genome/reader";
import type { GenomeNode } from "../../src/types/moonvy";
import { DEFAULT_UNIT_CONFIG } from "../../src/types/style";

const solid = (r: number, g: number, b: number, extra: object = {}) => ({
  type: "color",
  color: { r, g, b },
  ...extra,
});
const RED = solid(255, 0, 0);
const GREEN = solid(0, 255, 0);

/** 把节点放进 1000px 宽的画板，长度单位为 px。 */
const readerOf = (children: GenomeNode[]) =>
  createGenomeReader(
    {
      pages: [
        {
          id: "page",
          type: "artboard",
          rect: { x: 0, y: 0, w: 1000, h: 500 },
          fills: [],
          children,
        },
      ],
    },
    DEFAULT_UNIT_CONFIG,
  );
const cssOf = (node: GenomeNode, siblings: GenomeNode[] = []) =>
  readerOf([node, ...siblings]).extractNodeStyle(node).css;

describe("clipping and blending", () => {
  it("clips overflowing children", () => {
    expect(cssOf({ id: "a", clipContent: true }).overflow).toBe("hidden");
    // The field real Moonvy exports use.
    expect(cssOf({ id: "a", blend: { isClip: true } }).overflow).toBe("hidden");
    expect(cssOf({ id: "a", clipContent: false })).not.toHaveProperty("overflow");
  });

  it("maps blend modes and ignores the default and unknown ones", () => {
    const blend = (blendMode: string) => cssOf({ id: "a", blend: { blendMode } }).mixBlendMode;
    expect(blend("multiply")).toBe("multiply");
    expect(blend("colorBurn")).toBe("color-burn");
    expect(blend("COLOR_DODGE")).toBe("color-dodge");
    expect(blend("normal")).toBeUndefined();
    expect(blend("passThrough")).toBeUndefined();
  });
});

describe("stroke alignment", () => {
  const stroke = (align: string, extra: object = {}) =>
    cssOf({ id: "a", strokes: [{ w: 4, align, fills: [RED], ...extra }] });

  it("draws center and outside strokes without moving or resizing the box", () => {
    expect(stroke("inside")).toMatchObject({
      border: "4px solid #ff0000",
      boxSizing: "border-box",
    });
    expect(stroke("outside").outline).toBe("4px solid #ff0000");
    expect(stroke("outside")).not.toHaveProperty("border");
    expect(stroke("outside")).not.toHaveProperty("outlineOffset");
    expect(stroke("center")).toMatchObject({
      outline: "4px solid #ff0000",
      outlineOffset: "-2px",
    });
  });

  it("does not shift the children of a container with an inside stroke", () => {
    const strokes = [{ w: 4, align: "inside", fills: [RED] }];
    // 绝对定位的子元素从边框内沿算起，`border` 会让它们整体偏移。
    const css = cssOf({ id: "a", strokes, children: [{ id: "b" }] });
    expect(css).toMatchObject({ outline: "4px solid #ff0000", outlineOffset: "-4px" });
    expect(css).not.toHaveProperty("border");
    expect(cssOf({ id: "a", strokes })).toHaveProperty("border");
  });

  it("outlines the glyphs of text layers, not their box", () => {
    const text = (align: string) =>
      cssOf({
        id: "t",
        type: "text",
        textbox: { text: "Special Gift", segments: [{ fontSize: 64 }] },
        strokes: [{ w: 5, align, fills: [RED] }],
      });
    // CSS 文字描边以轮廓居中：外侧描边需要加倍，再由填充盖住内侧一半。
    expect(text("outside")).toMatchObject({
      WebkitTextStroke: "10px #ff0000",
      paintOrder: "stroke fill",
    });
    expect(text("center").WebkitTextStroke).toBe("5px #ff0000");
    expect(text("center")).not.toHaveProperty("paintOrder");
    expect(text("outside")).not.toHaveProperty("outline");
    expect(text("inside")).not.toHaveProperty("border");
  });

  it("casts text shadows from the glyphs and keeps gradient text visible", () => {
    const shadow = {
      type: "shadow",
      offsetX: 0,
      offsetY: 2,
      blur: 4,
      color: { r: 9, g: 99, b: 9 },
    };
    const text = (fill: object) => ({
      id: "t",
      type: "text",
      textbox: { text: "Gift", segments: [{ fontSize: 62, fills: [fill] }] },
      strokes: [{ w: 5, align: "outside", fills: [RED] }],
      effects: [shadow],
    });
    const plain = cssOf(text(GREEN));
    expect(plain.textShadow).toBe("0px 2px 4px #096309");
    expect(plain).not.toHaveProperty("boxShadow");

    // 渐变文字靠背景裁剪实现，描边和 `text-shadow` 会画在背景之上，把渐变盖住。
    const node = text({
      type: "gradient",
      gradient: { type: "linear", angle: 90, stops: [{ ...RED, position: 0 }] },
    });
    const css = cssOf(node);
    expect(css.filter).toBe("drop-shadow(0px 2px 4px #096309)");
    expect(css).not.toHaveProperty("textShadow");
    expect(css).not.toHaveProperty("WebkitTextStroke");
    const [compact] = compactTree(readerOf([node]).buildTree({ nodeId: "t" })).tree;
    expect(compact?.textStroke).toBe("5px solid #ff0000 outside");
  });

  it("reports a gradient text outline that CSS cannot put on the glyphs", () => {
    const gradient = {
      type: "gradient",
      gradient: {
        type: "linear",
        angle: 90,
        stops: [
          { ...RED, position: 0 },
          { ...GREEN, position: 1 },
        ],
      },
    };
    const text = (fill: object) => ({
      id: "t",
      type: "text",
      textbox: { text: "Gift", segments: [{ fontSize: 80, fills: [fill] }] },
      strokes: [{ w: 6, align: "outside", fills: [gradient] }],
    });
    // 描边不能写进样式，但必须暴露，否则实现方不知道它存在。
    for (const fill of [GREEN, gradient]) {
      const node = text(fill);
      expect(cssOf(node)).not.toHaveProperty("WebkitTextStroke");
      const [compact] = compactTree(readerOf([node]).buildTree({ nodeId: "t" })).tree;
      expect(compact?.textStroke).toMatch(/^6px solid linear-gradient\(.*\) outside$/);
    }
  });

  it("draws straight lines as a fill, so they keep their thickness", () => {
    const line = (w: number, h: number) =>
      cssOf({
        id: "a",
        rect: { x: 0, y: 0, w, h },
        strokes: [{ w: 1, align: "center", fills: [RED] }],
      });
    for (const css of [line(750, 1), line(1, 80)]) {
      expect(css.background).toBe("#ff0000");
      expect(css).not.toHaveProperty("outline");
    }
    expect(line(20, 9)).toHaveProperty("outline");
  });

  it("pushes gradient strokes outwards", () => {
    const gradient = {
      type: "gradient",
      gradient: { type: "linear", angle: 90, stops: [{ ...RED, position: 0 }] },
    };
    expect(stroke("outside", { fills: [gradient] })).toMatchObject({
      boxSizing: "border-box",
      borderImageOutset: "4px",
    });
    expect(stroke("center", { fills: [gradient] }).borderImageOutset).toBe("2px");
  });

  it("keeps every solid stroke, topmost first, above the drop shadow", () => {
    const css = cssOf({
      id: "a",
      strokes: [
        { w: 4, align: "inside", fills: [RED] },
        { w: 2, align: "center", fills: [GREEN] },
      ],
      effects: [{ type: "shadow", offsetX: 0, offsetY: 1, blur: 2, color: { r: 9, g: 9, b: 9 } }],
    });
    expect(css.boxShadow).toBe(
      "inset 0 0 0 1px #00ff00, 0 0 0 1px #00ff00, inset 0 0 0 4px #ff0000, 0px 1px 2px 0px #090909",
    );
    expect(css).not.toHaveProperty("border");
  });
});

describe("colors", () => {
  it("skips hidden text fills", () => {
    const fills = [solid(9, 99, 9), { ...RED, visible: false }];
    const node = {
      id: "t",
      type: "text",
      textbox: { text: "hi", segments: [{ fontSize: 12, fills }] },
    };
    const { css, typography } = readerOf([node]).extractNodeStyle(node);
    expect(css.color).toBe("#096309");
    expect(typography?.segments?.[0]?.color).toBe("#096309");
  });

  it("keeps near-black colors in designs that use 0-255 channels", () => {
    const dark = {
      id: "a",
      fills: [solid(1, 1, 1)],
      strokes: [{ w: 1, align: "inside", fills: [solid(1, 0, 0)] }],
      effects: [{ type: "shadow", blur: 2, color: { r: 0, g: 0, b: 1 } }],
    };
    const css = cssOf(dark, [{ id: "b", fills: [RED] }]);
    expect(css.background).toBe("#010101");
    expect(css.border).toBe("1px solid #010000");
    expect(css.boxShadow).toContain("#000001");
    // 整张稿都不超过 1，说明是归一化取值。
    expect(cssOf({ id: "a", fills: [solid(1, 1, 1)] }).background).toBe("#ffffff");
  });

  it("orders the stops of angular gradients and closes the circle", () => {
    // Stops of a real coin ring: listed out of order, starting at 25%.
    const stop = (position: number, r: number) => ({ position, color: { r, g: 0, b: 0 } });
    const gradient = {
      type: "angular",
      from: { x: 0.5, y: 0.5 },
      to: { x: 1, y: 0.5 },
      stops: [stop(0.25, 252), stop(0.48, 254), stop(0.99, 255), stop(0.71, 253)],
    };
    expect(cssOf({ id: "a", fills: [{ type: "gradient", gradient }] }).background).toBe(
      "conic-gradient(from 90deg at 50% 50%, #ff0000 -1%, #fc0000 25%, #fe0000 48%, #fd0000 71%, #ff0000 99%, #fc0000 125%)",
    );
  });

  it("turns angular gradients into conic ones", () => {
    const gradient = {
      type: "angular",
      from: { x: 0.5, y: 0.5 },
      to: { x: 1, y: 0.5 },
      stops: [
        { ...RED, position: 0 },
        { ...GREEN, position: 1 },
      ],
    };
    expect(cssOf({ id: "a", fills: [{ type: "gradient", gradient }] }).background).toBe(
      "conic-gradient(from 90deg at 50% 50%, #ff0000 0%, #00ff00 100%)",
    );
  });
});

describe("design variables", () => {
  const bound = (id: string, r: number) => ({
    id,
    fills: [{ ...solid(r, 88, 45), varBind: { color: { variableId: "v1" } } }],
  });
  const variables = {
    all: {
      v1: { name: "Brand/Primary", valuesByMode: { "/": { r: 254, g: 88, b: 45, alpha: 1 } } },
    },
  };

  it("names the variable only while the layer still uses its value", () => {
    const children = [bound("same", 254), bound("overridden", 255)];
    const reader = createGenomeReader(
      { pages: [{ id: "p", type: "artboard", children }], variables },
      DEFAULT_UNIT_CONFIG,
    );
    const nameOf = (node: GenomeNode) => reader.extractNodeStyle(node).styleNames;
    expect(children.map(nameOf)).toEqual([{ variable: "Brand/Primary" }, undefined]);
    expect(reader.extractTokens().namedStyles).toEqual([
      { kind: "variable", name: "Brand/Primary", css: { color: "#fe582d" }, count: 1 },
    ]);
  });
});

describe("color tokens", () => {
  it("lists only solid colors of strokes as colors", () => {
    const gradient = { type: "linear", angle: 90, stops: [RED, GREEN] };
    const stroke = (id: string, fill: object) => ({
      id,
      rect: { x: 0, y: 0, w: 10, h: 10 },
      strokes: [{ w: 1, align: "inside", fills: [fill] }],
    });
    const { colors, gradients } = readerOf([
      stroke("solid", RED),
      stroke("gradient", { type: "gradient", gradient }),
      stroke("image", { type: "image", imageHash: "abc" }),
    ]).extractTokens();
    expect(colors).toEqual(["#ff0000"]);
    expect(gradients).toEqual(["linear-gradient(90deg, #ff0000, #00ff00)"]);
  });
});

describe("spacing tokens", () => {
  it("ignores section-sized whitespace", () => {
    const box = (id: string, y: number) => ({ id, rect: { x: 0, y, w: 1000, h: 10 } });
    const { spacing } = readerOf([box("a", 0), box("b", 26), box("c", 400)]).extractTokens();
    // 画板宽 1000：364 是两个区块之间的留白，90 是画板底部边距。
    expect(spacing).toEqual([16, 90]);
  });

  it("measures gaps between real neighbours only", () => {
    const box = (id: string, x: number, y: number, w: number, h: number) => ({
      id,
      rect: { x, y, w, h },
    });
    const card = {
      ...box("card", 0, 0, 343, 84),
      children: [
        box("cover", 12, 12, 60, 60),
        box("title", 84, 12, 180, 22),
        box("subtitle", 84, 36, 180, 18),
        box("price", 284, 31, 47, 22),
        box("tag", 84, 60, 40, 14),
      ],
    };
    const counts = readerOf([card]).extractTokens({ nodeId: "card" }).spacingCounts;
    // 160 是标签右侧到价格左侧的距离，两者不在同一行，不是间距。
    expect(counts).toEqual([
      { value: 12, count: 4 },
      { value: 20, count: 2 },
      { value: 10, count: 1 },
      { value: 2, count: 1 },
      { value: 6, count: 1 },
    ]);
  });
});

describe("fonts", () => {
  const familyOf = (family: string, postscriptName?: string) => {
    const node = {
      id: "t",
      type: "text",
      textbox: { text: "a", segments: [{ fontSize: 28, fontName: { family, postscriptName } }] },
    };
    const { css, typography } = readerOf([node]).extractNodeStyle(node);
    return [css.fontFamily, css.fontWeight, typography?.segments?.[0]?.fontFamily];
  };

  it("moves a weight in the family name to the font weight", () => {
    expect(familyOf("Alegreya Sans Light", "AlegreyaSans-Light")).toEqual([
      "Alegreya Sans",
      "300",
      "Alegreya Sans",
    ]);
    expect(familyOf("Foo Extra Bold", "Foo-ExtraBold")[0]).toBe("Foo");
  });

  it("keeps names that are not proven to contain a weight", () => {
    expect(familyOf("Akrobat", "Akrobat-ExtraBold")[0]).toBe("Akrobat");
    expect(familyOf("Arial Black", "Arial-Black")[0]).toBe("Arial Black");
    expect(familyOf("Foo Light")[0]).toBe("Foo Light");
    expect(familyOf("Foo Light", "FooLight-Regular")[0]).toBe("Foo Light");
  });
});

describe("text decoration", () => {
  const node = {
    id: "t",
    type: "text",
    textbox: { text: "a", segments: [{ fontSize: 28, textDecoration: "underline" }] },
  };
  const compactOf = (from: string, platform: "web" | "ios") => {
    const genome = { pages: [{ id: "p", type: "artboard", children: [node] }], meta: { from } };
    const tree = createGenomeReader(genome, { ...DEFAULT_UNIT_CONFIG, platform }).buildTree({
      nodeId: "t",
    });
    return compactTree(tree).tree[0];
  };

  it("does not style underlines from Sketch, which are often wrong", () => {
    const web = compactOf("sketch", "web");
    expect(web?.css).not.toHaveProperty("textDecoration");
    expect(web?.unverifiedDecoration).toBe("underline");
    const ios = compactOf("sketch", "ios");
    expect(ios?.style).not.toHaveProperty("text.decoration");
    expect(ios?.unverifiedDecoration).toBe("underline");
  });

  it("trusts other sources", () => {
    const web = compactOf("figma", "web");
    expect(web?.css?.textDecoration).toBe("underline");
    expect(web).not.toHaveProperty("unverifiedDecoration");
  });
});

describe("font list", () => {
  it("pairs families with weights and leaves out the status bar", () => {
    const text = (id: string, segments: GenomeNode[], name = id): GenomeNode => ({
      id,
      name,
      type: "text",
      textbox: { text: "ab", segments },
    });
    const font = (family: string, fontWeight: number, postscriptName?: string) => ({
      start: 0,
      end: 1,
      fontSize: 20,
      fontWeight,
      fontName: { family, ...(postscriptName ? { postscriptName } : {}) },
    });
    const reader = readerOf([
      text("a", [font("Akrobat", 700)]),
      text("b", [font("Akrobat", 700), font("Poppins", 400)]),
      text("c", [font("Akrobat", 600, "Akrobat-SemiBold")]),
      { id: "bar", name: "Status Bar", children: [text("time", [font("SF Pro Text", 600)])] },
      {
        id: "art",
        slices: { base: { id: "hash", ratio: 1 } },
        children: [text("d", [font("Poppins", 800)]), text("e", [font("Poppins", 400)])],
      },
    ]);
    expect(reader.extractTokens().fonts).toEqual([
      { fontFamily: "Akrobat", fontWeight: 600, postScriptName: "Akrobat-SemiBold", count: 1 },
      { fontFamily: "Akrobat", fontWeight: 700, count: 2 },
      { fontFamily: "Poppins", fontWeight: 400, count: 2 },
      // 只出现在切图里，图片已经画好了这段文字。
      { fontFamily: "Poppins", fontWeight: 800, count: 1, sliceOnly: true },
    ]);
    // 直接精读该切图，说明要用代码绘制，此时字体是必需的。
    expect(reader.extractTokens({ nodeId: "art" }).fonts).toEqual([
      { fontFamily: "Poppins", fontWeight: 400, count: 1 },
      { fontFamily: "Poppins", fontWeight: 800, count: 1 },
    ]);
  });
});
