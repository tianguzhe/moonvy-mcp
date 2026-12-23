import { DEFAULT_RPX_BASE_WIDTH } from "../constants";
import type { JsonObject } from "./moonvy";

/** 生成的 CSS 单位。 */
export type CssUnit = "px" | "rpx";

/** 单位配置。 */
export interface UnitConfig {
  /** `auto`：宽度不超过 `rpxBaseWidth` 的画板使用 rpx。 */
  cssUnit: "auto" | CssUnit;
  rpxBaseWidth: number;
  /** 固定换算系数；为 `null` 时按画板宽度推算。 */
  rpxScale: number | null;
}

export type UnitStrategy = "auto-from-artboard-width" | "configured";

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
  /** 简写，如 `1px solid #1677ff`。 */
  css: string | null;
}

export interface EffectStyle {
  type: string;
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
  color: string | null;
  /** 全部文本段（多段富文本），CSS 取首段。 */
  segments?: TypographySegment[];
}

export interface TypographySegment {
  text: string | null;
  fontFamily: string | null;
  fontSize: number | null;
  fontWeight: string | number | null;
  color: string | null;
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
  styleNames?: { fill?: string; text?: string; layer?: string };
  /** 设计稿的原始变换（`rotate`、`flipH`、`flipV`），未换算进 CSS。 */
  transform?: JsonObject;
  visible: boolean;
  clipContent: boolean | null;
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

export interface LayerTreeNode extends LayoutMetrics {
  id: string;
  name: string;
  type: string;
  text?: string;
  /** 已标记为切图，可直接导出。 */
  hasSlice?: true;
  /** 组件实例对应的组件名。 */
  component?: string;
  style?: NodeStyle;
  children?: LayerTreeNode[];
  /** 子树被截断时存在，值为子节点数量。 */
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
  kind: "fill" | "text" | "layer";
  name: string;
  css: Record<string, string>;
  count: number;
}

/** 遍历范围内汇总出的设计 Token。 */
export interface DesignTokens {
  units: DesignUnits;
  /** 可对应到项目主题变量的样式名。 */
  namedStyles: NamedStyle[];
  colorCounts: { value: string; count: number }[];
  fontSizeCounts: { value: number; count: number }[];
  spacingCounts: { value: number; count: number }[];
  colors: string[];
  gradients: string[];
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
}

export const DEFAULT_UNIT_CONFIG: UnitConfig = {
  cssUnit: "auto",
  rpxBaseWidth: DEFAULT_RPX_BASE_WIDTH,
  rpxScale: null,
};
