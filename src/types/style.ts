import { DEFAULT_RPX_BASE_WIDTH, type PLATFORMS } from "../constants";
import type { JsonObject } from "./moonvy";

/** 目标平台。 */
export type Platform = (typeof PLATFORMS)[number];

/** 输出长度的单位：web 为 px / rpx，Android 为 dp，iOS 为 pt。 */
export type CssUnit = "px" | "rpx" | "dp" | "pt";

/** 单位配置。 */
export interface UnitConfig {
  /** `auto`：宽度不超过 `rpxBaseWidth` 的画板使用 rpx。 */
  cssUnit: "auto" | "px" | "rpx";
  rpxBaseWidth: number;
  /** 固定换算系数；为 `null` 时按画板宽度推算。 */
  rpxScale: number | null;
  /** 默认 `web`；`android`、`ios` 忽略上面的 CSS 单位配置。 */
  platform?: Platform;
  /** 设计稿倍率（2 表示 750 宽对应 375pt）；为空时读取设计稿元数据。 */
  designRatio?: number | null;
}

export type UnitStrategy =
  | "auto-from-artboard-width"
  | "configured"
  /** 来自设计稿元数据。 */
  | "design-ratio"
  /** 设计稿未提供倍率，按 1x 处理。 */
  | "assumed-1x";

/** 源像素坐标下的矩形。 */
export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** 归一化坐标点，0..1 对应节点范围。 */
export interface Point {
  x: number;
  y: number;
}

/** px 与 CSS 长度的换算关系。 */
export interface DesignUnits {
  sourceUnit: "px";
  cssUnit: CssUnit;
  /** 源长度乘以该系数得到 CSS 长度。 */
  scale: number;
  /** 换算说明，如 `1px = 2rpx`。 */
  relation: string;
  strategy: UnitStrategy;
  /** 所在画板的宽度（px）。 */
  artboardWidth: number | null;
  rpxBaseWidth: number | null;
}

/** 节点相对父图层的位置与尺寸。 */
export interface LayoutMetrics extends Rect {
  /** 距父图层左边、上边的距离。 */
  relativeX: number;
  relativeY: number;
  /** 距父图层右边、下边的距离。 */
  right: number | null;
  bottom: number | null;
  /** `relativeX/Y` 所用的坐标系。 */
  coordinateSpace: "canvas" | "parent";
  unit: "px";
}

export interface GradientStopStyle {
  color: string | null;
  position: number | null;
}

export interface GradientStyle {
  type: string;
  stops: GradientStopStyle[];
  from: Point | null;
  to: Point | null;
  aspect: Point | null;
  angle: number | null;
  onlyAngle: boolean | null;
}

export interface FillStyle {
  type: string;
  opacity: number;
  /** CSS 值：颜色、渐变，或图片占位 `image:<hash>`。 */
  css: string | null;
  gradient?: GradientStyle;
  imageHash?: string | null;
}

export interface BorderStyle {
  color: string | null;
  /** 描边宽度（px）。 */
  width: number | null;
  unit: "px";
  cssWidth: number | null;
  cssUnit: CssUnit;
  position: string | null;
  style: string | null;
  /** 虚线的线段与间隔长度（源 px），交替排列；实线省略。 */
  dash?: number[];
  /** 线端形状，如 `round`；平头时省略。 */
  cap?: string;
  /** `color` 为渐变时的结构化描述。 */
  gradient?: GradientStyle;
  /** 简写，如 `1px solid #1677ff`；渐变和图片描边无法用简写表达，为 null。 */
  css: string | null;
}

export interface EffectStyle {
  type: string;
  kind: "shadow" | "background-blur" | "layer-blur" | "unverified-blur" | "other";
  inset: boolean;
  color: string | null;
  offsetX: number;
  offsetY: number;
  blur: number;
  spread: number;
  unit: "px";
  cssUnit: CssUnit;
  cssScale: number;
  /** CSS 值，如 `0px 4px 12px 0px rgba(0, 0, 0, 0.08)`。 */
  css: string;
}

export type TextTransform = "uppercase" | "lowercase" | "capitalize";

export interface TypographyStyle {
  text: string | null;
  fontFamily: string | null;
  fontStyle: string | null;
  fontSize: number | null;
  fontWeight: string | number | null;
  lineHeight: number | null;
  lineHeightUnit: string | null;
  letterSpacing: number | null;
  textAlign: string | null;
  textDecoration: string | null;
  /** 设计稿设置的大小写转换；`text` 是转换前的文字，各段不同时标在 `segments` 上。 */
  textTransform?: TextTransform;
  /** 为 false 时 `textDecoration` 不可信，不写入样式，需对照截图确认。 */
  decorationVerified: boolean;
  postScriptName: string | null;
  /** `color` 为渐变时的结构化描述。 */
  gradient?: GradientStyle;
  /** 设计稿中只占一行；换用其他字体时也不应折行。 */
  singleLine: boolean;
  color: string | null;
  /** 全部文本段（多段富文本），CSS 取首段。 */
  segments?: TypographySegment[];
  /** 段落（以换行符分隔）之间的额外间距（源 px）；只有一段或没有间距时省略。 */
  paragraphSpacing?: number;
  /** 全文都是斜体；只有部分斜体时标在 `segments` 上。 */
  italic?: true;
}

export interface TypographySegment {
  text: string | null;
  fontFamily: string | null;
  fontSize: number | null;
  fontWeight: string | number | null;
  color: string | null;
  /** 行高与字距仅在各段不一致时返回，否则以整段文字的为准。 */
  lineHeight?: number | null;
  lineHeightUnit?: string | null;
  letterSpacing?: number | null;
  /** 仅在各段装饰不一致时，写在带装饰的片段上。 */
  textDecoration?: string;
  /** 仅在各段不一致时返回。 */
  textTransform?: TextTransform;
  italic?: true;
}

/** 节点的完整样式。 */
export interface NodeStyle {
  units: DesignUnits;
  layout: LayoutMetrics;
  /** 可见填充的 CSS 值，按绘制顺序（从底到顶）排列。 */
  fills: string[];
  fillDetails: FillStyle[];
  /** 非文本节点的 CSS 背景，多层时从顶到底。 */
  background: string | null;
  opacity: number;
  borderRadius: number | number[] | null;
  borders: BorderStyle[];
  effects: EffectStyle[];
  typography: TypographyStyle | null;
  /** 关联的设计样式名；未关联或样式无名称时省略。 */
  styleNames?: { fill?: string; text?: string; layer?: string; variable?: string };
  /** 设计稿的原始变换（`rotate`、`flipH`、`flipV`）；单纯的旋转已换算进 CSS，旋转以左上角为中心。 */
  transform?: JsonObject;
  visible: boolean;
  /** CSS `mix-blend-mode` 取值；默认混合时为 null。 */
  blendMode: string | null;
  clipContent: boolean | null;
  /** 该图层是蒙版，裁剪同一父图层中其后的若干个可见图层；0 表示没有可裁剪的图层。 */
  masksNext?: number;
  /** 该蒙版由没有源文件的位图充当，裁剪轮廓可能在图片里。 */
  maskImage?: true;
  /** 轮廓不是矩形且设计数据没有给出，外观不返回，需要 UI 标切图。 */
  irregularShape?: true;
  /** 设计数据没有给出轮廓，可能是矩形，也可能是任意路径，需对照截图。 */
  outlineUnverified?: true;
  /** 可直接使用的 CSS 声明。 */
  css: Record<string, string>;
}

export interface LayerRow extends LayoutMetrics {
  id: string;
  name: string;
  type: string;
  depth: number;
}

export interface FlatLayerIndex {
  nodes: LayerRow[];
  truncated: boolean;
  maxNodes: number;
}

/** 设计稿中的自动布局，长度为源 px。 */
export interface AutoLayout {
  mode: "row" | "column";
  gap: number;
  /** 换行后各行（列）之间的间距。 */
  crossGap?: number;
  /** 上、右、下、左。 */
  padding: [number, number, number, number];
  justify?: "start" | "center" | "end" | "space-between";
  align?: "start" | "center" | "end" | "stretch" | "baseline";
  wrap?: true;
}

/** 随内容伸缩（hug）或填满父图层（fill）；固定尺寸时省略。 */
export interface Sizing {
  width?: "hug" | "fill";
  height?: "hug" | "fill";
}

export interface LayerTreeNode extends LayoutMetrics {
  id: string;
  name: string;
  type: string;
  text?: string;
  /** 已标记为切图，可直接导出。 */
  hasSlice?: true;
  /** 组件实例对应的组件名；属于组件集时为组件集的名称。 */
  component?: string;
  /** 组件实例的变体属性，如 `{ size: "large" }`。 */
  variant?: Record<string, string>;
  /** 设计师设置的自动布局；没有该数据时省略，由坐标推断。 */
  autoLayout?: AutoLayout;
  sizing?: Sizing;
  /** 父图层是自动布局，但该图层单独定位。 */
  floating?: true;
  style?: NodeStyle;
  children?: LayerTreeNode[];
  /** 已有代码组件、因此不展开的实例中的文字。 */
  texts?: string[];
  /** 有子图层未返回时存在（深度、数量限制或切图折叠），值为子图层总数。 */
  childCount?: number;
}

export interface LayerTree {
  tree: LayerTreeNode[];
  nodeCount: number;
  truncated: boolean;
  maxDepth: number;
  maxNodes: number;
}

export interface LineHeightDetail {
  value: number | null;
  unit: string | null;
  css: string | null;
}

/** 设计稿中带名称的共享样式。 */
export interface NamedStyle {
  kind: "fill" | "text" | "layer" | "variable";
  name: string;
  css: Record<string, string>;
  count: number;
}

/** 设计变量在各模式（如浅色、深色）下的取值。 */
export interface DesignVariable {
  name: string;
  /** 以模式名为键；引用的变量缺失时为 null。 */
  modes: Record<string, string | number | boolean | null>;
}

/** 设计稿用到的一种字体文件；字族相同而字重不同时需要不同的文件。 */
export interface FontUsage {
  fontFamily: string;
  fontWeight: string | number | null;
  italic?: true;
  /** 设计数据给出时才有。 */
  postScriptName?: string;
  /** 使用该字体的文字段数。 */
  count: number;
  /** 只出现在切图里：导出图片时不需要该字体，改用代码绘制文字时才需要。 */
  sliceOnly?: true;
}

/** 遍历范围内汇总出的设计 Token。 */
export interface DesignTokens {
  units: DesignUnits;
  /** 可对应到项目主题变量的样式名。 */
  namedStyles: NamedStyle[];
  /** 图层实际使用的设计变量；没有时省略。 */
  variables?: (DesignVariable & { count: number })[];
  colorCounts: { value: string; count: number }[];
  fontSizeCounts: { value: number; count: number }[];
  spacingCounts: { value: number; count: number }[];
  colors: string[];
  gradients: string[];
  /** 需要随项目打包的字体，不含系统状态栏。 */
  fonts: FontUsage[];
  fontFamilies: string[];
  fontSizes: number[];
  fontWeights: string[];
  /** 仅含数值的行高列表，优先使用 `lineHeightDetails`。 */
  lineHeights: number[];
  lineHeightDetails: LineHeightDetail[];
  letterSpacings: number[];
  radii: number[];
  spacing: number[];
  shadows: EffectStyle[];
}

export interface DesignFrameMeta extends Rect {
  id: string;
  name: string;
  childCount: number;
}

export interface DesignMeta {
  id: string;
  title: string;
  genomeVersion: string | number | null;
  frameCount: number;
  frames: DesignFrameMeta[];
  units: DesignUnits;
  /** 设计稿倍率，如 2 表示 @2x。 */
  designRatio: number | null;
  /** 设计师上传时选择的平台，不一定是实际开发平台。 */
  designPlatform: string | null;
  preview: string | null;
  updatedAt: string | number | null;
  version: {
    id: string | null;
    number: number | null;
    count: number | null;
  };
}

/** 遍历范围。 */
export interface ScopeOptions {
  frameId?: string | null;
  /** 任意图层 ID，只遍历该子树；优先于 `frameId`。 */
  nodeId?: string | null;
}

/** 图层遍历的公共选项。 */
export interface TraversalOptions extends ScopeOptions {
  includeHidden?: boolean;
  maxNodes?: number;
}

export interface TreeOptions extends TraversalOptions {
  withStyle?: boolean;
  maxDepth?: number;
  /** 不展开系统状态栏和切图内部的图形；含文字或嵌套切图的切图除外。 */
  collapseSlices?: boolean;
}

export const DEFAULT_UNIT_CONFIG: UnitConfig = {
  cssUnit: "auto",
  rpxBaseWidth: DEFAULT_RPX_BASE_WIDTH,
  rpxScale: null,
};
