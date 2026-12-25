import { readdir, readFile, realpath } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";

import type { OutputInfo } from "sharp";

import { RESERVED_FILENAME_RE, SLICE_SCALES } from "../constants";
import { isMoonvyError, MoonvyError } from "../errors";
import type { DesignData, GenomeNode, SliceFormat, SliceScale } from "../types/moonvy";
import type { Platform } from "../types/style";
import { DOWNLOAD_CONCURRENCY, mapConcurrent } from "../utils/concurrency";
import { toSafeStem } from "../utils/filename";
import { ensureDirectory, resolveOutputDir, writeFileExclusive } from "../utils/fs";
import { toFiniteNumber } from "../utils/number";
import { asRecord, childrenOf, getString, stringify } from "../utils/record";
import { loadSharp } from "../utils/sharp";
import { assetUrl, fetchAsset, type AssetCache } from "./assets";
import { getRect } from "./genome/layout";
import type { GenomeReader } from "./genome/reader";
import type { BytesResponse, Fetch } from "./http";

/** 切图的一个源文件。 */
export interface SliceSource {
  /** 变体名，如 `base`、`max`、`svg`。 */
  variant: string;
  /** 资源哈希。 */
  hash: string;
  /** 源文件倍率，未知时为 null。 */
  ratio: number | null;
}

/** 标记为切图的图层。 */
export interface SliceInfo {
  nodeId: string;
  name: string;
  frameId: string;
  frameName: string;
  /** 图层框的尺寸（设计稿 px），切图可能与它不同。 */
  width: number;
  height: number;
  sources: SliceSource[];
}

export interface ExportSlicesOptions {
  /** 仅导出指定画板。 */
  frameId?: string | null;
  /** 指定的节点 ID，省略则导出范围内全部切图。 */
  nodeIds?: string[];
  /** 输出目录的绝对路径。 */
  outputDir: string;
  formats?: readonly SliceFormat[];
  scales?: readonly SliceScale[];
  /** 节点 ID 到文件名（不含扩展名）的映射。 */
  rename?: Record<string, string>;
  /** 按画板分到 `<frameName>_<frameId>` 子目录。 */
  groupByFrame?: boolean;
  /**
   * 决定默认倍率与目录结构，默认 `web`。
   * `android` 写入 `drawable-<density>/` 并使用合法的资源名；`ios` 使用 `@2x`、`@3x` 后缀。
   */
  platform?: Platform;
}

export type LayerFit = "cropped" | "overflow" | "different";

/** `unchanged`：磁盘上已有内容完全相同的文件，沿用而不重复写入。 */
export type ExportStatus = "saved" | "unchanged" | "skipped" | "failed";

export interface ExportFileResult {
  nodeId: string;
  format: SliceFormat;
  /** SVG 与倍率无关，为 null。 */
  scale: number | null;
  filename: string;
  status: ExportStatus;
  path?: string;
  width?: number;
  height?: number;
  sourceVariant?: string;
  sourceRatio?: number | null;
  /**
   * 仅在图片与图层框尺寸不符时返回，拉伸到图层框会变形：
   * `cropped` 比图层框小（被画板裁掉一截，或只保留了可见像素），`overflow` 含超出图层框的阴影等内容，`different` 两者都有。
   */
  layerFit?: LayerFit;
  /** 图层框的尺寸，单位与 `width`、`height` 相同。 */
  layerWidth?: number;
  layerHeight?: number;
  /** 跳过或失败的原因。 */
  reason?: string;
}

export interface ExportSlicesResult {
  sliceCount: number;
  saved: number;
  unchanged: number;
  skipped: number;
  failed: number;
  files: ExportFileResult[];
}

export interface SliceDependencies {
  reader: Pick<GenomeReader, "pagesInScope">;
  fetchImpl?: Fetch;
  assetCache?: AssetCache;
  assetInflight?: Map<string, Promise<BytesResponse>>;
}

interface SourceImage {
  data: Buffer;
  width: number;
  height: number;
}

interface RenderedImage {
  data: Uint8Array;
  width: number;
  height: number;
}

interface ExportJob {
  format: SliceFormat;
  scale: number | null;
  /** 文件名后缀，如 `@2x.webp`。 */
  suffix: string;
  /** 子目录，如 `drawable-xhdpi`。 */
  directory?: string;
}

type JxlEncode = typeof import("@jsquash/jxl/encode.js").default;

const require = createRequire(import.meta.url);
let jxlEncoder: Promise<JxlEncode> | undefined;

/** 加载 JPEG XL 编码器。 */
const loadJxlEncoder = async (): Promise<JxlEncode> => {
  const codec = await import("@jsquash/jxl/encode.js");
  const wasmBinary = await readFile(require.resolve("@jsquash/jxl/codec/enc/jxl_enc.wasm"));
  await codec.init({ wasmBinary });
  return codec.default;
};

const getJxlEncoder = async (): Promise<JxlEncode> => {
  // 共享 Promise，并发导出只初始化一次。
  const pending = (jxlEncoder ??= loadJxlEncoder());
  try {
    return await pending;
  } catch (error) {
    // 失败时重置，避免影响后续导出。
    if (jxlEncoder === pending) jxlEncoder = undefined;
    throw error;
  }
};

/** 读取图层的切图源，非切图返回空数组。 */
const readSliceSources = (node: GenomeNode): SliceSource[] => {
  const slices = asRecord(node.slices);
  return Object.entries(slices).flatMap(([variant, value]) => {
    const source = asRecord(value);
    const hash = getString(source.id) ?? getString(source.hash);
    if (!hash) return [];
    const fallback = variant === "base" || variant === "svg" ? 1 : null;
    const ratio = toFiniteNumber(source.ratio) ?? fallback;
    return [{ variant, hash, ratio: ratio !== null && ratio > 0 ? ratio : null }];
  });
};

/** 列出指定画板下的全部切图。 */
export const listSlices = (
  deps: Pick<GenomeReader, "pagesInScope">,
  frameId?: string | null,
): SliceInfo[] => {
  const slices: SliceInfo[] = [];

  const visit = (node: GenomeNode, frame: GenomeNode): void => {
    const sources = readSliceSources(node);
    if (sources.length > 0) {
      const { width, height } = getRect(node);
      slices.push({
        nodeId: stringify(node.id),
        name: stringify(node.name),
        frameId: stringify(frame.id),
        frameName: stringify(frame.name),
        width,
        height,
        sources,
      });
    }
    for (const child of childrenOf(node)) visit(child, frame);
  };

  for (const frame of deps.pagesInScope(frameId)) visit(frame, frame);
  return slices;
};

/** 选择像素足够的最小源文件；`svg` 格式取 SVG 源。 */
export const selectSource = (
  sources: readonly SliceSource[],
  format: SliceFormat,
  scale: number,
): SliceSource | null => {
  if (format === "svg") return sources.find((source) => source.variant === "svg") ?? null;
  const candidates = sources.filter(
    (source) => source.variant !== "svg" && source.ratio !== null && source.ratio >= scale,
  );
  const best = candidates.sort((a, b) => (a.ratio ?? 0) - (b.ratio ?? 0))[0];
  return best ?? sources.find((source) => source.variant === "svg") ?? null;
};

const DEFAULT_SCALES: Record<Platform, readonly SliceScale[]> = {
  web: [1],
  android: [2, 3, 4],
  ios: [2, 3],
};

const ANDROID_DENSITIES: Record<SliceScale, string> = {
  1: "mdpi",
  1.5: "hdpi",
  2: "xhdpi",
  3: "xxhdpi",
  4: "xxxhdpi",
};
const ANDROID_FORMATS = new Set<SliceFormat>(["png", "jpeg", "webp", "svg"]);

/** 转为合法的 Android 资源名：小写字母、数字、下划线，且以字母开头。 */
export const toAndroidResourceName = (value: string): string => {
  const name = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return /^[a-z]/.test(name) && !RESERVED_FILENAME_RE.test(name)
    ? name
    : `img_${name}`.replace(/_$/, "");
};

/** Android 按密度分目录、文件名不带倍率；SVG 不是 Android 资源，留在根目录待转换。 */
const planAndroidJobs = (
  formats: readonly SliceFormat[],
  scales: readonly SliceScale[],
): ExportJob[] => {
  const unsupported = formats.filter((format) => !ANDROID_FORMATS.has(format));
  if (unsupported.length > 0) {
    throw new MoonvyError(
      "VALIDATION",
      `Android resources do not support: ${unsupported.join(", ")}. Use png, jpeg, webp or svg.`,
    );
  }
  const raster = [...new Set(formats)].filter((format) => format !== "svg");
  // 同一密度目录下，资源名相同而扩展名不同会导致资源重复，编译失败。
  if (raster.length > 1) {
    throw new MoonvyError("VALIDATION", "Export one raster format at a time for Android.");
  }
  return [
    ...raster.flatMap((format) =>
      [...new Set(scales)].map((scale) => ({
        format,
        scale,
        suffix: `.${format}`,
        directory: `drawable-${ANDROID_DENSITIES[scale]}`,
      })),
    ),
    ...(formats.includes("svg") ? [{ format: "svg" as const, scale: null, suffix: ".svg" }] : []),
  ];
};

/** 把格式与倍率展开为导出任务，SVG 只导出一次。 */
export const planExportJobs = (
  formats: readonly SliceFormat[],
  scales: readonly SliceScale[],
): ExportJob[] =>
  [...new Set(formats)].flatMap((format) => {
    const factors: number[] = format === "svg" ? [] : [...new Set(scales)];
    const jobs = factors.map((scale) => ({
      format,
      scale,
      suffix: `${scale !== 1 ? `@${scale}x` : ""}.${format}`,
    }));
    return format === "svg" ? [{ format, scale: null, suffix: ".svg" }, ...jobs] : jobs;
  });

/** 会被系统当作同一个资源的文件；`format` 为 null 表示不由本工具生成。 */
interface ResourceVariant {
  format: SliceFormat | null;
  scale: number | null;
  /** 如 `@2x.png`；Android 另有 `directory`。 */
  suffix: string;
  directory?: string;
}

/**
 * iOS and Android merge files that share a name into one resource, whichever density they were
 * exported at. A name is therefore free only if no scale uses it, not just the requested ones:
 * otherwise exporting 2x and 3x separately pairs two different icons under one name.
 */
const resourceVariants = (
  platform: Platform,
  formats: readonly SliceFormat[],
): ResourceVariant[] => {
  if (platform !== "android") return planExportJobs(formats, SLICE_SCALES);
  const directories = [
    { directory: "drawable", scale: null },
    ...SLICE_SCALES.map((scale) => ({ directory: `drawable-${ANDROID_DENSITIES[scale]}`, scale })),
  ];
  return [
    ...directories.flatMap(({ directory, scale }) =>
      ["png", "jpeg", "webp", "jpg", "9.png", "xml"].map((extension) => ({
        directory,
        scale,
        suffix: `.${extension}`,
        format: scale === null ? null : (formats.find((format) => format === extension) ?? null),
      })),
    ),
    ...(formats.includes("svg") ? [{ format: "svg" as const, scale: null, suffix: ".svg" }] : []),
  ];
};

const relativePath = (stem: string, { directory, suffix }: ResourceVariant | ExportJob): string =>
  `${directory ? `${directory}/` : ""}${stem}${suffix}`;

/**
 * 选择文件名并记入 `claimed`，冲突时追加 `_1`、`_2`。
 * 磁盘上已有的同名文件全部通过 `isSame` 时沿用原名，这样补导其他倍率能与原图配对，重复导出也不会堆积副本。
 */
export const reserveStem = async (
  name: unknown,
  pathsOf: (stem: string) => string[],
  { existing, claimed }: { existing: ReadonlySet<string>; claimed: Set<string> },
  isSame: (stem: string) => Promise<boolean>,
): Promise<string> => {
  const base = toSafeStem(name);
  for (let index = 0; ; index += 1) {
    const stem = index === 0 ? base : `${base}_${index}`;
    const paths = pathsOf(stem).map((path) => path.toLowerCase());
    if (paths.some((path) => claimed.has(path))) continue;
    if (paths.some((path) => existing.has(path)) && !(await isSame(stem))) continue;
    for (const path of paths) claimed.add(path);
    return stem;
  }
};

const fetchSource = async (
  design: DesignData,
  source: SliceSource,
  fetchImpl: Fetch,
  assetCache?: AssetCache,
  assetInflight?: Map<string, Promise<BytesResponse>>,
): Promise<SourceImage> => {
  const sharp = await loadSharp();
  const response = await fetchAsset(
    assetUrl(design.node, design.genome, source.hash),
    fetchImpl,
    assetCache,
    assetInflight,
  );
  try {
    const metadata = await sharp(response.bytes).metadata();
    if (source.variant === "svg" && metadata.format !== "svg") {
      throw new MoonvyError("DECODE_ERROR", "The SVG slice source is not an SVG image.");
    }
    return {
      data: Buffer.from(response.bytes),
      width: metadata.width ?? 0,
      height: metadata.height ?? 0,
    };
  } catch (error) {
    if (isMoonvyError(error)) throw error;
    throw new MoonvyError("DECODE_ERROR", "The slice source is not a readable image.", {
      cause: error,
    });
  }
};

/** 允许的取整与抗锯齿误差（设计稿 px）。 */
const FIT_TOLERANCE = 1.5;

/** 比较切图与图层框的尺寸；一致或无法换算时返回空对象。 */
const describeFit = (
  slice: SliceInfo,
  source: SliceSource,
  image: SourceImage,
  rendered: RenderedImage,
  designRatio: number | null,
): Pick<ExportFileResult, "layerFit" | "layerWidth" | "layerHeight"> => {
  // SVG 直接使用设计稿 px；位图的 `ratio` 相对逻辑尺寸，需要设计稿倍率才能换算。
  const density =
    source.variant === "svg" ? 1 : source.ratio && designRatio ? source.ratio / designRatio : null;
  if (density === null || slice.width <= 0 || slice.height <= 0 || image.width <= 0) return {};
  const extra = [image.width / density - slice.width, image.height / density - slice.height];
  const smaller = extra.some((value) => value < -FIT_TOLERANCE);
  const larger = extra.some((value) => value > FIT_TOLERANCE);
  if (!smaller && !larger) return {};
  const outputDensity = (rendered.width / image.width) * density;
  return {
    layerFit: smaller && larger ? "different" : smaller ? "cropped" : "overflow",
    layerWidth: Math.round(slice.width * outputDensity),
    layerHeight: Math.round(slice.height * outputDensity),
  };
};

/** 把源图转码为目标格式。 */
const render = async (
  image: SourceImage,
  source: SliceSource,
  format: SliceFormat,
  scale: number,
): Promise<RenderedImage> => {
  if (format === "svg") return { data: image.data, width: image.width, height: image.height };

  const sharp = await loadSharp();
  const factor = scale / (source.ratio ?? 1);
  const width = Math.max(1, Math.round(image.width * factor));
  const height = Math.max(1, Math.round(image.height * factor));
  // SVG 没有固有像素，提高栅格密度以匹配倍率。
  const options = source.variant === "svg" ? { density: Math.max(1, Math.round(72 * factor)) } : {};
  const resized = sharp(image.data, options).resize(width, height, { fit: "fill" });
  const output = { resolveWithObject: true } as const;

  switch (format) {
    case "png":
      return withSize(await resized.png().toBuffer(output), width, height);
    case "jpeg":
      return withSize(
        await resized.flatten({ background: "#ffffff" }).jpeg({ quality: 90 }).toBuffer(output),
        width,
        height,
      );
    case "webp":
      return withSize(await resized.webp({ lossless: true }).toBuffer(output), width, height);
    case "avif":
      return withSize(await resized.avif({ quality: 80 }).toBuffer(output), width, height);
    case "jxl": {
      const encode = await getJxlEncoder();
      const pixels = await resized.toColourspace("srgb").ensureAlpha().raw().toBuffer();
      const bytes = await encode(
        { data: new Uint8ClampedArray(pixels), width, height },
        { lossless: true },
      );
      return { data: new Uint8Array(bytes), width, height };
    }
    case "pdf": {
      const { PDFDocument } = await import("pdf-lib");
      // 默认会写入当前时间，使相同内容每次导出的字节都不同。
      const pdf = await PDFDocument.create({ updateMetadata: false });
      const embedded = await pdf.embedPng(await resized.png().toBuffer());
      // 1pt = 1/72 英寸 = 0.75px。
      const page = pdf.addPage([(width / scale) * 0.75, (height / scale) * 0.75]);
      page.drawImage(embedded, { x: 0, y: 0, width: page.getWidth(), height: page.getHeight() });
      return { data: new Uint8Array(await pdf.save()), width, height };
    }
    default:
      throw new MoonvyError("VALIDATION", `Unsupported slice format: ${String(format)}.`);
  }
};

const withSize = (
  output: { data: Buffer; info: OutputInfo },
  width: number,
  height: number,
): RenderedImage => ({
  data: output.data,
  width,
  height,
});

/**
 * 确保输出目录存在并返回已有文件名。
 * `guard` 为 true 时拒绝被符号链接重定向的目录；用户指定的根目录不受限制。
 */
const prepareDirectory = async (
  resolvedPath: string,
  guard: boolean,
): Promise<{ path: string; used: Set<string> }> => {
  await ensureDirectory(resolvedPath);
  const real = await realpath(resolvedPath);
  if (guard) {
    const samePath =
      process.platform === "win32"
        ? real.toLowerCase() === resolvedPath.toLowerCase()
        : real === resolvedPath;
    if (!samePath) {
      throw new MoonvyError(
        "IO_ERROR",
        `Output directory ${resolvedPath} is redirected to ${real}.`,
      );
    }
  }
  return {
    path: real,
    used: new Set((await readdir(real)).map((name) => name.toLowerCase())),
  };
};

/**
 * 按格式与倍率批量导出切图，不覆盖已有文件，单个文件失败不影响其余导出。
 * 链接不合法时抛出 `VALIDATION`，画板不存在时抛出 `NOT_FOUND`。
 */
export const exportSlices = async (
  design: DesignData,
  options: ExportSlicesOptions,
  deps: SliceDependencies,
): Promise<ExportSlicesResult> => {
  const outputDir = resolveOutputDir(options.outputDir);
  // 先确认能处理图片，否则每个切图都会各报一次同样的错误。
  await loadSharp();
  const formats = options.formats ?? ["png"];
  const platform = options.platform ?? "web";
  const scales = options.scales ?? DEFAULT_SCALES[platform];

  const designRatio = toFiniteNumber(asRecord(asRecord(design.genome).meta).designRatio);
  const all = listSlices(deps.reader, options.frameId);
  const wanted = options.nodeIds ? new Set(options.nodeIds) : null;
  const slices = wanted ? all.filter((slice) => wanted.has(slice.nodeId)) : all;
  if (wanted && slices.length !== wanted.size) {
    throw new MoonvyError("VALIDATION", "Unknown slice nodeId in selected scope.");
  }

  const jobs =
    platform === "android" ? planAndroidJobs(formats, scales) : planExportJobs(formats, scales);
  const subdirectories = new Set(jobs.flatMap((job) => job.directory ?? []));
  const variants = resourceVariants(platform, formats);
  // 根目录只解析一次真实路径，画板目录在其下创建。
  const root = await prepareDirectory(outputDir, false);
  const directories = new Map<string, { existing: Set<string>; claimed: Set<string> }>();
  const groupByFrame = options.groupByFrame === true;
  // 同一次批量导出内复用相同哈希的源文件，避免重复下载相同资源。
  const sourceCache = new Map<string, Promise<SourceImage>>();
  const loadSource = (source: SliceSource): Promise<SourceImage> => {
    let pending = sourceCache.get(source.hash);
    if (!pending) {
      pending = fetchSource(
        design,
        source,
        deps.fetchImpl ?? globalThis.fetch,
        deps.assetCache,
        deps.assetInflight,
      );
      sourceCache.set(source.hash, pending);
    }
    return pending;
  };

  /** 磁盘上的同名文件是否都是该切图对应倍率的导出结果。 */
  const matchesDisk = async (
    slice: SliceInfo,
    folder: string,
    stem: string,
    existing: ReadonlySet<string>,
  ): Promise<boolean> => {
    for (const variant of variants) {
      const path = relativePath(stem, variant);
      if (!existing.has(path.toLowerCase())) continue;
      const { format } = variant;
      const scale = variant.scale ?? 1;
      const source = format && selectSource(slice.sources, format, scale);
      if (!format || !source) return false;
      try {
        const rendered = await render(await loadSource(source), source, format, scale);
        if (!(await readFile(join(folder, path))).equals(rendered.data)) return false;
      } catch {
        // 无法确认是同一张图就换名字；下载或解码失败会在导出该切图时报告。
        return false;
      }
    }
    return true;
  };

  // 预留文件名时要逐个核对磁盘内容，先并发下载好，避免重复导出时一张张等待。
  const sources = slices.flatMap((slice) =>
    jobs.flatMap((job) => selectSource(slice.sources, job.format, job.scale ?? 1) ?? []),
  );
  // 下载失败在导出对应切图时逐个报告。
  await mapConcurrent(sources, DOWNLOAD_CONCURRENCY, (source) =>
    loadSource(source).catch(() => null),
  );

  // 文件名必须按顺序预留，之后才能并发写入。
  const plans: {
    slice: SliceInfo;
    folder: string;
    stem: string;
    existing: ReadonlySet<string>;
  }[] = [];
  for (const slice of slices) {
    const folder = groupByFrame
      ? join(root.path, `${toSafeStem(slice.frameName)}_${toSafeStem(slice.frameId)}`)
      : root.path;
    let names = directories.get(folder);
    if (!names) {
      const existing =
        folder === root.path ? root.used : (await prepareDirectory(folder, true)).used;
      for (const name of subdirectories) await prepareDirectory(join(folder, name), true);
      if (platform === "android") {
        for (const entry of await readdir(folder, { withFileTypes: true })) {
          if (!entry.isDirectory() || !/^drawable(-|$)/.test(entry.name)) continue;
          for (const file of await readdir(join(folder, entry.name))) {
            existing.add(`${entry.name}/${file}`.toLowerCase());
          }
        }
      }
      names = { existing, claimed: new Set() };
      directories.set(folder, names);
    }

    const rename = options.rename?.[slice.nodeId];
    const name = rename ?? slice.name;
    const { existing } = names;
    const stem = await reserveStem(
      platform === "android" ? toAndroidResourceName(name) : name,
      (candidate) => variants.map((variant) => relativePath(candidate, variant)),
      names,
      (candidate) => matchesDisk(slice, folder, candidate, existing),
    );
    plans.push({ slice, folder, stem, existing });
  }

  const exportSlice = async ({
    slice,
    folder,
    stem,
    existing,
  }: (typeof plans)[number]): Promise<ExportFileResult[]> => {
    const files: ExportFileResult[] = [];
    for (const job of jobs) {
      const scale = job.scale ?? 1;
      const entry: ExportFileResult = {
        nodeId: slice.nodeId,
        format: job.format,
        scale: job.scale,
        filename: `${stem}${job.suffix}`,
        status: "skipped",
      };
      const source = selectSource(slice.sources, job.format, scale);
      if (!source) {
        files.push({
          ...entry,
          reason: job.format === "svg" ? "No SVG source" : "No source at requested resolution",
        });
        continue;
      }

      try {
        const image = await loadSource(source);
        const rendered = await render(image, source, job.format, scale);
        const relative = relativePath(stem, job);
        const path = join(folder, relative);
        // 该名字能被选中，说明已有的同名文件都已核对过内容。
        const unchanged = existing.has(relative.toLowerCase());
        if (!unchanged) await writeFileExclusive(path, rendered.data);
        files.push({
          ...entry,
          status: unchanged ? "unchanged" : "saved",
          path,
          width: rendered.width,
          height: rendered.height,
          sourceVariant: source.variant,
          sourceRatio: source.ratio,
          ...describeFit(slice, source, image, rendered, designRatio),
        });
      } catch (error) {
        files.push({ ...entry, status: "failed", reason: describe(error) });
      }
    }
    return files;
  };
  const files = (await mapConcurrent(plans, DOWNLOAD_CONCURRENCY, exportSlice)).flat();

  const count = (status: ExportStatus): number =>
    files.filter((file) => file.status === status).length;
  return {
    sliceCount: slices.length,
    saved: count("saved"),
    unchanged: count("unchanged"),
    skipped: count("skipped"),
    failed: count("failed"),
    files,
  };
};

const describe = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);
