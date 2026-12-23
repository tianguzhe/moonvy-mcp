import sharp from "sharp";

/** 生成指定尺寸的 PNG，返回 data URL。 */
export const pngDataUrl = async (width: number, height: number, background = "#abcdef80") =>
  `data:image/png;base64,${(
    await sharp({ create: { width, height, channels: 4, background } })
      .png()
      .toBuffer()
  ).toString("base64")}`;
