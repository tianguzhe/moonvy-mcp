import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { STATUS_BAR_RE, TRAVERSAL_LIMITS } from "../constants";
import { MoonvyError } from "../errors";
import type { DesignData, GenomeNode } from "../types/moonvy";
import type { LayerTreeNode, ScopeOptions } from "../types/style";
import { asRecord, isRecord, stringify } from "../utils/record";
import { redact } from "../utils/redact";
import { resolveAssetSource } from "./assets";
import { workspaceDataDir } from "./catalog";
import { inferContainerFlow } from "./genome/flow";
import { getRect } from "./genome/layout";
import type { FoundNode, GenomeReader } from "./genome/reader";

/** 未标切图、因此没有源文件的图片或图标。 */
export interface MissingImage {
  nodeId: string;
  name: string;
  /** 从画板到该图层的名称路径，便于在月维中定位。 */
  path: string;
  /** 位图、由路径组成的图标、轮廓未知的单个形状，或通过 `nodeIds` 指出的图层。 */
  kind: "image" | "icon" | "shape" | "reported";
  width: number;
  height: number;
  /** 原始图片源仍然不可用；该字段只在带 design 上下文的响应中返回。 */
  sourceAvailable?: false;
  /** 原始切片是否可导出。缺图记录通常为 false。 */
  sliceAvailable?: false;
  /** 当前状态是否允许把该图层当作实现资源使用。 */
  implementationAllowed?: false;
  /** 当前状态是否允许把快照用于视觉对照。 */
  visualComparisonAllowed?: boolean;
  /** 是否有月维渲染快照可用于视觉参考，不代表可以当作原始资源使用。 */
  snapshotAvailable?: boolean;
  /** 提供快照的图层 ID，通常是包含该缺图的祖先画板。 */
  snapshotSourceNodeId?: string;
  /** 快照来自当前图层还是祖先图层。 */
  snapshotScope?: "node" | "ancestor";
}

export interface MissingImagesEntry {
  name: string;
  url: string;
  checkedAt: string;
  images: MissingImage[];
}

export interface MissingImagesFile {
  version: 1;
  note: string;
  /** 以设计文件 ID 为键。 */
  designs: Record<string, MissingImagesEntry>;
}

const FILENAME = "missing-images.json";
const NOTE =
  "这些图片和图标在月维中未标为切图，没有源文件，需要 UI 处理：请标为切图后重新上传。补齐前代码中只保留同尺寸空位，不使用近似图代替；由接口下发的动态图片可忽略。本文件由 moonvy_record_missing_images 生成。";

/**
 * 路径类图层的默认名称。月维不提供路径数据，矩形与路径的 `subType` 也相同，只能靠名称区分；
 * 椭圆和直线可以用 CSS 准确表达，不算缺图。`Fill 1`、`Stroke 1` 是导入 SVG 时路径的默认名称。
 */
const PATH_NAME_RE =
  /路径|形状|多边形|三角形|星形|钢笔|\b(path|shape|combined|polygon|triangle|star|vector|union|subtract)\b|\b(fill|stroke) \d+/i;

interface Artwork {
  /** 子树内只有图形，没有文字、切图或缺失的图片。 */
  pure: boolean;
  hasPath: boolean;
}

/**
 * 收集可见图层中没有源文件的图片和图标；已标切图的图层及其内容可以导出，不计入。
 * 图标取只含图形的最外层分组，避免把一个图标拆成多条路径记录。
 */
export const findMissingImages = (
  reader: Pick<GenomeReader, "buildTree" | "findNode">,
  scope: ScopeOptions = {},
  design?: Pick<DesignData, "genome" | "node">,
): { images: MissingImage[]; truncated: boolean } => {
  const { tree, truncated } = reader.buildTree({
    ...scope,
    maxDepth: TRAVERSAL_LIMITS.hardMaxDepth,
    maxNodes: TRAVERSAL_LIMITS.hardMaxNodes,
  });
  const images: MissingImage[] = [];
  const artwork = new Map<LayerTreeNode, Artwork>();
  const isPicture = (node: LayerTreeNode): boolean =>
    node.style?.fills.includes("image:unknown") === true || node.style?.maskImage === true;

  const classify = (node: LayerTreeNode): Artwork => {
    const children = (node.children ?? []).map(classify);
    const blocked =
      node.hasSlice === true ||
      node.type === "text" ||
      isPicture(node) ||
      STATUS_BAR_RE.test(node.name);
    const result: Artwork = {
      pure: !blocked && children.every((child) => child.pure),
      hasPath:
        children.length > 0
          ? children.some((child) => child.hasPath)
          : node.type === "layer" &&
            (node.style?.irregularShape === true || PATH_NAME_RE.test(node.name)),
    };
    artwork.set(node, result);
    return result;
  };
  tree.forEach(classify);

  /** 并排的多个图标应分别记录，而不是当作一整张图。 */
  const isIconRow = (node: LayerTreeNode): boolean =>
    (node.children ?? []).filter((child) => child.children && artwork.get(child)?.hasPath).length >
      1 && inferContainerFlow(node) !== null;

  const visit = (node: LayerTreeNode, parents: string[], isRoot: boolean): void => {
    if (node.hasSlice || STATUS_BAR_RE.test(node.name)) return;
    const path = [...parents, node.name];
    const add = (kind: MissingImage["kind"]): void => {
      images.push({
        nodeId: node.id,
        name: node.name,
        path: path.join(" / "),
        kind,
        width: node.width,
        height: node.height,
      });
    };
    if (isPicture(node)) {
      add("image");
    } else {
      const { pure, hasPath } = artwork.get(node) ?? { pure: false, hasPath: false };
      const isArtboard = isRoot && node.children !== undefined;
      if (pure && hasPath && !isArtboard && !isIconRow(node)) {
        add(node.style?.irregularShape ? "shape" : "icon");
        return;
      }
    }
    for (const child of node.children ?? []) visit(child, path, false);
  };
  for (const page of tree) visit(page, [], true);
  if (!design) return { images, truncated };
  const annotated = images.map((image) => {
    try {
      const snapshot = resolveAssetSource(design, image.nodeId, { type: "snapshot" }, reader);
      const snapshotSourceNodeId = snapshot.ownerId ?? undefined;
      return {
        ...image,
        sourceAvailable: false as const,
        sliceAvailable: false as const,
        implementationAllowed: false as const,
        visualComparisonAllowed: true,
        snapshotAvailable: true,
        ...(snapshotSourceNodeId ? { snapshotSourceNodeId } : {}),
        ...(snapshotSourceNodeId
          ? {
              snapshotScope:
                snapshotSourceNodeId === image.nodeId ? ("node" as const) : ("ancestor" as const),
            }
          : {}),
      };
    } catch {
      return {
        ...image,
        sourceAvailable: false as const,
        sliceAvailable: false as const,
        implementationAllowed: false as const,
        snapshotAvailable: false,
        visualComparisonAllowed: false,
      };
    }
  });
  return { images: annotated, truncated };
};

const isSliced = (node: GenomeNode): boolean => Object.keys(asRecord(node.slices)).length > 0;

/** 人工指出的缺图：自动识别依赖图层名称，会有遗漏。 */
const describeReported = (nodeId: string, reader: Pick<GenomeReader, "findNode">): MissingImage => {
  const found = reader.findNode(nodeId);
  if (!found) throw new MoonvyError("NOT_FOUND", `Node ${nodeId} was not found in the design.`);
  if (isSliced(found.node)) {
    throw new MoonvyError(
      "VALIDATION",
      `Node ${nodeId} is marked as a slice; export it with moonvy_export_slices instead.`,
    );
  }
  const names: string[] = [];
  for (let current: FoundNode | null = found; current;) {
    names.unshift(stringify(current.node.name));
    const { parent }: FoundNode = current;
    current = parent && reader.findNode(stringify(parent.id ?? parent.nodeId));
  }
  const { width, height } = getRect(found.node);
  return {
    nodeId: stringify(found.node.id ?? found.node.nodeId),
    name: stringify(found.node.name),
    path: names.join(" / "),
    kind: "reported",
    width,
    height,
  };
};

const readExisting = async (path: string): Promise<MissingImagesFile["designs"]> => {
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw error;
  }
  let designs: unknown;
  try {
    designs = (JSON.parse(raw) as Partial<MissingImagesFile> | null)?.designs;
  } catch (cause) {
    throw new MoonvyError("DECODE_ERROR", `${path} is not valid JSON; fix or delete it.`, {
      cause,
    });
  }
  // 结构不符时报错而不是当作空文件，避免覆盖用户内容。
  if (!isRecord(designs)) {
    throw new MoonvyError("DECODE_ERROR", `${path} has an unexpected format; fix or delete it.`);
  }
  return designs as MissingImagesFile["designs"];
};

/** Agent 可能并行记录多张设计稿，读改写需排队，否则会互相覆盖。 */
let writeQueue: Promise<unknown> = Promise.resolve();

/**
 * 把一张设计稿的缺图情况写入 `<workspaceDir>/.moonvy-mcp/missing-images.json`。
 * 只替换该设计稿的记录；图片补齐后记录自动移除。`nodeIds` 用于补充自动识别遗漏的图层，
 * 重新记录时会保留，直到该图层被标为切图或删除。
 */
export const recordMissingImages = async (
  workspaceDir: string,
  design: Pick<DesignData, "ids" | "node" | "genome">,
  reader: Pick<GenomeReader, "buildTree" | "findNode">,
  nodeIds: readonly string[] = [],
): Promise<{ path: string; count: number; images: MissingImage[]; truncated: boolean }> => {
  const dir = workspaceDataDir(workspaceDir);
  const path = join(dir, FILENAME);
  const { images: detected, truncated } = findMissingImages(reader, {}, design);
  const reported = nodeIds.map((nodeId) => describeReported(nodeId, reader));
  let images: MissingImage[] = [];
  const id = stringify(design.ids.fileId ?? design.ids.dirId);

  const update = async (): Promise<void> => {
    const { [id]: previous, ...others } = await readExisting(path);
    const kept = (previous?.images ?? []).filter((image) => {
      const node = image.kind === "reported" ? reader.findNode(image.nodeId)?.node : undefined;
      return node !== undefined && !isSliced(node);
    });
    // 同一图层以自动识别的结果为准。
    images = [
      ...new Map(
        [...kept, ...reported, ...detected].map((image) => [image.nodeId, image] as const),
      ).values(),
    ];
    if (images.length === 0 && !previous) return;
    const designs: MissingImagesFile["designs"] = { ...others };
    if (images.length > 0) {
      designs[id] = {
        name: stringify(design.node.name),
        url: design.ids.cleanUrl,
        checkedAt: new Date().toISOString(),
        images,
      };
    }
    const file: MissingImagesFile = { version: 1, note: NOTE, designs };
    await mkdir(dir, { recursive: true });
    await writeFile(path, `${JSON.stringify(redact(file), null, 2)}\n`, "utf8");
  };
  const runAfter = async (previous: Promise<unknown>): Promise<void> => {
    try {
      await previous;
    } catch {
      // 前一次失败已由其调用方处理，不影响本次写入。
    }
    await update();
  };
  const pending = runAfter(writeQueue);
  writeQueue = pending;
  await pending;
  return { path, count: images.length, images, truncated };
};
