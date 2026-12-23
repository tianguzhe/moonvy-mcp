import { mkdir, readFile, writeFile } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";

import { MoonvyError } from "../errors";
import type { ProjectNode } from "../types/moonvy";
import { redact } from "../utils/redact";

/**
 * 项目索引（clean-room 实现，工作流思想源自 cinob/moonvy-design-mcp）：
 * 把项目设计稿清单写入业务项目 `.moonvy-mcp/catalog.json`，
 * 让 Agent 按名字/别名找设计稿，而不是每次贴 UUID 链接。
 * 只存白名单字段，不存 token/cookie/原始响应。
 */
export interface CatalogEntry {
  id: string;
  name: string;
  type: string;
  url: string;
  projectId: string;
  parentId: string | null;
  aliases: string[];
  tags: string[];
  lastSyncedAt: string;
}

export interface Catalog {
  version: 1;
  projectUrl: string;
  syncedAt: string;
  designs: CatalogEntry[];
}

/** 业务项目中存放本服务数据的目录。 */
export const workspaceDataDir = (workspaceDir: string): string => {
  if (!isAbsolute(workspaceDir)) {
    throw new MoonvyError("VALIDATION", "workspaceDir must be an absolute path.");
  }
  return join(resolve(workspaceDir), ".moonvy-mcp");
};

export const readCatalog = async (workspaceDir: string): Promise<Catalog | null> => {
  const path = join(workspaceDataDir(workspaceDir), "catalog.json");
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  let parsed: Partial<Catalog> | null;
  try {
    parsed = JSON.parse(raw) as Partial<Catalog> | null;
  } catch (cause) {
    throw new MoonvyError("DECODE_ERROR", `${path} is not valid JSON; fix or delete it.`, {
      cause,
    });
  }
  // 结构不符时报错而不是当作没有索引，避免重新同步时覆盖用户的别名和标签。
  if (!Array.isArray(parsed?.designs)) {
    throw new MoonvyError("DECODE_ERROR", `${path} has an unexpected format; fix or delete it.`);
  }
  return parsed as Catalog;
};

type AliasTarget = string | string[];
type AliasMap = Record<string, AliasTarget>;

const readAliases = async (workspaceDir: string): Promise<AliasMap> => {
  try {
    const raw = await readFile(join(workspaceDataDir(workspaceDir), "aliases.json"), "utf8");
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const aliases: AliasMap = {};
      for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
        if (typeof value === "string") aliases[key] = value;
        else if (Array.isArray(value) && value.every((item) => typeof item === "string")) {
          aliases[key] = value as string[];
        }
      }
      return aliases;
    }
  } catch {
    // aliases 可缺失或损坏，视为空。
  }
  return {};
};

/**
 * 同步项目节点到 catalog；重同步保留已有 aliases/tags，不覆盖用户 aliases.json。
 * `truncated` 表示 `nodes` 不是完整列表，此时未出现的设计稿不能视为已删除，会原样保留。
 */
export const syncCatalog = async (
  workspaceDir: string,
  projectUrl: string,
  nodes: readonly ProjectNode[],
  types: readonly string[] = ["design"],
  { truncated = false }: { truncated?: boolean } = {},
): Promise<{ catalogPath: string; count: number; retained: number; syncedAt: string }> => {
  const dir = workspaceDataDir(workspaceDir);
  const existing = (await readCatalog(workspaceDir))?.designs ?? [];
  const previousById = new Map(existing.map((entry) => [entry.id, entry]));
  const syncedAt = new Date().toISOString();
  const wanted = new Set(types.map((type) => type.toLowerCase()));

  const selected = nodes.filter((node) => wanted.size === 0 || wanted.has(node.type.toLowerCase()));
  const listedIds = new Set(nodes.map((node) => node.id));
  const unlisted = existing.filter((entry) => !listedIds.has(entry.id));
  /**
   * 设计稿重新上传后 ID 会变，此时按名称沿用别名。仅当旧稿确已消失且新旧两侧都没有重名时才成立，
   * 否则会把别名复制给另一张同名设计稿。
   */
  const findReplaced = (node: ProjectNode): CatalogEntry | undefined => {
    if (truncated || selected.filter(({ name }) => name === node.name).length > 1) return undefined;
    const sameName = unlisted.filter((entry) => entry.name === node.name);
    return sameName.length === 1 ? sameName[0] : undefined;
  };

  const synced: CatalogEntry[] = selected.map((node) => {
    const before = previousById.get(node.id) ?? findReplaced(node);
    return {
      id: node.id,
      name: node.name,
      type: node.type,
      url: node.url,
      projectId: node.projectId,
      parentId: node.parentId,
      aliases: before?.aliases ?? [],
      tags: before?.tags ?? [],
      lastSyncedAt: syncedAt,
    };
  });

  const projectIds = new Set(nodes.map((node) => node.projectId));
  const retained = truncated ? unlisted.filter((entry) => projectIds.has(entry.projectId)) : [];
  const designs = [...synced, ...retained];

  let cleanProjectUrl = projectUrl;
  try {
    const parsed = new URL(projectUrl);
    parsed.username = "";
    parsed.password = "";
    parsed.search = "";
    parsed.hash = "";
    cleanProjectUrl = parsed.toString();
  } catch {
    // `listProjectNodes` already validates the URL. Keep the original for a useful error path.
  }
  const catalog: Catalog = { version: 1, projectUrl: cleanProjectUrl, syncedAt, designs };
  await mkdir(dir, { recursive: true });
  const catalogPath = join(dir, "catalog.json");
  await writeFile(catalogPath, `${JSON.stringify(redact(catalog), null, 2)}\n`, "utf8");
  // aliases.json 不存在时建空对象，存在则绝不覆盖。
  await writeFile(join(dir, "aliases.json"), "{}\n", { flag: "wx" }).catch(() => undefined);
  return { catalogPath, count: designs.length, retained: retained.length, syncedAt };
};

export interface CatalogMatch extends CatalogEntry {
  score: number;
  matchedBy: "exact" | "alias" | "contains";
}

/** 按名字/别名/文件路径搜索索引：exact=100，alias=80，contains=50。 */
export const searchCatalog = async (
  workspaceDir: string,
  query: string,
  limit = 20,
): Promise<CatalogMatch[]> => {
  const catalog = await readCatalog(workspaceDir);
  if (!catalog) {
    throw new MoonvyError(
      "NOT_FOUND",
      "No .moonvy-mcp/catalog.json found. Run moonvy_sync_project first.",
    );
  }
  const aliases = await readAliases(workspaceDir);
  const q = query.trim().toLowerCase();
  if (!q) return [];

  const matches: CatalogMatch[] = [];
  for (const entry of catalog.designs) {
    const mappedAliases = Object.entries(aliases).flatMap(([alias, target]) => {
      const targets = Array.isArray(target) ? target : [target];
      return targets.includes(entry.name) || targets.includes(entry.id) ? [alias] : [];
    });
    const entryAliases = [...entry.aliases, ...mappedAliases];
    const directFields = [entry.id, entry.name, entry.url, ...entry.tags];
    const fields = [...directFields, ...entryAliases];
    let score = 0;
    let matchedBy: CatalogMatch["matchedBy"] = "contains";
    if (directFields.some((field) => field.toLowerCase() === q)) {
      score = 100;
      matchedBy = "exact";
    } else if (entryAliases.some((alias) => alias.toLowerCase() === q)) {
      score = 80;
      matchedBy = "alias";
    } else if (fields.some((field) => field.toLowerCase().includes(q))) {
      score = 50;
      matchedBy = "contains";
    }
    if (score > 0) matches.push({ ...entry, aliases: entryAliases, score, matchedBy });
  }
  return matches.sort((a, b) => b.score - a.score).slice(0, Math.max(1, limit));
};
