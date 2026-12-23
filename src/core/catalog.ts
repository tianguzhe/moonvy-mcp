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
  try {
    const raw = await readFile(join(workspaceDataDir(workspaceDir), "catalog.json"), "utf8");
    const parsed = JSON.parse(raw) as Catalog;
    return Array.isArray(parsed.designs) ? parsed : null;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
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

/** 同步项目节点到 catalog；重同步保留已有 aliases/tags，不覆盖用户 aliases.json。 */
export const syncCatalog = async (
  workspaceDir: string,
  projectUrl: string,
  nodes: readonly ProjectNode[],
  types: readonly string[] = ["design"],
): Promise<{ catalogPath: string; count: number; syncedAt: string }> => {
  const dir = workspaceDataDir(workspaceDir);
  const existing = await readCatalog(workspaceDir).catch(() => null);
  const previous = new Map<string, CatalogEntry>();
  for (const entry of existing?.designs ?? []) {
    previous.set(entry.id, entry);
    previous.set(entry.url, entry);
    previous.set(entry.name, entry);
  }
  const syncedAt = new Date().toISOString();
  const wanted = new Set(types.map((type) => type.toLowerCase()));

  const designs: CatalogEntry[] = nodes
    .filter((node) => wanted.size === 0 || wanted.has(node.type.toLowerCase()))
    .map((node) => {
      const before = previous.get(node.id) ?? previous.get(node.url) ?? previous.get(node.name);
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
  return { catalogPath, count: designs.length, syncedAt };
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
