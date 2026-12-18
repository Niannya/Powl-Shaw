import sharp from "sharp";
import { isSvg, UploadValidationError } from "./validation";

export const MAX_IMAGE_PIXELS = 40_000_000;
export const BRIGHT_AVERAGE_LUMINANCE = 0.7;
export const BRIGHT_BORDER_LUMINANCE = 0.92;
export const BRIGHT_BORDER_FRACTION = 0.6;
export const BRIGHT_BORDER_BAND = 0.04;

export interface ProcessedImage {
  bytes: Uint8Array;
  mime: "image/webp";
  width: number;
  height: number;
  isBright: boolean;
}

function luminance(red: number, green: number, blue: number): number {
  return (0.2126 * red + 0.7152 * green + 0.0722 * blue) / 255;
}

/** 01 §4 R4 — Rec.709 mean luminance or a bright four-edge band marks is_bright. */
export function measureBrightness(
  data: Uint8Array,
  width: number,
  height: number,
): { average: number; borderFraction: number; isBright: boolean } {
  const pixels = width * height;
  let total = 0;
  for (let index = 0; index < pixels; index += 1) {
    const base = index * 3;
    total += luminance(data[base] ?? 0, data[base + 1] ?? 0, data[base + 2] ?? 0);
  }
  const average = total / Math.max(1, pixels);

  const bandX = Math.max(1, Math.round(width * BRIGHT_BORDER_BAND));
  const bandY = Math.max(1, Math.round(height * BRIGHT_BORDER_BAND));
  let borderPixels = 0;
  let brightPixels = 0;
  for (let y = 0; y < height; y += 1) {
    const verticalBand = y < bandY || y >= height - bandY;
    for (let x = 0; x < width; x += 1) {
      if (!verticalBand && x >= bandX && x < width - bandX) continue;
      borderPixels += 1;
      const base = (y * width + x) * 3;
      if (
        luminance(data[base] ?? 0, data[base + 1] ?? 0, data[base + 2] ?? 0) >
        BRIGHT_BORDER_LUMINANCE
      ) {
        brightPixels += 1;
      }
    }
  }
  const borderFraction = brightPixels / Math.max(1, borderPixels);
  return {
    average,
    borderFraction,
    isBright: average >= BRIGHT_AVERAGE_LUMINANCE || borderFraction >= BRIGHT_BORDER_FRACTION,
  };
}

/** Re-encodes to WebP, stripping EXIF/GPS/XMP and honoring orientation. */
export async function processImage(bytes: Uint8Array): Promise<ProcessedImage> {
  if (isSvg(bytes)) {
    throw new UploadValidationError("svg_forbidden", "SVG vector images are not allowed");
  }
  let metadata;
  try {
    metadata = await sharp(bytes).metadata();
  } catch {
    throw new UploadValidationError("image_corrupt", "image could not be decoded");
  }
  if (metadata.format === "svg") {
    throw new UploadValidationError("svg_forbidden", "SVG vector images are not allowed");
  }
  const width = metadata.width ?? 0;
  const height = metadata.height ?? 0;
  if (width <= 0 || height <= 0)
    throw new UploadValidationError("image_corrupt", "image has no dimensions");
  if (width * height > MAX_IMAGE_PIXELS) {
    throw new UploadValidationError("image_too_large", `image exceeds ${MAX_IMAGE_PIXELS} pixels`);
  }

  const encoded = await sharp(bytes)
    .rotate()
    .resize({ width: 4096, height: 4096, fit: "inside", withoutEnlargement: true })
    .webp({ quality: 82 })
    .toBuffer();

  const { data, info } = await sharp(encoded)
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const stats = measureBrightness(new Uint8Array(data), info.width, info.height);
  return {
    bytes: new Uint8Array(encoded),
    mime: "image/webp",
    width: info.width,
    height: info.height,
    isBright: stats.isBright,
  };
}
