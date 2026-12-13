"use client";

import { useEffect, useState } from "react";
import {
  DEFAULT_PAPER_THEME,
  PAPER_STORAGE_KEY,
  THEME_STORAGE_KEY,
  type PaperTheme,
} from "@powlshaw/contracts";
import type { SiteCopyCatalog } from "@powlshaw/contracts";

export type PaperKey = PaperTheme;
export type ThemeSetting = "system" | "light" | "dark";
export type EffectiveTheme = "light" | "dark";

export const APPEARANCE_EVENT = "ps-appearance-change";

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
  readonly themeSetting: ThemeSetting;
  readonly effectiveTheme: EffectiveTheme;
  readonly hydrated: boolean;
}

export function useAppearanceState(): AppearanceState {
  const [state, setState] = useState<AppearanceState>({
    paper: DEFAULT_PAPER_THEME,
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
      const nextSetting = readCurrentThemeSetting();
      const nextEffective = resolveEffectiveTheme(nextSetting);
      setState({
        paper: nextPaper,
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
