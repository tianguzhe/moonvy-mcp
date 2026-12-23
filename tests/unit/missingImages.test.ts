import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createGenomeReader } from "../../src/core/genome/reader";
import { recordMissingImages, type MissingImagesFile } from "../../src/core/missingImages";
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
