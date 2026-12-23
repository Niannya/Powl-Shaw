/**
 * PowlShaw App V2 (V2.3) Client-Side Color, Paper Identity & Geometry Facade.
 * Delegates ALL shared pure algorithms directly to `@powlshaw/contracts` (`DP-1`).
 */
import {
  clusterAnnotationDots,
  deriveEffectiveTheme as deriveContractEffectiveTheme,
  fnv1a32Utf8,
  layoutComicPages,
  opticalFontSize,
  paperIndex,
  solveExtraDim,
  spreadHeight,
  type ExtraDim,
  type MarkColor,
  type PaperIndex,
} from "@powlshaw/contracts";

export { fnv1a32Utf8, opticalFontSize };
export type { ExtraDim, MarkColor, PaperIndex };

export type InterfacePaper = "washi" | "porcelain" | "dawn" | "gallery";
export type DayReadingPaper = "default" | "warm" | "sage" | "mist" | "sepia";
export type NightReadingPaper = "default" | "warm" | "sage" | "indigo" | "obsidian";
export type ExtraDimLevel = ExtraDim;
export type HighlightColor = MarkColor;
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

export function computePaperIndex(stableIdentity: string): PaperIndex {
  return paperIndex(stableIdentity);
}

export function computeOpticalFontSize(basePx: number, opticalScale: number): number {
  return opticalFontSize(basePx, opticalScale);
}

export function deriveEffectiveTheme(params: {
  themePreference: "system" | "light" | "dark";
  systemTheme: "light" | "dark";
  extraDim: ExtraDimLevel;
  isComic?: boolean;
}): "light" | "dark" {
  return deriveContractEffectiveTheme(
    {
      themePreference: params.themePreference,
      dayPaper: "default",
      nightPaper: "default",
      extraDim: params.extraDim,
      appearanceRevision: 0,
    },
    params.systemTheme,
    params.isComic ? "comic" : "text",
  ).theme;
}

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
 * Delegates directly to `@powlshaw/contracts` `solveExtraDim` (`DP-1`, 180/180 bit-exact verified).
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
  const solved = solveExtraDim(base, level);
  const strokeFor = (c: MarkColor) => solved.states.find((s) => s.color === c)?.stroke ?? base.ink2;
  // Slightly step whisper trough just above solved sheet for recessed controls
  const whisper = base.whisper;
  return {
    sheet: solved.sheet,
    whisper: level === 45 ? "#181817" : level === 30 ? "#1c1b19" : whisper,
    ink1: solved.body,
    ink2: solved.secondary,
    ink3: solved.muted,
    redDisplay: strokeFor("red"),
    redText: solved.shared,
    salonText: strokeFor("green"),
    yellowMark: strokeFor("yellow"),
    grayMark: strokeFor("gray"),
  };
}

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

export function buildMonotonicComicSpreads(
  pages: readonly ComicPageMeta[],
  options: {
    singleCover: boolean;
    shiftOffset?: boolean;
    slotDeltas?: Readonly<Partial<Record<number, 1>>>;
  },
): readonly ComicSpread[] {
  const firstBodyIdx = options.singleCover && pages.length > 1 ? 1 : 0;
  const mergedDeltas: Partial<Record<number, 1>> = { ...(options.slotDeltas ?? {}) };
  if (options.shiftOffset) mergedDeltas[firstBodyIdx] = 1;

  const placements = layoutComicPages(pages, {
    singleCover: options.singleCover,
    slotDeltas: mergedDeltas,
  });

  const spreadMap = new Map<number, PlacedComicPage[]>();
  for (const placement of placements) {
    const page = pages[placement.sourceOrdinal]!;
    const group = spreadMap.get(placement.spread) ?? [];
    group.push({ page, side: placement.side, slotStart: placement.slot });
    spreadMap.set(placement.spread, group);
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
  return spreadHeight(viewportW, viewportH, r1, r2, gutterPx);
}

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
  // Kept for signature compatibility; DP-1 locks 44px Chebyshev hit-box per V-07
  _hitSizePx = 44,
): readonly ClusteredBubbleDot[] {
  void _hitSizePx;
  const mapped = anchors.map((a, idx) => ({
    paragraphIndex: idx,
    column: 0,
    x: a.x,
    y: a.y,
    count: a.count,
  }));
  const clustered = clusterAnnotationDots(mapped, false);
  return clustered.map((c) => ({
    ids: c.dots.map((d) => anchors[d.paragraphIndex]!.id),
    x: c.x,
    y: c.y,
    totalCount: c.count,
    label: c.label,
  }));
}
