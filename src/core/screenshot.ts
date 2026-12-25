import type { Sharp } from "sharp";

import { MoonvyError } from "../errors";
import type { DesignData } from "../types/moonvy";
import { asRecord } from "../utils/record";
import { loadSharp } from "../utils/sharp";
import { fetchAsset, resolveAssetSource, type AssetDependencies } from "./assets";
import { getRect, relativeMetrics } from "./genome/layout";
import type { GenomeReader } from "./genome/reader";
import { ASPECT_TOLERANCE, idOf } from "./locate";

export interface Screenshot {
  name: string;
  /** 快照实际所属的图层；文件预览为 null。 */
  sourceNodeId: string | null;
  /** 图片范围是否恰好等于所请求的图层；超出画板或无法定位时为 false。 */
  exact: boolean;
  /** 从祖先图层的快照中裁剪得到，会包含与之重叠的其他图层。 */
  cropped?: true;
  /** 明确返回的是图层本身、祖先裁剪，还是完整祖先/文件预览。 */
  renderedScope: "node" | "ancestor-crop" | "ancestor-full" | "file-preview";
  width: number;
  height: number;
  data: Buffer;
}

interface Region {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * 图层在祖先快照中的像素区域。途中有旋转或翻转、快照比例与祖先图层不符、
 * 或图层完全在快照之外时返回 null，此时裁剪会得到错误的画面。
 */
const locateInSnapshot = (
  nodeId: string,
  ownerId: string,
  snapshot: { width: number; height: number },
  reader: Pick<GenomeReader, "findNode">,
): { region: Region; complete: boolean } | null => {
  let current = reader.findNode(nodeId);
  if (!current) return null;
  const { width, height } = getRect(current.node);
  let x = 0;
  let y = 0;
  while (current && idOf(current.node) !== ownerId) {
    if (Object.values(asRecord(current.node.transform)).some(Boolean) || !current.parent) {
      return null;
    }
    const { relativeX, relativeY } = relativeMetrics(current.node, current.parent);
    x += relativeX;
    y += relativeY;
    current = reader.findNode(idOf(current.parent));
  }
  if (!current) return null;

  const owner = getRect(current.node);
  if (owner.width <= 0 || owner.height <= 0) return null;
  const scale = snapshot.width / owner.width;
  if (Math.abs(snapshot.height / owner.height / scale - 1) > ASPECT_TOLERANCE) return null;

  const left = Math.max(0, Math.round(x * scale));
  const top = Math.max(0, Math.round(y * scale));
  const right = Math.min(snapshot.width, Math.round((x + width) * scale));
  const bottom = Math.min(snapshot.height, Math.round((y + height) * scale));
  if (right <= left || bottom <= top) return null;
  // 允许 1px 误差，否则贴边图层会因小数坐标被判为不完整。
  const complete =
    x * scale >= -1 &&
    y * scale >= -1 &&
    (x + width) * scale <= snapshot.width + 1 &&
    (y + height) * scale <= snapshot.height + 1;
  return { region: { left, top, width: right - left, height: bottom - top }, complete };
};

/** 最长边，或分别限制宽高。 */
export type ScreenshotSize = number | { width: number; height: number };

/** 下载图层快照或文件预览，裁剪到所请求的图层，并缩小到指定范围内。 */
const render = async (
  design: Pick<DesignData, "genome" | "node">,
  nodeId: string,
  size: ScreenshotSize,
  deps: AssetDependencies,
  format: "jpeg" | "png",
): Promise<Screenshot> => {
  const sharp = await loadSharp();
  const asset = resolveAssetSource(design, nodeId, { type: "snapshot" }, deps.reader);
  const { bytes } = await fetchAsset(
    asset.url,
    deps.fetchImpl,
    deps.assetCache,
    deps.assetInflight,
  );
  const requested = deps.reader.findNode(nodeId)?.node;
  const { width, height } = typeof size === "number" ? { width: size, height: size } : size;
  try {
    const isOwn =
      asset.ownerId === null || (requested !== undefined && asset.ownerId === idOf(requested));
    const located = isOwn
      ? null
      : locateInSnapshot(nodeId, asset.ownerId ?? "", await sharp(bytes).metadata(), deps.reader);
    const image = located ? sharp(bytes).extract(located.region) : sharp(bytes);
    const resized = image
      .resize(width, height, { fit: "inside", withoutEnlargement: true })
      .flatten({ background: "#ffffff" });
    const { data, info } = await (format === "png" ? resized.png() : toJpeg(resized)).toBuffer({
      resolveWithObject: true,
    });
    return {
      name: asset.name,
      sourceNodeId: asset.ownerId,
      exact: isOwn || located?.complete === true,
      ...(located ? { cropped: true as const } : {}),
      renderedScope:
        asset.ownerId === null
          ? "file-preview"
          : isOwn
            ? "node"
            : located
              ? "ancestor-crop"
              : "ancestor-full",
      width: info.width,
      height: info.height,
      data,
    };
  } catch (cause) {
    throw new MoonvyError("DECODE_ERROR", "The snapshot is not a readable image.", { cause });
  }
};

/** 关闭色度抽样，保证小号彩色文字清晰。 */
export const toJpeg = (image: Sharp): Sharp =>
  image.jpeg({ quality: 85, chromaSubsampling: "4:4:4" });

/** 返回 JPEG 截图。 */
export const getScreenshot = (
  design: Pick<DesignData, "genome" | "node">,
  nodeId: string,
  size: ScreenshotSize,
  deps: AssetDependencies,
): Promise<Screenshot> => render(design, nodeId, size, deps, "jpeg");

/** 缩到最长边以内后，宽度低于该比例的长图看不清文字，需要分段。 */
const MIN_WIDTH_RATIO = 0.35;
/** 分段时的宽度与最长边之比。 */
const SEGMENT_WIDTH_RATIO = 0.5;
/** 单次返回的段数上限，避免长页面占满模型上下文。 */
const MAX_SEGMENTS = 6;
/** 尾段不足一段的该比例时并入上一段，避免单独返回一条几乎没有内容的图。 */
const MIN_TAIL_RATIO = 0.15;
const MAX_SEGMENTED_HEIGHT = 60_000;

export interface SegmentedScreenshot extends Omit<Screenshot, "data"> {
  /** 从上到下的分段；没有拆分时只有一段。`y` 以缩放后的整图为准。 */
  images: { y: number; height: number; data: Buffer }[];
  /** 总段数，可能多于 `images`。 */
  segments: number;
}

/** 同 `getScreenshot`，但长图按宽度缩放并拆成多段，否则 750×6000 的页面只剩 128px 宽。 */
export const getSegmentedScreenshot = async (
  design: Pick<DesignData, "genome" | "node">,
  nodeId: string,
  maxDimension: number,
  deps: AssetDependencies,
  firstSegment = 1,
): Promise<SegmentedScreenshot> => {
  const { data, ...shot } = await getScreenshot(design, nodeId, maxDimension, deps);
  const isTooNarrow = shot.height >= maxDimension && shot.width < maxDimension * MIN_WIDTH_RATIO;
  const page = isTooNarrow
    ? await render(
        design,
        nodeId,
        { width: Math.round(maxDimension * SEGMENT_WIDTH_RATIO), height: MAX_SEGMENTED_HEIGHT },
        deps,
        "png",
      )
    : null;
  const segments = page ? Math.max(1, Math.ceil(page.height / maxDimension - MIN_TAIL_RATIO)) : 1;
  if (firstSegment > segments) {
    throw new MoonvyError("VALIDATION", `The screenshot only has ${segments} segment(s).`);
  }
  if (!page) return { ...shot, images: [{ y: 0, height: shot.height, data }], segments };
  const sharp = await loadSharp();
  const count = Math.min(MAX_SEGMENTS, segments - firstSegment + 1);
  const images = await Promise.all(
    Array.from({ length: count }, async (_, index) => {
      const y = (firstSegment - 1 + index) * maxDimension;
      const isLast = firstSegment + index === segments;
      const height = isLast ? page.height - y : maxDimension;
      const region = { left: 0, top: y, width: page.width, height };
      return { y, height, data: await toJpeg(sharp(page.data).extract(region)).toBuffer() };
    }),
  );
  return { ...shot, width: page.width, height: page.height, images, segments };
};
