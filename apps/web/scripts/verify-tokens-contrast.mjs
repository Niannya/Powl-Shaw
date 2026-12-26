import { readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import postcss from "postcss";
import culori from "culori/require";
import {
  DAY_READING_PAPERS,
  HIGHLIGHT_SWATCHES,
  INTERFACE_PAPERS,
  NIGHT_READING_PAPERS,
  getReadingSurfaceCssVars,
  resolveRailSurfaceHex,
  resolveReadingPaperPalette,
} from "../../client/src/lib/v3-tokens.ts";

// Use Culori's single-file bundle to keep CLI startup cheap on Windows.
const { converter, formatHex, wcagContrast } = culori;
const toRgb = converter("rgb");
const toOklab = converter("oklab");

const REGISTERED_ZONES = new Set(["core", "prologue", "salon", "wander", "works"]);

const V6_PAPERS = [
  {
    key: "washi",
    day: {
      page: "#f7f6f3",
      sheet: "#fefdfb",
      whisper: "#f2efe8",
      ink1: "#1b1a18",
      ink2: "#504d47",
      ink3: "#6a665e",
    },
    night: {
      page: "#161412",
      sheet: "#221f1c",
      whisper: "#292521",
      ink1: "#ebe6de",
      ink2: "#c2bbb0",
      ink3: "#9e968a",
    },
  },
  {
    key: "porcelain",
    day: {
      page: "#f4f4f2",
      sheet: "#fdfdfb",
      whisper: "#f0f0ed",
      ink1: "#1b1b19",
      ink2: "#4f4e4a",
      ink3: "#686660",
    },
    night: {
      page: "#141517",
      sheet: "#202125",
      whisper: "#25272b",
      ink1: "#e9e8e4",
      ink2: "#bfbdb8",
      ink3: "#9c9a95",
    },
  },
  {
    key: "dawn",
    day: {
      page: "#f2f4f4",
      sheet: "#fbfdfd",
      whisper: "#edf1f1",
      ink1: "#191c1d",
      ink2: "#4b5255",
      ink3: "#61696c",
    },
    night: {
      page: "#10151a",
      sheet: "#1b2229",
      whisper: "#202932",
      ink1: "#e6ebef",
      ink2: "#bcc6cd",
      ink3: "#98a4ad",
    },
  },
  {
    key: "gallery",
    day: {
      page: "#f6f6f5",
      sheet: "#ffffff",
      whisper: "#eff0ee",
      ink1: "#1a1a1a",
      ink2: "#505050",
      ink3: "#686868",
    },
    night: {
      page: "#0b0b0c",
      sheet: "#1d1d21",
      whisper: "#28282e",
      ink1: "#e9e9eb",
      ink2: "#c0c0c4",
      ink3: "#9d9da2",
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
      whisper: "#21211f",
      ink1: "#dbd7cf",
      ink2: "#aaa59c",
      ink3: "#928d84",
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

// Compare actual scoped declarations with the locked palettes. A changed CSS
// mix or a different system-theme fallback must not pass on fixture values alone.
function readRules(css, issues) {
  const rules = new Map();
  postcss.parse(css).walkRules((rule) => {
    const selector = rule.selector.replace(/\s+/g, " ");
    if (!selector.startsWith(":root")) return;
    const declarations = rules.get(selector) ?? {};
    rule.walkDecls(/^--/, ({ prop, value }) => {
      declarations[prop] = value.replace(/\s+/g, " ").toLowerCase();
    });
    rules.set(selector, declarations);
  });
  for (const [selector, values] of rules) {
    if (
      !selector.startsWith(':root[data-theme="dark"]') &&
      !selector.startsWith(':root[data-theme="light"] [data-reading-') &&
      !selector.startsWith(':root[data-theme="light"][data-reading-')
    )
      continue;
    const fallback = selector.replace('[data-theme="dark"]', ':not([data-theme="light"])');
    const osSelector =
      fallback === selector
        ? selector.replace('[data-theme="light"]', ':not([data-theme="dark"])')
        : fallback;
    if (!isDeepStrictEqual(values, rules.get(osSelector))) {
      issues.push("[tokens.css] system theme differs from " + selector);
    }
  }
  return rules;
}

function checkPalette(tokens, palette, label, issues) {
  const expected = {
    "--bg-page": palette.page,
    "--bg-sheet": palette.sheet,
    "--bg-whisper": palette.whisper,
    "--ink-primary": palette.ink1,
    "--ink-secondary": palette.ink2,
    "--ink-muted": palette.ink3,
    "--border-control": palette.borderControl,
    "--accent-vermilion": palette.redDisplay,
    "--accent-vermilion-ink": palette.redText,
    "--accent-indigo-ink": palette.indigoText,
    "--zone-salon-ink": palette.salonText,
  };
  for (const [name, value] of Object.entries(expected)) {
    if (value && tokens[name] !== value)
      issues.push(`[tokens.css] ${label} ${name} expected ${value}, got ${tokens[name]}`);
  }
}

// Resolve the two-colour OKLab surface recipes used by the gate. Compositing
// translucent strokes over their canvas is a separate sRGB operation.
function surface(tokens, name, base) {
  const value = tokens[name]?.replace(/var\((--[\w-]+)\)/g, (_, key) => tokens[key]);
  if (value?.trim().toLowerCase() === "transparent" && base) return base;
  if (/^#[\da-f]{6}$/.test(value)) return value;
  const mix = value?.match(/^color-mix\(in oklab, (#[\da-f]{6}) ([\d.]+)%, (#[\da-f]{6})\)$/);
  if (!mix) throw new Error("Unsupported colour for " + name + ": " + value);
  return mixOklabOnBackdrop(mix[1], Number(mix[2]), mix[3]);
}

function alphaOver(fg, alpha, bg) {
  const front = toRgb(fg),
    back = toRgb(bg);
  const composite = { mode: "rgb" };
  for (const channel of ["r", "g", "b"])
    composite[channel] = front[channel] * alpha + back[channel] * (1 - alpha);
  return composite;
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

// V2.3 §8.2. Count rendered roles only, never the solver's trial colours.
function mobileCategory(name, expectedGroups, issues) {
  const minima = {};
  let groups = 0;
  let assertions = 0;
  return {
    group(label, roles) {
      groups++;
      for (const [role, [fg, bg, threshold]] of Object.entries(roles)) {
        const ratio = wcagContrast(fg, bg);
        assertions++;
        minima[role] = Math.min(minima[role] ?? Infinity, ratio);
        if (!(ratio >= threshold)) {
          issues.push(
            `[mobile:${name}] ${label} ${role} ${fg} on ${bg}: ${ratio.toFixed(5)}:1 < ${threshold}:1`,
          );
        }
      }
    },
    summary() {
      if (groups !== expectedGroups)
        issues.push(`[mobile:${name}] expected ${expectedGroups} groups, got ${groups}`);
      return { name, groups, assertions, minima };
    },
  };
}

function checkMobileInterface(audit, tokens, label, dark) {
  const sheet = tokens["--bg-sheet"];
  const primary = tokens["--ink-primary"];
  const secondary = tokens["--ink-secondary"];
  const muted = tokens["--ink-muted"];
  const red = tokens["--accent-vermilion"];
  const redInk = tokens["--accent-vermilion-ink"];
  const covers = [
    sheet,
    tokens["--bg-whisper"],
    mixOklabOnBackdrop(tokens["--zone-salon-accent"], dark ? 7 : 4.5, sheet),
    mixOklabOnBackdrop(tokens["--palette-shiqing"], dark ? 7 : 4.5, sheet),
    mixOklabOnBackdrop(tokens["--palette-tuorong"], dark ? 7 : 5, sheet),
  ];
  for (const [index, bg] of covers.entries()) {
    const id = `${label} paperIndex=${index}`;
    audit.cover.group(id, {
      title: [primary, bg, 7],
      author: [secondary, bg, 4.5],
      badge: [muted, bg, 4.5],
    });
    // 22% is the height of the obi, independent of its wash strength.
    const obi = mixOklabOnBackdrop(primary, dark ? 4 : 2.5, bg);
    audit.obi.group(id, {
      secondary: [secondary, obi, 4.5],
      muted: [muted, obi, 4.5],
      progress: [red, obi, 3],
      diamond: [redInk, obi, 4.5],
    });
  }
  const tiers = [
    [dark ? 12 : 8, tokens["--border-control"]],
    [dark ? 20 : 15, red],
    [dark ? 28 : 22, redInk],
  ];
  for (const [index, [percent, border]] of tiers.entries()) {
    const wash = mixOklabOnBackdrop(red, percent, sheet);
    audit.calendar.group(`${label} tier=${index + 1}`, {
      date: [primary, wash, 7],
      outer: [border, sheet, 3],
      [`innerTier${index + 1}`]: [border, wash, 3],
    });
  }
}

const markStates = (stroke, sheet) => [
  sheet,
  mixOklabOnBackdrop(stroke, 10, sheet),
  mixOklabOnBackdrop(stroke, 14, sheet),
];
const dottedLine = (ink, bg) => formatHex(alphaOver(ink, 0.8, bg));

function checkMobileReading(audit, paper, label, dark, issues) {
  const marks = {
    red: paper.redDisplay,
    green: paper.salonText,
    yellow: dark ? "#ddb052" : "#8c6200",
    gray: paper.ink2,
  };
  const { sheet } = paper;
  audit.running.group(label, {
    muted: [mixOklabOnBackdrop(paper.ink3, 96, sheet), sheet, 4.5],
    secondary: [mixOklabOnBackdrop(paper.ink2, 96, sheet), sheet, 4.5],
  });
  for (const [color, stroke] of Object.entries(marks)) {
    for (const bg of markStates(stroke, sheet)) {
      audit.reading.group(`${label} ${color}`, {
        body: [paper.ink1, bg, 9],
        secondary: [paper.ink2, bg, 5.6],
        stroke: [stroke, bg, 3.5],
        dotted: [dottedLine(paper.redText, bg), bg, 3.5],
      });
    }
  }
  if (!dark) return;
  for (const [level, beta] of [
    [15, 25],
    [30, 50],
    [45, 72],
  ]) {
    const bg = mixOklabOnBackdrop("#0d0d0c", beta, sheet);
    const id = `${label} dim=${level}%`;
    const { r, g, b } = toRgb(bg);
    const floor = Math.round(255 * Math.min(r, g, b));
    audit.minChannel = Math.min(audit.minChannel, floor);
    if (floor < 14) issues.push(`[mobile:dim] ${id} ${bg} channel below 14`);
    audit.paletteChecks++;
    checkDimPalette(audit, id, paper, marks, bg, level, issues);
  }
}

function checkDimPalette(audit, label, paper, marks, sheet, level, issues) {
  // Descend from the nominal percentage so the first feasible 8-bit colour
  // maximizes q even when rounding produces adjacent identical colours.
  function solve(original, feasible) {
    for (let q = level; q >= 0; q--) {
      const candidate = mixOklabOnBackdrop(sheet, q, original);
      if (feasible(candidate)) return candidate;
    }
    issues.push(`[mobile:dim] ${label} no feasible dimming for ${original}`);
    return original;
  }

  // Each stroke determines its own fills. All other roles share a single
  // foreground across every fill, including the independently dimmed gray.
  const states = Object.entries(marks).flatMap(([color, original]) => {
    const stroke = solve(original, (candidate) =>
      markStates(candidate, sheet).every((bg) => wcagContrast(candidate, bg) >= 3.15),
    );
    return markStates(stroke, sheet).map((bg) => ({ color, stroke, bg }));
  });
  const text = (original, threshold, minLightness = 0) =>
    solve(
      original,
      (candidate) =>
        toOklab(candidate).l >= minLightness &&
        states.every(({ bg }) => wcagContrast(candidate, bg) >= threshold),
    );
  const body = text(paper.ink1, 5.2);
  const muted = text(paper.ink3, 4.55);
  const secondary = text(paper.ink2, 4.55, toOklab(muted).l);
  if (toOklab(secondary).l < toOklab(muted).l)
    issues.push(`[mobile:dim] ${label} secondary darker than muted`);
  audit.paletteChecks++;
  const shared = solve(paper.redText, (candidate) =>
    states.every(({ bg }) => wcagContrast(dottedLine(candidate, bg), bg) >= 4.24),
  );
  for (const { color, stroke, bg } of states) {
    audit.dim.group(`${label} ${color}`, {
      body: [body, bg, 5.2],
      secondary: [secondary, bg, 4.55],
      muted: [muted, bg, 4.55],
      stroke: [stroke, bg, 3.15],
      dotted: [dottedLine(shared, bg), bg, 4.24],
    });
  }
}

// Bound open files and memory while preserving the scan's diagnostic order.
async function* readSources(files, preloaded) {
  const batchSize = 12;
  for (let i = 0; i < files.length; i += batchSize) {
    const batch = files.slice(i, i + batchSize);
    const sources = await Promise.all(
      batch.map((path) => preloaded?.get(path) ?? readFile(path, "utf8")),
    );
    for (const [index, path] of batch.entries()) yield [path, sources[index]];
  }
}

async function auditMobileSources(root, issues, prefix, preloaded) {
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  const rules = [
    ["small-caps", /\bfont-?variant-?caps["']?\s*:\s*["']?(?:all-)?small-caps\b/i],
    ["grain", /--washi-grain-image\b(?!\s*:)/],
    ["weight-800", /\bfont-?weight["']?\s*:\s*["']?800\b|\bfont-(?:extrabold|\[800\])/i],
    ["768px", /\b768px\b/i],
    ["md-prefix", /(?<![-\w])(?:max-)?md:(?!\s)/],
    ["important", /!\s*important\b/i],
    ["oklch", /color-mix\(\s*in\s+oklch\b/i],
    ["lucide", /\b(?:from|import|require)\s*(?:\(\s*)?["']lucide-react(?:["']|\/)/],
  ];
  const files = [];
  for (const entry of entries) {
    if (!entry.isFile() || !/\.(?:[cm]?[jt]sx?|s?css|less|html?|vue|svelte)$/i.test(entry.name))
      continue;
    files.push(join(entry.parentPath, entry.name));
  }
  for await (const [path, raw] of readSources(files, preloaded)) {
    const rel = relative(root, path).replaceAll("\\", "/");
    const source = stripCommentsPreserveLines(raw, rel.endsWith(".css"));
    const iconPrimitive =
      rel === "components/primitives/Icon.tsx" ||
      (rel === "components/primitives/index.tsx" &&
        /\bexport\s+(?:function|const)\s+Icon\b/.test(source));
    for (const [name, pattern] of rules) {
      if (name === "lucide" && iconPrimitive) continue;
      const match = pattern.exec(source);
      if (match) {
        const line = source.slice(0, match.index).split("\n").length;
        issues.push("[mobile:" + name + "] " + prefix + rel + ":" + line);
      }
    }
  }
  if (!files.length) issues.push("[scan] No source files in " + root);
  return files.length;
}

// V3 inherits the web palette, then overrides the rail and calendar in CSS.
// The reader sets its own inline properties, including the solved dim colors.
function readClientRules(css) {
  const rules = new Map();
  postcss.parse(css).walkRules((rule) => {
    for (const selector of rule.selectors) {
      const values = rules.get(selector) ?? {};
      rule.walkDecls(({ prop, value }) => {
        values[prop] = value.replace(/\s+/g, " ");
      });
      rules.set(selector, values);
    }
  });
  return rules;
}

function auditV3Contrast({ shellCss, readerCss, editorialCss }, web, issues) {
  const shell = readClientRules(shellCss);
  const reader = readClientRules(readerCss);
  const editorial = readClientRules(editorialCss);
  let assertions = 0;
  let readingPalettes = 0;
  const check = (label, color, bg, min = 4.5) => {
    if (![color, bg].every((value) => /^#[\da-f]{6}$/i.test(value))) {
      throw new Error("[v3] Missing or invalid color for " + label + ": " + color + " on " + bg);
    }
    const ratio = wcagContrast(color, bg);
    assertions++;
    if (ratio < min)
      issues.push(`[v3] ${label}: ${ratio.toFixed(3)}:1 < ${min}:1 (${color} on ${bg})`);
  };
  function checkSurface(label, tokens, bg) {
    for (const role of [
      "--ink-primary",
      "--ink-secondary",
      "--ink-muted",
      "--zone-salon-ink",
      "--accent-vermilion-ink",
    ]) {
      check(label + " " + role, tokens[role], bg);
    }
    check(label + " --border-control", tokens["--border-control"], bg, 3);
  }
  function requireKeys(label, keys, expected) {
    if (!isDeepStrictEqual(keys.sort(), expected.sort())) {
      throw new Error("[v3] Incomplete " + label + " matrix: " + keys.join(", "));
    }
  }
  requireKeys(
    "interface",
    INTERFACE_PAPERS.map((p) => p.key),
    ["washi", "porcelain", "dawn", "gallery"],
  );
  requireKeys(
    "day",
    DAY_READING_PAPERS.map((p) => p.key),
    ["default", "warm", "sage", "mist", "sepia"],
  );
  requireKeys(
    "night",
    NIGHT_READING_PAPERS.map((p) => p.key),
    ["default", "warm", "sage", "indigo", "obsidian"],
  );
  requireKeys(
    "marks",
    HIGHLIGHT_SWATCHES.map((s) => s.color),
    ["red", "green", "yellow", "gray"],
  );

  const darkRoot = ':root[data-theme="dark"]';
  for (const paper of INTERFACE_PAPERS) {
    const selector = `[data-paper="${paper.key}"]`;
    const day = { ...web.get(":root"), ...web.get(":root" + selector), ...shell.get(":root") };
    const night = {
      ...day,
      ...web.get(darkRoot),
      ...web.get(darkRoot + selector),
      ...shell.get(darkRoot),
      ...shell.get(darkRoot + selector),
    };
    for (const [mode, tokens] of [
      ["day", day],
      ["night", night],
    ]) {
      const label = paper.key + " " + mode;
      const palette = paper[mode];
      for (const name of ["page", "sheet", "whisper"]) {
        check(label + " native " + name, palette.ink, palette[name]);
        checkSurface(label + " " + name, tokens, tokens["--bg-" + name]);
      }
      check(
        label + " native rail",
        palette.ink,
        resolveRailSurfaceHex(paper.key, mode === "night"),
      );
      checkSurface(label + " rail", tokens, tokens["--ps-surface-rail"]);
      for (const tier of [1, 2, 3]) {
        check(
          label + " calendar " + tier,
          tokens["--ink-primary"],
          surface(tokens, "--ps-cal-tier" + tier),
        );
      }
      const background = (selector, base = tokens["--bg-page"]) =>
        surface({ ...tokens, background: editorial.get(selector)?.background }, "background", base);
      checkSurface(label + " Library", tokens, background(".ps-library-surface"));
      check(
        label + " Library stripe",
        tokens["--accent-vermilion"],
        background(".ps-library-entry"),
        3,
      );
      const salonPreview = background(".ps-salon-entry[data-preview]");
      check(label + " Salon stripe", tokens["--zone-salon-accent"], salonPreview, 3);
      check(
        label + " Salon tag",
        tokens["--zone-salon-ink"],
        background(".ps-salon-tag", salonPreview),
      );
      for (const name of ["canvas", "cite", "reply"]) {
        const bg = surface(tokens, "--surface-salon-" + name);
        check(label + " Salon " + name, tokens["--zone-salon-ink"], bg);
        check(label + " Salon " + name + " control", tokens["--border-control"], bg, 3);
      }
    }
  }

  const fill = reader.get('.reader-mark[data-style="fill"]')?.["--fill"];
  if (fill !== "color-mix(in oklab, var(--mark-hue) var(--ps-fill-strength), var(--bg-sheet))") {
    issues.push("[v3] Unexpected reader highlight mix: " + fill);
  }
  for (const { color } of HIGHLIGHT_SWATCHES) {
    const rule = reader.get(`.reader-mark[data-color="${color}"]`);
    const stroke = `var(--ps-mark-${color})`;
    if (
      rule?.["--mark-stroke"] !== stroke ||
      rule["--mark-hue"] !== `var(--ps-fill-${color}, ${stroke})`
    ) {
      issues.push("[v3] Missing reader mark binding for " + color);
    }
  }
  for (const isDark of [false, true]) {
    const papers = isDark ? NIGHT_READING_PAPERS : DAY_READING_PAPERS;
    const strength = isDark ? 24 : 36;
    for (const { key } of papers) {
      for (const extraDim of isDark ? [0, 15, 30, 45] : [0]) {
        const label = `${isDark ? "night" : "day"} ${key} dim=${extraDim}%`;
        const palette = resolveReadingPaperPalette({
          isDark,
          dayPaper: isDark ? "default" : key,
          nightPaper: isDark ? key : "obsidian",
          extraDim,
        });
        if (
          palette.key !== key ||
          palette.extraDim !== extraDim ||
          palette.theme !== (isDark ? "dark" : "light")
        ) {
          issues.push("[v3] Incorrect resolved reading palette for " + label);
        }
        const tokens = getReadingSurfaceCssVars(palette);
        const sheet = tokens["--bg-sheet"];
        checkSurface(label + " sheet", tokens, sheet);
        checkSurface(label + " whisper", tokens, tokens["--bg-whisper"]);
        readingPalettes++;
        const actual = tokens["--ps-fill-strength"];
        if (actual !== strength + "%" && !(extraDim && actual === "14%")) {
          throw new Error("[v3] Unexpected fill strength for " + label + ": " + actual);
        }
        for (const { color } of HIGHLIGHT_SWATCHES) {
          const stroke = tokens["--ps-mark-" + color];
          check(label + " " + color + " stroke", stroke, sheet, 3);
          // Check the rendered fill and retain the full 24% stress case for
          // every dim tier, even when the runtime reduces the mix to 14%.
          for (const pct of new Set([parseFloat(actual), strength])) {
            const bg = mixOklabOnBackdrop(tokens["--ps-fill-" + color], pct, sheet);
            check(`${label} ${color} ${pct}% fill`, tokens["--ink-primary"], bg);
          }
        }
      }
    }
  }
  return { assertions, readingPalettes };
}

export async function verifyTokensContrast() {
  const webRoot = fileURLToPath(new URL("..", import.meta.url));
  const srcRoot = join(webRoot, "src");
  const clientRoot = join(webRoot, "../client/src");
  // Structural checks and static scans must see the same source text.
  const preloaded = new Map();
  async function preload(path) {
    const source = await readFile(path, "utf8");
    preloaded.set(path, source);
    return source;
  }
  const [tokensCss, zoneTokensTs, shellCss, readerCss, editorialCss] = await Promise.all([
    preload(join(srcRoot, "styles/tokens.css")),
    preload(join(srcRoot, "config/zone-tokens.ts")),
    preload(join(clientRoot, "styles/v3-tokens.css")),
    preload(join(clientRoot, "reader/reader.css")),
    preload(join(clientRoot, "features/powlshaw/powlshaw-editorial.css")),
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

  const rules = readRules(tokensCss, issues);
  const mobile = {
    reading: mobileCategory("reading", 120, issues),
    cover: mobileCategory("cover", 40, issues),
    obi: mobileCategory("obi", 40, issues),
    calendar: mobileCategory("calendar", 24, issues),
    dim: mobileCategory("extra-dim", 180, issues),
    running: mobileCategory("header/footer", 10, issues),
    minChannel: Infinity,
    paletteChecks: 0,
  };
  const darkRoot = ':root[data-theme="dark"]';
  const checkMarks = (tokens, label) => {
    if (!tokens["--border-mark-done"]?.includes(" 80%,"))
      issues.push(label + " expected 80% done border");
    for (const state of ["done", "reading", "want"]) {
      const border = surface(tokens, "--border-mark-" + state);
      const fill = surface(tokens, "--surface-mark-" + state);
      runContrast(label + " " + state + " border on fill", wcagContrast(border, fill), 3);
      const text =
        state === "reading"
          ? "--accent-vermilion-ink"
          : state === "done"
            ? "--ink-primary"
            : "--ink-secondary";
      runContrast(label + " " + state + " text on fill", wcagContrast(tokens[text], fill), 4.5);
    }
  };
  const checkPanel = (tokens, label) => {
    const surfaces = ["--bg-panel", "--bg-panel-hover"];
    const distinct = new Set([
      tokens["--bg-sheet"],
      tokens["--bg-whisper"],
      ...surfaces.map((name) => surface(tokens, name)),
    ]);
    if (distinct.size !== 4) issues.push(label + " dark surfaces collide");
    for (const name of surfaces) {
      const bg = surface(tokens, name);
      for (const ink of [
        "--ink-primary",
        "--ink-secondary",
        "--ink-muted",
        "--accent-vermilion-ink",
        "--zone-salon-ink",
        "--accent-indigo-ink",
        "--border-control",
        "--accent-vermilion",
      ]) {
        runContrast(
          label + " " + name + " " + ink,
          wcagContrast(tokens[ink], bg),
          ink === "--border-control" || ink === "--accent-vermilion" ? 3 : 4.5,
        );
      }
    }
  };

  for (const p of V6_PAPERS) {
    const paperSelector = p.key === "washi" ? "" : `[data-paper="${p.key}"]`;
    const day = { ...rules.get(":root"), ...rules.get(":root" + paperSelector) };
    const night = { ...day, ...rules.get(darkRoot), ...rules.get(darkRoot + paperSelector) };
    const control = p.key === "gallery" ? "#8d8d94" : "#847d72";
    const dim = p.key === "gallery" ? 68 : 56;
    if (night["--bg-backdrop"] !== `color-mix(in oklab, #000000 ${dim}%, transparent)`) {
      issues.push("[tokens.css] " + p.key + " dark backdrop must dim with black");
    }
    if (
      p.key === "gallery" &&
      (night["--bg-panel"] !== "#242429" || night["--bg-panel-hover"] !== "#303038")
    ) {
      issues.push("[tokens.css] Gallery DK2 panel mismatch");
    }
    if (day["--zone-salon-accent"] !== "#35786c" || night["--zone-salon-accent"] !== "#65a89b") {
      issues.push("[tokens.css] " + p.key + " salon accent mismatch");
    }
    checkPanel(night, p.key);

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
      const tokens = dark ? night : day;
      const label = p.key + " " + theme;
      checkMobileInterface(mobile, tokens, label, dark);
      checkPalette(
        tokens,
        {
          ...palette,
          borderControl: dark ? control : "#7d7870",
          redDisplay: red,
          redText: dark ? "#f09f95" : "#9e2a22",
        },
        label,
        issues,
      );
      checkMarks(tokens, label);
      for (const state of ["idle", "hover"]) {
        const stroke = tokens["--silk-thread-" + state].match(
          /^color-mix\(in oklab, var\((--[\w-]+)\) (\d+)%, transparent\)$/,
        );
        if (!stroke) throw new Error("Invalid silk thread " + state);
        runContrast(
          label + " silk " + state,
          wcagContrast(
            alphaOver(tokens[stroke[1]], Number(stroke[2]) / 100, palette.sheet),
            palette.sheet,
          ),
          3,
        );
      }
      runContrast(
        "[" + p.key + " " + theme + "] FOLIOS double rule",
        wcagContrast(dark ? "#65a89b" : "#35786c", palette.sheet),
        3,
      );
      runContrast(
        "[" + p.key + " " + theme + "] avatar focus ring",
        wcagContrast(dark ? control : "#7d7870", palette.sheet),
        3,
      );
      runContrast(
        "[" + p.key + " " + theme + "] avatar fallback",
        wcagContrast(palette.ink2, palette.whisper),
        4.5,
      );
      const silk = toRgb(mixOklabOnBackdrop(red, dark ? 64 : 58, dark ? palette.ink2 : "#264663"));
      const composite = alphaOver(silk, dark ? 0.78 : 0.72, palette.sheet);
      runContrast(label + " silk selected", wcagContrast(composite, palette.sheet), 3);
      runContrast(`[${p.key} ${theme}] silk pulse`, wcagContrast(red, palette.sheet), 3);
    }
    const dDoneBg = mixOklabOnBackdrop("#2b665b", 12, dSheet);
    const dDoneBd = mixOklabOnBackdrop("#2b665b", 80, dSheet);
    const dWantBg = mixOklabOnBackdrop("#80603f", 8, dSheet);
    const dReadBg = mixOklabOnBackdrop("#b2342c", 11, dSheet);
    const dBubBg = mixOklabOnBackdrop("#b2342c", 12, dSheet);
    const dBubActBg = mixOklabOnBackdrop("#b2342c", 20, dSheet);
    const dDelBg = mixOklabOnBackdrop("#b2342c", 11, dSheet);
    const dInsBg = mixOklabOnBackdrop("#35786c", 11, dSheet);
    runContrast(`[${p.key} day sheet] mark-done text`, wcagContrast(p.day.ink1, dDoneBg), 4.5);
    runContrast(`[${p.key} day sheet] mark-done border`, wcagContrast(dDoneBd, dSheet), 3.0);
    runContrast(`[${p.key} day sheet] mark-want text`, wcagContrast(p.day.ink1, dWantBg), 4.5);
    runContrast(`[${p.key} day sheet] mark-want border`, wcagContrast("#7d7870", dSheet), 3.0);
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

    // Day editorial index panel tokens (`--bg-panel`, `--bg-panel-hover`, `--brand-accent` #B2342C)
    const dPanelBg = surface(day, "--bg-panel");
    const dPanelHoverBg = surface(day, "--bg-panel-hover");
    runContrast(`[${p.key} day panel] ink-primary`, wcagContrast(p.day.ink1, dPanelBg), 13.0);
    runContrast(
      `[${p.key} day panel] ink-primary hover`,
      wcagContrast(p.day.ink1, dPanelHoverBg),
      12.0,
    );
    runContrast(`[${p.key} day panel] brand-accent`, wcagContrast("#b2342c", p.day.page), 3.0);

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
      runContrast(`[${p.key} night ${surfaceName}] border-control`, wcagContrast(control, bg), 3.0);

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
    const nDoneBd = mixOklabOnBackdrop("#65a89b", 80, nSheet);
    const nWantBg = mixOklabOnBackdrop("#80603f", 12, nSheet);
    const nReadBg = mixOklabOnBackdrop("#cc6258", 16, nSheet);
    const nBubBg = mixOklabOnBackdrop("#cc6258", 18, nSheet);
    const nBubActBg = mixOklabOnBackdrop("#cc6258", 26, nSheet);
    const nDelBg = mixOklabOnBackdrop("#cc6258", 14, nSheet);
    const nInsBg = mixOklabOnBackdrop("#65a89b", 14, nSheet);
    runContrast(`[${p.key} night sheet] mark-done text`, wcagContrast(p.night.ink1, nDoneBg), 4.5);
    runContrast(`[${p.key} night sheet] mark-done border`, wcagContrast(nDoneBd, nSheet), 3.0);
    runContrast(`[${p.key} night sheet] mark-want text`, wcagContrast(p.night.ink1, nWantBg), 4.5);
    runContrast(`[${p.key} night sheet] mark-want border`, wcagContrast(control, nSheet), 3.0);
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

    // Night editorial index panel tokens (`--bg-panel`, `--bg-panel-hover`, `--brand-accent` #CC6258)
    const nPanelBg = surface(night, "--bg-panel");
    const nPanelHoverBg = surface(night, "--bg-panel-hover");
    runContrast(`[${p.key} night panel] ink-primary`, wcagContrast(p.night.ink1, nPanelBg), 11.0);
    runContrast(
      `[${p.key} night panel] ink-primary hover`,
      wcagContrast(p.night.ink1, nPanelHoverBg),
      10.0,
    );
    runContrast(`[${p.key} night panel] brand-accent`, wcagContrast("#cc6258", p.night.page), 3.0);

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
      const root = isNight ? darkRoot : ':root[data-theme="light"]';
      const target = ' [data-reading-surface="true"]';
      const specific = root + "[data-reading-paper-" + mode + '="' + rp.key + '"]' + target;
      const tokens = { ...rules.get(root + target), ...rules.get(specific) };
      const label = "reading " + mode + " " + rp.key;
      checkPalette(tokens, rp, label, issues);
      checkMobileReading(mobile, rp, label, isNight, issues);
      checkMarks(tokens, label);
      if (isNight) checkPanel(tokens, label);
      runContrast(label + " chapter-end hover", wcagContrast(rp.sheet, rp.redText), 4.5);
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
  for await (const [filePath, raw] of readSources(sourceFiles, preloaded)) {
    const rel = relative(webRoot, filePath).replaceAll("\\", "/");
    const isCss = rel.endsWith(".css");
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
      // plus server-side day-ground static OG PNG seal rendering (`src/server/seo/og*.ts`, 6.37:1 AAA on `#F7F6F3`).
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
      if (line.includes("data-zone")) {
        for (const match of line.matchAll(/data-zone\s*=\s*["']([^"']+)["']/g)) {
          const zone = match[1];
          if (zone && !REGISTERED_ZONES.has(zone)) {
            issues.push(`[scan:zone-whitelist] ${loc} uses unregistered data-zone="${zone}"`);
          }
        }
      }
    }
  }

  const mobileFiles = await auditMobileSources(
    join(webRoot, "../mobile/src"),
    issues,
    "apps/mobile/src/",
  );
  const clientFiles = await auditMobileSources(clientRoot, issues, "apps/client/src/", preloaded);
  for (const p of V6_PAPERS) {
    for (const [mode, cfg, accent, pcts] of [
      ["day", p.day, "#b2342c", [8, 15, 24]],
      ["night", p.night, "#cc6258", [14, 24, 36]],
    ]) {
      for (const pct of pcts) {
        const calBg = mixOklabOnBackdrop(accent, pct, cfg.whisper);
        runContrast(`[v3:cal ${p.key} ${mode} ${pct}%] ink1`, wcagContrast(cfg.ink1, calBg), 4.5);
      }
    }
  }
  const categories = [mobile.reading, mobile.cover, mobile.obi, mobile.calendar, mobile.dim].map(
    (c) => c.summary(),
  );
  const mobileGroups = categories.reduce((sum, c) => sum + c.groups, 0);
  const matrixAssertions = categories.reduce((sum, c) => sum + c.assertions, 0);
  const running = mobile.running.summary();
  const totalContrast = contrastChecks + matrixAssertions + running.assertions;
  const legacyAssertions = totalContrast + mobile.paletteChecks;
  const v3 = auditV3Contrast({ shellCss, readerCss, editorialCss }, rules, issues);
  if (
    contrastChecks < 1118 ||
    mobileGroups !== 404 ||
    matrixAssertions !== 1732 ||
    running.assertions !== 20 ||
    mobile.paletteChecks !== 30 ||
    totalContrast < 2670 ||
    legacyAssertions < 2924
  ) {
    issues.push("[contrast] incomplete web or mobile coverage");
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
    webContrastChecks: contrastChecks,
    contrastChecks: totalContrast + v3.assertions,
    mobileGroups,
    matrixAssertions,
    categories: [...categories, running],
    minChannel: mobile.minChannel,
    paletteChecks: mobile.paletteChecks,
    legacyAssertions,
    v3,
    totalAssertions: legacyAssertions + v3.assertions,
    mobileFiles,
    clientFiles,
    sourceFilesScanned: sourceFiles.length,
    registeredZones: REGISTERED_ZONES.size,
  };
}

if (import.meta.main) {
  const { categories, ...summary } = await verifyTokensContrast();
  for (const { name, groups, assertions, minima } of categories) {
    const ratios = Object.entries(minima).map(([role, ratio]) => `${role}=${ratio.toFixed(3)}:1`);
    console.log(
      `[mobile] ${name} (${groups} groups, ${assertions} assertions) min ${ratios.join(" ")}`,
    );
  }
  console.log("[verify-tokens-contrast] V6 + V2.3 + V3 0 violations:", JSON.stringify(summary));
}
