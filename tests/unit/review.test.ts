import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Script } from "node:vm";

import { describe, expect, it } from "vitest";

import { createGenomeReader } from "../../src/core/genome/reader";
import { groupSame, reviewDesign, reviewUrl } from "../../src/core/review";
import { renderReview } from "../../src/core/reviewPage";
import { MoonvyError } from "../../src/errors";
import type { DesignData, GenomeNode, ProjectNode } from "../../src/types/moonvy";
import { DEFAULT_UNIT_CONFIG } from "../../src/types/style";
import { pngDataUrl } from "../helpers/resources";

const URL = "https://moonvy.com/project/p/d/f";
const rect = (x: number, y: number, w: number, h: number) => ({ rect: { x, y, w, h } });
/** Sketch 来源未标切图的图片只剩透明度。 */
const cover = (id: string, name: string, x: number): GenomeNode => ({
  id,
  name,
  type: "layer",
  ...rect(x, 100, 60, 60),
  fills: [{ opacity: 1, visible: true }],
});

const designOf = async (children: GenomeNode[], name = "书架"): Promise<DesignData> => ({
  ids: { projectId: "p", dirId: "d", fileId: "f", cleanUrl: URL },
  node: { id: "f", name },
  genome: {
    meta: { designRatio: 2 },
    images: {
      page: { url: await pngDataUrl(200, 400, "#ffffff") },
      small: { url: await pngDataUrl(10, 10, "#ff0000") },
      tall: { url: await pngDataUrl(13, 24, "#ff0000") },
      broken: { url: "data:image/png;base64,AAAA" },
    },
    pages: [
      {
        id: "page",
        name,
        type: "artboard",
        isFrame: true,
        ...rect(0, 0, 200, 400),
        snapshot: "page",
        children,
      },
    ],
  },
});
const review = async (children: GenomeNode[]) => {
  const design = await designOf(children);
  return reviewDesign(design, createGenomeReader(design.genome, DEFAULT_UNIT_CONFIG));
};

describe("reviewDesign", () => {
  it("separates unmarked icons from pictures and merges copies of one picture", async () => {
    const { items, pages, fonts, thumb } = await review([
      cover("a", "矩形", 0),
      cover("b", "矩形备份 2", 50),
      cover("c", "矩形备份", 100),
      {
        id: "icon",
        name: "编组",
        type: "group",
        ...rect(20, 200, 24, 28),
        children: [{ id: "shape", name: "形状", type: "layer", ...rect(20, 200, 24, 28) }],
      },
      {
        id: "t",
        name: "标题",
        type: "text",
        ...rect(0, 0, 100, 20),
        textbox: {
          text: "Hi",
          segments: [{ fontSize: 20, fontWeight: 600, fontName: { family: "Poppins" } }],
        },
      },
    ]);
    expect(items).toMatchObject([
      {
        kind: "icon",
        name: "编组",
        boxes: [{ page: 0, left: 10, top: 50, width: 12, height: expect.closeTo(7) }],
      },
      { kind: "picture", name: "矩形", boxes: [{ left: 0 }, { left: 25 }, { left: 50 }] },
    ]);
    for (const image of [pages[0]?.image, thumb, ...items.map(({ closeup }) => closeup)]) {
      expect(image).toMatch(/^data:image\/jpeg;base64,/);
    }
    expect(fonts).toMatchObject([{ fontFamily: "Poppins", fontWeight: 600 }]);
  });

  it("sets pictures that look like backend content apart, with the reason", async () => {
    const picture = (id: string, name: string, x: number, w: number, h: number): GenomeNode => ({
      ...cover(id, name, x),
      ...rect(x, 0, w, h),
    });
    const kindsOf = async (children: GenomeNode[]) =>
      (await review(children)).items.map(({ kind, name }) => [kind, name]);

    expect(
      await kindsOf([
        picture("page", "页面", 0, 200, 400),
        picture("cover", "矩形", 0, 60, 80),
        // 比例不标准，但同尺寸重复出现，是列表里的封面。
        picture("r1", "位图", 0, 54, 76),
        picture("r2", "位图备份", 60, 54, 76),
        picture("video", "视频画面", 0, 120, 60),
      ]),
    ).toEqual([
      ["dynamic", "页面"],
      ["dynamic", "矩形"],
      ["dynamic", "位图"],
      ["dynamic", "视频画面"],
    ]);
    // 没有依据的也要确认：真实的宝箱和礼物图都叫“位图”，归为不用处理就没人补了。
    expect(
      await kindsOf([
        picture("avatar", "默认头像", 0, 60, 80),
        picture("bg", "背景", 0, 200, 400),
        picture("once", "位图", 0, 54, 76),
        picture("gem", "图层 16", 0, 44, 44),
      ]),
    ).toEqual([
      ["picture", "默认头像"],
      ["picture", "背景"],
      ["picture", "位图"],
      ["picture", "图层 16"],
    ]);
    const [page] = (await review([picture("page", "页面", 0, 200, 400)])).items;
    expect(page?.detail).toContain("铺满画板");
  });

  it("asks about shapes whose outline is unknown before listing the guesses", async () => {
    const design = await designOf([
      cover("video", "视频画面", 0),
      {
        id: "tag",
        name: "矩形",
        type: "layer",
        subType: "vector",
        borderRadius: 0,
        ...rect(0, 200, 88, 42),
        fills: [{ type: "color", color: { r: 255, g: 77, b: 181 } }],
      },
    ]);
    const genome = { ...design.genome, meta: { from: "sketch" } };
    const reader = createGenomeReader(genome, DEFAULT_UNIT_CONFIG);
    const result = await reviewDesign({ ...design, genome }, reader);
    expect(result.items.map(({ kind }) => kind)).toEqual(["outline", "dynamic"]);
    expect(renderReview([result], { truncated: false })).toContain("<h1>1 个需要确认</h1>");
  });

  it("reports slices that are cut off or cannot be exported", async () => {
    const slice = (id: string, hash: string, width = 40, height = 40): GenomeNode => ({
      id,
      name: id,
      type: "layer",
      ...rect(0, 0, width, height),
      slices: { base: { id: hash, ratio: 2 } },
    });
    const { items } = await review([
      slice("cut", "small"),
      slice("bad", "broken"),
      // 图层转了 90°，切图是转好的，宽高互换属于正常。
      slice("rotated", "tall", 24, 13),
    ]);
    expect(items.map(({ kind, name }) => [kind, name])).toEqual([
      ["slice", "cut"],
      ["slice", "bad"],
    ]);
    expect(items[0]?.detail).toContain("10×10");
  });

  it("marks rotated layers in their real place, turned around the top left corner", async () => {
    const [item] = (await review([{ ...cover("a", "默认彩带", 100), transform: { rotate: 90 } }]))
      .items;
    // 60×60 顺时针转 90° 后落在左上角的左侧。
    expect(item?.boxes).toMatchObject([
      { left: expect.closeTo(20), top: expect.closeTo(25), width: expect.closeTo(30) },
    ]);
    expect(item?.boxes[0]?.approximate).toBeUndefined();
    expect(item?.closeup).toMatch(/^data:image\/jpeg;base64,/);
  });

  it("does not mark a whole page as the place of a flipped layer", async () => {
    const flipped = (id: string, x: number): GenomeNode => ({
      ...cover(id, "默认彩带", x),
      transform: { rotate: 30, flipH: true },
    });
    const loose = (await review([flipped("a", 0)])).items[0];
    expect(loose).toMatchObject({ name: "默认彩带", count: 1, boxes: [] });

    const group: GenomeNode = {
      id: "g",
      name: "编组",
      type: "group",
      ...rect(20, 80, 80, 100),
      children: [flipped("b", 30)],
    };
    const grouped = (await review([group])).items.find(({ kind }) => kind === "picture");
    expect(grouped?.boxes).toMatchObject([{ left: 10, top: 20, width: 40, approximate: true }]);
  });
});

describe("reviewUrl", () => {
  const node = (id: string, type: string, name: string, parentId: string | null): ProjectNode => ({
    id,
    name,
    type,
    parentId,
    projectId: "p",
    url: `https://moonvy.com/project/p/d/${id}`,
    createdAt: null,
    updatedAt: null,
  });

  it("writes one self-contained page and never hides designs that failed", async () => {
    const design = await designOf([cover("a", "<img src=x onerror=alert(1)>", 0)]);
    const clean = await designOf([], "空白稿");
    const dir = await mkdtemp(join(tmpdir(), "moonvy-review-"));
    try {
      const output = join(dir, "report.html");
      const summary = await reviewUrl("https://moonvy.com/project/p/d", output, {
        client: {
          parseUrl: () => ({ projectId: "p", dirId: "d", fileId: null, cleanUrl: "" }),
          listProjectNodes: () =>
            Promise.resolve({
              nodes: [
                node("d", "folder", "短剧", null),
                node("f", "design", "书架", "d"),
                node("ok", "design", "空白稿", "d"),
                node("gone", "design", "坏稿", "d"),
              ],
              truncated: true,
              apiPages: 1,
            }),
          getDesignData: (url: string) => {
            if (url.endsWith("gone")) {
              return Promise.reject(new MoonvyError("NOT_FOUND", "no genome"));
            }
            return Promise.resolve(url.endsWith("ok") ? clean : design);
          },
        },
        createReader: (genome) => createGenomeReader(genome, DEFAULT_UNIT_CONFIG),
      });
      expect(summary).toEqual({
        designs: 3,
        failed: 1,
        truncated: true,
        icon: 0,
        picture: 1,
        outline: 0,
        slice: 0,
        dynamic: 0,
        problems: [expect.objectContaining({ level: "confirm", designs: ["短剧 / 书架"] })],
        reviews: expect.any(Array),
        unknownVerdicts: [],
      });
      const html = await readFile(output, "utf8");
      expect(html).not.toContain("<img src=x");
      expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
      for (const text of ["坏稿", "no genome", "空白稿", "只检查了前 3 个设计稿"]) {
        expect(html).toContain(text);
      }
      // 发给 UI 后应能离线打开。
      expect(html).not.toMatch(/<link|<script[^>]*src|src="http/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("lists designs that need changes before those to confirm", () => {
    const design = (name: string, kind: "icon" | "picture") => ({
      name,
      url: URL,
      pages: [],
      fonts: [],
      items: [{ kind, name: "x", detail: "1×1", count: 1, boxes: [] }],
    });
    const html = renderReview([design("待确认稿", "picture"), design("要改稿", "icon")], {
      truncated: false,
    });
    expect(html.indexOf("要改稿")).toBeLessThan(html.indexOf("待确认稿"));
  });

  it("gives every link in the page a place to go", () => {
    const box = { page: 0, left: 1, top: 1, width: 5, height: 5 };
    const html = renderReview(
      [
        {
          name: "书架",
          url: URL,
          pages: [{ name: "书架", image: "data:image/jpeg;base64,AA" }],
          fonts: [{ fontFamily: "Poppins", fontWeight: 400, count: 1 }],
          items: [
            { kind: "icon", name: "铃铛", detail: "1×1", count: 2, boxes: [box, { ...box }] },
            { kind: "slice", name: "离屏", detail: "1×1", count: 1, boxes: [] },
            { kind: "dynamic", name: "封面", detail: "1×1", count: 1, boxes: [box] },
          ],
        },
        { name: "空白稿", url: URL, pages: [], fonts: [], items: [] },
      ],
      { truncated: false },
    );
    const targets = [...html.matchAll(/href="#([^"]+)"/g)].map(([, id]) => id);
    const places = [...html.matchAll(/ data-at="([^"]+)"/g)].map(([, id]) => id);
    expect(new Set(places).size).toBe(places.length);
    expect(targets.filter((id) => !places.includes(id ?? ""))).toEqual([]);
    expect(targets).toEqual(
      expect.arrayContaining(["d0", "d1", "fonts", "find", "d0-1", "d0-2", "d0-3"]),
    );
    // 原生锚点会滚动画布，位置只能由脚本控制。
    expect(html).not.toMatch(/ id="/);
  });

  it("walks through the problems of all designs, changes first, without the rest", () => {
    const item = { detail: "1×1", count: 1, boxes: [] };
    const design = (
      name: string,
      items: { kind: "icon" | "picture" | "dynamic"; name: string }[],
    ) => ({
      name,
      url: URL,
      pages: [],
      fonts: [],
      items: items.map((entry) => ({ ...item, ...entry })),
    });
    const html = renderReview(
      [
        design("甲", [{ kind: "picture", name: "默认头像" }]),
        design("乙", [
          { kind: "icon", name: "铃铛" },
          { kind: "picture", name: "背景" },
          { kind: "dynamic", name: "某封面" },
        ]),
      ],
      { truncated: false },
    );
    const chips = [...html.matchAll(/class="chip [^>]*data-task="([^"]+)"/g)].map(([, at]) => at);
    expect(chips).toEqual(["d1-1", "d1-2", "d0-1"]);
    expect(html).toContain("1 个要改，2 个需要确认");
  });

  it("asks once about an icon used in several designs, but only if it looks the same", async () => {
    const icon = async (name: string, color: string) => ({
      name,
      url: URL,
      pages: [],
      fonts: [],
      items: [
        {
          kind: "icon" as const,
          name: "编组 5",
          detail: "56×36",
          count: 1,
          boxes: [],
          closeup: await pngDataUrl(56, 36, color),
        },
      ],
    });
    const designs = await groupSame([
      await icon("季度会员", "#9b7bff"),
      await icon("撞名的稿", "#ff5a4f"),
      await icon("限时会员", "#9a7cfe"),
    ]);
    const [first, other, again] = designs.map(({ items }) => items[0]?.group);
    expect(first).toBeDefined();
    expect(again).toBe(first);
    expect(other).toBeUndefined();

    const html = renderReview(designs, { truncated: false });
    expect(html).toContain("2 个要改");
    const chips = [...html.matchAll(/class="chip [^>]*data-task="([^"]+)"/g)].map(([, at]) => at);
    expect(chips).toEqual(["d0-1", "d1-1"]);
    // 合并后每一处仍能打开，并共用同一个处理状态。
    expect(html).toContain('data-at="d2-1" data-for="d2-1" data-task="d0-1"');
    expect(html).toContain("出现在 2 处");
  });

  it("merges pictures and shapes by name and size, never by name alone", async () => {
    const item = async (
      kind: "picture" | "outline" | "dynamic",
      detail: string,
      color: string,
    ) => ({
      kind,
      name: "位图",
      detail,
      count: 1,
      boxes: [],
      closeup: await pngDataUrl(20, 20, color),
    });
    const design = (items: Awaited<ReturnType<typeof item>>[]) => ({
      name: "福利页",
      url: URL,
      pages: [],
      fonts: [],
      items,
    });
    const [first, second] = await groupSame([
      design([
        await item("picture", "213×213", "#9b7bff"),
        await item("picture", "59×61", "#9b7bff"),
        await item("outline", "213×213", "#9b7bff"),
        await item("dynamic", "213×213", "#9b7bff"),
      ]),
      design([
        // 画面不同也合并：背景和蒙版上面盖着各稿自己的内容。
        await item("picture", "213×213", "#ff5a4f"),
        await item("outline", "213×213", "#ff5a4f"),
      ]),
    ]);
    const [chest, gift, shape, guess] = first?.items ?? [];
    expect(chest?.group).toBeDefined();
    expect(second?.items.map(({ group }) => group)).toEqual([chest?.group, shape?.group]);
    expect(shape?.group).not.toBe(chest?.group);
    expect(gift?.group).toBeUndefined();
    expect(guess?.group).toBeUndefined();
    const html = renderReview(
      [first, second].flatMap((entry) => entry ?? []),
      { truncated: false },
    );
    expect(html).toContain("3 个需要确认");
    expect(html).toContain("名称和尺寸相同，请逐处看一眼。出现在 2 处");
  });

  it("runs only its own script, which must be valid", () => {
    const html = renderReview([], { truncated: false });
    const script = /<script>([\s\S]*)<\/script>/.exec(html)?.[1] ?? "";
    expect(() => new Script(script)).not.toThrow();
    const hash = createHash("sha256").update(script).digest("base64");
    expect(html).toContain(`script-src 'sha256-${hash}'`);
  });

  it("does not claim that everything is fine when a design could not be checked", () => {
    const design = { name: "坏稿", url: URL, pages: [], fonts: [], items: [], error: "no genome" };
    expect(renderReview([design], { truncated: false })).toContain("1 个设计稿没有检查成功");
  });

  it("states what the check cannot find", () => {
    expect(renderReview([], { truncated: false })).toContain("漏画的页面");
  });
});
