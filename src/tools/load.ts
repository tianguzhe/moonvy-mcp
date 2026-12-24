import type { AssetDependencies } from "../core/assets";
import type { GenomeReader } from "../core/genome/reader";
import { isMoonvyError, MoonvyError } from "../errors";
import type { DesignData, MoonvyIds } from "../types/moonvy";
import type { Platform } from "../types/style";
import { getString } from "../utils/record";
import type { ToolContext } from "./types";

/** 加载设计稿并创建 genome 读取器。 */
export const loadDesign = async (
  context: Pick<ToolContext, "client" | "createReader">,
  url: string,
  platform?: Platform,
): Promise<{ design: DesignData; reader: GenomeReader }> => {
  const design = await context.client.getDesignData(url);
  return { design, reader: context.createReader(design.genome, platform) };
};

/** 下载资源所需的依赖，共用服务的资源缓存。 */
export const assetDependencies = <Reader extends AssetDependencies["reader"]>(
  { fetchImpl, assetCache, assetInflight }: ToolContext,
  reader: Reader,
): AssetDependencies & { reader: Reader } => ({ reader, fetchImpl, assetCache, assetInflight });

/** 查询设计稿所在文件夹的名称，用于提示用户到月维中定位；设计稿在项目根目录时返回 null。 */
export const loadFolderName = async (
  context: Pick<ToolContext, "client">,
  { ids, node }: DesignData,
): Promise<string | null> => {
  // 链接可能省略目录，此时 `dirId` 就是设计稿自身。
  const folderId = getString(node.parentId) ?? (ids.fileId ? ids.dirId : null);
  if (!folderId) return null;
  try {
    return getString((await context.client.fetchNodeFull(ids.projectId, folderId)).name);
  } catch (error) {
    // 文件夹名只是辅助信息，查不到时仍要报出缺图，此时只显示设计稿名。
    if (isMoonvyError(error)) return null;
    throw error;
  }
};

/** 从可选图层参数或设计链接中解析资源工具的目标 ID。 */
export const resolveAssetTarget = (
  context: Pick<ToolContext, "client">,
  url: string,
  nodeId?: string,
): { ids: MoonvyIds; target: string } => {
  const ids = context.client.parseUrl(url);
  const target = nodeId ?? ids.fileId ?? ids.dirId;
  if (!target) {
    throw new MoonvyError(
      "INVALID_URL",
      "The URL points to a project root; a design file URL is required.",
    );
  }
  return { ids, target };
};

/** 加载链接指向的设计稿；链接不是设计稿时返回 null。 */
export const loadDesignIfPresent = async (
  context: Pick<ToolContext, "client" | "createReader">,
  url: string,
): Promise<{ design: DesignData; reader: GenomeReader } | null> => {
  try {
    return await loadDesign(context, url);
  } catch (error) {
    // 链接可能指向没有 genome 的源文件或目录，此时按文件 ID 处理。
    if (isMoonvyError(error) && (error.code === "NOT_FOUND" || error.code === "INVALID_URL")) {
      return null;
    }
    throw error;
  }
};

/**
 * 解析资源下载所需的设计上下文。图层 ID 需要 genome，文件 ID 只用文件节点。
 * Sketch 来源的图层 ID 也是 UUID，因此除链接自身的文件外都先按图层查找。
 */
export const loadAssetDesign = async (
  context: Pick<ToolContext, "client" | "createReader">,
  url: string,
  nodeId: string,
): Promise<{ design: DesignData; reader: GenomeReader }> => {
  if (nodeId.includes(":")) return loadDesign(context, url);

  const ids = context.client.parseUrl(url);
  if (nodeId !== (ids.fileId ?? ids.dirId)) {
    const loaded = await loadDesignIfPresent(context, url);
    if (loaded?.reader.findNode(nodeId)) return loaded;
  }
  const node = await context.client.fetchNodeFull(ids.projectId, nodeId);
  if (!node.id && !node.nodeId && Object.keys(node).length === 0) {
    throw new MoonvyError("NOT_FOUND", `File ${nodeId} was not found in the project.`);
  }
  return {
    design: { ids, node, genome: {} },
    reader: context.createReader({}),
  };
};
