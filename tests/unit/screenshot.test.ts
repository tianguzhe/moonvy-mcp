import sharp from "sharp";
import { describe, expect, it } from "vitest";

import { createGenomeReader } from "../../src/core/genome/reader";
import { getScreenshot, getSegmentedScreenshot } from "../../src/core/screenshot";
import { DEFAULT_UNIT_CONFIG } from "../../src/types/style";

const layer = (id: string, [x, y, w, h]: number[], extra: object = {}) => ({
  id,
  name: id,
  type: "layer",
  rect: { x, y, w, h },
  ...extra,
});

/** 100x200 的画板，快照为 2x；(20,40) 处有一个 30x20 的红色块。 */
const shoot = async (nodeId: string, { snapshot = [200, 400] }: { snapshot?: number[] } = {}) => {
  const [width = 0, height = 0] = snapshot;
  const red = await sharp({ create: { width: 60, height: 40, channels: 3, background: "#ff0000" } })
    .png()
    .toBuffer();
  const png = await sharp({ create: { width, height, channels: 3, background: "#0000ff" } })
    .composite([{ input: red, left: 40, top: 80 }])
    .png()
    .toBuffer();
  const genome = {
    images: { snap: { url: `data:image/png;base64,${png.toString("base64")}` } },
    pages: [
      layer("board", [900, 900, 100, 200], {
        type: "artboard",
        snapshot: "snap",
        children: [
          layer("group", [10, 30, 80, 100], {
            isFrame: true,
            children: [
              layer("red", [10, 10, 30, 20]),
              layer("tilted", [10, 10, 30, 20], { transform: { rotate: 45 } }),
            ],
          }),
          layer("cut", [80, 0, 40, 20]),
          layer("outside", [150, 0, 40, 20]),
        ],
      }),
    ],
  };
  const reader = createGenomeReader(genome, DEFAULT_UNIT_CONFIG);
  return getScreenshot({ genome, node: {} }, nodeId, 1024, { reader });
};

describe("getScreenshot", () => {
  it("crops the ancestor snapshot to the requested layer at full resolution", async () => {
    const shot = await shoot("red");
    expect(shot).toMatchObject({
      sourceNodeId: "board",
      exact: true,
      cropped: true,
      renderedScope: "ancestor-crop",
    });
    expect([shot.width, shot.height]).toEqual([60, 40]);
    const { channels } = await sharp(shot.data).stats();
    expect(channels[0]?.mean).toBeGreaterThan(240);
    expect(channels[2]?.mean).toBeLessThan(15);
  });

  it("reports layers that are partly outside the artboard", async () => {
    const shot = await shoot("cut");
    expect(shot).toMatchObject({ exact: false, cropped: true, width: 40, height: 40 });
  });

  it("returns the whole snapshot when the position in it is unknown", async () => {
    for (const id of ["outside", "tilted"]) {
      const shot = await shoot(id);
      expect(shot).toMatchObject({
        exact: false,
        width: 200,
        height: 400,
        renderedScope: "ancestor-full",
      });
      expect(shot).not.toHaveProperty("cropped");
    }
    // 快照比例与画板不符，无法换算坐标。
    expect(await shoot("red", { snapshot: [200, 200] })).toMatchObject({
      exact: false,
      width: 200,
    });
  });

  it("returns a layer's own snapshot untouched", async () => {
    const shot = await shoot("board");
    expect(shot).toMatchObject({
      exact: true,
      width: 200,
      height: 400,
      renderedScope: "node",
    });
    expect(shot).not.toHaveProperty("cropped");
  });
});

describe("getSegmentedScreenshot", () => {
  /** 从上到下每 1000px 一种颜色的整稿预览。 */
  const capture = async (width: number, height: number, firstSegment?: number) => {
    const bands = await Promise.all(
      Array.from({ length: Math.ceil(height / 1000) }, async (_, index) => ({
        input: await sharp({
          create: {
            width,
            height: Math.min(1000, height - index * 1000),
            channels: 3,
            background: { r: index * 40, g: 0, b: 200 },
          },
        })
          .png()
          .toBuffer(),
        left: 0,
        top: index * 1000,
      })),
    );
    const png = await sharp({ create: { width, height, channels: 3, background: "#ffffff" } })
      .composite(bands)
      .png()
      .toBuffer();
    const preview = { large: `data:image/png;base64,${png.toString("base64")}` };
    const reader = createGenomeReader({}, DEFAULT_UNIT_CONFIG);
    const design = { genome: {}, node: { id: "f", preview } };
    return getSegmentedScreenshot(design, "f", 1024, { reader }, firstSegment);
  };

  it("keeps ordinary pages as one picture", async () => {
    const shot = await capture(750, 1624);
    expect(shot).toMatchObject({ width: 473, height: 1024, segments: 1 });
    expect(shot.images).toHaveLength(1);
  });

  it("splits long pages into readable pieces in order", async () => {
    const shot = await capture(750, 6000);
    expect(shot).toMatchObject({ width: 512, height: 4096, segments: 4 });
    expect(shot.images.map(({ y }) => y)).toEqual([0, 1024, 2048, 3072]);
    // 第三段从原图 3000px 处开始，应为第四种颜色。
    const patch = await sharp(shot.images[2]?.data)
      .extract({ left: 100, top: 100, width: 50, height: 50 })
      .toBuffer();
    const { channels } = await sharp(patch).stats();
    expect(channels[0]?.mean).toBeCloseTo(120, -1);
  });

  it("merges a short tail into the last picture", async () => {
    const shot = await capture(750, 3074);
    expect(shot).toMatchObject({ height: 2099, segments: 2 });
    expect(shot.images.map(({ y, height }) => [y, height])).toEqual([
      [0, 1024],
      [1024, 1075],
    ]);
  });

  it("caps the number of pictures and continues from a given one", async () => {
    const first = await capture(300, 6000);
    expect(first.segments).toBe(6);
    const long = await capture(200, 9000);
    expect(long.width).toBe(200);
    expect(long.segments).toBe(9);
    expect(long.images).toHaveLength(6);
    const rest = await capture(200, 9000, 7);
    expect(rest.images.map(({ y }) => y)).toEqual([6144, 7168, 8192]);
    await expect(capture(200, 9000, 10)).rejects.toThrow(/only has 9/);
  });
});
