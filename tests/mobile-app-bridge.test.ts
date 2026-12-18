import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import manifest from "../apps/web/src/app/manifest";
import { resolvePaperGroundHex } from "../apps/web/src/lib/ui/native-bridge";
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
    expect(resolvePaperGroundHex("washi", "dark")).toBe("#141311");
    expect(resolvePaperGroundHex("porcelain", "light")).toBe("#F6F6F4");
    expect(resolvePaperGroundHex("porcelain", "dark")).toBe("#131312");
    expect(resolvePaperGroundHex("dawn", "light")).toBe("#F4F6F6");
    expect(resolvePaperGroundHex("dawn", "dark")).toBe("#121415");
    expect(resolvePaperGroundHex("gallery", "light")).toBe("#FAFAFA");
    expect(resolvePaperGroundHex("gallery", "dark")).toBe("#111111");
  });

  it("configures Capacitor 8 container with expected appId, offline fallback, and remote server", () => {
    expect(mobileConfig.appId).toBe("com.powlshaw.app");
    expect(mobileConfig.appName).toBe("破晓");
    expect(mobileConfig.webDir).toBe("dist");
    expect(mobileConfig.appendUserAgent).toContain("PowlShawApp/");
    expect(mobileConfig.server?.errorPath).toBe("offline.html");
    expect(mobileConfig.server?.url).toMatch(/^https?:\/\//);
    expect(mobileConfig.ios?.contentInset).toBe("never");
  });

  it("keeps native Android and iOS project entrypoints and localized display names intact", () => {
    const androidManifest = readFileSync(
      resolve(repoRoot, "apps/mobile/android/app/src/main/AndroidManifest.xml"),
      "utf8",
    );
    expect(androidManifest).toContain('android:enableOnBackInvokedCallback="true"');
    expect(androidManifest).toContain('android:allowBackup="false"');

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
  });
});
