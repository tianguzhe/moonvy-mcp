/** 对外导出的编程接口。 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
/** MCP 握手时上报的服务信息；不用带 scope 的包名，避免客户端用它拼名称时出错。 */
export declare const SERVER_NAME = "moonvy-mcp";
export declare const SERVER_VERSION: string;
/** 切图导出支持的格式。 */
declare const SLICE_FORMATS: readonly ["png", "jpeg", "webp", "avif", "jxl", "svg", "pdf"];
/** 切图导出支持的倍率。 */
declare const SLICE_SCALES: readonly [1, 1.5, 2, 3, 4];
/** 目标平台。 */
declare const PLATFORMS: readonly ["web", "android", "ios"];
/** 可下载的资源类型。 */
declare const ASSET_TYPES: readonly ["slice", "snapshot", "image", "file"];
/** 松散 JSON 对象。月维数据没有稳定结构，统一按 unknown 读取并收窄。 */
type JsonObject = Record<string, unknown>;
/** 月维设计数据（Genome）。 */
type Genome = JsonObject;
/** 图层、画板等节点。 */
type GenomeNode = JsonObject;
/** 月维链接中的 ID。 */ interface MoonvyIds {
  projectId: string;
  dirId: string | null;
  fileId: string | null;
  /** 去掉查询串、hash 和凭据的链接。 */
  cleanUrl: string;
}
/** 读取一个设计稿所需的全部数据。 */
interface DesignData {
  ids: MoonvyIds;
  /** `/anynode/get` 返回的文件元数据。 */
  node: JsonObject;
  genome: Genome;
}
/** 项目目录列表项。 */
interface ProjectNode {
  id: string;
  name: string;
  type: string;
  parentId: string | null;
  projectId: string;
  url: string;
  createdAt: string | null;
  updatedAt: string | null;
}
interface ProjectNodeListing {
  nodes: ProjectNode[];
  /** 达到 `limit` 或 `maxApiPages` 上限时为 true。 */
  truncated: boolean;
  apiPages: number;
}
type SliceFormat = (typeof SLICE_FORMATS)[number];
type SliceScale = (typeof SLICE_SCALES)[number];
type AssetType = (typeof ASSET_TYPES)[number];
/** 目标平台。 */
type Platform = (typeof PLATFORMS)[number];
/** 输出长度的单位：web 为 px / rpx，Android 为 dp，iOS 为 pt。 */
type CssUnit = "px" | "rpx" | "dp" | "pt";
/** 单位配置。 */
interface UnitConfig {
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
type UnitStrategy = "auto-from-artboard-width" | "configured" |
/** 来自设计稿元数据。 */
"design-ratio" |
/** 设计稿未提供倍率，按 1x 处理。 */
"assumed-1x";
/** 源像素坐标下的矩形。 */
interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}
/** 归一化坐标点，0..1 对应节点范围。 */
interface Point {
  x: number;
  y: number;
}
/** px 与 CSS 长度的换算关系。 */
interface DesignUnits {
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
interface LayoutMetrics extends Rect {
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
interface GradientStopStyle {
  color: string | null;
  position: number | null;
}
interface GradientStyle {
  type: string;
  stops: GradientStopStyle[];
  from: Point | null;
  to: Point | null;
  aspect: Point | null;
  angle: number | null;
  onlyAngle: boolean | null;
}
interface FillStyle {
  type: string;
  opacity: number;
  /** CSS 值：颜色、渐变，或图片占位 `image:<hash>`。 */
  css: string | null;
  gradient?: GradientStyle;
  imageHash?: string | null;
}
interface BorderStyle {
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
interface EffectStyle {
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
type TextTransform = "uppercase" | "lowercase" | "capitalize";
interface TypographyStyle {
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
interface TypographySegment {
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
interface NodeStyle {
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
  styleNames?: {
    fill?: string;
    text?: string;
    layer?: string;
    variable?: string;
  };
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
interface LayerRow extends LayoutMetrics {
  id: string;
  name: string;
  type: string;
  depth: number;
}
interface FlatLayerIndex {
  nodes: LayerRow[];
  truncated: boolean;
  maxNodes: number;
}
/** 设计稿中的自动布局，长度为源 px。 */
interface AutoLayout {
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
interface Sizing {
  width?: "hug" | "fill";
  height?: "hug" | "fill";
}
interface LayerTreeNode extends LayoutMetrics {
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
interface LayerTree {
  tree: LayerTreeNode[];
  nodeCount: number;
  truncated: boolean;
  maxDepth: number;
  maxNodes: number;
}
interface LineHeightDetail {
  value: number | null;
  unit: string | null;
  css: string | null;
}
/** 设计稿中带名称的共享样式。 */
interface NamedStyle {
  kind: "fill" | "text" | "layer" | "variable";
  name: string;
  css: Record<string, string>;
  count: number;
}
/** 设计变量在各模式（如浅色、深色）下的取值。 */
interface DesignVariable {
  name: string;
  /** 以模式名为键；引用的变量缺失时为 null。 */
  modes: Record<string, string | number | boolean | null>;
}
/** 设计稿用到的一种字体文件；字族相同而字重不同时需要不同的文件。 */
interface FontUsage {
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
interface DesignTokens {
  units: DesignUnits;
  /** 可对应到项目主题变量的样式名。 */
  namedStyles: NamedStyle[];
  /** 图层实际使用的设计变量；没有时省略。 */
  variables?: (DesignVariable & {
    count: number;
  })[];
  colorCounts: {
    value: string;
    count: number;
  }[];
  fontSizeCounts: {
    value: number;
    count: number;
  }[];
  spacingCounts: {
    value: number;
    count: number;
  }[];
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
interface DesignFrameMeta extends Rect {
  id: string;
  name: string;
  childCount: number;
}
interface DesignMeta {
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
interface ScopeOptions {
  frameId?: string | null;
  /** 任意图层 ID，只遍历该子树；优先于 `frameId`。 */
  nodeId?: string | null;
}
/** 图层遍历的公共选项。 */
interface TraversalOptions extends ScopeOptions {
  includeHidden?: boolean;
  maxNodes?: number;
}
interface TreeOptions extends TraversalOptions {
  withStyle?: boolean;
  maxDepth?: number;
  /** 不展开系统状态栏和切图内部的图形；含文字或嵌套切图的切图除外。 */
  collapseSlices?: boolean;
}
/** 环境变量，可注入以便测试。 */
type Environment = Record<string, string | undefined>;
interface MoonvyConfig extends UnitConfig {
  /** 月维访问令牌，未配置时为空字符串。 */
  token: string;
  /** 网页端客户端标识，部分 API 环境会校验。 */
  clientId: string;
  apiBase: string;
  cacheTtlMs: number;
  maxGenomeBytes: number;
  maxGenomeUncompressedBytes: number;
  /** 工具未指定平台时的默认值。 */
  platform: Platform;
  designRatio: number | null;
  /** 是否输出调试日志。 */
  debug: boolean;
}
/** 去掉令牌的 `Bearer ` 前缀和首尾空白。 */
export declare const normalizeToken: (value: unknown) => string;
/** 从环境变量读取配置。非法取值回退为默认值；缺少令牌时不报错，由需要令牌的工具调用报错。 */
export declare const loadConfig: (env?: Environment) => MoonvyConfig;
/** 缓存桶的运行时遥测，不包含缓存内容。 */
interface CacheBucketStats {
  entries: number;
  hits: number;
  misses: number;
  hitRate: number | null;
  inflightDedupes: number;
  requests: number;
  errors: number;
  averageLatencyMs: number | null;
  lastLatencyMs: number | null;
  lastActivityAt: string | null;
}
/** 可注入的 `fetch`，测试时不访问网络。 */
type Fetch = typeof fetch;
interface BytesResponse {
  status: number;
  contentType: string;
  bytes: Uint8Array;
}
interface ListingOptions {
  /** 返回的节点数量上限。 */
  limit?: number;
  /** API 请求次数上限。 */
  maxApiPages?: number;
}
/** 客户端依赖，`fetchImpl` 与 `now` 可注入。 */
interface MoonvyClientDependencies {
  config: MoonvyConfig;
  fetchImpl?: Fetch;
  now?: () => number;
}
/** 月维 API 客户端。 */
interface MoonvyClient {
  /** 校验链接并提取 ID，不需要令牌。 */
  parseUrl: (url: string) => MoonvyIds;
  /** 获取单个节点的完整详情。 */
  fetchNodeFull: (projectId: string, nodeId: string) => Promise<JsonObject>;
  /** 列出项目或目录下的文件夹与文件。 */
  listProjectNodes: (url: string, options?: ListingOptions) => Promise<ProjectNodeListing>;
  /**
   * 加载设计文件的元数据与 genome。genome 会缓存，版本变化时重新下载；
   * `fresh` 为 true 时丢弃该设计稿的缓存，直接重新下载。
   */
  getDesignData: (url: string, options?: {
    fresh?: boolean;
  }) => Promise<DesignData>;
  /** 清空 genome 缓存。 */
  clearCache: () => void;
  /** 返回缓存命中与并发去重统计，不包含设计内容或凭据。 */
  getCacheStats: () => CacheStats;
}
interface CacheStats {
  design: CacheBucketStats;
  listing: CacheBucketStats;
}
/** 解码 genome，依次尝试原文、gzip、deflate。 */
export declare const parseGenome: (bytes: Uint8Array, maxUncompressedBytes?: number) => Genome;
/** 创建月维 API 客户端，genome 按 `cacheTtlMs` 缓存。 */
export declare const createMoonvyClient: ({ config, fetchImpl, now }: MoonvyClientDependencies) => MoonvyClient;
type ServerDependencies = MoonvyClientDependencies;
/** 创建已注册全部工具的 MCP Server，可与任意传输层配合。 */
export declare const createMcpServer: (deps: ServerDependencies) => McpServer;
/** 以 stdio 传输启动服务。 */
export declare const runStdioServer: (deps: ServerDependencies) => Promise<McpServer>;
/**
 * 解析月维链接中的项目、目录和文件 ID，支持以下形式：
 * - `https://moonvy.com/project/:projectId`
 * - `https://moonvy.com/project/:projectId/:dirId`
 * - `https://moonvy.com/project/:projectId/:dirId/:fileId`
 * 链接不合法时抛出 `INVALID_URL`。
 */
export declare const parseMoonvyUrl: (value: string) => MoonvyIds;
/** 拼接项目节点的月维链接。 */
export declare const buildMoonvyUrl: (projectId: string, parentId: string | null, nodeId: string) => string;
type MoonvyErrorCode =
/** 缺少 MOONVY_TOKEN。 */
"AUTH_MISSING" |
/** 月维链接不合法。 */
"INVALID_URL" |
/** 参数不满足业务规则。 */
"VALIDATION" |
/** 月维 API 返回非 2xx 状态码。 */
"API_ERROR" |
/** 下载返回非 2xx 状态码。 */
"HTTP_ERROR" |
/** 节点、画板或资源不存在。 */
"NOT_FOUND" |
/** 数据解码失败。 */
"DECODE_ERROR" |
/** 超出大小或数量上限。 */
"LIMIT_EXCEEDED" |
/** 文件写入失败。 */
"IO_ERROR" |
/** 图片处理组件 sharp 无法加载。 */
"SHARP_UNAVAILABLE";
interface MoonvyErrorOptions extends ErrorOptions {
  /** HTTP 状态码。 */
  readonly status?: number;
}
/** 核心层抛出的业务错误，会原样返回给模型，消息中不得包含凭据。 */
export declare class MoonvyError extends Error {
  readonly code: MoonvyErrorCode;
  readonly status?: number;
  constructor(code: MoonvyErrorCode, message: string, options?: MoonvyErrorOptions);
}
export declare const isMoonvyError: (error: unknown) => error is MoonvyError;
/** 节点及其父图层。 */
interface FoundNode {
  node: GenomeNode;
  parent: GenomeNode | null;
}
/** genome 读取器。 */
interface GenomeReader {
  /** 顶层画板。 */
  readonly pages: readonly GenomeNode[];
  /** 遍历范围内的画板。 */
  pagesInScope: (frameId?: string | null) => GenomeNode[];
  /** `node` 所在画板的单位换算。 */
  unitsFor: (node: GenomeNode | null) => DesignUnits;
  /** 按 ID 查找图层，找不到返回 null。 */
  findNode: (targetId: string) => FoundNode | null;
  /** 供模型阅读的短 ID：UUID 截到在本设计稿内唯一的最短前缀，其他 ID 原样返回。 */
  shortId: (id: string) => string;
  /** 把短 ID 还原为完整 ID，找不到时原样返回。 */
  fullId: (id: string) => string;
  /** 图层不存在时的错误，附带可用画板。 */
  nodeNotFound: (nodeId: string) => MoonvyError;
  /** 图层的完整样式。 */
  extractNodeStyle: (node: GenomeNode, parent?: GenomeNode | null) => NodeStyle;
  /** 扁平图层索引。 */
  flatten: (options?: TraversalOptions) => FlatLayerIndex;
  /** 嵌套图层树。 */
  buildTree: (options?: TreeOptions) => LayerTree;
  /** 范围内的设计 Token，默认整张设计稿。 */
  extractTokens: (scope?: ScopeOptions) => DesignTokens;
  /** 文件元数据与画板列表。 */
  extractDesignMeta: (nodeMeta?: JsonObject) => DesignMeta;
}
/** 把 genome 与单位配置绑定，提供样式与遍历的读取方法。 */
export declare const createGenomeReader: (genome: unknown, unitConfig: UnitConfig) => GenomeReader;
type AssetCacheStats = CacheBucketStats;
interface AssetCache {
  get: (url: string) => BytesResponse | undefined;
  set: (url: string, response: BytesResponse) => void;
  recordInflightDedupe: () => void;
  recordRequest: () => number;
  recordResult: (startedAt: number, failed: boolean) => void;
  clear: () => void;
  stats: () => AssetCacheStats;
}
interface DownloadAssetOptions {
  /** 资源类型，省略时按图层推断。 */
  type?: AssetType;
  /** 切图变体，默认 `svg`。 */
  sliceFormat?: string;
  /** 本地文件名，省略时取图层名。 */
  filename?: string;
  /** 输出目录的绝对路径。 */
  outputDir: string;
}
interface DownloadedAsset {
  success: true;
  path: string;
  filename: string;
  bytes: number;
  contentType: string;
  type: AssetType;
}
/** 可注入的依赖。 */
interface AssetDependencies {
  /** 用于定位图层及其父图层。 */
  reader: Pick<GenomeReader, "findNode">;
  fetchImpl?: Fetch;
  assetCache?: AssetCache;
  assetInflight?: Map<string, Promise<BytesResponse>>;
}
/** 下载切图、快照、图片填充或整个文件到本地目录。抛出 `VALIDATION`、`NOT_FOUND`、`HTTP_ERROR`、`LIMIT_EXCEEDED`。 */
export declare const downloadAsset: (design: Pick<DesignData, "genome"> & {
  node: GenomeNode;
}, nodeId: string, options: DownloadAssetOptions, deps: AssetDependencies) => Promise<DownloadedAsset>;
/** 切图的一个源文件。 */
interface SliceSource {
  /** 变体名，如 `base`、`max`、`svg`。 */
  variant: string;
  /** 资源哈希。 */
  hash: string;
  /** 源文件倍率，未知时为 null。 */
  ratio: number | null;
}
/** 标记为切图的图层。 */
interface SliceInfo {
  nodeId: string;
  name: string;
  frameId: string;
  frameName: string;
  /** 图层框的尺寸（设计稿 px），切图可能与它不同。 */
  width: number;
  height: number;
  sources: SliceSource[];
}
interface ExportSlicesOptions {
  /** 仅导出指定画板。 */
  frameId?: string | null;
  /** 指定的节点 ID，省略则导出范围内全部切图。 */
  nodeIds?: string[];
  /** 输出目录的绝对路径。 */
  outputDir: string;
  formats?: readonly SliceFormat[];
  scales?: readonly SliceScale[];
  /** 节点 ID 到文件名（不含扩展名）的映射。 */
  rename?: Record<string, string>;
  /** 按画板分到 `<frameName>_<frameId>` 子目录。 */
  groupByFrame?: boolean;
  /**
   * 决定默认倍率与目录结构，默认 `web`。
   * `android` 写入 `drawable-<density>/` 并使用合法的资源名；`ios` 使用 `@2x`、`@3x` 后缀。
   */
  platform?: Platform;
}
type LayerFit = "cropped" | "overflow" | "different";
/** `unchanged`：磁盘上已有内容完全相同的文件，沿用而不重复写入。 */
type ExportStatus = "saved" | "unchanged" | "skipped" | "failed";
interface ExportFileResult {
  nodeId: string;
  format: SliceFormat;
  /** SVG 与倍率无关，为 null。 */
  scale: number | null;
  filename: string;
  status: ExportStatus;
  path?: string;
  width?: number;
  height?: number;
  sourceVariant?: string;
  sourceRatio?: number | null;
  /**
   * 仅在图片与图层框尺寸不符时返回，拉伸到图层框会变形：
   * `cropped` 比图层框小（被画板裁掉一截，或只保留了可见像素），`overflow` 含超出图层框的阴影等内容，`different` 两者都有。
   */
  layerFit?: LayerFit;
  /** 图层框的尺寸，单位与 `width`、`height` 相同。 */
  layerWidth?: number;
  layerHeight?: number;
  /** 跳过或失败的原因。 */
  reason?: string;
}
interface ExportSlicesResult {
  sliceCount: number;
  saved: number;
  unchanged: number;
  skipped: number;
  failed: number;
  files: ExportFileResult[];
}
interface SliceDependencies {
  reader: Pick<GenomeReader, "pagesInScope">;
  fetchImpl?: Fetch;
  assetCache?: AssetCache;
  assetInflight?: Map<string, Promise<BytesResponse>>;
}
/** 列出指定画板下的全部切图。 */
export declare const listSlices: (deps: Pick<GenomeReader, "pagesInScope">, frameId?: string | null) => SliceInfo[];
/**
 * 按格式与倍率批量导出切图，不覆盖已有文件，单个文件失败不影响其余导出。
 * 链接不合法时抛出 `VALIDATION`，画板不存在时抛出 `NOT_FOUND`。
 */
export declare const exportSlices: (design: DesignData, options: ExportSlicesOptions, deps: SliceDependencies) => Promise<ExportSlicesResult>;
/** 计算节点的完整样式，`parent` 为 null 表示画板。 */
export declare const extractNodeStyle: (genome: Genome, node: GenomeNode, parent: GenomeNode | null, units: DesignUnits, { markBitmaps, byteChannels }?: {
  markBitmaps?: boolean;
  byteChannels?: boolean;
}) => NodeStyle;
/** 把样式转为 CSS 声明。 */
export declare const styleToCss: (style: NodeStyle, { hasChildren }?: {
  hasChildren?: boolean;
}) => Record<string, string>;
/** 颜色转为 CSS：不透明时为 `#rrggbb`，否则为 `rgba()`。 */
export declare const colorToCss: (color: unknown, opacity?: unknown, byteChannels?: boolean) => string | null;
/** 图层尺寸，只使用其比例。 */
interface FillBox {
  width: number;
  height: number;
}
/**
 * 单个填充的 CSS 值，不可见或无法识别时返回 null。
 * `box` 为图层尺寸，斜向渐变的角度取决于宽高比；省略时按正方形计算。
 */
export declare const fillToCss: (fill: unknown, byteChannels?: boolean, box?: FillBox) => string | null;
type ShortenId = (id: string) => string;
/**
 * 把图层树写成每个节点一行的文本，用缩进表示层级，省去重复的键名和括号。
 * 除 ID、名称和位置外完全相同的子树只展开一次，之后用 `sameAs` 指向首次出现的节点。
 */
export declare const formatTree: (roots: readonly JsonObject[], shortenId?: ShortenId) => string;
type FieldValue = string | number;
interface SnapshotLayer {
  id: string;
  parentId: string | null;
  name: string;
  type: string;
  /** 可比较的属性，长度单位固定为源 px，与平台和单位配置无关。 */
  fields: Record<string, FieldValue>;
}
interface DesignSnapshot {
  schema: 1;
  name: string;
  url: string;
  savedAt: string;
  version: DesignMeta["version"];
  /** 超出遍历上限，快照不完整。 */
  truncated: boolean;
  layers: SnapshotLayer[];
}
interface LayerRef {
  id: string;
  name: string;
  /** 从画板到该图层的名称路径。 */
  path: string;
}
type FieldChanges = Record<string, {
  from: FieldValue | null;
  to: FieldValue | null;
}>;
interface DesignDiff {
  added: (LayerRef & {
    layers: number;
  })[];
  removed: (LayerRef & {
    layers: number;
  })[];
  changed: (LayerRef & {
    changes: FieldChanges;
  })[];
}
/** 生成设计稿（或其中一个图层）的快照；切图内部的图形不展开，其变化由切图 ID 反映。 */
export declare const createSnapshot: (design: DesignData, nodeId?: string) => DesignSnapshot;
/** 按图层 ID 比较两份快照。 */
export declare const compareSnapshots: (before: DesignSnapshot, after: DesignSnapshot) => DesignDiff;
/**
 * 确定画板的 CSS 单位与换算系数。`px`、`rpx` 为强制指定；
 * `auto`（默认）对宽度不超过 `rpxBaseWidth` 的画板使用 rpx。
 */
export declare const inferDesignUnits: (frameWidth: number, config: UnitConfig, metaRatio?: unknown) => DesignUnits;
/** 换算为带单位的 CSS 长度。 */
export declare const cssLength: (value: unknown, units: DesignUnits) => string | null;
/** 递归脱敏：掩码敏感字段，擦除 Bearer 令牌与 JWT，去掉链接查询串。 */
export declare const redact: (value: unknown, key?: string) => unknown;
/** 擦除文本中的 Bearer 令牌与 JWT。 */
export declare const redactSecrets: (text: string) => string;
/** 解析 `.env` 文件内容。 */
export declare const parseDotEnv: (source: string) => Record<string, string>;
export type { AssetType, BorderStyle, DesignData, DesignDiff, DesignMeta, DesignSnapshot, DesignTokens, DesignUnits, DownloadAssetOptions, DownloadedAsset, EffectStyle, Environment, ExportSlicesOptions, ExportSlicesResult, FillStyle, FontUsage, FoundNode, Genome, GenomeNode, GenomeReader, JsonObject, LayerRow, LayerTree, LayoutMetrics, LineHeightDetail, ListingOptions, MoonvyClient, MoonvyClientDependencies, MoonvyConfig, MoonvyErrorCode, MoonvyIds, NamedStyle, NodeStyle, Platform, ProjectNode, ScopeOptions, ServerDependencies, SliceFormat, SliceScale, TraversalOptions, TreeOptions, TypographyStyle, UnitConfig };