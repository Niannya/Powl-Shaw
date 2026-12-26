import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, rmdir, unlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, relative, resolve } from "node:path";
import sharp from "sharp";

const mobileRoot = resolve(import.meta.dirname, "..");
const webPublicDir = resolve(mobileRoot, "../web/public");
const assetRequire = createRequire(
  new URL("../../../tools/asset-pipeline/package.json", import.meta.url),
);
const opentype = assetRequire("opentype.js");
const subset = assetRequire("subset-font");

const day = { bg: "#F7F6F3", ink: "#1B1A18", accent: "#B2342C" };
const night = { bg: "#161412", ink: "#EBE6DE", accent: "#CC6258" };
const tinted = { bg: "#000000", ink: "#FFFFFF", accent: "#9E9E9E" };
const mono = { ink: "#000000", accent: "#000000", ringOpacity: 0.72 };
const wordmark = "POWLSHAW · EST. 2017";

const source = await readFile(resolve(webPublicDir, "brand-mark.svg"), "utf8");
// The public mark is the moon phase. Native appearances supply explicit colors.
const inner = source
  .match(/<svg[^>]*>([\s\S]+)<\/svg>/)?.[1]
  .replace(/<style>[\s\S]*?<\/style>/, "")
  .trim();
if (!inner?.includes("var(--brand-accent, #b2342c)") || !inner.includes("currentColor")) {
  throw new Error("Unexpected brand-mark.svg palette");
}

function mark({ ink, accent, ringOpacity = 1 }) {
  return inner
    .replaceAll("currentColor", ink)
    .replace(
      'fill="var(--brand-accent, #b2342c)"',
      `fill="${accent}" fill-opacity="${ringOpacity}"`,
    );
}

async function renderPng(path, size, { markRatio, palette, opaque = true }) {
  const scale = (size * markRatio) / 1000;
  const offset = (size - size * markRatio) / 2;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" fill="none">
    <g transform="translate(${offset} ${offset}) scale(${scale})">${mark(palette)}</g>
  </svg>`;
  // Rasterize directly at the target density. A resampling kernel adds alpha outside the path.
  const image = sharp(Buffer.from(svg));
  if (opaque) image.flatten({ background: palette.bg });
  await mkdir(dirname(path), { recursive: true });
  await image.png({ compressionLevel: 9 }).toFile(path);
}

async function generateWebAndPwaAssets() {
  for (const [file, size, markRatio] of [
    ["brand/icon-192.png", 192, 0.72],
    ["brand/icon-512.png", 512, 0.72],
    ["brand/icon-maskable-512.png", 512, 0.56],
    ["apple-touch-icon.png", 180, 0.72],
  ]) {
    await renderPng(resolve(webPublicDir, file), size, { markRatio, palette: day });
  }
}

async function removeLegacy(path) {
  if (!existsSync(path)) return;
  await unlink(path);
  console.log("Removed", relative(mobileRoot, path));
}

async function generateAndroidAssets() {
  const res = resolve(mobileRoot, "android/app/src/main/res");
  if (!existsSync(res)) return;
  const densities = { mdpi: 1, hdpi: 1.5, xhdpi: 2, xxhdpi: 3, xxxhdpi: 4 };
  for (const [suffix, palette] of [
    ["", day],
    ["-night", night],
  ]) {
    const values = resolve(res, "values" + suffix);
    await mkdir(values, { recursive: true });
    const primary = suffix ? palette.bg : palette.ink;
    await writeFile(
      resolve(values, "colors.xml"),
      `<?xml version="1.0" encoding="utf-8"?>
<resources>
    <color name="colorPrimary">${primary}</color>
    <color name="colorPrimaryDark">${primary}</color>
    <color name="colorAccent">${palette.accent}</color>
    <color name="ps_splash_bg">${palette.bg}</color>
</resources>
`,
    );
    await writeFile(
      resolve(values, "ic_launcher_background.xml"),
      `<?xml version="1.0" encoding="utf-8"?>
<resources>
    <color name="ic_launcher_background">${palette.bg}</color>
</resources>
`,
    );
    for (const [bucket, d] of Object.entries(densities)) {
      const dir = resolve(res, `mipmap${suffix}-${bucket}`);
      await renderPng(resolve(res, `drawable${suffix}-${bucket}/ic_splash_logo.png`), 288 * d, {
        markRatio: 0.5,
        palette,
        opaque: false,
      });
      for (const name of ["ic_launcher", "ic_launcher_round"]) {
        await renderPng(resolve(dir, name + ".png"), 48 * d, { markRatio: 0.68, palette });
      }
      await renderPng(resolve(dir, "ic_launcher_foreground.png"), 108 * d, {
        markRatio: 0.54,
        palette,
        opaque: false,
      });
      if (!suffix)
        await renderPng(resolve(dir, "ic_launcher_monochrome.png"), 108 * d, {
          markRatio: 0.54,
          palette: mono,
          opaque: false,
        });
    }
    await removeLegacy(resolve(res, "drawable" + suffix, "ic_splash_logo.png"));
    // Match the night qualifier on the legacy launcher PNGs before selecting anydpi.
    const adaptive = resolve(res, `mipmap${suffix}-anydpi-v26`);
    await mkdir(adaptive, { recursive: true });
    for (const name of ["ic_launcher", "ic_launcher_round"]) {
      await writeFile(
        resolve(adaptive, name + ".xml"),
        `<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@color/ic_launcher_background" />
    <foreground android:drawable="@mipmap/ic_launcher_foreground" />
    <monochrome android:drawable="@mipmap/ic_launcher_monochrome" />
</adaptive-icon>
`,
      );
    }
  }
  // The old Android Studio templates are not referenced by either adaptive icon.
  await removeLegacy(resolve(res, "drawable/ic_launcher_background.xml"));
  await removeLegacy(resolve(res, "drawable-v24/ic_launcher_foreground.xml"));
  // Capacitor also resolves "splash" by name for manual show(). Share the launch theme resources.
  await mkdir(resolve(res, "drawable"), { recursive: true });
  await writeFile(
    resolve(res, "drawable/splash.xml"),
    `<?xml version="1.0" encoding="utf-8"?>
<layer-list xmlns:android="http://schemas.android.com/apk/res/android">
    <item android:drawable="@color/ps_splash_bg" />
    <item android:gravity="center" android:drawable="@drawable/ic_splash_logo" />
</layer-list>
`,
  );
  for (const dir of await readdir(res)) {
    if (/^drawable(?:-land|-port)?(?:-night)?(?:-[mhx]+dpi)?$/.test(dir)) {
      await removeLegacy(resolve(res, dir, "splash.png"));
    }
  }
}

async function outlineWordmark() {
  const bytes = await readFile(
    resolve(webPublicDir, "fonts/Newsreader-Roman-latin.b7c204380aac6338.woff2"),
  );
  const sha = createHash("sha256").update(bytes).digest("hex");
  const sfnt = await subset(bytes, wordmark, {
    targetFormat: "sfnt",
    variationAxes: { wght: 500, opsz: 18 },
  });
  const font = opentype.parse(
    sfnt.buffer.slice(sfnt.byteOffset, sfnt.byteOffset + sfnt.byteLength),
  );
  if (
    font.tables.os2.usWeightClass !== 500 ||
    [...wordmark].some((c) => !font.charToGlyphIndex(c))
  ) {
    throw new Error("Incomplete Newsreader 500 instance");
  }
  const em = 32;
  const options = { letterSpacing: 0.22, kerning: true };
  const { x1, x2 } = font.getPath(wordmark, 0, 0, em, options).getBoundingBox();
  const paths = font
    .getPaths(wordmark, 300 - (x1 + x2) / 2, 422, em, options)
    .filter((path) => path.commands.length)
    .map((path) => `<path d="${path.toPathData(3)}"/>`);
  return `<!-- Newsreader 500 | SHA-256: ${sha} | +0.22em | ${wordmark} -->
    ${paths.join("\n    ")}`;
}

// Paint the two knockout strokes in the matching named background color.
// This keeps the Xcode artwork to paths and groups without CSS or SVG masks.
function launchSvg(palette, outlines) {
  const parts = mark(palette).match(
    /<mask[^>]*>\s*<rect[^>]*\/>\s*(<g [\s\S]*?<\/g>)\s*<\/mask>\s*<\/defs>\s*<g mask="[^"]+">([\s\S]+?)<\/g>([\s\S]+)$/,
  );
  if (!parts) throw new Error("Unexpected moon mask in brand-mark.svg");
  const [, knockout, crescent, bird] = parts;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="440" viewBox="0 0 600 440">
  <g id="moon" transform="translate(120 0) scale(0.36)">
    ${crescent}
    ${knockout.replaceAll('"black"', `"${palette.bg}"`)}
    ${bird}
  </g>
  <g id="wordmark" fill="${palette.ink}">
    ${outlines}
  </g>
</svg>
`;
}

async function generateIosAssets() {
  const assets = resolve(mobileRoot, "ios/App/App/Assets.xcassets");
  if (!existsSync(assets)) return;
  const icons = resolve(assets, "AppIcon.appiconset");
  const splash = resolve(assets, "SplashMark.imageset");
  const background = resolve(assets, "SplashBackground.colorset");
  for (const dir of [icons, splash, background]) await mkdir(dir, { recursive: true });
  const outlines = await outlineWordmark();
  const images = [],
    colors = [],
    appIcons = [];
  for (const [name, palette] of [
    ["", day],
    ["dark", night],
    ["tinted", tinted],
  ]) {
    const appearance = { idiom: "universal" };
    if (name) appearance.appearances = [{ appearance: "luminosity", value: name }];
    const suffix = name ? "-" + name : "";
    const filename = `AppIcon-512@2x${suffix}.png`;
    appIcons.push({ ...appearance, filename, platform: "ios", size: "1024x1024" });
    await renderPng(resolve(icons, filename), 1024, {
      markRatio: 0.68,
      palette,
      opaque: name !== "dark",
    });
    if (name === "tinted") continue;
    const vector = `SplashMark${suffix}.svg`;
    images.push({ ...appearance, filename: vector });
    await writeFile(resolve(splash, vector), launchSvg(palette, outlines));
    const [red, green, blue] = palette.bg
      .slice(1)
      .match(/../g)
      .map((byte) => "0x" + byte);
    colors.push({
      ...appearance,
      color: { "color-space": "srgb", components: { red, green, blue, alpha: "1.000" } },
    });
  }
  for (const [dir, contents] of [
    [icons, { images: appIcons }],
    [background, { colors }],
    [splash, { images, properties: { "preserves-vector-representation": true } }],
  ]) {
    await writeFile(
      resolve(dir, "Contents.json"),
      JSON.stringify({ ...contents, info: { author: "xcode", version: 1 } }, null, 2) + "\n",
    );
  }
  const legacy = resolve(assets, "Splash.imageset");
  if (existsSync(legacy)) {
    for (const name of await readdir(legacy)) {
      if (/^(?:Contents\.json|splash-2732x2732(?:-dark|-\d+)?\.png)$/.test(name))
        await removeLegacy(resolve(legacy, name));
    }
    await rmdir(legacy);
  }
}

await generateWebAndPwaAssets();
await generateAndroidAssets();
await generateIosAssets();
console.log("[mobile:assets] Generated Web, Android and iOS assets");
