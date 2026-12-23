import { existsSync, readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { READING_NIGHT_PAPER_OPTIONS, V6_PAPERS } from "../apps/web/src/lib/ui/appearance";
import manifest from "../apps/web/src/app/manifest";
import { addCapacitorListener, resolvePaperGroundHex } from "../apps/web/src/lib/ui/native-bridge";
import { OFFLINE_MAX_RECENT_ITEMS, sortOfflineEntries } from "../apps/web/src/lib/ui/offline-cache";
import mobileConfig from "../apps/mobile/capacitor.config";

const repoRoot = resolve(import.meta.dirname, "..");

describe("PowlShaw mobile app & PWA contract", () => {
  it("exposes a valid standalone PWA manifest with brand icons", () => {
    const doc = manifest();
    expect(doc.display).toBe("standalone");
    expect(doc.start_url).toBe("/home");
    expect(doc.lang).toBe("zh-CN");
    expect(doc.background_color).toBe("#F7F6F3");
    expect(doc.theme_color).toBe("#F7F6F3");
    expect(doc.icons).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ src: "/brand/icon-192.png", sizes: "192x192" }),
        expect.objectContaining({ src: "/brand/icon-512.png", sizes: "512x512", purpose: "any" }),
        expect.objectContaining({
          src: "/brand/icon-maskable-512.png",
          sizes: "512x512",
          purpose: "maskable",
        }),
      ]),
    );
    for (const icon of doc.icons ?? []) {
      const diskPath = resolve(repoRoot, "apps", "web", "public", icon.src.replace(/^\//, ""));
      expect(existsSync(diskPath)).toBe(true);
    }
  });

  it("keeps offline papers and native launch colours aligned with the site", () => {
    const shell = readFileSync(resolve(repoRoot, "apps/web/public/offline-shell.html"), "utf8");
    const native = readFileSync(resolve(repoRoot, "apps/mobile/scripts/build-shell.mjs"), "utf8");
    for (const source of [shell, native]) {
      for (const paper of V6_PAPERS) {
        expect(source).toContain("--bg-page: " + paper.dayHex.toLowerCase());
        expect(source).toContain("--bg-page: " + paper.nightHex.toLowerCase());
      }
      expect(source).toContain("--bg-sheet: #1d1d21");
      expect(source).toContain("--bg-whisper: #28282e");
      expect(source).toContain("--border-control: #8d8d94");
    }
    expect(mobileConfig.backgroundColor).toBe("#F7F6F3");
    expect(native).toContain("ps-paper");
    expect(native).toContain("offline-library/paper.json");
    expect(native).not.toContain("opacity: 0.55");
    expect(native).toContain("--bg-whisper: #21211f");
    expect(native).toContain("--ink-primary: #dbd7cf");
    expect(READING_NIGHT_PAPER_OPTIONS.find((paper) => paper.key === "obsidian")).toMatchObject({
      sheetHex: "#151514",
      inkHex: "#DBD7CF",
      lineHex: "#928D84",
    });
  });

  it("restores Gallery and inverts the effective OS dark theme on the first offline click", () => {
    const shell = readFileSync(resolve(repoRoot, "apps/web/public/offline-shell.js"), "utf8");
    const attrs = new Map<string, string>();
    const storage = new Map([["ps-paper", "gallery"]]);
    const listeners = new Map<string, () => void>();
    runInNewContext(shell, {
      document: {
        documentElement: {
          getAttribute: attrs.get.bind(attrs),
          setAttribute: attrs.set.bind(attrs),
        },
        getElementById: (id: string) =>
          id === "toggle-theme" ? { addEventListener: listeners.set.bind(listeners) } : null,
      },
      window: { matchMedia: () => ({ matches: true }) },
      localStorage: { getItem: storage.get.bind(storage), setItem: storage.set.bind(storage) },
    });
    expect(attrs.get("data-paper")).toBe("gallery");
    listeners.get("click")?.();
    expect(attrs.get("data-theme")).toBe("light");
    expect(storage.get("ps-theme")).toBe("light");
    listeners.get("click")?.();
    expect(attrs.get("data-theme")).toBe("dark");
  });

  it("maps every V6 paper × day/night state to exact ground hex for native system bars", () => {
    expect(resolvePaperGroundHex("washi", "light")).toBe("#F7F6F3");
    expect(resolvePaperGroundHex("washi", "dark")).toBe("#161412");
    expect(resolvePaperGroundHex("porcelain", "light")).toBe("#F4F4F2");
    expect(resolvePaperGroundHex("porcelain", "dark")).toBe("#141517");
    expect(resolvePaperGroundHex("dawn", "light")).toBe("#F2F4F4");
    expect(resolvePaperGroundHex("dawn", "dark")).toBe("#10151A");
    expect(resolvePaperGroundHex("gallery", "light")).toBe("#F6F6F5");
    expect(resolvePaperGroundHex("gallery", "dark")).toBe("#0B0B0C");
  });

  it("handles BOTH synchronous JSExport { remove } handles and Promise handles in addCapacitorListener", async () => {
    const syncRemove = vi.fn(async () => {});
    const syncPlugin = {
      addListener: vi.fn((_event: never, cb: (ev: { canGoBack: boolean }) => void) => {
        cb({ canGoBack: true });
        return { remove: syncRemove };
      }),
    };
    const seen: boolean[] = [];
    const unsubscribeSync = addCapacitorListener<{ canGoBack: boolean }>(
      syncPlugin,
      "backButton",
      (ev) => seen.push(ev.canGoBack),
    );
    expect(seen).toEqual([true]);
    await Promise.resolve();
    unsubscribeSync();
    expect(syncRemove).toHaveBeenCalledTimes(1);

    const asyncRemove = vi.fn(async () => {});
    const asyncPlugin = {
      addListener: vi.fn(async () => ({ remove: asyncRemove })),
    };
    const unsubscribeAsync = addCapacitorListener<{ connected: boolean }>(
      asyncPlugin,
      "networkStatusChange",
      () => {},
    );
    await Promise.resolve();
    unsubscribeAsync();
    expect(asyncRemove).toHaveBeenCalledTimes(1);
  });

  it("orders pinned offline reading entries ahead of recent auto-cached entries", () => {
    expect(OFFLINE_MAX_RECENT_ITEMS).toBe(30);
    const sorted = sortOfflineEntries([
      {
        key: "work:a",
        kind: "work",
        title: "A",
        subtitle: null,
        authorLabel: "甲",
        href: "/works/a",
        wordCount: 1000,
        pinned: false,
        savedAt: 100,
        updatedAt: 500,
      },
      {
        key: "work:b",
        kind: "work",
        title: "B",
        subtitle: null,
        authorLabel: "乙",
        href: "/works/b",
        wordCount: 1200,
        pinned: true,
        savedAt: 100,
        updatedAt: 200,
      },
      {
        key: "reading:book:1",
        kind: "reading",
        title: "Book",
        subtitle: "第一章",
        authorLabel: "丙",
        href: "/reading/book/1",
        wordCount: 900,
        pinned: true,
        savedAt: 100,
        updatedAt: 300,
      },
    ]);
    expect(sorted.map((item) => item.key)).toEqual(["reading:book:1", "work:b", "work:a"]);
  });

  it("ships a strict static-asset-only Service Worker that never caches private APIs or HTML", () => {
    const sw = readFileSync(resolve(repoRoot, "apps/web/public/sw.js"), "utf8");
    const codeOnly = sw.replace(/\/\*[\s\S]*?\*\//g, "");
    expect(codeOnly).toContain("/_next/static/");
    expect(codeOnly).toContain("/fonts/");
    expect(codeOnly).toContain("set-cookie");
    expect(codeOnly).toContain("no-store");
    expect(codeOnly).not.toContain("/api/");
  });

  it("configures Capacitor 8 local-first V2 container with expected appId, disabled legacy HTTP/Cookie bridges, and isolated reader origin", () => {
    expect(mobileConfig.appId).toBe("com.powlshaw.app");
    expect(mobileConfig.appName).toBe("破晓");
    expect(mobileConfig.webDir).toBe("dist");
    expect(mobileConfig.appendUserAgent).toBe("PowlShawApp/2");
    expect(mobileConfig.server?.errorPath).toBe("offline.html");
    expect(mobileConfig.server?.url).toBeUndefined();
    expect(mobileConfig.server?.allowNavigation ?? []).not.toContain(
      "psreader.androidplatform.net",
    );
    expect(
      (mobileConfig.plugins as Record<string, { enabled?: boolean }> | undefined)?.CapacitorCookies
        ?.enabled,
    ).toBe(false);
    expect(
      (mobileConfig.plugins as Record<string, { enabled?: boolean }> | undefined)?.CapacitorHttp
        ?.enabled,
    ).toBe(false);
    expect(mobileConfig.ios?.contentInset).toBe("never");
  });

  it("keeps native Android/iOS project safeguards and upgraded offline center intact", () => {
    const mobileWorkflow = readFileSync(
      resolve(repoRoot, ".github/workflows/mobile-release.yml"),
      "utf8",
    );
    expect(mobileWorkflow).toContain('default: "https://powlshaw.com"');
    expect(mobileWorkflow).toContain("|| 'https://powlshaw.com'");

    for (const syncedConfigPath of [
      resolve(repoRoot, "apps/mobile/android/app/src/main/assets/capacitor.config.json"),
      resolve(repoRoot, "apps/mobile/ios/App/App/capacitor.config.json"),
    ]) {
      if (!existsSync(syncedConfigPath)) continue;
      const synced = JSON.parse(readFileSync(syncedConfigPath, "utf8")) as {
        appendUserAgent?: string;
        server?: { url?: string; allowNavigation?: string[]; errorPath?: string };
      };
      if (synced.appendUserAgent === "PowlShawApp/2") {
        expect(synced.server?.url).toBeUndefined();
        expect(synced.server?.allowNavigation ?? []).not.toContain("psreader.androidplatform.net");
      }
      expect(synced.server?.errorPath).toBe("offline.html");
    }

    const androidManifest = readFileSync(
      resolve(repoRoot, "apps/mobile/android/app/src/main/AndroidManifest.xml"),
      "utf8",
    );
    expect(androidManifest).toContain('android:enableOnBackInvokedCallback="true"');
    expect(androidManifest).toContain('android:allowBackup="false"');

    const mainActivity = readFileSync(
      resolve(repoRoot, "apps/mobile/android/app/src/main/java/com/powlshaw/app/MainActivity.java"),
      "utf8",
    );
    expect(mainActivity).toContain("status < 502 || status > 504");
    expect(mainActivity).toContain("https://localhost/offline.html");

    const iosInfoPlist = readFileSync(
      resolve(repoRoot, "apps/mobile/ios/App/App/Info.plist"),
      "utf8",
    );
    expect(iosInfoPlist).toContain("<string>破晓</string>");
    expect(iosInfoPlist).toContain("ITSAppUsesNonExemptEncryption");
    expect(iosInfoPlist).toContain("NSPhotoLibraryAddUsageDescription");

    const iosScene = readFileSync(
      resolve(repoRoot, "apps/mobile/ios/App/App/SceneDelegate.swift"),
      "utf8",
    );
    expect(iosScene).toContain("allowsBackForwardNavigationGestures = true");

    const offlineShellGenerator = readFileSync(
      resolve(repoRoot, "apps/mobile/scripts/build-shell.mjs"),
      "utf8",
    );
    expect(offlineShellGenerator).toContain('DEFAULT_SERVER_URL = "https://powlshaw.com"');
    expect(offlineShellGenerator).toContain("LEGACY_DEFAULT_URLS");
    expect(offlineShellGenerator).toContain("probeReachability");
    expect(offlineShellGenerator).toContain("offline-library/index.json");
    expect(offlineShellGenerator).toContain("ps-mobile-server-url");
    expect(offlineShellGenerator).toContain("ps-reading-paper-day");
    expect(offlineShellGenerator).toContain("ps-reading-paper-night");
    expect(offlineShellGenerator).toContain('data-reading-surface="true"');
  });
});
