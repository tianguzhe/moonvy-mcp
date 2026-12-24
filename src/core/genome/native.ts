import type { GradientStyle, NodeStyle, TypographyStyle } from "../../types/style";
import { roundTo } from "../../utils/number";
import { colorToCss, gradientEndPoint, isAngularKind, type FillBox } from "./fill";

/** 纯色为 CSS 颜色字符串；渐变保留控制点，可直接对应 iOS 的 startPoint / endPoint。 */
export type NativeFill =
  | string
  | (Pick<GradientStyle, "type" | "stops" | "from" | "to"> & {
      /** 仅在没有控制点时返回。 */
      angle?: number | null;
    });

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
  /** 平台控件不会自动转换时，需先转换 `text`。 */
  textTransform?: TypographyStyle["textTransform"];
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
    color: NativeFill | null;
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

/** `colorToCss` 输出的 `#rrggbb` 或 `rgba()` 的四个通道。 */
const channelsOf = (css: string): number[] =>
  css.startsWith("#")
    ? [...[1, 3, 5].map((start) => Number.parseInt(css.slice(start, start + 2), 16)), 1]
    : (css.match(/[\d.]+/g) ?? []).map(Number);

/**
 * Figma blends the last stop of an angular gradient back into the first one. SwiftUI and Compose
 * leave a hard seam and only accept positions from 0 to 1, so the color at the seam is added there.
 */
const addSeamStops = (stops: GradientStyle["stops"]): GradientStyle["stops"] => {
  const first = stops[0];
  const last = stops.at(-1);
  if (!first?.color || !last?.color) return stops;
  if (first.position === null || last.position === null) return stops;
  const { position: start } = first;
  const { position: end } = last;
  if (start < 0 || end > 1 || (start === 0 && end === 1)) return stops;
  const ratio = (1 - end) / (start + 1 - end);
  const target = channelsOf(first.color);
  const [r, g, b, a] = channelsOf(last.color).map(
    (value, index) => value + ((target[index] ?? value) - value) * ratio,
  );
  const color = colorToCss({ r, g, b, a }, 1, true);
  return [
    ...(start > 0 ? [{ color, position: 0 }] : []),
    ...stops,
    ...(end < 1 ? [{ color, position: 1 }] : []),
  ];
};

const toFill = (css: string, gradient: GradientStyle | undefined, box: FillBox): NativeFill => {
  if (!gradient) return css;
  const { type, from, angle } = gradient;
  const stops = isAngularKind(type) ? addSeamStops(gradient.stops) : gradient.stops;
  const end = type === "linear" && !gradient.onlyAngle ? gradientEndPoint(gradient, box) : null;
  const to = end ? { x: roundTo(end.x) ?? 0, y: roundTo(end.y) ?? 0 } : gradient.to;
  // 有控制点时 `angle` 常为占位的 0，与实际方向不符。
  return { type, stops, from, to, ...(from && to ? {} : { angle }) };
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
  if (text.textTransform) output.textTransform = text.textTransform;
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

  // 月维会给没有描边的图层写入宽度为 0 的占位描边。
  const borders = style.borders.filter(({ color, width }) => color !== null || width);
  if (borders.length > 0) {
    output.borders = borders.map(
      ({ color, gradient, width, position, style: line, dash, cap }) => ({
        color: color && toFill(color, gradient, style.layout),
        width: toNativeLength(width, scale),
        position,
        style: line,
        ...(dash ? { dash: dash.map(length) } : {}),
        ...(cap ? { cap } : {}),
      }),
    );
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
