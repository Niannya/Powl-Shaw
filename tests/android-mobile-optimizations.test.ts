import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { READING_LEADING_OPTIONS } from "../apps/web/src/lib/ui/appearance";

const repoRoot = resolve(import.meta.dirname, "..");

function readRepoFile(relPath: string): string {
  return readFileSync(resolve(repoRoot, relPath), "utf8");
}

describe("Android client optimizations & security hardening", () => {
  it("builds offline.html without raw innerHTML sinks and includes hardened sanitizer & UX hooks", () => {
    const outDir = mkdtempSync(resolve(tmpdir(), "powlshaw-shell-test-"));
    try {
      execFileSync(
        process.execPath,
        [resolve(repoRoot, "apps/mobile/scripts/build-shell.mjs"), "--out-dir", outDir],
        {
          cwd: repoRoot,
        },
      );

      const offlineHtml = readFileSync(resolve(outDir, "offline.html"), "utf8");
      const indexHtml = readFileSync(resolve(outDir, "index.html"), "utf8");

      // XSS fix: never mount cached HTML directly via readerBodyEl.innerHTML
      expect(offlineHtml).not.toContain("readerBodyEl.innerHTML");
      expect(offlineHtml).toContain("function sanitizeHtmlToFragment");
      expect(offlineHtml).toContain("readerBodyEl.appendChild(sanitizeHtmlToFragment");
      expect(offlineHtml).toContain("vbscript:");
      expect(offlineHtml).toContain("data:text/html");
      expect(offlineHtml).toContain("formaction");

      // Verify sanitizeHtmlToFragment logic strips dangerous elements/attrs while keeping prose
      const fnMatch = /function sanitizeHtmlToFragment\(html\) \{[\s\S]*?\n        \}/.exec(
        offlineHtml,
      );
      expect(fnMatch?.[0]).toBeTruthy();

      // Minimal DOM simulation for verifying attribute & tag filtering rules
      const removedTags: string[] = [];
      const removedAttrs: string[] = [];
      const makeEl = (tag: string, attrs: Record<string, string>) => {
        const attrMap = new Map(Object.entries(attrs));
        return {
          tag,
          parentNode: {
            removeChild: () => removedTags.push(tag),
          },
          get attributes() {
            return [...attrMap.entries()].map(([name, value]) => ({ name, value }));
          },
          removeAttribute(name: string) {
            removedAttrs.push(`${tag}:${name}`);
            attrMap.delete(name);
          },
        };
      };
      const fakeBlocked = [makeEl("script", {}), makeEl("iframe", {})];
      const fakeElements = [
        makeEl("p", { onclick: "alert(1)", class: "verse" }),
        makeEl("a", { href: "JaVaScRiPt:alert(1)" }),
        makeEl("a", { href: "data:text/html,<script>x</script>" }),
        makeEl("a", { href: "https://powlshaw.com/home" }),
        makeEl("img", { src: "vbscript:msgbox(1)", onerror: "evil()" }),
        makeEl("form", { formaction: "javascript:evil()" }),
        makeEl("ruby", {}),
        makeEl("rt", {}),
      ];
      const fakeTemplate = {
        innerHTML: "",
        content: {
          querySelectorAll(selector: string) {
            if (selector === "*") return fakeElements;
            return fakeBlocked;
          },
        },
      };
      const runSanitize = new Function(
        "document",
        "html",
        `${fnMatch![0]}; return sanitizeHtmlToFragment(html);`,
      );
      runSanitize({ createElement: () => fakeTemplate }, "<p>test</p>");

      expect(removedTags).toEqual(["script", "iframe"]);
      expect(removedAttrs).toEqual(
        expect.arrayContaining([
          "p:onclick",
          "a:href",
          "img:src",
          "img:onerror",
          "form:formaction",
        ]),
      );
      expect(removedAttrs.filter((entry) => entry === "a:href")).toHaveLength(2);

      // Offline center upgrades
      expect(offlineHtml).toContain("new AbortController()");
      expect(offlineHtml).toContain("syncNativeBars");
      expect(offlineHtml).toContain("SystemBars.setStyle");
      expect(offlineHtml).toContain("offline-library/appearance.json");
      expect(offlineHtml).toContain("window.__psHandleNativeBack");
      expect(offlineHtml).toContain("ps-mobile-offline-scroll:");
      expect(offlineHtml).toContain('fetch("/__ps_reset_host", { method: "POST" })');
      expect(offlineHtml).toContain("networkStatusChange");
      expect(offlineHtml).toContain("prefers-reduced-motion: reduce");
      expect(offlineHtml).toContain("library-search");
      expect(offlineHtml).toContain("removeOfflineItem");

      // Boot shell shares the same safety invariants
      expect(indexHtml).not.toContain("readerBodyEl.innerHTML");
      expect(indexHtml).toContain("window.__psHandleNativeBack");
    } finally {
      rmSync(outDir, { recursive: true, force: true });
    }
  });

  it("hardens MainActivity, PowlShawClipboardPlugin, Manifest, FileProvider, Gradle, and ProGuard", () => {
    const mainActivity = readRepoFile(
      "apps/mobile/android/app/src/main/java/com/powlshaw/app/MainActivity.java",
    );
    // V2 local-first shell: single predictive-back callback, native plugins registered, zero remote V1 URL navigation
    expect(mainActivity).toContain("OnBackPressedCallback");
    expect(mainActivity).toContain("PowlShawDeviceBridgePlugin");
    expect(mainActivity).toContain("PowlShawInboundImportPlugin");
    expect(mainActivity).toContain("onRenderProcessGone");
    expect(mainActivity).toContain("CookieManager.getInstance().flush()");
    expect(mainActivity).not.toContain("https://powlshaw.com");
    expect(mainActivity).not.toContain("FLAG_SECURE");

    const clipboard = readRepoFile(
      "apps/mobile/android/app/src/main/java/com/powlshaw/app/PowlShawClipboardPlugin.java",
    );
    expect(clipboard).toContain("ioExecutor.execute");
    expect(clipboard).toContain("File.createTempFile");
    expect(clipboard).toContain("PowlShawAndroidUtils.isValidPngHeader");
    expect(clipboard).toContain("PowlShawAndroidUtils.stripBase64DataUrlPrefix");
    expect(clipboard).toContain("handleOnDestroy");

    const manifest = readRepoFile("apps/mobile/android/app/src/main/AndroidManifest.xml");
    expect(manifest).toContain('android:hardwareAccelerated="true"');
    expect(manifest).toContain('android:allowBackup="false"');
    expect(manifest).toContain('android:enableOnBackInvokedCallback="true"');
    expect(manifest).not.toContain("application/pdf");

    const shortcuts = readRepoFile("apps/mobile/android/app/src/main/res/xml/shortcuts.xml");
    // V2 cleans out conflicting V1 static shortcuts; dynamic shortcuts are managed by PowlShawDeviceBridgePlugin
    expect(shortcuts).toContain("<shortcuts");
    expect(shortcuts).not.toContain("offline_network");

    const filePaths = readRepoFile("apps/mobile/android/app/src/main/res/xml/file_paths.xml");
    expect(filePaths).not.toContain("<external-path");
    expect(filePaths).toContain('path="clipboard/"');
    expect(filePaths).toContain('path="shares/"');

    const buildGradle = readRepoFile("apps/mobile/android/app/build.gradle");
    expect(buildGradle).toContain("readMobilePackageVersion()");
    expect(buildGradle).toContain('localeFilters += ["zh", "en"]');

    const proguard = readRepoFile("apps/mobile/android/app/proguard-rules.pro");
    expect(proguard).toContain("@com.getcapacitor.annotation.CapacitorPlugin");
    expect(proguard).toContain("com.powlshaw.app.**");

    const gradleProps = readRepoFile("apps/mobile/android/gradle.properties");
    expect(gradleProps).toContain("org.gradle.parallel=true");
    expect(gradleProps).toContain("org.gradle.caching=true");

    const mobileWorkflow = readRepoFile(".github/workflows/mobile-release.yml");
    expect(mobileWorkflow).toContain("gradle/actions/setup-gradle@v4");
    expect(mobileWorkflow).toContain("./gradlew testDebugUnitTest --no-daemon");
  });

  it("coalesces concurrent Service Worker trimCache sweeps while preserving v4 invariants", () => {
    const sw = readRepoFile("apps/web/public/sw.js");
    expect(sw).toContain('CACHE_NAME = "powlshaw-static-v5"');
    expect(sw).toContain("let trimCachePending = null;");
    expect(sw).toContain("if (trimCachePending) return trimCachePending;");
    expect(sw).toContain("nonFontEvictable.concat(fontEvictable)");
    expect(sw).toContain("Failed to precache offline shell asset:");
    expect(sw.replace(/\/\*[\s\S]*?\*\//g, "")).not.toContain('"/api/');
  });

  it("avoids per-pixel React re-renders for pull-to-refresh and schedules background auto-cache during idle time", () => {
    const bridge = readRepoFile("apps/web/src/components/editorial/NativeAppBridge.tsx");
    expect(bridge).toContain("translate3d(-50%,");
    expect(bridge).toContain("offline-library/appearance.json");
    expect(bridge).toContain("pullRefreshingRef");
    expect(bridge).not.toContain("setPullOffset(");

    const syncHook = readRepoFile("apps/web/src/lib/ui/use-offline-reading-sync.ts");
    expect(syncHook).toContain("requestIdleCallback");
    expect(syncHook).toContain("cancelIdleCallback");
  });

  describe("offline center reader", () => {
    const readBuiltShell = () => {
      const outDir = mkdtempSync(resolve(tmpdir(), "powlshaw-shell-reader-"));
      try {
        execFileSync(process.execPath, [
          resolve(repoRoot, "apps/mobile/scripts/build-shell.mjs"),
          "--out-dir",
          outDir,
        ]);
        return readFileSync(resolve(outDir, "offline.html"), "utf8");
      } finally {
        rmSync(outDir, { recursive: true, force: true });
      }
    };
    /** Runs functions of the shipped script as they are, with the page state they need passed in. */
    const evaluate = <T>(html: string, names: string[], globals: Record<string, unknown>): T => {
      const sources = names.map((name) => {
        const source = new RegExp(`function ${name}\\([^)]*\\) \\{[\\s\\S]*?\\n        \\}`).exec(
          html,
        )?.[0];
        if (!source) throw new Error(`Missing ${name}`);
        return source;
      });
      const vars = [...html.matchAll(/var (NET_REASON\w*) = [[{][\s\S]*?\n        [\]}];/g)].map(
        (m) => m[0],
      );
      return new Function(
        ...Object.keys(globals),
        `${vars.join("\n")}\n${sources.join("\n")}\nreturn { ${names.join(", ")} };`,
      )(...Object.values(globals)) as T;
    };

    it("pins its inline script by hash and forbids every other script source", () => {
      const html = readBuiltShell();
      const csp = /Content-Security-Policy"\s+content="([^"]+)"/.exec(html)?.[1] ?? "";
      const script = /<script>([\s\S]*?)<\/script>/.exec(html)?.[1] ?? "";
      const digest = createHash("sha256").update(script).digest("base64");
      const scriptSrc = csp.split(";").find((part) => part.trim().startsWith("script-src"));
      expect(scriptSrc?.trim()).toBe(`script-src 'sha256-${digest}'`);
      expect(csp).toContain("object-src 'none'");
      expect(csp).toContain("base-uri 'none'");
    });

    it("offers the same three leadings as the site", () => {
      const html = readBuiltShell();
      const offered = [...html.matchAll(/\{ key: "(\w+)", label: "[^"]+", ratio: "([\d.]+)" \}/g)];
      expect(offered.map(([, key, ratio]) => [key, Number(ratio)])).toEqual(
        READING_LEADING_OPTIONS.map((option) => [option.key, Number(option.ratio)]),
      );
    });

    it("prefers Chromium's error name over the coarse WebView code and never echoes other text", () => {
      const { explainNetCode } = evaluate<{
        explainNetCode: (code: string, desc: string | null) => string;
      }>(readBuiltShell(), ["explainNetCode"], {});
      expect(explainNetCode("-1", "ERR_INTERNET_DISCONNECTED")).toContain("没有可用网络");
      expect(explainNetCode("-1", "ERR_QUIC_PROTOCOL_ERROR")).toContain("传输协议");
      expect(explainNetCode("-1", "ERR_NAME_NOT_RESOLVED")).toContain("DNS");
      expect(explainNetCode("-7", null)).toContain("中途被重置");
      expect(explainNetCode("-9", null)).toContain("重定向");
      expect(explainNetCode("-10", null)).toContain("协议");
      expect(explainNetCode("-15", null)).toContain("请求过多");
      expect(explainNetCode("<b>", "<script>")).not.toContain("<");
    });

    it("links only to chapters this account may read, nearest first", () => {
      const row = (order: number, extra = {}) => ({
        key: `work:long:c${order}`,
        kind: "work",
        chapterOrder: order,
        accessScope: "public",
        ...extra,
      });
      const mine = { accessScope: "member", ownerScope: "a" };
      const rows = [
        row(0),
        row(1),
        row(2, { accessScope: "member", ownerScope: "b" }),
        row(3, mine),
        row(9, { chapterOrder: undefined }),
        { ...row(2), key: "work:other:c2" },
      ];
      type Row = { key: string };
      const { findSiblings } = evaluate<{
        findSiblings: (
          item: unknown,
          scope: string | null,
        ) => { prev: { item: Row; gap: number } | null; next: { item: Row; gap: number } | null };
      }>(readBuiltShell(), ["seriesOf", "chapterOrderOf", "isOfflineItemVisible", "findSiblings"], {
        cachedLibraryItems: rows,
      });
      const signedIn = findSiblings(rows[1], "a");
      expect([signedIn.prev?.item.key, signedIn.next?.item.key, signedIn.next?.gap]).toEqual([
        "work:long:c0",
        "work:long:c3",
        2,
      ]);
      expect(findSiblings(rows[1], null).next).toBeNull();
      expect(findSiblings({ ...row(0), key: "work:single" }, "a")).toEqual({
        prev: null,
        next: null,
      });
    });
  });

  it("keeps the bottom nav clear of the soft keyboard and reports Link navigations", () => {
    const bridge = readRepoFile("apps/web/src/components/editorial/NativeAppBridge.tsx");
    for (const name of [
      "keyboardWillShow",
      "keyboardDidShow",
      "keyboardWillHide",
      "keyboardDidHide",
    ])
      expect(bridge).toContain(name);
    expect(bridge).toContain('addEventListener("touchcancel", cancelPull');
    expect(bridge).toContain("readingLeading");

    const css = readRepoFile("apps/web/src/styles/globals.css");
    const rule = 'html[data-ps-native-app="1"][data-ps-keyboard-open="1"]';
    expect(css).toContain(`${rule} .ps-app-bottom-nav {\n  display: none;`);
    expect(css).toContain(`${rule} {\n  --app-bottom-nav-h: 0px;`);

    expect(readRepoFile("apps/web/src/instrumentation-client.ts")).toContain(
      "export function onRouterTransitionStart",
    );
  });

  it("passes Chromium's error name on and breaks renderer crash loops", () => {
    const activity = readRepoFile(
      "apps/mobile/android/app/src/main/java/com/powlshaw/app/MainActivity.java",
    );
    expect(activity).toContain("PowlShawAndroidUtils.extractNetErrorToken(description)");
    expect(activity).toContain("PowlShawAndroidUtils.isRepeatedCrash(");
    expect(activity).toContain("savedInstanceState == null) dispatch(launch, true)");
    expect(activity).toContain("device.openShortcut(intent)");
    expect(activity).toContain("inbound.receive(intent");
  });
});
