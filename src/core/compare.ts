import { readFile } from "node:fs/promises";

import sharp from "sharp";

import { MoonvyError } from "../errors";
import type { DesignData } from "../types/moonvy";
import type { AssetCache } from "./assets";
import type { GenomeReader } from "./genome/reader";
import type { Fetch } from "./http";
import { getScreenshot, type Screenshot } from "./screenshot";

export interface CompareDependencies {
  reader: Pick<GenomeReader, "findNode">;
  fetchImpl?: Fetch;
  assetCache?: AssetCache;
  assetInflight?: Map<string, Promise<import("./http").BytesResponse>>;
}

const readImplementation = async (value: string): Promise<Buffer> => {
  if (value.startsWith("data:image/")) {
    const comma = value.indexOf(",");
    if (comma < 0) throw new MoonvyError("VALIDATION", "implementationImage data URL is invalid.");
    return Buffer.from(
      value.slice(comma + 1),
      value.slice(0, comma).includes(";base64") ? "base64" : "utf8",
    );
  }
  if (value.startsWith("/")) return readFile(value);
  if (/^[A-Za-z0-9+/=\s]+$/.test(value) && value.length > 100) return Buffer.from(value, "base64");
  throw new MoonvyError(
    "VALIDATION",
    "implementationImage must be an absolute local path or an image data URL/base64 string.",
  );
};

const pixels = async (bytes: Buffer, width: number, height: number): Promise<Buffer> =>
  sharp(bytes).resize(width, height, { fit: "fill" }).removeAlpha().raw().toBuffer();

export const compareScreenshot = async (
  design: Pick<DesignData, "genome" | "node">,
  nodeId: string,
  implementationImage: string,
  maxDimension: number,
  deps: CompareDependencies,
): Promise<Record<string, unknown>> => {
  const moonvy: Screenshot = await getScreenshot(design, nodeId, maxDimension, deps);
  const implementation = await readImplementation(implementationImage);
  const moonMeta = await sharp(moonvy.data).metadata();
  const appMeta = await sharp(implementation).metadata();
  const width = Math.max(1, Math.min(maxDimension, moonMeta.width ?? 1, appMeta.width ?? 1));
  const height = Math.max(1, Math.min(maxDimension, moonMeta.height ?? 1, appMeta.height ?? 1));
  const [expected, actual] = await Promise.all([
    pixels(moonvy.data, width, height),
    pixels(implementation, width, height),
  ]);
  let error = 0;
  for (let index = 0; index < expected.length; index += 1)
    error += Math.abs((expected[index] ?? 0) - (actual[index] ?? 0));
  const mae = expected.length ? error / expected.length : 255;
  return {
    renderedScope: moonvy.renderedScope,
    sourceNodeId: moonvy.sourceNodeId,
    exact: moonvy.exact,
    designSize: { width: moonMeta.width ?? null, height: moonMeta.height ?? null },
    implementationSize: { width: appMeta.width ?? null, height: appMeta.height ?? null },
    comparedSize: { width, height },
    meanAbsoluteError: Number(mae.toFixed(3)),
    similarity: Number(Math.max(0, 1 - mae / 255).toFixed(4)),
    note: "整体像素相似度用于初筛，不替代逐元素验收；请同时检查 renderedScope 和原始预览。",
  };
};
