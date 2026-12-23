/**
 * PowlShaw App V2 (V2.3) Client-Side Color, Paper Identity & Geometry Engine.
 * Bit-exact parity with `apps/web/scripts/verify-tokens-contrast.mjs` (404 mobile groups / 2,900 assertions).
 */

export type InterfacePaper = "washi" | "porcelain" | "dawn" | "gallery";
export type DayReadingPaper = "default" | "warm" | "sage" | "mist" | "sepia";
export type NightReadingPaper = "default" | "warm" | "sage" | "indigo" | "obsidian";
export type ExtraDimLevel = 0 | 15 | 30 | 45;
export type HighlightColor = "red" | "green" | "yellow" | "gray";
export type HighlightStyle = "fill" | "line" | "wave";
export type BookSourceKind =
  "local" | "personal_cloud" | "reading_book" | "site_work" | "site_anthology";

export const INTERFACE_PAPER_LABELS: Readonly<
  Record<InterfacePaper, { readonly day: string; readonly night: string }>
> = {
  washi: { day: "暖白", night: "暖灰" },
  porcelain: { day: "浅米", night: "深灰" },
  dawn: { day: "冷白", night: "冷灰" },
  gallery: { day: "纯白", night: "纯黑" },
};

export interface ReadingPaperSpec {
  readonly key: DayReadingPaper | NightReadingPaper;
  readonly label: string;
  readonly sheet: string;
  readonly whisper: string;
  readonly ink1: string;
  readonly ink2: string;
  readonly ink3: string;
  readonly borderControl: string;
  readonly redDisplay: string;
  readonly redText: string;
  readonly salonText: string;
  readonly yellowMark: string;
}

export const DAY_READING_PAPERS: readonly ReadingPaperSpec[] = [
  {
    key: "default",
    label: "纯白",
    sheet: "#ffffff",
    whisper: "#f4f2ec",
    ink1: "#1b1a18",
    ink2: "#53504a",
    ink3: "#716d65",
    borderControl: "#807b73",
    redDisplay: "#b2342c",
    redText: "#9e2a22",
    salonText: "#2b665b",
    yellowMark: "#8c6200",
  },
  {
    key: "warm",
    label: "米白",
    sheet: "#faf5ea",
    whisper: "#f2ebdc",
    ink1: "#221e17",
    ink2: "#52493d",
    ink3: "#6a6052",
    borderControl: "#7a7061",
    redDisplay: "#ad322a",
    redText: "#992820",
    salonText: "#275e54",
    yellowMark: "#8c6200",
  },
  {
    key: "sage",
    label: "浅绿",
    sheet: "#eff6f1",
    whisper: "#e4efe7",
    ink1: "#19231d",
    ink2: "#44534a",
    ink3: "#5b6c62",
    borderControl: "#6e7f75",
    redDisplay: "#ad322a",
    redText: "#992820",
    salonText: "#255b51",
    yellowMark: "#8c6200",
  },
  {
    key: "mist",
    label: "浅灰",
    sheet: "#f1f2f3",
    whisper: "#e7e9eb",
    ink1: "#1c1e1e",
    ink2: "#4c5050",
    ink3: "#636767",
    borderControl: "#747979",
    redDisplay: "#ad322a",
    redText: "#992820",
    salonText: "#255b51",
    yellowMark: "#8c6200",
  },
  {
    key: "sepia",
    label: "暖黄",
    sheet: "#f5eee0",
    whisper: "#ece2cf",
    ink1: "#272017",
    ink2: "#524536",
    ink3: "#665847",
    borderControl: "#766756",
    redDisplay: "#a52e26",
    redText: "#93241d",
    salonText: "#24574e",
    yellowMark: "#8c6200",
  },
];

export const NIGHT_READING_PAPERS: readonly ReadingPaperSpec[] = [
  {
    key: "default",
    label: "深灰",
    sheet: "#1c1a18",
    whisper: "#22201d",
    ink1: "#e4dfd6",
    ink2: "#b8b1a5",
    ink3: "#978f83",
    borderControl: "#7e786e",
    redDisplay: "#cc6258",
    redText: "#f09f95",
    salonText: "#82c2b5",
    yellowMark: "#ddb052",
  },
  {
    key: "warm",
    label: "暖黑",
    sheet: "#221e19",
    whisper: "#29241e",
    ink1: "#e4dbce",
    ink2: "#baaea0",
    ink3: "#9d9180",
    borderControl: "#877b6b",
    redDisplay: "#d1685e",
    redText: "#f2a49a",
    salonText: "#87c6b9",
    yellowMark: "#ddb052",
  },
  {
    key: "sage",
    label: "墨绿",
    sheet: "#1a211e",
    whisper: "#212a26",
    ink1: "#dce5df",
    ink2: "#aebcb3",
    ink3: "#90a095",
    borderControl: "#798a7f",
    redDisplay: "#cc645a",
    redText: "#f0a096",
    salonText: "#84c5b8",
    yellowMark: "#ddb052",
  },
  {
    key: "indigo",
    label: "深蓝",
    sheet: "#1d2024",
    whisper: "#24282e",
    ink1: "#dce2e8",
    ink2: "#b0b9c3",
    ink3: "#929da9",
    borderControl: "#7d8996",
    redDisplay: "#cc645a",
    redText: "#f0a096",
    salonText: "#84c5b8",
    yellowMark: "#ddb052",
  },
  {
    key: "obsidian",
    label: "纯黑",
    sheet: "#151514",
    whisper: "#21211f",
    ink1: "#dbd7cf",
    ink2: "#aaa59c",
    ink3: "#928d84",
    borderControl: "#77736a",
    redDisplay: "#ca6258",
    redText: "#eea096",
    salonText: "#7fc0b3",
    yellowMark: "#ddb052",
  },
];

export interface ReadingFontPreset {
  readonly key: string;
  readonly label: string;
  readonly opticalScale: number;
  readonly cssFamily: string;
  readonly source: "bundled" | "system";
}

export const MOBILE_READING_FONTS: readonly ReadingFontPreset[] = [
  {
    key: "default",
    label: "思源宋体",
    opticalScale: 1.0,
    cssFamily: "var(--font-body-serif)",
    source: "bundled",
  },
  {
    key: "genryumin",
    label: "源流明体",
    opticalScale: 1.02,
    cssFamily:
      '"PS-CJK-Punct-Display", "Newsreader", "GenRyuMin", "Source Han Serif SC", Georgia, serif',
    source: "bundled",
  },
  {
    key: "fangsong",
    label: "朱雀仿宋",
    opticalScale: 1.05,
    cssFamily:
      '"PS-CJK-Punct-Fangsong", "Newsreader", "Zhuque Fangsong", "STFangsong", "FangSong", serif',
    source: "bundled",
  },
  {
    key: "wenkai",
    label: "霞鹜文楷",
    opticalScale: 1.03,
    cssFamily: '"PS-CJK-Punct-Wenkai", "LXGW WenKai", "Kaiti SC", "STKaiti", serif',
    source: "bundled",
  },
  {
    key: "system_sans",
    label: "系统黑体",
    opticalScale: 0.97,
    cssFamily: "var(--font-ui)",
    source: "system",
  },
  {
    key: "system_serif",
    label: "系统宋体",
    opticalScale: 1.0,
    cssFamily: '"Songti SC", "STSong", "SimSun", "Noto Serif CJK SC", Georgia, serif',
    source: "system",
  },
];

/**
 * Cross-device deterministic FNV-1a 32-bit hash over UTF-8 bytes (`V-21`).
 */
export function fnv1a32Utf8(input: string): number {
  const bytes = new TextEncoder().encode(input);
  let hash = 0x811c9dc5;
  for (const byte of bytes) {
    hash ^= byte;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

export function computePaperIndex(stableIdentity: string): 0 | 1 | 2 | 3 | 4 {
  return (fnv1a32Utf8(stableIdentity) % 5) as 0 | 1 | 2 | 3 | 4;
}

export function computeOpticalFontSize(basePx: number, opticalScale: number): number {
  return Math.round(basePx * opticalScale * 10) / 10;
}

/**
 * Pure-function effective reading theme derivation (`V-13`).
 */
export function deriveEffectiveTheme(params: {
  themePreference: "system" | "light" | "dark";
  systemTheme: "light" | "dark";
  extraDim: ExtraDimLevel;
  isComic?: boolean;
}): "light" | "dark" {
  if (!params.isComic && params.extraDim > 0) {
    return "dark";
  }
  return params.themePreference === "system" ? params.systemTheme : params.themePreference;
}

/**
 * Exact 2D `(W, H)` responsive geometry predicates (`visual-system.md §1.2, §3.4`).
 */
export function isPushDrawerEligible(
  viewportW: number,
  emWidthPx: number,
  marginPx: number,
  drawerWidth = 400,
): boolean {
  const remainingR = viewportW - drawerWidth;
  return remainingR >= 18 * emWidthPx + 2 * marginPx;
}

export function isTwoColumnEligible(
  usableReadingW: number,
  emWidthPx: number,
  outerMarginPx: number,
  columnGapPx = 40,
): boolean {
  const perCol = (usableReadingW - 2 * outerMarginPx - columnGapPx) / 2;
  return perCol >= 18 * emWidthPx;
}

/* --------------------------------------------------------------------------
 * Minimal OKLab + WCAG 2.1 Solver for Role-Aware Extra-Dim (`V-13`)
 * Exact algorithmic parity with `apps/web/scripts/verify-tokens-contrast.mjs:486-515`.
 * -------------------------------------------------------------------------- */
interface Rgb {
  r: number;
  g: number;
  b: number;
}
interface Oklab {
  L: number;
  a: number;
  b: number;
}

function parseHex(hex: string): Rgb {
  const clean = hex.replace("#", "");
  return {
    r: parseInt(clean.slice(0, 2), 16) / 255,
    g: parseInt(clean.slice(2, 4), 16) / 255,
    b: parseInt(clean.slice(4, 6), 16) / 255,
  };
}

function toHex(rgb: Rgb): string {
  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v * 255)));
  return (
    "#" +
    [clamp(rgb.r), clamp(rgb.g), clamp(rgb.b)].map((n) => n.toString(16).padStart(2, "0")).join("")
  );
}

function srgbToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function linearToSrgb(c: number): number {
  const clamped = Math.max(0, Math.min(1, c));
  return clamped <= 0.0031308 ? 12.92 * clamped : 1.055 * clamped ** (1 / 2.4) - 0.055;
}

function rgbToOklab(rgb: Rgb): Oklab {
  const r = srgbToLinear(rgb.r);
  const g = srgbToLinear(rgb.g);
  const b = srgbToLinear(rgb.b);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return {
    L: 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    a: 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    b: 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  };
}

function oklabToRgb(lab: Oklab): Rgb {
  const l = (lab.L + 0.3963377774 * lab.a + 0.2158037573 * lab.b) ** 3;
  const m = (lab.L - 0.1055613458 * lab.a - 0.0638541728 * lab.b) ** 3;
  const s = (lab.L - 0.0894841775 * lab.a - 1.291485548 * lab.b) ** 3;
  return {
    r: linearToSrgb(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    g: linearToSrgb(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    b: linearToSrgb(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
  };
}

export function mixOklabHex(fgHex: string, ratioFg: number, bgHex: string): string {
  const fg = rgbToOklab(parseHex(fgHex));
  const bg = rgbToOklab(parseHex(bgHex));
  return toHex(
    oklabToRgb({
      L: fg.L * ratioFg + bg.L * (1 - ratioFg),
      a: fg.a * ratioFg + bg.a * (1 - ratioFg),
      b: fg.b * ratioFg + bg.b * (1 - ratioFg),
    }),
  );
}

function relativeLuminance(hex: string): number {
  const { r, g, b } = parseHex(hex);
  return 0.2126 * srgbToLinear(r) + 0.7152 * srgbToLinear(g) + 0.0722 * srgbToLinear(b);
}

export function contrastRatio(hexA: string, hexB: string): number {
  const l1 = relativeLuminance(hexA);
  const l2 = relativeLuminance(hexB);
  const [hi, lo] = l1 >= l2 ? [l1, l2] : [l2, l1];
  return (hi + 0.05) / (lo + 0.05);
}

function alphaOverHex(fgHex: string, alpha: number, bgHex: string): string {
  const fg = parseHex(fgHex);
  const bg = parseHex(bgHex);
  return toHex({
    r: fg.r * alpha + bg.r * (1 - alpha),
    g: fg.g * alpha + bg.g * (1 - alpha),
    b: fg.b * alpha + bg.b * (1 - alpha),
  });
}

const EXTRA_DIM_BETA: Record<Exclude<ExtraDimLevel, 0>, number> = {
  15: 0.25,
  30: 0.5,
  45: 0.72,
};

export interface ExtraDimSolvedPalette {
  readonly sheet: string;
  readonly whisper: string;
  readonly ink1: string;
  readonly ink2: string;
  readonly ink3: string;
  readonly redDisplay: string;
  readonly redText: string;
  readonly salonText: string;
  readonly yellowMark: string;
  readonly grayMark: string;
}

/**
 * Deterministic role-aware OKLab extra-dim solver (`visual-system.md §2.2`).
 * Exact parity with `verify-tokens-contrast.mjs:486-515`:
 * solves `muted` BEFORE `secondary` and constrains `oklab(secondary).L >= oklab(muted).L`.
 */
export function solveExtraDimPalette(
  nightPaperKey: NightReadingPaper,
  level: ExtraDimLevel,
): ExtraDimSolvedPalette {
  const base =
    NIGHT_READING_PAPERS.find((p) => p.key === nightPaperKey) ?? NIGHT_READING_PAPERS[0]!;
  if (level === 0) {
    return {
      sheet: base.sheet,
      whisper: base.whisper,
      ink1: base.ink1,
      ink2: base.ink2,
      ink3: base.ink3,
      redDisplay: base.redDisplay,
      redText: base.redText,
      salonText: base.salonText,
      yellowMark: base.yellowMark,
      grayMark: base.ink2,
    };
  }

  const beta = EXTRA_DIM_BETA[level];
  const sheet = mixOklabHex("#0d0d0c", beta, base.sheet);
  const whisper = mixOklabHex("#0d0d0c", beta * 0.85, base.whisper);

  const solve = (original: string, feasible: (candidate: string) => boolean): string => {
    for (let q = level; q >= 0; q -= 1) {
      const candidate = mixOklabHex(sheet, q / 100, original);
      if (feasible(candidate)) return candidate;
    }
    return original;
  };

  const markStates = (stroke: string): readonly string[] => [
    sheet,
    mixOklabHex(stroke, 0.1, sheet),
    mixOklabHex(stroke, 0.14, sheet),
  ];

  const solveMark = (original: string): string =>
    solve(original, (candidate) =>
      markStates(candidate).every((bg) => contrastRatio(candidate, bg) >= 3.15),
    );

  const redDisplay = solveMark(base.redDisplay);
  const salonText = solveMark(base.salonText);
  const yellowMark = solveMark(base.yellowMark);
  const grayMark = solveMark(base.ink2);

  const allBgs = [redDisplay, salonText, yellowMark, grayMark].flatMap((m) => markStates(m));

  const solveText = (original: string, threshold: number, minOklabL = 0): string =>
    solve(
      original,
      (candidate) =>
        rgbToOklab(parseHex(candidate)).L >= minOklabL &&
        allBgs.every((bg) => contrastRatio(candidate, bg) >= threshold),
    );

  const ink1 = solveText(base.ink1, 5.2);
  const ink3 = solveText(base.ink3, 4.55);
  const mutedL = rgbToOklab(parseHex(ink3)).L;
  const ink2 = solveText(base.ink2, 4.55, mutedL);
  const redText = solve(base.redText, (candidate) =>
    allBgs.every((bg) => contrastRatio(alphaOverHex(candidate, 0.8, bg), bg) >= 4.24),
  );

  return {
    sheet,
    whisper,
    ink1,
    ink2,
    ink3,
    redDisplay,
    redText,
    salonText,
    yellowMark,
    grayMark,
  };
}

/**
 * Monotonic comic half-page slot layout (`V-08 / §6.6`).
 * Supports sparse `slotDeltas` (manual shift events applied at the selected page boundary AFTER cover handling)
 * and preserves each page's physical side (`left | right | full`).
 */
export interface ComicPageMeta {
  readonly ordinal: number;
  readonly width: number;
  readonly height: number;
  readonly label: string;
}

export interface PlacedComicPage {
  readonly page: ComicPageMeta;
  readonly side: "left" | "right" | "full";
  readonly slotStart: number;
}

export interface ComicSpread {
  readonly index: number;
  readonly isSingle: boolean;
  readonly pages: readonly PlacedComicPage[];
}

export function isWideComicPage(width: number, height: number): boolean {
  return 20 * width > 23 * height;
}

export function buildMonotonicComicSpreads(
  pages: readonly ComicPageMeta[],
  options: {
    singleCover: boolean;
    shiftOffset?: boolean;
    slotDeltas?: Readonly<Record<number, number>>;
  },
): readonly ComicSpread[] {
  const spreadMap = new Map<number, PlacedComicPage[]>();
  let s = 0;

  // When shiftOffset is enabled without explicit sparse deltas, apply a +1 virtual slot at the first body page boundary
  const firstBodyOrdinal =
    options.singleCover && pages.length > 1 ? pages[1]!.ordinal : (pages[0]?.ordinal ?? 0);

  for (let i = 0; i < pages.length; i += 1) {
    const page = pages[i]!;
    const explicitDelta = options.slotDeltas?.[page.ordinal] ?? 0;
    const autoShiftDelta = options.shiftOffset && page.ordinal === firstBodyOrdinal ? 1 : 0;
    const totalDelta = Math.max(0, explicitDelta + autoShiftDelta);
    if (totalDelta > 0) {
      s += totalDelta;
    }

    const solo = (i === 0 && options.singleCover) || isWideComicPage(page.width, page.height);
    if (solo) {
      if (s % 2 === 1) s += 1;
      const spreadIdx = Math.floor(s / 2);
      spreadMap.set(spreadIdx, [{ page, side: "full", slotStart: s }]);
      s += 2;
    } else {
      const spreadIdx = Math.floor(s / 2);
      const side: "left" | "right" = s % 2 === 0 ? "left" : "right";
      const list = spreadMap.get(spreadIdx) ?? [];
      list.push({ page, side, slotStart: s });
      spreadMap.set(spreadIdx, list);
      s += 1;
    }
  }

  return [...spreadMap.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([index, group]) => ({
      index,
      isSingle: group.length === 1 && group[0]!.side === "full",
      pages: group,
    }));
}

export function computeSharedSpreadHeight(
  viewportW: number,
  viewportH: number,
  gutterPx: 0 | 2,
  p1: ComicPageMeta,
  p2?: ComicPageMeta,
): number {
  const r1 = p1.width / Math.max(1, p1.height);
  if (!p2) {
    return Math.floor(Math.min(viewportH, viewportW / r1));
  }
  const r2 = p2.width / Math.max(1, p2.height);
  return Math.floor(Math.min(viewportH, (viewportW - gutterPx) / (r1 + r2)));
}

/**
 * Chebyshev axis-aligned hit-rect collision clustering (`max(|dx|, |dy|) < 44`, `V-07 / §6.4`)
 * with mandatory second-pass post-placement verification.
 */
export interface BubbleDotAnchor {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly count: number;
}

export interface ClusteredBubbleDot {
  readonly ids: readonly string[];
  readonly x: number;
  readonly y: number;
  readonly totalCount: number;
  readonly label: string;
}

export function clusterChebyshevDots(
  anchors: readonly BubbleDotAnchor[],
  hitSizePx = 44,
): readonly ClusteredBubbleDot[] {
  const mergePass = (items: readonly ClusteredBubbleDot[]): ClusteredBubbleDot[] => {
    const out: ClusteredBubbleDot[] = [];
    for (const item of items) {
      const prev = out[out.length - 1];
      if (prev && Math.max(Math.abs(item.x - prev.x), Math.abs(item.y - prev.y)) < hitSizePx) {
        const totalCount = prev.totalCount + item.totalCount;
        out[out.length - 1] = {
          ids: [...prev.ids, ...item.ids],
          x: Math.round((prev.x + item.x) / 2),
          y: Math.round((prev.y + item.y) / 2),
          totalCount,
          label: totalCount > 99 ? "99+" : String(totalCount),
        };
      } else {
        out.push(item);
      }
    }
    return out;
  };

  let clusters: ClusteredBubbleDot[] = anchors.map((a) => ({
    ids: [a.id],
    x: a.x,
    y: a.y,
    totalCount: a.count,
    label: a.count > 99 ? "99+" : String(a.count),
  }));

  // First scan-line pass + mandatory second-pass collision verification
  for (let pass = 0; pass < 4; pass += 1) {
    const next = mergePass(clusters);
    if (next.length === clusters.length) break;
    clusters = next;
  }
  return clusters;
}
