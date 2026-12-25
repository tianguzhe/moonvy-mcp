import pkg from "../package.json";

/** MCP 握手时上报的服务信息；不用带 scope 的包名，避免客户端用它拼名称时出错。 */
export const SERVER_NAME = "moonvy-mcp";
export const SERVER_VERSION: string = pkg.version;

/** 月维网页端 API 地址，可用 `MOONVY_API_BASE` 覆盖。 */
export const DEFAULT_API_BASE = "https://api.moonvy.com";
/** 月维站点地址。 */
export const MOONVY_SITE_ORIGIN = "https://moonvy.com";

/** genome 缓存有效期。 */
export const DEFAULT_CACHE_TTL_MS = 5 * 60 * 1000;
/** 确认过设计稿版本后，多久之内不再重复确认；一次还原通常会连续调用多个工具。 */
export const DESIGN_RECHECK_MS = 5_000;
/** 设计数据缓存条数上限。 */
export const DEFAULT_MAX_DESIGN_CACHE_ENTRIES = 16;
/** genome 大小上限（字节）。 */
export const DEFAULT_MAX_GENOME_BYTES = 50 * 1024 * 1024;
/** genome 解压后大小上限（字节），防压缩炸弹。 */
export const DEFAULT_MAX_GENOME_UNCOMPRESSED_BYTES = 200 * 1024 * 1024;
/** 单个资源大小上限（字节）。 */
export const MAX_ASSET_BYTES = 100 * 1024 * 1024;
/** API 请求超时。 */
export const API_TIMEOUT_MS = 30_000;
/** API 响应大小上限（字节）。 */
export const MAX_API_RESPONSE_BYTES = 50 * 1024 * 1024;
/** 遇到临时性状态码时的重试间隔，长度即重试次数。 */
export const RETRY_DELAYS_MS = [500, 1_500] as const;
/** 下载过程中超过该时长没有任何数据即视为卡死，会重试一次。 */
export const DOWNLOAD_STALL_MS = 10_000;
/** 截图最长边的默认值与上限（像素）。 */
export const SCREENSHOT_DIMENSION = { default: 1_024, max: 2_048 } as const;
/** 下载超时。 */
export const DOWNLOAD_TIMEOUT_MS = 60_000;

/** 移动端画板默认映射的 rpx 宽度。 */
export const DEFAULT_RPX_BASE_WIDTH = 750;

/** 切图导出支持的格式。 */
export const SLICE_FORMATS = ["png", "jpeg", "webp", "avif", "jxl", "svg", "pdf"] as const;
/** 切图导出支持的倍率。 */
export const SLICE_SCALES = [1, 1.5, 2, 3, 4] as const;
/** 目标平台。 */
export const PLATFORMS = ["web", "android", "ios"] as const;
/** 可下载的资源类型。 */
export const ASSET_TYPES = ["slice", "snapshot", "image", "file"] as const;

/** 图层遍历的数量限制。 */
export const TRAVERSAL_LIMITS = {
  /** 默认节点数。 */
  defaultMaxNodes: 2_000,
  /** 节点数上限。 */
  hardMaxNodes: 20_000,
  /** 默认遍历深度。 */
  defaultMaxDepth: 8,
  hardMaxDepth: 99,
} as const;

/**
 * 单次返回的字符数限制。Claude Code 会把超过 50000 字符的结果转存为文件，
 * 默认值留出余量，使结果直接进入上下文。
 */
export const RESPONSE_CHARS = { min: 5_000, default: 45_000, max: 500_000 } as const;

/** 系统状态栏的图层名；由操作系统绘制，不需要实现也不需要切图。 */
export const STATUS_BAR_RE = /status[\s_-]?bar|状态栏/i;

/** 设计稿概览的大纲限制：用于定位区块，细节再按 `nodeId` 读取。 */
export const OUTLINE_LIMITS = { maxDepth: 4, maxChars: 15_000 } as const;

/** 目录列表的数量限制。 */
export const LISTING_LIMITS = {
  defaultLimit: 500,
  hardMaxLimit: 2_000,
  defaultMaxApiPages: 50,
  hardMaxApiPages: 200,
} as const;

/** 文件夹批量读取限制。 */
export const FOLDER_READ_LIMITS = {
  defaultConcurrency: 8,
  hardConcurrency: 8,
  defaultMaxTotalNodes: 2_000,
  hardMaxTotalNodes: 200_000,
} as const;

/** Windows 保留文件名。 */
export const RESERVED_FILENAME_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;

/**
 * 缺图占位色。黑、白、灰和留空都可能是正常设计，看不出缺失；红色也可能出现在设计稿中，
 * 所以占位块还必须写明图层 ID，并在代码里留 `MISSING_MARKER` 供上线前搜索。
 */
export const MISSING_PLACEHOLDER_COLOR = "#ff0000";
export const MISSING_MARKER = "MOONVY_MISSING";

/** 铁律：设计缺失或异常时必须暴露，不得自行补画。服务说明和 UI 规格共用，且都排在最前。 */
export const MISSING_DESIGN_RULE = `IRON RULE: never invent what the design does not provide. When anything is missing, abnormal or ambiguous (picture, icon, irregular shape, gradient, texture, stroke, font, text or value), do not replace it with something similar: no CSS drawing, hand-written SVG, emoji, icon library, generated image, cropped screenshot, substitute font or guessed value. Draw missing artwork as a solid ${MISSING_PLACEHOLDER_COLOR} box of the same size and position, with its layer ID as visible text when it fits and a ${MISSING_MARKER} <layer ID> comment in the code. Never leave it empty, transparent, black, white or gray: those look like finished design. Layers above it stay on top. Leave unknown values unset. End your final reply with an ERROR list of every gap: folder and design name, layer path, layer ID and reason. An honest gap is always better than a convincing fake; only the user can approve an exception, such as a picture the app loads at runtime.`;
