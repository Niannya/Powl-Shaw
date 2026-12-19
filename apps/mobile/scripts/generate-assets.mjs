import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const mobileRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = resolve(mobileRoot, "..", "..");
const webPublicDir = resolve(repoRoot, "apps", "web", "public");
const brandSvgPath = resolve(webPublicDir, "brand-mark.svg");

const DAY_BG = "#F9F8F5";
const DAY_INK = "#1B1A18";
const DAY_ACCENT = "#B2342C";

const NIGHT_BG = "#181511";
const NIGHT_INK = "#EBE6DD";
const NIGHT_ACCENT = "#CC6258";

function extractSvgInner(svgSource) {
  const match = /<svg[^>]*>([\s\S]*?)<\/svg>/i.exec(svgSource);
  if (!match?.[1]) {
    throw new Error("Could not extract inner content from brand-mark.svg");
  }
  return match[1].trim();
}

function buildCenteredMarkSvg({
  inner,
  width,
  height,
  markRatio,
  background,
  inkColor,
  accentColor,
  wordmark = false,
}) {
  const minDim = Math.min(width, height);
  const markSize = Math.round(minDim * markRatio);
  const offsetX = Math.round((width - markSize) / 2);
  const offsetY = wordmark
    ? Math.round(height * 0.44 - markSize / 2)
    : Math.round((height - markSize) / 2);
  const scale = markSize / 1000;

  const coloredInner = inner
    .replaceAll("var(--brand-accent, #9e262b)", accentColor)
    .replaceAll("currentColor", inkColor);

  const bgRect = background
    ? `<rect width="${width}" height="${height}" fill="${background}" />`
    : "";

  const wordmarkBlock = wordmark
    ? `<g transform="translate(${Math.round(width / 2)} ${Math.round(offsetY + markSize + minDim * 0.065)})" text-anchor="middle">
        <text x="0" y="0" fill="${inkColor}" font-family="Georgia, serif" font-size="${Math.round(minDim * 0.024)}" letter-spacing="${Math.round(minDim * 0.008)}" opacity="0.72">POWLSHAW · EST. 2017</text>
      </g>`
    : "";

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" fill="none">
  ${bgRect}
  <g transform="translate(${offsetX} ${offsetY}) scale(${scale.toFixed(6)})">
    ${coloredInner}
  </g>
  ${wordmarkBlock}
</svg>`;
}

async function renderPng(svg, targetPath, { width, height, opaque = true, bgHex = DAY_BG }) {
  await mkdir(dirname(targetPath), { recursive: true });
  let pipeline = sharp(Buffer.from(svg, "utf8"), { density: 144 }).resize(width, height, {
    fit: "fill",
    kernel: sharp.kernel.lanczos3,
  });
  if (opaque) {
    pipeline = pipeline.flatten({ background: bgHex });
  }
  await pipeline.png({ compressionLevel: 9 }).toFile(targetPath);
}

async function generateWebAndPwaAssets(inner) {
  const brandDir = resolve(webPublicDir, "brand");
  await mkdir(brandDir, { recursive: true });

  await Promise.all([
    renderPng(
      buildCenteredMarkSvg({
        inner,
        width: 192,
        height: 192,
        markRatio: 0.72,
        background: DAY_BG,
        inkColor: DAY_INK,
        accentColor: DAY_ACCENT,
      }),
      resolve(brandDir, "icon-192.png"),
      { width: 192, height: 192, opaque: true, bgHex: DAY_BG },
    ),
    renderPng(
      buildCenteredMarkSvg({
        inner,
        width: 512,
        height: 512,
        markRatio: 0.72,
        background: DAY_BG,
        inkColor: DAY_INK,
        accentColor: DAY_ACCENT,
      }),
      resolve(brandDir, "icon-512.png"),
      { width: 512, height: 512, opaque: true, bgHex: DAY_BG },
    ),
    renderPng(
      buildCenteredMarkSvg({
        inner,
        width: 512,
        height: 512,
        markRatio: 0.56,
        background: DAY_BG,
        inkColor: DAY_INK,
        accentColor: DAY_ACCENT,
      }),
      resolve(brandDir, "icon-maskable-512.png"),
      { width: 512, height: 512, opaque: true, bgHex: DAY_BG },
    ),
    renderPng(
      buildCenteredMarkSvg({
        inner,
        width: 180,
        height: 180,
        markRatio: 0.72,
        background: DAY_BG,
        inkColor: DAY_INK,
        accentColor: DAY_ACCENT,
      }),
      resolve(webPublicDir, "apple-touch-icon.png"),
      { width: 180, height: 180, opaque: true, bgHex: DAY_BG },
    ),
  ]);
  console.log("[mobile:assets] Generated Web & PWA icons");
}

async function generateAndroidAssets(inner) {
  const resDir = resolve(mobileRoot, "android", "app", "src", "main", "res");
  if (!existsSync(resDir)) {
    console.log("[mobile:assets] Skipping Android assets (android/ not generated yet)");
    return;
  }

  const legacyDensities = [
    { dir: "mipmap-mdpi", size: 48, fgSize: 108 },
    { dir: "mipmap-hdpi", size: 72, fgSize: 162 },
    { dir: "mipmap-xhdpi", size: 96, fgSize: 216 },
    { dir: "mipmap-xxhdpi", size: 144, fgSize: 324 },
    { dir: "mipmap-xxxhdpi", size: 192, fgSize: 432 },
  ];

  for (const { dir, size, fgSize } of legacyDensities) {
    const outDir = resolve(resDir, dir);
    const squareSvg = buildCenteredMarkSvg({
      inner,
      width: size,
      height: size,
      markRatio: 0.68,
      background: DAY_BG,
      inkColor: DAY_INK,
      accentColor: DAY_ACCENT,
    });
    const fgSvg = buildCenteredMarkSvg({
      inner,
      width: fgSize,
      height: fgSize,
      markRatio: 0.54,
      background: null,
      inkColor: DAY_INK,
      accentColor: DAY_ACCENT,
    });
    const monoSvg = buildCenteredMarkSvg({
      inner,
      width: fgSize,
      height: fgSize,
      markRatio: 0.54,
      background: null,
      inkColor: "#000000",
      accentColor: "#000000",
    });

    await Promise.all([
      renderPng(squareSvg, resolve(outDir, "ic_launcher.png"), {
        width: size,
        height: size,
        opaque: true,
        bgHex: DAY_BG,
      }),
      renderPng(squareSvg, resolve(outDir, "ic_launcher_round.png"), {
        width: size,
        height: size,
        opaque: true,
        bgHex: DAY_BG,
      }),
      renderPng(fgSvg, resolve(outDir, "ic_launcher_foreground.png"), {
        width: fgSize,
        height: fgSize,
        opaque: false,
      }),
      renderPng(monoSvg, resolve(outDir, "ic_launcher_monochrome.png"), {
        width: fgSize,
        height: fgSize,
        opaque: false,
      }),
    ]);
  }

  // Adaptive icon XML (Android 8+ & Android 13+ monochrome themed icon)
  const adaptiveXml = `<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@color/ic_launcher_background" />
    <foreground android:drawable="@mipmap/ic_launcher_foreground" />
    <monochrome android:drawable="@mipmap/ic_launcher_monochrome" />
</adaptive-icon>
`;
  await mkdir(resolve(resDir, "mipmap-anydpi-v26"), { recursive: true });
  await Promise.all([
    writeFile(resolve(resDir, "mipmap-anydpi-v26", "ic_launcher.xml"), adaptiveXml, "utf8"),
    writeFile(resolve(resDir, "mipmap-anydpi-v26", "ic_launcher_round.xml"), adaptiveXml, "utf8"),
    mkdir(resolve(resDir, "values"), { recursive: true }).then(() =>
      writeFile(
        resolve(resDir, "values", "ic_launcher_background.xml"),
        `<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="ic_launcher_background">${DAY_BG}</color>\n</resources>\n`,
        "utf8",
      ),
    ),
  ]);

  // Day & Night Splash Screens for Capacitor SplashScreen & Android 12+
  const splashTargets = [
    { dir: "drawable", width: 1080, height: 1920, night: false },
    { dir: "drawable-port-mdpi", width: 320, height: 480, night: false },
    { dir: "drawable-port-hdpi", width: 480, height: 800, night: false },
    { dir: "drawable-port-xhdpi", width: 720, height: 1280, night: false },
    { dir: "drawable-port-xxhdpi", width: 960, height: 1600, night: false },
    { dir: "drawable-port-xxxhdpi", width: 1280, height: 1920, night: false },
    { dir: "drawable-land-mdpi", width: 480, height: 320, night: false },
    { dir: "drawable-land-hdpi", width: 800, height: 480, night: false },
    { dir: "drawable-land-xhdpi", width: 1280, height: 720, night: false },
    { dir: "drawable-land-xxhdpi", width: 1600, height: 960, night: false },
    { dir: "drawable-land-xxxhdpi", width: 1920, height: 1280, night: false },
    { dir: "drawable-night", width: 1080, height: 1920, night: true },
    { dir: "drawable-port-night-xhdpi", width: 720, height: 1280, night: true },
    { dir: "drawable-port-night-xxhdpi", width: 960, height: 1600, night: true },
    { dir: "drawable-port-night-xxxhdpi", width: 1280, height: 1920, night: true },
    { dir: "drawable-land-night-xxhdpi", width: 1600, height: 960, night: true },
  ];

  await Promise.all(
    splashTargets.map(({ dir, width, height, night }) => {
      const bg = night ? NIGHT_BG : DAY_BG;
      const svg = buildCenteredMarkSvg({
        inner,
        width,
        height,
        markRatio: 0.24,
        background: bg,
        inkColor: night ? NIGHT_INK : DAY_INK,
        accentColor: night ? NIGHT_ACCENT : DAY_ACCENT,
        wordmark: true,
      });
      return renderPng(svg, resolve(resDir, dir, "splash.png"), {
        width,
        height,
        opaque: true,
        bgHex: bg,
      });
    }),
  );

  // Android 12+ splash center icon (288dp safe circular artwork)
  const splashIconDay = buildCenteredMarkSvg({
    inner,
    width: 576,
    height: 576,
    markRatio: 0.5,
    background: null,
    inkColor: DAY_INK,
    accentColor: DAY_ACCENT,
  });
  const splashIconNight = buildCenteredMarkSvg({
    inner,
    width: 576,
    height: 576,
    markRatio: 0.5,
    background: null,
    inkColor: NIGHT_INK,
    accentColor: NIGHT_ACCENT,
  });
  await Promise.all([
    renderPng(splashIconDay, resolve(resDir, "drawable", "ic_splash_logo.png"), {
      width: 576,
      height: 576,
      opaque: false,
    }),
    renderPng(splashIconNight, resolve(resDir, "drawable-night", "ic_splash_logo.png"), {
      width: 576,
      height: 576,
      opaque: false,
    }),
  ]);

  // Day & Night Android colors for native window background + splash
  await mkdir(resolve(resDir, "values-night"), { recursive: true });
  await Promise.all([
    writeFile(
      resolve(resDir, "values", "colors.xml"),
      `<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="colorPrimary">${DAY_INK}</color>\n    <color name="colorPrimaryDark">${DAY_INK}</color>\n    <color name="colorAccent">${DAY_ACCENT}</color>\n    <color name="ps_splash_bg">${DAY_BG}</color>\n</resources>\n`,
      "utf8",
    ),
    writeFile(
      resolve(resDir, "values-night", "colors.xml"),
      `<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="colorPrimary">${NIGHT_BG}</color>\n    <color name="colorPrimaryDark">${NIGHT_BG}</color>\n    <color name="colorAccent">${NIGHT_ACCENT}</color>\n    <color name="ps_splash_bg">${NIGHT_BG}</color>\n</resources>\n`,
      "utf8",
    ),
  ]);

  console.log("[mobile:assets] Generated Android icons & day/night splash screens");
}

async function generateIosAssets(inner) {
  const assetsDir = resolve(mobileRoot, "ios", "App", "App", "Assets.xcassets");
  if (!existsSync(assetsDir)) {
    console.log("[mobile:assets] Skipping iOS assets (ios/ not generated yet)");
    return;
  }

  const appIconDir = resolve(assetsDir, "AppIcon.appiconset");
  const splashDir = resolve(assetsDir, "Splash.imageset");
  await Promise.all([
    mkdir(appIconDir, { recursive: true }),
    mkdir(splashDir, { recursive: true }),
  ]);

  // iOS 1024x1024 opaque App Icons: Day (any), Dark (iOS 18), Tinted (iOS 18)
  await Promise.all([
    renderPng(
      buildCenteredMarkSvg({
        inner,
        width: 1024,
        height: 1024,
        markRatio: 0.68,
        background: DAY_BG,
        inkColor: DAY_INK,
        accentColor: DAY_ACCENT,
      }),
      resolve(appIconDir, "AppIcon-512@2x.png"),
      { width: 1024, height: 1024, opaque: true, bgHex: DAY_BG },
    ),
    renderPng(
      buildCenteredMarkSvg({
        inner,
        width: 1024,
        height: 1024,
        markRatio: 0.68,
        background: NIGHT_BG,
        inkColor: NIGHT_INK,
        accentColor: NIGHT_ACCENT,
      }),
      resolve(appIconDir, "AppIcon-512@2x-dark.png"),
      { width: 1024, height: 1024, opaque: true, bgHex: NIGHT_BG },
    ),
    renderPng(
      buildCenteredMarkSvg({
        inner,
        width: 1024,
        height: 1024,
        markRatio: 0.68,
        background: "#181818",
        inkColor: "#F2F2F2",
        accentColor: "#B8B8B8",
      }),
      resolve(appIconDir, "AppIcon-512@2x-tinted.png"),
      { width: 1024, height: 1024, opaque: true, bgHex: "#181818" },
    ),
  ]);

  const appIconContents = {
    images: [
      {
        filename: "AppIcon-512@2x.png",
        idiom: "universal",
        platform: "ios",
        size: "1024x1024",
      },
      {
        appearances: [{ appearance: "luminosity", value: "dark" }],
        filename: "AppIcon-512@2x-dark.png",
        idiom: "universal",
        platform: "ios",
        size: "1024x1024",
      },
      {
        appearances: [{ appearance: "luminosity", value: "tinted" }],
        filename: "AppIcon-512@2x-tinted.png",
        idiom: "universal",
        platform: "ios",
        size: "1024x1024",
      },
    ],
    info: { author: "xcode", version: 1 },
  };
  await writeFile(
    resolve(appIconDir, "Contents.json"),
    JSON.stringify(appIconContents, null, 2) + "\n",
    "utf8",
  );

  // iOS Day & Night Launch / Splash 2732x2732 universal images
  await Promise.all([
    renderPng(
      buildCenteredMarkSvg({
        inner,
        width: 2732,
        height: 2732,
        markRatio: 0.16,
        background: DAY_BG,
        inkColor: DAY_INK,
        accentColor: DAY_ACCENT,
        wordmark: true,
      }),
      resolve(splashDir, "splash-2732x2732.png"),
      { width: 2732, height: 2732, opaque: true, bgHex: DAY_BG },
    ),
    renderPng(
      buildCenteredMarkSvg({
        inner,
        width: 2732,
        height: 2732,
        markRatio: 0.16,
        background: NIGHT_BG,
        inkColor: NIGHT_INK,
        accentColor: NIGHT_ACCENT,
        wordmark: true,
      }),
      resolve(splashDir, "splash-2732x2732-dark.png"),
      { width: 2732, height: 2732, opaque: true, bgHex: NIGHT_BG },
    ),
  ]);

  const splashContents = {
    images: [
      {
        filename: "splash-2732x2732.png",
        idiom: "universal",
        scale: "1x",
      },
      {
        filename: "splash-2732x2732.png",
        idiom: "universal",
        scale: "2x",
      },
      {
        filename: "splash-2732x2732.png",
        idiom: "universal",
        scale: "3x",
      },
      {
        appearances: [{ appearance: "luminosity", value: "dark" }],
        filename: "splash-2732x2732-dark.png",
        idiom: "universal",
        scale: "1x",
      },
      {
        appearances: [{ appearance: "luminosity", value: "dark" }],
        filename: "splash-2732x2732-dark.png",
        idiom: "universal",
        scale: "2x",
      },
      {
        appearances: [{ appearance: "luminosity", value: "dark" }],
        filename: "splash-2732x2732-dark.png",
        idiom: "universal",
        scale: "3x",
      },
    ],
    info: { author: "xcode", version: 1 },
  };
  await writeFile(
    resolve(splashDir, "Contents.json"),
    JSON.stringify(splashContents, null, 2) + "\n",
    "utf8",
  );

  console.log("[mobile:assets] Generated iOS AppIcon (light/dark/tinted) & Splash assets");
}

async function main() {
  const brandSvg = await readFile(brandSvgPath, "utf8");
  const inner = extractSvgInner(brandSvg);

  await generateWebAndPwaAssets(inner);
  await generateAndroidAssets(inner);
  await generateIosAssets(inner);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
