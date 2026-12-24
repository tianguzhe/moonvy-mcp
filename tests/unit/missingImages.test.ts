import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createGenomeReader } from "../../src/core/genome/reader";
import {
  findMissingImages,
  recordMissingImages,
  type MissingImagesFile,
} from "../../src/core/missingImages";
import { DEFAULT_UNIT_CONFIG } from "../../src/types/style";
import { sketchGenome, SKETCH_IDS } from "../fixtures/genome";

let dir = "";
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "moonvy-missing-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const file = () => join(dir, ".moonvy-mcp", "missing-images.json");
const load = async () => JSON.parse(await readFile(file(), "utf8")) as MissingImagesFile;
const design = (id: string) => ({
  ids: {
    projectId: "p",
    dirId: "d",
    fileId: id,
    cleanUrl: `https://moonvy.com/project/p/d/${id}`,
  },
  node: { name: `Design ${id}` },
  genome: sketchGenome,
});
const reader = createGenomeReader(sketchGenome, DEFAULT_UNIT_CONFIG);
const complete = createGenomeReader({ pages: [{ id: "1:1" }] }, DEFAULT_UNIT_CONFIG);

describe("recordMissingImages", () => {
  it("records only pictures that are not slices", async () => {
    const result = await recordMissingImages(dir, design("a"), reader);
    expect(result).toMatchObject({ path: file(), count: 1, truncated: false });
    expect((await load()).designs).toMatchObject({
      a: {
        name: "Design a",
        url: "https://moonvy.com/project/p/d/a",
        images: [
          {
            nodeId: SKETCH_IDS.cover,
            name: "Cover",
            path: "Board / Cover",
            width: 100,
            height: 100,
          },
        ],
      },
    });
  });

  it("marks a rendered snapshot as visual reference without treating it as a source", () => {
    const result = findMissingImages(reader, {}, { genome: sketchGenome, node: {} });
    expect(result.images).toMatchObject([
      {
        nodeId: SKETCH_IDS.cover,
        sourceAvailable: false,
        snapshotAvailable: true,
        snapshotSourceNodeId: SKETCH_IDS.board,
        snapshotScope: "ancestor",
      },
    ]);
  });

  it("keeps every design when recorded in parallel", async () => {
    const ids = ["a", "b", "c", "d"];
    await Promise.all(ids.map((id) => recordMissingImages(dir, design(id), reader)));
    expect(Object.keys((await load()).designs).sort()).toEqual(ids);
  });

  it("drops a design once its pictures are available", async () => {
    await recordMissingImages(dir, design("a"), reader);
    await recordMissingImages(dir, design("b"), reader);
    await recordMissingImages(dir, design("a"), complete);
    expect(Object.keys((await load()).designs)).toEqual(["b"]);
  });

  it("writes nothing when there is nothing to record", async () => {
    await recordMissingImages(dir, design("a"), complete);
    await expect(readFile(file())).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("never overwrites an unreadable file and rejects relative paths", async () => {
    await mkdir(join(dir, ".moonvy-mcp"));
    await writeFile(file(), "not json");
    await expect(recordMissingImages(dir, design("a"), reader)).rejects.toMatchObject({
      code: "DECODE_ERROR",
    });
    expect(await readFile(file(), "utf8")).toBe("not json");
    await expect(recordMissingImages("relative", design("a"), reader)).rejects.toMatchObject({
      code: "VALIDATION",
    });
  });
});

const box = (id: string, name: string, rect: number[], extra: object = {}) => {
  const [x, y, w, h] = rect;
  return { id, name, type: "group", rect: { x, y, w, h }, ...extra };
};
const path = (id: string, name: string, rect: number[]) =>
  box(id, name, rect, { type: "layer", subType: "vector", strokes: [{ w: 2 }] });
const text = (id: string, rect: number[]) =>
  box(id, id, rect, { type: "text", textbox: { text: id } });
const slices = { base: { id: "hash" } };
const read = (...children: object[]) =>
  createGenomeReader(
    { pages: [box("page", "Page", [0, 0, 750, 1624], { type: "artboard", children })] },
    DEFAULT_UNIT_CONFIG,
  );
const idsIn = (...children: object[]) =>
  findMissingImages(read(...children)).images.map((image) => image.nodeId);

describe("unsliced icons", () => {
  const headset = (id: string, x: number, extra: object = {}) =>
    box(id, "icon/客服", [x, 0, 48, 48], {
      children: [
        box(`${id}-inner`, "编组", [x + 8, 8, 32, 32], {
          children: [path(`${id}-p`, "路径 6", [x + 8, 8, 30, 30])],
        }),
        path(`${id}-o`, "椭圆形", [x, 0, 48, 48]),
      ],
      ...extra,
    });

  it("reports the whole icon instead of its fragments", () => {
    expect(findMissingImages(read(headset("a", 0))).images).toEqual([
      {
        nodeId: "a",
        name: "icon/客服",
        path: "Page / icon/客服",
        kind: "icon",
        width: 48,
        height: 48,
      },
    ]);
  });

  it("separates icons that sit side by side and next to text", () => {
    const bar = box("bar", "工具栏", [0, 0, 200, 48], {
      children: [headset("a", 0), headset("b", 80)],
    });
    expect(idsIn(bar)).toEqual(["a", "b"]);
    const row = box("row", "行", [0, 0, 200, 48], {
      children: [path("check", "形状结合", [0, 0, 20, 20]), text("label", [30, 0, 80, 20])],
    });
    expect(idsIn(row)).toEqual(["check"]);
  });

  it("recognizes the default layer names of imported SVG paths", () => {
    // A real flame icon: the path sits next to its slice and used to look like a plain blue box.
    const names = ["Fill 1", "Stroke 2复制", "Fill", "Backfill 1"];
    const layers = names.map((name) => path(name, name, [0, 0, 20, 25]));
    expect(idsIn(...layers, text("label", [30, 0, 80, 20]))).toEqual(["Fill 1", "Stroke 2复制"]);
  });

  it("ignores slices, plain shapes and the system status bar", () => {
    const button = box("btn", "btn", [0, 0, 100, 40], {
      children: [path("bg", "矩形", [0, 0, 100, 40]), path("dot", "椭圆形", [0, 0, 8, 8])],
    });
    const status = box("status", "iPhone X/Status Bars/Status Bar (Black)", [0, 0, 750, 88], {
      children: [path("wifi", "路径", [600, 30, 30, 20])],
    });
    expect(idsIn(headset("a", 0, { slices }), button, status)).toEqual([]);
  });

  it("keeps reported layers across runs until they become slices", async () => {
    const odd = () => read(path("odd", "Bezel", [0, 0, 20, 20]));
    const record = (source: ReturnType<typeof read>, nodeIds?: string[]) =>
      recordMissingImages(dir, design("a"), source, nodeIds);

    expect((await record(odd())).count).toBe(0);
    expect((await record(odd(), ["odd"])).images).toMatchObject([
      { nodeId: "odd", kind: "reported", path: "Page / Bezel" },
    ]);
    expect((await record(odd())).count).toBe(1);

    const sliced = read({ ...path("odd", "Bezel", [0, 0, 20, 20]), slices });
    await expect(record(sliced, ["odd"])).rejects.toMatchObject({ code: "VALIDATION" });
    expect((await record(sliced)).count).toBe(0);
    await expect(record(odd(), ["nope"])).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});
