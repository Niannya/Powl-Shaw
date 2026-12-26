/**
 * Image normalization for the legacy bundle (10 §R2): rotate by EXIF,
 * strip metadata, and compute `is_bright` from mean luminance.
 *
 * `sharp` is a web-app dependency (the root lockfile is frozen), so it is
 * loaded through the app package; when unavailable the original bytes are
 * kept and `is_bright` stays false (documented degradation, never a crash).
 */
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

import { sha256Hex } from "./ids.js";

export interface PreparedImage {
  readonly bytes: Uint8Array;
  readonly sha256: string;
  readonly isBright: boolean;
  readonly processed: boolean;
}

const WEB_PACKAGE_JSON = fileURLToPath(new URL("../../../apps/web/package.json", import.meta.url));

interface SharpPipeline {
  rotate(): SharpPipeline;
  flatten(options: { background: string }): SharpPipeline;
  resize(width: number, height: number): SharpPipeline;
  greyscale(): SharpPipeline;
  raw(): SharpPipeline;
  toBuffer(options?: { resolveWithObject?: boolean }): Promise<Buffer>;
}

interface SharpLike {
  (input: Uint8Array): SharpPipeline;
}

let sharpCache: SharpLike | null | undefined;

async function loadSharp(): Promise<SharpLike | null> {
  if (sharpCache !== undefined) return sharpCache;
  try {
    const require = createRequire(WEB_PACKAGE_JSON);
    const loaded = require("sharp") as SharpLike | { default: SharpLike };
    sharpCache = typeof loaded === "function" ? loaded : loaded.default;
  } catch {
    sharpCache = null;
  }
  return sharpCache;
}

const BRIGHT_THRESHOLD = 190;

/** Normalizes one image; PNG/JPEG only (the archive has no other raster). */
export async function prepareImage(bytes: Uint8Array, extension: string): Promise<PreparedImage> {
  const fallback: PreparedImage = {
    bytes,
    sha256: sha256Hex(bytes),
    isBright: false,
    processed: false,
  };
  if (extension !== "png" && extension !== "jpg" && extension !== "jpeg") return fallback;
  const sharp = await loadSharp();
  if (sharp === null) return fallback;
  try {
    const pipeline = sharp(bytes);
    const normalized = await pipeline.rotate().toBuffer();
    const luminance = await sharp(normalized)
      .flatten({ background: "#ffffff" })
      .resize(1, 1)
      .greyscale()
      .raw()
      .toBuffer();
    const value = luminance.length > 0 ? Number(luminance[0]) : 255;
    return {
      bytes: new Uint8Array(normalized),
      sha256: sha256Hex(normalized),
      isBright: value >= BRIGHT_THRESHOLD,
      processed: true,
    };
  } catch {
    return fallback;
  }
}
