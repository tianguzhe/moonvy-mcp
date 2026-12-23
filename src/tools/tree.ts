import { readComponentMap, resolveComponents } from "../core/components";
import { compactTree } from "../core/genome/compact";
import type { GenomeReader } from "../core/genome/reader";
import type { LayerTree, TreeOptions } from "../types/style";
import { renderWithinBudget } from "./budget";
import { serialize, type OutputFormat } from "./response";

interface RenderOptions {
  detail: "compact" | "full";
  format: OutputFormat;
  maxChars: number;
  /** 提供时附带代码组件映射。 */
  workspaceDir?: string;
}

/** 读取图层树并在字符预算内序列化，`header` 中的字段排在图层树之前。 */
export const renderTree = async (
  reader: Pick<GenomeReader, "buildTree" | "shortId">,
  options: TreeOptions,
  { detail, format, maxChars, workspaceDir }: RenderOptions,
  header: object = {},
): Promise<string> => {
  const mappings = workspaceDir === undefined ? null : await readComponentMap(workspaceDir);
  const build = (maxNodes = options.maxNodes): LayerTree =>
    reader.buildTree({ ...options, maxNodes, collapseSlices: detail === "compact" });
  const render = (tree: LayerTree, cut: boolean): string =>
    serialize(
      {
        ...header,
        ...(mappings ? resolveComponents(tree.tree, mappings) : {}),
        ...(cut ? { truncatedBy: "maxChars" } : {}),
        ...(detail === "full" ? tree : compactTree(tree)),
      },
      format,
      reader.shortId,
    );
  return renderWithinBudget(build, render, maxChars);
};
