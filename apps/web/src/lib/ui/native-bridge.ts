"use client";

import { V6_PAPERS, type EffectiveTheme, type PaperKey } from "./appearance";

interface CapacitorPluginListenerHandle {
  remove: () => Promise<void>;
}

interface CapacitorSystemBarsPlugin {
  setStyle?: (options: { style: "DARK" | "LIGHT" | "DEFAULT" }) => Promise<void>;
}

interface CapacitorStatusBarPlugin {
  setStyle?: (options: { style: "DARK" | "LIGHT" | "DEFAULT" }) => Promise<void>;
  setBackgroundColor?: (options: { color: string }) => Promise<void>;
}

interface CapacitorAppPlugin {
  addListener?: (
    eventName: "backButton",
    listenerFunc: (event: { canGoBack: boolean }) => void,
  ) => Promise<CapacitorPluginListenerHandle>;
  exitApp?: () => Promise<void>;
  minimizeApp?: () => Promise<void>;
}

interface CapacitorBrowserPlugin {
  open?: (options: {
    url: string;
    toolbarColor?: string;
    presentationStyle?: "fullscreen" | "popover";
  }) => Promise<void>;
}

interface CapacitorHapticsPlugin {
  impact?: (options: { style: "LIGHT" | "MEDIUM" | "HEAVY" }) => Promise<void>;
}

interface CapacitorFilesystemPlugin {
  writeFile?: (options: {
    path: string;
    data: string;
    directory: "CACHE" | "DOCUMENTS" | "DATA";
    recursive?: boolean;
  }) => Promise<{ uri: string }>;
  getUri?: (options: {
    path: string;
    directory: "CACHE" | "DOCUMENTS" | "DATA";
  }) => Promise<{ uri: string }>;
}

interface CapacitorSharePlugin {
  share?: (options: {
    title?: string;
    text?: string;
    url?: string;
    files?: string[];
    dialogTitle?: string;
  }) => Promise<unknown>;
}

interface CapacitorSplashScreenPlugin {
  hide?: (options?: { fadeOutDuration?: number }) => Promise<void>;
}

export interface CapacitorGlobal {
  isNativePlatform?: () => boolean;
  getPlatform?: () => string;
  Plugins?: {
    SystemBars?: CapacitorSystemBarsPlugin;
    StatusBar?: CapacitorStatusBarPlugin;
    App?: CapacitorAppPlugin;
    Browser?: CapacitorBrowserPlugin;
    Haptics?: CapacitorHapticsPlugin;
    Filesystem?: CapacitorFilesystemPlugin;
    Share?: CapacitorSharePlugin;
    SplashScreen?: CapacitorSplashScreenPlugin;
  };
}

declare global {
  interface Window {
    Capacitor?: CapacitorGlobal;
  }
}

export type NativePlatform = "ios" | "android" | "web";

export const OPEN_MOBILE_DRAWER_EVENT = "ps-open-mobile-drawer";

export function getCapacitor(): CapacitorGlobal | null {
  if (typeof window === "undefined") return null;
  return window.Capacitor ?? null;
}

export function isCapacitorNative(): boolean {
  if (typeof window === "undefined") return false;
  const cap = getCapacitor();
  if (cap?.isNativePlatform?.() === true) return true;
  return /PowlShawApp\//i.test(navigator.userAgent);
}

export function getNativePlatform(): NativePlatform {
  if (typeof window === "undefined") return "web";
  const cap = getCapacitor();
  const platform = cap?.getPlatform?.();
  if (platform === "ios" || platform === "android") return platform;
  if (/PowlShawApp\//i.test(navigator.userAgent)) {
    return /iPhone|iPad|iPod/i.test(navigator.userAgent) ? "ios" : "android";
  }
  return "web";
}

export function isStandaloneDisplay(): boolean {
  if (typeof window === "undefined") return false;
  if (isCapacitorNative()) return true;
  if (window.matchMedia?.("(display-mode: standalone)").matches) return true;
  const nav = navigator as Navigator & { standalone?: boolean };
  return nav.standalone === true;
}

export function resolvePaperGroundHex(paper: PaperKey, effectiveTheme: EffectiveTheme): string {
  const matched = V6_PAPERS.find((item) => item.key === paper) ?? V6_PAPERS[0];
  if (!matched) return effectiveTheme === "dark" ? "#141311" : "#F9F8F5";
  return effectiveTheme === "dark" ? matched.nightHex : matched.dayHex;
}

export async function syncNativeSystemBars(
  paper: PaperKey,
  effectiveTheme: EffectiveTheme,
): Promise<void> {
  if (typeof document === "undefined") return;
  const groundHex = resolvePaperGroundHex(paper, effectiveTheme);

  const metaNodes = document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]');
  if (metaNodes.length > 0) {
    metaNodes.forEach((node) => {
      node.setAttribute("content", groundHex);
    });
  } else {
    const meta = document.createElement("meta");
    meta.name = "theme-color";
    meta.content = groundHex;
    document.head.appendChild(meta);
  }

  if (!isCapacitorNative()) return;
  const plugins = getCapacitor()?.Plugins;
  // In Capacitor SystemBars & StatusBar: "DARK" = light icons on dark background; "LIGHT" = dark icons on light background.
  const barStyle: "DARK" | "LIGHT" = effectiveTheme === "dark" ? "DARK" : "LIGHT";

  try {
    if (plugins?.SystemBars?.setStyle) {
      await plugins.SystemBars.setStyle({ style: barStyle });
    }
  } catch {
    // Ignore unsupported platform versions.
  }

  try {
    if (plugins?.StatusBar?.setStyle) {
      await plugins.StatusBar.setStyle({ style: barStyle });
    }
  } catch {
    // Ignore unsupported platform versions.
  }

  try {
    if (plugins?.StatusBar?.setBackgroundColor) {
      await plugins.StatusBar.setBackgroundColor({ color: groundHex });
    }
  } catch {
    // Android 15/16 edge-to-edge treats setBackgroundColor as a no-op; ignore safely.
  }
}

export async function hideNativeSplashScreen(): Promise<void> {
  if (!isCapacitorNative()) return;
  try {
    await getCapacitor()?.Plugins?.SplashScreen?.hide?.({ fadeOutDuration: 180 });
  } catch {
    // Ignore when splash is already hidden.
  }
}

export function triggerNativeHaptic(style: "light" | "medium" = "light"): void {
  if (typeof window === "undefined" || !isCapacitorNative()) return;
  if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
  const haptics = getCapacitor()?.Plugins?.Haptics;
  if (!haptics?.impact) return;
  const nativeStyle = style === "medium" ? "MEDIUM" : "LIGHT";
  void haptics.impact({ style: nativeStyle }).catch(() => {
    // Ignore haptic unavailability on simulators or muted devices.
  });
}

export async function openExternalUrlNatively(
  url: string,
  paper: PaperKey,
  effectiveTheme: EffectiveTheme,
): Promise<boolean> {
  if (!isCapacitorNative()) return false;
  const browser = getCapacitor()?.Plugins?.Browser;
  if (!browser?.open) return false;
  try {
    await browser.open({
      url,
      toolbarColor: resolvePaperGroundHex(paper, effectiveTheme),
      presentationStyle: "popover",
    });
    return true;
  } catch {
    return false;
  }
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      const comma = result.indexOf(",");
      if (comma < 0) {
        reject(new Error("Invalid data URL"));
        return;
      }
      resolve(result.slice(comma + 1));
    };
    reader.onerror = () => reject(reader.error ?? new Error("FileReader failed"));
    reader.readAsDataURL(blob);
  });
}

export type ImageShareOutcome = "shared" | "cancelled" | "fallback";

/**
 * Exports an image Blob using Capacitor native Filesystem + Share on iOS/Android
 * (fixing broken `blob:` downloads inside mobile WebViews), falling back to Web Share API
 * on coarse-pointer browsers and finally standard `<a download>` on desktop.
 */
export async function shareOrSaveImageBlob(
  blob: Blob,
  filename: string,
  title: string,
): Promise<ImageShareOutcome> {
  const safeFilename = filename.replace(/[^a-zA-Z0-9._-]+/g, "-") || "powlshaw-excerpt.png";

  if (isCapacitorNative()) {
    const plugins = getCapacitor()?.Plugins;
    if (plugins?.Filesystem?.writeFile && plugins?.Share?.share) {
      try {
        const base64 = await blobToBase64(blob);
        const path = `shares/${Date.now()}-${safeFilename}`;
        const written = await plugins.Filesystem.writeFile({
          path,
          data: base64,
          directory: "CACHE",
          recursive: true,
        });
        let fileUri = written.uri;
        if (!fileUri && plugins.Filesystem.getUri) {
          const resolved = await plugins.Filesystem.getUri({ path, directory: "CACHE" });
          fileUri = resolved.uri;
        }
        if (fileUri) {
          triggerNativeHaptic("light");
          await plugins.Share.share({
            title,
            files: [fileUri],
            dialogTitle: title,
          });
          return "shared";
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error ?? "");
        if (/cancel/i.test(message)) return "cancelled";
      }
    }
  }

  if (
    typeof navigator !== "undefined" &&
    typeof File !== "undefined" &&
    typeof navigator.share === "function" &&
    typeof window !== "undefined" &&
    window.matchMedia?.("(pointer: coarse)").matches
  ) {
    try {
      const file = new File([blob], safeFilename, { type: blob.type || "image/png" });
      if (!navigator.canShare || navigator.canShare({ files: [file] })) {
        await navigator.share({ title, files: [file] });
        return "shared";
      }
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") {
        return "cancelled";
      }
    }
  }

  return "fallback";
}
