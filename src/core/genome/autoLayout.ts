import type { Genome, GenomeNode } from "../../types/moonvy";
import type { AutoLayout, Sizing } from "../../types/style";
import { roundTo } from "../../utils/number";
import { asRecord } from "../../utils/record";

const ALIGN: Record<string, AutoLayout["align"]> = {
  MIN: "start",
  CENTER: "center",
  MAX: "end",
  STRETCH: "stretch",
  BASELINE: "baseline",
};
const JUSTIFY: Record<string, AutoLayout["justify"]> = {
  MIN: "start",
  CENTER: "center",
  MAX: "end",
  SPACE_BETWEEN: "space-between",
};

/** Before this genome version the padding array is left, top, right, bottom. */
const TRBL_PADDING_VERSION = 1.5;

const readPadding = (genome: Genome, raw: Record<string, unknown>): AutoLayout["padding"] => {
  const { padding } = raw;
  if (Array.isArray(padding) && padding.length === 4) {
    const [a = 0, b = 0, c = 0, d = 0] = padding.map((value) => roundTo(value) ?? 0);
    return Number(genome.genomeVer) < TRBL_PADDING_VERSION ? [b, c, d, a] : [a, b, c, d];
  }
  const all = roundTo(padding) ?? 0;
  const side = (name: string): number => roundTo(raw[`padding${name}`]) ?? all;
  return [side("Top"), side("Right"), side("Bottom"), side("Left")];
};

const isContainer = (node: GenomeNode | null): boolean =>
  asRecord(node?.autoLayout).isAutoLayoutContainer === true;

/**
 * 设计师设置的自动布局。只有部分来源（主要是 Figma）的设计稿带有该字段，其余返回 null。
 * 字段没有官方文档，使用前必须与坐标核对，见 `nativeFlow`；网格布局（`GRID`）未支持，返回 null。
 */
export const readAutoLayout = (genome: Genome, node: GenomeNode): AutoLayout | null => {
  const raw = asRecord(node.autoLayout);
  if (!isContainer(node)) return null;
  if (raw.direction !== "HORIZONTAL" && raw.direction !== "VERTICAL") return null;
  const crossGap = roundTo(raw.crossAxisGap);
  const wraps = raw.wrap === "WRAP";
  return {
    mode: raw.direction === "HORIZONTAL" ? "row" : "column",
    gap: roundTo(raw.mainAxisGap) ?? 0,
    padding: readPadding(genome, raw),
    justify: JUSTIFY[String(raw.mainAxisAlignItems)] ?? "start",
    align: ALIGN[String(raw.crossAxisAlignItems)] ?? "start",
    ...(wraps ? { wrap: true as const } : {}),
    ...(wraps && crossGap !== null ? { crossGap } : {}),
  };
};

/** 在自动布局的父图层中单独定位，不参与排列。 */
export const isFloating = (node: GenomeNode, parent: GenomeNode | null): boolean => {
  const { position } = asRecord(node.autoLayout);
  return isContainer(parent) && position !== undefined && position !== "AUTO";
};

/** 随内容伸缩（hug）或填满父图层（fill）的方向；固定尺寸和未知时省略。 */
export const readSizing = (node: GenomeNode, parent: GenomeNode | null): Sizing | null => {
  const own = asRecord(node.autoLayout);
  const sizing: Sizing = {};
  if (isContainer(node)) {
    const [main, cross] =
      own.direction === "HORIZONTAL"
        ? (["width", "height"] as const)
        : (["height", "width"] as const);
    if (own.mainAxisSize === "AUTO") sizing[main] = "hug";
    if (own.crossAxisSize === "AUTO") sizing[cross] = "hug";
  }
  if (isContainer(parent) && !isFloating(node, parent)) {
    const [main, cross] =
      asRecord(parent?.autoLayout).direction === "HORIZONTAL"
        ? (["width", "height"] as const)
        : (["height", "width"] as const);
    if ((roundTo(own.grow) ?? 0) > 0) sizing[main] = "fill";
    if (own.alignSelf === "STRETCH") sizing[cross] = "fill";
  }
  return sizing.width || sizing.height ? sizing : null;
};
