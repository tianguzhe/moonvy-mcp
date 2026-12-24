import type { AutoLayout, LayerTreeNode } from "../../types/style";

/** 由坐标推断出的排列方式，长度单位为源 px。 */
export interface Flow {
  mode: "row" | "column";
  /** 相邻两项的间距，长度为项数减一；只有一项时为空。 */
  gaps: number[];
  align?: AutoLayout["align"];
  /** 按视觉顺序排列：数字为 `children` 的下标，对象为没有对应图层的分组。 */
  items: (number | Flow)[];
}

export interface ContainerFlow extends Flow {
  /** 由坐标推断时仅用于底色上的单个内容，表示水平居中。 */
  justify?: AutoLayout["justify"];
  /** 上、右、下、左；内容超出容器时省略。 */
  padding?: [number, number, number, number];
  /** 来自设计师设置的自动布局，而不是由坐标推断。 */
  fromDesign?: true;
  wrap?: true;
  crossGap?: number;
}

/** 坐标容差（源 px）；设计稿常有 1-2px 的手工误差。 */
export const FLOW_TOLERANCE = 2;
/** 相邻图层允许的重叠，仅用于吸收小数坐标。 */
const TOUCH_TOLERANCE = 1;

interface Item {
  index: number;
  left: number;
  top: number;
  right: number;
  bottom: number;
}

interface Axis {
  mode: Flow["mode"];
  start: "left" | "top";
  end: "right" | "bottom";
}
const ROW: Axis = { mode: "row", start: "left", end: "right" };
const COLUMN: Axis = { mode: "column", start: "top", end: "bottom" };

const boundsOf = (items: readonly Item[]): Omit<Item, "index"> => ({
  left: Math.min(...items.map((item) => item.left)),
  top: Math.min(...items.map((item) => item.top)),
  right: Math.max(...items.map((item) => item.right)),
  bottom: Math.max(...items.map((item) => item.bottom)),
});

/** 沿坐标轴在空隙处切开；空隙必须贯穿全部图层。 */
const split = (items: readonly Item[], { start, end }: Axis): Item[][] => {
  const groups: Item[][] = [];
  let reach = Number.NEGATIVE_INFINITY;
  for (const item of items.toSorted((a, b) => a[start] - b[start])) {
    const current = groups.at(-1);
    if (current && item[start] < reach - TOUCH_TOLERANCE) current.push(item);
    else groups.push([item]);
    reach = Math.max(reach, item[end]);
  }
  return groups;
};

const gapsBetween = (groups: readonly Item[][], { start, end }: Axis): number[] => {
  const bounds = groups.map(boundsOf);
  return bounds.slice(1).map((current, index) => {
    const previous = bounds[index] ?? current;
    return Math.max(0, current[start] - previous[end]);
  });
};

const isEven = (values: readonly number[]): boolean =>
  Math.max(...values) - Math.min(...values) <= FLOW_TOLERANCE;

const alignmentOf = (groups: readonly Item[][], { start, end }: Axis): Flow["align"] => {
  const bounds = groups.map(boundsOf);
  const starts = isEven(bounds.map((box) => box[start]));
  const ends = isEven(bounds.map((box) => box[end]));
  if (starts && ends) return "stretch";
  // 居中优先：高度相近的图标与文字往往同时满足顶对齐，居中更符合设计意图。
  if (isEven(bounds.map((box) => (box[start] + box[end]) / 2))) return "center";
  if (starts) return "start";
  return ends ? "end" : undefined;
};

/** 递归切分；任何一部分无法切开就整体放弃，避免给出只对一半的布局。 */
const inferFlow = (items: readonly Item[]): Flow | null => {
  const [best] = [COLUMN, ROW]
    .map((axis) => {
      const groups = split(items, axis);
      return { axis, groups, gaps: gapsBetween(groups, axis) };
    })
    .filter(({ groups }) => groups.length > 1)
    // 网格两个方向都能切开，间距大的方向才是主要分组。
    .toSorted((a, b) => Math.min(...b.gaps) - Math.min(...a.gaps));
  if (!best) return null;

  const { axis, groups, gaps } = best;
  const cross = axis === ROW ? COLUMN : ROW;
  const bounds = groups.map(boundsOf);
  const sharesBand =
    Math.max(...bounds.map((box) => box[cross.start])) <
    Math.min(...bounds.map((box) => box[cross.end]));
  if (!sharesBand) return null;

  const align = alignmentOf(groups, cross);
  // 紧贴且没有对齐关系的通常是角标，不是行列。
  if (!align && Math.min(...gaps) <= 0) return null;

  const nested: Flow["items"] = [];
  for (const group of groups) {
    const [only] = group;
    const item = group.length === 1 && only ? only.index : inferFlow(group);
    if (item === null) return null;
    nested.push(item);
  }
  return { mode: axis.mode, gaps, ...(align ? { align } : {}), items: nested };
};

const clampPadding = (
  padding: NonNullable<ContainerFlow["padding"]>,
): NonNullable<ContainerFlow["padding"]> => {
  const [top, right, bottom, left] = padding;
  return [Math.max(0, top), Math.max(0, right), Math.max(0, bottom), Math.max(0, left)];
};

/** 铺满容器的图层是背景，不参与排列。 */
const isBackdrop = (child: LayerTreeNode, parent: LayerTreeNode): boolean =>
  Math.abs(child.relativeX) <= FLOW_TOLERANCE &&
  Math.abs(child.relativeY) <= FLOW_TOLERANCE &&
  Math.abs(child.width - parent.width) <= FLOW_TOLERANCE &&
  Math.abs(child.height - parent.height) <= FLOW_TOLERANCE;

/** 底色上的单个内容，如按钮和标签：用内边距描述，文案变化时容器才能随之伸缩。 */
const inferPadded = (
  content: Item,
  node: LayerTreeNode,
  padding: NonNullable<ContainerFlow["padding"]>,
): ContainerFlow | null => {
  const backdrops = (node.children ?? []).filter((_, index) => index !== content.index);
  // 铺满的文字或分组本身就是内容，不是底色。
  if (backdrops.some((child) => child.type === "text" || child.children)) return null;
  const [top, right, bottom, left] = padding;
  const isCentered = (before: number, after: number): boolean =>
    Math.abs(before - after) / 2 <= FLOW_TOLERANCE;
  // 要求垂直居中，以排除分隔线和角落里的装饰。
  if (Math.min(...padding) < -FLOW_TOLERANCE || !isCentered(top, bottom)) return null;
  return {
    mode: "row",
    gaps: [],
    align: "center",
    ...(isCentered(left, right) ? { justify: "center" as const } : {}),
    padding: clampPadding(padding),
    items: [content.index],
  };
};

const isTilted = (node: LayerTreeNode): boolean => {
  const rotate = Number(node.style?.transform?.rotate ?? 0);
  return Math.abs(rotate % 180) > 0.01;
};

/**
 * 从子图层坐标推断行列布局，用于没有自动布局数据的设计稿（如 Sketch 来源）；
 * 错误的布局比没有更糟，因此有重叠、旋转或子图层不完整时返回 null。
 */
export const inferContainerFlow = (node: LayerTreeNode): ContainerFlow | null => {
  const children = node.children ?? [];
  // `childCount` 表示有子图层未返回，此时的排列不可信。
  if (node.childCount !== undefined || children.length < 2) return null;
  const items = children.flatMap((child, index): Item[] =>
    isBackdrop(child, node)
      ? []
      : [
          {
            index,
            left: child.relativeX,
            top: child.relativeY,
            right: child.relativeX + child.width,
            bottom: child.relativeY + child.height,
          },
        ],
  );
  const [first] = items;
  if (!first || items.some(({ index }) => isTilted(children[index] ?? node))) return null;

  const box = boundsOf(items);
  const padding: NonNullable<ContainerFlow["padding"]> = [
    box.top,
    node.width - box.right,
    node.height - box.bottom,
    box.left,
  ];
  if (items.length === 1) return inferPadded(first, node, padding);

  const flow = inferFlow(items);
  if (!flow) return null;
  if (Math.min(...padding) < -FLOW_TOLERANCE) return flow;
  return { ...flow, padding: clampPadding(padding) };
};

/**
 * 设计师设置的自动布局。字段没有官方文档，因此逐项与坐标核对：
 * 起始内边距或间距对不上，说明字段含义或版本与预期不同，返回 null 改用坐标推断。
 */
export const nativeFlow = (node: LayerTreeNode): ContainerFlow | null => {
  const { autoLayout, children = [] } = node;
  if (!autoLayout || node.childCount !== undefined || autoLayout.gap < 0) return null;
  const { mode, gap, padding, justify, align, wrap, crossGap } = autoLayout;
  const [top, , , left] = padding;
  const items = children.flatMap((child, index): Item[] =>
    child.floating || child.style?.visible === false
      ? []
      : [
          {
            index,
            left: child.relativeX,
            top: child.relativeY,
            right: child.relativeX + child.width,
            bottom: child.relativeY + child.height,
          },
        ],
  );
  if (items.length === 0 || items.some(({ index }) => isTilted(children[index] ?? node)))
    return null;

  const [main, cross] = mode === "row" ? [ROW, COLUMN] : [COLUMN, ROW];
  const sorted = items.toSorted(
    (a, b) => (wrap ? a[cross.start] - b[cross.start] : 0) || a[main.start] - b[main.start],
  );
  const near = (a: number, b: number): boolean => Math.abs(a - b) <= FLOW_TOLERANCE;
  const box = boundsOf(items);
  const [mainStart, crossStart] = mode === "row" ? [left, top] : [top, left];
  if (justify === "start" && !near(box[main.start], mainStart)) return null;
  if (align === "start" && !near(box[cross.start], crossStart)) return null;
  const spreads = justify === "space-between";
  if (!wrap && !spreads) {
    const measured = gapsBetween(
      sorted.map((item) => [item]),
      main,
    );
    if (measured.some((value) => !near(value, gap))) return null;
  }
  return {
    mode,
    fromDesign: true,
    // 两端对齐时间距由剩余空间决定，设计稿中的数值没有意义。
    gaps: sorted.length > 1 && !spreads ? [gap] : [],
    ...(align ? { align } : {}),
    ...(justify && justify !== "start" ? { justify } : {}),
    ...(wrap ? { wrap } : {}),
    ...(crossGap !== undefined ? { crossGap } : {}),
    padding: clampPadding(padding),
    items: sorted.map(({ index }) => index),
  };
};
