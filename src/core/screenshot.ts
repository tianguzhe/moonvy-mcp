import sharp from "sharp";

import { MoonvyError } from "../errors";
import type { DesignData } from "../types/moonvy";
import { fetchAsset, resolveAssetSource, type AssetDependencies } from "./assets";

export interface Screenshot {
  name: string;
  /** 快照实际所属的图层；文件预览为 null。 */
  sourceNodeId: string | null;
  /** 为 false 时图片覆盖的是祖先图层，而非所请求的图层。 */
  exact: boolean;
  width: number;
  height: number;
  mimeType: "image/jpeg";
  data: Buffer;
}

/** 下载图层快照或文件预览，并缩小到适合模型查看的尺寸。 */
export const getScreenshot = async (
  design: Pick<DesignData, "genome" | "node">,
  nodeId: string,
  maxDimension: number,
  deps: AssetDependencies,
): Promise<Screenshot> => {
  const asset = resolveAssetSource(design, nodeId, { type: "snapshot" }, deps.reader);
  const { bytes } = await fetchAsset(asset.url, deps.fetchImpl);
  const requested = deps.reader.findNode(nodeId)?.node;
  try {
    const { data, info } = await sharp(bytes)
      .resize(maxDimension, maxDimension, { fit: "inside", withoutEnlargement: true })
      .flatten({ background: "#ffffff" })
      // 关闭色度抽样，保证小号彩色文字清晰。
      .jpeg({ quality: 85, chromaSubsampling: "4:4:4" })
      .toBuffer({ resolveWithObject: true });
    return {
      name: asset.name,
      sourceNodeId: asset.ownerId,
      exact: asset.ownerId === null || asset.ownerId === String(requested?.id ?? requested?.nodeId),
      width: info.width,
      height: info.height,
      mimeType: "image/jpeg",
      data,
    };
  } catch (cause) {
    throw new MoonvyError("DECODE_ERROR", "The snapshot is not a readable image.", { cause });
  }
};
