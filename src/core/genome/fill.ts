import type { FillStyle, Point } from "../../types/style";
import { clamp, roundTo, toFiniteNumber } from "../../utils/number";
import { asArray, asRecord, isRecord, stringify, type JsonObject } from "../../utils/record";

interface GradientGeometry {
  angle: number;
  offset: number;
  scale: number;
}

interface Rgba {
  r: number;
  g: number;
  b: number;
  a: number;
}

const toChannel = (value: number): number => Math.max(0, Math.min(255, Math.round(value)));

/** 颜色对象的通道是否超出归一化范围。 */
const hasByteChannels = (value: JsonObject): boolean =>
  [value.r, value.g, value.b].some((channel) => typeof channel === "number" && channel > 1);

/**
 * 设计稿的颜色通道是否为 0-255。单看一个颜色无法区分 `rgb(1, 1, 1)` 与归一化的白色，
 * 因此以整张稿为准；找到第一个超出 1 的通道即可停止。
 */
export const usesByteChannels = (genome: unknown): boolean => {
  const stack: unknown[] = [genome];
  while (stack.length > 0) {
    const value = stack.pop();
    if (isRecord(value) && hasByteChannels(value)) return true;
    if (typeof value === "object" && value !== null) {
      for (const child of Object.values(value)) stack.push(child);
    }
  }
  return false;
};

/** 规范化颜色；`byteChannels` 为 false 时按数值猜测通道是 0-255 还是 0-1。 */
const rgbaChannels = (color: JsonObject, byteChannels: boolean): Rgba => {
  let r = toFiniteNumber(color.r) ?? 0;
  let g = toFiniteNumber(color.g) ?? 0;
  let b = toFiniteNumber(color.b) ?? 0;
  // 三个通道都不超过 1，视为归一化取值。
  if (!byteChannels && r <= 1 && g <= 1 && b <= 1) {
    r *= 255;
    g *= 255;
    b *= 255;
  }
  return {
    r: toChannel(r),
    g: toChannel(g),
    b: toChannel(b),
    a: clamp(color.a ?? color.alpha, 0, 1, 1),
  };
};

/** 颜色转为 CSS：不透明时为 `#rrggbb`，否则为 `rgba()`。 */
export const colorToCss = (
  color: unknown,
  opacity: unknown = 1,
  byteChannels = false,
): string | null => {
  if (!isRecord(color)) return null;
  const channels = rgbaChannels(color, byteChannels);
  const alpha = clamp(channels.a * (toFiniteNumber(opacity) ?? 1), 0, 1, 1);
  if (alpha < 0.9999) {
    return `rgba(${channels.r}, ${channels.g}, ${channels.b}, ${roundTo(alpha)})`;
  }
  return `#${[channels.r, channels.g, channels.b]
    .map((value) => value.toString(16).padStart(2, "0"))
    .join("")}`;
};

const isNullish = (value: unknown): boolean => value === null || value === undefined;

/** 读取渐变的控制点，坐标缺失时返回 null。 */
export const gradientPoint = (point: unknown): Point | null => {
  if (!isRecord(point) || isNullish(point.x) || isNullish(point.y)) return null;
  const x = toFiniteNumber(point.x);
  const y = toFiniteNumber(point.y);
  return x === null || y === null ? null : { x, y };
};

/** 各来源对角度渐变的命名不同。 */
export const isAngularKind = (kind: string): boolean => /angular|conic|sweep/i.test(kind);

/** 图层尺寸，只使用其比例。 */
export interface FillBox {
  width: number;
  height: number;
}

/** 尺寸缺失或为 0 时没有可用比例，按正方形计算。 */
const usableBox = (box: FillBox | undefined): FillBox =>
  box && box.width > 0 && box.height > 0 ? box : { width: 1, height: 1 };

/**
 * 换算出与 `from` 连线垂直于等色线的终点，仍为单位坐标；数据不完整时返回 null。
 *
 * Handles live in the unit square, and equal-color lines run parallel to from-aspect. Once
 * stretched to a non-square layer, from-to is no longer perpendicular to them, while CSS,
 * SwiftUI and Compose all require it. Angles must therefore be measured in real lengths.
 */
export const gradientEndPoint = (
  gradient: { from?: unknown; to?: unknown; aspect?: unknown },
  box?: FillBox,
): Point | null => {
  const { width, height } = usableBox(box);
  const from = gradientPoint(gradient.from);
  const to = gradientPoint(gradient.to);
  const aspect = gradientPoint(gradient.aspect);
  if (!from || !to || !aspect) return null;

  const line = { x: (aspect.x - from.x) * width, y: (aspect.y - from.y) * height };
  const span = { x: (to.x - from.x) * width, y: (to.y - from.y) * height };
  if (Math.abs(span.x * line.y - span.y * line.x) < 1e-10) return null;
  const along = (span.x * line.x + span.y * line.y) / (line.x ** 2 + line.y ** 2);
  return {
    x: from.x + (span.x - along * line.x) / width,
    y: from.y + (span.y - along * line.y) / height,
  };
};

/** 把渐变控制点换算为 CSS 渐变的角度与位置；数据不完整时返回 null，改用 `angle` 字段。 */
const linearGradientGeometry = (
  gradient: JsonObject,
  layerBox?: FillBox,
): GradientGeometry | null => {
  if (gradient.onlyAngle) return null;
  const box = usableBox(layerBox);
  const from = gradientPoint(gradient.from);
  const end = gradientEndPoint(gradient, box);
  if (!from || !end) return null;

  const span = { x: (end.x - from.x) * box.width, y: (end.y - from.y) * box.height };
  const distance = Math.hypot(span.x, span.y);
  const direction = { x: span.x / distance, y: span.y / distance };
  const angle = ((Math.atan2(span.x, -span.y) * 180) / Math.PI + 360) % 360;
  // CSS 渐变线穿过图层中心，长度恰好让 0% 和 100% 落在对角。
  const length = Math.abs(direction.x) * box.width + Math.abs(direction.y) * box.height;
  const offset =
    ((from.x - 0.5) * box.width * direction.x + (from.y - 0.5) * box.height * direction.y) /
      length +
    0.5;
  return { angle: (roundTo(angle, 2) ?? 0) % 360, offset, scale: distance / length };
};

const stopPosition = (stop: unknown): number | null => {
  const record = asRecord(stop);
  return toFiniteNumber(record.position ?? record.offset);
};

/** 按位置排序：月维按添加顺序给出色标，而 CSS 会把位置倒退的色标顶到前一个的位置。 */
const orderedStops = (gradient: JsonObject): unknown[] => {
  const stops = asArray(gradient.stops ?? gradient.gradientStops ?? gradient.colors);
  return stops.some((stop) => stopPosition(stop) === null)
    ? stops
    : stops.toSorted((a, b) => (stopPosition(a) ?? 0) - (stopPosition(b) ?? 0));
};

/**
 * Figma blends the last stop of an angular gradient back into the first one, while CSS leaves a
 * hard seam. Repeating both ends one turn away makes CSS interpolate across the seam as well.
 */
const closeCircle = (stops: unknown[]): unknown[] => {
  const first = stops[0];
  const last = stops.at(-1);
  const start = stopPosition(first);
  const end = stopPosition(last);
  if (start === null || end === null) return stops;
  return [
    ...(start > 0 ? [{ ...asRecord(last), position: end - 1 }] : []),
    ...stops,
    ...(end < 1 ? [{ ...asRecord(first), position: start + 1 }] : []),
  ];
};

/** 格式化单个渐变色标。 */
const gradientStopToCss = (
  stop: unknown,
  fillOpacity: unknown,
  cssPosition: number | null | undefined,
  byteChannels: boolean,
): string => {
  const record = asRecord(stop);
  const color = colorToCss(
    record.color ?? stop,
    (toFiniteNumber(record.opacity) ?? 1) * (toFiniteNumber(fillOpacity) ?? 1),
    byteChannels,
  );

  // `undefined` 表示按原始比例计算位置。
  let position: number | null;
  if (cssPosition === undefined) {
    const raw = toFiniteNumber(record.position ?? record.offset);
    position = raw === null ? null : raw <= 1 ? raw * 100 : raw;
  } else {
    position = cssPosition;
  }

  return [color, position === null ? null : `${roundTo(position, 2)}%`]
    .filter((part): part is string => part !== null)
    .join(" ");
};

/**
 * Sketch 来源中未标切图的图片填充只剩透明度等字段，没有源文件；已标切图的图层不受影响。
 * 保留占位，提示此处原本是图片。
 */
const isUntypedImage = (fill: JsonObject): boolean =>
  Object.keys(fill).length > 0 &&
  Object.keys(fill).every((key) => key === "opacity" || key === "visible");

/**
 * 单个填充的 CSS 值，不可见或无法识别时返回 null。
 * `box` 为图层尺寸，斜向渐变的角度取决于宽高比；省略时按正方形计算。
 */
export const fillToCss = (fill: unknown, byteChannels = false, box?: FillBox): string | null => {
  if (!isRecord(fill) || fill.visible === false) return null;

  const opacity = fill.opacity ?? 1;
  const gradient = asRecord(fill.gradient ?? fill);
  const stops = orderedStops(gradient);

  if (stops.length > 0) {
    const kind = String(gradient.type ?? fill.gradientType ?? fill.type ?? "").toLowerCase();
    const isRadial = kind.includes("radial");
    const isConic = isAngularKind(kind);
    const prefix = isRadial ? "radial-gradient" : isConic ? "conic-gradient" : "linear-gradient";
    const angle = toFiniteNumber(gradient.angle ?? gradient.degree ?? fill.angle ?? fill.degree);
    const geometry = isRadial || isConic ? null : linearGradientGeometry(gradient, box);

    let head = "";
    if (isConic) {
      const from = gradientPoint(gradient.from);
      const to = gradientPoint(gradient.to);
      if (from && to) {
        // `from` 为圆心，`to` 指向起始方向；CSS 的 0deg 朝上，顺时针增加。
        const start = (Math.atan2(to.x - from.x, from.y - to.y) * 180) / Math.PI;
        head = `from ${roundTo((start + 360) % 360, 2)}deg at ${roundTo(from.x * 100, 2)}% ${roundTo(from.y * 100, 2)}%, `;
      }
    } else if (!isRadial) {
      const cssAngle = geometry?.angle ?? angle;
      if (cssAngle !== null) head = `${roundTo(cssAngle, 2)}deg, `;
    } else {
      const from = gradientPoint(gradient.from);
      if (from) {
        let size = "circle";
        const to = gradientPoint(gradient.to);
        const aspect = gradientPoint(gradient.aspect);
        if (to && aspect) {
          const points = [from, to, aspect];
          const width = Math.max(...points.map((p) => p.x)) - Math.min(...points.map((p) => p.x));
          const height = Math.max(...points.map((p) => p.y)) - Math.min(...points.map((p) => p.y));
          size = `${roundTo(width * 100, 2)}% ${roundTo(height * 100, 2)}%`;
        }
        head = `${size} at ${roundTo(from.x * 100, 2)}% ${roundTo(from.y * 100, 2)}%, `;
      }
    }

    const cssStops = (isConic && fill.gradient ? closeCircle(stops) : stops)
      .map((stop) => {
        const record = asRecord(stop);
        const rawPosition = toFiniteNumber(record.position ?? record.offset);
        // 色标位置是比例，可能超出 [0, 1]。
        let cssPosition: number | null | undefined;
        if (rawPosition === null) cssPosition = null;
        else if (geometry) cssPosition = (rawPosition * geometry.scale + geometry.offset) * 100;
        else if (fill.gradient) cssPosition = rawPosition * 100;
        else cssPosition = undefined;
        return gradientStopToCss(stop, opacity, cssPosition, byteChannels);
      })
      .filter((part): part is string => part !== "");

    return `${prefix}(${head}${cssStops.join(", ")})`;
  }

  if (fill.type === "color" || fill.color) {
    return colorToCss(fill.color ?? fill, opacity, byteChannels);
  }

  if (fill.type === "image" || fill.imageHash || fill.hash || isUntypedImage(fill)) {
    return `image:${stringify(fill.imageHash ?? fill.hash ?? fill.id, "unknown")}`;
  }
  return null;
};

/** 填充的结构化描述。 */
export const normalizeFillDetail = (
  fill: unknown,
  byteChannels = false,
  box?: FillBox,
): FillStyle => {
  const record = asRecord(fill);
  const gradient = asRecord(record.gradient ?? record);
  const stops = orderedStops(gradient);

  if (stops.length > 0) {
    return {
      type: stringify(gradient.type ?? record.type, "gradient"),
      opacity: roundTo(record.opacity ?? 1) ?? 1,
      css: fillToCss(fill, byteChannels, box),
      gradient: {
        type: stringify(gradient.type ?? record.gradientType, "linear"),
        stops: stops.map((stop) => {
          const entry = asRecord(stop);
          const color = colorToCss(
            entry.color ?? stop,
            (toFiniteNumber(entry.opacity) ?? 1) * (toFiniteNumber(record.opacity) ?? 1),
            byteChannels,
          );
          return { color, position: roundTo(entry.position ?? entry.offset) };
        }),
        from: gradientPoint(gradient.from),
        to: gradientPoint(gradient.to),
        aspect: gradientPoint(gradient.aspect),
        angle: roundTo(gradient.angle ?? gradient.degree),
        onlyAngle: typeof gradient.onlyAngle === "boolean" ? gradient.onlyAngle : null,
      },
    };
  }

  if (record.type === "image" || record.imageHash || record.hash || isUntypedImage(record)) {
    return {
      type: "image",
      opacity: roundTo(record.opacity ?? 1) ?? 1,
      css: fillToCss(fill, byteChannels, box),
      imageHash: stringify(record.imageHash ?? record.hash ?? record.id, "") || null,
    };
  }

  return {
    type: stringify(record.type, "color"),
    opacity: roundTo(record.opacity ?? 1) ?? 1,
    css: fillToCss(fill, byteChannels, box),
  };
};
