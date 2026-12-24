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

  it("reports unreadable input without echoing it", async () => {
    await expect(compare(join(dir, "missing.png"))).rejects.toMatchObject({ code: "IO_ERROR" });
    await expect(compare("data:image/png;base64,AAAA")).rejects.toMatchObject({
      code: "DECODE_ERROR",
    });
    await expect(compare("relative.png")).rejects.toMatchObject({ code: "VALIDATION" });
  });
});
