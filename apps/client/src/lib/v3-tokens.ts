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
    day: { page: "#f7f6f3", sheet: "#fefdfb", whisper: "#f2efe8", ink: "#1b1a18" },
    night: { page: "#161412", sheet: "#221f1c", whisper: "#292521", ink: "#ebe6de" },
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
    washi: "#12110f",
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
  readonly sample: string;
  readonly opticalScale: number;
  readonly cssFamily: string;
  readonly source: "bundled" | "system" | "custom";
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
    cssFamily:
      '"PS-CJK-Punct-Fangsong", "Newsreader", "Zhuque Fangsong", "STFangsong", "FangSong", serif',
    source: "bundled",
  },
  {
    key: "wenkai",
    label: "霞鹜文楷",
    sample: "微风拂过素纸，行间留白如晨光。",
    opticalScale: 1.03,
    cssFamily: '"PS-CJK-Punct-Wenkai", "LXGW WenKai", "Kaiti SC", "STKaiti", serif',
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

export function resolveReadingPaperPalette(params: {
  readonly isDark: boolean;
  readonly dayPaper: DayReadingPaper;
  readonly nightPaper: NightReadingPaper;
  readonly extraDim: ExtraDimLevel;
}): ReadingPaperSpec & { readonly grayMark: string } {
  if (!params.isDark) {
    const day = DAY_READING_PAPERS.find((p) => p.key === params.dayPaper) ?? DAY_READING_PAPERS[0]!;
    return { ...day, grayMark: day.ink2 };
  }
  const night =
    NIGHT_READING_PAPERS.find((p) => p.key === params.nightPaper) ?? NIGHT_READING_PAPERS[4]!;
  if (params.extraDim === 0) {
    return { ...night, grayMark: night.ink2 };
  }
  const solved = solveExtraDim(night, params.extraDim);
  const strokeFor = (c: MarkColor) =>
    solved.states.find((s) => s.color === c)?.stroke ?? night.ink2;
  return {
    ...night,
    sheet: solved.sheet,
    whisper:
      params.extraDim === 45 ? "#181817" : params.extraDim === 30 ? "#1c1b19" : night.whisper,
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

export function deriveEffectiveTheme(params: {
  readonly themePreference: ThemePreference;
  readonly systemTheme: "light" | "dark";
  readonly extraDim: ExtraDimLevel;
  readonly isComic?: boolean;
}): "light" | "dark" {
  return deriveContractEffectiveTheme(
    {
      themePreference: params.themePreference,
      dayPaper: "default",
      nightPaper: "obsidian",
      extraDim: params.extraDim,
      appearanceRevision: 0,
    },
    params.systemTheme,
    params.isComic ? "comic" : "text",
  ).theme;
}

export function getReadingSurfaceCssVars(
  palette: ReadingPaperSpec & { readonly grayMark: string },
): Record<string, string> {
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
    "--ps-mark-green": palette.salonText,
    "--ps-mark-yellow": palette.yellowMark,
    "--ps-mark-gray": palette.grayMark,
  };
}
