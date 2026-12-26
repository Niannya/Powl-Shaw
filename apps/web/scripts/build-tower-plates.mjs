import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { TOWER_TONE_KEYS } from "@powlshaw/contracts";

function shortHash(buffer) {
  return createHash("sha256").update(buffer).digest("hex").slice(0, 10);
}

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function rgbToHsl(r, g, b) {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h;
  if (max === r) {
    h = (g - b) / d + (g < b ? 6 : 0);
  } else if (max === g) {
    h = (b - r) / d + 2;
  } else {
    h = (r - g) / d + 4;
  }
  return [h * 60, s, l];
}

function hueToRgb(p, q, t) {
  let tt = t;
  if (tt < 0) tt += 1;
  if (tt > 1) tt -= 1;
  if (tt < 1 / 6) return p + (q - p) * 6 * tt;
  if (tt < 1 / 2) return q;
  if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
  return p;
}

function hslToRgb(hDeg, s, l) {
  const h = (((hDeg % 360) + 360) % 360) / 360;
  if (s === 0) return [l, l, l];
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return [hueToRgb(p, q, h + 1 / 3), hueToRgb(p, q, h), hueToRgb(p, q, h - 1 / 3)];
}

/**
 * Selective red-spectrum grading on the complete 3D Tokyo Tower:
 * - Preserves alpha channel 100% untouched (zero feathering, razor-sharp silhouette).
 * - Modulates red steel girder pixels smoothly along the red spectrum (`hueDeg`, `satMul`, `lightDelta`)
 *   while keeping white spire bands and slate-blue observation deck windows crisp and clean
 *   (with only a whisper of `neutralWarmth` atmospheric cohesion).
 */
function gradeTowerTone(rgba, width, height, grade) {
  const { hueDeg, satMul, lightDelta, neutralWarmth } = grade;
  if (hueDeg === 0 && satMul === 1 && lightDelta === 0 && neutralWarmth === 0) {
    return rgba;
  }

  const out = Buffer.from(rgba);
  const pixelCount = width * height;

  for (let i = 0; i < pixelCount; i += 1) {
    const o = i * 4;
    if (out[o + 3] === 0) continue;

    const r = out[o] / 255;
    const g = out[o + 1] / 255;
    const b = out[o + 2] / 255;

    // Smooth redness mask: 1 on vermilion steel girders, ~0 on neutral white/grey spire & blue-grey glass
    const redness = clamp01((r - Math.max(g, b) - 0.04) / 0.24);

    if (redness > 0.001) {
      const [h, s, l] = rgbToHsl(r, g, b);
      const nextH = h + hueDeg * redness;
      const nextS = clamp01(s * (1 + (satMul - 1) * redness));
      const nextL = clamp01(l + lightDelta * redness);
      const [nr, ng, nb] = hslToRgb(nextH, nextS, nextL);
      out[o] = Math.round(nr * 255);
      out[o + 1] = Math.round(ng * 255);
      out[o + 2] = Math.round(nb * 255);
    }

    // Subtle atmospheric warmth/coolness on non-red neutral structure (deck glass & white bands)
    if (neutralWarmth !== 0 && redness < 0.999) {
      const nw = (1 - redness) * neutralWarmth;
      const nr = clamp01(out[o] / 255 + nw * 0.45);
      const ng = clamp01(out[o + 1] / 255 + nw * 0.12);
      const nb = clamp01(out[o + 2] / 255 - nw * 0.55);
      out[o] = Math.round(nr * 255);
      out[o + 1] = Math.round(ng * 255);
      out[o + 2] = Math.round(nb * 255);
    }
  }
  return out;
}

async function resizeCrispCompleteTower(masterBuffer, targetHeight, sharpenSigma) {
  const meta = await sharp(masterBuffer).metadata();
  const aspect = meta.width / meta.height;
  const targetWidth = Math.max(1, Math.round(targetHeight * aspect));

  // Two-step high-quality downscale when shrinking > 4x keeps fine lattice crisp without moiré or blur
  let pipeline = sharp(masterBuffer);
  if (meta.height / targetHeight > 4.2) {
    const midHeight = targetHeight * 2;
    const midWidth = Math.round(midHeight * aspect);
    const midBuf = await sharp(masterBuffer)
      .resize(midWidth, midHeight, { kernel: sharp.kernel.lanczos3 })
      .png()
      .toBuffer();
    pipeline = sharp(midBuf);
  }

  const { data, info } = await pipeline
    .resize(targetWidth, targetHeight, { kernel: sharp.kernel.lanczos3 })
    .sharpen({ sigma: sharpenSigma, m1: 0.9, m2: 1.8 })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  return { data, width: info.width, height: info.height };
}

async function encodeCrispWebp(rgba, width, height, quality) {
  return sharp(rgba, { raw: { width, height, channels: 4 } })
    .webp({ quality, alphaQuality: 96, effort: 6 })
    .toBuffer();
}

export async function runBuildTowerPlates() {
  const webRoot = fileURLToPath(new URL("..", import.meta.url));
  const towerAssetsDir = join(webRoot, "assets", "tower");
  const manifestPath = join(towerAssetsDir, "tower-plates.manifest.json");
  const legacyCropsDir = join(webRoot, "public", "plates", "tower", "crops");
  const outDir = join(webRoot, "public", "plates", "tower", "tones");
  const generatedTsPath = join(webRoot, "src", "lib", "ui", "tower-plates-manifest.generated.ts");

  // Clean retired partial-crop artifacts if present
  await rm(legacyCropsDir, { recursive: true, force: true });

  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  const manifestToneNames = (manifest.tones ?? []).map((t) => t.name);
  if (
    manifestToneNames.length !== TOWER_TONE_KEYS.length ||
    TOWER_TONE_KEYS.some((key, idx) => manifestToneNames[idx] !== key)
  ) {
    throw new Error(
      `tower-plates.manifest.json tones [${manifestToneNames.join(", ")}] must match @powlshaw/contracts TOWER_TONE_KEYS [${TOWER_TONE_KEYS.join(", ")}]`,
    );
  }
  const [dayMasterBuf, nightMasterBuf] = await Promise.all([
    readFile(join(towerAssetsDir, manifest.masterDay)),
    readFile(join(towerAssetsDir, manifest.masterNight)),
  ]);

  const { "1xHeight": h1, "2xHeight": h2, "3xHeight": h3 } = manifest.tiers;

  // Pre-resize complete day & night masters once across 3 crisp Retina tiers
  const [day1, day2, day3, night1, night2, night3] = await Promise.all([
    resizeCrispCompleteTower(dayMasterBuf, h1, 0.72),
    resizeCrispCompleteTower(dayMasterBuf, h2, 0.65),
    resizeCrispCompleteTower(dayMasterBuf, h3, 0.55),
    resizeCrispCompleteTower(nightMasterBuf, h1, 0.72),
    resizeCrispCompleteTower(nightMasterBuf, h2, 0.65),
    resizeCrispCompleteTower(nightMasterBuf, h3, 0.55),
  ]);

  await mkdir(outDir, { recursive: true });
  const emittedFiles = new Set();
  const entries = [];
  const report = [];

  for (const tone of manifest.tones) {
    const [d1, d2, d3, n1, n2, n3] = await Promise.all([
      encodeCrispWebp(
        gradeTowerTone(day1.data, day1.width, day1.height, tone.dayGrade),
        day1.width,
        day1.height,
        88,
      ),
      encodeCrispWebp(
        gradeTowerTone(day2.data, day2.width, day2.height, tone.dayGrade),
        day2.width,
        day2.height,
        86,
      ),
      encodeCrispWebp(
        gradeTowerTone(day3.data, day3.width, day3.height, tone.dayGrade),
        day3.width,
        day3.height,
        84,
      ),
      encodeCrispWebp(
        gradeTowerTone(night1.data, night1.width, night1.height, tone.nightGrade),
        night1.width,
        night1.height,
        88,
      ),
      encodeCrispWebp(
        gradeTowerTone(night2.data, night2.width, night2.height, tone.nightGrade),
        night2.width,
        night2.height,
        86,
      ),
      encodeCrispWebp(
        gradeTowerTone(night3.data, night3.width, night3.height, tone.nightGrade),
        night3.width,
        night3.height,
        84,
      ),
    ]);

    const files = {
      day1x: `tower-${tone.name}-day-1x.${shortHash(d1)}.webp`,
      day2x: `tower-${tone.name}-day-2x.${shortHash(d2)}.webp`,
      day3x: `tower-${tone.name}-day-3x.${shortHash(d3)}.webp`,
      night1x: `tower-${tone.name}-night-1x.${shortHash(n1)}.webp`,
      night2x: `tower-${tone.name}-night-2x.${shortHash(n2)}.webp`,
      night3x: `tower-${tone.name}-night-3x.${shortHash(n3)}.webp`,
    };
    const buffers = { day1x: d1, day2x: d2, day3x: d3, night1x: n1, night2x: n2, night3x: n3 };

    for (const [k, fileName] of Object.entries(files)) {
      emittedFiles.add(fileName);
      await writeFile(join(outDir, fileName), buffers[k]);
    }

    const aspectRatio = Number((day2.width / day2.height).toFixed(4));
    entries.push({
      name: tone.name,
      labelZh: tone.labelZh,
      defaultChannel: tone.defaultChannel,
      width1x: day1.width,
      height1x: day1.height,
      width2x: day2.width,
      height2x: day2.height,
      width3x: day3.width,
      height3x: day3.height,
      aspectRatio,
      day1x: `/plates/tower/tones/${files.day1x}`,
      day2x: `/plates/tower/tones/${files.day2x}`,
      day3x: `/plates/tower/tones/${files.day3x}`,
      night1x: `/plates/tower/tones/${files.night1x}`,
      night2x: `/plates/tower/tones/${files.night2x}`,
      night3x: `/plates/tower/tones/${files.night3x}`,
    });

    report.push({
      tone: tone.name,
      dim1x: `${day1.width}x${day1.height}`,
      day1xKB: Number((d1.length / 1024).toFixed(1)),
      day2xKB: Number((d2.length / 1024).toFixed(1)),
      day3xKB: Number((d3.length / 1024).toFixed(1)),
      night2xKB: Number((n2.length / 1024).toFixed(1)),
    });
  }

  // Prune stale fingerprinted WebPs in `public/plates/tower/tones/`
  const existing = await readdir(outDir);
  for (const file of existing) {
    if (file.endsWith(".webp") && !emittedFiles.has(file)) {
      await rm(join(outDir, file), { force: true });
    }
  }

  const recordLines = entries.map(
    (e) =>
      `  ${e.name}: {\n` +
      `    name: ${JSON.stringify(e.name)},\n` +
      `    labelZh: ${JSON.stringify(e.labelZh)},\n` +
      `    defaultChannel: ${JSON.stringify(e.defaultChannel)},\n` +
      `    width1x: ${e.width1x},\n` +
      `    height1x: ${e.height1x},\n` +
      `    width2x: ${e.width2x},\n` +
      `    height2x: ${e.height2x},\n` +
      `    width3x: ${e.width3x},\n` +
      `    height3x: ${e.height3x},\n` +
      `    aspectRatio: ${e.aspectRatio},\n` +
      `    day1x: ${JSON.stringify(e.day1x)},\n` +
      `    day2x: ${JSON.stringify(e.day2x)},\n` +
      `    day3x: ${JSON.stringify(e.day3x)},\n` +
      `    night1x: ${JSON.stringify(e.night1x)},\n` +
      `    night2x: ${JSON.stringify(e.night2x)},\n` +
      `    night3x: ${JSON.stringify(e.night3x)},\n` +
      `  },`,
  );

  const tsContent = [
    "// Auto-generated by scripts/build-tower-plates.mjs — DO NOT EDIT MANUALLY",
    "",
    'import { TOWER_TONE_KEYS, type TowerToneKey } from "@powlshaw/contracts";',
    "",
    "export { TOWER_TONE_KEYS, type TowerToneKey };",
    "",
    "export interface TowerToneAssetEntry {",
    "  readonly name: TowerToneKey;",
    "  readonly labelZh: string;",
    "  readonly defaultChannel: string;",
    "  readonly width1x: number;",
    "  readonly height1x: number;",
    "  readonly width2x: number;",
    "  readonly height2x: number;",
    "  readonly width3x: number;",
    "  readonly height3x: number;",
    "  readonly aspectRatio: number;",
    "  readonly day1x: string;",
    "  readonly day2x: string;",
    "  readonly day3x: string;",
    "  readonly night1x: string;",
    "  readonly night2x: string;",
    "  readonly night3x: string;",
    "}",
    "",
    "export const TOWER_TONE_MANIFEST: Readonly<Record<TowerToneKey, TowerToneAssetEntry>> = {",
    ...recordLines,
    "};",
    "",
  ].join("\n");

  await writeFile(generatedTsPath, tsContent, "utf8");
  return report;
}

if (import.meta.main) {
  const report = await runBuildTowerPlates();
  console.log("[build-tower-plates] emitted 5 complete red-graded Tokyo Tower tones (1x/2x/3x):");
  console.table(report);
}
