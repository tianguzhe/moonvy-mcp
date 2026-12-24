import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import sharp from "sharp";

import type { DesignData, ProjectNode } from "../types/moonvy";
import type { FontUsage } from "../types/style";
import { mapConcurrent } from "../utils/concurrency";
import { asRecord, stringify } from "../utils/record";
import { redactSecrets } from "../utils/redact";
import type { AssetDependencies } from "./assets";
import type { MoonvyClient } from "./client";
import { locateInPage } from "./compare";
import { getRect, relativeMetrics } from "./genome/layout";
import type { GenomeReader } from "./genome/reader";
import { findMissingImages } from "./missingImages";
import { countKinds, kindClass, KINDS, renderReview } from "./reviewPage";
import { getScreenshot } from "./screenshot";
import { exportSlices, type ExportFileResult } from "./slices";

export type ReviewKind = keyof typeof KINDS;

/** 问题在预览图上的位置，均为百分比。 */
export interface ReviewBox {
  page: number;
  left: number;
  top: number;
  width: number;
  height: number;
  /** 图层有翻转或随父图层变换，标的是包含它的父图层。 */
  approximate?: true;
}

export interface ReviewItem {
  kind: ReviewKind;
  name: string;
  detail: string;
  /** 合并的图层数；`boxes` 可能更少，因为有的图层无法定位。 */
  count: number;
  boxes: ReviewBox[];
  /** 图层的局部放大图；取不到时省略。 */
  closeup?: string;
  /** 相同的值表示同一个图标、图片或形状，只需处理一次；没有重复时省略。 */
  group?: string;
}

export interface DesignReview {
  name: string;
  folder?: string;
  url: string;
  pages: { name: string; image: string | null }[];
  /** 列表中的缩略图。 */
  thumb?: string;
  items: ReviewItem[];
  fonts: FontUsage[];
  /** 图层数超过上限，未检查完。 */
  truncated?: boolean;
  error?: string;
}

/** 下载所需的依赖；多个设计稿共用缓存时，相同的切图只下载一次。 */
export type ReviewResources = Omit<AssetDependencies, "reader">;

export interface ReviewDependencies extends ReviewResources {
  client: Pick<MoonvyClient, "parseUrl" | "listProjectNodes" | "getDesignData">;
  createReader: (genome: DesignData["genome"]) => GenomeReader;
}

export type ReviewSummary = Record<ReviewKind, number> & {
  designs: number;
  failed: number;
  truncated: boolean;
  /** 需要处理的问题，要改的在前；`designs` 是出现的设计稿。 */
  problems: ReviewProblem[];
};

export interface ReviewProblem {
  level: "must" | "confirm";
  problem: string;
  layer: string;
  detail: string;
  designs: string[];
}

const MAX_DESIGNS = 200;
const CLOSEUP_SIZE = 192;
const REVIEW_CONCURRENCY = 5;
/** 先按较大尺寸取图再按宽度缩小：直接限制长边会让长页面变得很窄，放大后模糊。 */
const PAGE_DIMENSION = 12_000;
const PAGE_WIDTH = 960;

const jpegUrl = (data: Buffer): string => `data:image/jpeg;base64,${data.toString("base64")}`;

const describe = (error: unknown): string =>
  redactSecrets(error instanceof Error ? error.message : String(error));

/** 复制图层时 Sketch 会追加“备份 2”之类的后缀。 */
const baseName = (name: string): string =>
  name.replace(/\s*(备份|副本|copy)\s*\d*$/i, "").trim() || name;

/** 名称表明是固定素材，尺寸再像封面也要确认。 */
const FIXED_NAME_RE =
  /默认|背景|插画|插图|图标|空状态|缺省|占位|引导|\b(bg|background|icon|logo|banner|default|empty)/i;
const DYNAMIC_NAME_RE = /封面|视频画面|剧照|海报|用户头像|\b(cover|poster|avatar|video)\b/i;
/** 书籍和短剧封面的标准比例，以及取整误差。 */
const COVER_RATIO = 0.75;
const COVER_TOLERANCE = 0.02;

/**
 * 图片不需要 UI 处理的推测依据；没有依据或图层名表明是固定素材时返回 null，由 UI 确认。
 *
 * Designs do not record which pictures are runtime content, so this is a guess. It only moves an
 * item to a separate group and never drops it, because a wrong guess would hide missing artwork.
 * Without a reason the designer is asked: a real treasure chest and gift box were just named 位图.
 */
const dynamicReason = (
  { name, width, height }: { name: string; width: number; height: number },
  page: { width: number; height: number } | null,
  repeats: number,
): string | null => {
  if (FIXED_NAME_RE.test(name)) return null;
  if (DYNAMIC_NAME_RE.test(name)) return "图层名是动态内容";
  if (page && width >= page.width * 0.95 && height >= page.height * 0.6) {
    return "铺满画板，像页面截图或视频画面";
  }
  const ratio = height > 0 ? width / height : 0;
  if (Math.abs(ratio - COVER_RATIO) <= COVER_TOLERANCE) return "3:4 封面比例";
  // 不标准的比例单独出现时可能是插画，重复出现才像列表封面。
  if (repeats > 1 && ratio >= 0.6 && ratio <= 0.85) return "同尺寸竖图重复出现，像列表封面";
  return null;
};

/**
 * 只有旋转的图层在画板中的外接矩形；有翻转或父图层也有变换时返回 null。
 *
 * Moonvy rotates clockwise around the top left corner of the layer, not its center. The pivot of
 * flips is unconfirmed, so flipped layers are left out rather than marked in the wrong place.
 */
const locateRotated = (nodeId: string, reader: GenomeReader): ReturnType<typeof locateInPage> => {
  const { node, parent } = reader.findNode(nodeId) ?? {};
  if (!node || !parent) return null;
  const { rotate, flipH, flipV } = asRecord(node.transform);
  const angle = (Number(rotate) * Math.PI) / 180;
  if (!angle || flipH || flipV) return null;
  const outer = locateInPage(stringify(parent.id ?? parent.nodeId), reader);
  if (!outer || outer.transformed) return null;
  const { width, height } = getRect(node);
  const { relativeX, relativeY } = relativeMetrics(node, parent);
  const xs = [0, width * Math.cos(angle), -height * Math.sin(angle)];
  const ys = [0, width * Math.sin(angle), height * Math.cos(angle)];
  // 第四个角是相邻两角之和。
  xs.push((xs[1] ?? 0) + (xs[2] ?? 0));
  ys.push((ys[1] ?? 0) + (ys[2] ?? 0));
  const left = Math.min(...xs);
  const top = Math.min(...ys);
  return {
    page: outer.page,
    transformed: false,
    box: {
      x: outer.box.x + relativeX + left,
      y: outer.box.y + relativeY + top,
      width: Math.max(...xs) - left,
      height: Math.max(...ys) - top,
    },
  };
};

/** 只知道父图层的范围时，超过画板这个比例就没有定位意义，还会让人以为整页都有问题。 */
const MAX_APPROXIMATE_AREA = 0.5;

const boxOf = (nodeId: string, reader: GenomeReader): ReviewBox | null => {
  const located = locateRotated(nodeId, reader) ?? locateInPage(nodeId, reader);
  if (!located) return null;
  const page = reader.pages.indexOf(located.page);
  const { width, height } = getRect(located.page);
  if (page < 0 || width <= 0 || height <= 0) return null;
  const { box } = located;
  const left = Math.max(0, box.x);
  const top = Math.max(0, box.y);
  const right = Math.min(width, box.x + box.width);
  const bottom = Math.min(height, box.y + box.height);
  if (right <= left || bottom <= top) return null;
  const share = ((right - left) * (bottom - top)) / (width * height);
  if (located.transformed && share > MAX_APPROXIMATE_AREA) return null;
  return {
    page,
    ...(located.transformed ? { approximate: true as const } : {}),
    left: (left / width) * 100,
    top: (top / height) * 100,
    width: ((right - left) / width) * 100,
    height: ((bottom - top) / height) * 100,
  };
};

const cropBox = async (image: Buffer, box: ReviewBox): Promise<string> => {
  const { width, height } = await sharp(image).metadata();
  const left = Math.min(width - 1, Math.floor((box.left / 100) * width));
  const top = Math.min(height - 1, Math.floor((box.top / 100) * height));
  const region = {
    left,
    top,
    width: Math.max(1, Math.min(width - left, Math.ceil((box.width / 100) * width))),
    height: Math.max(1, Math.min(height - top, Math.ceil((box.height / 100) * height))),
  };
  const size = { width: CLOSEUP_SIZE, height: CLOSEUP_SIZE };
  return jpegUrl(
    await sharp(image)
      .extract(region)
      .resize({ ...size, fit: "inside", withoutEnlargement: true })
      .jpeg({ quality: 85, chromaSubsampling: "4:4:4" })
      .toBuffer(),
  );
};

const sizeText = (width: number, height: number): string =>
  `${Math.round(width)}×${Math.round(height)}`;

/** 切图本身的问题；带阴影的切图比图层大是正常的，不算。 */
const sliceProblem = (file: ExportFileResult): string | null => {
  if (file.status === "failed" || file.status === "skipped") {
    return `无法导出：${redactSecrets(file.reason ?? "原因未知")}`;
  }
  if (file.layerFit !== "cropped" && file.layerFit !== "different") return null;
  const { width = 0, height = 0, layerWidth = 0, layerHeight = 0 } = file;
  // 图层旋转 90° 时，切图已是转好的方向，宽高正好互换。
  if (Math.abs(width - layerHeight) <= 2 && Math.abs(height - layerWidth) <= 2) return null;
  const image = sizeText(width, height);
  const layer = sizeText(layerWidth, layerHeight);
  return `切图 ${image}，图层 ${layer}，内容可能被裁掉`;
};

/** 检查一个设计稿。取不到预览图时仍返回问题清单。 */
export const reviewDesign = async (
  design: DesignData,
  reader: GenomeReader,
  resources: ReviewResources = {},
): Promise<Omit<DesignReview, "folder">> => {
  const deps = { ...resources, reader };
  const items = new Map<string, ReviewItem>();
  /** 每项第一处已定位的图层，与 `boxes[0]` 对应。 */
  const firstNodes = new Map<string, string>();
  const add = (key: string, nodeId: string, item: Omit<ReviewItem, "count" | "boxes">): void => {
    const entry = items.get(key) ?? { ...item, count: 0, boxes: [] };
    entry.count += 1;
    const box = boxOf(nodeId, reader);
    if (box) {
      entry.boxes.push(box);
      if (!firstNodes.has(key)) firstNodes.set(key, nodeId);
    }
    items.set(key, entry);
  };

  const { images, unverified, truncated } = findMissingImages(reader);
  const pictureKey = (name: string, width: number, height: number): string =>
    `${baseName(name)}|${sizeText(width, height)}`;
  const repeats = new Map<string, number>();
  for (const { name, kind, width, height } of images) {
    if (kind !== "image") continue;
    const key = pictureKey(name, width, height);
    repeats.set(key, (repeats.get(key) ?? 0) + 1);
  }
  for (const { nodeId, name, kind, width, height, asset } of images) {
    const detail = sizeText(width, height);
    if (kind === "image") {
      // Sketch 稿没有图片指纹，只能按名称和尺寸归并；各处位置仍会全部标出。
      const key = pictureKey(name, width, height);
      const page = locateInPage(nodeId, reader)?.page;
      const reason = dynamicReason(
        { name, width, height },
        page ? getRect(page) : null,
        repeats.get(key) ?? 1,
      );
      // 同一张图在不同尺寸下推测可能不同，不能合并成一项。
      add(`${reason ? "dynamic" : "picture"}|${asset ?? key}`, nodeId, {
        kind: reason ? "dynamic" : "picture",
        name: baseName(name),
        detail: reason ? `${detail}，${reason}` : detail,
      });
    } else {
      add(asset ?? nodeId, nodeId, { kind: "icon", name, detail });
    }
  }
  for (const { nodeId, name, width, height } of unverified) {
    add(nodeId, nodeId, { kind: "outline", name, detail: sizeText(width, height) });
  }

  const directory = await mkdtemp(join(tmpdir(), "moonvy-review-"));
  try {
    const { files } = await exportSlices(design, { outputDir: directory, scales: [2] }, deps);
    for (const file of files) {
      const detail = sliceProblem(file);
      const name = stringify(reader.findNode(file.nodeId)?.node.name, file.filename);
      if (detail) add(file.nodeId, file.nodeId, { kind: "slice", name, detail });
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }

  const pages = await mapConcurrent(reader.pages, REVIEW_CONCURRENCY, async (page) => {
    const name = stringify(page.name);
    try {
      const id = stringify(page.id ?? page.nodeId);
      const { data, exact } = await getScreenshot(design, id, PAGE_DIMENSION, deps);
      // 图片范围与画板不一致时，标注会落在错误的位置。
      if (!exact) return { name, image: null };
      const image = await sharp(data)
        .resize({ width: PAGE_WIDTH, withoutEnlargement: true })
        .jpeg({ quality: 85, chromaSubsampling: "4:4:4" })
        .toBuffer();
      return { name, image };
    } catch {
      // 页面上会注明没有预览图。
      return { name, image: null };
    }
  });

  const thumb = pages.find(({ image }) => image)?.image;

  /** 每项只取第一处的画面；原图已在缓存中，不会重复下载。 */
  const withCloseup = async ([nodeId, item]: [string, ReviewItem]): Promise<ReviewItem> => {
    if (item.boxes.length === 0) return item;
    try {
      const { data, renderedScope } = await getScreenshot(design, nodeId, CLOSEUP_SIZE, deps);
      const isLayer = renderedScope === "node" || renderedScope === "ancestor-crop";
      if (isLayer) return { ...item, closeup: jpegUrl(data) };
      // 旋转过的图层没有单独的画面，从预览图上裁出。
      const [box] = item.boxes;
      const page = box && !box.approximate ? pages[box.page]?.image : null;
      return box && page ? { ...item, closeup: await cropBox(page, box) } : item;
    } catch {
      // 放大图只是辅助，预览图上仍有标注。
      return item;
    }
  };
  const described = await mapConcurrent(
    [...items].map(([key, item]): [string, ReviewItem] => [firstNodes.get(key) ?? "", item]),
    REVIEW_CONCURRENCY,
    withCloseup,
  );

  const order = Object.keys(KINDS);
  return {
    name: stringify(design.node.name, "未命名"),
    url: design.ids.cleanUrl,
    pages: pages.map(({ name, image }) => ({ name, image: image && jpegUrl(image) })),
    ...(thumb
      ? {
          thumb: jpegUrl(
            await sharp(thumb)
              .resize(96, 128, { fit: "cover", position: "top" })
              .jpeg({ quality: 80 })
              .toBuffer(),
          ),
        }
      : {}),
    items: described.toSorted((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind)),
    fonts: reader.extractTokens().fonts.filter((font) => !font.sliceOnly),
    ...(truncated ? { truncated } : {}),
  };
};

/** 切图问题与图层自身的导出设置有关，不合并；推测类不需要逐个处理。 */
const GROUPED_KINDS = new Set<ReviewKind>(["icon", "picture", "outline"]);
const FINGERPRINT_SIZE = 16;
/** 每格颜色允许的差异（0–255）；同一图标实测在 13 以内，被别的图层盖住一角时超过 200。 */
const FINGERPRINT_TOLERANCE = 32;

/** 不比较画面时用空指纹，彼此总是相同。 */
const NO_PIXELS = Buffer.alloc(0);

const fingerprintOf = (closeup: string): Promise<Buffer> =>
  sharp(Buffer.from(closeup.split(",")[1] ?? "", "base64"))
    .resize(FINGERPRINT_SIZE, FINGERPRINT_SIZE, { fit: "fill" })
    .removeAlpha()
    .raw()
    .toBuffer();

/**
 * 找出重复的图标、图片和形状，让 UI 只处理一次。
 *
 * Default names such as “编组 5” collide, so icons must look the same as well. Every cell has to be close, not the average: thin icons on the same background differ in only a few cells. A wrong
 * match would hide a problem, so doubtful ones stay separate.
 *
 * Pictures and shapes only need the same name and size: backgrounds and masks lie under content
 * that differs per design. The report still lists every place, so nothing is hidden.
 */
export const groupSame = async (designs: readonly DesignReview[]): Promise<DesignReview[]> => {
  const known = new Map<string, { pixels: Buffer; items: ReviewItem[] }[]>();
  const result = designs.map((design) => ({
    ...design,
    items: design.items.map((item) => ({ ...item })),
  }));
  for (const item of result.flatMap(({ items }) => items)) {
    if (!GROUPED_KINDS.has(item.kind)) continue;
    const isIcon = item.kind === "icon";
    if (isIcon && !item.closeup) continue;
    const pixels = isIcon ? await fingerprintOf(item.closeup ?? "") : NO_PIXELS;
    const key = `${item.kind}|${baseName(item.name)}|${item.detail}`;
    const candidates = known.get(key) ?? [];
    const match = candidates.find(
      (candidate) =>
        candidate.pixels.length === pixels.length &&
        candidate.pixels.every(
          (value, index) => Math.abs(value - (pixels[index] ?? 0)) <= FINGERPRINT_TOLERANCE,
        ),
    );
    if (match) match.items.push(item);
    else known.set(key, [...candidates, { pixels, items: [item] }]);
  }
  const groups = [...known.values()].flat().filter(({ items }) => items.length > 1);
  for (const [index, { items }] of groups.entries()) {
    for (const item of items) item.group = `same-${index}`;
  }
  return result;
};

/** 与报告中的问题一致：重复的只列一次，附上全部设计稿。 */
const problemsOf = (designs: readonly DesignReview[]): ReviewProblem[] => {
  const problems = new Map<string, ReviewProblem>();
  for (const [index, { name, folder, items }] of designs.entries()) {
    for (const [number, { kind, name: layer, detail, group }] of items.entries()) {
      const level = kindClass(kind);
      if (level === "guess") continue;
      const key = group ?? `${index}-${number}`;
      const place = folder ? `${folder} / ${name}` : name;
      const known = problems.get(key);
      if (known) {
        if (!known.designs.includes(place)) known.designs.push(place);
        continue;
      }
      problems.set(key, {
        level: level === "must" ? "must" : "confirm",
        problem: KINDS[kind].title,
        layer,
        detail,
        designs: [place],
      });
    }
  }
  return [...problems.values()].toSorted(
    (a, b) => Number(a.level === "confirm") - Number(b.level === "confirm"),
  );
};

/** 检查链接下的全部设计稿并写入 `output`。单个设计稿失败会列在报告中；全部失败时抛出第一个错误。 */
export const reviewUrl = async (
  url: string,
  output: string,
  { client, createReader, ...resources }: ReviewDependencies,
): Promise<ReviewSummary> => {
  const { fileId } = client.parseUrl(url);
  const listing = fileId
    ? { nodes: [], truncated: false }
    : await client.listProjectNodes(url, { limit: MAX_DESIGNS });
  const folders = new Map(listing.nodes.map(({ id, name }) => [id, name]));
  const listed = listing.nodes.filter((node) => node.type === "design");
  // 链接可能省略目录，直接指向一个设计稿。
  const targets: Pick<ProjectNode, "name" | "url" | "parentId">[] =
    listed.length > 0 ? listed : [{ name: "", url, parentId: null }];

  const errors: unknown[] = [];
  const checked = await mapConcurrent(
    targets,
    REVIEW_CONCURRENCY,
    async (target): Promise<DesignReview> => {
      const folder = target.parentId === null ? undefined : folders.get(target.parentId);
      const place = folder ? { folder } : {};
      try {
        const design = await client.getDesignData(target.url, { fresh: true });
        const result = await reviewDesign(design, createReader(design.genome), resources);
        return { ...result, ...place };
      } catch (error) {
        errors.push(error);
        const { name, url: link } = target;
        return {
          name,
          ...place,
          url: link,
          pages: [],
          items: [],
          fonts: [],
          error: describe(error),
        };
      }
    },
  );
  if (errors.length === checked.length) throw errors[0];
  const designs = await groupSame(checked);
  await writeFile(output, renderReview(designs, listing), "utf8");
  return {
    designs: designs.length,
    failed: errors.length,
    truncated: listing.truncated,
    problems: problemsOf(designs),
    ...countKinds(designs),
  };
};
