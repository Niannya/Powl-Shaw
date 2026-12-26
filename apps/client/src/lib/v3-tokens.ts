/// <reference types="vite/client" />

import { preinit } from "react-dom";
import {
  deriveEffectiveTheme as deriveContractEffectiveTheme,
  fnv1a32Utf8,
  opticalFontSize,
  paperIndex,
  solveExtraDim,
  type ExtraDim,
  type MarkColor,
  type PaperIndex,
} from "@powlshaw/contracts";

export { fnv1a32Utf8, opticalFontSize };
export type { ExtraDim, MarkColor, PaperIndex };

export type InterfacePaper = "washi" | "porcelain" | "dawn" | "gallery";
export type DayReadingPaper = "default" | "warm" | "sage" | "mist" | "sepia";
export type NightReadingPaper = "default" | "warm" | "sage" | "indigo" | "obsidian";
export type ThemePreference = "system" | "light" | "dark";
export type ExtraDimLevel = ExtraDim;
export type HighlightColor = MarkColor;
export type HighlightStyle = "fill" | "line" | "wave";
export type PageTurnMode = "cover" | "slide" | "none" | "scroll";
export type WritingDirection = "horizontal" | "vertical-rl";

export interface InterfacePaperSpec {
  readonly key: InterfacePaper;
  readonly dayLabel: string;
  readonly nightLabel: string;
  readonly day: {
    readonly page: string;
    readonly sheet: string;
    readonly whisper: string;
    readonly ink: string;
  };
  readonly night: {
    readonly page: string;
    readonly sheet: string;
    readonly whisper: string;
    readonly ink: string;
  };
}

export const INTERFACE_PAPERS: readonly InterfacePaperSpec[] = [
  {
    key: "washi",
    dayLabel: "暖白",
    nightLabel: "暖灰",
    day: { page: "#f7f6f3", sheet: "#fbfaf7", whisper: "#efede7", ink: "#1b1a18" },
    night: { page: "#121315", sheet: "#191b1e", whisper: "#222428", ink: "#eceae4" },
  },
  {
    key: "porcelain",
    dayLabel: "浅米",
    nightLabel: "深灰",
    day: { page: "#f4f4f2", sheet: "#fdfdfb", whisper: "#f0f0ed", ink: "#1b1b19" },
    night: { page: "#141517", sheet: "#202125", whisper: "#25272b", ink: "#e9e8e4" },
  },
  {
    key: "dawn",
    dayLabel: "冷白",
    nightLabel: "冷灰",
    day: { page: "#f2f4f4", sheet: "#fbfdfd", whisper: "#edf1f1", ink: "#191c1d" },
    night: { page: "#10151a", sheet: "#1b2229", whisper: "#202932", ink: "#e6ebef" },
  },
  {
    key: "gallery",
    dayLabel: "纯白",
    nightLabel: "纯黑",
    day: { page: "#f6f6f5", sheet: "#ffffff", whisper: "#eff0ee", ink: "#1a1a1a" },
    night: { page: "#0b0b0c", sheet: "#1d1d21", whisper: "#28282e", ink: "#e9e9eb" },
  },
];

export const SHELL_SURFACE_RAILS: Readonly<{
  readonly day: string;
  readonly night: Readonly<Record<InterfacePaper, string>>;
}> = {
  day: "#f3f1ec",
  night: {
    washi: "#0e0f11",
    porcelain: "#101113",
    dawn: "#0d1116",
    gallery: "#101012",
  },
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
    whisper: "#f2f0e9",
    ink1: "#1b1a18",
    ink2: "#504d47",
    ink3: "#6b675f",
    borderControl: "#7d7870",
    redDisplay: "#b2342c",
    redText: "#9e2a22",
    salonText: "#2b665b",
    yellowMark: "#8c6200",
  },
  {
    key: "warm",
    label: "米白",
    sheet: "#faf5ea",
    whisper: "#f1e9da",
    ink1: "#221e17",
    ink2: "#51483b",
    ink3: "#6b5f51",
    borderControl: "#796f60",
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
    ink3: "#5c6b61",
    borderControl: "#6d7e74",
    redDisplay: "#ad322a",
    redText: "#992820",
    salonText: "#255b51",
    yellowMark: "#8c6200",
  },
  {
    key: "mist",
    label: "浅灰",
    sheet: "#f1f2f3",
    whisper: "#e6e8ea",
    ink1: "#1c1e1e",
    ink2: "#4c5050",
    ink3: "#626767",
    borderControl: "#737878",
    redDisplay: "#ad322a",
    redText: "#992820",
    salonText: "#255b51",
    yellowMark: "#8c6200",
  },
  {
    key: "sepia",
    label: "暖黄",
    sheet: "#f5eee0",
    whisper: "#ebe1cd",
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
    sheet: "#191b1e",
    whisper: "#222428",
    ink1: "#eceae4",
    ink2: "#c2c0ba",
    ink3: "#9b9a96",
    borderControl: "#8d8d94",
    redDisplay: "#cc6258",
    redText: "#f09f95",
    salonText: "#82c2b5",
    yellowMark: "#ddb052",
  },
  {
    key: "warm",
    label: "暖黑",
    sheet: "#211e1a",
    whisper: "#292622",
    ink1: "#e8e2d9",
    ink2: "#bbb4a9",
    ink3: "#9b9388",
    borderControl: "#8c8478",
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
    ink1: "#e0e8e2",
    ink2: "#b1bdb4",
    ink3: "#929f96",
    borderControl: "#7e8c82",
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
    ink1: "#e1e6eb",
    ink2: "#b3bcc5",
    ink3: "#969fa9",
    borderControl: "#828d99",
    redDisplay: "#cc645a",
    redText: "#f0a096",
    salonText: "#84c5b8",
    yellowMark: "#ddb052",
  },
  {
    key: "obsidian",
    label: "纯黑",
    sheet: "#151618",
    whisper: "#212226",
    ink1: "#e4e4e6",
    ink2: "#adaeb4",
    ink3: "#96979e",
    borderControl: "#81828a",
    redDisplay: "#ca6258",
    redText: "#eea096",
    salonText: "#7fc0b3",
    yellowMark: "#ddb052",
  },
];

export interface ReadingFontPreset {
  readonly key: string;
  readonly label: string;
  readonly sample: string;
  readonly opticalScale: number;
  readonly cssFamily: string;
  readonly source: "bundled" | "system" | "custom";
}

// React shares one stylesheet link per URL, including during repeated renders.
// Readers can resolve a saved font before the typography drawer ever mounts.
export function ensureOptionalReadingFontsLoaded() {
  if (typeof document === "undefined") return;
  const href = import.meta.env?.DEV ? "/fonts-optional.css" : "./fonts-optional.css";
  preinit(href, { as: "style" });
}

export const READING_FONT_PRESETS: readonly ReadingFontPreset[] = [
  {
    key: "default",
    label: "思源宋体",
    sample: "微风拂过素纸，行间留白如晨光。",
    opticalScale: 1.0,
    cssFamily: "var(--font-body-serif)",
    source: "bundled",
  },
  {
    key: "genryumin",
    label: "源流明体",
    sample: "微风拂过素纸，行间留白如晨光。",
    opticalScale: 1.02,
    cssFamily:
      '"PS-CJK-Punct-Display", "Newsreader", "GenRyuMin", "Source Han Serif SC", Georgia, serif',
    source: "bundled",
  },
  {
    key: "fangsong",
    label: "朱雀仿宋",
    sample: "微风拂过素纸，行间留白如晨光。",
    opticalScale: 1.05,
    get cssFamily() {
      ensureOptionalReadingFontsLoaded();
      return '"PS-CJK-Punct-Fangsong", "Newsreader", "Zhuque Fangsong", "STFangsong", "FangSong", serif';
    },
    source: "bundled",
  },
  {
    key: "wenkai",
    label: "霞鹜文楷",
    sample: "微风拂过素纸，行间留白如晨光。",
    opticalScale: 1.03,
    get cssFamily() {
      ensureOptionalReadingFontsLoaded();
      return '"PS-CJK-Punct-Wenkai", "LXGW WenKai", "Kaiti SC", "STKaiti", serif';
    },
    source: "bundled",
  },
  {
    key: "system_sans",
    label: "系统黑体",
    sample: "微风拂过素纸，行间留白如晨光。",
    opticalScale: 0.97,
    cssFamily: "var(--font-ui)",
    source: "system",
  },
  {
    key: "system_serif",
    label: "系统宋体",
    sample: "微风拂过素纸，行间留白如晨光。",
    opticalScale: 1.0,
    cssFamily: '"Songti SC", "STSong", "SimSun", "Noto Serif CJK SC", Georgia, serif',
    source: "system",
  },
];

export const HIGHLIGHT_SWATCHES: readonly {
  readonly color: HighlightColor;
  readonly label: string;
  readonly dayHex: string;
  readonly nightHex: string;
}[] = [
  { color: "red", label: "朱砂", dayHex: "#b2342c", nightHex: "#cc6258" },
  { color: "green", label: "青瓷", dayHex: "#2b665b", nightHex: "#82c2b5" },
  { color: "yellow", label: "琥珀", dayHex: "#8c6200", nightHex: "#ddb052" },
  { color: "gray", label: "烟灰", dayHex: "#53504a", nightHex: "#b8b1a5" },
];

export const HIGHLIGHT_STYLES: readonly {
  readonly style: HighlightStyle;
  readonly label: string;
}[] = [
  { style: "fill", label: "底色" },
  { style: "line", label: "直线" },
  { style: "wave", label: "波浪" },
];

export function computePaperIndex(stableIdentity: string): PaperIndex {
  return paperIndex(stableIdentity);
}

export function resolveShellSurfaceHex(paper: InterfacePaper, isDark: boolean): string {
  const spec = INTERFACE_PAPERS.find((item) => item.key === paper) ?? INTERFACE_PAPERS[0]!;
  return isDark ? spec.night.page : spec.day.page;
}

export function resolveRailSurfaceHex(paper: InterfacePaper, isDark: boolean): string {
  return isDark ? SHELL_SURFACE_RAILS.night[paper] : SHELL_SURFACE_RAILS.day;
}

const DEFAULT_DAY_PAPER = "default";
const DEFAULT_NIGHT_PAPER = "obsidian";

interface ThemeInput {
  readonly themePreference: ThemePreference;
  readonly systemTheme: "light" | "dark";
  readonly extraDim: ExtraDimLevel;
  readonly isComic?: boolean;
}

function resolveAppearance(
  params: ThemeInput,
  dayPaper: DayReadingPaper = DEFAULT_DAY_PAPER,
  nightPaper: NightReadingPaper = DEFAULT_NIGHT_PAPER,
) {
  return deriveContractEffectiveTheme(
    {
      themePreference: params.themePreference,
      dayPaper,
      nightPaper,
      extraDim: params.extraDim,
      appearanceRevision: 0,
    },
    params.systemTheme,
    params.isComic ? "comic" : "text",
  );
}

export function deriveEffectiveTheme(params: ThemeInput): "light" | "dark" {
  return resolveAppearance(params).theme;
}

interface ReadingPalette extends ReadingPaperSpec {
  readonly theme: "light" | "dark";
  readonly extraDim: ExtraDimLevel;
  readonly greenMark: string;
  readonly grayMark: string;
}

// Only the five built-in night papers and three nonzero levels reach the solver.
const dimmedPalettes = new Map<string, ReadingPalette>();

export function resolveReadingPaperPalette(params: {
  readonly isDark: boolean;
  readonly dayPaper: DayReadingPaper;
  readonly nightPaper: NightReadingPaper;
  readonly extraDim: ExtraDimLevel;
}): ReadingPalette {
  const preferred = params.isDark ? "dark" : "light";
  const { theme, paper, extraDim } = resolveAppearance(
    { themePreference: preferred, systemTheme: preferred, extraDim: params.extraDim },
    params.dayPaper,
    params.nightPaper,
  );
  const papers = theme === "dark" ? NIGHT_READING_PAPERS : DAY_READING_PAPERS;
  const fallback = theme === "dark" ? DEFAULT_NIGHT_PAPER : DEFAULT_DAY_PAPER;
  const base = papers.find((p) => p.key === paper) ?? papers.find((p) => p.key === fallback)!;
  if (extraDim === 0) {
    return { ...base, theme, extraDim, greenMark: base.salonText, grayMark: base.ink2 };
  }

  const key = `${base.key}:${extraDim}`;
  const cached = dimmedPalettes.get(key);
  if (cached) return cached;
  const solved = solveExtraDim(base, extraDim);
  const strokeFor = (c: MarkColor) => solved.states.find((s) => s.color === c)!.stroke;
  // The body constraint (5.2:1 across all solved fills) also leaves room for
  // the lighter whisper surface. The stroke constraint alone is only 3.15:1.
  const salonText = solveExtraDim({ ...base, ink1: base.salonText }, extraDim).body;
  const palette = {
    ...base,
    theme,
    extraDim,
    sheet: solved.sheet,
    whisper: extraDim === 45 ? "#181817" : extraDim === 30 ? "#1c1b19" : base.whisper,
    ink1: solved.body,
    ink2: solved.secondary,
    ink3: solved.muted,
    redDisplay: strokeFor("red"),
    redText: solved.shared,
    salonText,
    greenMark: strokeFor("green"),
    yellowMark: strokeFor("yellow"),
    grayMark: strokeFor("gray"),
  };
  dimmedPalettes.set(key, palette);
  return palette;
}

export function getReadingSurfaceCssVars(palette: ReadingPalette): Record<string, string> {
  const dark = palette.theme === "dark";
  return {
    "--bg-page": palette.sheet,
    "--bg-sheet": palette.sheet,
    "--bg-whisper": palette.whisper,
    "--ink-primary": palette.ink1,
    "--ink-secondary": palette.ink2,
    "--ink-muted": palette.ink3,
    "--border-control": palette.borderControl,
    "--accent-vermilion": palette.redDisplay,
    "--accent-vermilion-ink": palette.redText,
    "--zone-salon-ink": palette.salonText,
    "--ps-mark-red": palette.redDisplay,
    "--ps-mark-green": palette.greenMark,
    "--ps-mark-yellow": palette.yellowMark,
    "--ps-mark-gray": palette.grayMark,
    // Bind all four hues here, even when the shell follows a different OS theme.
    "--ps-fill-red": dark ? palette.redDisplay : "#dc5b4a",
    "--ps-fill-green": dark ? palette.greenMark : "#4fa58f",
    "--ps-fill-yellow": dark ? palette.yellowMark : "#eaa91c",
    "--ps-fill-gray": dark ? palette.grayMark : "#8a8375",
    // solveExtraDim verifies strokes and text on fills up to 14%.
    "--ps-fill-strength": palette.extraDim > 0 ? "14%" : dark ? "24%" : "36%",
  };
}
