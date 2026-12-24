import { readFile } from "node:fs/promises";
import { isAbsolute } from "node:path";

import sharp from "sharp";

import { MoonvyError } from "../errors";
import type { DesignData } from "../types/moonvy";
import { roundTo } from "../utils/number";
import type { AssetDependencies } from "./assets";
import { getScreenshot, type Screenshot } from "./screenshot";

/** 通道差值超过该值才算不同，用于吸收 JPEG 压缩和抗锯齿的细微差异。 */
const CHANNEL_THRESHOLD = 32;
/** 横向分块数；分块为正方形。 */
const GRID_COLUMNS = 8;
const MAX_REGIONS = 5;
/** 宽高比允许的相对误差，仅用于吸收取整。 */
const ASPECT_TOLERANCE = 0.02;
const CHANNELS = 3;

export interface DifferentRegion {
  x: number;
  y: number;
  width: number;
  height: number;
  differingRatio: number;
}

export interface ScreenshotComparison {
  renderedScope: Screenshot["renderedScope"];
  sourceNodeId: string | null;
  exact: boolean;
  designSize: { width: number; height: number };
  implementationSize: { width: number; height: number };
  /** 实际逐像素比较的范围，两图顶部对齐。 */
  comparedSize: { width: number; height: number };
  sameAspectRatio: boolean;
  /** 相同像素的占比；只有一方存在的高度计为不同。 */
  similarity: number;
  /** 差异最大的分块，坐标以 `comparedSize` 为准。 */
  worstRegions: DifferentRegion[];
  note: string;
}

const readImplementation = async (value: string): Promise<Buffer> => {
  if (value.startsWith("data:image/")) {
    const comma = value.indexOf(",");
    if (comma < 0) throw new MoonvyError("VALIDATION", "implementationImage data URL is invalid.");
    return Buffer.from(
      value.slice(comma + 1),
      value.slice(0, comma).includes(";base64") ? "base64" : "utf8",
    );
  }
  // JPEG 的 base64 以 `/9j/` 开头，必须先于绝对路径判断。
  const isBase64 = value.length > 100 && /^[A-Za-z0-9+/=\s]+$/.test(value);
  if (isAbsolute(value) && !(isBase64 && value.startsWith("/9j/"))) {
    try {
      return await readFile(value);
    } catch (cause) {
      throw new MoonvyError("IO_ERROR", `Could not read implementationImage ${value}.`, { cause });
    }
  }
  if (isBase64) return Buffer.from(value, "base64");
  throw new MoonvyError(
    "VALIDATION",
    "implementationImage must be an absolute local path or an image data URL/base64 string.",
  );
};

const sizeOf = async (bytes: Buffer): Promise<{ width: number; height: number }> => {
  const { width, height } = await sharp(bytes).metadata();
  return { width, height };
};

/** 等比缩放到指定宽度并从顶部裁剪；透明区域铺白底，与月维预览的处理一致。 */
const pixels = (bytes: Buffer, width: number, height: number): Promise<Buffer> =>
  sharp(bytes)
    .resize(width, height, { fit: "cover", position: "top" })
    .flatten({ background: "#ffffff" })
    .toColourspace("srgb")
    .raw()
    .toBuffer();

/** 统计不同的像素，并按分块找出差异最集中的区域。 */
const diffPixels = (
  expected: Buffer,
  actual: Buffer,
  width: number,
  height: number,
): { differing: number; worstRegions: DifferentRegion[] } => {
  const block = Math.max(1, Math.ceil(width / GRID_COLUMNS));
  const columns = Math.ceil(width / block);
  const counts = new Array<number>(columns * Math.ceil(height / block)).fill(0);
  let differing = 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const offset = (y * width + x) * CHANNELS;
      let delta = 0;
      for (let channel = offset; channel < offset + CHANNELS; channel += 1) {
        delta = Math.max(delta, Math.abs((expected[channel] ?? 0) - (actual[channel] ?? 0)));
      }
      if (delta <= CHANNEL_THRESHOLD) continue;
      differing += 1;
      const index = Math.floor(y / block) * columns + Math.floor(x / block);
      counts[index] = (counts[index] ?? 0) + 1;
    }
  }
  const worstRegions = counts
    .map((count, index) => {
      const x = (index % columns) * block;
      const y = Math.floor(index / columns) * block;
      const region = {
        x,
        y,
        width: Math.min(block, width - x),
        height: Math.min(block, height - y),
      };
      return { ...region, differingRatio: roundTo(count / (region.width * region.height)) ?? 0 };
    })
    .filter((region) => region.differingRatio > 0)
    .toSorted((a, b) => b.differingRatio - a.differingRatio)
    .slice(0, MAX_REGIONS);
  return { differing, worstRegions };
};

/** 比较实现截图与月维预览。抛出 `VALIDATION`、`IO_ERROR`、`DECODE_ERROR` 及取图错误。 */
export const compareScreenshot = async (
  design: Pick<DesignData, "genome" | "node">,
  nodeId: string,
  implementationImage: string,
  maxDimension: number,
  deps: AssetDependencies,
): Promise<ScreenshotComparison> => {
  const implementation = await readImplementation(implementationImage);
  const preview = await getScreenshot(design, nodeId, maxDimension, deps);
  const designSize = { width: preview.width, height: preview.height };
  try {
    const implementationSize = await sizeOf(implementation);
    const width = Math.min(designSize.width, implementationSize.width);
    const heightAt = (size: { width: number; height: number }): number =>
      Math.max(1, Math.round((size.height * width) / size.width));
    const heights = [heightAt(designSize), heightAt(implementationSize)];
    const height = Math.min(...heights);
    const fullHeight = Math.max(...heights);
    const [expected, actual] = await Promise.all([
      pixels(preview.data, width, height),
      pixels(implementation, width, height),
    ]);
    const { differing, worstRegions } = diffPixels(expected, actual, width, height);
    const matching = width * height - differing;
    return {
      renderedScope: preview.renderedScope,
      sourceNodeId: preview.sourceNodeId,
      exact: preview.exact,
      designSize,
      implementationSize,
      comparedSize: { width, height },
      sameAspectRatio: fullHeight / height - 1 <= ASPECT_TOLERANCE,
      similarity: roundTo(matching / (width * fullHeight)) ?? 0,
      worstRegions,
      note: "留白多的页面即使缺少内容，similarity 也会偏高；请以 worstRegions 为准，并对照两张图确认。sameAspectRatio 为 false 时，超出 comparedSize 的部分没有对应画面，不会出现在 worstRegions 中。",
    };
  } catch (cause) {
    throw new MoonvyError("DECODE_ERROR", "implementationImage is not a readable image.", {
      cause,
    });
  }
};
