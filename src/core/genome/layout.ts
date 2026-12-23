import type { GenomeNode } from "../../types/moonvy";
import type { LayoutMetrics, Rect } from "../../types/style";
import { roundTo } from "../../utils/number";
import { asRecord, stringify } from "../../utils/record";

/** 判断子图层是否在父图层范围内时的容差。 */
const FIT_TOLERANCE = 0.01;

/** 读取节点的矩形区域，兼容 `rect` 与 `frame` 两种字段。 */
export const getRect = (node: unknown): Rect => {
  const source = asRecord(node);
  const rect = asRecord(source.rect ?? source.frame);
  return {
    x: roundTo(rect.x) ?? 0,
    y: roundTo(rect.y) ?? 0,
    width: roundTo(rect.w ?? rect.width) ?? 0,
    height: roundTo(rect.h ?? rect.height) ?? 0,
  };
};

const fitsBox = (x: number, y: number, rect: Rect, box: Rect): boolean =>
  x >= -FIT_TOLERANCE &&
  y >= -FIT_TOLERANCE &&
  x + rect.width <= box.width + FIT_TOLERANCE &&
  y + rect.height <= box.height + FIT_TOLERANCE;

/**
 * 计算节点相对父图层的位置。画板的子图层使用本地坐标，其他父图层使用画布坐标；
 * 若原始坐标能放进父图层、相减后放不下，则判定为本地坐标。
 */
export const relativeMetrics = (node: GenomeNode, parent: GenomeNode | null): LayoutMetrics => {
  const rect = getRect(node);
  if (!parent) {
    return {
      ...rect,
      relativeX: 0,
      relativeY: 0,
      right: null,
      bottom: null,
      coordinateSpace: "canvas",
      unit: "px",
    };
  }

  const parentRect = getRect(parent);
  const subtractedX = rect.x - parentRect.x;
  const subtractedY = rect.y - parentRect.y;
  const parentStartsLocalSpace =
    stringify(parent.type).toLowerCase() === "artboard" || parent.isFrame === true;
  const useLocalRect =
    parentStartsLocalSpace ||
    (fitsBox(rect.x, rect.y, rect, parentRect) &&
      !fitsBox(subtractedX, subtractedY, rect, parentRect));

  const relativeX = useLocalRect ? rect.x : subtractedX;
  const relativeY = useLocalRect ? rect.y : subtractedY;

  return {
    ...rect,
    relativeX: roundTo(relativeX) ?? 0,
    relativeY: roundTo(relativeY) ?? 0,
    right: roundTo(parentRect.width - relativeX - rect.width),
    bottom: roundTo(parentRect.height - relativeY - rect.height),
    coordinateSpace: useLocalRect ? "parent" : "canvas",
    unit: "px",
  };
};
