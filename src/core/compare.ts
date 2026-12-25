import { readFile } from "node:fs/promises";
import { isAbsolute } from "node:path";

import { STATUS_BAR_RE } from "../constants";
import { MoonvyError } from "../errors";
import type { DesignData, GenomeNode } from "../types/moonvy";
import type { Rect } from "../types/style";
import { roundTo } from "../utils/number";
import { loadSharp } from "../utils/sharp";
import type { AssetDependencies } from "./assets";
import { getRect } from "./genome/layout";
import type { GenomeReader } from "./genome/reader";
import {
  ASPECT_TOLERANCE,
  idOf,
  locateInPage,
  overlapOf,
  placeLayers,
  type PlacedLayer,
} from "./locate";
import { getScreenshot, toJpeg, type Screenshot } from "./screenshot";

/** 通道差值超过该值才算不同，用于吸收 JPEG 压缩和抗锯齿的细微差异。 */
const CHANNEL_THRESHOLD = 32;
/** 横向分块数；分块为正方形。 */
const GRID_COLUMNS = 8;
const MAX_REGIONS = 5;
const CHANNELS = 3;

export interface DifferentRegion {
  x: number;
  y: number;
  width: number;
  height: number;
  differingRatio: number;
  /** 与该区域重叠的图层，最贴合的在前；无法换算坐标时省略。 */
  layers?: { id: string; name: string; text?: string }[];
  /** 在 `diffImage` 中的行号，从 1 开始；没有截出时省略。 */
  row?: number;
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
  /**
   * 只看有内容的像素（与页面底色不同）的相同占比。留白多的页面 `similarity` 会虚高，
   * 完全空白的实现也能超过 0.9，此值则接近 0。两图都没有内容时为 null。
   */
  contentSimilarity: number | null;
  /** 长页面从上到下逐段的 `contentSimilarity`，便于定位到区块。 */
  sections?: { y: number; height: number; contentSimilarity: number | null }[];
  /** 因缺图占位而未参与比较的面积占比；越高，`similarity` 覆盖的画面越少。 */
  placeholderRatio: number;
  /** 设计稿顶部的系统状态栏由操作系统绘制，未参与比较；没有状态栏时省略。 */
  statusBarIgnored?: true;
  /** 差异最大的分块，坐标以 `comparedSize` 为准。 */
  worstRegions: DifferentRegion[];
  /** 差异区域的对照图：每行左为设计稿，右为实现；没有差异时为 null。 */
  diffImage: Buffer | null;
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
  const sharp = await loadSharp();
  const { width, height } = await sharp(bytes).metadata();
  return { width, height };
};

/** 等比缩放到指定宽度并从顶部裁剪；透明区域铺白底，与月维预览的处理一致。 */
const pixels = async (bytes: Buffer, width: number, height: number): Promise<Buffer> => {
  const sharp = await loadSharp();
  return sharp(bytes)
    .resize(width, height, { fit: "cover", position: "top" })
    .flatten({ background: "#ffffff" })
    .toColourspace("srgb")
    .raw()
    .toBuffer();
};

interface Located {
  nodeId: string;
  page: GenomeNode;
  box: Rect;
  /** 源 px 到比较画面像素的倍率。 */
  scale: number;
}

/** 比较画面对应的图层范围；无法可靠换算坐标时返回 null。 */
const locateTarget = (
  nodeId: string,
  preview: Pick<Screenshot, "renderedScope" | "exact">,
  width: number,
  { findNode, pages }: Pick<GenomeReader, "findNode" | "pages">,
): Located | null => {
  // 多个画板的整稿预览与坐标没有固定的换算关系。
  const [onlyPage] = pages.length === 1 ? pages : [];
  const targetId = preview.renderedScope === "file-preview" ? onlyPage && idOf(onlyPage) : nodeId;
  const target = targetId && preview.exact ? locateInPage(targetId, { findNode }) : null;
  if (!targetId || !target || target.transformed || target.box.width <= 0) return null;
  return {
    nodeId: targetId,
    page: target.page,
    box: target.box,
    scale: width / target.box.width,
  };
};

/** 缺图图层在比较画面中的像素范围；无法可靠换算时不排除任何区域。 */
const placeholderRegions = (
  missingIds: readonly string[],
  target: Located | null,
  reader: Pick<GenomeReader, "findNode">,
): Rect[] =>
  missingIds.flatMap((id) => {
    const found = target && locateInPage(id, reader);
    if (!found || found.page !== target.page) return [];
    const { box } = found;
    const { scale } = target;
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

/** 状态栏高度与页面宽度之比的上限；目前最高的 iPhone 约为 0.15。 */
const MAX_STATUS_BAR_RATIO = 0.2;

/**
 * 系统状态栏的像素范围。名称也可能指业务内容（如“订单状态栏”），
 * 因此还要求紧贴页面顶部且高度合理，否则会漏报真实差异。
 */
const statusBarRegions = (target: Located, reader: Pick<GenomeReader, "buildTree">): Rect[] => {
  const pageWidth = getRect(target.page).width;
  return placeLayers(target.nodeId, target.scale, reader, false)
    .filter(
      ({ node, box }) =>
        // 单独对比状态栏图层时不排除，否则没有内容可比。
        node.id !== target.nodeId &&
        STATUS_BAR_RE.test(node.name) &&
        target.box.y + box.y / target.scale <= 1 &&
        node.height <= pageWidth * MAX_STATUS_BAR_RATIO,
    )
    .map(({ box }) => box);
};

const MAX_REGION_LAYERS = 3;

const layersAt = (
  region: Rect,
  leaves: readonly PlacedLayer[],
): NonNullable<DifferentRegion["layers"]> =>
  leaves
    .map(({ node, box }) => ({
      node,
      // 除以两者中较大的面积，使贴合的图层排在盖住整页的背景之前。
      score:
        overlapOf(region, box) / Math.max(region.width * region.height, box.width * box.height, 1),
    }))
    .filter(({ score }) => score > 0)
    .toSorted((a, b) => b.score - a.score)
    .slice(0, MAX_REGION_LAYERS)
    .map(({ node: { id, name, text } }) => ({
      id,
      name,
      ...(text ? { text: text.slice(0, 40) } : {}),
    }));

/** 占位红色；上方可能叠着半透明的黑色渐变，因此允许变暗，但不允许混入绿和蓝。 */
const isPlaceholderColor = (image: Buffer, offset: number): boolean =>
  (image[offset] ?? 0) >= 48 &&
  Math.max(image[offset + 1] ?? 0, image[offset + 2] ?? 0) <= CHANNEL_THRESHOLD;

/** 设计稿中最常见的颜色，视为页面底色；抽样即可。 */
const backgroundOf = (image: Buffer): readonly number[] => {
  const counts = new Map<number, { count: number; color: number[] }>();
  const step = CHANNELS * 7;
  for (let offset = 0; offset + 2 < image.length; offset += step) {
    const color = [image[offset] ?? 0, image[offset + 1] ?? 0, image[offset + 2] ?? 0];
    const key = color.reduce((bits, channel) => bits * 16 + (channel >> 4), 0);
    const entry = counts.get(key);
    if (entry) entry.count += 1;
    else counts.set(key, { count: 1, color });
  }
  let best = { count: 0, color: [255, 255, 255] };
  for (const entry of counts.values()) if (entry.count > best.count) best = entry;
  return best.color;
};

/** 高宽比超过该值时逐段给出相似度，每段高度等于宽度。 */
const SECTIONED_RATIO = 2.5;

const ratioOf = (differing: number, content: number): number | null =>
  content > 0 ? roundTo(1 - differing / content) : null;

const isInside = (regions: readonly Rect[], x: number, y: number): boolean =>
  regions.some(
    (region) =>
      x >= region.x && x < region.x + region.width && y >= region.y && y < region.y + region.height,
  );

/**
 * 统计不同的像素，并按分块找出差异最集中的区域。
 * `regions` 内的占位像素不参与比较，`ignored` 内的全部不参与。
 */
const diffPixels = (
  expected: Buffer,
  actual: Buffer,
  width: number,
  height: number,
  regions: readonly Rect[],
  ignored: readonly Rect[],
): {
  differing: number;
  skipped: number;
  placeholders: number;
  worstRegions: DifferentRegion[];
  contentSimilarity: number | null;
  sections: NonNullable<ScreenshotComparison["sections"]>;
} => {
  const background = backgroundOf(expected);
  const hasContent = (image: Buffer, offset: number): boolean =>
    background.some(
      (value, channel) => Math.abs((image[offset + channel] ?? 0) - value) > CHANNEL_THRESHOLD,
    );
  const sections = Array.from({ length: Math.ceil(height / width) }, () => ({
    differing: 0,
    content: 0,
  }));
  const block = Math.max(1, Math.ceil(width / GRID_COLUMNS));
  const columns = Math.ceil(width / block);
  const counts = new Array<number>(columns * Math.ceil(height / block)).fill(0);
  let differing = 0;
  let placeholders = 0;
  let skipped = 0;
  for (let y = 0; y < height; y += 1) {
    const section = sections[Math.floor(y / width)] ?? { differing: 0, content: 0 };
    for (let x = 0; x < width; x += 1) {
      if (isInside(ignored, x, y)) {
        skipped += 1;
        continue;
      }
      const offset = (y * width + x) * CHANNELS;
      let delta = 0;
      for (let channel = offset; channel < offset + CHANNELS; channel += 1) {
        delta = Math.max(delta, Math.abs((expected[channel] ?? 0) - (actual[channel] ?? 0)));
      }
      if (delta <= CHANNEL_THRESHOLD) {
        if (hasContent(expected, offset)) section.content += 1;
        continue;
      }
      if (isPlaceholderColor(actual, offset) && isInside(regions, x, y)) {
        placeholders += 1;
        continue;
      }
      differing += 1;
      section.differing += 1;
      section.content += 1;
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
  const content = sections.reduce((sum, section) => sum + section.content, 0);
  return {
    differing,
    skipped,
    placeholders,
    worstRegions,
    contentSimilarity: ratioOf(differing, content),
    sections:
      height > width * SECTIONED_RATIO
        ? sections.map((section, index) => ({
            y: index * width,
            height: Math.min(width, height - index * width),
            contentSimilarity: ratioOf(section.differing, section.content),
          }))
        : [],
  };
};

const MAX_DIFF_ROWS = 4;
const DIFF_CELL = 360;
const DIFF_GAP = 8;

/** 把差异区域连同周围画面截成对照图，每行左为设计稿、右为实现，并记下行号。 */
const renderDiff = async (
  [expected, actual]: readonly [Buffer, Buffer],
  width: number,
  height: number,
  regions: DifferentRegion[],
): Promise<Buffer | null> => {
  const crops: { left: number; top: number; width: number; height: number }[] = [];
  for (const region of regions) {
    const x = region.x + region.width / 2;
    const y = region.y + region.height / 2;
    const covering = crops.findIndex(
      (crop) =>
        x >= crop.left && x < crop.left + crop.width && y >= crop.top && y < crop.top + crop.height,
    );
    if (covering !== -1) region.row = covering + 1;
    else if (crops.length < MAX_DIFF_ROWS) {
      const left = Math.max(0, region.x - region.width);
      const top = Math.max(0, region.y - region.width);
      const size = region.width * 3;
      crops.push({
        left,
        top,
        width: Math.min(width - left, size),
        height: Math.min(height - top, size),
      });
      region.row = crops.length;
    }
  }
  if (crops.length === 0) return null;
  const sharp = await loadSharp();
  const raw = { raw: { width, height, channels: CHANNELS } } as const;
  const cells = crops.flatMap((crop, row) =>
    [expected, actual].map(async (image, column) => ({
      input: await sharp(image, raw)
        .extract(crop)
        .resize(DIFF_CELL, DIFF_CELL, { fit: "contain", background: "#555555" })
        .png()
        .toBuffer(),
      left: column * (DIFF_CELL + DIFF_GAP),
      top: row * (DIFF_CELL + DIFF_GAP),
    })),
  );
  const sheet = sharp({
    create: {
      width: DIFF_CELL * 2 + DIFF_GAP,
      height: crops.length * (DIFF_CELL + DIFF_GAP) - DIFF_GAP,
      channels: CHANNELS,
      background: "#000000",
    },
  });
  return toJpeg(sheet.composite(await Promise.all(cells))).toBuffer();
};

/** 比较高度的上限，避免异常长图占满内存。 */
const MAX_COMPARED_HEIGHT = 20_000;

/**
 * 比较实现截图与月维预览。`missingIds` 为缺图图层，其范围内的红色占位是按规则画的，不算差异。
 * `maxWidth` 限制比较宽度而不是最长边，否则长页面会缩到看不清，错误的文案也算相同。
 * 抛出 `VALIDATION`、`IO_ERROR`、`DECODE_ERROR` 及取图错误。
 */
export const compareScreenshot = async (
  design: Pick<DesignData, "genome" | "node">,
  nodeId: string,
  implementationImage: string,
  maxWidth: number,
  deps: AssetDependencies & { reader: Pick<GenomeReader, "findNode" | "pages" | "buildTree"> },
  missingIds: readonly string[] = [],
): Promise<ScreenshotComparison> => {
  const implementation = await readImplementation(implementationImage);
  const preview = await getScreenshot(
    design,
    nodeId,
    { width: maxWidth, height: MAX_COMPARED_HEIGHT },
    deps,
  );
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
    const target = locateTarget(nodeId, preview, width, deps.reader);
    const regions = placeholderRegions(missingIds, target, deps.reader);
    const statusBars = target ? statusBarRegions(target, deps.reader) : [];
    const { differing, placeholders, skipped, worstRegions, contentSimilarity, sections } =
      diffPixels(expected, actual, width, height, regions, statusBars);
    if (target && worstRegions.length > 0) {
      const leaves = placeLayers(target.nodeId, target.scale, deps.reader, true).filter(
        ({ node }) => !node.children?.length,
      );
      for (const region of worstRegions) {
        const layers = layersAt(region, leaves);
        if (layers.length > 0) region.layers = layers;
      }
    }
    const diffImage = await renderDiff([expected, actual], width, height, worstRegions);
    const compared = width * fullHeight - placeholders - skipped;
    const matching = width * height - differing - placeholders - skipped;
    return {
      renderedScope: preview.renderedScope,
      sourceNodeId: preview.sourceNodeId,
      exact: preview.exact,
      designSize,
      implementationSize,
      comparedSize: { width, height },
      sameAspectRatio: fullHeight / height - 1 <= ASPECT_TOLERANCE,
      similarity: compared > 0 ? roundTo(matching / compared) : null,
      contentSimilarity,
      ...(sections.length > 0 ? { sections } : {}),
      placeholderRatio: roundTo(placeholders / (width * fullHeight)) ?? 0,
      ...(skipped > 0 ? { statusBarIgnored: true as const } : {}),
      worstRegions,
      diffImage,
      note: "以 contentSimilarity 和 worstRegions 为准：similarity 计入留白，页面空白时也会很高。字体渲染不同会使 contentSimilarity 略低，请看对照图判断。placeholderRatio 是缺图占位所占的面积，未参与比较，补图后需要重新对比。sameAspectRatio 为 false 时，超出 comparedSize 的部分没有对应画面，不会出现在 worstRegions 中。",
    };
  } catch (cause) {
    throw new MoonvyError("DECODE_ERROR", "implementationImage is not a readable image.", {
      cause,
    });
  }
};
