import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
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
    expect(doc.background_color).toBe("#F9F8F5");
    expect(doc.theme_color).toBe("#F9F8F5");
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

  it("maps every V6 paper × day/night state to exact ground hex for native system bars", () => {
    expect(resolvePaperGroundHex("washi", "light")).toBe("#F9F8F5");
    expect(resolvePaperGroundHex("washi", "dark")).toBe("#181511");
    expect(resolvePaperGroundHex("porcelain", "light")).toBe("#F6F6F4");
    expect(resolvePaperGroundHex("porcelain", "dark")).toBe("#161718");
    expect(resolvePaperGroundHex("dawn", "light")).toBe("#F4F6F6");
    expect(resolvePaperGroundHex("dawn", "dark")).toBe("#11171B");
    expect(resolvePaperGroundHex("gallery", "light")).toBe("#FAFAFA");
    expect(resolvePaperGroundHex("gallery", "dark")).toBe("#0E0E0E");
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

  it("configures Capacitor 8 container with expected appId, offline fallback, and remote server", () => {
    expect(mobileConfig.appId).toBe("com.powlshaw.app");
    expect(mobileConfig.appName).toBe("破晓");
    expect(mobileConfig.webDir).toBe("dist");
    expect(mobileConfig.appendUserAgent).toContain("PowlShawApp/");
    expect(mobileConfig.server?.errorPath).toBe("offline.html");
    expect(mobileConfig.server?.url).toBe("https://powlshaw.com");
    expect(mobileConfig.server?.allowNavigation).toEqual(
      expect.arrayContaining(["powlshaw.com", "www.powlshaw.com"]),
    );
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
        server?: { url?: string; allowNavigation?: string[] };
      };
      expect(synced.server?.url).toBe("https://powlshaw.com");
      expect(synced.server?.allowNavigation).toEqual(
        expect.arrayContaining(["powlshaw.com", "www.powlshaw.com"]),
      );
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
