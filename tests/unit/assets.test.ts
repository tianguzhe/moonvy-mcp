import { mkdir, mkdtemp, readFile, readdir, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { assetExtension, assetUrl, downloadAsset, resolveAssetSource } from "../../src/core/assets";
import { createGenomeReader } from "../../src/core/genome/reader";
import { MoonvyError } from "../../src/errors";
import type { DesignData, GenomeNode } from "../../src/types/moonvy";
import { DEFAULT_UNIT_CONFIG } from "../../src/types/style";
import { sketchGenome, SKETCH_IDS } from "../fixtures/genome";
import { createFakeFetch, jsonResponse } from "../helpers/fakeFetch";
import { pngDataUrl } from "../helpers/resources";

const IDS = {
  projectId: "p",
  dirId: "d",
  fileId: "f",
  cleanUrl: "https://moonvy.com/project/p/d/f",
};

const genome = {
  pages: [
    {
      id: "frame",
      name: "Board",
      snapshot: "snap-hash",
      children: [
        {
          id: "1:1",
          name: "Icon",
          slices: { svg: { id: "svg-hash" }, base: { id: "base-hash", ratio: 2 } },
        },
        { id: "1:2", name: "Photo", fills: [{ type: "image", imageHash: "img-hash" }] },
        { id: "1:3", name: "Child" },
      ],
    },
  ],
  images: { "img-hash": { url: "https://fs.moonvy.com/img.jpg", type: "jpg" } },
};

const design: DesignData = {
  ids: IDS,
  node: { name: "登录页", meta: { assets: { "svg-hash": "https://fs.moonvy.com/icon.svg" } } },
  genome,
};
const reader = createGenomeReader(genome, DEFAULT_UNIT_CONFIG);

describe("assetUrl", () => {
  it("prefers file metadata, then genome images, then the default storage", () => {
    expect(assetUrl({ meta: { assets: { a: "https://meta.moonvy.com/a" } } }, {}, "a")).toBe(
      "https://meta.moonvy.com/a",
    );
    expect(assetUrl({}, { images: { b: { url: "https://genome.moonvy.com/b" } } }, "b")).toBe(
      "https://genome.moonvy.com/b",
    );
    expect(assetUrl({}, {}, "c")).toBe("https://fs.moonvy.com/c");
  });
});

describe("assetExtension", () => {
  it("derives the extension from the content type, then the URL", () => {
    expect(assetExtension("https://fs.moonvy.com/x", "image/webp")).toBe(".webp");
    expect(assetExtension("https://fs.moonvy.com/x", "image/svg+xml")).toBe(".svg");
    expect(assetExtension("https://fs.moonvy.com/x.JPEG", "")).toBe(".jpeg");
    expect(assetExtension("https://fs.moonvy.com/x", "application/octet-stream", ".png")).toBe(
      ".png",
    );
    expect(assetExtension("not a url", "", "")).toBe("");
  });
});

describe("resolveAssetSource", () => {
  it("resolves slice variants, snapshots, image fills and whole files", () => {
    // 文件元数据优先于默认存储地址。
    expect(resolveAssetSource(design, "1:1", { type: "slice" }, reader)).toEqual({
      type: "slice",
      name: "Icon",
      ownerId: "1:1",
      url: "https://fs.moonvy.com/icon.svg",
      extension: ".svg",
    });
    expect(
      resolveAssetSource(design, "1:1", { type: "slice", sliceFormat: "base" }, reader),
    ).toMatchObject({ url: "https://fs.moonvy.com/base-hash", extension: ".png" });
    // 快照存放在祖先画板上。
    expect(resolveAssetSource(design, "1:3", { type: "snapshot" }, reader)).toMatchObject({
      name: "Board",
      url: "https://fs.moonvy.com/snap-hash",
    });
    expect(resolveAssetSource(design, "1:2", { type: "image" }, reader)).toMatchObject({
      url: "https://fs.moonvy.com/img.jpg",
      extension: ".jpg",
    });
    expect(
      resolveAssetSource(
        {
          node: { name: "file", files: { file: { url: "https://fs.moonvy.com/src.sketch" } } },
          genome: {},
        },
        "file-uuid",
        {},
        reader,
      ),
    ).toMatchObject({ type: "file", url: "https://fs.moonvy.com/src.sketch" });
  });

  it("infers the asset type from the layer when omitted", () => {
    expect(resolveAssetSource(design, "1:1", {}, reader).type).toBe("slice");
    expect(resolveAssetSource(design, "1:2", {}, reader).type).toBe("image");
  });

  it("explains that unsliced pictures have no source file", () => {
    const sketch = createGenomeReader(sketchGenome, DEFAULT_UNIT_CONFIG);
    const source = { node: {}, genome: sketchGenome };
    expect(() => resolveAssetSource(source, SKETCH_IDS.cover, {}, sketch)).toThrowError(
      /not marked as a slice/,
    );
    expect(resolveAssetSource(source, SKETCH_IDS.icon, {}, sketch).type).toBe("slice");
  });

  it("reports missing assets and invalid combinations", () => {
    const cases: [string, Parameters<typeof resolveAssetSource>[2], RegExp][] = [
      ["9:9", {}, /was not found/],
      ["1:3", { type: "slice" }, /does not expose a slice asset/],
      ["1:2", { type: "file" }, /only available for top-level/],
      ["file-uuid", { type: "slice" }, /requires a layer ID/],
    ];
    for (const [nodeId, options, message] of cases) {
      expect(() => resolveAssetSource(design, nodeId, options, reader)).toThrowError(message);
    }
  });
});

describe("downloadAsset", () => {
  let dir: string;
  const fetcher = createFakeFetch((request) => {
    if (request.url.endsWith("icon.svg")) {
      return new Response("<svg/>", { headers: { "content-type": "image/svg+xml" } });
    }
    if (request.url.endsWith("missing")) return new Response("gone", { status: 404 });
    return jsonResponse({ unexpected: true });
  });

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "mcp-server-moonvy-assets-"));
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("downloads a layer asset and names it from the layer and content type", async () => {
    const result = await downloadAsset(
      { ...design, node: { meta: { assets: { "svg-hash": "https://fs.moonvy.com/icon.svg" } } } },
      "1:1",
      { type: "slice", outputDir: dir },
      { reader, fetchImpl: fetcher.fetch },
    );
    expect(result).toMatchObject({ success: true, filename: "Icon.svg", bytes: 6, type: "slice" });
    expect(result.path).toBe(join(dir, "Icon.svg"));
    expect(await readFile(result.path, "utf8")).toBe("<svg/>");
  });

  it("adds a numeric suffix instead of overwriting", async () => {
    const names: string[] = [];
    for (let index = 0; index < 3; index += 1) {
      const result = await downloadAsset(
        design,
        "1:1",
        { type: "slice", filename: "dup.svg", outputDir: dir },
        { reader, fetchImpl: fetcher.fetch },
      );
      names.push(result.filename);
    }
    expect(names).toEqual(["dup.svg", "dup_1.svg", "dup_2.svg"]);
  });

  it("honors a custom filename and sanitizes path separators", async () => {
    const node: GenomeNode = {
      name: "file",
      files: { file: { url: "https://fs.moonvy.com/icon.svg" } },
    };
    const result = await downloadAsset(
      { node, genome: {} },
      "file-uuid",
      { filename: "../evil:name", outputDir: dir },
      { reader, fetchImpl: fetcher.fetch },
    );
    expect(result.filename).toBe("_evil_name.svg");
    expect(await readdir(dir)).toContain("_evil_name.svg");
  });

  it("keeps dots in names that are not file extensions", async () => {
    const download = async (name: string, filename?: string) =>
      (
        await downloadAsset(
          {
            node: { name, files: { file: { url: "https://fs.moonvy.com/icon.svg" } } },
            genome: {},
          },
          "file-uuid",
          { filename, outputDir: dir },
          { reader, fetchImpl: fetcher.fetch },
        )
      ).filename;
    expect(await download("icon v1.5 返回")).toBe("icon_v1.5_返回.svg");
    expect(await download("layer", "run.exe")).toBe("run.exe.svg");
    expect(await download("layer", "kept.svg")).toBe("kept.svg");
  });

  it("requires an absolute output directory", async () => {
    await expect(
      downloadAsset(design, "1:1", { outputDir: "assets" }, { reader, fetchImpl: fetcher.fetch }),
    ).rejects.toMatchObject({ code: "VALIDATION" });
  });

  it("surfaces download failures", async () => {
    const missing = {
      ...design,
      node: { meta: { assets: { "svg-hash": "https://fs.moonvy.com/missing" } } },
    };
    const error = await downloadAsset(
      missing,
      "1:1",
      { type: "slice", outputDir: dir },
      { reader, fetchImpl: fetcher.fetch },
    ).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(MoonvyError);
    expect(error).toMatchObject({ code: "HTTP_ERROR", status: 404 });
  });

  it("refuses to write through a symlinked frame directory", async () => {
    const { exportSlices } = await import("../../src/core/slices");
    const outside = join(dir, "outside");
    await mkdir(outside);
    await symlink(outside, join(dir, "Board_frame"));
    const sliced: DesignData = {
      ...design,
      node: { meta: { assets: { "svg-hash": await pngDataUrl(4, 4) } } },
      genome: {
        pages: [
          {
            id: "frame",
            name: "Board",
            children: [{ id: "1:1", name: "Icon", slices: { base: { id: "svg-hash", ratio: 1 } } }],
          },
        ],
      },
    };
    await expect(
      exportSlices(
        sliced,
        { outputDir: dir, groupByFrame: true },
        { reader: createGenomeReader(sliced.genome, DEFAULT_UNIT_CONFIG) },
      ),
    ).rejects.toMatchObject({ code: "IO_ERROR" });
    expect(await readdir(outside)).toEqual([]);
  });
});
