import type { GradientStyle, NodeStyle, TypographyStyle } from "../../types/style";
import { roundTo } from "../../utils/number";
import { gradientEndPoint, type FillBox } from "./fill";

/** 纯色为 CSS 颜色字符串；渐变保留控制点，可直接对应 iOS 的 startPoint / endPoint。 */
export type NativeFill = string | Pick<GradientStyle, "type" | "stops" | "from" | "to" | "angle">;

export interface NativeText {
  fontFamily?: string;
  /** iOS `UIFont(name:)` 需要 PostScript 名。 */
  postScriptName?: string;
  fontSize?: number;
  fontWeight?: string | number;
  italic?: true;
  lineHeight?: number;
  letterSpacing?: number;
  align?: string;
  decoration?: string;
  fill?: NativeFill;
  singleLine?: true;
}

/** 与平台无关的原生样式，长度单位为 dp（Android）或 pt（iOS）。 */
export interface NativeStyle {
  /** 从底到顶。 */
  fills?: NativeFill[];
  /** 单值，或左上、右上、右下、左下。 */
  cornerRadius?: number | number[];
  borders?: {
    color: string | null;
    width: number | null;
    position: string | null;
    style: string | null;
    /** 虚线的线段与间隔长度。 */
    dash?: number[];
    cap?: string;
  }[];
  shadows?: {
    color: string | null;
    x: number;
    y: number;
    blur: number;
    spread: number;
    inset?: true;
  }[];
  backgroundBlur?: number;
  layerBlur?: number;
  opacity?: number;
  clip?: true;
  /** 取值同 CSS `mix-blend-mode`。 */
  blendMode?: string;
  text?: NativeText;
}

/** 保留两位小数，避免 1/3 之类的倍率产生长小数。 */
export const toNativeLength = (value: number | null, scale: number): number | null =>
  value === null ? null : roundTo(value * scale, 2);

const toFill = (css: string, gradient: GradientStyle | undefined, box: FillBox): NativeFill => {
  if (!gradient) return css;
  const { type, stops, from, angle } = gradient;
  const end = type === "linear" && !gradient.onlyAngle ? gradientEndPoint(gradient, box) : null;
  const to = end ? { x: roundTo(end.x) ?? 0, y: roundTo(end.y) ?? 0 } : gradient.to;
  return { type, stops, from, to, angle };
};

/** 行高统一换算为绝对长度，原生平台没有百分比行高。 */
export const lineHeightOf = (
  text: Pick<TypographyStyle, "lineHeight" | "lineHeightUnit" | "fontSize">,
): number | null => {
  if (text.lineHeight === null || text.lineHeightUnit === "auto") return null;
  if (text.lineHeightUnit === null || text.lineHeightUnit === "px") return text.lineHeight;
  if (text.fontSize === null) return null;
  if (text.lineHeightUnit === "%") return (text.fontSize * text.lineHeight) / 100;
  return text.lineHeightUnit === "number" ? text.fontSize * text.lineHeight : null;
};

const toNativeText = (text: TypographyStyle, scale: number, box: FillBox): NativeText => {
  const output: NativeText = {};
  const fontSize = toNativeLength(text.fontSize, scale);
  const lineHeight = toNativeLength(lineHeightOf(text), scale);
  const letterSpacing = toNativeLength(text.letterSpacing, scale);
  if (text.fontFamily) output.fontFamily = text.fontFamily;
  if (text.postScriptName) output.postScriptName = text.postScriptName;
  if (fontSize !== null) output.fontSize = fontSize;
  if (text.fontWeight !== null) output.fontWeight = text.fontWeight;
  if (text.italic) output.italic = true;
  if (lineHeight !== null) output.lineHeight = lineHeight;
  if (letterSpacing) output.letterSpacing = letterSpacing;
  if (text.textAlign) output.align = text.textAlign;
  if (text.decorationVerified && text.textDecoration && text.textDecoration !== "none") {
    output.decoration = text.textDecoration;
  }
  if (text.color && !text.color.startsWith("image:")) {
    output.fill = toFill(text.color, text.gradient, box);
  }
  if (text.singleLine) output.singleLine = true;
  return output;
};

/** 把节点样式转为 Android / iOS 可直接使用的结构。 */
export const toNativeStyle = (style: NodeStyle): NativeStyle => {
  const { scale } = style.units;
  const length = (value: number): number => toNativeLength(value, scale) ?? 0;
  const output: NativeStyle = {};

  const fills = style.typography
    ? []
    : style.fillDetails.flatMap((fill) =>
        fill.css === null || fill.type === "image"
          ? []
          : [toFill(fill.css, fill.gradient, style.layout)],
      );
  if (fills.length > 0) output.fills = fills;

  const radius = style.borderRadius;
  if (Array.isArray(radius)) output.cornerRadius = radius.map(length);
  else if (radius) output.cornerRadius = length(radius);

  if (style.borders.length > 0) {
    output.borders = style.borders.map(({ color, width, position, style: line, dash, cap }) => ({
      color,
      width: toNativeLength(width, scale),
      position,
      style: line,
      ...(dash ? { dash: dash.map(length) } : {}),
      ...(cap ? { cap } : {}),
    }));
  }

  const shadows = style.effects.filter((effect) => effect.kind === "shadow");
  if (shadows.length > 0) {
    output.shadows = shadows.map((effect) => ({
      color: effect.color,
      x: length(effect.offsetX),
      y: length(effect.offsetY),
      blur: length(effect.blur),
      spread: length(effect.spread),
      ...(effect.inset ? { inset: true as const } : {}),
    }));
  }
  const backgroundBlur = style.effects.find((effect) => effect.kind === "background-blur");
  if (backgroundBlur) output.backgroundBlur = length(backgroundBlur.blur);
  const layerBlur = style.effects.find((effect) => effect.kind === "layer-blur");
  if (layerBlur) output.layerBlur = length(layerBlur.blur);

  if (style.opacity !== 1) output.opacity = style.opacity;
  if (style.clipContent) output.clip = true;
  if (style.blendMode) output.blendMode = style.blendMode;
  if (style.typography) output.text = toNativeText(style.typography, scale, style.layout);
  return output;
};
