import {
  DEFAULT_API_BASE,
  DEFAULT_CACHE_TTL_MS,
  DEFAULT_MAX_GENOME_BYTES,
  DEFAULT_MAX_GENOME_UNCOMPRESSED_BYTES,
  DEFAULT_RPX_BASE_WIDTH,
  PLATFORMS,
} from "./constants";
import type { Platform, UnitConfig } from "./types/style";
import { toFiniteNumber, toPositiveInteger } from "./utils/number";

/** 环境变量，可注入以便测试。 */
export type Environment = Record<string, string | undefined>;

export interface MoonvyConfig extends UnitConfig {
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
export const normalizeToken = (value: unknown): string =>
  String(value ?? "")
    .trim()
    .replace(/^Bearer\s+/i, "")
    .trim();

const readUnit = (value: string | undefined): UnitConfig["cssUnit"] => {
  const unit = (value ?? "auto").trim().toLowerCase();
  return unit === "px" || unit === "rpx" ? unit : "auto";
};

const readPlatform = (value: string | undefined): Platform => {
  const platform = (value ?? "").trim().toLowerCase();
  return PLATFORMS.find((candidate) => candidate === platform) ?? "web";
};

/** 只接受 https 官方域名；自定义域名需显式开启，防止被篡改的配置把令牌发往他处。 */
const resolveApiBase = (env: Environment): string => {
  const raw = (env.MOONVY_API_BASE || DEFAULT_API_BASE).replace(/\/+$/, "");
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return DEFAULT_API_BASE;
  }
  const official = ["api.moonvy.com", "global-api.moonvy.com"].includes(url.hostname);
  const allowCustom = ["1", "true", "yes"].includes(
    (env.MOONVY_ALLOW_CUSTOM_API ?? "").trim().toLowerCase(),
  );
  if (url.protocol !== "https:") return DEFAULT_API_BASE;
  if (!official && !allowCustom) return DEFAULT_API_BASE;
  return raw;
};

/** 从环境变量读取配置。非法取值回退为默认值；缺少令牌时不报错，由需要令牌的工具调用报错。 */
export const loadConfig = (env: Environment = process.env): MoonvyConfig => {
  const rpxScale = toFiniteNumber(env.MOONVY_RPX_SCALE);
  const designRatio = toFiniteNumber(env.MOONVY_DESIGN_RATIO);
  return {
    token: normalizeToken(env.MOONVY_TOKEN),
    clientId: String(env.MOONVY_CLIENT_ID ?? "").trim(),
    apiBase: resolveApiBase(env),
    cacheTtlMs: toPositiveInteger(env.MOONVY_CACHE_TTL_MS, DEFAULT_CACHE_TTL_MS),
    maxGenomeBytes: toPositiveInteger(env.MOONVY_MAX_GENOME_BYTES, DEFAULT_MAX_GENOME_BYTES),
    maxGenomeUncompressedBytes: toPositiveInteger(
      env.MOONVY_MAX_GENOME_UNCOMPRESSED_BYTES,
      DEFAULT_MAX_GENOME_UNCOMPRESSED_BYTES,
    ),
    cssUnit: readUnit(env.MOONVY_CSS_UNIT),
    rpxBaseWidth: toPositiveInteger(env.MOONVY_RPX_BASE_WIDTH, DEFAULT_RPX_BASE_WIDTH),
    rpxScale: rpxScale !== null && rpxScale > 0 ? rpxScale : null,
    platform: readPlatform(env.MOONVY_PLATFORM),
    designRatio: designRatio !== null && designRatio > 0 ? designRatio : null,
    debug: ["1", "true", "yes"].includes((env.MOONVY_DEBUG ?? "").trim().toLowerCase()),
  };
};
