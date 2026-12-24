import { mkdtemp, readFile, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { loadConfig } from "../../src/config";
import { searchCatalog, syncCatalog } from "../../src/core/catalog";
import { createGenomeReader } from "../../src/core/genome/reader";
import { assertAllowedDownloadUrl } from "../../src/core/http";
import { DEFAULT_UNIT_CONFIG } from "../../src/types/style";

let dir = "";
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "moonvy-catalog-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const nodes = [
  {
    id: "f1",
    name: "首页",
    type: "design",
    parentId: "d1",
    projectId: "p1",
    url: "https://moonvy.com/project/p1/d1/f1",
    createdAt: null,
    updatedAt: null,
  },
  {
    id: "f2",
    name: "登录页",
    type: "design",
    parentId: "d1",
    projectId: "p1",
    url: "https://moonvy.com/project/p1/d1/f2",
    createdAt: null,
    updatedAt: null,
  },
  {
    id: "d1",
    name: "目录",
    type: "dir",
    parentId: null,
    projectId: "p1",
    url: "https://moonvy.com/project/p1/d1",
    createdAt: null,
    updatedAt: null,
  },
];

describe("catalog", () => {
  it("stores the folder name and update time, keeping a folder name it can no longer see", async () => {
    const dated = nodes.map((node) => ({ ...node, updatedAt: "2026-11-17T08:15:15.678Z" }));
    await syncCatalog(dir, "https://moonvy.com/project/p1", dated);
    expect((await searchCatalog(dir, "首页"))[0]).toMatchObject({
      folder: "目录",
      updatedAt: "2026-11-17T08:15:15.678Z",
    });
    // 只同步目录时，列表中没有目录自身的名称。
    const inside = dated.filter((node) => node.parentId === "d1");
    await syncCatalog(dir, "https://moonvy.com/project/p1/d1", inside);
    expect((await searchCatalog(dir, "首页"))[0]).toMatchObject({ folder: "目录" });
    const moved = inside.map((node) => ({ ...node, parentId: "d2" }));
    await syncCatalog(dir, "https://moonvy.com/project/p1/d2", moved);
    expect((await searchCatalog(dir, "首页"))[0]).toMatchObject({ folder: null });
  });

  it("syncs only design nodes and searches by exact/alias/contains", async () => {
    const result = await syncCatalog(dir, "https://moonvy.com/project/p1", nodes);
    expect(result.count).toBe(2);
    await mkdir(join(dir, ".moonvy-mcp"), { recursive: true });
    await writeFile(
      join(dir, ".moonvy-mcp", "aliases.json"),
      JSON.stringify({ "pages/index/index.vue": "首页" }),
    );
    expect((await searchCatalog(dir, "首页"))[0]).toMatchObject({ score: 100, matchedBy: "exact" });
    expect((await searchCatalog(dir, "pages/index/index.vue"))[0]).toMatchObject({
      score: 80,
      matchedBy: "alias",
    });
    expect((await searchCatalog(dir, "登录"))[0]).toMatchObject({
      score: 50,
      matchedBy: "contains",
    });
  });

  it("re-sync preserves aliases.json", async () => {
    await syncCatalog(dir, "https://moonvy.com/project/p1", nodes);
    await writeFile(join(dir, ".moonvy-mcp", "aliases.json"), '{"a.vue":"首页"}');
    await syncCatalog(dir, "https://moonvy.com/project/p1", nodes);
    expect(await readFile(join(dir, ".moonvy-mcp", "aliases.json"), "utf8")).toContain("a.vue");
  });

  it("reports a damaged aliases.json instead of ignoring it", async () => {
    await syncCatalog(dir, "https://moonvy.com/project/p1", nodes);
    const path = join(dir, ".moonvy-mcp", "aliases.json");
    for (const raw of ['{"a.vue":"首页",}', "[]"]) {
      await writeFile(path, raw);
      await expect(searchCatalog(dir, "首页")).rejects.toMatchObject({ code: "DECODE_ERROR" });
    }
    await rm(path);
    expect(await searchCatalog(dir, "首页")).toHaveLength(1);
  });

  it("searches IDs and URLs and accepts aliases that target multiple designs", async () => {
    await syncCatalog(dir, "https://moonvy.com/project/p1?tracking=1", nodes);
    await writeFile(
      join(dir, ".moonvy-mcp", "aliases.json"),
      JSON.stringify({ "pages/home.vue": ["首页", "登录页"] }),
    );
    expect((await searchCatalog(dir, "f1"))[0]).toMatchObject({ name: "首页", matchedBy: "exact" });
    expect((await searchCatalog(dir, "project/p1/d1/f2"))[0]).toMatchObject({
      name: "登录页",
      matchedBy: "contains",
    });
    expect((await searchCatalog(dir, "pages/home.vue"))[0]).toMatchObject({
      score: 80,
      matchedBy: "alias",
    });
    expect(
      JSON.parse(await readFile(join(dir, ".moonvy-mcp", "catalog.json"), "utf8")).projectUrl,
    ).toBe("https://moonvy.com/project/p1");
  });

  describe("re-sync", () => {
    const PROJECT = "https://moonvy.com/project/p1";
    const [home, login] = nodes as [(typeof nodes)[0], (typeof nodes)[0]];
    const catalogPath = () => join(dir, ".moonvy-mcp", "catalog.json");
    const readDesigns = async () =>
      JSON.parse(await readFile(catalogPath(), "utf8")).designs as {
        id: string;
        aliases: string[];
        tags: string[];
      }[];
    /** 首次同步后给首页加上用户维护的别名和标签。 */
    const syncWithAlias = async () => {
      await syncCatalog(dir, PROJECT, [home, login]);
      const catalog = JSON.parse(await readFile(catalogPath(), "utf8"));
      Object.assign(catalog.designs[0], { aliases: ["home"], tags: ["core"] });
      await writeFile(catalogPath(), JSON.stringify(catalog));
    };

    it("does not copy aliases onto another design with the same name", async () => {
      await syncWithAlias();
      await syncCatalog(dir, PROJECT, [home, { ...home, id: "f3", url: `${PROJECT}/d1/f3` }]);
      expect(await readDesigns()).toMatchObject([
        { id: "f1", aliases: ["home"], tags: ["core"] },
        { id: "f3", aliases: [], tags: [] },
      ]);
    });

    it("carries aliases over when a design was re-uploaded under a new ID", async () => {
      await syncWithAlias();
      await syncCatalog(dir, PROJECT, [{ ...home, id: "f3", url: `${PROJECT}/d1/f3` }]);
      expect(await readDesigns()).toMatchObject([{ id: "f3", aliases: ["home"], tags: ["core"] }]);
    });

    it("keeps unseen designs only when the listing was truncated", async () => {
      await syncWithAlias();
      const partial = await syncCatalog(dir, PROJECT, [login], ["design"], { truncated: true });
      expect(partial).toMatchObject({ count: 2, retained: 1 });
      expect(await readDesigns()).toMatchObject([{ id: "f2" }, { id: "f1", aliases: ["home"] }]);

      const complete = await syncCatalog(dir, PROJECT, [login]);
      expect(complete).toMatchObject({ count: 1, retained: 0 });
    });

    it("only replaces the scanned directory when syncing part of a project", async () => {
      await syncWithAlias();
      const other = { ...home, id: "f9", parentId: "sub", url: `${PROJECT}/sub/f9` };
      const synced = await syncCatalog(dir, `${PROJECT}/d2`, [
        { ...home, id: "sub", type: "dir", parentId: "d2" },
        other,
      ]);
      expect(synced).toMatchObject({ count: 3, retained: 2 });
      // 同名但位于其他目录，不是重新上传，别名不能转移。
      expect(await readDesigns()).toMatchObject([
        { id: "f9", aliases: [] },
        { id: "f1", aliases: ["home"], tags: ["core"] },
        { id: "f2" },
      ]);

      // 已扫描的目录中消失的设计稿仍会移除。
      const removed = await syncCatalog(dir, `${PROJECT}/d2`, [
        { ...home, id: "sub", type: "dir", parentId: "d2" },
      ]);
      expect(removed).toMatchObject({ count: 2, retained: 2 });
    });

    it.each(["{broken", '{"designs":{}}'])(
      "refuses to overwrite a damaged catalog",
      async (raw) => {
        await syncWithAlias();
        await writeFile(catalogPath(), raw);
        await expect(syncCatalog(dir, PROJECT, nodes)).rejects.toMatchObject({
          code: "DECODE_ERROR",
        });
        expect(await readFile(catalogPath(), "utf8")).toBe(raw);
      },
    );
  });

  it("rejects relative workspaceDir", async () => {
    await expect(
      syncCatalog("relative/path", "https://moonvy.com/project/p1", nodes),
    ).rejects.toThrow(/absolute/);
  });
});

describe("security boundaries", () => {
  it("locks api base to official https unless explicitly allowed", () => {
    expect(loadConfig({ MOONVY_API_BASE: "https://evil.example/v2" }).apiBase).toContain(
      "api.moonvy.com",
    );
    expect(loadConfig({ MOONVY_API_BASE: "http://global-api.moonvy.com/v2" }).apiBase).toContain(
      "https://",
    );
    expect(
      loadConfig({ MOONVY_API_BASE: "https://proxy.example/v2", MOONVY_ALLOW_CUSTOM_API: "1" })
        .apiBase,
    ).toBe("https://proxy.example/v2");
  });

  it("download whitelist rejects private and foreign hosts", () => {
    expect(assertAllowedDownloadUrl("https://fs.moonvy.com/x").hostname).toBe("fs.moonvy.com");
    expect(() => assertAllowedDownloadUrl("https://169.254.169.254/latest")).toThrow(/not allowed/);
    expect(() => assertAllowedDownloadUrl("https://evil.example/x")).toThrow(/not allowed/);
    expect(() => assertAllowedDownloadUrl("http://fs.moonvy.com/x")).toThrow(/not allowed/);
  });

  it("exact node match wins; ambiguous fuzzy throws", () => {
    const genome = {
      pages: [
        {
          id: "frame",
          name: "B",
          children: [
            { id: "4:12", name: "a", children: [] },
            { id: "4:123", name: "b", children: [] },
            { id: "I9:1;4:12", name: "c", children: [] },
          ],
        },
      ],
    };
    const reader = createGenomeReader(genome, DEFAULT_UNIT_CONFIG);
    expect(reader.findNode("4:12")?.node.name).toBe("a");
    expect(reader.findNode("4:123")?.node.name).toBe("b");
    expect(reader.findNode("9:999")).toBeNull();
  });
});
