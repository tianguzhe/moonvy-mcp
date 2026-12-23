import type { GenomeReader } from "../core/genome/reader";
import { MoonvyError } from "../errors";
import type { DesignData } from "../types/moonvy";
import type { ToolContext } from "./types";

/** 加载设计稿并创建 genome 读取器。 */
export const loadDesign = async (
  context: Pick<ToolContext, "client" | "createReader">,
  url: string,
): Promise<{ design: DesignData; reader: GenomeReader }> => {
  const design = await context.client.getDesignData(url);
  return { design, reader: context.createReader(design.genome) };
};

/** 解析资源下载所需的设计上下文。图层 ID 需要 genome，文件 ID 只用文件节点。 */
export const loadAssetDesign = async (
  context: Pick<ToolContext, "client" | "createReader">,
  url: string,
  nodeId: string,
): Promise<{ design: DesignData; reader: Pick<GenomeReader, "findNode"> }> => {
  if (nodeId.includes(":")) return loadDesign(context, url);

  const ids = context.client.parseUrl(url);
  const node = await context.client.fetchNodeFull(ids.projectId, nodeId);
  if (!node.id && !node.nodeId && Object.keys(node).length === 0) {
    throw new MoonvyError("NOT_FOUND", `File ${nodeId} was not found in the project.`);
  }
  return {
    design: { ids, node, genome: {} },
    reader: context.createReader({}),
  };
};
