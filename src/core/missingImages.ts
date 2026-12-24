import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import {
  MISSING_MARKER,
  MISSING_PLACEHOLDER_COLOR,
  STATUS_BAR_RE,
  TRAVERSAL_LIMITS,
} from "../constants";
import { MoonvyError } from "../errors";
import type { DesignData, GenomeNode } from "../types/moonvy";
import type { LayerTreeNode, ScopeOptions } from "../types/style";
import { createQueue } from "../utils/queue";
import { asRecord, getString, isRecord, records, stringify } from "../utils/record";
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
  /** 素材标识，来自图片指纹或组件 ID；相同即同一素材。数据中没有依据时省略，不作猜测。 */
  asset?: string;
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

/** 轮廓未知、可能不是矩形的图层，需对照截图确认；不确定就不标为缺图。 */
export type UnverifiedShape = Pick<MissingImage, "nodeId" | "name" | "path" | "width" | "height">;

export interface MissingImagesEntry {
  /** 设计稿所在的月维文件夹名，与 `name` 一起用于在月维中定位；查不到时省略。 */
  folder?: string;
  name: string;
  url: string;
  checkedAt: string;
  images: MissingImage[];
  unverified: UnverifiedShape[];
}

export interface MissingImagesFile {
  version: 1;
  note: string;
  /** 以设计文件 ID 为键。 */
  designs: Record<string, MissingImagesEntry>;
}

const FILENAME = "missing-images.json";
const NOTE = `按 folder（文件夹）和 name（设计稿）在月维中定位，path 是图层路径；asset 相同的是同一张图片或同一个组件。images 里的图片和图标在月维中未标为切图，没有源文件，需要 UI 处理：请标为切图后重新上传。补齐前代码中用同尺寸的 ${MISSING_PLACEHOLDER_COLOR} 色块占位，并留下 ${MISSING_MARKER} 标记，不使用近似图代替；由接口下发的动态图片可忽略。unverified 是轮廓待确认的图层，请对照截图，不是矩形的按缺图处理。本文件由 moonvy_record_missing_images 生成。`;

/**
 * 路径类图层的默认名称。月维不提供路径数据，矩形与路径的 `subType` 也相同，只能靠名称区分；
 * 椭圆和直线可以用 CSS 准确表达，不算缺图。`Fill 1`、`Stroke 1` 是导入 SVG 时路径的默认名称。
 */
const PATH_NAME_RE =
  /路径|形状|多边形|三角形|星形|钢笔|\b(path|shape|combined|polygon|triangle|star|vector|union|subtract)\b|\b(fill|stroke) \d+/i;

/** 同一张图片或同一个组件返回相同的标识。 */
const assetOf = (node: GenomeNode | undefined, kind: MissingImage["kind"]): string | undefined => {
  if (!node) return undefined;
  if (kind !== "image") {
    const masterId = getString(node.masterId);
    return masterId ? `component:${masterId}` : undefined;
  }
  // 叠加多张图片时，单个指纹不足以代表整个图层。
  const pictures = records(node.fills).filter(
    (fill) => fill.type === "image" && fill.visible !== false,
  );
  const imageRef = pictures.length === 1 ? getString(pictures[0]?.imageRef) : null;
  return imageRef ? `image:${imageRef}` : undefined;
};

/** 不同素材的数量；没有标识的图层各算一个。 */
export const countDistinct = (images: readonly Pick<MissingImage, "nodeId" | "asset">[]): number =>
  new Set(images.map((image) => image.asset ?? image.nodeId)).size;

interface Artwork {
  /** 子树内只有图形，没有文字、切图或缺失的图片。 */
  pure: boolean;
  hasPath: boolean;
}

/**
 * 收集可见图层中没有源文件的图片和图标；已标切图的图层及其内容可以导出，不计入。
 * 图标取只含图形的最外层分组，避免把一个图标拆成多条路径记录。
 * `isMapped` 的组件在代码中已有实现，其内部的图标和形状不算缺失；图片是内容，仍然要报。
 * 起点会展开给模型看，即使已有实现也照常检查。
 */
export const findMissingImages = (
  reader: Pick<GenomeReader, "buildTree" | "findNode">,
  scope: ScopeOptions = {},
  design?: Pick<DesignData, "genome" | "node">,
  isMapped: (component: string) => boolean = () => false,
): { images: MissingImage[]; unverified: UnverifiedShape[]; truncated: boolean } => {
  const { tree, truncated } = reader.buildTree({
    ...scope,
    maxDepth: TRAVERSAL_LIMITS.hardMaxDepth,
    maxNodes: TRAVERSAL_LIMITS.hardMaxNodes,
  });
  const images: MissingImage[] = [];
  const unverified: UnverifiedShape[] = [];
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
            (node.style?.irregularShape === true ||
              // 细到 2px 以内的路径是分割线，轮廓无关紧要，与 `outlineUnverified` 的阈值一致。
              (PATH_NAME_RE.test(node.name) && Math.min(node.width, node.height) > 2)),
    };
    artwork.set(node, result);
    return result;
  };
  tree.forEach(classify);

  /** 并排的多个图标应分别记录，而不是当作一整张图。 */
  const isIconRow = (node: LayerTreeNode): boolean =>
    (node.children ?? []).filter((child) => child.children && artwork.get(child)?.hasPath).length >
      1 && inferContainerFlow(node) !== null;

  const visit = (
    node: LayerTreeNode,
    parents: string[],
    isRoot: boolean,
    insideMapped = false,
  ): void => {
    if (node.hasSlice || STATUS_BAR_RE.test(node.name)) return;
    const inMapped =
      insideMapped || (!isRoot && node.component !== undefined && isMapped(node.component));
    const path = [...parents, node.name];
    const location: UnverifiedShape = {
      nodeId: node.id,
      name: node.name,
      path: path.join(" / "),
      width: node.width,
      height: node.height,
    };
    const add = (kind: MissingImage["kind"]): void => {
      const asset = assetOf(reader.findNode(node.id)?.node, kind);
      images.push({ ...location, kind, ...(asset ? { asset } : {}) });
    };
    if (isPicture(node)) {
      add("image");
    } else if (!inMapped) {
      const { pure, hasPath } = artwork.get(node) ?? { pure: false, hasPath: false };
      const isArtboard = isRoot && node.children !== undefined;
      if (pure && hasPath && !isArtboard && !isIconRow(node)) {
        add(node.style?.irregularShape ? "shape" : "icon");
        return;
      }
      if (node.style?.outlineUnverified) unverified.push(location);
    }
    for (const child of node.children ?? []) visit(child, path, false, inMapped);
  };
  for (const page of tree) visit(page, [], true);
  if (!design) return { images, unverified, truncated };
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
  return { images: annotated, unverified, truncated };
};

/**
 * 要求客户端最后向用户复述的缺图错误；没有问题时返回 undefined。
 * 列表会被 `maxChars` 裁剪，这里始终给出完整数量。
 */
export const missingImagesError = ({
  missing,
  distinct,
  unverified,
  folder,
  name,
  url,
  path,
}: {
  missing: number;
  distinct: number;
  unverified: number;
  folder: string | null;
  name: string;
  url: string;
  path?: string;
}): string | undefined => {
  if (missing + unverified === 0) return undefined;
  const design = folder ? `${folder} / ${name}` : name;
  const layers = (count: number): string => `${count} ${count === 1 ? "layer" : "layers"}`;
  return [
    ...(missing > 0
      ? [
          `ERROR [${design}] ${layers(missing)} without source artwork, ${distinct} distinct (missingImages; the same asset value means the same picture or component): draw each one as a solid ${MISSING_PLACEHOLDER_COLOR} box with a ${MISSING_MARKER} <layer ID> comment.`,
        ]
      : []),
    ...(unverified > 0
      ? [
          `CHECK [${design}] ${layers(unverified)} with an unverified outline (unverifiedShapes): compare each one with moonvy_get_screenshot; if it is not a rectangle or plain oval, treat it as missing artwork and pass its ID to moonvy_record_missing_images (nodeIds).`,
        ]
      : []),
    `End your final reply to the user with every missing layer under ERROR and every outline you could not confirm under CHECK, one line per distinct asset as "[${design}] layer path (layer ID): reason", adding the count and the other layer IDs when it repeats, followed by the design link ${url}.`,
    path
      ? `Full list: ${path}`
      : "Call moonvy_record_missing_images with workspaceDir to save the full list.",
  ].join(" ");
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
  const asset = assetOf(found.node, "reported");
  return {
    nodeId: stringify(found.node.id ?? found.node.nodeId),
    name: stringify(found.node.name),
    path: names.join(" / "),
    kind: "reported",
    width,
    height,
    ...(asset ? { asset } : {}),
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

const enqueue = createQueue();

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
  folder: string | null = null,
  isMapped?: (component: string) => boolean,
): Promise<{
  path: string;
  count: number;
  images: MissingImage[];
  unverified: UnverifiedShape[];
  truncated: boolean;
  error?: string;
}> => {
  const dir = workspaceDataDir(workspaceDir);
  const path = join(dir, FILENAME);
  const {
    images: detected,
    unverified: doubtful,
    truncated,
  } = findMissingImages(reader, {}, design, isMapped);
  const reported = nodeIds.map((nodeId) => describeReported(nodeId, reader));
  let images: MissingImage[] = [];
  let unverified: UnverifiedShape[] = [];
  const name = stringify(design.node.name);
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
    const missingIds = new Set(images.map((image) => image.nodeId));
    unverified = doubtful.filter((shape) => !missingIds.has(shape.nodeId));
    const hasFindings = images.length + unverified.length > 0;
    if (!hasFindings && !previous) return;
    const designs: MissingImagesFile["designs"] = { ...others };
    if (hasFindings) {
      designs[id] = {
        ...(folder ? { folder } : {}),
        name,
        url: design.ids.cleanUrl,
        checkedAt: new Date().toISOString(),
        images,
        unverified,
      };
    }
    const file: MissingImagesFile = { version: 1, note: NOTE, designs };
    await mkdir(dir, { recursive: true });
    await writeFile(path, `${JSON.stringify(redact(file), null, 2)}\n`, "utf8");
  };
  await enqueue(update);
  const error = missingImagesError({
    missing: images.length,
    distinct: countDistinct(images),
    unverified: unverified.length,
    folder,
    name,
    url: design.ids.cleanUrl,
    path,
  });
  return { path, count: images.length, ...(error ? { error } : {}), images, unverified, truncated };
};
