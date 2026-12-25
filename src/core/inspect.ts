import { MoonvyError } from "../errors";
import type { DesignData, GenomeNode } from "../types/moonvy";
import type { LayerTreeNode, Rect } from "../types/style";
import { roundTo } from "../utils/number";
import { stringify } from "../utils/record";
import { loadSharp } from "../utils/sharp";
import { fetchAsset, resolveAssetSource, resolveFileAsset, type AssetDependencies } from "./assets";
import { getRect } from "./genome/layout";
import type { GenomeReader } from "./genome/reader";
import { ASPECT_TOLERANCE, idOf, locateInPage, overlapOf, placeLayers } from "./locate";
import { toJpeg } from "./screenshot";

/** 按坐标（源 px，以画板左上角为原点）或按图层选择要看的区域。 */
export type InspectTarget =
  | { region: Rect; frameId?: string; nodeIds?: undefined }
  | { nodeIds: readonly string[]; region?: undefined };

export interface InspectedLayer extends Rect {
  /** 与标注图上的编号一致。 */
  number: number;
  id: string;
  name: string;
  type: string;
  text?: string;
}

export interface Inspection {
  /** 画面看不清或编号不全时，提示模型如何重新调用。 */
  hint?: string;
  frame: { id: string; name: string };
  /** 实际返回的区域，源 px。 */
  region: Rect;
  width: number;
  height: number;
  /** 图片像素与源 px 之比。 */
  scale: number;
  layers: InspectedLayer[];
  /** 区域内没有编号的图层数，因数量上限省略。 */
  omittedLayers: number;
  /** 位置不可靠、因此没有画框的图层。 */
  notMarked: { id: string; name: string; reason: string }[];
  clean: Buffer;
  marked: Buffer;
}

type Mark = Omit<InspectedLayer, "number">;

/** 编号再多就会互相遮挡，看不清画面。 */
export const MAX_MARKS = 30;
/** 按图层选取时四周留出的画面，源 px。 */
const MARGIN = 16;
/** 小区域最多放大的倍数，让编号不至于盖住内容。 */
const MAX_ENLARGE = 4;
/** 低于该倍率时，常见字号的文字已经看不清。 */
const MIN_READABLE_SCALE = 0.5;
const COLORS = ["#d50000", "#2962ff", "#00802b", "#aa00ff", "#c43e00", "#00697a"] as const;
/** 编号为避让最多右移的格数。 */
const MAX_BADGE_SHIFT = 4;
const BADGE = { height: 18, digit: 9, padding: 4 } as const;

const round = (value: number): number => roundTo(value, 2) ?? 0;
const roundBox = ({ x, y, width, height }: Rect): Rect => ({
  x: round(x),
  y: round(y),
  width: round(width),
  height: round(height),
});

const intersect = (a: Rect, b: Rect): Rect | null => {
  const [x, y] = [Math.max(a.x, b.x), Math.max(a.y, b.y)];
  const width = Math.min(a.x + a.width, b.x + b.width) - x;
  const height = Math.min(a.y + a.height, b.y + b.height) - y;
  return width > 0 && height > 0 ? { x, y, width, height } : null;
};

const markOf = (
  { id, name, type, text }: Pick<LayerTreeNode, "id" | "name" | "type"> & { text?: string | null },
  box: Rect,
): Mark => ({
  id,
  name,
  type,
  ...roundBox(box),
  ...(text ? { text } : {}),
});

/** 指定图层的位置；任何一个无法确定都直接报错，否则编号会对错图层。 */
const locateRequested = (
  nodeIds: readonly string[],
  reader: GenomeReader,
): { page: GenomeNode; marks: Mark[] } => {
  let page: GenomeNode | undefined;
  const marks = [...new Set(nodeIds)].map((nodeId): Mark => {
    const node = reader.findNode(nodeId)?.node;
    const located = locateInPage(nodeId, reader);
    if (!node || !located) throw reader.nodeNotFound(nodeId);
    if (located.transformed) {
      throw new MoonvyError(
        "VALIDATION",
        `Layer ${nodeId} is rotated or flipped, or lies inside such a layer, so its area is unknown. Pass region instead.`,
      );
    }
    page ??= located.page;
    if (page !== located.page) {
      throw new MoonvyError("VALIDATION", "All nodeIds must be in the same artboard.");
    }
    const text = reader.extractNodeStyle(node).typography?.text;
    return markOf(
      { id: idOf(node), name: stringify(node.name), type: stringify(node.type), text },
      located.box,
    );
  });
  if (!page) throw new MoonvyError("VALIDATION", "nodeIds must not be empty.");
  return { page, marks };
};

/** 坐标以画板为准；有多个画板时必须指明，否则会截错画面。 */
const pageOf = (frameId: string | undefined, reader: GenomeReader): GenomeNode => {
  const pages = reader.pagesInScope(frameId);
  const [page] = pages;
  if (!page || pages.length > 1) {
    throw new MoonvyError(
      "VALIDATION",
      `The design has ${pages.length} artboards; pass the frameId that region refers to.`,
    );
  }
  return page;
};

/**
 * 区域内最内层的图层。只标最内层：分组与其内容的边框重叠，会看不清编号。
 * 盖住整个区域的背景同样不标。
 */
const layersInRegion = (
  page: GenomeNode,
  region: Rect,
  reader: GenomeReader,
): { marks: Mark[]; notMarked: Inspection["notMarked"] } => {
  const placed = placeLayers(idOf(page), 1, reader, true);
  const known = new Set(placed.map(({ node }) => node.id));
  const marks: Mark[] = [];
  const notMarked: Inspection["notMarked"] = [];
  for (const { node, box } of placed) {
    const overlap = overlapOf(region, box);
    if (overlap <= 0) continue;
    for (const child of node.children ?? []) {
      if (known.has(child.id)) continue;
      // 旋转后的画面不会超出以中心为圆心、半条对角线为半径的圆。
      const radius = Math.hypot(child.width, child.height) / 2;
      const around = {
        x: box.x + child.relativeX + child.width / 2 - radius,
        y: box.y + child.relativeY + child.height / 2 - radius,
        width: radius * 2,
        height: radius * 2,
      };
      if (overlapOf(region, around) > 0) {
        notMarked.push({ id: child.id, name: child.name, reason: "rotated or flipped" });
      }
    }
    const isLeaf = !node.children?.length;
    // 只露出一角的图层属于旁边的内容。
    const isMostlyInside = overlap >= (box.width * box.height) / 2;
    const isBackdrop = overlap >= region.width * region.height * 0.99;
    if (!isLeaf || !isMostlyInside || isBackdrop) continue;
    marks.push(markOf(node, box));
  }
  return { marks, notMarked };
};

/** 编号框；编号优先放在框外，并避开已有编号，以免遮住内容。 */
const drawMarks = (
  marks: readonly InspectedLayer[],
  region: Rect,
  scale: number,
  size: { width: number; height: number },
): Buffer => {
  const badges: Rect[] = [];
  const shapes = marks.map((mark) => {
    const color = COLORS[(mark.number - 1) % COLORS.length];
    const x = (mark.x - region.x) * scale;
    const y = (mark.y - region.y) * scale;
    const width = String(mark.number).length * BADGE.digit + BADGE.padding * 2;
    const start: Rect = {
      x: Math.min(Math.max(0, x), size.width - width),
      y: y >= BADGE.height ? y - BADGE.height : Math.max(0, y),
      width,
      height: BADGE.height,
    };
    // 离框太远会被当成别处的编号；附近没有空位时宁可重叠。
    const badge =
      Array.from({ length: MAX_BADGE_SHIFT + 1 }, (_, step) => ({
        ...start,
        x: start.x + step * width,
      })).find(
        (slot) =>
          slot.x + width <= size.width && !badges.some((other) => overlapOf(slot, other) > 0),
      ) ?? start;
    badges.push(badge);
    return [
      `<rect x="${x}" y="${y}" width="${mark.width * scale}" height="${mark.height * scale}" fill="none" stroke="${color}" stroke-width="2"/>`,
      `<rect x="${badge.x}" y="${badge.y}" width="${width}" height="${BADGE.height}" fill="${color}"/>`,
      // 只写编号：图层名需要中文字体，部分系统没有。
      `<text x="${badge.x + BADGE.padding}" y="${badge.y + 14}" font-size="15" font-family="Arial, Helvetica, sans-serif" fill="#ffffff">${mark.number}</text>`,
    ].join("");
  });
  return Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size.width}" height="${size.height}">${shapes.join("")}</svg>`,
  );
};

/** 包含全部图层并在四周留出画面的范围。 */
const areaAround = (marks: readonly Mark[]): Rect => {
  const x = Math.min(...marks.map((mark) => mark.x)) - MARGIN;
  const y = Math.min(...marks.map((mark) => mark.y)) - MARGIN;
  const right = Math.max(...marks.map((mark) => mark.x + mark.width)) + MARGIN;
  const bottom = Math.max(...marks.map((mark) => mark.y + mark.height)) + MARGIN;
  return { x, y, width: right - x, height: bottom - y };
};

/** 下载画板的渲染图；画板没有自己的快照时，只有单画板的整稿预览才能代替。 */
const fetchPagePicture = async (
  design: Pick<DesignData, "genome" | "node">,
  page: GenomeNode,
  { reader, fetchImpl, assetCache, assetInflight }: AssetDependencies & { reader: GenomeReader },
): Promise<Uint8Array> => {
  const hasOwnSnapshot = Boolean(page.snapshot ?? page.snapshotPreview);
  if (!hasOwnSnapshot && reader.pages.length > 1) {
    throw new MoonvyError(
      "NOT_FOUND",
      "This artboard has no rendered picture of its own, and the design preview shows several artboards.",
    );
  }
  const { url } = hasOwnSnapshot
    ? resolveAssetSource(design, idOf(page), { type: "snapshot" }, reader)
    : resolveFileAsset(design.node, "snapshot");
  return (await fetchAsset(url, fetchImpl, assetCache, assetInflight)).bytes;
};

/** 从画板渲染图中裁出 `region` 并缩放到 `maxDimension` 以内，小区域会放大。 */
const cropRegion = async (
  picture: Uint8Array,
  pageBox: Rect,
  region: Rect,
  maxDimension: number,
): Promise<{ image: Buffer; width: number; height: number }> => {
  const sharp = await loadSharp();
  const source = await sharp(picture).metadata();
  const density = source.width / pageBox.width;
  // 尺寸不符的快照无法换算坐标，裁剪会得到错误的画面。
  if (Math.abs(source.height / pageBox.height / density - 1) > ASPECT_TOLERANCE) {
    throw new MoonvyError(
      "VALIDATION",
      "The rendered preview does not have the artboard's proportions, so positions in it are unknown. Use moonvy_get_screenshot instead.",
    );
  }
  const left = Math.min(source.width - 1, Math.floor(region.x * density));
  const top = Math.min(source.height - 1, Math.floor(region.y * density));
  const crop = {
    left,
    top,
    width: Math.min(source.width - left, Math.max(1, Math.round(region.width * density))),
    height: Math.min(source.height - top, Math.max(1, Math.round(region.height * density))),
  };
  const zoom = Math.min(MAX_ENLARGE, maxDimension / Math.max(crop.width, crop.height));
  const width = Math.max(1, Math.round(crop.width * zoom));
  const height = Math.max(1, Math.round(crop.height * zoom));
  const image = await sharp(picture)
    .extract(crop)
    .resize(width, height, { fit: "fill" })
    .flatten({ background: "#ffffff" })
    .png()
    .toBuffer();
  return { image, width, height };
};

/**
 * 裁出画板中的一块区域，返回原图和带编号的标注图。
 * 抛出 `VALIDATION`、`NOT_FOUND`、`DECODE_ERROR` 及取图错误。
 */
export const inspectRegion = async (
  design: Pick<DesignData, "genome" | "node">,
  target: InspectTarget,
  maxDimension: number,
  deps: AssetDependencies & { reader: GenomeReader },
): Promise<Inspection> => {
  const { reader } = deps;
  const requested = target.nodeIds ? locateRequested(target.nodeIds, reader) : null;
  const page = requested?.page ?? pageOf(target.region ? target.frameId : undefined, reader);
  const pageBox = { ...getRect(page), x: 0, y: 0 };
  const area = requested ? areaAround(requested.marks) : target.region;
  const region = area && intersect(area, pageBox);
  if (!region) {
    throw new MoonvyError(
      "VALIDATION",
      `The area is outside the artboard, which is ${pageBox.width}x${pageBox.height}.`,
    );
  }

  const sharp = await loadSharp();
  const picture = await fetchPagePicture(design, page, deps);
  const { marks, notMarked } = requested
    ? { marks: requested.marks, notMarked: [] }
    : layersInRegion(page, region, reader);
  const layers = marks.slice(0, MAX_MARKS).map((mark, index) => ({ number: index + 1, ...mark }));
  const omittedLayers = marks.length - layers.length;
  try {
    const { image, width, height } = await cropRegion(picture, pageBox, region, maxDimension);
    const scale = width / region.width;
    const overlay = drawMarks(layers, region, scale, { width, height });
    const [clean, marked] = await Promise.all([
      toJpeg(sharp(image)).toBuffer(),
      toJpeg(sharp(image).composite([{ input: overlay }])).toBuffer(),
    ]);
    const isCrowded = omittedLayers > 0 || scale < MIN_READABLE_SCALE;
    return {
      ...(isCrowded
        ? {
            hint: `This area is too large or crowded to read reliably. Call again with several smaller regions, each at most ${maxDimension}x${maxDimension} source px and smaller where layers are dense.`,
          }
        : {}),
      frame: { id: idOf(page), name: stringify(page.name) },
      region: roundBox(region),
      width,
      height,
      scale: roundTo(scale) ?? scale,
      layers,
      omittedLayers,
      notMarked,
      clean,
      marked,
    };
  } catch (cause) {
    if (cause instanceof MoonvyError) throw cause;
    throw new MoonvyError("DECODE_ERROR", "The snapshot is not a readable image.", { cause });
  }
};
