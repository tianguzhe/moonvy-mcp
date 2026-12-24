import { MoonvyError } from "../errors";
import type { DesignData } from "../types/moonvy";
import type { Rect } from "../types/style";
import { roundTo } from "../utils/number";
import {
  changesBetween,
  createSnapshot,
  indexById,
  MAX_LISTED,
  onlyIn,
  refOf,
  type DesignDiff,
  type DesignSnapshot,
  type FieldChanges,
  type LayerRef,
  type SnapshotLayer,
} from "./diff";
import { overlapOf } from "./locate";

/** 要比较的设计稿，或其中的一个图层。 */
export interface CompareSide {
  design: DesignData;
  nodeId?: string;
}

interface SideInfo {
  url: string;
  /** 比较的起点；整稿有多个画板时为 null。 */
  id: string | null;
  name: string;
  width?: number;
  height?: number;
}

export interface DesignComparison {
  status: "identical" | "different";
  /** 结果可能没有参考价值时给模型的提示。 */
  hint?: string;
  from: SideInfo;
  to: SideInfo;
  counts: { added: number; removed: number; changed: number; moved: number };
  /** 列表因数量上限被截断，或设计稿本身没有读完。 */
  truncated: boolean;
  /** 只在 `to` 中存在，ID 属于 `to`。 */
  added: DesignDiff["added"];
  /** 只在 `from` 中存在，ID 属于 `from`。 */
  removed: DesignDiff["removed"];
  /** `id` 属于 `from`，`otherId` 属于 `to`。 */
  changed: (LayerRef & { otherId: string; changes: FieldChanges })[];
  /** 只有位置变化的图层，按位移归并，避免插入一行后把后面的内容逐个列出。 */
  moved: {
    dx: number;
    dy: number;
    count: number;
    layers: { id: string; otherId: string; name: string }[];
  }[];
}

type Pair = [from: SnapshotLayer, to: SnapshotLayer];

/** 小于该值的几何差异来自取整或手工摆放，看不出来。 */
const GEOMETRY_TOLERANCE = 0.5;
/** 名称和文字都不同时，重叠比例达到该值才视为同一位置的图层。 */
const MIN_OVERLAP = 0.5;
/** 图层较少的一侧，对应上的比例低于该值时，逐项差异没有参考价值。 */
const MIN_PAIRED_RATIO = 0.5;
/** 图层太少时比例没有意义，如只比较两个按钮。 */
const MIN_LAYERS_FOR_HINT = 5;
// 弹窗稿常把底下的页面压成一张图，图层同样对不上，不能让模型当成另一个页面重做一遍。
const UNRELATED_HINT =
  "Most layers have no counterpart, so this list is not a reliable set of changes. Look at both with moonvy_get_screenshot first. If one is a popup over the other page, whose background is often flattened into a single picture, implement only the popup on top of the existing page. If they are different pages, tell the user and implement each one separately.";

/** 每组位移最多列出的图层数，总数见 `count`。 */
const MAX_MOVED_LAYERS = 10;

/** 一侧的图层及匹配所需的派生信息。 */
interface Side {
  snapshot: DesignSnapshot;
  byId: Map<string, SnapshotLayer>;
  children: Map<string | null, SnapshotLayer[]>;
  /** 图层及其子孙的全部文字，用于在同名的列表项之间识别内容。 */
  content: Map<string, string>;
  /** 相对比较起点的位置。 */
  boxes: Map<string, Rect>;
}

const numberOf = (layer: SnapshotLayer, key: string): number => Number(layer.fields[key] ?? 0);

const prepare = ({ design, nodeId }: CompareSide): Side => {
  const snapshot = createSnapshot(design, nodeId);
  if (snapshot.layers.length === 0) {
    throw new MoonvyError(
      "VALIDATION",
      `${nodeId ? `Layer ${nodeId}` : snapshot.url} is hidden or empty in the design, so there is nothing to compare.`,
    );
  }
  const children: Side["children"] = new Map();
  const boxes: Side["boxes"] = new Map();
  for (const layer of snapshot.layers) {
    const siblings = children.get(layer.parentId);
    if (siblings) siblings.push(layer);
    else children.set(layer.parentId, [layer]);
    // 起点之间的相对位置没有意义，因此各自以左上角为原点。
    const parent = layer.parentId === null ? undefined : boxes.get(layer.parentId);
    boxes.set(layer.id, {
      x: parent ? parent.x + numberOf(layer, "x") : 0,
      y: parent ? parent.y + numberOf(layer, "y") : 0,
      width: numberOf(layer, "width"),
      height: numberOf(layer, "height"),
    });
  }
  const content: Side["content"] = new Map();
  // 父图层总在子图层之前，倒序处理时子图层的内容已经就绪。
  for (const layer of snapshot.layers.toReversed()) {
    const nested = (children.get(layer.id) ?? []).map(({ id }) => content.get(id) ?? "");
    content.set(layer.id, [layer.fields.text ?? "", ...nested].filter(Boolean).join("\n"));
  }
  return { snapshot, byId: indexById(snapshot), children, content, boxes };
};

const localBox = (layer: SnapshotLayer): Rect => ({
  x: numberOf(layer, "x"),
  y: numberOf(layer, "y"),
  width: numberOf(layer, "width"),
  height: numberOf(layer, "height"),
});

/**
 * 两个图层的差异程度，越小越像；不可能是同一图层时返回 null。
 * 名称优先于文字，文字优先于位置：文案会随状态变化，位置会被插入的内容推开。
 */
const mismatch = (a: SnapshotLayer, b: SnapshotLayer, from: Side, to: Side): number | null => {
  const sameName = a.name === b.name;
  const text = from.content.get(a.id);
  const sameContent = text === to.content.get(b.id);
  const [p, q] = [localBox(a), localBox(b)];
  // “编组”之类的通用名称随处可见，类型和内容都不同时名称相同不说明问题。
  if (sameName && a.type !== b.type && !sameContent) return null;
  if (!sameName) {
    if (a.type !== b.type) return null;
    const overlap = overlapOf(p, q);
    const union = p.width * p.height + q.width * q.height - overlap;
    if (!(text && sameContent) && !(union > 0 && overlap / union >= MIN_OVERLAP)) return null;
  }
  const distance =
    Math.abs(p.x - q.x) +
    Math.abs(p.y - q.y) +
    Math.abs(p.width - q.width) +
    Math.abs(p.height - q.height);
  return (
    (sameName ? 0 : 4) +
    (sameContent ? 0 : 2) +
    (a.type === b.type ? 0 : 1) +
    distance / (distance + 100)
  );
};

/** 在同一对父图层下，从最像的开始逐一配对。 */
const pairSiblings = (
  left: readonly SnapshotLayer[],
  right: readonly SnapshotLayer[],
  from: Side,
  to: Side,
): Pair[] => {
  const used = new Set<SnapshotLayer>();
  // 完全一致的先配对：它们本来就最像，且能避免成千上万个图层两两比较占满内存。
  const keyOf = (layer: SnapshotLayer, side: Side): string =>
    JSON.stringify([layer.type, layer.name, side.content.get(layer.id), localBox(layer)]);
  const waiting = new Map<string, SnapshotLayer[]>();
  for (const b of right.toReversed()) {
    const key = keyOf(b, to);
    const same = waiting.get(key);
    if (same) same.push(b);
    else waiting.set(key, [b]);
  }
  const exact = left.flatMap((a): Pair[] => {
    const b = waiting.get(keyOf(a, from))?.pop();
    if (!b) return [];
    used.add(a).add(b);
    return [[a, b]];
  });
  const rest = right.filter((b) => !used.has(b));
  const candidates = left
    .filter((a) => !used.has(a))
    .flatMap((a) =>
      rest.flatMap((b) => {
        const cost = mismatch(a, b, from, to);
        return cost === null ? [] : [{ a, b, cost }];
      }),
    );
  const similar = candidates
    .toSorted((x, y) => x.cost - y.cost)
    .flatMap(({ a, b }): Pair[] => {
      if (used.has(a) || used.has(b)) return [];
      used.add(a).add(b);
      return [[a, b]];
    });
  return [...exact, ...similar];
};

/** 两侧都只出现一次的图层；没有文字的还要求尺寸相同，否则 `bg` 之类的通用名称会错配。 */
const uniqueByIdentity = (side: Side, paired: ReadonlyMap<string, string>) => {
  const found = new Map<string, SnapshotLayer | null>();
  for (const layer of side.snapshot.layers) {
    if (paired.has(layer.id)) continue;
    const { width, height } = localBox(layer);
    const text = side.content.get(layer.id);
    const key = JSON.stringify([layer.type, layer.name, text || [width, height]]);
    found.set(key, found.has(key) ? null : layer);
  }
  return found;
};

const pairLayers = (from: Side, to: Side): Pair[] => {
  const pairs: Pair[] = [];
  const forward = new Map<string, string>();
  const backward = new Map<string, string>();
  const childrenOf = (side: Side, id: string | null, paired: ReadonlyMap<string, string>) =>
    (side.children.get(id) ?? []).filter((layer) => !paired.has(layer.id));
  /** 配对一组图层后，继续配对它们各自的子图层。 */
  const follow = (start: readonly Pair[]): void => {
    const queue = [...start];
    for (const [a, b] of queue) {
      if (forward.has(a.id) || backward.has(b.id)) continue;
      forward.set(a.id, b.id);
      backward.set(b.id, a.id);
      pairs.push([a, b]);
      queue.push(
        ...pairSiblings(childrenOf(from, a.id, forward), childrenOf(to, b.id, backward), from, to),
      );
    }
  };

  const [left, right] = [childrenOf(from, null, forward), childrenOf(to, null, backward)];
  const [a, b] = [left[0], right[0]];
  // 两侧各只有一个起点时由用户指定，名称不同也要比较（如“普通”与“选中”）。
  const isSingle = left.length === 1 && right.length === 1;
  follow(isSingle && a && b ? [[a, b]] : pairSiblings(left, right, from, to));

  // 只是多套或少套了一层分组的图层，不应报成删除后又新增。
  const others = uniqueByIdentity(to, backward);
  for (const [key, layer] of uniqueByIdentity(from, forward)) {
    const other = others.get(key);
    if (layer && other) follow([[layer, other]]);
  }
  return pairs;
};

const describeSide = ({ snapshot, children }: Side): SideInfo => {
  const roots = children.get(null) ?? [];
  const [root] = roots;
  if (!root || roots.length > 1) return { url: snapshot.url, id: null, name: snapshot.name };
  const { width, height } = localBox(root);
  return { url: snapshot.url, id: root.id, name: root.name, width, height };
};

/** 以图层较少的一侧为准：空状态会少掉大半内容，但剩下的都能对应上。 */
const looksUnrelated = (from: Side, to: Side, pairCount: number): boolean => {
  // 起点由调用方指定、必定配对，不能算作相似的依据。
  const layers = Math.min(from.snapshot.layers.length, to.snapshot.layers.length) - 1;
  return layers >= MIN_LAYERS_FOR_HINT && (pairCount - 1) / layers < MIN_PAIRED_RATIO;
};

/**
 * 比较两个设计稿或图层，如同一页面的普通态与选中态。两边的图层 ID 通常完全不同，
 * 因此自上而下按名称、文字和位置配对；配对是推断的，可能有误。
 */
export const compareDesigns = (left: CompareSide, right: CompareSide): DesignComparison => {
  const from = prepare(left);
  const to = prepare(right);
  const pairs = pairLayers(from, to);
  const counterpart = new Map(pairs.map(([a, b]) => [a.id, b.id]));

  const changesOf = ([a, b]: Pair): FieldChanges => {
    const values = (layer: SnapshotLayer, side: Side) => {
      const { x: _x, y: _y, ...fields } = layer.fields;
      const box = side.boxes.get(layer.id);
      const isRoot = layer.parentId === null;
      // 父图层不对应时，相对父图层的坐标不可比，改用相对起点的坐标。
      const sameParent = a.parentId !== null && counterpart.get(a.parentId) === b.parentId;
      const { x, y } = sameParent || !box ? localBox(layer) : box;
      return { ...fields, type: layer.type, ...(isRoot ? {} : { x, y }) };
    };
    return Object.fromEntries(
      Object.entries(changesBetween(values(a, from), values(b, to))).filter(
        ([key, { from: before, to: after }]) =>
          !["x", "y", "width", "height"].includes(key) ||
          typeof before !== "number" ||
          typeof after !== "number" ||
          Math.abs(before - after) >= GEOMETRY_TOLERANCE,
      ),
    );
  };

  const changed: DesignComparison["changed"] = [];
  const moved = new Map<string, DesignComparison["moved"][number]>();
  const order = new Map(from.snapshot.layers.map(({ id }, index) => [id, index]));
  for (const pair of pairs.toSorted(
    ([a], [b]) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0),
  )) {
    const [a, b] = pair;
    const changes = changesOf(pair);
    const keys = Object.keys(changes);
    if (keys.length === 0) continue;
    const layer = { ...refOf(a, from.byId), otherId: b.id };
    if (keys.some((key) => key !== "x" && key !== "y")) {
      changed.push({ ...layer, changes });
      continue;
    }
    const shift = (key: string): number =>
      roundTo(Number(changes[key]?.to ?? 0) - Number(changes[key]?.from ?? 0), 2) ?? 0;
    const [dx, dy] = [shift("x"), shift("y")];
    const group = moved.get(`${dx},${dy}`) ?? { dx, dy, count: 0, layers: [] };
    moved.set(`${dx},${dy}`, group);
    group.count += 1;
    if (group.layers.length < MAX_MOVED_LAYERS) {
      group.layers.push({ id: a.id, otherId: b.id, name: a.name });
    }
  }

  const added = onlyIn(to.byId, new Set(counterpart.values()));
  const removed = onlyIn(from.byId, counterpart);
  const groups = [...moved.values()].toSorted((x, y) => y.count - x.count);
  const lists = [added, removed, changed, groups];
  return {
    status: lists.some((list) => list.length > 0) ? "different" : "identical",
    ...(looksUnrelated(from, to, pairs.length) ? { hint: UNRELATED_HINT } : {}),
    from: describeSide(from),
    to: describeSide(to),
    counts: {
      added: added.length,
      removed: removed.length,
      changed: changed.length,
      moved: groups.reduce((sum, { count }) => sum + count, 0),
    },
    truncated:
      from.snapshot.truncated ||
      to.snapshot.truncated ||
      lists.some((list) => list.length > MAX_LISTED),
    added: added.slice(0, MAX_LISTED),
    removed: removed.slice(0, MAX_LISTED),
    changed: changed.slice(0, MAX_LISTED),
    moved: groups.slice(0, MAX_LISTED),
  };
};
