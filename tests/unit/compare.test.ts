import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { compareScreenshot } from "../../src/core/compare";
import { createGenomeReader } from "../../src/core/genome/reader";
import { implementationImageSchema } from "../../src/tools/schemas";
import { DEFAULT_UNIT_CONFIG } from "../../src/types/style";
import { pngDataUrl } from "../helpers/resources";

const WIDTH = 200;
const HEIGHT = 400;
const toDataUrl = (png: Buffer): string => `data:image/png;base64,${png.toString("base64")}`;
const canvas = (width: number, height: number) =>
  sharp({ create: { width, height, channels: 3, background: "#ffffff" } });

let dir = "";
let page: Buffer;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "moonvy-compare-"));
  const button = await sharp({
    create: { width: 160, height: 40, channels: 3, background: "#1677ff" },
  })
    .png()
    .toBuffer();
  page = await canvas(WIDTH, HEIGHT)
    .composite([{ input: button, left: 20, top: 300 }])
    .png()
    .toBuffer();
});
afterAll(() => rm(dir, { recursive: true, force: true }));

const compare = (implementation: string, preview = toDataUrl(page)) => {
  const genome = {};
  return compareScreenshot(
    { genome, node: { id: "f", name: "D", preview: { large: preview } } },
    "f",
    implementation,
    1_024,
    { reader: createGenomeReader(genome, DEFAULT_UNIT_CONFIG) },
  );
};

describe("compareScreenshot", () => {
  it("accepts short file paths, data URLs and bare base64 including JPEG", async () => {
    const path = join(dir, "s.png");
    await writeFile(path, page);
    expect(implementationImageSchema.safeParse("/tmp/s.png").success).toBe(true);
    const jpeg = (await sharp(page).jpeg({ quality: 100 }).toBuffer()).toString("base64");
    expect(jpeg.startsWith("/9j/")).toBe(true);
    for (const input of [path, toDataUrl(page), page.toString("base64"), jpeg]) {
      expect((await compare(input)).similarity).toBeGreaterThan(0.99);
    }
  });

  it("locates missing content instead of averaging it away", async () => {
    const blank = toDataUrl(await canvas(WIDTH, HEIGHT).png().toBuffer());
    const result = await compare(blank);
    const [worst] = result.worstRegions;
    expect(worst?.differingRatio).toBe(1);
    expect(worst?.y).toBeGreaterThanOrEqual(275);
    expect(worst?.y).toBeLessThan(340);
  });

  it("keeps the aspect ratio and counts unmatched height as different", async () => {
    const top = await sharp(page)
      .extract({ left: 0, top: 0, width: WIDTH, height: HEIGHT / 2 })
      .png()
      .toBuffer();
    expect(await compare(toDataUrl(top))).toMatchObject({
      sameAspectRatio: false,
      comparedSize: { width: WIDTH, height: HEIGHT / 2 },
      similarity: 0.5,
    });
    // 同一页面的 2x 截图只是像素更多，不算差异。
    const retina = await sharp(page)
      .resize(WIDTH * 2, HEIGHT * 2, { kernel: "nearest" })
      .png()
      .toBuffer();
    const scaled = await compare(toDataUrl(retina));
    expect(scaled.sameAspectRatio).toBe(true);
    expect(scaled.similarity).toBeGreaterThan(0.98);
  });

  it("composites transparency onto white like the preview", async () => {
    const transparent = await pngDataUrl(50, 50, "#00000000");
    expect(await compare(transparent, transparent)).toMatchObject({
      similarity: 1,
      worstRegions: [],
    });
  });

  describe("missing-artwork placeholders", () => {
    const layer = (id: string, x: number, y: number, w: number, h: number, extra = {}) => ({
      id,
      name: id,
      type: "layer",
      rect: { x, y, w, h },
      ...extra,
    });
    const genome = {
      pages: [
        {
          ...layer("page", 0, 0, WIDTH, HEIGHT),
          type: "artboard",
          children: [
            layer("photo", 0, 0, 200, 200),
            {
              ...layer("card", 0, 200, 100, 100),
              children: [layer("turned", 0, 200, 100, 50, { transform: { rotate: 90 } })],
            },
          ],
        },
      ],
    };
    const paint = async (base: Buffer, color: string, box: number[]) => {
      const [left = 0, top = 0, width = 1, height = 1] = box;
      const input = await sharp({ create: { width, height, channels: 3, background: color } })
        .png()
        .toBuffer();
      return sharp(base).composite([{ input, left, top }]).png().toBuffer();
    };
    const compareMissing = (implementation: Buffer, missing: string[], nodeId = "f") =>
      compareScreenshot(
        { genome, node: { id: "f", name: "D", preview: { large: toDataUrl(page) } } },
        nodeId,
        toDataUrl(implementation),
        1_024,
        { reader: createGenomeReader(genome, DEFAULT_UNIT_CONFIG) },
        missing,
      );

    it("leaves placeholders out so real differences stand out", async () => {
      // 占位之上叠着暗色渐变，红色会变深；按钮整个缺失才是真正的差异。
      let shot = await paint(page, "#ff0000", [0, 0, 200, 150]);
      shot = await paint(shot, "#660000", [0, 150, 200, 50]);
      shot = await paint(shot, "#ffffff", [20, 300, 160, 40]);
      expect((await compareMissing(shot, [])).similarity).toBeLessThan(0.5);

      const result = await compareMissing(shot, ["photo"]);
      expect(result.placeholderRatio).toBeCloseTo(0.5, 1);
      expect(result.similarity).toBeCloseTo(1 - (160 * 40) / (WIDTH * 200), 1);
      expect(result.worstRegions[0]?.y).toBeGreaterThanOrEqual(275);
    });

    it("still reports red outside missing layers and other colors inside them", async () => {
      const outside = await compareMissing(await paint(page, "#ff0000", [0, 220, 200, 60]), [
        "photo",
      ]);
      expect(outside.placeholderRatio).toBe(0);
      expect(outside.similarity).toBeLessThan(0.9);
      const inside = await compareMissing(await paint(page, "#000000", [0, 0, 200, 200]), [
        "photo",
      ]);
      expect(inside.placeholderRatio).toBe(0);
      expect(inside.similarity).toBeLessThan(0.6);
    });

    it("falls back to the parent box for rotated layers", async () => {
      const shot = await paint(page, "#ff0000", [0, 200, 100, 100]);
      expect(await compareMissing(shot, ["turned"])).toMatchObject({
        similarity: 1,
        worstRegions: [],
      });
    });

    it("does not claim a similarity when nothing is left to compare", async () => {
      const shot = await paint(page, "#ff0000", [0, 0, WIDTH, HEIGHT]);
      expect(await compareMissing(shot, ["page"])).toMatchObject({
        similarity: null,
        placeholderRatio: 1,
      });
    });
  });

  it("reports unreadable input without echoing it", async () => {
    await expect(compare(join(dir, "missing.png"))).rejects.toMatchObject({ code: "IO_ERROR" });
    await expect(compare("data:image/png;base64,AAAA")).rejects.toMatchObject({
      code: "DECODE_ERROR",
    });
    await expect(compare("relative.png")).rejects.toMatchObject({ code: "VALIDATION" });
  });
});
