"use client";

import { V6_PAPERS, type EffectiveTheme, type PaperKey } from "./appearance";

export type MaybePromise<T> = T | Promise<T>;

export interface CapacitorPluginListenerHandle {
  remove: () => MaybePromise<void>;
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
    eventName: "backButton" | "appStateChange",
    listenerFunc: (event: { canGoBack?: boolean; isActive?: boolean }) => void,
  ) => MaybePromise<CapacitorPluginListenerHandle>;
  exitApp?: () => Promise<void>;
  minimizeApp?: () => Promise<void>;
  getInfo?: () => Promise<{ version?: string; build?: string }>;
}

interface CapacitorNetworkPlugin {
  getStatus?: () => Promise<{ connected: boolean; connectionType?: string }>;
  addListener?: (
    eventName: "networkStatusChange",
    listenerFunc: (status: { connected: boolean; connectionType?: string }) => void,
  ) => MaybePromise<CapacitorPluginListenerHandle>;
}

export type KeyboardEventName =
  "keyboardWillShow" | "keyboardDidShow" | "keyboardWillHide" | "keyboardDidHide";

interface CapacitorKeyboardPlugin {
  addListener?: (
    eventName: KeyboardEventName,
    listenerFunc: (info?: { keyboardHeight?: number }) => void,
  ) => MaybePromise<CapacitorPluginListenerHandle>;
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
    encoding?: "utf8";
    recursive?: boolean;
  }) => Promise<{ uri?: string }>;
  readFile?: (options: {
    path: string;
    directory: "CACHE" | "DOCUMENTS" | "DATA";
    encoding?: "utf8";
  }) => Promise<{ data: string | Blob }>;
  deleteFile?: (options: {
    path: string;
    directory: "CACHE" | "DOCUMENTS" | "DATA";
  }) => Promise<void>;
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

interface CapacitorPowlShawClipboardPlugin {
  copyImage?: (options: { base64: string; filename?: string }) => Promise<{ copied?: boolean }>;
}

export interface CapacitorGlobal {
  isNativePlatform?: () => boolean;
  getPlatform?: () => string;
  Plugins?: {
    SystemBars?: CapacitorSystemBarsPlugin;
    StatusBar?: CapacitorStatusBarPlugin;
    App?: CapacitorAppPlugin;
    Network?: CapacitorNetworkPlugin;
    Keyboard?: CapacitorKeyboardPlugin;
    Browser?: CapacitorBrowserPlugin;
    Haptics?: CapacitorHapticsPlugin;
    Filesystem?: CapacitorFilesystemPlugin;
    Share?: CapacitorSharePlugin;
    SplashScreen?: CapacitorSplashScreenPlugin;
    PowlShawClipboard?: CapacitorPowlShawClipboardPlugin;
  };
}

declare global {
  interface Window {
    Capacitor?: CapacitorGlobal;
  }
}

export type NativePlatform = "ios" | "android" | "web";

export const OPEN_MOBILE_DRAWER_EVENT = "ps-open-mobile-drawer";
export const CHECK_APP_UPDATE_EVENT = "ps-check-app-update";

export async function getNativeAppVersion(): Promise<string | null> {
  if (!isCapacitorNative()) return null;
  try {
    const info = await Promise.resolve(getCapacitor()?.Plugins?.App?.getInfo?.());
    if (info && typeof info.version === "string" && /^\d+\.\d+\.\d+/.test(info.version)) {
      return info.version;
    }
  } catch {
    // Fallback to User-Agent parsing below
  }
  const match = /PowlShawApp\/(\d+\.\d+\.\d+)/i.exec(navigator.userAgent);
  return match?.[1] ?? null;
}

export function getCapacitor(): CapacitorGlobal | null {
  if (typeof window === "undefined") return null;
  return window.Capacitor ?? null;
}

export function isCapacitorNative(): boolean {
  if (typeof window === "undefined") return false;
  try {
    const cap = getCapacitor();
    if (cap?.isNativePlatform?.() === true) return true;
    return /PowlShawApp\//i.test(navigator.userAgent);
  } catch {
    return false;
  }
}

export function isCommunityFusion(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return /PowlShawCommunity\/2\b/i.test(navigator.userAgent);
  } catch {
    return false;
  }
}

export function getNativePlatform(): NativePlatform {
  if (typeof window === "undefined") return "web";
  try {
    const cap = getCapacitor();
    const platform = cap?.getPlatform?.();
    if (platform === "ios" || platform === "android") return platform;
    if (/PowlShawApp\//i.test(navigator.userAgent)) {
      return /iPhone|iPad|iPod/i.test(navigator.userAgent) ? "ios" : "android";
    }
  } catch {
    // Ignore platform probing errors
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

/**
 * Returns the local bundled Capacitor offline-center URL (`offline.html`) when running
 * inside the native container so users can switch server mirrors or read cached works even
 * if the remote server is unreachable.
 */
export function getNativeOfflineCenterUrl(section?: "library" | "network"): string | null {
  if (!isCapacitorNative()) return null;
  const platform = getNativePlatform();
  const base =
    platform === "ios" ? "capacitor://localhost/offline.html" : "https://localhost/offline.html";
  return section ? `${base}#${section}` : base;
}

/**
 * Safely subscribes to a Capacitor plugin event across BOTH:
 * - Injected native `window.Capacitor.Plugins.*` where `JSExport.java` / `native-bridge.js`
 *   returns a **synchronous** `{ remove }` handle (NOT a Promise!), and
 * - JS-wrapped Capacitor plugin proxies that return `Promise<{ remove }>`.
 */
export function addCapacitorListener<TEvent>(
  plugin:
    | {
        addListener?: (
          eventName: never,
          listener: (event: TEvent) => void,
        ) => MaybePromise<CapacitorPluginListenerHandle>;
      }
    | null
    | undefined,
  eventName: string,
  listener: (event: TEvent) => void,
): () => void {
  if (!plugin || typeof plugin.addListener !== "function") {
    return () => {};
  }

  let disposed = false;
  let removeFn: (() => MaybePromise<void>) | null = null;

  try {
    const rawResult = (
      plugin.addListener as (
        name: string,
        fn: (event: TEvent) => void,
      ) => MaybePromise<CapacitorPluginListenerHandle>
    )(eventName, listener);

    void Promise.resolve(rawResult)
      .then((handle) => {
        if (!handle || typeof handle.remove !== "function") return;
        if (disposed) {
          try {
            void Promise.resolve(handle.remove()).catch(() => {});
          } catch {
            // Ignore cleanup failure
          }
        } else {
          removeFn = handle.remove;
        }
      })
      .catch(() => {
        // Ignore unsupported listener registration
      });
  } catch {
    return () => {};
  }

  return () => {
    disposed = true;
    const fn = removeFn;
    removeFn = null;
    if (fn) {
      try {
        void Promise.resolve(fn()).catch(() => {});
      } catch {
        // Ignore cleanup failure
      }
    }
  };
}

export function resolvePaperGroundHex(paper: PaperKey, effectiveTheme: EffectiveTheme): string {
  const matched = V6_PAPERS.find((item) => item.key === paper) ?? V6_PAPERS[0];
  if (!matched) return effectiveTheme === "dark" ? "#161412" : "#F7F6F3";
  return effectiveTheme === "dark" ? matched.nightHex : matched.dayHex;
}

// The offline shell has a separate origin. Keep the site paper independent
// of the bidirectional reading preferences and serialize rapid paper changes.
let lastPaper: PaperKey | undefined;
let paperWrite = Promise.resolve();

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
  if (paper !== lastPaper) {
    lastPaper = paper;
    paperWrite = paperWrite.then(async () => {
      if (paper !== lastPaper) return;
      const ok = await writeNativeDataUtf8("offline-library/paper.json", JSON.stringify({ paper }));
      if (!ok && lastPaper === paper) lastPaper = undefined;
    });
  }
  const plugins = getCapacitor()?.Plugins;
  // In Capacitor SystemBars & StatusBar: "DARK" = light icons on dark background; "LIGHT" = dark icons on light background.
  const barStyle: "DARK" | "LIGHT" = effectiveTheme === "dark" ? "DARK" : "LIGHT";

  try {
    if (plugins?.SystemBars?.setStyle) {
      await Promise.resolve(plugins.SystemBars.setStyle({ style: barStyle }));
    }
  } catch {
    // Ignore unsupported platform versions.
  }

  try {
    if (plugins?.StatusBar?.setStyle) {
      await Promise.resolve(plugins.StatusBar.setStyle({ style: barStyle }));
    }
  } catch {
    // Ignore unsupported platform versions.
  }

  try {
    if (plugins?.StatusBar?.setBackgroundColor) {
      await Promise.resolve(plugins.StatusBar.setBackgroundColor({ color: groundHex }));
    }
  } catch {
    // Android 15/16 edge-to-edge treats setBackgroundColor as a no-op; ignore safely.
  }
}

export async function hideNativeSplashScreen(): Promise<void> {
  if (!isCapacitorNative()) return;
  try {
    await Promise.resolve(getCapacitor()?.Plugins?.SplashScreen?.hide?.({ fadeOutDuration: 180 }));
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
  try {
    void Promise.resolve(haptics.impact({ style: nativeStyle })).catch(() => {
      // Ignore haptic unavailability on simulators or muted devices.
    });
  } catch {
    // Ignore synchronous plugin rejection
  }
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
    await Promise.resolve(
      browser.open({
        url,
        toolbarColor: resolvePaperGroundHex(paper, effectiveTheme),
        presentationStyle: "popover",
      }),
    );
    return true;
  } catch {
    return false;
  }
}

export async function writeNativeDataUtf8(path: string, content: string): Promise<boolean> {
  if (!isCapacitorNative()) return false;
  const fs = getCapacitor()?.Plugins?.Filesystem;
  if (!fs?.writeFile) return false;
  try {
    await Promise.resolve(
      fs.writeFile({
        path,
        data: content,
        directory: "DATA",
        encoding: "utf8",
        recursive: true,
      }),
    );
    return true;
  } catch {
    return false;
  }
}

// @capacitor/filesystem 8 reports code 0008 on both Android and iOS.
// An unreadable index is not an empty, first-install library.
function isMissingNativeFile(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  // The native bridge unwraps result.error into a CapacitorException.
  // Only trust the exact plugin code, never a localized message or a generic I/O error.
  const detail = "code" in error ? error : "error" in error ? error.error : null;
  return (
    !!detail &&
    typeof detail === "object" &&
    "code" in detail &&
    detail.code === "OS-PLUG-FILE-0008"
  );
}

/** null for a missing file, undefined for all other read failures. */
export async function readNativeDataUtf8(path: string): Promise<string | null | undefined> {
  if (!isCapacitorNative()) return undefined;
  const fs = getCapacitor()?.Plugins?.Filesystem;
  if (!fs?.readFile) return undefined;
  try {
    const res = await Promise.resolve(
      fs.readFile({
        path,
        directory: "DATA",
        encoding: "utf8",
      }),
    );
    return typeof res?.data === "string" ? res.data : undefined;
  } catch (error) {
    return isMissingNativeFile(error) ? null : undefined;
  }
}

export async function deleteNativeDataFile(path: string): Promise<boolean> {
  if (!isCapacitorNative()) return false;
  const fs = getCapacitor()?.Plugins?.Filesystem;
  if (!fs?.deleteFile) return false;
  try {
    await Promise.resolve(fs.deleteFile({ path, directory: "DATA" }));
    return true;
  } catch (error) {
    return isMissingNativeFile(error);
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
export type ImageCopyOutcome = "copied_native" | "copied_web" | "unsupported";

function isWebKitSafariBrowser(): boolean {
  if (typeof navigator === "undefined") return false;
  const ua = navigator.userAgent;
  return /Safari/i.test(ua) && !/Chrome|Chromium|CriOS|Edg|OPR|Android/i.test(ua);
}

/**
 * Copies a PNG image Blob into the system clipboard across native Capacitor apps and browsers:
 * - Android Capacitor app: writes PNG via `PowlShawClipboard.copyImage` (`FileProvider` `ClipData.newUri`)
 *   so native apps like mobile QQ / WeChat / IMEs paste the real image.
 * - iOS Capacitor app: writes PNG bytes via `PowlShawClipboard.copyImage` (`UIPasteboard.general`).
 * - Web browsers: writes pre-rendered `image/png` Blob directly within the user gesture stack
 *   (with `Promise<Blob>` order adapted for Safari/WebKit vs Chromium/Firefox).
 */
export async function copyImageBlobToClipboard(
  blob: Blob,
  filename: string,
): Promise<ImageCopyOutcome> {
  const safeFilename = filename.replace(/[^a-zA-Z0-9._-]+/g, "-") || "powlshaw-excerpt.png";
  const pngBlob = blob.type === "image/png" ? blob : new Blob([blob], { type: "image/png" });

  if (isCapacitorNative()) {
    const clipboardPlugin = getCapacitor()?.Plugins?.PowlShawClipboard;
    if (clipboardPlugin?.copyImage) {
      try {
        const base64 = await blobToBase64(pngBlob);
        const res = await Promise.resolve(
          clipboardPlugin.copyImage({ base64, filename: safeFilename }),
        );
        if (res?.copied !== false) {
          triggerNativeHaptic("light");
          return "copied_native";
        }
      } catch {
        // Fall through to Web Clipboard API attempt if native bridge fails
      }
    }
  }

  if (
    typeof navigator === "undefined" ||
    typeof navigator.clipboard?.write !== "function" ||
    typeof ClipboardItem === "undefined"
  ) {
    return "unsupported";
  }

  const preferPromise = isWebKitSafariBrowser();
  const attempts: ReadonlyArray<() => ClipboardItem> = preferPromise
    ? [
        () => new ClipboardItem({ "image/png": Promise.resolve(pngBlob) }),
        () => new ClipboardItem({ "image/png": pngBlob }),
      ]
    : [
        () => new ClipboardItem({ "image/png": pngBlob }),
        () => new ClipboardItem({ "image/png": Promise.resolve(pngBlob) }),
      ];

  for (const makeItem of attempts) {
    try {
      await navigator.clipboard.write([makeItem()]);
      return "copied_web";
    } catch {
      // Try next ClipboardItem payload form
    }
  }

  return "unsupported";
}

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
        const written = await Promise.resolve(
          plugins.Filesystem.writeFile({
            path,
            data: base64,
            directory: "CACHE",
            recursive: true,
          }),
        );
        let fileUri = written?.uri;
        if (!fileUri && plugins.Filesystem.getUri) {
          const resolved = await Promise.resolve(
            plugins.Filesystem.getUri({ path, directory: "CACHE" }),
          );
          fileUri = resolved?.uri;
        }
        if (fileUri) {
          triggerNativeHaptic("light");
          await Promise.resolve(
            plugins.Share.share({
              title,
              files: [fileUri],
              dialogTitle: title,
            }),
          );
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
