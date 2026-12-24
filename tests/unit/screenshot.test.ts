import sharp from "sharp";
import { describe, expect, it } from "vitest";

import { createGenomeReader } from "../../src/core/genome/reader";
import { getScreenshot } from "../../src/core/screenshot";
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
