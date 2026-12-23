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
import { relativeMetrics } from "./layout";
import { cssLength, cssNumber } from "./units";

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

const normalizeFontWeight = (value: unknown): string | number | null =>
  typeof value === "number" || typeof value === "string" ? value : null;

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
      text: getString(seg.text) ?? getString(seg.characters),
      fontFamily: getString(asRecord(seg.fontName).family) ?? getString(seg.fontFamily),
      fontSize: roundTo(seg.fontSize),
      fontWeight: normalizeFontWeight(seg.fontWeight),
      color: segFillArr.length > 0 ? fillToCss(segFillArr[0]) : null,
    };
  });
  return {
    segments,
    text,
    fontFamily: getString(fontName.family) ?? getString(source.fontFamily),
    fontStyle: getString(fontName.style) ?? getString(source.fontStyle),
    fontSize: roundTo(source.fontSize),
    fontWeight: normalizeFontWeight(source.fontWeight),
    lineHeight: lineHeight.value,
    lineHeightUnit: lineHeight.unit,
    letterSpacing: roundTo(asRecord(source.letterSpacing).value ?? source.letterSpacing),
    textAlign: getString(source.textAlign) ?? getString(textbox.align),
    color: fills.length > 0 ? fillToCss(fills[0]) : null,
  };
};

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
        css:
          cssWidth !== null && color && borderStyle
            ? `${cssWidth}${units.cssUnit} ${borderStyle} ${color}`
            : null,
      },
    ];
  });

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
    return [
      {
        type: stringify(effect.type, "shadow"),
        color,
        ...values,
        unit: "px",
        cssUnit: units.cssUnit,
        cssScale: units.scale,
        css: [
          ...(stringify(effect.type).toLowerCase().includes("inner") ? ["inset"] : []),
          ...lengths,
          color ?? "rgba(0, 0, 0, 0.2)",
        ].join(" "),
      },
    ];
  });

/** 计算节点的完整样式，`parent` 为 null 表示画板。 */
export const extractNodeStyle = (
  genome: Genome,
  node: GenomeNode,
  parent: GenomeNode | null,
  units: DesignUnits,
): NodeStyle => {
  const fills = resolveLinkedFills(genome, node).filter(
    (fill) => !isRecord(fill) || fill.visible !== false,
  );
  const fillValues = fills.map(fillToCss).filter((value): value is string => value !== null);
  const fillDetails = fills.map(normalizeFillDetail).filter((fill) => fill.css !== null);
  const typography = extractTypography(node, genome);
  const opacity = roundTo(asRecord(node.blend).opacity ?? node.opacity) ?? 1;
  const usableFills = fillValues.filter((v) => !v.startsWith("image:"));
  const background =
    node.type === "text"
      ? null
      : usableFills.length > 0
        ? usableFills.join(", ")
        : (fillValues[0] ?? null);
  const clipContent = node.clipContent ?? node.clipsContent;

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
    visible: node.visible !== false && node.hidden !== true,
    clipContent: typeof clipContent === "boolean" ? clipContent : null,
    css: {},
  };
  style.css = styleToCss(style);
  return style;
};

const isShadow = (effect: EffectStyle): boolean => effect.type.toLowerCase().includes("shadow");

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
  if (Array.isArray(radius)) {
    css.borderRadius = radius.map((value) => cssLength(value, units)).join(" ");
  } else if (radius !== null) {
    css.borderRadius = cssLength(radius, units) ?? undefined;
  }

  const border = style.borders[0];
  if (border?.css) {
    css.border = border.css;
    if (border.position === "inside") css.boxSizing = "border-box";
  }

  const shadows = style.effects.filter(isShadow).map((effect) => effect.css);
  if (shadows.length > 0) css.boxShadow = shadows.join(", ");

  const text = style.typography;
  if (text) {
    if (text.color) css.color = text.color;
    if (text.fontFamily) css.fontFamily = text.fontFamily;
    css.fontSize = cssLength(text.fontSize, units) ?? undefined;
    if (text.fontWeight !== null) css.fontWeight = String(text.fontWeight);
    css.lineHeight = lineHeightToCss(text, units);
    css.letterSpacing = cssLength(text.letterSpacing, units) ?? undefined;
    if (text.textAlign) css.textAlign = text.textAlign;
  }

  return Object.fromEntries(
    Object.entries(css).filter((entry): entry is [string, string] => entry[1] !== undefined),
  );
};
