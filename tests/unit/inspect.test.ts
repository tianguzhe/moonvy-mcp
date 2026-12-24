import sharp from "sharp";
import { describe, expect, it } from "vitest";

import { createGenomeReader } from "../../src/core/genome/reader";
import { inspectRegion, type InspectTarget } from "../../src/core/inspect";
import { DEFAULT_UNIT_CONFIG } from "../../src/types/style";

const layer = (id: string, [x, y, w, h]: number[], extra: object = {}) => ({
  id,
  name: id,
  type: "layer",
  rect: { x, y, w, h },
  ...extra,
});

/** 400x800 的画板，快照为 2x：蓝底，(100,200) 处有一个 50x50 的红块。 */
const inspect = async (
  target: InspectTarget,
  { height = 1600, boards = 1, maxDimension = 1024 } = {},
) => {
  const red = await sharp({ create: { width: 100, height: 100, channels: 3, background: "#f00" } })
    .png()
    .toBuffer();
  const png = await sharp({ create: { width: 800, height, channels: 3, background: "#00f" } })
    .composite([{ input: red, left: 200, top: 400 }])
    .png()
    .toBuffer();
  const board = layer("board", [900, 900, 400, 800], {
    type: "artboard",
    snapshot: "snap",
    children: [
      layer("bg", [0, 0, 400, 800]),
      layer("group", [90, 190, 200, 100], {
        isFrame: true,
        children: [
          layer("red", [10, 10, 50, 50]),
          layer("title", [80, 10, 100, 20], {
            type: "text",
            textbox: { text: "标题", segments: [{ fontSize: 14 }] },
          }),
          layer("tilted", [10, 70, 20, 20], { transform: { rotate: 45 } }),
        ],
      }),
      layer("far", [0, 700, 50, 50]),
      layer("far-tilted", [300, 700, 50, 50], { transform: { rotate: 45 } }),
    ],
  });
  const genome = {
    images: { snap: { url: `data:image/png;base64,${png.toString("base64")}` } },
    pages: [board, layer("second", [2000, 900, 400, 800], { type: "artboard" })].slice(0, boards),
  };
  const reader = createGenomeReader(genome, DEFAULT_UNIT_CONFIG);
  return inspectRegion({ genome, node: {} }, target, maxDimension, { reader });
};

const colorAt = async (image: Buffer, left: number, top: number): Promise<number[]> => {
  const patch = await sharp(image).extract({ left, top, width: 4, height: 4 }).toBuffer();
  return (await sharp(patch).stats()).channels.map(({ mean }) => mean);
};

describe("inspectRegion", () => {
  it("numbers the layers in a region, leaving out what lies outside or behind it", async () => {
    const shot = await inspect({ region: { x: 90, y: 190, width: 200, height: 100 } });
    expect(shot.region).toEqual({ x: 90, y: 190, width: 200, height: 100 });
    expect(shot.frame).toEqual({ id: "board", name: "board" });
    expect(shot.layers).toEqual([
      { number: 1, id: "red", name: "red", type: "layer", x: 100, y: 200, width: 50, height: 50 },
      {
        number: 2,
        id: "title",
        name: "title",
        type: "text",
        x: 170,
        y: 200,
        width: 100,
        height: 20,
        text: "标题",
      },
    ]);
    // 旋转的图层没有可靠的范围，如实说明而不是画错框。
    expect(shot.notMarked).toEqual([
      { id: "tilted", name: "tilted", reason: "rotated or flipped" },
    ]);
  });

  it("returns a clean picture and a marked one of the same size", async () => {
    const shot = await inspect({ region: { x: 90, y: 190, width: 200, height: 100 } });
    for (const image of [shot.clean, shot.marked]) {
      expect(await sharp(image).metadata()).toMatchObject({
        width: shot.width,
        height: shot.height,
        format: "jpeg",
      });
    }
    // 红块中心：25+10 处，两张图都应保留原画面。
    const [left, top] = [35 * shot.scale, 35 * shot.scale].map(Math.round) as [number, number];
    for (const image of [shot.clean, shot.marked]) {
      const [r = 0, , b = 0] = await colorAt(image, left, top);
      expect(r).toBeGreaterThan(200);
      expect(b).toBeLessThan(50);
    }
    // 边框只出现在标注图上。
    const [x, y] = [9 * shot.scale + 1, 35 * shot.scale].map(Math.round) as [number, number];
    expect(await colorAt(shot.clean, x, y)).not.toEqual(await colorAt(shot.marked, x, y));
  });

  it("frames the requested layers with a margin and keeps their order", async () => {
    const shot = await inspect({ nodeIds: ["title", "red"] });
    expect(shot.layers.map(({ number, id }) => [number, id])).toEqual([
      [1, "title"],
      [2, "red"],
    ]);
    expect(shot.region).toEqual({ x: 84, y: 184, width: 202, height: 82 });
  });

  it("clips a region at the artboard and rejects one outside it", async () => {
    const shot = await inspect({ region: { x: 300, y: 700, width: 500, height: 500 } });
    expect(shot.region).toEqual({ x: 300, y: 700, width: 100, height: 100 });
    await expect(inspect({ region: { x: 500, y: 0, width: 10, height: 10 } })).rejects.toThrow(
      /outside/,
    );
  });

  it("suggests a smaller region when the picture is too small to read", async () => {
    const region = { x: 0, y: 0, width: 400, height: 800 };
    expect((await inspect({ region }, { maxDimension: 300 })).hint).toMatch(/300x300/);
    expect(await inspect({ region })).not.toHaveProperty("hint");
  });

  it("does not guess when positions cannot be converted", async () => {
    await expect(inspect({ nodeIds: ["red"] }, { height: 900 })).rejects.toThrow(/proportions/);
    await expect(inspect({ nodeIds: ["tilted"] })).rejects.toThrow(/rotated/);
    await expect(inspect({ nodeIds: ["red", "second"] }, { boards: 2 })).rejects.toThrow(
      /same artboard/,
    );
    await expect(
      inspect({ region: { x: 0, y: 0, width: 10, height: 10 } }, { boards: 2 }),
    ).rejects.toThrow(/frameId/);
  });

  it("does not crop the preview of several artboards", async () => {
    const png = await sharp({
      create: { width: 800, height: 1600, channels: 3, background: "#00f" },
    })
      .png()
      .toBuffer();
    const genome = {
      pages: ["one", "two"].map((id) => layer(id, [0, 0, 400, 800], { type: "artboard" })),
    };
    const node = { id: "f", preview: { large: `data:image/png;base64,${png.toString("base64")}` } };
    const reader = createGenomeReader(genome, DEFAULT_UNIT_CONFIG);
    const region = { x: 0, y: 0, width: 100, height: 100 };
    await expect(
      inspectRegion({ genome, node }, { region, frameId: "one" }, 1024, { reader }),
    ).rejects.toThrow(/several artboards/);
  });
});
