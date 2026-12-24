import sharp from "sharp";

import { MoonvyError } from "../errors";
import type { DesignData, GenomeNode } from "../types/moonvy";
import { asRecord } from "../utils/record";
import { fetchAsset, resolveAssetSource, type AssetDependencies } from "./assets";
import { getRect, relativeMetrics } from "./genome/layout";
import type { GenomeReader } from "./genome/reader";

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
  mimeType: "image/jpeg";
  data: Buffer;
}

interface Region {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** 快照与图层的宽高比允许的相对误差，仅用于吸收取整。 */
const ASPECT_TOLERANCE = 0.02;

const idOf = (node: GenomeNode): string => String(node.id ?? node.nodeId);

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

/** 下载图层快照或文件预览，裁剪到所请求的图层，并缩小到适合模型查看的尺寸。 */
export const getScreenshot = async (
  design: Pick<DesignData, "genome" | "node">,
  nodeId: string,
  maxDimension: number,
  deps: AssetDependencies,
): Promise<Screenshot> => {
  const asset = resolveAssetSource(design, nodeId, { type: "snapshot" }, deps.reader);
  const { bytes } = await fetchAsset(
    asset.url,
    deps.fetchImpl,
    deps.assetCache,
    deps.assetInflight,
  );
  const requested = deps.reader.findNode(nodeId)?.node;
  try {
    const isOwn =
      asset.ownerId === null || (requested !== undefined && asset.ownerId === idOf(requested));
    const located = isOwn
      ? null
      : locateInSnapshot(nodeId, asset.ownerId ?? "", await sharp(bytes).metadata(), deps.reader);
    const image = located ? sharp(bytes).extract(located.region) : sharp(bytes);
    const { data, info } = await image
      .resize(maxDimension, maxDimension, { fit: "inside", withoutEnlargement: true })
      .flatten({ background: "#ffffff" })
      // 关闭色度抽样，保证小号彩色文字清晰。
      .jpeg({ quality: 85, chromaSubsampling: "4:4:4" })
      .toBuffer({ resolveWithObject: true });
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
      mimeType: "image/jpeg",
      data,
    };
  } catch (cause) {
    throw new MoonvyError("DECODE_ERROR", "The snapshot is not a readable image.", { cause });
  }
};
