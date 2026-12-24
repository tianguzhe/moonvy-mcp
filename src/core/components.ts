import { join } from "node:path";

import { MoonvyError } from "../errors";
import type { LayerTreeNode } from "../types/style";
import { readJsonIfExists } from "../utils/fs";
import { getString, isRecord } from "../utils/record";
import { workspaceDataDir } from "./catalog";

/** 设计稿组件对应的代码组件。 */
export interface CodeComponent {
  /** 设计稿中的组件名，与图层的 `component` 一致。 */
  name: string;
  /** 导入路径，如 `@/components/PlayIcon`。 */
  import: string;
  /** 导出名；省略时由调用方查看源文件。 */
  component?: string;
  /** 用法示例，如 `<PlayIcon size={24} />`。 */
  usage?: string;
  notes?: string;
}

export type Mapping = Omit<CodeComponent, "name">;

export const COMPONENTS_FILENAME = "components.json";
export const TOKENS_FILENAME = "tokens.json";
const WILDCARD = "/*";

const parseMapping = (value: unknown): Mapping | null => {
  if (typeof value === "string" && value !== "") return { import: value };
  if (!isRecord(value)) return null;
  const path = getString(value.import);
  if (!path) return null;
  const component = getString(value.component);
  const usage = getString(value.usage);
  const notes = getString(value.notes);
  return {
    import: path,
    ...(component ? { component } : {}),
    ...(usage ? { usage } : {}),
    ...(notes ? { notes } : {}),
  };
};

/** 读取 `<workspaceDir>/.moonvy-mcp/components.json`；文件不存在时为空，内容有误时报错以便用户修正。 */
export const readComponentMap = async (workspaceDir: string): Promise<Map<string, Mapping>> => {
  const path = join(workspaceDataDir(workspaceDir), COMPONENTS_FILENAME);
  const raw = await readJsonIfExists(path);
  if (raw === undefined) return new Map();
  if (!isRecord(raw)) {
    throw new MoonvyError("DECODE_ERROR", `${path} must be a JSON object keyed by component name.`);
  }
  return new Map(
    Object.entries(raw).map(([name, value]) => {
      const mapping = parseMapping(value);
      if (!mapping) {
        throw new MoonvyError(
          "DECODE_ERROR",
          `${path}: "${name}" must be an import path or an object with an "import" field.`,
        );
      }
      return [name, mapping];
    }),
  );
};

/** 精确匹配优先，其次取最长的 `前缀/*`，使同一组件的多个变体只需配置一次。 */
export const findMapping = (
  mappings: ReadonlyMap<string, Mapping>,
  name: string,
): Mapping | undefined => {
  const exact = mappings.get(name);
  if (exact) return exact;
  const [best] = [...mappings.keys()]
    .filter((key) => key.endsWith(WILDCARD) && name.startsWith(key.slice(0, -1)))
    .toSorted((a, b) => b.length - a.length);
  return best === undefined ? undefined : mappings.get(best);
};

/** 图层树中用到的组件，分为已有代码组件的和尚未映射的。 */
export const resolveComponents = (
  tree: readonly LayerTreeNode[],
  mappings: ReadonlyMap<string, Mapping>,
): { codeComponents: CodeComponent[]; unmappedComponents: string[] } => {
  const names = new Set<string>();
  const visit = (node: LayerTreeNode): void => {
    if (node.component) names.add(node.component);
    node.children?.forEach(visit);
  };
  tree.forEach(visit);

  const codeComponents: CodeComponent[] = [];
  const unmappedComponents: string[] = [];
  for (const name of names) {
    const mapping = findMapping(mappings, name);
    if (mapping) codeComponents.push({ name, ...mapping });
    else unmappedComponents.push(name);
  }
  return { codeComponents, unmappedComponents };
};

/** 读取 `<workspaceDir>/.moonvy-mcp/tokens.json`：设计稿的样式名或变量名 → 代码中的写法。 */
export const readTokenMap = async (workspaceDir: string): Promise<Map<string, string>> => {
  const path = join(workspaceDataDir(workspaceDir), TOKENS_FILENAME);
  const raw = await readJsonIfExists(path);
  if (raw === undefined) return new Map();
  const entries = Object.entries(isRecord(raw) ? raw : { "": null });
  return new Map(
    entries.map(([name, value]) => {
      const code = getString(value);
      if (!code) {
        throw new MoonvyError(
          "DECODE_ERROR",
          `${path} must be a JSON object of design token name to code, such as "var(--primary)".`,
        );
      }
      return [name, code];
    }),
  );
};

/** 图层树中用到的样式名和变量名，分为已对应到代码的和尚未对应的。 */
export const resolveTokens = (
  tree: readonly LayerTreeNode[],
  mappings: ReadonlyMap<string, string>,
): { codeTokens?: Record<string, string>; unmappedTokens?: string[] } => {
  const names = new Set<string>();
  const visit = (node: LayerTreeNode): void => {
    for (const name of Object.values(node.style?.styleNames ?? {})) names.add(name);
    node.children?.forEach(visit);
  };
  tree.forEach(visit);
  const mapped = [...names].flatMap((name): [string, string][] => {
    const code = mappings.get(name);
    return code ? [[name, code]] : [];
  });
  const unmapped = [...names].filter((name) => !mappings.has(name));
  return {
    ...(mapped.length > 0 ? { codeTokens: Object.fromEntries(mapped) } : {}),
    ...(unmapped.length > 0 ? { unmappedTokens: unmapped } : {}),
  };
};

/** 折叠的实例中最多列出的文字数。 */
const MAX_TEXTS = 20;

/**
 * 不展开已有代码组件的实例，只留文字；展开内部图层会让模型重写一遍。
 * 起点不折叠，这样仍可用 `nodeId` 查看实例内部。
 */
export const collapseMapped = (
  tree: readonly LayerTreeNode[],
  mappings: ReadonlyMap<string, Mapping>,
): LayerTreeNode[] => {
  const textsOf = (node: LayerTreeNode): string[] => [
    ...(node.text ? [node.text] : []),
    ...(node.children ?? []).flatMap(textsOf),
  ];
  const visit = (node: LayerTreeNode, isRoot: boolean): LayerTreeNode => {
    const { children, ...own } = node;
    if (!children) return node;
    if (isRoot || !node.component || !findMapping(mappings, node.component)) {
      return { ...own, children: children.map((child) => visit(child, false)) };
    }
    const texts = children.flatMap(textsOf).slice(0, MAX_TEXTS);
    return {
      ...own,
      childCount: node.childCount ?? children.length,
      ...(texts.length > 0 ? { texts } : {}),
    };
  };
  return tree.map((node) => visit(node, true));
};
