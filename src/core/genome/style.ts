import type { Genome, GenomeNode } from "../../types/moonvy";
import type {
  BorderStyle,
  DesignUnits,
  EffectStyle,
  NodeStyle,
  TextTransform,
  TypographyStyle,
} from "../../types/style";
import { roundTo } from "../../utils/number";
import {
  asArray,
  asRecord,
  childrenOf,
  getString,
  isRecord,
  records,
  stringify,
} from "../../utils/record";
import { colorToCss, fillToCss, normalizeFillDetail } from "./fill";
import { getRect, relativeMetrics } from "./layout";
import { cssLength, cssNumber } from "./units";
import { boundColorName } from "./variables";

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

/** 月维的删除线写作 `strikethrough`，不是合法的 CSS 取值，浏览器会忽略整条声明。 */
export const decorationToCss = (decoration: string): string =>
  decoration === "strikethrough" ? "line-through" : decoration;

/** 行高转为 CSS；百分比行高是比例，不参与 px/rpx 换算。 */
export const lineHeightToCss = (
  text: Pick<TypographyStyle, "lineHeight" | "lineHeightUnit">,
  units: DesignUnits,
): string | undefined => {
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

/** 名称本身以字重结尾的独立字族，不能拆分。 */
const WEIGHT_NAMED_FAMILIES = new Set(["arial black"]);

/**
 * 读取字族。Sketch 会把字重写进字族（`Alegreya Sans Light`），而项目通常按 `Alegreya Sans`
 * 加字重注册，名称对不上就会退回默认字体。仅当 PostScript 名（`AlegreyaSans-Light`）
 * 证明末尾确实是字重时才去掉。
 */
const readFontFamily = (segment: GenomeNode): string | null => {
  const fontName = asRecord(segment.fontName);
  const family = getString(fontName.family) ?? getString(segment.fontFamily);
  const [base, weight] = (getString(fontName.postscriptName) ?? "").split("-");
  if (!family || !base || !weight || WEIGHT_NAMED_FAMILIES.has(family.toLowerCase())) return family;
  if (!FONT_WEIGHT_NAMES.some(([pattern]) => pattern.test(weight))) return family;
  const squash = (name: string): string => name.replace(/\s+/g, "").toLowerCase();
  if (squash(family) !== squash(base + weight)) return family;
  const words = family.split(/\s+/);
  const length = words.findIndex(
    (_, index) => squash(words.slice(0, index + 1).join("")) === squash(base),
  );
  return length === -1 ? family : words.slice(0, length + 1).join(" ");
};

/** 是否斜体；与字重一样只写在字体样式名里，如 `Bold Italic`。 */
const isItalic = (segment: GenomeNode): boolean => {
  const { style, postscriptName } = asRecord(segment.fontName);
  return [style, postscriptName].some((name) => /italic|oblique/i.test(getString(name) ?? ""));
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

/** 行数更多时无法区分：20 行 28px 与 19 行 29.5px 的总高相同。 */
const MAX_MEASURED_LINES = 14;

/**
 * Sketch 来源给出的行高包含字体的行间隙（Poppins 为字号的 1.5 倍），画面却不含（1.4 倍），
 * 多行文字会越往下偏得越多。真实行距只能由图层高度推出：返回应替换的行高及其真实值。
 *
 * Only returns a value the box proves: a taller box may simply have spare room, and an explicit line
 * height divides the box exactly, so both keep the reported value.
 */
const measureLineHeight = (
  node: GenomeNode,
  text: string | null,
): { reported: number; actual: number } | null => {
  const textbox = asRecord(node.textbox);
  const segments = records(textbox.segments);
  const heights = segments.map((item) => normalizeLineHeight(item.lineHeight));
  if (!text || heights.some(({ value, unit }) => !value || unit !== "px")) return null;
  const reported = Math.max(...heights.map(({ value }) => value ?? 0));
  const breaks = text.trim().split("\n").length - 1;
  const height = getRect(node).height - breaks * (roundTo(textbox.spacing) ?? 0);
  // 减去少量余量，避免高度的小数误差多算一行。
  const lines = Math.ceil(height / reported - 0.05);
  if (lines < 1 || lines > MAX_MEASURED_LINES) return null;
  // 各行字号不同时没有统一的行距。
  if (lines > 1 && new Set(segments.map((item) => item.fontSize)).size > 1) return null;
  const actual = roundTo(height / lines) ?? reported;
  return actual < reported - 0.5 && actual >= reported * 0.9 ? { reported, actual } : null;
};

/** 填充从底到顶排列，最后一个可见的填充决定最终颜色。 */
const topVisibleFill = (fills: readonly unknown[]): unknown =>
  fills.findLast((fill) => isRecord(fill) && fill.visible !== false);

const readLetterSpacing = (segment: GenomeNode): number | null =>
  roundTo(asRecord(segment.letterSpacing).value ?? segment.letterSpacing);

const TEXT_CASES: readonly [RegExp, TextTransform][] = [
  [/^upper/i, "uppercase"],
  [/^lower/i, "lowercase"],
  [/^(title|capital)/i, "capitalize"],
];

const readTextTransform = (segment: GenomeNode): TextTransform | undefined => {
  const value = getString(segment.textCase) ?? "";
  return TEXT_CASES.find(([pattern]) => pattern.test(value))?.[1];
};

/** 从首个文本段提取排版信息。 */
const extractTypography = (
  node: GenomeNode,
  genome: Genome,
  byteChannels: boolean,
): TypographyStyle | null => {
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
  const fontName = asRecord(source.fontName);
  const text =
    getString(textbox.text) ?? getString(node.characters) ?? getString(node.text) ?? null;

  if (text === null && Object.keys(source).length === 0) return null;

  const fromSketch = asRecord(genome.meta).from === "sketch";
  const measured = fromSketch ? measureLineHeight(node, text) : null;
  const readLineHeight = (raw: unknown): NormalizedLineHeight => {
    const lineHeight = normalizeLineHeight(raw);
    return measured && lineHeight.value === measured.reported
      ? { ...lineHeight, value: measured.actual }
      : lineHeight;
  };
  const lineHeight = readLineHeight(source.lineHeight);

  const decorationVerified = !fromSketch;
  const decorations = records(textbox.segments).map(
    (item) => getString(item.textDecoration) ?? "none",
  );
  // CSS 装饰会作用于整个元素且子元素无法取消，因此各段不一致时只标在片段上。
  const mixedDecoration = decorationVerified && new Set(decorations).size > 1;
  const box = getRect(node);
  const metrics = records(textbox.segments).map((item) => {
    const { value, unit } = readLineHeight(item.lineHeight);
    return {
      lineHeight: value,
      lineHeightUnit: unit,
      letterSpacing: readLetterSpacing(item),
    };
  });
  const mixedMetrics = new Set(metrics.map((item) => JSON.stringify(item))).size > 1;
  const transforms = records(textbox.segments).map(readTextTransform);
  const mixedTransform = new Set(transforms).size > 1;
  const textTransform = mixedTransform ? undefined : readTextTransform(source);
  const segments = asArray(textbox.segments).map((raw, index) => {
    const seg = asRecord(raw);
    const segTransform = mixedTransform ? transforms[index] : undefined;
    const decoration = mixedDecoration ? decorations[index] : undefined;
    const segFills = seg.fills ?? seg.fill;
    const segFill = topVisibleFill(asArray(segFills));
    return {
      text: readSegmentText(seg, text),
      fontFamily: readFontFamily(seg),
      fontSize: roundTo(seg.fontSize),
      fontWeight: readFontWeight(seg),
      color: fillToCss(segFill, byteChannels, box),
      ...(mixedMetrics ? metrics[index] : {}),
      ...(decoration && decoration !== "none" ? { textDecoration: decoration } : {}),
      ...(segTransform ? { textTransform: segTransform } : {}),
      ...(isItalic(seg) ? { italic: true as const } : {}),
    };
  });
  const paragraphSpacing = roundTo(textbox.spacing) ?? 0;
  const topFill = topVisibleFill(fills);
  const gradient = topFill ? normalizeFillDetail(topFill, byteChannels, box).gradient : undefined;
  const pixelHeights = [source, ...records(textbox.segments)].map((item) => {
    const { value, unit } = normalizeLineHeight(item.lineHeight);
    return unit === "px" || unit === null ? value : null;
  });
  return {
    segments,
    text,
    fontFamily: readFontFamily(source),
    fontStyle: getString(fontName.style) ?? getString(source.fontStyle),
    fontSize: roundTo(source.fontSize),
    fontWeight: readFontWeight(source),
    lineHeight: lineHeight.value,
    lineHeightUnit: lineHeight.unit,
    letterSpacing: readLetterSpacing(source),
    textAlign: getString(source.textAlign) ?? getString(textbox.align),
    textDecoration: mixedDecoration ? null : getString(source.textDecoration),
    ...(textTransform ? { textTransform } : {}),
    // Sketch 来源的下划线常与画面不符：可能是删除线，也可能根本没有。
    decorationVerified,
    postScriptName: getString(fontName.postscriptName),
    singleLine: isSingleLine(node, text, pixelHeights),
    color: fillToCss(topFill, byteChannels, box),
    ...(gradient ? { gradient } : {}),
    ...(isItalic(source) && segments.every((item) => item.italic) ? { italic: true as const } : {}),
    ...(paragraphSpacing > 0 && text?.trim().includes("\n") ? { paragraphSpacing } : {}),
  };
};

const isGradient = (value: string): boolean => value.includes("gradient(");
const isImage = (value: string): boolean => value.startsWith("image:");

/** 提取可见描边及其 CSS 简写。 */
const extractBorders = (
  node: GenomeNode,
  units: DesignUnits,
  byteChannels: boolean,
): BorderStyle[] =>
  asArray(node.strokes ?? node.borders).flatMap((stroke) => {
    if (!isRecord(stroke) || stroke.visible === false) return [];
    const strokeFill =
      records(stroke.fills).find((fill) => fill.visible !== false) ?? stroke.fill ?? stroke;
    const width = roundTo(stroke.w ?? stroke.width ?? node.strokeWidth ?? node.borderWidth);
    const { css: color, gradient } = normalizeFillDetail(strokeFill, byteChannels, getRect(node));
    const borderStyle = getString(
      stroke.style ?? (asArray(stroke.dash).length > 0 ? "dashed" : "solid"),
    );
    const cssWidth = cssNumber(width, units);
    const dash = asArray(stroke.dash).flatMap((value) => roundTo(value) ?? []);
    const cap = getString(stroke.cap);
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
        ...(dash.length > 0 ? { dash } : {}),
        ...(cap && cap !== "none" ? { cap } : {}),
        ...(gradient ? { gradient } : {}),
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

/**
 * Sketch 来源的 `filterBlur` 常与画面不符：签到卡片标了 8px 模糊，设计图里却是清晰的。
 * 数据中没有依据可以区分真假，因此不写进样式，只提示对照截图。
 */
const effectKind = (type: string, isFigma: boolean): EffectStyle["kind"] => {
  if (isBackgroundBlur(type)) return "background-blur";
  // 图层模糊，如 `filterBlur`。
  if (/blur$/i.test(type)) return isFigma ? "layer-blur" : "unverified-blur";
  return type.toLowerCase().includes("shadow") ? "shadow" : "other";
};

/** 提取可见的效果。 */
const extractEffects = (
  node: GenomeNode,
  units: DesignUnits,
  byteChannels: boolean,
  isFigma: boolean,
): EffectStyle[] =>
  asArray(node.effects ?? node.shadows).flatMap((effect) => {
    if (!isRecord(effect) || effect.visible === false) return [];
    const offset = asRecord(effect.offset);
    const values = {
      offsetX: roundTo(offset.x ?? effect.offsetX ?? effect.x) ?? 0,
      offsetY: roundTo(offset.y ?? effect.offsetY ?? effect.y) ?? 0,
      blur: roundTo(effect.radius ?? effect.blur) ?? 0,
      spread: roundTo(effect.spread) ?? 0,
    };
    const color = colorToCss(effect.color, effect.opacity ?? 1, byteChannels);
    const lengths = Object.values(values).map((value) => cssLength(value, units) ?? "0");
    const type = stringify(effect.type, "shadow");
    const kind = effectKind(type, isFigma);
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
        css: kind.endsWith("-blur")
          ? // Figma's blur radius is twice the standard deviation that CSS blur() takes.
            `blur(${cssLength(isFigma ? values.blur / 2 : values.blur, units) ?? "0"})`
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

/** CSS `mix-blend-mode` 支持的取值，不含默认的 `normal`。 */
const BLEND_MODES = new Set(
  "multiply screen overlay darken lighten color-dodge color-burn hard-light soft-light difference exclusion hue saturation color luminosity plus-lighter plus-darker".split(
    " ",
  ),
);

/** 读取混合模式，统一为 CSS 写法；默认值和无法识别的取值返回 null。 */
const readBlendMode = (node: GenomeNode): string | null => {
  const mode = stringify(asRecord(node.blend).blendMode ?? node.blendMode)
    .replace(/([a-z])([A-Z])/g, "$1-$2")
    .replace(/[\s_]+/g, "-")
    .toLowerCase();
  return BLEND_MODES.has(mode) ? mode : null;
};

const isMask = (node: GenomeNode): boolean => asRecord(node.blend).isMask === true;

/** 蒙版裁剪的图层：从其后一个图层起，到下一个蒙版或脱离蒙版链的图层为止。 */
const maskedLayers = (node: GenomeNode, parent: GenomeNode | null): GenomeNode[] => {
  const siblings = parent ? childrenOf(parent) : [];
  const following = siblings.slice(siblings.indexOf(node) + 1).filter(isNodeVisible);
  const end = following.findIndex(
    (sibling) => isMask(sibling) || asRecord(sibling.blend).breaksMaskChain === true,
  );
  return end === -1 ? following : following.slice(0, end);
};

/**
 * 轮廓未知的路径：各顶点圆角不同时月维只写 `figma.mixed`，矩形则会给出四个角的数值。
 * 图层名常是“矩形”，不能靠名称判断。已标切图的外观在切图里，不算缺失。
 */
const isIrregular = (node: GenomeNode): boolean =>
  node.subType === "vector" &&
  node.borderRadius === "figma.mixed" &&
  Object.keys(asRecord(node.slices)).length === 0;

/**
 * 填充、描边和效果不会按图层的矩形边界画出来，返回它们会让人画出多余的色块：
 * - `isPureMask`（Figma）只提供裁剪形状；Sketch 的蒙版没有该标记，自身会画出来。
 * - Figma 的 `vector` 是任意路径，已标切图时外观都在切图里；Sketch 的矩形也标为 `vector`，不适用。
 * - 轮廓不规则且没有切图时，按矩形返回等于编造形状。
 */
const isShapeOnly = (genome: Genome, node: GenomeNode): boolean =>
  isIrregular(node) ||
  (isMask(node) && asRecord(node.blend).isPureMask === true) ||
  (asRecord(genome.meta).from === "figma" &&
    node.subType === "vector" &&
    Object.keys(asRecord(node.slices)).length > 0);

/**
 * Figma 的 `vector` 是任意路径，圆角为 0 时星形、火焰与矩形的数据完全相同，只能提示对照截图。
 * 有圆角的多为真矩形；细到 2px 以内时轮廓无关紧要。
 * Sketch 的矩形也标为 `vector`，弯角标签、圆形蒙版与它的数据相同；只提示会画出来或用于裁剪的图层，
 * 并排除盖住整个画板的底色和遮罩，否则提示太多。
 * Figma 的椭圆连 `subType` 都没有，与直角矩形只差图层名；名称可能被改过，因此只提示、不推断圆角。
 */
const ELLIPSE_NAME_RE = /椭圆|\b(oval|ellipse)\b/i;

/**
 * 被裁剪的内容是否超出蒙版或盖住它的角。都没有时，蒙版多半只是与列表行等大的矩形，
 * 裁不到任何东西；全部提示会淹没真正的异形。旋转过的图层无法按矩形判断，视为会被裁剪。
 */
const mayCutContent = (mask: GenomeNode, parent: GenomeNode | null): boolean => {
  const { x, y, width, height } = getRect(mask);
  return maskedLayers(mask, parent).some((layer) => {
    if (asRecord(layer.transform).rotate) return true;
    const rect = getRect(layer);
    const left = rect.x - x;
    const top = rect.y - y;
    const right = width - left - rect.width;
    const bottom = height - top - rect.height;
    const touches = (gap: number): boolean => gap < 1;
    return (
      Math.min(left, top, right, bottom) <= -1 ||
      ((touches(left) || touches(right)) && (touches(top) || touches(bottom)))
    );
  });
};

const isOutlineUnverified = (
  genome: Genome,
  node: GenomeNode,
  parent: GenomeNode | null,
): boolean => {
  const { width, height } = getRect(node);
  const { from } = asRecord(genome.meta);
  const matters = (): boolean =>
    ((isMask(node) && mayCutContent(node, parent)) ||
      [...asArray(node.fills), ...asArray(node.strokes)].some(
        (paint) => isRecord(paint) && paint.visible !== false,
      )) &&
    !records(genome.pages).some((page) => {
      const artboard = getRect(page);
      return width >= artboard.width && height >= artboard.height;
    });
  return (
    (from === "figma" || (from === "sketch" && matters())) &&
    (node.subType === "vector" || ELLIPSE_NAME_RE.test(String(node.name))) &&
    node.borderRadius === 0 &&
    Object.keys(asRecord(node.slices)).length === 0 &&
    Math.min(width, height) > 2
  );
};

/**
 * 由没有源文件的位图充当的蒙版。Figma 的 ALPHA 蒙版按图片的透明度裁剪，VECTOR 蒙版只按图层边界裁剪，
 * 月维不区分两者，因此只标记、不判断轮廓。
 */
const isBitmapMask = (node: GenomeNode): boolean =>
  isMask(node) &&
  asRecord(node.blend).isPureMask === true &&
  Object.keys(asRecord(node.slices)).length === 0 &&
  records(node.fills).some((fill) => fillToCss(fill)?.startsWith("image:"));

/** 计算节点的完整样式，`parent` 为 null 表示画板。 */
export const extractNodeStyle = (
  genome: Genome,
  node: GenomeNode,
  parent: GenomeNode | null,
  units: DesignUnits,
  {
    markBitmaps = false,
    byteChannels = false,
  }: { markBitmaps?: boolean; byteChannels?: boolean } = {},
): NodeStyle => {
  const shapeOnly = isShapeOnly(genome, node);
  const isFigma = asRecord(genome.meta).from === "figma";
  const visibleFills = shapeOnly
    ? []
    : resolveLinkedFills(genome, node).filter((fill) => !isRecord(fill) || fill.visible !== false);
  const fills =
    markBitmaps && !shapeOnly && visibleFills.length === 0 && isUnslicedBitmap(node)
      ? [{ type: "image" }]
      : visibleFills;
  const box = getRect(node);
  const fillValues = fills
    .map((fill) => fillToCss(fill, byteChannels, box))
    .filter((value): value is string => value !== null);
  const fillDetails = fills
    .map((fill) => normalizeFillDetail(fill, byteChannels, box))
    .filter((fill) => fill.css !== null);
  const typography = extractTypography(node, genome, byteChannels);
  const opacity = roundTo(asRecord(node.blend).opacity ?? node.opacity) ?? 1;
  const usableFills = fillValues.filter((v) => !v.startsWith("image:"));
  const background =
    node.type === "text"
      ? null
      : usableFills.length > 0
        ? layeredBackground(usableFills)
        : (fillValues[0] ?? null);
  // 月维写作 `blend.isClip`，且只在裁剪时给出；其余写法用于兼容。
  const clipContent = node.clipContent ?? node.clipsContent ?? asRecord(node.blend).isClip;

  const layerName = getString(asRecord(node.extraData).layerStyleName);
  const fillName = linkedStyleName(genome, "fillStyles", node.fillLink);
  const textName = linkedStyleName(
    genome,
    "textStyles",
    node.textLink ?? asRecord(asArray(asRecord(node.textbox).segments)[0]).textLink,
  );

  const textFills = asRecord(asArray(asRecord(node.textbox).segments)[0]).fills;
  const variableName = boundColorName(
    genome,
    topVisibleFill(node.type === "text" ? asArray(textFills) : fills),
    byteChannels,
  );
  const styleNames = {
    ...(fillName ? { fill: fillName } : {}),
    ...(textName ? { text: textName } : {}),
    ...(layerName ? { layer: layerName } : {}),
    ...(variableName ? { variable: variableName } : {}),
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
    borders: shapeOnly ? [] : extractBorders(node, units, byteChannels),
    effects: shapeOnly ? [] : extractEffects(node, units, byteChannels, isFigma),
    typography,
    ...(Object.keys(styleNames).length > 0 ? { styleNames } : {}),
    ...(Object.keys(transform).length > 0 ? { transform } : {}),
    visible: isNodeVisible(node),
    blendMode: readBlendMode(node),
    clipContent: typeof clipContent === "boolean" ? clipContent : null,
    ...(isMask(node) ? { masksNext: maskedLayers(node, parent).length } : {}),
    ...(isBitmapMask(node) ? { maskImage: true as const } : {}),
    ...(isOutlineUnverified(genome, node, parent) ? { outlineUnverified: true as const } : {}),
    ...(isIrregular(node) ? { irregularShape: true as const } : {}),
    css: {},
  };
  style.css = {
    ...styleToCss(style, { hasChildren: childrenOf(node).length > 0 }),
    ...rotationToCss(node),
  };
  return style;
};

/** 单个描边的声明；居中和外侧描边不占用盒子空间，否则图层会偏移或变大。 */
const strokeToCss = (
  border: BorderStyle,
  units: DesignUnits,
  hasChildren: boolean,
): Record<string, string> => {
  const { css, color, cssWidth, position } = border;
  const outset = position === "outside" ? 1 : position === "center" ? 0.5 : 0;
  if (css) {
    const inside = position === "inside";
    // 绝对定位的子元素从边框内沿算起，容器用 `border` 会使内容整体偏移。
    if (outset === 0 && !(inside && hasChildren)) {
      return { border: css, ...(inside ? { boxSizing: "border-box" } : {}) };
    }
    return {
      outline: css,
      ...(position === "outside"
        ? {}
        : {
            outlineOffset: `${roundTo((cssWidth ?? 0) * (inside ? -1 : -0.5))}${units.cssUnit}`,
          }),
    };
  }
  if (!color || !isGradient(color) || cssWidth === null) return {};
  return {
    border: `${cssWidth}${units.cssUnit} ${border.style ?? "solid"} transparent`,
    borderImage: `${color} 1`,
    ...(position === "inside" || outset > 0 ? { boxSizing: "border-box" } : {}),
    // `outline` 不支持渐变，改为把边框图片向外推。
    ...(outset > 0 ? { borderImageOutset: `${roundTo(cssWidth * outset)}${units.cssUnit}` } : {}),
  };
};

/**
 * 文字描边沿字形绘制。CSS 描边以轮廓居中，外侧描边需加倍宽度并垫在填充之下。
 * 渐变文字的填充来自背景，描边会把它盖住，此时不输出，由 `textStroke` 提示另行叠加。
 * `-webkit-text-stroke` 不接受渐变，渐变描边同样由 `textStroke` 提示。
 */
const textStrokeToCss = (border: BorderStyle, text: TypographyStyle, units: DesignUnits) => {
  const { css, color, cssWidth, position } = border;
  if (!css || cssWidth === null || (text.color && isGradient(text.color))) return {};
  const outside = position === "outside";
  return {
    WebkitTextStroke: `${roundTo(cssWidth * (outside ? 2 : 1))}${units.cssUnit} ${color}`,
    ...(outside ? { paintOrder: "stroke fill" } : {}),
  };
};

/** 直线图层的边界框厚度等于描边宽度且没有填充；给边界框描边会使线条变粗。 */
const isStraightLine = ({ layout, background }: NodeStyle, border: BorderStyle): boolean =>
  !background &&
  border.css !== null &&
  border.style === "solid" &&
  Math.min(layout.width, layout.height) === border.width;

/**
 * 描边比图层的边界框还粗，或同样粗的虚线：图层是一条线，给边界框描边会画成细长的方框。
 * 同样粗的实线可以直接用背景表示，见 `isStraightLine`。
 */
export const isStrokedLine = (style: NodeStyle, border: BorderStyle): boolean => {
  if (style.background || style.typography || border.css === null || !border.width) return false;
  const { width, height } = style.layout;
  const thickness = Math.min(width, height);
  // 线总是比自身粗细更长；尺寸未知（0×0）的图层不能当作线。
  if (Math.max(width, height) <= border.width) return false;
  return thickness < border.width || (thickness === border.width && border.style === "dashed");
};

/** 多层实线描边无法用 `border` 叠加，改用无模糊的阴影圈表示，从顶到底排列。 */
const strokeRings = (borders: readonly BorderStyle[], units: DesignUnits): string[] =>
  borders.toReversed().flatMap(({ color, cssWidth, position }) => {
    const ring = (width: number, inset: boolean): string =>
      `${inset ? "inset " : ""}0 0 0 ${roundTo(width)}${units.cssUnit} ${color}`;
    const width = cssWidth ?? 0;
    if (position === "center") return [ring(width / 2, true), ring(width / 2, false)];
    return [ring(width, position !== "outside")];
  });

/** 把样式转为 CSS 声明。 */
export const styleToCss = (
  style: NodeStyle,
  { hasChildren = false }: { hasChildren?: boolean } = {},
): Record<string, string> => {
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

  if (style.blendMode) css.mixBlendMode = style.blendMode;
  if (style.clipContent) css.overflow = "hidden";

  const [border] = style.borders;
  const text = style.typography;
  const useRings =
    !text &&
    style.borders.length > 1 &&
    style.borders.every((item) => item.css !== null && item.style === "solid");
  if (border && text) Object.assign(css, textStrokeToCss(border, text, units));
  else if (border && isStraightLine(style, border)) css.background = border.color ?? undefined;
  else if (border && !useRings && !isStrokedLine(style, border))
    Object.assign(css, strokeToCss(border, units, hasChildren));

  const shadowEffects = style.effects.filter((effect) => effect.kind === "shadow");
  const dropShadows = text ? [] : shadowEffects.map((effect) => effect.css);
  // 文字阴影没有内阴影和扩散半径。
  const textShadows = text
    ? shadowEffects
        .filter((effect) => !effect.inset)
        .map(({ offsetX, offsetY, blur, color }) =>
          [
            ...[offsetX, offsetY, blur].map((value) => cssLength(value, units) ?? "0"),
            color ?? "rgba(0, 0, 0, 0.2)",
          ].join(" "),
        )
    : [];
  const shadows = [...(useRings ? strokeRings(style.borders, units) : []), ...dropShadows];
  if (shadows.length > 0) css.boxShadow = shadows.join(", ");

  const backdropBlurs = style.effects
    .filter((effect) => effect.kind === "background-blur")
    .map((effect) => effect.css);
  if (backdropBlurs.length > 0) css.backdropFilter = backdropBlurs.join(" ");
  const layerBlurs = style.effects
    .filter((effect) => effect.kind === "layer-blur")
    .map((effect) => effect.css);
  // `text-shadow` 画在渐变文字的背景之上，会盖住渐变。
  const isGradientText = text?.color ? isGradient(text.color) : false;
  if (textShadows.length > 0 && !isGradientText) css.textShadow = textShadows.join(", ");
  const filters = [
    ...(isGradientText ? textShadows.map((shadow) => `drop-shadow(${shadow})`) : []),
    ...layerBlurs,
  ];
  if (filters.length > 0) css.filter = filters.join(" ");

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
    if (text.italic) css.fontStyle = "italic";
    css.lineHeight = lineHeightToCss(text, units);
    css.letterSpacing = cssLength(text.letterSpacing, units) ?? undefined;
    // `nowrap` 和默认值都会合并连续空格、去掉行首空格。
    const keepSpaces = /^ | {2}/.test(text.text ?? "");
    if (text.singleLine) css.whiteSpace = keepSpaces ? "pre" : "nowrap";
    else if (keepSpaces) css.whiteSpace = "pre-wrap";
    if (text.textAlign) css.textAlign = text.textAlign;
    if (text.textTransform) css.textTransform = text.textTransform;
    if (text.decorationVerified && text.textDecoration && text.textDecoration !== "none") {
      css.textDecoration = decorationToCss(text.textDecoration);
    }
  }

  return Object.fromEntries(
    Object.entries(css).filter((entry): entry is [string, string] => entry[1] !== undefined),
  );
};
