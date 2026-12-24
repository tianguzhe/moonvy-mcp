import { readdir, readFile, stat, writeFile } from "node:fs/promises";
import { basename, dirname, extname, join, relative, resolve, sep } from "node:path";

import { TRAVERSAL_LIMITS } from "../constants";
import type { ScopeOptions } from "../types/style";
import { ensureDirectory, readJsonIfExists } from "../utils/fs";
import { createQueue } from "../utils/queue";
import { asRecord } from "../utils/record";
import { workspaceDataDir } from "./catalog";
import {
  collapseMapped,
  COMPONENTS_FILENAME,
  readComponentMap,
  readTokenMap,
  resolveComponents,
  resolveTokens,
  TOKENS_FILENAME,
  type Mapping,
} from "./components";
import type { GenomeReader } from "./genome/reader";

/** 扫描项目的上限；候选只是建议，扫不全时以 `scanTruncated` 说明。 */
const SCAN_LIMITS = { files: 5_000, depth: 12, styleFiles: 200, styleBytes: 200_000 } as const;
const SKIPPED_DIRECTORIES = new Set([
  "node_modules",
  "bower_components",
  "dist",
  "build",
  "coverage",
  "vendor",
  "Pods",
  "DerivedData",
  "unpackage",
]);
const COMPONENT_EXTENSIONS = new Set([
  ".vue",
  ".tsx",
  ".jsx",
  ".svelte",
  ".wxml",
  ".swift",
  ".kt",
  ".dart",
]);
const STYLE_EXTENSIONS = new Set([".css", ".scss", ".sass", ".less"]);
const MAX_CANDIDATES = 3;
/** 名称中相同单词的占比达到该值才算候选。 */
const MIN_NAME_SCORE = 0.5;

interface ScannedFiles {
  components: string[];
  styles: string[];
  truncated: boolean;
}

/** 列出项目中的组件与样式文件；不进入隐藏目录、依赖和构建产物，也不跟随符号链接。 */
const scanFiles = async (root: string): Promise<ScannedFiles> => {
  const result: ScannedFiles = { components: [], styles: [], truncated: false };
  const queue = [{ path: root, depth: 0 }];
  let count = 0;
  for (const directory of queue) {
    let entries;
    try {
      entries = await readdir(directory.path, { withFileTypes: true });
    } catch (error) {
      // 根目录读不了说明路径有误；个别子目录没有权限时，其余部分仍可给出建议。
      if (directory.depth === 0) throw error;
      result.truncated = true;
      continue;
    }
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      const path = join(directory.path, entry.name);
      if (entry.isDirectory()) {
        if (SKIPPED_DIRECTORIES.has(entry.name)) continue;
        if (directory.depth < SCAN_LIMITS.depth) queue.push({ path, depth: directory.depth + 1 });
        else result.truncated = true;
        continue;
      }
      if (!entry.isFile()) continue;
      count += 1;
      if (count > SCAN_LIMITS.files) return { ...result, truncated: true };
      const extension = extname(entry.name).toLowerCase();
      if (COMPONENT_EXTENSIONS.has(extension)) result.components.push(path);
      if (STYLE_EXTENSIONS.has(extension)) result.styles.push(path);
    }
  }
  return result;
};

const wordsOf = (name: string): Set<string> =>
  new Set(
    name
      .replaceAll(/([a-z\d])([A-Z])/g, "$1 $2")
      .toLowerCase()
      .match(/[a-z]+|\d+|\p{Script=Han}+/gu) ?? [],
  );

const nameScore = (a: string, b: string): number => {
  const [left, right] = [wordsOf(a), wordsOf(b)];
  const shared = [...left].filter((word) => right.has(word)).length;
  return shared / Math.max(left.size, right.size, 1);
};

const topMatches = <T>(items: readonly T[], scoreOf: (item: T) => number): T[] =>
  items
    .map((item) => ({ item, score: scoreOf(item) }))
    .filter(({ score }) => score >= MIN_NAME_SCORE)
    .toSorted((a, b) => b.score - a.score)
    .slice(0, MAX_CANDIDATES)
    .map(({ item }) => item);

interface StyleVariable {
  code: string;
  value: string;
  file: string;
}

/** 统一大小写、空格和三位色值，便于比较。 */
const normalizeValue = (value: string): string =>
  value
    .toLowerCase()
    .replaceAll(/\s+/g, "")
    .replace(/^#([\da-f])([\da-f])([\da-f])$/, "#$1$1$2$2$3$3");

const isColor = (value: string): boolean => /^(#|rgb|hsl|linear-|radial-|conic-)/.test(value);

const readVariables = async (
  root: string,
  files: readonly string[],
): Promise<{ variables: StyleVariable[]; truncated: boolean }> => {
  const variables: StyleVariable[] = [];
  let truncated = files.length > SCAN_LIMITS.styleFiles;
  for (const path of files.slice(0, SCAN_LIMITS.styleFiles)) {
    if ((await stat(path)).size > SCAN_LIMITS.styleBytes) {
      truncated = true;
      continue;
    }
    const source = await readFile(path, "utf8");
    const file = toPosix(relative(root, path));
    for (const [, name = "", value = ""] of source.matchAll(
      /(?:^|[\s;{])(--[\w-]+|\$[\w-]+|@[\w-]+)\s*:\s*([^;{}\n]+)/g,
    )) {
      variables.push({ code: name.startsWith("--") ? `var(${name})` : name, value, file });
    }
  }
  return { variables, truncated };
};

const toPosix = (path: string): string => path.split(sep).join("/");

/** `Button/index.vue` 的组件名是目录名。 */
const componentNameOf = (path: string): string => {
  const name = basename(path, extname(path));
  return name.toLowerCase() === "index" ? basename(dirname(path)) : name;
};

export interface CodeMapSuggestions {
  unmappedComponents: { name: string; candidates: string[] }[];
  unmappedTokens: { name: string; values: string[]; candidates: StyleVariable[] }[];
  /** 项目文件过多或部分读取不到，候选可能不全。 */
  scanTruncated?: true;
}

/** 找出设计稿中尚未对应到代码的组件和主题变量，并按名称与颜色值从项目中给出候选。只读。 */
export const suggestCodeMap = async (
  workspaceDir: string,
  reader: Pick<GenomeReader, "buildTree" | "extractTokens">,
  scope: ScopeOptions,
): Promise<CodeMapSuggestions> => {
  const root = resolve(workspaceDir);
  const components = await readComponentMap(workspaceDir);
  const tokens = await readTokenMap(workspaceDir);
  const { tree } = reader.buildTree({
    ...scope,
    maxDepth: TRAVERSAL_LIMITS.hardMaxDepth,
    maxNodes: TRAVERSAL_LIMITS.hardMaxNodes,
    collapseSlices: true,
  });
  const visible = collapseMapped(tree, components);
  const { unmappedComponents = [] } = resolveComponents(visible, components);
  const { unmappedTokens = [] } = resolveTokens(visible, tokens);

  const valuesByName = new Map<string, Set<string>>();
  const { namedStyles, variables: designVariables = [] } = reader.extractTokens(scope);
  for (const { name, values } of [
    ...namedStyles.map((style) => ({ name: style.name, values: Object.values(style.css) })),
    ...designVariables.map((item) => ({ name: item.name, values: Object.values(item.modes) })),
  ]) {
    const known = valuesByName.get(name) ?? new Set<string>();
    valuesByName.set(name, known);
    for (const value of values) if (typeof value === "string") known.add(value);
  }

  const files = await scanFiles(root);
  const styles = await readVariables(root, files.styles);
  return {
    unmappedComponents: unmappedComponents.map((name) => ({
      name,
      candidates: topMatches(files.components, (path) =>
        nameScore(name, componentNameOf(path)),
      ).map((path) => toPosix(relative(root, path))),
    })),
    unmappedTokens: unmappedTokens.map((name) => {
      const values = [...(valuesByName.get(name) ?? [])];
      const colors = new Set(values.map(normalizeValue).filter(isColor));
      return {
        name,
        values,
        // 颜色值相同最可靠，排在名称相近的之前。
        candidates: topMatches(
          styles.variables,
          (variable) =>
            (colors.has(normalizeValue(variable.value)) ? 1 : 0) + nameScore(name, variable.code),
        ),
      };
    }),
    ...(files.truncated || styles.truncated ? { scanTruncated: true as const } : {}),
  };
};

export interface CodeMapInput {
  /** 设计稿组件名 → 导入路径或完整说明。 */
  components?: Record<string, string | Mapping>;
  /** 设计稿样式名或变量名 → 代码写法。 */
  tokens?: Record<string, string>;
}

export interface CodeMapFile {
  path: string;
  added: string[];
  /** 原有值被本次改掉的条目，附上旧值以便恢复。 */
  replaced: { name: string; previous: unknown }[];
}

const enqueue = createQueue();

/** 合并写入一个映射文件，保留未提到的条目。 */
const mergeFile = async (path: string, entries: Record<string, unknown>): Promise<CodeMapFile> => {
  const existing = asRecord(await readJsonIfExists(path));
  const names = Object.keys(entries);
  const added = names.filter((name) => !Object.hasOwn(existing, name));
  const replaced = names
    .filter(
      (name) =>
        Object.hasOwn(existing, name) &&
        JSON.stringify(existing[name]) !== JSON.stringify(entries[name]),
    )
    .map((name) => ({ name, previous: existing[name] }));
  if (added.length + replaced.length > 0) {
    await ensureDirectory(dirname(path));
    await writeFile(path, `${JSON.stringify({ ...existing, ...entries }, null, 2)}\n`, "utf8");
  }
  return { path, added, replaced };
};

/** 把映射写入 `components.json` 与 `tokens.json`。现有文件内容有误时抛出 `DECODE_ERROR`，不会覆盖。 */
export const writeCodeMap = (
  workspaceDir: string,
  { components, tokens }: CodeMapInput,
): Promise<{ components?: CodeMapFile; tokens?: CodeMapFile }> =>
  enqueue(async () => {
    const directory = workspaceDataDir(workspaceDir);
    // 两个文件都先校验，避免写完一个才发现另一个有误。
    await readComponentMap(workspaceDir);
    await readTokenMap(workspaceDir);
    return {
      ...(components
        ? { components: await mergeFile(join(directory, COMPONENTS_FILENAME), components) }
        : {}),
      ...(tokens ? { tokens: await mergeFile(join(directory, TOKENS_FILENAME), tokens) } : {}),
    };
  });
