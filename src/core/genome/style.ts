import type { Genome, GenomeNode } from "../../types/moonvy";
import type {
  BorderStyle,
  DesignUnits,
  EffectStyle,
  NodeStyle,
  TypographyStyle,
} from "../../types/style";
import { roundTo } from "../../utils/number";
import { asArray, asRecord, getString, isRecord, records, stringify } from "../../utils/record";
import { colorToCss, fillToCss, normalizeFillDetail } from "./fill";
import { getRect, relativeMetrics } from "./layout";
import { cssLength, cssNumber } from "./units";

/** 读取关联样式的名称；字段缺失时省略。 */
const linkedStyleName = (genome: Genome, group: string, id: unknown): string | undefined => {
  if (id === undefined || id === null || id === "") return undefined;
  const linked = records(asRecord(genome.styles)[group]).find((style) => style.id === id);
  return getString(linked?.name) ?? undefined;
};

/** 读取节点自身的填充，没有则取关联样式的填充。 */
const resolveLinkedFills = (genome: Genome, node: GenomeNode): unknown[] => {
  if (Array.isArray(node.fills) && node.fills.length > 0) return node.fills;
  if (!node.fillLink) return [];
  const linked = records(asRecord(genome.styles).fillStyles).find(
    (style) => style.id === node.fillLink,
  );
  return asArray(linked?.data ?? linked?.fills);
};

/** 规范化圆角；按角给出时，缺少的角按 0 处理。 */
const normalizeRadius = (radius: unknown): number | number[] | null => {
  if (Array.isArray(radius)) {
    const values = radius.map((value) => roundTo(value) ?? 0);
    return values.length > 0 ? values : null;
  }
  if (isRecord(radius)) {
    const values = [radius.topLeft, radius.topRight, radius.bottomRight, radius.bottomLeft].map(
      (value) => roundTo(value),
    );
    return values.some((value) => value !== null) ? values.map((value) => value ?? 0) : null;
  }
  return roundTo(radius);
};

interface NormalizedLineHeight {
  value: number | null;
  /** 单位，缺省为 null。 */
  unit: string | null;
}

const PERCENT_UNITS = new Set(["per", "percent", "percentage", "%"]);
const PIXEL_UNITS = new Set(["pixel", "pixels", "px"]);

/** 规范化各 genome 版本的行高写法。 */
const normalizeLineHeight = (raw: unknown): NormalizedLineHeight => {
  const value = isRecord(raw) ? raw.value : raw;
  const rawUnit = isRecord(raw) ? raw.unit : null;
  if (value === "auto" || value === "normal" || rawUnit === "auto") {
    return { value: null, unit: "auto" };
  }
  const number = roundTo(value);
  if (number === null) return { value: null, unit: null };

  const unit = stringify(rawUnit, "px").toLowerCase();
  const normalized = PERCENT_UNITS.has(unit) ? "%" : PIXEL_UNITS.has(unit) ? "px" : unit;
  return { value: number, unit: normalized };
};

/** 行高转为 CSS；百分比行高是比例，不参与 px/rpx 换算。 */
const lineHeightToCss = (text: TypographyStyle, units: DesignUnits): string | undefined => {
  if (text.lineHeightUnit === "auto") return "normal";
  if (text.lineHeight === null) return undefined;
  if (text.lineHeightUnit === "%") return `${text.lineHeight}%`;
  if (text.lineHeightUnit === "number") return String(text.lineHeight);
  if (text.lineHeightUnit === null || text.lineHeightUnit === "px") {
    return cssLength(text.lineHeight, units) ?? undefined;
  }
  return undefined;
};

/** 顺序有意义：`ExtraBold`、`SemiBold` 必须先于 `Bold` 匹配。 */
const FONT_WEIGHT_NAMES: readonly [RegExp, number][] = [
  [/thin|hairline/i, 100],
  [/(extra|ultra)[\s_-]?light/i, 200],
  [/light/i, 300],
  [/medium/i, 500],
  [/(semi|demi)[\s_-]?bold/i, 600],
  [/(extra|ultra)[\s_-]?bold|heavy/i, 800],
  [/black/i, 900],
  [/bold/i, 700],
  [/regular|normal|book/i, 400],
];

/**
 * 读取字重。Sketch 来源没有 `fontWeight`，只能从字体名推断；
 * 优先用 PostScript 名，因为字重可能写在字族里（如 `Alegreya Sans Light` + `Regular`）。
 */
const readFontWeight = (segment: GenomeNode): string | number | null => {
  const value = segment.fontWeight;
  if (typeof value === "number" || typeof value === "string") return value;
  const fontName = asRecord(segment.fontName);
  const suffix = getString(fontName.postscriptName)?.split("-")[1];
  for (const name of [suffix, getString(fontName.style)]) {
    const match = name ? FONT_WEIGHT_NAMES.find(([pattern]) => pattern.test(name)) : undefined;
    if (match) return match[1];
  }
  return null;
};

/** 片段文字；Sketch 来源只给出在全文中的起止位置。 */
const readSegmentText = (segment: GenomeNode, fullText: string | null): string | null => {
  const own = getString(segment.text) ?? getString(segment.characters);
  if (own !== null || fullText === null) return own;
  const { start, end } = segment;
  return typeof start === "number" && typeof end === "number" ? fullText.slice(start, end) : null;
};

/**
 * Sketch 中未标切图的位图图层：没有 `subType`，填充为空数组，也没有描边和效果。
 * 只看 `subType` 不够，布尔运算得到的形状同样没有该字段，但会带填充或描边。
 */
export const isUnslicedBitmap = (node: GenomeNode): boolean =>
  node.type === "layer" &&
  node.subType === undefined &&
  Object.keys(asRecord(node.slices)).length === 0 &&
  Array.isArray(node.fills) &&
  node.fills.length === 0 &&
  asArray(node.strokes).length === 0 &&
  asArray(node.effects).length === 0;

/** 行高 1.5 倍以内视为单行；含换行符或行高未知时不判断。 */
const isSingleLine = (node: GenomeNode, text: string | null, heights: (number | null)[]) => {
  const known = heights.filter((height): height is number => height !== null && height > 0);
  if (!text || /[\r\n\u2028]/.test(text) || known.length === 0) return false;
  const { height } = getRect(node);
  return height > 0 && height < Math.max(...known) * 1.5;
};

/** 从首个文本段提取排版信息。 */
const extractTypography = (node: GenomeNode, genome: Genome): TypographyStyle | null => {
  const textbox = asRecord(node.textbox);
  const segment = asRecord(asArray(textbox.segments)[0]);
  const linkedId = node.textLink ?? segment.textLink;
  const linked =
    linkedId === undefined || linkedId === null
      ? undefined
      : records(asRecord(genome.styles).textStyles).find((style) => style.id === linkedId);
  // 文本段的值优先于关联样式。
  const source: GenomeNode = { ...asRecord(linked?.data ?? linked), ...segment };

  const rawFills = source.fills ?? source.fill;
  const fills = rawFills ? asArray(rawFills) : [];
  const lineHeight = normalizeLineHeight(source.lineHeight);
  const fontName = asRecord(source.fontName);
  const text =
    getString(textbox.text) ?? getString(node.characters) ?? getString(node.text) ?? null;

  if (text === null && Object.keys(source).length === 0) return null;

  const segments = asArray(textbox.segments).map((raw) => {
    const seg = asRecord(raw);
    const segFills = seg.fills ?? seg.fill;
    const segFillArr = segFills ? asArray(segFills) : [];
    return {
      text: readSegmentText(seg, text),
      fontFamily: getString(asRecord(seg.fontName).family) ?? getString(seg.fontFamily),
      fontSize: roundTo(seg.fontSize),
      fontWeight: readFontWeight(seg),
      color: segFillArr.length > 0 ? fillToCss(segFillArr.at(-1)) : null,
    };
  });
  // 填充从底到顶排列，最后一个可见。
  const topFill = fills.at(-1);
  const gradient = topFill ? normalizeFillDetail(topFill).gradient : undefined;
  const pixelHeights = [source, ...records(textbox.segments)].map((item) => {
    const { value, unit } = normalizeLineHeight(item.lineHeight);
    return unit === "px" || unit === null ? value : null;
  });
  return {
    segments,
    text,
    fontFamily: getString(fontName.family) ?? getString(source.fontFamily),
    fontStyle: getString(fontName.style) ?? getString(source.fontStyle),
    fontSize: roundTo(source.fontSize),
    fontWeight: readFontWeight(source),
    lineHeight: lineHeight.value,
    lineHeightUnit: lineHeight.unit,
    letterSpacing: roundTo(asRecord(source.letterSpacing).value ?? source.letterSpacing),
    textAlign: getString(source.textAlign) ?? getString(textbox.align),
    textDecoration: getString(source.textDecoration),
    postScriptName: getString(fontName.postscriptName),
    singleLine: isSingleLine(node, text, pixelHeights),
    color: topFill ? fillToCss(topFill) : null,
    ...(gradient ? { gradient } : {}),
  };
};

const isGradient = (value: string): boolean => value.includes("gradient(");
const isImage = (value: string): boolean => value.startsWith("image:");

/** 提取可见描边及其 CSS 简写。 */
const extractBorders = (node: GenomeNode, units: DesignUnits): BorderStyle[] =>
  asArray(node.strokes ?? node.borders).flatMap((stroke) => {
    if (!isRecord(stroke) || stroke.visible === false) return [];
    const strokeFill =
      records(stroke.fills).find((fill) => fill.visible !== false) ?? stroke.fill ?? stroke;
    const width = roundTo(stroke.w ?? stroke.width ?? node.strokeWidth ?? node.borderWidth);
    const color = fillToCss(strokeFill);
    const borderStyle = getString(
      stroke.style ?? (asArray(stroke.dash).length > 0 ? "dashed" : "solid"),
    );
    const cssWidth = cssNumber(width, units);
    return [
      {
        color,
        width,
        unit: "px",
        cssWidth,
        cssUnit: units.cssUnit,
        position:
          getString(stroke.align) ?? getString(stroke.position) ?? getString(node.strokeAlign),
        style: borderStyle,
        // 简写只接受纯色；渐变和图片写进去会让整条声明失效。
        css:
          cssWidth !== null && color && borderStyle && !isGradient(color) && !isImage(color)
            ? `${cssWidth}${units.cssUnit} ${borderStyle} ${color}`
            : null,
      },
    ];
  });

/** 月维写作 `filterBackdropBlur`，其余写法用于兼容。 */
const isBackgroundBlur = (type: string): boolean => /back(ground|drop)[\s_-]?blur$/i.test(type);

const effectKind = (type: string): EffectStyle["kind"] => {
  if (isBackgroundBlur(type)) return "background-blur";
  // 图层模糊，如 `filterBlur`。
  if (/blur$/i.test(type)) return "layer-blur";
  return type.toLowerCase().includes("shadow") ? "shadow" : "other";
};

/** 提取可见的效果。 */
const extractEffects = (node: GenomeNode, units: DesignUnits): EffectStyle[] =>
  asArray(node.effects ?? node.shadows).flatMap((effect) => {
    if (!isRecord(effect) || effect.visible === false) return [];
    const offset = asRecord(effect.offset);
    const values = {
      offsetX: roundTo(offset.x ?? effect.offsetX ?? effect.x) ?? 0,
      offsetY: roundTo(offset.y ?? effect.offsetY ?? effect.y) ?? 0,
      blur: roundTo(effect.radius ?? effect.blur) ?? 0,
      spread: roundTo(effect.spread) ?? 0,
    };
    const color = colorToCss(effect.color, effect.opacity ?? 1);
    const lengths = Object.values(values).map((value) => cssLength(value, units) ?? "0");
    const type = stringify(effect.type, "shadow");
    const kind = effectKind(type);
    const inset = effect.inset === true || type.toLowerCase().includes("inner");
    return [
      {
        type,
        kind,
        inset,
        color,
        ...values,
        unit: "px",
        cssUnit: units.cssUnit,
        cssScale: units.scale,
        css:
          kind === "background-blur" || kind === "layer-blur"
            ? `blur(${cssLength(values.blur, units) ?? "0"})`
            : [...(inset ? ["inset"] : []), ...lengths, color ?? "rgba(0, 0, 0, 0.2)"].join(" "),
      },
    ];
  });

/**
 * 月维的填充从底到顶排列，CSS 背景从顶到底，因此需要反转。
 * CSS 只允许最后一层背景是纯色，其余纯色层需写成单色渐变，否则整条声明失效。
 */
const layeredBackground = (fills: readonly string[]): string =>
  fills
    .toReversed()
    .map((layer, index) =>
      index === fills.length - 1 || isGradient(layer)
        ? layer
        : `linear-gradient(${layer}, ${layer})`,
    )
    .join(", ");

/** 图层自身是否可见，不考虑父图层。 */
export const isNodeVisible = (node: GenomeNode): boolean =>
  node.visible !== false && node.hidden !== true && asRecord(node.blend).visible !== false;

/**
 * `rect` 的 x/y 是旋转后左上角的位置，宽高是旋转前的尺寸，因此必须绕左上角旋转；
 * CSS 默认绕中心旋转，会使图层偏移。
 * 翻转的基准点未经确认，切图则可能已包含旋转，这两种情况只保留原始 `transform`。
 */
const rotationToCss = (node: GenomeNode): Record<string, string> => {
  const { rotate, flipH, flipV } = asRecord(node.transform);
  const angle = roundTo(rotate);
  if (!angle || flipH || flipV || Object.keys(asRecord(node.slices)).length > 0) return {};
  return { transform: `rotate(${angle}deg)`, transformOrigin: "0 0" };
};

/** 计算节点的完整样式，`parent` 为 null 表示画板。 */
export const extractNodeStyle = (
  genome: Genome,
  node: GenomeNode,
  parent: GenomeNode | null,
  units: DesignUnits,
  { markBitmaps = false }: { markBitmaps?: boolean } = {},
): NodeStyle => {
  const visibleFills = resolveLinkedFills(genome, node).filter(
    (fill) => !isRecord(fill) || fill.visible !== false,
  );
  const fills =
    markBitmaps && visibleFills.length === 0 && isUnslicedBitmap(node)
      ? [{ type: "image" }]
      : visibleFills;
  const fillValues = fills.map(fillToCss).filter((value): value is string => value !== null);
  const fillDetails = fills.map(normalizeFillDetail).filter((fill) => fill.css !== null);
  const typography = extractTypography(node, genome);
  const opacity = roundTo(asRecord(node.blend).opacity ?? node.opacity) ?? 1;
  const usableFills = fillValues.filter((v) => !v.startsWith("image:"));
  const background =
    node.type === "text"
      ? null
      : usableFills.length > 0
        ? layeredBackground(usableFills)
        : (fillValues[0] ?? null);
  const clipContent = node.clipContent ?? node.clipsContent;

  const layerName = getString(asRecord(node.extraData).layerStyleName);
  const fillName = linkedStyleName(genome, "fillStyles", node.fillLink);
  const textName = linkedStyleName(
    genome,
    "textStyles",
    node.textLink ?? asRecord(asArray(asRecord(node.textbox).segments)[0]).textLink,
  );

  const styleNames = {
    ...(fillName ? { fill: fillName } : {}),
    ...(textName ? { text: textName } : {}),
    ...(layerName ? { layer: layerName } : {}),
  };
  const transform = asRecord(node.transform);

  const style: NodeStyle = {
    units,
    layout: relativeMetrics(node, parent),
    fills: fillValues,
    fillDetails,
    background,
    opacity,
    borderRadius: normalizeRadius(node.borderRadius ?? node.cornerRadius ?? node.radii),
    borders: extractBorders(node, units),
    effects: extractEffects(node, units),
    typography,
    ...(Object.keys(styleNames).length > 0 ? { styleNames } : {}),
    ...(Object.keys(transform).length > 0 ? { transform } : {}),
    visible: isNodeVisible(node),
    clipContent: typeof clipContent === "boolean" ? clipContent : null,
    css: {},
  };
  style.css = { ...styleToCss(style), ...rotationToCss(node) };
  return style;
};

/** 把样式转为 CSS 声明。 */
export const styleToCss = (style: NodeStyle): Record<string, string> => {
  const { layout, units } = style;
  const css: Record<string, string | undefined> = {
    width: cssLength(layout.width, units) ?? undefined,
    height: cssLength(layout.height, units) ?? undefined,
    left: cssLength(layout.relativeX, units) ?? undefined,
    top: cssLength(layout.relativeY, units) ?? undefined,
    position: "absolute",
  };

  // `image:<hash>` 只是占位，不能作为 CSS。
  if (style.background && !style.background.startsWith("image:")) css.background = style.background;
  if (style.opacity !== 1) css.opacity = String(style.opacity);

  const radius = style.borderRadius;
  if (Array.isArray(radius) && radius.some((value) => value !== 0)) {
    css.borderRadius = radius.map((value) => cssLength(value, units)).join(" ");
  } else if (radius !== null && !Array.isArray(radius) && radius !== 0) {
    css.borderRadius = cssLength(radius, units) ?? undefined;
  }

  const border = style.borders[0];
  if (border?.css) {
    css.border = border.css;
  } else if (border?.color && isGradient(border.color) && border.cssWidth !== null) {
    css.border = `${border.cssWidth}${units.cssUnit} ${border.style ?? "solid"} transparent`;
    css.borderImage = `${border.color} 1`;
  }
  if (css.border && border?.position === "inside") css.boxSizing = "border-box";

  const shadows = style.effects
    .filter((effect) => effect.kind === "shadow")
    .map((effect) => effect.css);
  if (shadows.length > 0) css.boxShadow = shadows.join(", ");

  const backdropBlurs = style.effects
    .filter((effect) => effect.kind === "background-blur")
    .map((effect) => effect.css);
  if (backdropBlurs.length > 0) css.backdropFilter = backdropBlurs.join(" ");
  const layerBlurs = style.effects
    .filter((effect) => effect.kind === "layer-blur")
    .map((effect) => effect.css);
  if (layerBlurs.length > 0) css.filter = layerBlurs.join(" ");

  const text = style.typography;
  if (text) {
    if (text.color && isGradient(text.color)) {
      // `color` 不接受渐变，只能把渐变背景裁剪到文字。
      css.background = text.color;
      css.backgroundClip = "text";
      css.WebkitBackgroundClip = "text";
      css.color = "transparent";
    } else if (text.color && !text.color.startsWith("image:")) {
      css.color = text.color;
    }
    if (text.fontFamily) css.fontFamily = text.fontFamily;
    css.fontSize = cssLength(text.fontSize, units) ?? undefined;
    if (text.fontWeight !== null) css.fontWeight = String(text.fontWeight);
    css.lineHeight = lineHeightToCss(text, units);
    css.letterSpacing = cssLength(text.letterSpacing, units) ?? undefined;
    if (text.singleLine) css.whiteSpace = "nowrap";
    if (text.textAlign) css.textAlign = text.textAlign;
    if (text.textDecoration && text.textDecoration !== "none") {
      css.textDecoration = text.textDecoration;
    }
  }

  return Object.fromEntries(
    Object.entries(css).filter((entry): entry is [string, string] => entry[1] !== undefined),
  );
};
