import type { JsonObject } from "../../types/moonvy";
import type {
  LayerTree,
  LayerTreeNode,
  NodeStyle,
  Sizing,
  TypographySegment,
} from "../../types/style";
import {
  FLOW_TOLERANCE,
  inferContainerFlow,
  nativeFlow,
  type ContainerFlow,
  type Flow,
} from "./flow";
import { lineHeightOf, toNativeLength, toNativeStyle } from "./native";
import { decorationToCss, isStrokedLine, lineHeightToCss } from "./style";
import { cssLength } from "./units";

/** 富文本片段，字号已换算为输出单位。 */
export interface CompactSegment {
  text: string | null;
  fontFamily: string | null;
  fontSize: string | number | null;
  fontWeight: string | number | null;
  color: string | null;
  /** 仅在各段不一致时返回。 */
  lineHeight?: Length;
  letterSpacing?: Length;
  textDecoration?: string;
  italic?: true;
}

type Length = string | number;

/** CSS 的 `border` / `outline` 无法还原的描边：虚线，或本身就是一条线的图层。 */
export interface CompactStroke {
  color: string | null;
  width: Length;
  position: string | null;
  /** 图层是一条直线，而不是带描边的方框。 */
  line?: true;
  dash?: Length[];
  cap?: string;
}

/** 行列布局，长度已换算为输出单位。 */
export interface CompactLayout {
  /** 设计师设置的自动布局；省略时由坐标推断。 */
  source?: "design";
  mode: Flow["mode"];
  /** 间距一致时为单值，否则用 `gaps` 逐个列出；只有一项时都省略。 */
  gap?: Length;
  gaps?: Length[];
  align?: Flow["align"];
  justify?: ContainerFlow["justify"];
  wrap?: true;
  crossGap?: Length;
  /** 上、右、下、左。 */
  padding?: Length[];
  /** 视觉顺序：数字为 `children` 下标，对象为需要自行添加的分组容器。 */
  items: (number | CompactLayout)[];
}

/** 精简后的图层节点，只保留实现界面所需的信息。 */
export interface CompactNode {
  id: string;
  name: string;
  type: string;
  text?: string;
  hidden?: true;
  /** 仅 web：CSS 声明，`left` / `top` 相对父图层。 */
  css?: Record<string, string>;
  /** 仅 android / ios：相对父图层的位置与尺寸。 */
  frame?: { x: number; y: number; width: number; height: number };
  /** 仅 android / ios：外观，结构见 `NativeStyle`。 */
  style?: object;
  /** 指向 `sharedStyles` 的键，需与 `css` 或 `style` 合并。 */
  styleRef?: string;
  /** 设计稿中的样式名，如 `Brand/Primary`。 */
  styleNames?: { fill?: string; text?: string; layer?: string; variable?: string };
  /** 设计数据标注但不可信的文字装饰，需对照截图确认。 */
  unverifiedDecoration?: string;
  /** 设计数据标注但不可信的图层模糊半径，需对照截图确认。 */
  unverifiedBlur?: Length;
  /** 仅 web：无法写进 `css` 的文字描边：文字填充或描边本身是渐变。 */
  textStroke?: string;
  /** 仅在子图层明确构成行或列时返回。 */
  layout?: CompactLayout;
  sizing?: Sizing;
  hasSlice?: true;
  /** 切图图片已包含的图层透明度，因此不写进 `css` / `style`；只有改用代码绘制时才需要应用。 */
  sliceOpacity?: number;
  component?: string;
  variant?: Record<string, string>;
  /** 已有代码组件、因此不展开的实例中的文字。 */
  texts?: string[];
  /** 原始变换；已换算进 `css` 时省略，避免重复应用。 */
  transform?: JsonObject;
  /** 图片填充占位，无法用样式表达。 */
  images?: string[];
  /** 仅多段富文本返回，单段信息已在样式中。 */
  segments?: CompactSegment[];
  /** 段落之间的额外间距，已换算为输出单位；CSS 没有对应属性。 */
  paragraphSpacing?: Length;
  /** 蒙版：裁剪其后若干个可见的同级图层。 */
  masksNext?: number;
  /** 蒙版是没有源文件的位图，裁剪轮廓可能在图片里。 */
  maskImage?: true;
  /** 轮廓未知的路径，外观不返回，需要 UI 标切图。 */
  irregularShape?: true;
  /** 轮廓未知，可能不是矩形，需对照截图。 */
  outlineUnverified?: true;
  /** 仅 web；原生平台见 `style.borders`。 */
  stroke?: CompactStroke;
  relativeX?: number;
  relativeY?: number;
  width?: number;
  height?: number;
  childCount?: number;
  children?: CompactNode[];
}

export interface CompactTree extends Omit<LayerTree, "tree"> {
  /** 设计稿像素与输出单位的换算，如 `1px = 0.5dp`。 */
  units?: string;
  /** 被两个及以上节点使用的外观。 */
  sharedStyles: Record<string, object>;
  tree: CompactNode[];
}

/** 每个节点各不相同的声明，留在节点上，避免相同外观因位置不同而无法复用。 */
const GEOMETRY_KEYS = new Set(["width", "height", "left", "top"]);

const isNative = (style: NodeStyle): boolean =>
  style.units.cssUnit === "dp" || style.units.cssUnit === "pt";

/** 除位置和尺寸外的外观。`position` 对所有节点都是 absolute，由使用说明统一交代。 */
const visualOf = (style: NodeStyle, hasSlice: boolean): object => {
  const visual = isNative(style) ? toNativeStyle(style) : style.css;
  return Object.fromEntries(
    Object.entries(visual).filter(
      ([key]) => !GEOMETRY_KEYS.has(key) && key !== "position" && !(hasSlice && key === "opacity"),
    ),
  );
};

const geometryOf = (style: NodeStyle): Pick<CompactNode, "css" | "frame"> => {
  if (!isNative(style)) {
    return {
      css: Object.fromEntries(Object.entries(style.css).filter(([key]) => GEOMETRY_KEYS.has(key))),
    };
  }
  const { layout, units } = style;
  const length = (value: number): number => toNativeLength(value, units.scale) ?? 0;
  return {
    frame: {
      x: length(layout.relativeX),
      y: length(layout.relativeY),
      width: length(layout.width),
      height: length(layout.height),
    },
  };
};

const outputLength = (value: number, style: NodeStyle): Length =>
  (isNative(style) ? toNativeLength(value, style.units.scale) : cssLength(value, style.units)) ?? 0;

const layoutOf = (flow: ContainerFlow | Flow, style: NodeStyle): CompactLayout => {
  const length = (value: number): Length => outputLength(value, style);
  const { mode, gaps, align, items } = flow;
  const even = Math.max(...gaps) - Math.min(...gaps) <= FLOW_TOLERANCE;
  const average = gaps.reduce((total, gap) => total + gap, 0) / gaps.length;
  return {
    ...("fromDesign" in flow ? { source: "design" as const } : {}),
    mode,
    ...(gaps.length === 0 ? {} : even ? { gap: length(average) } : { gaps: gaps.map(length) }),
    ...(align ? { align } : {}),
    ...("justify" in flow && flow.justify ? { justify: flow.justify } : {}),
    ...("wrap" in flow ? { wrap: true as const } : {}),
    ...("crossGap" in flow && flow.crossGap !== undefined
      ? { crossGap: length(flow.crossGap) }
      : {}),
    ...("padding" in flow && flow.padding ? { padding: flow.padding.map(length) } : {}),
    items: items.map((item) => (typeof item === "number" ? item : layoutOf(item, style))),
  };
};

const strokeOf = (style: NodeStyle): CompactStroke | null => {
  const [border] = style.borders;
  if (!border?.width || isNative(style) || style.typography) return null;
  const line = isStrokedLine(style, border);
  if (!line && !border.dash) return null;
  return {
    color: border.color,
    width: outputLength(border.width, style),
    position: border.position,
    ...(line ? { line: true as const } : {}),
    ...(border.dash ? { dash: border.dash.map((value) => outputLength(value, style)) } : {}),
    ...(border.cap ? { cap: border.cap } : {}),
  };
};

const segmentLineHeight = (segment: TypographySegment, style: NodeStyle): Length | null => {
  const { lineHeight = null, lineHeightUnit = null, fontSize } = segment;
  const text = { lineHeight, lineHeightUnit, fontSize };
  return isNative(style)
    ? toNativeLength(lineHeightOf(text), style.units.scale)
    : (lineHeightToCss(text, style.units) ?? null);
};

const segmentsOf = (style: NodeStyle): CompactSegment[] =>
  (style.typography?.segments ?? []).map((segment) => {
    const { lineHeight: _, lineHeightUnit, letterSpacing, textDecoration, ...rest } = segment;
    const lineHeight = segmentLineHeight(segment, style);
    return {
      ...rest,
      fontSize: isNative(style)
        ? toNativeLength(segment.fontSize, style.units.scale)
        : cssLength(segment.fontSize, style.units),
      ...(lineHeightUnit !== undefined && lineHeight !== null ? { lineHeight } : {}),
      ...(typeof letterSpacing === "number"
        ? { letterSpacing: outputLength(letterSpacing, style) }
        : {}),
      ...(textDecoration
        ? {
            textDecoration: isNative(style) ? textDecoration : decorationToCss(textDecoration),
          }
        : {}),
    };
  });

/** 把完整图层树压缩为适合模型阅读的形式，并提取重复样式。 */
export const compactTree = ({ tree, ...summary }: LayerTree): CompactTree => {
  const visuals = new Map<LayerTreeNode, { visual: object; key: string }>();
  const uses = new Map<string, number>();
  const collect = (node: LayerTreeNode): void => {
    if (node.style) {
      const visual = visualOf(node.style, node.hasSlice === true);
      const key = JSON.stringify(visual);
      visuals.set(node, { visual, key });
      uses.set(key, (uses.get(key) ?? 0) + 1);
    }
    node.children?.forEach(collect);
  };
  tree.forEach(collect);

  const sharedStyles: CompactTree["sharedStyles"] = {};
  const refs = new Map<string, string>();

  const applyStyle = (output: CompactNode, node: LayerTreeNode, style: NodeStyle): void => {
    const geometry = geometryOf(style);
    Object.assign(output, geometry);
    const { visual, key } = visuals.get(node) ?? { visual: {}, key: "{}" };
    if (Object.keys(visual).length > 0) {
      if ((uses.get(key) ?? 0) > 1) {
        let ref = refs.get(key);
        if (!ref) {
          ref = `s${refs.size + 1}`;
          refs.set(key, ref);
          sharedStyles[ref] = visual;
        }
        output.styleRef = ref;
      } else if (geometry.css) {
        output.css = { ...geometry.css, ...visual };
      } else {
        output.style = visual;
      }
    }
    if (node.hasSlice && style.opacity !== 1) output.sliceOpacity = style.opacity;
    if (!style.visible) output.hidden = true;
    if (style.styleNames) output.styleNames = style.styleNames;
    if (style.transform && (isNative(style) || !style.css.transform))
      output.transform = style.transform;
    const { textDecoration, decorationVerified } = style.typography ?? {};
    if (decorationVerified === false && textDecoration && textDecoration !== "none") {
      output.unverifiedDecoration = textDecoration;
    }
    const blur = style.effects.find((effect) => effect.kind === "unverified-blur");
    if (blur?.blur) output.unverifiedBlur = outputLength(blur.blur, style);
    const [stroke] = style.borders;
    // Any outline styleToCss had to drop must surface here: `stroke.css` is null for gradients.
    if (
      !isNative(style) &&
      style.typography &&
      stroke?.color &&
      stroke.cssWidth &&
      !style.css.WebkitTextStroke
    ) {
      const { cssWidth, cssUnit, color, position } = stroke;
      output.textStroke = `${cssWidth}${cssUnit} ${stroke.style ?? "solid"} ${color} ${position ?? "center"}`;
    }
    const images = style.fills.filter((fill) => fill.startsWith("image:"));
    if (images.length > 0) output.images = images;
    const segments = segmentsOf(style);
    if (segments.length > 1) output.segments = segments;
    const { paragraphSpacing } = style.typography ?? {};
    if (paragraphSpacing) output.paragraphSpacing = outputLength(paragraphSpacing, style);
    if (style.masksNext !== undefined) output.masksNext = style.masksNext;
    if (style.maskImage) output.maskImage = true;
    if (style.irregularShape) output.irregularShape = true;
    if (style.outlineUnverified) output.outlineUnverified = true;
    const dashedOrLine = strokeOf(style);
    if (dashedOrLine) output.stroke = dashedOrLine;
  };

  const convert = (node: LayerTreeNode): CompactNode => {
    const output: CompactNode = { id: node.id, name: node.name, type: node.type };
    if (node.text) output.text = node.text;
    if (node.hasSlice) output.hasSlice = true;
    if (node.component) output.component = node.component;
    if (node.variant) output.variant = node.variant;
    if (node.texts) output.texts = node.texts;

    if (node.style) {
      applyStyle(output, node, node.style);
      const flow = nativeFlow(node) ?? inferContainerFlow(node);
      if (node.sizing) output.sizing = node.sizing;
      if (flow) output.layout = layoutOf(flow, node.style);
    } else {
      output.relativeX = node.relativeX;
      output.relativeY = node.relativeY;
      output.width = node.width;
      output.height = node.height;
    }

    if (node.childCount !== undefined) output.childCount = node.childCount;
    if (node.children) output.children = node.children.map(convert);
    return output;
  };

  const compacted = tree.map(convert);
  const units = tree[0]?.style?.units.relation;
  return { ...summary, ...(units ? { units } : {}), sharedStyles, tree: compacted };
};
