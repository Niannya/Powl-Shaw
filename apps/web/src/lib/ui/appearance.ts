"use client";

import { useEffect, useState } from "react";
import {
  DEFAULT_PAPER_THEME,
  DEFAULT_READING_DAY_PAPER,
  DEFAULT_READING_NIGHT_PAPER,
  PAPER_STORAGE_KEY,
  READING_DAY_PAPER_STORAGE_KEY,
  READING_NIGHT_PAPER_STORAGE_KEY,
  THEME_STORAGE_KEY,
  type PaperTheme,
  type ReadingDayPaper,
  type ReadingNightPaper,
} from "@powlshaw/contracts";
import type { SiteCopyCatalog } from "@powlshaw/contracts";

export type PaperKey = PaperTheme;
export type ReadingDayPaperKey = ReadingDayPaper;
export type ReadingNightPaperKey = ReadingNightPaper;
export type ThemeSetting = "system" | "light" | "dark";
export type EffectiveTheme = "light" | "dark";

export const APPEARANCE_EVENT = "ps-appearance-change";

export interface ReadingPaperOption<K extends string = string> {
  readonly key: K;
  readonly sheetHex: string;
  readonly inkHex: string;
  readonly lineHex: string;
}

export const READING_DAY_PAPER_OPTIONS: readonly ReadingPaperOption<ReadingDayPaperKey>[] = [
  { key: "default", sheetHex: "#FFFFFF", inkHex: "#1B1A18", lineHex: "#716D65" },
  { key: "warm", sheetHex: "#F7F1E3", inkHex: "#241F18", lineHex: "#675D4F" },
  { key: "sage", sheetHex: "#EBF2EC", inkHex: "#19241E", lineHex: "#56675D" },
  { key: "mist", sheetHex: "#ECEEED", inkHex: "#1C1E1E", lineHex: "#5E6363" },
  { key: "sepia", sheetHex: "#EFE5D3", inkHex: "#2A2117", lineHex: "#645544" },
];

export const READING_NIGHT_PAPER_OPTIONS: readonly ReadingPaperOption<ReadingNightPaperKey>[] = [
  { key: "default", sheetHex: "#1C1A18", inkHex: "#EBE6DD", lineHex: "#989084" },
  { key: "warm", sheetHex: "#231E18", inkHex: "#E8DFD1", lineHex: "#9E9281" },
  { key: "sage", sheetHex: "#16201B", inkHex: "#DDE8E0", lineHex: "#8EA195" },
  { key: "indigo", sheetHex: "#161C24", inkHex: "#DFE6EE", lineHex: "#909FAF" },
  { key: "obsidian", sheetHex: "#0B0B0A", inkHex: "#D8D4CC", lineHex: "#8B867D" },
];

export interface V6PaperOption {
  readonly key: PaperKey;
  readonly label: keyof SiteCopyCatalog["prologue"];
  readonly dayHex: string;
  readonly nightHex: string;
}

export const V6_PAPERS: readonly V6PaperOption[] = [
  { key: "washi", label: "paperWashi", dayHex: "#F9F8F5", nightHex: "#141311" },
  {
    key: "porcelain",
    label: "paperPorcelain",
    dayHex: "#F6F6F4",
    nightHex: "#131312",
  },
  { key: "dawn", label: "paperDawn", dayHex: "#F4F6F6", nightHex: "#121415" },
  {
    key: "gallery",
    label: "paperGallery",
    dayHex: "#FAFAFA",
    nightHex: "#111111",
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

export function applyPaperToDom(paper: PaperKey, persist = true) {
  const doc = document.documentElement;
  doc.setAttribute("data-paper", paper);
  if (persist) {
    try {
      window.localStorage.setItem(PAPER_STORAGE_KEY, paper);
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
    } catch {
      // Ignore storage restrictions
    }
  }
  window.dispatchEvent(new CustomEvent(APPEARANCE_EVENT, { detail: { readingNightPaper: paper } }));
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
  readonly themeSetting: ThemeSetting;
  readonly effectiveTheme: EffectiveTheme;
  readonly hydrated: boolean;
}

export function useAppearanceState(): AppearanceState {
  const [state, setState] = useState<AppearanceState>({
    paper: DEFAULT_PAPER_THEME,
    readingDayPaper: DEFAULT_READING_DAY_PAPER,
    readingNightPaper: DEFAULT_READING_NIGHT_PAPER,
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
      const nextSetting = readCurrentThemeSetting();
      const nextEffective = resolveEffectiveTheme(nextSetting);
      setState({
        paper: nextPaper,
        readingDayPaper: nextReadingDay,
        readingNightPaper: nextReadingNight,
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
