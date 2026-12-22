import { readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { converter, formatHex, wcagContrast } from "culori";

const toRgb = converter("rgb");
const toOklab = converter("oklab");

const REGISTERED_ZONES = new Set(["core", "prologue", "salon", "wander", "works"]);

const V6_PAPERS = [
  {
    key: "washi",
    day: {
      page: "#f9f8f5",
      sheet: "#fdfcfa",
      whisper: "#f2efe8",
      ink1: "#1b1a18",
      ink2: "#504d47",
      ink3: "#6a665e",
    },
    night: {
      page: "#161412",
      sheet: "#1e1b18",
      whisper: "#26221e",
      ink1: "#ebe6de",
      ink2: "#c2bbb0",
      ink3: "#9e968a",
    },
  },
  {
    key: "porcelain",
    day: {
      page: "#f6f6f4",
      sheet: "#fcfcfa",
      whisper: "#f0f0ed",
      ink1: "#1b1b19",
      ink2: "#4f4e4a",
      ink3: "#686660",
    },
    night: {
      page: "#141517",
      sheet: "#1c1d20",
      whisper: "#24262a",
      ink1: "#e9e8e4",
      ink2: "#bfbdb8",
      ink3: "#9c9a95",
    },
  },
  {
    key: "dawn",
    day: {
      page: "#f4f6f6",
      sheet: "#fafcfc",
      whisper: "#edf1f1",
      ink1: "#191c1d",
      ink2: "#4b5255",
      ink3: "#61696c",
    },
    night: {
      page: "#10151a",
      sheet: "#171e25",
      whisper: "#1f2831",
      ink1: "#e6ebef",
      ink2: "#bcc6cd",
      ink3: "#98a4ad",
    },
  },
  {
    key: "gallery",
    day: {
      page: "#f8f8f7",
      sheet: "#ffffff",
      whisper: "#f0f0ee",
      ink1: "#1a1a1a",
      ink2: "#505050",
      ink3: "#686868",
    },
    night: {
      page: "#0b0b0c",
      sheet: "#141416",
      whisper: "#1d1d20",
      ink1: "#e7e7e8",
      ink2: "#bdbdc0",
      ink3: "#99999d",
    },
  },
];

const READING_SURFACE_PAPERS = {
  day: [
    {
      key: "default",
      sheet: "#ffffff",
      whisper: "#f4f2ec",
      ink1: "#1b1a18",
      ink2: "#53504a",
      ink3: "#716d65",
      borderControl: "#807b73",
      redText: "#9e2a22",
      redDisplay: "#b2342c",
      indigoText: "#1d364d",
      salonText: "#2b665b",
    },
    {
      key: "warm",
      sheet: "#faf5ea",
      whisper: "#f2ebdc",
      ink1: "#221e17",
      ink2: "#52493d",
      ink3: "#6a6052",
      borderControl: "#7a7061",
      redText: "#992820",
      redDisplay: "#ad322a",
      indigoText: "#1c344a",
      salonText: "#275e54",
    },
    {
      key: "sage",
      sheet: "#eff6f1",
      whisper: "#e4efe7",
      ink1: "#19231d",
      ink2: "#44534a",
      ink3: "#5b6c62",
      borderControl: "#6e7f75",
      redText: "#992820",
      redDisplay: "#ad322a",
      indigoText: "#1b3349",
      salonText: "#255b51",
    },
    {
      key: "mist",
      sheet: "#f1f2f3",
      whisper: "#e7e9eb",
      ink1: "#1c1e1e",
      ink2: "#4c5050",
      ink3: "#636767",
      borderControl: "#747979",
      redText: "#992820",
      redDisplay: "#ad322a",
      indigoText: "#1b3349",
      salonText: "#255b51",
    },
    {
      key: "sepia",
      sheet: "#f5eee0",
      whisper: "#ece2cf",
      ink1: "#272017",
      ink2: "#524536",
      ink3: "#665847",
      borderControl: "#766756",
      redText: "#93241d",
      redDisplay: "#a52e26",
      indigoText: "#1a3146",
      salonText: "#24574e",
    },
  ],
  night: [
    {
      key: "default",
      sheet: "#1c1a18",
      whisper: "#22201d",
      ink1: "#e4dfd6",
      ink2: "#b8b1a5",
      ink3: "#978f83",
      borderControl: "#7e786e",
      redText: "#f09f95",
      redDisplay: "#cc6258",
      indigoText: "#afc6d8",
      salonText: "#82c2b5",
    },
    {
      key: "warm",
      sheet: "#221e19",
      whisper: "#29241e",
      ink1: "#e4dbce",
      ink2: "#baaea0",
      ink3: "#9d9180",
      borderControl: "#877b6b",
      redText: "#f2a49a",
      redDisplay: "#d1685e",
      indigoText: "#b3cadb",
      salonText: "#87c6b9",
    },
    {
      key: "sage",
      sheet: "#1a211e",
      whisper: "#212a26",
      ink1: "#dce5df",
      ink2: "#aebcb3",
      ink3: "#90a095",
      borderControl: "#798a7f",
      redText: "#f0a096",
      redDisplay: "#cc645a",
      indigoText: "#aec6d8",
      salonText: "#84c5b8",
    },
    {
      key: "indigo",
      sheet: "#1d2024",
      whisper: "#24282e",
      ink1: "#dce2e8",
      ink2: "#b0b9c3",
      ink3: "#929da9",
      borderControl: "#7d8996",
      redText: "#f0a096",
      redDisplay: "#cc645a",
      indigoText: "#b2cade",
      salonText: "#84c5b8",
    },
    {
      key: "obsidian",
      sheet: "#151514",
      whisper: "#1d1d1b",
      ink1: "#d6d2ca",
      ink2: "#aaa59c",
      ink3: "#8e8980",
      borderControl: "#77736a",
      redText: "#eea096",
      redDisplay: "#ca6258",
      indigoText: "#abc3d5",
      salonText: "#7fc0b3",
    },
  ],
};

const ZONE_ACCENTS = {
  day: [
    { zone: "core", display: "#b2342c", text: "#9e2a22" },
    { zone: "salon", display: "#35786c", text: "#2b665b" },
    { zone: "wander", display: "#636973", text: "#4f545c" },
  ],
  night: [
    { zone: "core", display: "#cc6258", text: "#f09f95" },
    { zone: "salon", display: "#65a89b", text: "#82c2b5" },
    { zone: "wander", display: "#949eaa", text: "#aeb6c2" },
  ],
};

function mixOklabOnBackdrop(fgHex, percent, bgHex) {
  const fg = toOklab(fgHex);
  const bg = toOklab(bgHex);
  if (!fg || !bg) throw new Error(`Invalid OKLab inputs: ${fgHex}, ${bgHex}`);
  const w = percent / 100;
  return formatHex(
    toRgb({
      mode: "oklab",
      l: fg.l * w + bg.l * (1 - w),
      a: fg.a * w + bg.a * (1 - w),
      b: fg.b * w + bg.b * (1 - w),
    }),
  );
}

function stripCommentsPreserveLines(code, isCss) {
  let out = code.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "));
  if (!isCss) {
    out = out.replace(/(^|[^:\\])\/\/.*$/gm, "$1");
  }
  return out;
}

async function listSourceFiles(rootDir, currentDir = rootDir) {
  const entries = await readdir(currentDir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const full = join(currentDir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await listSourceFiles(rootDir, full)));
    } else if (entry.isFile() && /\.(?:ts|tsx|css|mjs)$/.test(entry.name)) {
      if (entry.name.endsWith(".generated.ts") || entry.name.startsWith("generated-")) continue;
      files.push(full);
    }
  }
  return files;
}

/**
 * Detects system color emoji icons (`\p{Emoji_Presentation}` excluding safe monochrome typographic glyphs).
 * Editorial dingbats like `❖`, `✥`, `✜`, `◇`, `◉`, `✓`, `✕`, `→`, `←`, `↗`, `☰`, `⋯` do NOT have Emoji_Presentation.
 */
const COLOR_EMOJI_RE = /\p{Emoji_Presentation}/u;

const INTERACTIVE_KILN_CONTEXT_RE =
  /(?:input|select|textarea|button|:focus|:hover|aria-current|aria-selected|aria-pressed|data-active|data-layer\s*=\s*["']active["']|ps-gate-btn|ps-arictia-btn|border-control)/i;

export async function verifyTokensContrast() {
  const webRoot = fileURLToPath(new URL("..", import.meta.url));
  const srcRoot = join(webRoot, "src");
  const tokensPath = join(srcRoot, "styles", "tokens.css");
  const zoneTokensPath = join(srcRoot, "config", "zone-tokens.ts");

  const [tokensCss, zoneTokensTs] = await Promise.all([
    readFile(tokensPath, "utf8"),
    readFile(zoneTokensPath, "utf8"),
  ]);

  const issues = [];
  const checkContrast = (label, actual, min) => {
    if (actual < min) issues.push(`[contrast] ${label}: ${actual.toFixed(2)}:1 < ${min}:1`);
  };

  // 1. Structural assertions on tokens.css
  if (/@theme(?!\s+inline)\b/.test(tokensCss)) {
    issues.push("[tokens.css] bare `@theme` without `inline` is forbidden in Tailwind v4");
  }
  if (!/@theme\s+inline\s*\{/.test(tokensCss)) {
    issues.push("[tokens.css] missing `@theme inline { ... }`");
  }
  for (const requiredDecl of [
    "--breakpoint-sm: 640px;",
    "--breakpoint-md: initial;",
    "--breakpoint-lg: 1024px;",
    "--breakpoint-xl: 1280px;",
    "--measure-book: min(100%, clamp(32em, 40em, 720px));",
    '"Noto Serif SC"',
    "--surface-mark-done:",
    "--border-mark-done:",
    "--surface-mark-reading:",
    "--surface-bubble-drop:",
    "--halo-accent:",
  ]) {
    if (!tokensCss.includes(requiredDecl)) {
      issues.push(`[tokens.css] missing required V6 declaration: ${requiredDecl}`);
    }
  }
  if (/\bInter\b/i.test(stripCommentsPreserveLines(tokensCss, true))) {
    issues.push("[tokens.css] references forbidden non-self-hosted Inter font");
  }

  // 2. Structural assertions on zone-tokens.ts (exact 1:1 5-zone whitelist)
  const declaredZones = [...zoneTokensTs.matchAll(/zoneId:\s*["']([^"']+)["']/g)].map((m) => m[1]);
  const declaredZoneSet = new Set(declaredZones);
  for (const zone of REGISTERED_ZONES) {
    if (!declaredZoneSet.has(zone)) {
      issues.push(`[zone-tokens.ts] missing registered zoneId "${zone}"`);
    }
  }
  for (const zone of declaredZoneSet) {
    if (!REGISTERED_ZONES.has(zone)) {
      issues.push(`[zone-tokens.ts] unregistered zoneId "${zone}" violates 5-zone whitelist`);
    }
  }
  if (declaredZones.length !== REGISTERED_ZONES.size) {
    issues.push(
      `[zone-tokens.ts] expected exactly ${REGISTERED_ZONES.size} zoneId declarations, found ${declaredZones.length}`,
    );
  }
  if (/(?:day|night)Accent(?:Text|Display):\s*["']#9e3e37["']/i.test(zoneTokensTs)) {
    issues.push("[zone-tokens.ts] interactive accent may never use decorative #9E3E37 (D75)");
  }

  // 3. Culori WCAG 2.1 contrast audit: 4 papers × 2 modes × 3 surfaces × 3 zone accents + all translucent state tokens
  let contrastChecks = 0;
  const runContrast = (label, actual, min) => {
    contrastChecks += 1;
    checkContrast(label, actual, min);
  };

  for (const p of V6_PAPERS) {
    const dayBgs = [
      ["page", p.day.page],
      ["sheet", p.day.sheet],
      ["whisper", p.day.whisper],
    ];
    const nightBgs = [
      ["page", p.night.page],
      ["sheet", p.night.sheet],
      ["whisper", p.night.whisper],
    ];

    for (const [surfaceName, bg] of dayBgs) {
      runContrast(`[${p.key} day ${surfaceName}] ink-primary`, wcagContrast(p.day.ink1, bg), 14.0);
      runContrast(`[${p.key} day ${surfaceName}] ink-secondary`, wcagContrast(p.day.ink2, bg), 6.5);
      runContrast(`[${p.key} day ${surfaceName}] ink-muted`, wcagContrast(p.day.ink3, bg), 4.5);
      runContrast(`[${p.key} day ${surfaceName}] border-control`, wcagContrast("#7d7870", bg), 3.0);

      for (const z of ZONE_ACCENTS.day) {
        runContrast(
          `[${p.key} day ${surfaceName}] ${z.zone}-display`,
          wcagContrast(z.display, bg),
          4.5,
        );
        runContrast(`[${p.key} day ${surfaceName}] ${z.zone}-text`, wcagContrast(z.text, bg), 4.5);
        const halo = mixOklabOnBackdrop(z.display, 4, bg);
        runContrast(
          `[${p.key} day ${surfaceName}] ${z.zone}-text over halo-accent(4%)`,
          wcagContrast(z.text, halo),
          4.5,
        );
        const sel = mixOklabOnBackdrop(z.display, 14, bg);
        runContrast(
          `[${p.key} day ${surfaceName}] ink1 over ${z.zone} sel-bg(14%)`,
          wcagContrast(p.day.ink1, sel),
          4.5,
        );
      }

      const haloInk = mixOklabOnBackdrop(p.day.ink1, 4, bg);
      runContrast(
        `[${p.key} day ${surfaceName}] ink2 over halo-ink(4%)`,
        wcagContrast(p.day.ink2, haloInk),
        4.5,
      );
      const hlBg = mixOklabOnBackdrop("#8c6200", 18, bg);
      runContrast(
        `[${p.key} day ${surfaceName}] ink1 over hl-bg(18%)`,
        wcagContrast(p.day.ink1, hlBg),
        4.5,
      );
    }

    // Day sheet semi-transparent state tokens (`02 §3.3`)
    const dSheet = p.day.sheet;
    for (const theme of ["day", "night"]) {
      const palette = p[theme],
        dark = theme === "night",
        red = dark ? "#cc6258" : "#b2342c";
      runContrast(
        "[" + p.key + " " + theme + "] FOLIOS double rule",
        wcagContrast(dark ? "#65a89b" : "#35786c", palette.sheet),
        3,
      );
      runContrast(
        "[" + p.key + " " + theme + "] avatar focus ring",
        wcagContrast(dark ? "#7e786e" : "#807b73", palette.sheet),
        3,
      );
      runContrast(
        "[" + p.key + " " + theme + "] avatar fallback",
        wcagContrast(palette.ink2, palette.whisper),
        4.5,
      );
      const silk = toRgb(mixOklabOnBackdrop(red, dark ? 64 : 58, dark ? palette.ink2 : "#264663"));
      const sheet = toRgb(palette.sheet),
        alpha = dark ? 0.78 : 0.72;
      const composite = { mode: "rgb" };
      for (const channel of ["r", "g", "b"])
        composite[channel] = silk[channel] * alpha + sheet[channel] * (1 - alpha);
      runContrast(`[${p.key} ${theme}] silk selected`, wcagContrast(composite, sheet), 3);
      runContrast(`[${p.key} ${theme}] silk pulse`, wcagContrast(red, sheet), 3);
    }
    const dDoneBg = mixOklabOnBackdrop("#2b665b", 12, dSheet);
    const dDoneBd = mixOklabOnBackdrop("#2b665b", 64, dSheet);
    const dWantBg = mixOklabOnBackdrop("#80603f", 8, dSheet);
    const dReadBg = mixOklabOnBackdrop("#b2342c", 11, dSheet);
    const dBubBg = mixOklabOnBackdrop("#b2342c", 12, dSheet);
    const dBubActBg = mixOklabOnBackdrop("#b2342c", 20, dSheet);
    const dDelBg = mixOklabOnBackdrop("#b2342c", 11, dSheet);
    const dInsBg = mixOklabOnBackdrop("#35786c", 11, dSheet);
    runContrast(`[${p.key} day sheet] mark-done text`, wcagContrast(p.day.ink1, dDoneBg), 4.5);
    runContrast(`[${p.key} day sheet] mark-done border`, wcagContrast(dDoneBd, dSheet), 3.0);
    runContrast(`[${p.key} day sheet] mark-want text`, wcagContrast(p.day.ink1, dWantBg), 4.5);
    runContrast(`[${p.key} day sheet] mark-want border`, wcagContrast("#807b73", dSheet), 3.0);
    runContrast(`[${p.key} day sheet] mark-reading text`, wcagContrast("#9e2a22", dReadBg), 4.5);
    runContrast(`[${p.key} day sheet] mark-reading border`, wcagContrast("#b2342c", dSheet), 3.0);
    runContrast(`[${p.key} day sheet] bubble-drop text`, wcagContrast("#9e2a22", dBubBg), 4.5);
    runContrast(
      `[${p.key} day sheet] bubble-drop-active text`,
      wcagContrast("#9e2a22", dBubActBg),
      4.5,
    );
    runContrast(`[${p.key} day sheet] diff-del text`, wcagContrast("#9e2a22", dDelBg), 4.5);
    runContrast(`[${p.key} day sheet] diff-ins text`, wcagContrast("#2b665b", dInsBg), 4.5);

    // Day editorial index panel tokens (`--bg-panel`, `--bg-panel-hover`, `--brand-accent` #9E262B)
    const dPanelBg = mixOklabOnBackdrop(p.day.whisper, 45, p.day.page);
    const dPanelHoverBg = mixOklabOnBackdrop(p.day.ink1, 4.5, p.day.whisper);
    runContrast(`[${p.key} day panel] ink-primary`, wcagContrast(p.day.ink1, dPanelBg), 13.0);
    runContrast(
      `[${p.key} day panel] ink-primary hover`,
      wcagContrast(p.day.ink1, dPanelHoverBg),
      12.0,
    );
    runContrast(`[${p.key} day panel] brand-accent`, wcagContrast("#9e262b", p.day.page), 3.0);

    // Day home right-rail recent comments & bulletin latest changelog tier (`v0.2.11`, S3-A unified paper)
    const dHomeCommentsBg = p.day.sheet;
    const dHomeCommentsHoverBg = p.day.whisper;
    const dBulletinLatestBg = mixOklabOnBackdrop("#b2342c", 5, p.day.sheet);
    runContrast(
      `[${p.key} day home-comments] ink-primary`,
      wcagContrast(p.day.ink1, dHomeCommentsBg),
      12.0,
    );
    runContrast(
      `[${p.key} day home-comments] ink-secondary`,
      wcagContrast(p.day.ink2, dHomeCommentsBg),
      4.5,
    );
    runContrast(
      `[${p.key} day home-comments] ink-muted`,
      wcagContrast(p.day.ink3, dHomeCommentsBg),
      4.5,
    );
    runContrast(
      `[${p.key} day home-comments hover] ink-secondary`,
      wcagContrast(p.day.ink2, dHomeCommentsHoverBg),
      4.5,
    );
    runContrast(
      `[${p.key} day home-comments hover] ink-muted`,
      wcagContrast(p.day.ink3, dHomeCommentsHoverBg),
      4.5,
    );
    runContrast(
      `[${p.key} day home-comments hover] accent-vermilion-ink`,
      wcagContrast("#9e2a22", dHomeCommentsHoverBg),
      4.5,
    );
    runContrast(
      `[${p.key} day bulletin-latest] ink-primary`,
      wcagContrast(p.day.ink1, dBulletinLatestBg),
      12.0,
    );
    runContrast(
      `[${p.key} day bulletin-latest] accent-vermilion-ink`,
      wcagContrast("#9e2a22", dBulletinLatestBg),
      4.5,
    );

    for (const [surfaceName, bg] of nightBgs) {
      runContrast(
        `[${p.key} night ${surfaceName}] ink-primary`,
        wcagContrast(p.night.ink1, bg),
        12.0,
      );
      runContrast(
        `[${p.key} night ${surfaceName}] ink-secondary`,
        wcagContrast(p.night.ink2, bg),
        7.5,
      );
      runContrast(`[${p.key} night ${surfaceName}] ink-muted`, wcagContrast(p.night.ink3, bg), 4.5);
      runContrast(
        `[${p.key} night ${surfaceName}] border-control`,
        wcagContrast("#847d72", bg),
        3.0,
      );

      for (const z of ZONE_ACCENTS.night) {
        runContrast(
          `[${p.key} night ${surfaceName}] ${z.zone}-display`,
          wcagContrast(z.display, bg),
          3.0,
        );
        runContrast(
          `[${p.key} night ${surfaceName}] ${z.zone}-text`,
          wcagContrast(z.text, bg),
          4.5,
        );
        const halo = mixOklabOnBackdrop(z.display, 8, bg);
        runContrast(
          `[${p.key} night ${surfaceName}] ${z.zone}-text over halo-accent(8%)`,
          wcagContrast(z.text, halo),
          4.5,
        );
        const sel = mixOklabOnBackdrop(z.display, 14, bg);
        runContrast(
          `[${p.key} night ${surfaceName}] ink1 over ${z.zone} sel-bg(14%)`,
          wcagContrast(p.night.ink1, sel),
          4.5,
        );
      }

      const haloInk = mixOklabOnBackdrop(p.night.ink1, 8, bg);
      runContrast(
        `[${p.key} night ${surfaceName}] ink2 over halo-ink(8%)`,
        wcagContrast(p.night.ink2, haloInk),
        4.5,
      );
      const hlBg = mixOklabOnBackdrop("#ddb052", 20, bg);
      runContrast(
        `[${p.key} night ${surfaceName}] ink1 over hl-bg(20%)`,
        wcagContrast(p.night.ink1, hlBg),
        4.5,
      );
    }

    // Night sheet semi-transparent state tokens (`02 §3.3`)
    const nSheet = p.night.sheet;
    const nDoneBg = mixOklabOnBackdrop("#65a89b", 18, nSheet);
    const nDoneBd = mixOklabOnBackdrop("#65a89b", 64, nSheet);
    const nWantBg = mixOklabOnBackdrop("#80603f", 12, nSheet);
    const nReadBg = mixOklabOnBackdrop("#cc6258", 16, nSheet);
    const nBubBg = mixOklabOnBackdrop("#cc6258", 18, nSheet);
    const nBubActBg = mixOklabOnBackdrop("#cc6258", 26, nSheet);
    const nDelBg = mixOklabOnBackdrop("#cc6258", 14, nSheet);
    const nInsBg = mixOklabOnBackdrop("#65a89b", 14, nSheet);
    runContrast(`[${p.key} night sheet] mark-done text`, wcagContrast(p.night.ink1, nDoneBg), 4.5);
    runContrast(`[${p.key} night sheet] mark-done border`, wcagContrast(nDoneBd, nSheet), 3.0);
    runContrast(`[${p.key} night sheet] mark-want text`, wcagContrast(p.night.ink1, nWantBg), 4.5);
    runContrast(`[${p.key} night sheet] mark-want border`, wcagContrast("#7e786e", nSheet), 3.0);
    runContrast(`[${p.key} night sheet] mark-reading text`, wcagContrast("#f09f95", nReadBg), 4.5);
    runContrast(`[${p.key} night sheet] mark-reading border`, wcagContrast("#cc6258", nSheet), 3.0);
    runContrast(`[${p.key} night sheet] bubble-drop text`, wcagContrast("#f09f95", nBubBg), 4.5);
    runContrast(
      `[${p.key} night sheet] bubble-drop-active text`,
      wcagContrast("#f09f95", nBubActBg),
      4.5,
    );
    runContrast(`[${p.key} night sheet] diff-del text`, wcagContrast("#f09f95", nDelBg), 4.5);
    runContrast(`[${p.key} night sheet] diff-ins text`, wcagContrast("#82c2b5", nInsBg), 4.5);

    // Night editorial index panel tokens (`--bg-panel`, `--bg-panel-hover`, `--brand-accent` #C4545A)
    const nPanelBg = mixOklabOnBackdrop(p.night.sheet, 42, p.night.page);
    const nPanelHoverBg = mixOklabOnBackdrop(p.night.ink1, 7, p.night.sheet);
    runContrast(`[${p.key} night panel] ink-primary`, wcagContrast(p.night.ink1, nPanelBg), 11.0);
    runContrast(
      `[${p.key} night panel] ink-primary hover`,
      wcagContrast(p.night.ink1, nPanelHoverBg),
      10.0,
    );
    runContrast(`[${p.key} night panel] brand-accent`, wcagContrast("#c4545a", p.night.page), 3.0);

    // Night home right-rail recent comments & bulletin latest changelog tier (`v0.2.11`, N1 unified paper)
    const nHomeCommentsBg = p.night.sheet;
    const nHomeCommentsHoverBg = p.night.whisper;
    const nBulletinLatestBg = mixOklabOnBackdrop("#cc6258", 10, p.night.sheet);
    runContrast(
      `[${p.key} night home-comments] ink-primary`,
      wcagContrast(p.night.ink1, nHomeCommentsBg),
      10.0,
    );
    runContrast(
      `[${p.key} night home-comments] ink-secondary`,
      wcagContrast(p.night.ink2, nHomeCommentsBg),
      4.5,
    );
    runContrast(
      `[${p.key} night home-comments] ink-muted`,
      wcagContrast(p.night.ink3, nHomeCommentsBg),
      4.5,
    );
    runContrast(
      `[${p.key} night home-comments hover] ink-secondary`,
      wcagContrast(p.night.ink2, nHomeCommentsHoverBg),
      4.5,
    );
    runContrast(
      `[${p.key} night home-comments hover] ink-muted`,
      wcagContrast(p.night.ink3, nHomeCommentsHoverBg),
      4.5,
    );
    runContrast(
      `[${p.key} night home-comments hover] accent-vermilion-ink`,
      wcagContrast("#f09f95", nHomeCommentsHoverBg),
      4.5,
    );
    runContrast(
      `[${p.key} night bulletin-latest] ink-primary`,
      wcagContrast(p.night.ink1, nBulletinLatestBg),
      10.0,
    );
    runContrast(
      `[${p.key} night bulletin-latest] accent-vermilion-ink`,
      wcagContrast("#f09f95", nBulletinLatestBg),
      4.5,
    );
  }

  // 3b. Dedicated reading-surface palettes (5 Day + 5 Night, scoped to `[data-reading-surface="true"]`)
  for (const [mode, palettes] of [
    ["day", READING_SURFACE_PAPERS.day],
    ["night", READING_SURFACE_PAPERS.night],
  ]) {
    const isNight = mode === "night";
    for (const rp of palettes) {
      for (const [surfaceName, bg] of [
        ["sheet", rp.sheet],
        ["whisper", rp.whisper],
      ]) {
        runContrast(
          `[reading ${mode} ${rp.key} ${surfaceName}] ink-primary`,
          wcagContrast(rp.ink1, bg),
          11.0,
        );
        runContrast(
          `[reading ${mode} ${rp.key} ${surfaceName}] ink-secondary`,
          wcagContrast(rp.ink2, bg),
          6.0,
        );
        runContrast(
          `[reading ${mode} ${rp.key} ${surfaceName}] ink-muted`,
          wcagContrast(rp.ink3, bg),
          4.5,
        );
        runContrast(
          `[reading ${mode} ${rp.key} ${surfaceName}] border-control`,
          wcagContrast(rp.borderControl, bg),
          3.0,
        );
        runContrast(
          `[reading ${mode} ${rp.key} ${surfaceName}] red-text`,
          wcagContrast(rp.redText, bg),
          4.5,
        );
        runContrast(
          `[reading ${mode} ${rp.key} ${surfaceName}] red-display`,
          wcagContrast(rp.redDisplay, bg),
          isNight ? 3.0 : 4.5,
        );
        runContrast(
          `[reading ${mode} ${rp.key} ${surfaceName}] indigo-text`,
          wcagContrast(rp.indigoText, bg),
          4.5,
        );
        runContrast(
          `[reading ${mode} ${rp.key} ${surfaceName}] salon-text`,
          wcagContrast(rp.salonText, bg),
          4.5,
        );
      }
      const bubBg = mixOklabOnBackdrop(rp.redDisplay, isNight ? 18 : 12, rp.sheet);
      const bubActBg = mixOklabOnBackdrop(rp.redDisplay, isNight ? 26 : 20, rp.sheet);
      const hlBg = mixOklabOnBackdrop(isNight ? "#ddb052" : "#8c6200", isNight ? 20 : 18, rp.sheet);
      const selBg = mixOklabOnBackdrop(rp.redDisplay, 14, rp.sheet);
      runContrast(
        `[reading ${mode} ${rp.key}] bubble-drop text`,
        wcagContrast(rp.redText, bubBg),
        4.5,
      );
      runContrast(
        `[reading ${mode} ${rp.key}] bubble-drop-active text`,
        wcagContrast(rp.redText, bubActBg),
        4.5,
      );
      runContrast(`[reading ${mode} ${rp.key}] hl-bg text`, wcagContrast(rp.ink1, hlBg), 4.5);
      runContrast(`[reading ${mode} ${rp.key}] sel-bg text`, wcagContrast(rp.ink1, selBg), 4.5);
    }
  }

  // 4. Full-source Layer 0 static scan across `apps/web/src/**`
  const sourceFiles = await listSourceFiles(srcRoot);
  for (const filePath of sourceFiles) {
    const rel = relative(webRoot, filePath).replaceAll("\\", "/");
    const isCss = rel.endsWith(".css");
    const raw = await readFile(filePath, "utf8");
    const clean = stripCommentsPreserveLines(raw, isCss);
    const lines = clean.split(/\r?\n/);

    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i] ?? "";
      const loc = `${rel}:${i + 1}`;

      if (/color-mix\(\s*in\s+oklch\b/i.test(line)) {
        issues.push(
          `[scan:oklch] ${loc} uses forbidden \`color-mix(in oklch, ...)\`; use \`in oklab\``,
        );
      }
      if (/font-weight\s*:\s*800\b|\bfont-extrabold\b|fontWeight\s*:\s*["']?800\b/.test(line)) {
        issues.push(`[scan:weight-800] ${loc} uses forbidden font-weight 800`);
      }
      if (
        rel !== "src/components/primitives/Icon.tsx" &&
        /from\s+["']lucide-react["']/.test(line)
      ) {
        issues.push(
          `[scan:lucide] ${loc} imports \`lucide-react\` directly; route through \`<Icon />\``,
        );
      }
      if (/\b768px\b/.test(line)) {
        issues.push(`[scan:768px] ${loc} contains forbidden isolated 768px breakpoint`);
      }
      if (/(?<![-\w])(?:max-)?md:(?!\s)/.test(line)) {
        issues.push(
          `[scan:md-prefix] ${loc} uses erased Tailwind \`md:\` / \`max-md:\` breakpoint prefix`,
        );
      }
      if (COLOR_EMOJI_RE.test(line)) {
        issues.push(`[scan:emoji] ${loc} contains forbidden system color Emoji character`);
      }
      if (/#(?:ece8df|e9e4d8|f2ede3|eee9dd)\b/i.test(line)) {
        issues.push(`[scan:legacy-washi] ${loc} uses abolished V5 yellowed washi background color`);
      }
      if (isCss && /!important\b/.test(line)) {
        issues.push(`[scan:important] ${loc} uses forbidden \`!important\``);
      }
      if (!isCss && /\brgba\s*\(/i.test(line)) {
        issues.push(
          `[scan:raw-rgba] ${loc} writes raw \`rgba(...)\` in component; centralize token in tokens.css`,
        );
      }

      // D75: `#9E3E37` strictly decorative hairline only (`tokens.css` `--accent-hair` or `zone-tokens.ts` `nightDecorativeHairline`),
      // plus server-side day-ground static OG PNG seal rendering (`src/server/seo/og*.ts`, 6.37:1 AAA on `#F9F8F5`).
      if (/#9e3e37\b/i.test(line)) {
        const allowedTokensDecl =
          rel === "src/styles/tokens.css" && /^\s*--accent-hair:\s*#9e3e37\s*;/i.test(line);
        const allowedZoneDecl =
          rel === "src/config/zone-tokens.ts" &&
          (/^\s*nightDecorativeHairline:\s*["']#9E3E37["'],?\s*$/.test(line) ||
            /^\s*const\s+NIGHT_DECORATIVE_KILN_HEX\s*=\s*["']#9E3E37["'];?\s*$/.test(line));
        const allowedStaticDayOgRenderer =
          rel === "src/server/seo/og.ts" || rel === "src/server/seo/og-render.ts";
        if (!allowedTokensDecl && !allowedZoneDecl && !allowedStaticDayOgRenderer) {
          issues.push(
            `[scan:kiln-9e3e37] ${loc} references decorative-only #9E3E37 outside tokens.css --accent-hair / zone-tokens.ts (D75)`,
          );
        }
      }

      // Also block `--accent-hair` from interactive borders / active states
      if (/--accent-hair\b/.test(line) && rel !== "src/styles/tokens.css") {
        const contextWindow = lines
          .slice(Math.max(0, i - 3), Math.min(lines.length, i + 4))
          .join(" ");
        if (INTERACTIVE_KILN_CONTEXT_RE.test(contextWindow)) {
          issues.push(
            `[scan:kiln-interactive] ${loc} uses decorative-only \`--accent-hair\` (#9E3E37) near interactive/active state (D75)`,
          );
        }
      }

      // Enforce 5-zone whitelist on `data-zone="..."`
      for (const match of line.matchAll(/data-zone\s*=\s*["']([^"']+)["']/g)) {
        const zone = match[1];
        if (zone && !REGISTERED_ZONES.has(zone)) {
          issues.push(`[scan:zone-whitelist] ${loc} uses unregistered data-zone="${zone}"`);
        }
      }
    }
  }

  if (issues.length > 0) {
    throw new Error(
      `V6 Layer 0 Contrast & Static Audit Failed (${issues.length} violations):\n  - ${issues.join("\n  - ")}`,
    );
  }

  return {
    papersVerified: V6_PAPERS.length,
    modesPerPaper: 2,
    surfacesPerMode: 3,
    contrastChecks,
    sourceFilesScanned: sourceFiles.length,
    registeredZones: REGISTERED_ZONES.size,
  };
}

if (import.meta.main) {
  const summary = await verifyTokensContrast();
  console.log("[verify-tokens-contrast] V6 0 violations:", JSON.stringify(summary));
}
