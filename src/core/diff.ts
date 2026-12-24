import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { TRAVERSAL_LIMITS } from "../constants";
import { MoonvyError } from "../errors";
import type { DesignData } from "../types/moonvy";
import { DEFAULT_UNIT_CONFIG, type DesignMeta, type LayerTreeNode } from "../types/style";
import { readJsonIfExists } from "../utils/fs";
import { asRecord, isRecord, stringify } from "../utils/record";
import { redact } from "../utils/redact";
import { workspaceDataDir } from "./catalog";
import { createGenomeReader, type GenomeReader } from "./genome/reader";

export type FieldValue = string | number;

export interface SnapshotLayer {
  id: string;
  parentId: string | null;
  name: string;
  type: string;
  /** 可比较的属性，长度单位固定为源 px，与平台和单位配置无关。 */
  fields: Record<string, FieldValue>;
}

export interface DesignSnapshot {
  schema: 1;
  name: string;
  url: string;
  savedAt: string;
  version: DesignMeta["version"];
  /** 超出遍历上限，快照不完整。 */
  truncated: boolean;
  layers: SnapshotLayer[];
}

export interface LayerRef {
  id: string;
  name: string;
  /** 从画板到该图层的名称路径。 */
  path: string;
}

export type FieldChanges = Record<string, { from: FieldValue | null; to: FieldValue | null }>;

export interface DesignDiff {
  added: (LayerRef & { layers: number })[];
  removed: (LayerRef & { layers: number })[];
  changed: (LayerRef & { changes: FieldChanges })[];
}

export interface DiffResult {
  status: "baseline_created" | "unchanged" | "changed";
  snapshotPath: string;
  /** 是否已把当前版本保存为新的基准。 */
  baselineSaved: boolean;
  version: { from: DesignMeta["version"] | null; to: DesignMeta["version"] };
  baselineSavedAt: string | null;
  counts: { added: number; removed: number; changed: number };
  /** 列表因数量上限被截断，或快照本身不完整。 */
  truncated: boolean;
  diff: DesignDiff;
}

/** 每类改动最多返回的条数，总数见 `counts`。 */
export const MAX_LISTED = 100;
const GEOMETRY_KEYS = new Set(["left", "top", "width", "height", "position"]);

const fieldsOf = (node: LayerTreeNode, reader: GenomeReader): SnapshotLayer["fields"] => {
  const { style } = node;
  const slices = Object.values(asRecord(reader.findNode(node.id)?.node.slices)).map((slice) =>
    stringify(asRecord(slice).id),
  );
  const segments = style?.typography?.segments ?? [];
  const css = Object.entries(style?.css ?? {}).filter(([key]) => !GEOMETRY_KEYS.has(key));
  const images = style?.fills.filter((fill) => fill.startsWith("image:")) ?? [];
  return {
    x: node.relativeX,
    y: node.relativeY,
    width: node.width,
    height: node.height,
    ...(node.text ? { text: node.text } : {}),
    ...(node.component ? { component: node.component } : {}),
    ...(slices.length > 0 ? { slice: slices.join(",") } : {}),
    ...(images.length > 0 ? { images: images.join(",") } : {}),
    ...(segments.length > 1 ? { segments: JSON.stringify(segments) } : {}),
    ...Object.fromEntries(css),
  };
};

/** 生成设计稿（或其中一个图层）的快照；切图内部的图形不展开，其变化由切图 ID 反映。 */
export const createSnapshot = (design: DesignData, nodeId?: string): DesignSnapshot => {
  // 固定用 px：若沿用服务配置，修改单位设置后所有图层都会被误报为改动。
  const reader = createGenomeReader(design.genome, { ...DEFAULT_UNIT_CONFIG, cssUnit: "px" });
  const { tree, truncated } = reader.buildTree({
    nodeId,
    maxDepth: TRAVERSAL_LIMITS.hardMaxDepth,
    maxNodes: TRAVERSAL_LIMITS.hardMaxNodes,
    collapseSlices: true,
  });
  const layers: SnapshotLayer[] = [];
  const visit = (node: LayerTreeNode, parentId: string | null): void => {
    layers.push({
      id: node.id,
      parentId,
      name: node.name,
      type: node.type,
      fields: fieldsOf(node, reader),
    });
    for (const child of node.children ?? []) visit(child, node.id);
  };
  for (const page of tree) visit(page, null);
  const meta = reader.extractDesignMeta(design.node);
  const snapshot: DesignSnapshot = {
    schema: 1,
    name: meta.title,
    url: design.ids.cleanUrl,
    savedAt: new Date().toISOString(),
    version: meta.version,
    truncated,
    layers,
  };
  // 落盘内容需要脱敏；比较前就处理，否则脱敏过的基准会与当前内容不一致。
  return redact(snapshot) as DesignSnapshot;
};

export const indexById = (snapshot: DesignSnapshot): Map<string, SnapshotLayer> =>
  new Map(snapshot.layers.map((layer) => [layer.id, layer]));

export const refOf = (
  layer: SnapshotLayer,
  layers: ReadonlyMap<string, SnapshotLayer>,
): LayerRef => {
  const names: string[] = [];
  const seen = new Set<string>();
  for (let current: SnapshotLayer | undefined = layer; current && !seen.has(current.id);) {
    seen.add(current.id);
    names.unshift(current.name);
    current = current.parentId === null ? undefined : layers.get(current.parentId);
  }
  return { id: layer.id, name: layer.name, path: names.join(" / ") };
};

/** 只在 `own` 中存在的图层；整组新增或删除时只列最外层，附带组内图层数。 */
export const onlyIn = (
  own: ReadonlyMap<string, SnapshotLayer>,
  other: { has: (id: string) => boolean },
): DesignDiff["added"] => {
  const roots = new Map<string, DesignDiff["added"][number]>();
  // 图层按父在前、子在后的顺序保存，子图层总能找到父图层所属的最外层。
  const rootOf = new Map<string, string>();
  for (const layer of own.values()) {
    if (other.has(layer.id)) continue;
    const root = layer.parentId === null ? undefined : rootOf.get(layer.parentId);
    const entry = root === undefined ? undefined : roots.get(root);
    if (root !== undefined && entry) {
      entry.layers += 1;
      rootOf.set(layer.id, root);
    } else {
      rootOf.set(layer.id, layer.id);
      roots.set(layer.id, { ...refOf(layer, own), layers: 1 });
    }
  }
  return [...roots.values()];
};

/**
 * 两个 `slice` 字段是否为同一张图。月维每次导出 SVG 都会生成新的内部 ID，
 * 哈希随之改变，而画面没有变化，因此任一格式的文件相同即可。
 */
const isSameSlice = (a: FieldValue | null, b: FieldValue | null): boolean => {
  const files = new Set(String(a ?? "").split(","));
  return String(b ?? "")
    .split(",")
    .some((file) => file !== "" && files.has(file));
};

/** 取值不同的字段；只有一方有的字段，另一方为 null。 */
export const changesBetween = (
  from: Record<string, FieldValue | null>,
  to: Record<string, FieldValue | null>,
): FieldChanges => {
  const changes: FieldChanges = {};
  for (const key of new Set([...Object.keys(from), ...Object.keys(to)])) {
    const [a, b] = [from[key] ?? null, to[key] ?? null];
    if (a !== b && !(key === "slice" && isSameSlice(a, b))) changes[key] = { from: a, to: b };
  }
  return changes;
};

/** 按图层 ID 比较两份快照。 */
export const compareSnapshots = (before: DesignSnapshot, after: DesignSnapshot): DesignDiff => {
  const previous = indexById(before);
  const current = indexById(after);
  const changed: DesignDiff["changed"] = [];
  for (const layer of current.values()) {
    const old = previous.get(layer.id);
    if (!old) continue;
    const changes = changesBetween(
      { ...old.fields, type: old.type, parent: old.parentId },
      { ...layer.fields, type: layer.type, parent: layer.parentId },
    );
    if (Object.keys(changes).length > 0) changed.push({ ...refOf(layer, current), changes });
  }
  return { added: onlyIn(current, previous), removed: onlyIn(previous, current), changed };
};

const readBaseline = async (path: string): Promise<DesignSnapshot | null> => {
  const raw = await readJsonIfExists(path);
  if (raw === undefined) return null;
  if (!isRecord(raw) || raw.schema !== 1 || !Array.isArray(raw.layers)) {
    throw new MoonvyError("DECODE_ERROR", `${path} has an unexpected format; delete it to reset.`);
  }
  return raw as unknown as DesignSnapshot;
};

/**
 * 与 `<workspaceDir>/.moonvy-mcp/snapshots/` 中的基准比较。没有基准时保存当前版本；
 * 已有基准时只在 `saveBaseline` 为 true 时更新，避免改动还没实现就丢失对比依据。
 */
export const diffDesign = async (
  workspaceDir: string,
  design: DesignData,
  saveBaseline = false,
): Promise<DiffResult> => {
  const fileId = stringify(design.ids.fileId ?? design.ids.dirId);
  const path = join(
    workspaceDataDir(workspaceDir),
    "snapshots",
    `${encodeURIComponent(fileId)}.json`,
  );
  const baseline = await readBaseline(path);
  const current = createSnapshot(design);
  const baselineSaved = saveBaseline || baseline === null;
  if (baselineSaved) {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, `${JSON.stringify(current)}\n`, "utf8");
  }

  const { added, removed, changed }: DesignDiff = baseline
    ? compareSnapshots(baseline, current)
    : { added: [], removed: [], changed: [] };
  const lists = [added, removed, changed];
  return {
    status: !baseline
      ? "baseline_created"
      : lists.some((list) => list.length > 0)
        ? "changed"
        : "unchanged",
    snapshotPath: path,
    baselineSaved,
    version: { from: baseline?.version ?? null, to: current.version },
    baselineSavedAt: baseline?.savedAt ?? null,
    counts: { added: added.length, removed: removed.length, changed: changed.length },
    truncated:
      current.truncated ||
      baseline?.truncated === true ||
      lists.some((list) => list.length > MAX_LISTED),
    diff: {
      added: added.slice(0, MAX_LISTED),
      removed: removed.slice(0, MAX_LISTED),
      changed: changed.slice(0, MAX_LISTED),
    },
  };
};
