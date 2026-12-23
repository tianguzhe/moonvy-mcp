import { DEFAULT_RPX_BASE_WIDTH } from "../../constants";
import type { CssUnit, DesignUnits, UnitConfig } from "../../types/style";
import { roundTo, toFiniteNumber } from "../../utils/number";

/**
 * 确定画板的 CSS 单位与换算系数。`px`、`rpx` 为强制指定；
 * `auto`（默认）对宽度不超过 `rpxBaseWidth` 的画板使用 rpx。
 */
export const inferDesignUnits = (frameWidth: number, config: UnitConfig): DesignUnits => {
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
