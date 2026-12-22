"use client";

import { useEffect, useState } from "react";
import {
  DEFAULT_PAPER_THEME,
  DEFAULT_READING_DAY_PAPER,
  DEFAULT_READING_FONT,
  DEFAULT_READING_LEADING,
  DEFAULT_READING_NIGHT_PAPER,
  PAPER_STORAGE_KEY,
  READING_DAY_PAPER_STORAGE_KEY,
  READING_FONT_STORAGE_KEY,
  READING_LEADING_STORAGE_KEY,
  READING_NIGHT_PAPER_STORAGE_KEY,
  THEME_STORAGE_KEY,
  type PaperTheme,
  type ReadingDayPaper,
  type ReadingFont,
  type ReadingLeading,
  type ReadingNightPaper,
} from "@powlshaw/contracts";
import type { SiteCopyCatalog } from "@powlshaw/contracts";
import {
  ensureCustomReadingFontLoaded,
  extractCustomFontId,
  isBuiltinReadingFont,
  isReadingFontValue,
  preserveReadingScrollPosition,
  setActiveCustomReadingFontVar,
} from "./reading-fonts";

export type PaperKey = PaperTheme;
export type ReadingDayPaperKey = ReadingDayPaper;
export type ReadingNightPaperKey = ReadingNightPaper;
export type ReadingLeadingKey = ReadingLeading;
export type ReadingFontKey = ReadingFont;
export type ThemeSetting = "system" | "light" | "dark";
export type EffectiveTheme = "light" | "dark";

export const READING_LEADING_OPTIONS: readonly {
  readonly key: ReadingLeadingKey;
  readonly ratio: string;
}[] = [
  { key: "compact", ratio: "1.68" },
  { key: "normal", ratio: "1.92" },
  { key: "relaxed", ratio: "2.16" },
];

export const APPEARANCE_EVENT = "ps-appearance-change";
export const APPEARANCE_UPDATED_AT_KEY = "ps-appearance-updated-at";

let readingFontApplySeq = 0;

export function readAppearanceUpdatedAt(): number {
  if (typeof window === "undefined") return 0;
  try {
    const raw = Number(window.localStorage.getItem(APPEARANCE_UPDATED_AT_KEY));
    return Number.isFinite(raw) && raw > 0 ? raw : 0;
  } catch {
    return 0;
  }
}

export function touchAppearanceUpdatedAt(timestamp = Date.now()): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(APPEARANCE_UPDATED_AT_KEY, String(Math.trunc(timestamp)));
  } catch {
    // Ignore storage restrictions
  }
}

export interface ReadingPaperOption<K extends string = string> {
  readonly key: K;
  readonly sheetHex: string;
  readonly inkHex: string;
  readonly lineHex: string;
}

export const READING_DAY_PAPER_OPTIONS: readonly ReadingPaperOption<ReadingDayPaperKey>[] = [
  { key: "default", sheetHex: "#FFFFFF", inkHex: "#1B1A18", lineHex: "#716D65" },
  { key: "warm", sheetHex: "#FAF5EA", inkHex: "#221E17", lineHex: "#6A6052" },
  { key: "sage", sheetHex: "#EFF6F1", inkHex: "#19231D", lineHex: "#5B6C62" },
  { key: "mist", sheetHex: "#F1F2F3", inkHex: "#1C1E1E", lineHex: "#636767" },
  { key: "sepia", sheetHex: "#F5EEE0", inkHex: "#272017", lineHex: "#665847" },
];

export const READING_NIGHT_PAPER_OPTIONS: readonly ReadingPaperOption<ReadingNightPaperKey>[] = [
  { key: "default", sheetHex: "#1C1A18", inkHex: "#E4DFD6", lineHex: "#978F83" },
  { key: "warm", sheetHex: "#221E19", inkHex: "#E4DBCE", lineHex: "#9D9180" },
  { key: "sage", sheetHex: "#1A211E", inkHex: "#DCE5DF", lineHex: "#90A095" },
  { key: "indigo", sheetHex: "#1D2024", inkHex: "#DCE2E8", lineHex: "#929DA9" },
  { key: "obsidian", sheetHex: "#151514", inkHex: "#D6D2CA", lineHex: "#8E8980" },
];

export type DarkPaperLabelKey =
  "paperWashiDark" | "paperPorcelainDark" | "paperDawnDark" | "paperGalleryDark";

export interface V6PaperOption {
  readonly key: PaperKey;
  readonly label: keyof SiteCopyCatalog["prologue"];
  readonly darkLabel: DarkPaperLabelKey;
  readonly dayHex: string;
  readonly nightHex: string;
}

export const V6_PAPERS: readonly V6PaperOption[] = [
  {
    key: "washi",
    label: "paperWashi",
    darkLabel: "paperWashiDark",
    dayHex: "#F9F8F5",
    nightHex: "#181511",
  },
  {
    key: "porcelain",
    label: "paperPorcelain",
    darkLabel: "paperPorcelainDark",
    dayHex: "#F6F6F4",
    nightHex: "#161718",
  },
  {
    key: "dawn",
    label: "paperDawn",
    darkLabel: "paperDawnDark",
    dayHex: "#F4F6F6",
    nightHex: "#11171B",
  },
  {
    key: "gallery",
    label: "paperGallery",
    darkLabel: "paperGalleryDark",
    dayHex: "#FAFAFA",
    nightHex: "#0E0E0E",
  },
];

export function isPaperKey(v: string | null): v is PaperKey {
  return v === "washi" || v === "porcelain" || v === "dawn" || v === "gallery";
}

export function isReadingDayPaperKey(v: string | null): v is ReadingDayPaperKey {
  return v === "default" || v === "warm" || v === "sage" || v === "mist" || v === "sepia";
}

export function isReadingNightPaperKey(v: string | null): v is ReadingNightPaperKey {
  return v === "default" || v === "warm" || v === "sage" || v === "indigo" || v === "obsidian";
}

export function isReadingLeadingKey(v: string | null): v is ReadingLeadingKey {
  return v === "compact" || v === "normal" || v === "relaxed";
}

export function isReadingFontKey(v: string | null): v is ReadingFontKey {
  return isReadingFontValue(v);
}

export function getOsPreferredTheme(): EffectiveTheme {
  if (typeof window === "undefined") return "light";
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

export function resolveEffectiveTheme(setting: ThemeSetting): EffectiveTheme {
  if (setting === "light" || setting === "dark") return setting;
  return getOsPreferredTheme();
}

export function readCurrentThemeSetting(): ThemeSetting {
  if (typeof document === "undefined") return "system";
  let storedTheme: string | null = null;
  try {
    storedTheme = window.localStorage.getItem(THEME_STORAGE_KEY);
  } catch {
    // Ignore storage restrictions
  }
  if (storedTheme === "light" || storedTheme === "dark") {
    return storedTheme;
  }
  const domTheme = document.documentElement.getAttribute("data-theme");
  if (domTheme === "light" || domTheme === "dark") {
    return domTheme;
  }
  return "system";
}

export function readCurrentEffectiveTheme(): EffectiveTheme {
  return resolveEffectiveTheme(readCurrentThemeSetting());
}

export function readCurrentPaper(): PaperKey {
  if (typeof document === "undefined") return DEFAULT_PAPER_THEME;
  const domPaper = document.documentElement.getAttribute("data-paper");
  if (isPaperKey(domPaper)) return domPaper;
  try {
    const storedPaper = window.localStorage.getItem(PAPER_STORAGE_KEY);
    if (isPaperKey(storedPaper)) return storedPaper;
  } catch {
    // Ignore storage restrictions
  }
  return DEFAULT_PAPER_THEME;
}

export function readCurrentReadingDayPaper(): ReadingDayPaperKey {
  if (typeof document === "undefined") return DEFAULT_READING_DAY_PAPER;
  const domPaper = document.documentElement.getAttribute("data-reading-paper-day");
  if (isReadingDayPaperKey(domPaper)) return domPaper;
  try {
    const stored = window.localStorage.getItem(READING_DAY_PAPER_STORAGE_KEY);
    if (isReadingDayPaperKey(stored)) return stored;
  } catch {
    // Ignore storage restrictions
  }
  return DEFAULT_READING_DAY_PAPER;
}

export function readCurrentReadingNightPaper(): ReadingNightPaperKey {
  if (typeof document === "undefined") return DEFAULT_READING_NIGHT_PAPER;
  const domPaper = document.documentElement.getAttribute("data-reading-paper-night");
  if (isReadingNightPaperKey(domPaper)) return domPaper;
  try {
    const stored = window.localStorage.getItem(READING_NIGHT_PAPER_STORAGE_KEY);
    if (isReadingNightPaperKey(stored)) return stored;
  } catch {
    // Ignore storage restrictions
  }
  return DEFAULT_READING_NIGHT_PAPER;
}

export function readCurrentReadingLeading(): ReadingLeadingKey {
  if (typeof document === "undefined") return DEFAULT_READING_LEADING;
  const domLeading = document.documentElement.getAttribute("data-reading-leading");
  if (isReadingLeadingKey(domLeading)) return domLeading;
  try {
    const stored = window.localStorage.getItem(READING_LEADING_STORAGE_KEY);
    if (isReadingLeadingKey(stored)) return stored;
  } catch {
    // Ignore storage restrictions
  }
  return DEFAULT_READING_LEADING;
}

export function readCurrentReadingFont(): ReadingFontKey {
  if (typeof document === "undefined") return DEFAULT_READING_FONT;
  try {
    const stored = window.localStorage.getItem(READING_FONT_STORAGE_KEY);
    if (isReadingFontKey(stored)) return stored;
  } catch {
    // Ignore storage restrictions
  }
  const domFont = document.documentElement.getAttribute("data-reading-font");
  if (isBuiltinReadingFont(domFont)) return domFont;
  return DEFAULT_READING_FONT;
}

export function applyPaperToDom(paper: PaperKey, persist = true) {
  const doc = document.documentElement;
  doc.setAttribute("data-paper", paper);
  if (persist) {
    try {
      window.localStorage.setItem(PAPER_STORAGE_KEY, paper);
      touchAppearanceUpdatedAt();
    } catch {
      // Ignore storage restrictions
    }
  }
  window.dispatchEvent(new CustomEvent(APPEARANCE_EVENT, { detail: { paper } }));
}

export function applyReadingDayPaperToDom(paper: ReadingDayPaperKey, persist = true) {
  const doc = document.documentElement;
  doc.setAttribute("data-reading-paper-day", paper);
  if (persist) {
    try {
      window.localStorage.setItem(READING_DAY_PAPER_STORAGE_KEY, paper);
      touchAppearanceUpdatedAt();
    } catch {
      // Ignore storage restrictions
    }
  }
  window.dispatchEvent(new CustomEvent(APPEARANCE_EVENT, { detail: { readingDayPaper: paper } }));
}

export function applyReadingNightPaperToDom(paper: ReadingNightPaperKey, persist = true) {
  const doc = document.documentElement;
  doc.setAttribute("data-reading-paper-night", paper);
  if (persist) {
    try {
      window.localStorage.setItem(READING_NIGHT_PAPER_STORAGE_KEY, paper);
      touchAppearanceUpdatedAt();
    } catch {
      // Ignore storage restrictions
    }
  }
  window.dispatchEvent(new CustomEvent(APPEARANCE_EVENT, { detail: { readingNightPaper: paper } }));
}

export function applyReadingLeadingToDom(leading: ReadingLeadingKey, persist = true) {
  preserveReadingScrollPosition(() => {
    const doc = document.documentElement;
    doc.setAttribute("data-reading-leading", leading);
  });
  if (persist) {
    try {
      window.localStorage.setItem(READING_LEADING_STORAGE_KEY, leading);
      touchAppearanceUpdatedAt();
    } catch {
      // Ignore storage restrictions
    }
  }
  window.dispatchEvent(new CustomEvent(APPEARANCE_EVENT, { detail: { readingLeading: leading } }));
}

export function applyReadingFontToDom(font: ReadingFontKey, persist = true) {
  const seq = ++readingFontApplySeq;
  const safeFont: ReadingFontKey = isReadingFontKey(font) ? font : DEFAULT_READING_FONT;
  const customId = extractCustomFontId(safeFont);
  const domValue = customId ? "custom" : safeFont;
  preserveReadingScrollPosition(() => {
    const doc = document.documentElement;
    doc.setAttribute("data-reading-font", domValue);
  });
  if (persist) {
    try {
      if (safeFont === DEFAULT_READING_FONT) {
        window.localStorage.removeItem(READING_FONT_STORAGE_KEY);
      } else {
        window.localStorage.setItem(READING_FONT_STORAGE_KEY, safeFont);
      }
      touchAppearanceUpdatedAt();
    } catch {
      // Ignore storage restrictions
    }
  }
  if (customId) {
    void ensureCustomReadingFontLoaded(customId).then((loadedFamily) => {
      if (seq !== readingFontApplySeq || readCurrentReadingFont() !== safeFont) return;
      if (loadedFamily) {
        preserveReadingScrollPosition(() => {
          setActiveCustomReadingFontVar(customId);
        });
      } else {
        // Custom font missing from device storage (e.g. cleared browser data); fall back cleanly.
        applyReadingFontToDom(DEFAULT_READING_FONT, true);
      }
    });
  }
  window.dispatchEvent(new CustomEvent(APPEARANCE_EVENT, { detail: { readingFont: safeFont } }));
}

export function applyThemeSettingToDom(setting: ThemeSetting, persist = true) {
  const doc = document.documentElement;
  const meta = document.querySelector('meta[name="color-scheme"]');
  if (setting === "system") {
    doc.removeAttribute("data-theme");
    doc.style.colorScheme = "light dark";
    if (meta) meta.setAttribute("content", "light dark");
    if (persist) {
      try {
        window.localStorage.removeItem(THEME_STORAGE_KEY);
        touchAppearanceUpdatedAt();
      } catch {
        // Ignore storage restrictions
      }
    }
  } else {
    doc.setAttribute("data-theme", setting);
    doc.style.colorScheme = setting;
    if (meta) meta.setAttribute("content", setting);
    if (persist) {
      try {
        window.localStorage.setItem(THEME_STORAGE_KEY, setting);
        touchAppearanceUpdatedAt();
      } catch {
        // Ignore storage restrictions
      }
    }
  }
  window.dispatchEvent(
    new CustomEvent(APPEARANCE_EVENT, {
      detail: { themeSetting: setting, effectiveTheme: resolveEffectiveTheme(setting) },
    }),
  );
}

/**
 * Two-state theme selection with automatic OS-default unpinning:
 * - If the target matches the current OS preference, remove the stored override so the page
 *   resumes following `prefers-color-scheme`.
 * - If it differs from the current OS preference, persist the explicit override literally.
 * - Divergence is evaluated strictly on explicit user interaction, never retroactively on OS changes.
 */
export function selectEffectiveTheme(target: EffectiveTheme, persist = true): EffectiveTheme {
  const osScheme = getOsPreferredTheme();
  const nextSetting: ThemeSetting = target === osScheme ? "system" : target;
  applyThemeSettingToDom(nextSetting, persist);
  return target;
}

export function toggleEffectiveTheme(persist = true): EffectiveTheme {
  const current = readCurrentEffectiveTheme();
  const next: EffectiveTheme = current === "dark" ? "light" : "dark";
  return selectEffectiveTheme(next, persist);
}

export interface AppearanceState {
  readonly paper: PaperKey;
  readonly readingDayPaper: ReadingDayPaperKey;
  readonly readingNightPaper: ReadingNightPaperKey;
  readonly readingLeading: ReadingLeadingKey;
  readonly readingFont: ReadingFontKey;
  readonly themeSetting: ThemeSetting;
  readonly effectiveTheme: EffectiveTheme;
  readonly hydrated: boolean;
}

export function useAppearanceState(): AppearanceState {
  const [state, setState] = useState<AppearanceState>({
    paper: DEFAULT_PAPER_THEME,
    readingDayPaper: DEFAULT_READING_DAY_PAPER,
    readingNightPaper: DEFAULT_READING_NIGHT_PAPER,
    readingLeading: DEFAULT_READING_LEADING,
    readingFont: DEFAULT_READING_FONT,
    themeSetting: "system",
    effectiveTheme: "light",
    hydrated: false,
  });

  useEffect(() => {
    const syncState = () => {
      const nextPaper = readCurrentPaper();
      if (document.documentElement.getAttribute("data-paper") !== nextPaper) {
        document.documentElement.setAttribute("data-paper", nextPaper);
      }
      const nextReadingDay = readCurrentReadingDayPaper();
      if (document.documentElement.getAttribute("data-reading-paper-day") !== nextReadingDay) {
        document.documentElement.setAttribute("data-reading-paper-day", nextReadingDay);
      }
      const nextReadingNight = readCurrentReadingNightPaper();
      if (document.documentElement.getAttribute("data-reading-paper-night") !== nextReadingNight) {
        document.documentElement.setAttribute("data-reading-paper-night", nextReadingNight);
      }
      const nextReadingLeading = readCurrentReadingLeading();
      if (document.documentElement.getAttribute("data-reading-leading") !== nextReadingLeading) {
        document.documentElement.setAttribute("data-reading-leading", nextReadingLeading);
      }
      const nextReadingFont = readCurrentReadingFont();
      const customId = extractCustomFontId(nextReadingFont);
      const nextReadingFontDom = customId ? "custom" : nextReadingFont;
      if (document.documentElement.getAttribute("data-reading-font") !== nextReadingFontDom) {
        document.documentElement.setAttribute("data-reading-font", nextReadingFontDom);
      }
      if (customId) {
        void ensureCustomReadingFontLoaded(customId).then((loadedFamily) => {
          if (loadedFamily && readCurrentReadingFont() === nextReadingFont) {
            setActiveCustomReadingFontVar(customId);
          }
        });
      }
      const nextSetting = readCurrentThemeSetting();
      const nextEffective = resolveEffectiveTheme(nextSetting);
      setState({
        paper: nextPaper,
        readingDayPaper: nextReadingDay,
        readingNightPaper: nextReadingNight,
        readingLeading: nextReadingLeading,
        readingFont: nextReadingFont,
        themeSetting: nextSetting,
        effectiveTheme: nextEffective,
        hydrated: true,
      });
    };

    syncState();

    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onMq = () => syncState();
    const onStorage = (e: StorageEvent) => {
      if (e.key === THEME_STORAGE_KEY) {
        const val: ThemeSetting =
          e.newValue === "light" || e.newValue === "dark" ? e.newValue : "system";
        applyThemeSettingToDom(val, false);
        syncState();
      } else if (e.key === PAPER_STORAGE_KEY && isPaperKey(e.newValue)) {
        applyPaperToDom(e.newValue, false);
        syncState();
      } else if (e.key === READING_DAY_PAPER_STORAGE_KEY) {
        const nextVal: ReadingDayPaperKey = isReadingDayPaperKey(e.newValue)
          ? e.newValue
          : DEFAULT_READING_DAY_PAPER;
        applyReadingDayPaperToDom(nextVal, false);
        syncState();
      } else if (e.key === READING_NIGHT_PAPER_STORAGE_KEY) {
        const nextVal: ReadingNightPaperKey = isReadingNightPaperKey(e.newValue)
          ? e.newValue
          : DEFAULT_READING_NIGHT_PAPER;
        applyReadingNightPaperToDom(nextVal, false);
        syncState();
      } else if (e.key === READING_LEADING_STORAGE_KEY) {
        const nextVal: ReadingLeadingKey = isReadingLeadingKey(e.newValue)
          ? e.newValue
          : DEFAULT_READING_LEADING;
        applyReadingLeadingToDom(nextVal, false);
        syncState();
      } else if (e.key === READING_FONT_STORAGE_KEY) {
        const nextVal: ReadingFontKey = isReadingFontKey(e.newValue)
          ? e.newValue
          : DEFAULT_READING_FONT;
        applyReadingFontToDom(nextVal, false);
        syncState();
      }
    };
    const onAppearance = () => syncState();

    mq.addEventListener("change", onMq);
    window.addEventListener("storage", onStorage);
    window.addEventListener(APPEARANCE_EVENT, onAppearance);
    return () => {
      mq.removeEventListener("change", onMq);
      window.removeEventListener("storage", onStorage);
      window.removeEventListener(APPEARANCE_EVENT, onAppearance);
    };
  }, []);

  return state;
}
