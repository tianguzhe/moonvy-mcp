import {
  collapseMapped,
  readComponentMap,
  readTokenMap,
  resolveComponents,
  resolveTokens,
} from "../core/components";
import { compactTree } from "../core/genome/compact";
import type { GenomeReader } from "../core/genome/reader";
import type { DesignData } from "../types/moonvy";
import type { LayerTree, TreeOptions } from "../types/style";
import { renderWithinBudget, trimLists } from "./budget";
import { describeMissing } from "./missing";
import { serialize, type OutputFormat } from "./response";
import type { ToolContext } from "./types";

interface RenderOptions {
  detail: "compact" | "full";
  format: OutputFormat;
  maxChars: number;
  /** 提供时附带代码组件与主题变量的映射。 */
  workspaceDir?: string;
}

/** 读取图层树并在字符预算内序列化，`header` 中的字段排在图层树之前。 */
export const renderTree = async (
  reader: Pick<GenomeReader, "buildTree" | "shortId">,
  options: TreeOptions,
  { detail, format, maxChars, workspaceDir }: RenderOptions,
  header: object = {},
): Promise<string> => {
  const mappings =
    workspaceDir === undefined
      ? null
      : {
          components: await readComponentMap(workspaceDir),
          tokens: await readTokenMap(workspaceDir),
        };
  const build = (maxNodes = options.maxNodes): LayerTree => {
    const built = reader.buildTree({ ...options, maxNodes, collapseSlices: detail === "compact" });
    return mappings && detail === "compact"
      ? { ...built, tree: collapseMapped(built.tree, mappings.components) }
      : built;
  };
  const render = (tree: LayerTree, cut: boolean): string =>
    serialize(
      {
        ...header,
        ...(mappings
          ? {
              ...resolveComponents(tree.tree, mappings.components),
              ...resolveTokens(tree.tree, mappings.tokens),
            }
          : {}),
        ...(cut ? { truncatedBy: "maxChars" } : {}),
        ...(detail === "full" ? tree : compactTree(tree)),
      },
      format,
      reader.shortId,
    );
  return renderWithinBudget(build, render, maxChars);
};

/** 图层树及其缺图提示；`withStyle` 为 false 时只用于查找图层，不附带提示。 */
export const renderDesignTree = async (
  context: Pick<ToolContext, "client">,
  { design, reader }: { design: DesignData; reader: GenomeReader },
  options: TreeOptions,
  output: RenderOptions,
  header: object = {},
): Promise<string> => {
  if (options.withStyle === false) return renderTree(reader, options, output, header);
  const { frameId, nodeId } = options;
  const missing = await describeMissing(context, design, reader, { frameId, nodeId }, output);
  const { value, omitted } = trimLists(missing, output.maxChars / 4);
  return renderTree(reader, options, output, {
    ...header,
    ...value,
    ...(Object.keys(omitted).length > 0 ? { omittedItems: omitted } : {}),
  });
};
