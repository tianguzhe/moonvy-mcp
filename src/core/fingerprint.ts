import { loadSharp } from "../utils/sharp";

const FINGERPRINT_SIZE = 16;
/** 每格颜色允许的差异（0–255）；同一图标实测在 13 以内，被别的图层盖住一角时超过 200。 */
const FINGERPRINT_TOLERANCE = 32;

export const decodeImage = (dataUrl: string): Buffer =>
  Buffer.from(dataUrl.split(",")[1] ?? "", "base64");

export const fingerprintOf = async (dataUrl: string): Promise<Buffer> => {
  const sharp = await loadSharp();
  return sharp(decodeImage(dataUrl))
    .resize(FINGERPRINT_SIZE, FINGERPRINT_SIZE, { fit: "fill" })
    .removeAlpha()
    .raw()
    .toBuffer();
};

/** Every cell has to be close, not the average: thin icons on the same background differ in few cells. */
export const looksSame = (a: Buffer, b: Buffer): boolean =>
  a.length === b.length &&
  a.every((value, index) => Math.abs(value - (b[index] ?? 0)) <= FINGERPRINT_TOLERANCE);
