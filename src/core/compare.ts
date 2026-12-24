import { readFile } from "node:fs/promises";
import { isAbsolute } from "node:path";

import sharp from "sharp";

import { MoonvyError } from "../errors";
import type { DesignData, GenomeNode } from "../types/moonvy";
import type { Rect } from "../types/style";
import { roundTo } from "../utils/number";
import { asRecord } from "../utils/record";
import type { AssetDependencies } from "./assets";
import { getRect, relativeMetrics } from "./genome/layout";
import type { FoundNode, GenomeReader } from "./genome/reader";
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
  /** 相同像素的占比，不含缺图占位；只有一方存在的高度计为不同。全部被占位覆盖时为 null。 */
  similarity: number | null;
  /** 因缺图占位而未参与比较的面积占比；越高，`similarity` 覆盖的画面越少。 */
  placeholderRatio: number;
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

const idOf = (node: GenomeNode): string => String(node.id ?? node.nodeId);

/**
 * 图层在所属画板中的范围。旋转或翻转后的实际范围未知，改用包含它的最近一层未变换的父图层。
 */
export const locateInPage = (
  nodeId: string,
  reader: Pick<GenomeReader, "findNode">,
): { page: GenomeNode; box: Rect; transformed: boolean } | null => {
  let current: FoundNode | null = reader.findNode(nodeId);
  if (!current) return null;
  let box: Rect = { ...getRect(current.node), x: 0, y: 0 };
  let transformed = false;
  while (current?.parent) {
    const { node, parent }: FoundNode = current;
    if (parent && Object.values(asRecord(node.transform)).some(Boolean)) {
      transformed = true;
      box = { ...getRect(parent), x: 0, y: 0 };
    } else {
      const { relativeX, relativeY } = relativeMetrics(node, parent);
      box = { ...box, x: box.x + relativeX, y: box.y + relativeY };
    }
    current = parent && reader.findNode(idOf(parent));
  }
  return current && { page: current.node, box, transformed };
};

/** 缺图图层在比较画面中的像素范围；无法可靠换算时不排除任何区域。 */
const placeholderRegions = (
  missingIds: readonly string[],
  nodeId: string,
  preview: Pick<Screenshot, "renderedScope" | "exact">,
  width: number,
  { findNode, pages }: Pick<GenomeReader, "findNode" | "pages">,
): Rect[] => {
  const reader = { findNode };
  // 多个画板的整稿预览与坐标没有固定的换算关系。
  const [onlyPage] = pages.length === 1 ? pages : [];
  const targetId = preview.renderedScope === "file-preview" ? onlyPage && idOf(onlyPage) : nodeId;
  const target = targetId && preview.exact ? locateInPage(targetId, reader) : null;
  if (!target || target.transformed || target.box.width <= 0) return [];
  const scale = width / target.box.width;
  return missingIds.flatMap((id) => {
    const found = locateInPage(id, reader);
    if (!found || found.page !== target.page) return [];
    const { box } = found;
    // 向外扩 1px，吸收取整与缩放造成的边缘混色。
    return [
      {
        x: (box.x - target.box.x) * scale - 1,
        y: (box.y - target.box.y) * scale - 1,
        width: box.width * scale + 2,
        height: box.height * scale + 2,
      },
    ];
  });
};

/** 占位红色；上方可能叠着半透明的黑色渐变，因此允许变暗，但不允许混入绿和蓝。 */
const isPlaceholderColor = (image: Buffer, offset: number): boolean =>
  (image[offset] ?? 0) >= 48 &&
  Math.max(image[offset + 1] ?? 0, image[offset + 2] ?? 0) <= CHANNEL_THRESHOLD;

/** 统计不同的像素，并按分块找出差异最集中的区域；`regions` 内的占位像素不参与比较。 */
const diffPixels = (
  expected: Buffer,
  actual: Buffer,
  width: number,
  height: number,
  regions: readonly Rect[],
): { differing: number; placeholders: number; worstRegions: DifferentRegion[] } => {
  const inRegion = (x: number, y: number): boolean =>
    regions.some(
      (region) =>
        x >= region.x &&
        x < region.x + region.width &&
        y >= region.y &&
        y < region.y + region.height,
    );
  const block = Math.max(1, Math.ceil(width / GRID_COLUMNS));
  const columns = Math.ceil(width / block);
  const counts = new Array<number>(columns * Math.ceil(height / block)).fill(0);
  let differing = 0;
  let placeholders = 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const offset = (y * width + x) * CHANNELS;
      let delta = 0;
      for (let channel = offset; channel < offset + CHANNELS; channel += 1) {
        delta = Math.max(delta, Math.abs((expected[channel] ?? 0) - (actual[channel] ?? 0)));
      }
      if (delta <= CHANNEL_THRESHOLD) continue;
      if (isPlaceholderColor(actual, offset) && inRegion(x, y)) {
        placeholders += 1;
        continue;
      }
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
  return { differing, placeholders, worstRegions };
};

/**
 * 比较实现截图与月维预览。`missingIds` 为缺图图层，其范围内的红色占位是按规则画的，不算差异。
 * 抛出 `VALIDATION`、`IO_ERROR`、`DECODE_ERROR` 及取图错误。
 */
export const compareScreenshot = async (
  design: Pick<DesignData, "genome" | "node">,
  nodeId: string,
  implementationImage: string,
  maxDimension: number,
  deps: AssetDependencies & { reader: Pick<GenomeReader, "findNode" | "pages"> },
  missingIds: readonly string[] = [],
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
    const regions = placeholderRegions(missingIds, nodeId, preview, width, deps.reader);
    const { differing, placeholders, worstRegions } = diffPixels(
      expected,
      actual,
      width,
      height,
      regions,
    );
    const compared = width * fullHeight - placeholders;
    const matching = width * height - differing - placeholders;
    return {
      renderedScope: preview.renderedScope,
      sourceNodeId: preview.sourceNodeId,
      exact: preview.exact,
      designSize,
      implementationSize,
      comparedSize: { width, height },
      sameAspectRatio: fullHeight / height - 1 <= ASPECT_TOLERANCE,
      similarity: compared > 0 ? roundTo(matching / compared) : null,
      placeholderRatio: roundTo(placeholders / (width * fullHeight)) ?? 0,
      worstRegions,
      note: "留白多的页面即使缺少内容，similarity 也会偏高；请以 worstRegions 为准，并对照两张图确认。placeholderRatio 是缺图占位所占的面积，未参与比较，补图后需要重新对比。sameAspectRatio 为 false 时，超出 comparedSize 的部分没有对应画面，不会出现在 worstRegions 中。",
    };
  } catch (cause) {
    throw new MoonvyError("DECODE_ERROR", "implementationImage is not a readable image.", {
      cause,
    });
  }
};
