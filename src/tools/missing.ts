import { findMapping, readComponentMap } from "../core/components";
import type { GenomeReader } from "../core/genome/reader";
import {
  countDistinct,
  findMissingImages,
  missingImagesError,
  recordMissingImages,
  type MissingImage,
  type UnverifiedShape,
} from "../core/missingImages";
import type { DesignData } from "../types/moonvy";
import type { ScopeOptions } from "../types/style";
import { loadFolderName } from "./load";
import type { OutputFormat } from "./response";
import type { ToolContext } from "./types";

interface MissingReport {
  missingImagesError?: string;
  missingImages?: MissingImage[];
  unverifiedShapes?: UnverifiedShape[];
  missingImagesFile?: { path: string; count: number; truncated: boolean };
}

/** 项目中已有代码实现的组件；未提供项目目录时都视为没有。 */
export const mappedComponents = async (
  workspaceDir: string | undefined,
): Promise<(component: string) => boolean> => {
  if (workspaceDir === undefined) return () => false;
  const mappings = await readComponentMap(workspaceDir);
  return (component) => findMapping(mappings, component) !== undefined;
};

/**
 * 范围内的缺图和待确认图层。所有返回样式的工具都必须附上，
 * 否则没有源文件的图标看起来就是普通色块，会被直接画出来。
 */
export const describeMissing = async (
  context: Pick<ToolContext, "client">,
  design: DesignData,
  reader: GenomeReader,
  scope: ScopeOptions,
  {
    format = "json",
    workspaceDir,
    record = false,
  }: { format?: OutputFormat; workspaceDir?: string; record?: boolean } = {},
): Promise<MissingReport> => {
  const isMapped = await mappedComponents(workspaceDir);
  const found = findMissingImages(reader, scope, design, isMapped);
  const withOutputId = <T extends { nodeId: string }>({ nodeId: id, ...item }: T) => ({
    ...item,
    nodeId: format === "tree" ? reader.shortId(id) : id,
  });
  const shouldRecord = workspaceDir !== undefined && record;
  const folder =
    shouldRecord || found.images.length + found.unverified.length > 0
      ? await loadFolderName(context, design)
      : null;
  const file = shouldRecord
    ? await recordMissingImages(workspaceDir, design, reader, [], folder, isMapped)
    : undefined;
  // 人工登记过的图层已确认是缺图，不能再算作待确认。
  const reported = new Map(
    file?.images.filter((image) => image.kind === "reported").map((image) => [image.nodeId, image]),
  );
  const confirmed = found.unverified.flatMap((shape) => reported.get(shape.nodeId) ?? []);
  const missingImages = [...found.images, ...confirmed].map(withOutputId);
  const unverifiedShapes = found.unverified
    .filter((shape) => !reported.has(shape.nodeId))
    .map(withOutputId);
  const error = missingImagesError({
    missing: missingImages.length,
    distinct: countDistinct(missingImages),
    unverified: unverifiedShapes.length,
    folder,
    name: String(design.node.name),
    url: design.ids.cleanUrl,
    path: file?.path,
  });
  return {
    ...(error ? { missingImagesError: error } : {}),
    ...(missingImages.length > 0 ? { missingImages } : {}),
    ...(unverifiedShapes.length > 0 ? { unverifiedShapes } : {}),
    ...(file
      ? { missingImagesFile: { path: file.path, count: file.count, truncated: file.truncated } }
      : {}),
  };
};
