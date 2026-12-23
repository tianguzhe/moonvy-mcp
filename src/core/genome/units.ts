import { DEFAULT_RPX_BASE_WIDTH } from "../../constants";
import type { CssUnit, DesignUnits, UnitConfig } from "../../types/style";
import { roundTo, toFiniteNumber } from "../../utils/number";

/**
 * 原生平台的换算系数。倍率只取配置或设计稿元数据，不按画板宽度猜测：
 * 多屏拼在一起的画板、平板稿的宽度都会导致误判。
 */
const nativeUnits = (
  frameWidth: number,
  platform: "android" | "ios",
  configured: number | null | undefined,
  metaRatio: unknown,
): DesignUnits => {
  const fromMeta = toFiniteNumber(metaRatio);
  const ratio = configured ?? (fromMeta !== null && fromMeta > 0 ? fromMeta : null);
  const scale = 1 / (ratio ?? 1);
  const cssUnit: CssUnit = platform === "android" ? "dp" : "pt";
  return {
    sourceUnit: "px",
    cssUnit,
    scale,
    relation: `1px = ${roundTo(scale)}${cssUnit}`,
    strategy: configured ? "configured" : ratio === null ? "assumed-1x" : "design-ratio",
    artboardWidth: frameWidth || null,
    rpxBaseWidth: null,
  };
};

/**
 * 确定画板的 CSS 单位与换算系数。`px`、`rpx` 为强制指定；
 * `auto`（默认）对宽度不超过 `rpxBaseWidth` 的画板使用 rpx。
 */
export const inferDesignUnits = (
  frameWidth: number,
  config: UnitConfig,
  metaRatio: unknown = null,
): DesignUnits => {
  if (config.platform === "android" || config.platform === "ios") {
    return nativeUnits(frameWidth, config.platform, config.designRatio, metaRatio);
  }
  const rpxBaseWidth = config.rpxBaseWidth > 0 ? config.rpxBaseWidth : DEFAULT_RPX_BASE_WIDTH;
  const useRpx =
    config.cssUnit === "rpx" ||
    (config.cssUnit === "auto" && frameWidth > 0 && frameWidth <= rpxBaseWidth);
  const cssUnit: CssUnit = useRpx ? "rpx" : "px";

  let scale = 1;
  if (useRpx) {
    if (config.rpxScale !== null && config.rpxScale > 0) scale = config.rpxScale;
    else scale = frameWidth > 0 ? rpxBaseWidth / frameWidth : 2;
  }

  const rounded = roundTo(scale) ?? 1;
  return {
    sourceUnit: "px",
    cssUnit,
    scale: rounded,
    relation: `1px = ${rounded}${cssUnit}`,
    strategy: config.cssUnit === "auto" ? "auto-from-artboard-width" : "configured",
    artboardWidth: frameWidth || null,
    rpxBaseWidth: useRpx ? rpxBaseWidth : null,
  };
};

/** 换算为 CSS 数值。 */
export const cssNumber = (value: unknown, units: DesignUnits): number | null => {
  const number = toFiniteNumber(value);
  return number === null ? null : roundTo(number * units.scale);
};

/** 换算为带单位的 CSS 长度。 */
export const cssLength = (value: unknown, units: DesignUnits): string | null => {
  const number = cssNumber(value, units);
  return number === null ? null : `${number}${units.cssUnit}`;
};
