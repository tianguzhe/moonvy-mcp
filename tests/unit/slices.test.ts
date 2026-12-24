import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { PDFDocument } from "pdf-lib";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createGenomeReader } from "../../src/core/genome/reader";
import {
  exportSlices,
  listSlices,
  planExportJobs,
  reserveStem,
  selectSource,
  toAndroidResourceName,
  type SliceSource,
} from "../../src/core/slices";
import type { DesignData } from "../../src/types/moonvy";
import { DEFAULT_UNIT_CONFIG } from "../../src/types/style";
import { pngDataUrl } from "../helpers/resources";

const source = (variant: string, hash: string, ratio: number | null): SliceSource => ({
  variant,
  hash,
  ratio,
});

describe("slice planning helpers", () => {
  it("planExportJobs expands formats and scales, emitting SVG once", () => {
    expect(planExportJobs(["png", "svg", "png"], [1, 2, 2, 3])).toEqual([
      { format: "png", scale: 1, suffix: ".png" },
      { format: "png", scale: 2, suffix: "@2x.png" },
      { format: "png", scale: 3, suffix: "@3x.png" },
      { format: "svg", scale: null, suffix: ".svg" },
    ]);
  });

  it("selectSource picks the smallest sufficient raster source", () => {
    const sources = [
      source("base", "a", 1),
      source("max", "b", 4),
      source("svg", "c", 1),
      source("unknown", "d", null),
    ];
    expect(selectSource(sources, "png", 1)?.hash).toBe("a");
    expect(selectSource(sources, "png", 2)?.hash).toBe("b");
    expect(selectSource(sources, "png", 5)?.hash).toBe("c"); // falls back to SVG
    expect(selectSource(sources, "svg", 2)?.hash).toBe("c");
    expect(
      selectSource(
        sources.filter((s) => s.variant !== "svg"),
        "png",
        5,
      ),
    ).toBeNull();
  });

  it("reserveStem avoids names already on disk or reserved in this export", async () => {
    const existing = new Set(["icon.png", "icon@2x.png"]);
    const claimed = new Set<string>();
    const reserve = (name: string, suffixes: string[], same = false) =>
      reserveStem(
        name,
        (stem) => suffixes.map((suffix) => `${stem}${suffix}`),
        { existing, claimed },
        () => Promise.resolve(same),
      );
    expect(await reserve("icon", [".png", "@2x.png"])).toBe("icon_1");
    expect(await reserve("icon", [".webp"])).toBe("icon");
    expect(await reserve("icon", [".png", "@2x.png"])).toBe("icon_2");
    expect(await reserve("CON", [".png"])).toBe("_CON");
    // 磁盘上是同一张图时沿用原名；同一次导出中已被占用的名字仍要避开。
    expect(await reserve("icon", [".png", "@2x.png"], true)).toBe("icon");
    expect(await reserve("icon", [".png", "@2x.png"], true)).toBe("icon_3");
  });
});

describe("exportSlices", () => {
  let outputDir: string;
  let design: DesignData;
  const reader = () => createGenomeReader(design.genome, DEFAULT_UNIT_CONFIG);

  beforeAll(async () => {
    outputDir = await mkdtemp(join(tmpdir(), "mcp-server-moonvy-slices-"));
    const base = { id: "small", ratio: 1 };
    const max = { id: "large", ratio: 4 };
    const svg = { id: "vector", ratio: 1 };
    design = {
      ids: { projectId: "p", dirId: null, fileId: "f", cleanUrl: "https://moonvy.com/project/p/f" },
      node: {
        meta: {
          assets: {
            small: await pngDataUrl(7, 9),
            large: await pngDataUrl(26, 36),
            vector: `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="7" height="9"/>')}`,
          },
        },
      },
      genome: {
        pages: [
          {
            id: "p",
            name: "Board",
            children: [
              { id: "n", name: "Frame", slices: { base, max, svg, noSize: true } },
              { id: "q", name: "Frame", slices: { base } },
              { id: "other", name: "Unmarked" },
            ],
          },
        ],
      },
    };
  });

  afterAll(async () => {
    await rm(outputDir, { recursive: true, force: true });
  });

  it("writes Android density folders with one valid name per slice", async () => {
    const androidDir = join(outputDir, "res");
    const run = () =>
      exportSlices(design, { outputDir: androidDir, platform: "android" }, { reader: reader() });
    const first = await run();
    expect((await readdir(androidDir)).sort()).toEqual([
      "drawable-xhdpi",
      "drawable-xxhdpi",
      "drawable-xxxhdpi",
    ]);
    expect(await readdir(join(androidDir, "drawable-xhdpi"))).toEqual(["frame.png"]);
    expect(first.files.filter((f) => f.nodeId === "n").map((f) => f.filename)).toEqual([
      "frame.png",
      "frame.png",
      "frame.png",
    ]);
    // 内容没有变化时沿用已有文件，不产生副本。
    const second = await run();
    expect(second).toMatchObject({ saved: 0, unchanged: first.saved });
    expect(await readdir(join(androidDir, "drawable-xhdpi"))).toEqual(["frame.png"]);

    for (const formats of [["png", "webp"], ["pdf"]] as const) {
      await expect(
        exportSlices(
          design,
          { outputDir: androidDir, platform: "android", formats },
          { reader: reader() },
        ),
      ).rejects.toMatchObject({ code: "VALIDATION" });
    }
  });

  it("never pairs different pictures across densities exported separately", async () => {
    const slicesOf = (id: string) => ({ slices: { max: { id, ratio: 4 } } });
    const icons: DesignData = {
      ...design,
      node: {
        meta: {
          assets: {
            close: await pngDataUrl(48, 48, "#ff0000"),
            back: await pngDataUrl(48, 48, "#0000ff"),
          },
        },
      },
      genome: {
        pages: [
          {
            id: "p",
            children: [
              { id: "close", name: "矩形", ...slicesOf("close") },
              { id: "back", name: "矩形", ...slicesOf("back") },
            ],
          },
        ],
      },
    };
    for (const platform of ["android", "ios"] as const) {
      const dir = join(outputDir, `split-${platform}`);
      const run = async (nodeId: string, scales: (2 | 3)[]) => {
        const { files } = await exportSlices(
          icons,
          { outputDir: dir, platform, scales, nodeIds: [nodeId] },
          { reader: createGenomeReader(icons.genome, DEFAULT_UNIT_CONFIG) },
        );
        return files.map((file) => [file.filename.replace(/(@\dx)?\.png$/, ""), file.status]);
      };
      const name = platform === "android" ? "img" : "矩形";
      expect(await run("close", [2])).toEqual([[name, "saved"]]);
      // 另一个图标只导出 3x，也不能占用 2x 已经属于别人的名字。
      expect(await run("back", [3])).toEqual([[`${name}_1`, "saved"]]);
      // 同一个图标补导 3x 时配到原来的名字上。
      expect(await run("close", [2, 3])).toEqual([
        [name, "unchanged"],
        [name, "saved"],
      ]);
    }
  });

  it("avoids Android names taken by other resource types", async () => {
    const dir = join(outputDir, "res-xml");
    await mkdir(join(dir, "drawable"), { recursive: true });
    await writeFile(join(dir, "drawable", "frame.xml"), "<vector/>");
    // 名字像密度目录的普通文件不应中断导出。
    await writeFile(join(dir, "drawable-notes.txt"), "");
    const { files } = await exportSlices(
      design,
      { outputDir: dir, platform: "android", scales: [2], nodeIds: ["n"] },
      { reader: reader() },
    );
    expect(files[0]?.filename).toBe("frame_1.png");
  });

  it("turns layer names into valid Android resource names", () => {
    expect(toAndroidResourceName("icon/Tab Bar@2x")).toBe("icon_tab_bar_2x");
    expect(toAndroidResourceName("24-视频标签")).toBe("img_24");
    expect(toAndroidResourceName("矩形")).toBe("img");
    expect(toAndroidResourceName("con")).toBe("img_con");
  });

  it("lists marked slices with their source variants", () => {
    const slices = listSlices(reader());
    expect(slices).toHaveLength(2);
    expect(slices[0]).toMatchObject({
      nodeId: "n",
      name: "Frame",
      frameId: "p",
      frameName: "Board",
      sources: [
        { variant: "base", hash: "small", ratio: 1 },
        { variant: "max", hash: "large", ratio: 4 },
        { variant: "svg", hash: "vector", ratio: 1 },
      ],
    });
    expect(() => listSlices(reader(), "missing")).toThrowError(/Frame missing was not found/);
  });

  it("reports slices whose image does not match the layer box", async () => {
    const slice = (id: string, w: number, h: number) => ({
      id,
      name: id,
      rect: { x: 0, y: 0, w, h },
      slices: { base: { id: "wide", ratio: 2 } },
    });
    // 图片为 20×10；2x 稿里 ratio 2 的 1 像素就是设计稿的 1px。
    const mismatched: DesignData = {
      ...design,
      node: { meta: { assets: { wide: await pngDataUrl(20, 10) } } },
      genome: {
        meta: { designRatio: 2 },
        pages: [
          {
            id: "p",
            name: "Board",
            children: [
              slice("exact", 20, 10),
              slice("cropped", 40, 10),
              slice("overflow", 14, 6),
              slice("different", 40, 5),
            ],
          },
        ],
      },
    };
    const { files } = await exportSlices(
      mismatched,
      { outputDir: join(outputDir, "fit") },
      { reader: createGenomeReader(mismatched.genome, DEFAULT_UNIT_CONFIG) },
    );
    const byId = new Map(files.map((file) => [file.nodeId, file]));
    expect(byId.get("exact")).not.toHaveProperty("layerFit");
    expect(byId.get("cropped")).toMatchObject({
      width: 10,
      height: 5,
      layerFit: "cropped",
      layerWidth: 20,
      layerHeight: 5,
    });
    expect(byId.get("overflow")).toMatchObject({ layerFit: "overflow", layerWidth: 7 });
    expect(byId.get("different")).toMatchObject({ layerFit: "different" });
  });

  it("exports the format/scale cross product and never overwrites existing files", async () => {
    const options = {
      outputDir,
      groupByFrame: true,
      scales: [1, 2, 3, 2] as const,
      formats: ["png", "webp", "svg"] as const,
    };
    const first = await exportSlices(design, { ...options }, { reader: reader() });
    expect([first.saved, first.skipped, first.failed]).toEqual([9, 5, 0]);
    expect(first.sliceCount).toBe(2);

    const expectedSizes: Record<number, [number, number]> = { 1: [7, 9], 2: [13, 18], 3: [20, 27] };
    for (const file of first.files.filter((f) => f.status === "saved")) {
      const bytes = await readFile(file.path!);
      const metadata = await sharp(bytes).metadata();
      expect(metadata.format).toBe(file.format);
      expect([metadata.width, metadata.height]).toEqual(expectedSizes[file.scale!] ?? [7, 9]);
    }
    // 第二个切图同名，冲突时追加序号。
    expect(first.files.some((f) => f.filename === "Frame_1.webp")).toBe(true);
    expect(first.files.filter((f) => f.status === "skipped").map((f) => f.reason)).toEqual(
      expect.arrayContaining(["No SVG source", "No source at requested resolution"]),
    );
    expect((await readdir(join(outputDir, "Board_p"))).sort()).toEqual(
      first.files
        .filter((f) => f.status === "saved")
        .map((f) => f.filename)
        .sort(),
    );

    const repeat = await exportSlices(
      design,
      { ...options, nodeIds: ["n"], rename: { n: "Frame" } },
      { reader: reader() },
    );
    expect(repeat.files[0]).toMatchObject({ filename: "Frame.png", status: "unchanged" });
    expect([repeat.saved, repeat.unchanged]).toEqual([0, 7]);

    // 磁盘上的同名文件内容不同时仍然改名，不覆盖。
    await writeFile(join(outputDir, "Board_p", "Frame@2x.png"), "edited by hand");
    const edited = await exportSlices(
      design,
      { ...options, scales: [2], formats: ["png"], nodeIds: ["n"] },
      { reader: reader() },
    );
    expect(edited.files[0]).toMatchObject({ filename: "Frame_1@2x.png", status: "saved" });
    expect(await readFile(join(outputDir, "Board_p", "Frame@2x.png"), "utf8")).toBe(
      "edited by hand",
    );

    const renamed = await exportSlices(
      design,
      { ...options, scales: [1], formats: ["png"], nodeIds: ["n"], rename: { n: "search" } },
      { reader: reader() },
    );
    expect(renamed.files[0]?.filename).toBe("search.png");
    expect(renamed.files[0]).toMatchObject({ status: "saved", width: 7, height: 9, scale: 1 });
  });

  it("renders every supported format", async () => {
    const run = () =>
      exportSlices(
        design,
        {
          outputDir: join(outputDir, "formats"),
          scales: [1, 2],
          formats: ["png", "jpeg", "webp", "avif", "jxl", "svg", "pdf"],
          nodeIds: ["n"],
        },
        { reader: reader() },
      );
    const mixed = await run();
    expect([mixed.saved, mixed.skipped, mixed.failed]).toEqual([13, 0, 0]);

    expect(mixed.files.map((file) => file.status)).toEqual(mixed.files.map(() => "saved"));
    const formats = [...new Set(mixed.files.map((file) => file.format))].sort();
    expect(formats).toEqual(["avif", "jpeg", "jxl", "pdf", "png", "svg", "webp"]);

    const raster = mixed.files.filter((file) => file.format !== "pdf" && file.format !== "jxl");
    expect(raster).toHaveLength(9);
    for (const file of raster) {
      const metadata = await sharp(await readFile(file.path!)).metadata();
      // sharp 通过 HEIF 容器识别 AVIF。
      expect(metadata.format).toBe(file.format === "avif" ? "heif" : file.format);
      expect([metadata.width, metadata.height]).toEqual([file.width, file.height]);
    }

    const pdfFiles = mixed.files.filter((file) => file.format === "pdf");
    expect(pdfFiles).toHaveLength(2);
    for (const file of pdfFiles) {
      const pdf = await PDFDocument.load(await readFile(file.path!));
      // 1pt = 1/72 英寸 = 0.75px。
      expect(pdf.getPageCount()).toBe(1);
      expect(pdf.getPages()[0]?.getSize()).toEqual({
        width: (0.75 * file.width!) / file.scale!,
        height: (0.75 * file.height!) / file.scale!,
      });
    }

    const jxl = mixed.files.find((file) => file.format === "jxl");
    const jxlBytes = await readFile(jxl?.path ?? "");
    // JPEG XL 码流签名。
    expect([...jxlBytes.subarray(0, 2)]).toEqual([0xff, 0x0a]);

    // 编码结果必须可重复，否则无法识别未变化的文件。
    expect(await run()).toMatchObject({ saved: 0, unchanged: 13 });
  });

  it("rejects relative directories and unknown node IDs", async () => {
    const deps = { reader: reader() };
    await expect(
      exportSlices(design, { outputDir: "assets", nodeIds: ["n"] }, deps),
    ).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(
      exportSlices(design, { outputDir, nodeIds: ["other"] }, deps),
    ).rejects.toThrowError(/Unknown slice nodeId/);
    await expect(
      exportSlices(design, { outputDir, nodeIds: ["n", "missing"] }, deps),
    ).rejects.toThrowError(/Unknown slice nodeId/);
  });

  it("reports unreadable sources per file instead of aborting the export", async () => {
    const broken: DesignData = {
      ids: design.ids,
      node: { meta: { assets: { broken: "data:image/png;base64,bm90LWFuLWltYWdl" } } },
      genome: {
        pages: [
          {
            id: "p",
            name: "Board",
            children: [{ id: "bad", name: "Broken", slices: { base: { id: "broken", ratio: 1 } } }],
          },
        ],
      },
    };
    const result = await exportSlices(
      broken,
      { outputDir, nodeIds: ["bad"] },
      { reader: createGenomeReader(broken.genome, DEFAULT_UNIT_CONFIG) },
    );
    expect(result.saved).toBe(0);
    expect(result.files[0]).toMatchObject({ status: "failed" });
    expect(result.files[0]?.reason).toMatch(/not a readable image/);
  });

  it("exports slices concurrently within a bound and keeps their order", async () => {
    const png = await sharp({ create: { width: 4, height: 4, channels: 3, background: "#f00" } })
      .png()
      .toBuffer();
    const children = Array.from({ length: 12 }, (_, i) => ({
      id: `7:${i}`,
      name: "same",
      slices: { base: { id: `h${i}`, ratio: 1 } },
    }));
    const many: DesignData = { ...design, node: {}, genome: { pages: [{ id: "p", children }] } };
    let active = 0;
    let peak = 0;
    const run = () =>
      exportSlices(
        many,
        { outputDir: join(outputDir, "parallel") },
        {
          reader: createGenomeReader(many.genome, DEFAULT_UNIT_CONFIG),
          fetchImpl: (async () => {
            active += 1;
            peak = Math.max(peak, active);
            await new Promise((resolve) => setTimeout(resolve, 20));
            active -= 1;
            return new Response(png);
          }) as unknown as typeof fetch,
        },
      );
    const result = await run();
    expect(peak).toBeGreaterThan(1);
    expect(peak).toBeLessThanOrEqual(6);
    expect(result.saved).toBe(12);
    expect(result.files.map((file) => file.nodeId)).toEqual(children.map(({ id }) => id));
    expect(result.files.map((file) => file.filename)).toEqual(
      children.map((_, i) => (i === 0 ? "same.png" : `same_${i}.png`)),
    );

    // 重复导出要先核对磁盘内容，下载同样应当并发。
    peak = 0;
    expect(await run()).toMatchObject({ saved: 0, unchanged: 12 });
    expect(peak).toBeGreaterThan(1);
    expect(peak).toBeLessThanOrEqual(6);
  });

  it("keeps an existing file intact when its name is taken", async () => {
    const target = join(outputDir, "taken.png");
    await writeFile(target, "original");
    const result = await exportSlices(
      design,
      { outputDir, nodeIds: ["n"], rename: { n: "taken" } },
      { reader: reader() },
    );
    expect(result.files[0]?.filename).toBe("taken_1.png");
    expect(await readFile(target, "utf8")).toBe("original");
  });
});
