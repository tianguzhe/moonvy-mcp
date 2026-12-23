import { readdir, readFile, realpath } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";

import sharp, { type OutputInfo } from "sharp";

import { DOWNLOAD_TIMEOUT_MS, MAX_ASSET_BYTES } from "../constants";
import { isMoonvyError, MoonvyError } from "../errors";
import type { DesignData, GenomeNode, SliceFormat, SliceScale } from "../types/moonvy";
import { toSafeStem } from "../utils/filename";
import { ensureDirectory, resolveOutputDir, writeFileExclusive } from "../utils/fs";
import { toFiniteNumber } from "../utils/number";
import { asRecord, childrenOf, getString, stringify } from "../utils/record";
import { assetUrl } from "./assets";
import type { GenomeReader } from "./genome/reader";
import { requestBytes, type Fetch } from "./http";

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
}

export type ExportStatus = "saved" | "skipped" | "failed";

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
  /** 跳过或失败的原因。 */
  reason?: string;
}

export interface ExportSlicesResult {
  sliceCount: number;
  saved: number;
  skipped: number;
  failed: number;
  files: ExportFileResult[];
}

export interface SliceDependencies {
  reader: Pick<GenomeReader, "pagesInScope">;
  fetchImpl?: Fetch;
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
      slices.push({
        nodeId: stringify(node.id),
        name: stringify(node.name),
        frameId: stringify(frame.id),
        frameName: stringify(frame.name),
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

/** 选择不与已有文件重名的文件名，冲突时追加 `_1`、`_2`。 */
export const reserveStem = (
  name: unknown,
  suffixes: readonly string[],
  used: Set<string>,
): string => {
  const base = toSafeStem(name);
  let stem = base;
  for (
    let index = 1;
    suffixes.some((suffix) => used.has(`${stem}${suffix}`.toLowerCase()));
    index += 1
  ) {
    stem = `${base}_${index}`;
  }
  for (const suffix of suffixes) used.add(`${stem}${suffix}`.toLowerCase());
  return stem;
};

const fetchSource = async (
  design: DesignData,
  source: SliceSource,
  fetchImpl: Fetch,
): Promise<SourceImage> => {
  const response = await requestBytes(
    assetUrl(design.node, design.genome, source.hash),
    { timeoutMs: DOWNLOAD_TIMEOUT_MS, maxBytes: MAX_ASSET_BYTES, label: "Slice download" },
    fetchImpl,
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

/** 把源图转码为目标格式。 */
const render = async (
  image: SourceImage,
  source: SliceSource,
  format: SliceFormat,
  scale: number,
): Promise<RenderedImage> => {
  if (format === "svg") return { data: image.data, width: image.width, height: image.height };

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
      const pdf = await PDFDocument.create();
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
  const formats = options.formats ?? ["png"];
  const scales = options.scales ?? [1];

  const all = listSlices(deps.reader, options.frameId);
  const wanted = options.nodeIds ? new Set(options.nodeIds) : null;
  const slices = wanted ? all.filter((slice) => wanted.has(slice.nodeId)) : all;
  if (wanted && slices.length !== wanted.size) {
    throw new MoonvyError("VALIDATION", "Unknown slice nodeId in selected scope.");
  }

  const jobs = planExportJobs(formats, scales);
  const suffixes = jobs.map((job) => job.suffix);
  const files: ExportFileResult[] = [];
  // 根目录只解析一次真实路径，画板目录在其下创建。
  const root = await prepareDirectory(outputDir, false);
  const directories = new Map<string, Set<string>>([[root.path, root.used]]);
  const groupByFrame = options.groupByFrame === true;
  // 同一次批量导出内复用相同哈希的源文件，避免重复下载相同资源。
  const sourceCache = new Map<string, Promise<SourceImage>>();

  for (const slice of slices) {
    const folder = groupByFrame
      ? join(root.path, `${toSafeStem(slice.frameName)}_${toSafeStem(slice.frameId)}`)
      : root.path;
    let used = directories.get(folder);
    if (!used) {
      used = (await prepareDirectory(folder, true)).used;
      directories.set(folder, used);
    }

    const rename = options.rename?.[slice.nodeId];
    const stem = reserveStem(rename ?? slice.name, suffixes, used);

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
        let pending = sourceCache.get(source.hash);
        if (!pending) {
          pending = fetchSource(design, source, deps.fetchImpl ?? globalThis.fetch);
          sourceCache.set(source.hash, pending);
        }
        const rendered = await render(await pending, source, job.format, scale);
        const path = join(folder, entry.filename);
        await writeFileExclusive(path, rendered.data);
        files.push({
          ...entry,
          status: "saved",
          path,
          width: rendered.width,
          height: rendered.height,
          sourceVariant: source.variant,
          sourceRatio: source.ratio,
        });
      } catch (error) {
        files.push({ ...entry, status: "failed", reason: describe(error) });
      }
    }
  }

  const count = (status: ExportStatus): number =>
    files.filter((file) => file.status === status).length;
  return {
    sliceCount: slices.length,
    saved: count("saved"),
    skipped: count("skipped"),
    failed: count("failed"),
    files,
  };
};

const describe = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);
