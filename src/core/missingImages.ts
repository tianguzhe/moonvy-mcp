import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { TRAVERSAL_LIMITS } from "../constants";
import { MoonvyError } from "../errors";
import type { DesignData } from "../types/moonvy";
import type { LayerTreeNode } from "../types/style";
import { isRecord, stringify } from "../utils/record";
import { redact } from "../utils/redact";
import { workspaceDataDir } from "./catalog";
import type { GenomeReader } from "./genome/reader";

/** 未标切图、因此没有源文件的图片。 */
export interface MissingImage {
  nodeId: string;
  name: string;
  /** 从画板到该图层的名称路径，便于在月维中定位。 */
  path: string;
  width: number;
  height: number;
}

export interface MissingImagesEntry {
  name: string;
  url: string;
  checkedAt: string;
  images: MissingImage[];
}

export interface MissingImagesFile {
  version: 1;
  note: string;
  /** 以设计文件 ID 为键。 */
  designs: Record<string, MissingImagesEntry>;
}

const FILENAME = "missing-images.json";
const NOTE =
  "这些图片在月维中未标为切图，没有源文件。静态图请设计师标为切图后重新上传，动态内容使用占位图。本文件由 moonvy_record_missing_images 生成。";

/** 收集可见图层中没有源文件的图片；已标切图的图层及其内容可以导出，不计入。 */
export const findMissingImages = (
  reader: Pick<GenomeReader, "buildTree">,
): { images: MissingImage[]; truncated: boolean } => {
  const { tree, truncated } = reader.buildTree({
    maxDepth: TRAVERSAL_LIMITS.hardMaxDepth,
    maxNodes: TRAVERSAL_LIMITS.hardMaxNodes,
  });
  const images: MissingImage[] = [];
  const visit = (node: LayerTreeNode, parents: string[]): void => {
    if (node.hasSlice) return;
    const path = [...parents, node.name];
    if (node.style?.fills.includes("image:unknown")) {
      images.push({
        nodeId: node.id,
        name: node.name,
        path: path.join(" / "),
        width: node.width,
        height: node.height,
      });
    }
    for (const child of node.children ?? []) visit(child, path);
  };
  for (const page of tree) visit(page, []);
  return { images, truncated };
};

const readExisting = async (path: string): Promise<MissingImagesFile["designs"]> => {
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw error;
  }
  let designs: unknown;
  try {
    designs = (JSON.parse(raw) as Partial<MissingImagesFile> | null)?.designs;
  } catch (cause) {
    throw new MoonvyError("DECODE_ERROR", `${path} is not valid JSON; fix or delete it.`, {
      cause,
    });
  }
  // 结构不符时报错而不是当作空文件，避免覆盖用户内容。
  if (!isRecord(designs)) {
    throw new MoonvyError("DECODE_ERROR", `${path} has an unexpected format; fix or delete it.`);
  }
  return designs as MissingImagesFile["designs"];
};

/** Agent 可能并行记录多张设计稿，读改写需排队，否则会互相覆盖。 */
let writeQueue: Promise<unknown> = Promise.resolve();

/**
 * 把一张设计稿的缺图情况写入 `<workspaceDir>/.moonvy-mcp/missing-images.json`。
 * 只替换该设计稿的记录；图片补齐后记录自动移除。
 */
export const recordMissingImages = async (
  workspaceDir: string,
  design: Pick<DesignData, "ids" | "node">,
  reader: Pick<GenomeReader, "buildTree">,
): Promise<{ path: string; count: number; images: MissingImage[]; truncated: boolean }> => {
  const dir = workspaceDataDir(workspaceDir);
  const path = join(dir, FILENAME);
  const { images, truncated } = findMissingImages(reader);
  const id = stringify(design.ids.fileId ?? design.ids.dirId);

  const update = async (): Promise<void> => {
    const { [id]: previous, ...others } = await readExisting(path);
    if (images.length === 0 && !previous) return;
    const designs: MissingImagesFile["designs"] = { ...others };
    if (images.length > 0) {
      designs[id] = {
        name: stringify(design.node.name),
        url: design.ids.cleanUrl,
        checkedAt: new Date().toISOString(),
        images,
      };
    }
    const file: MissingImagesFile = { version: 1, note: NOTE, designs };
    await mkdir(dir, { recursive: true });
    await writeFile(path, `${JSON.stringify(redact(file), null, 2)}\n`, "utf8");
  };
  const runAfter = async (previous: Promise<unknown>): Promise<void> => {
    try {
      await previous;
    } catch {
      // 前一次失败已由其调用方处理，不影响本次写入。
    }
    await update();
  };
  const pending = runAfter(writeQueue);
  writeQueue = pending;
  await pending;
  return { path, count: images.length, images, truncated };
};
