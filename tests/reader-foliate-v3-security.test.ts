import { existsSync, readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import ts from "typescript";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser, Page } from "../node_modules/.pnpm/node_modules/playwright-core";
import { buildCanonicalParagraph } from "@powlshaw/reader-core";
import { readerCsp, readerResourceUrl } from "@powlshaw/reader-foliate";

const root = resolve("packages/reader-foliate");
it("pins the MIT subset and never enables scripts or PDF", () => {
  const folder = join(root, "vendor/foliate-js");
  const read = (name: string) => readFileSync(join(folder, name), "utf8");
  expect(read("LICENSE")).toMatch(/MIT License[\s\S]*John Factotum/);
  expect(JSON.parse(read("UPSTREAM_PIN.json"))).toMatchObject({
    commit: "78914aef4466eb960965702401634c2cb348e9b1",
    license: "MIT",
  });
  const names = readdirSync(folder, { recursive: true, encoding: "utf8" });
  for (const file of names) {
    expect(file).not.toMatch(/pdf/i);
    expect(read(file)).not.toMatch(/allow-scripts|pdf\.js|\.\.\/\.\.\/src\//i);
  }
  for (const name of ["paginator.js", "fixed-layout.js"])
    expect(read(name)).toContain("'sandbox', 'allow-same-origin'");
  for (const name of readdirSync(join(root, "src"))) {
    expect(readFileSync(join(root, "src", name), "utf8")).not.toMatch(/allow-scripts|innerHTML/);
  }
});

it("limits URLs and CSP to the correct platform origin", () => {
  for (const platform of ["windows", "android", "ios", "macos", "linux"] as const) {
    const origin = ["android", "windows"].includes(platform)
      ? "http://psreader.localhost"
      : "psreader://localhost";
    expect(readerResourceUrl(platform, "s-1", "images/a b.png")).toBe(
      origin + "/v3/s-1/images/a%20b.png",
    );
    const directives = readerCsp(platform).split("; ");
    for (const key of [
      "default-src",
      "script-src",
      "connect-src",
      "object-src",
      "base-uri",
      "form-action",
    ])
      expect(directives).toContain(key + " 'none'");
    expect(directives).toContain("img-src " + origin);
    expect(directives).toContain("font-src " + origin);
  }
  for (const path of [
    "../x",
    "a/./x",
    "%2e%2e/x",
    "a\\x",
    "//evil",
    "a?x",
    "a#x",
    "javascript:x",
    "data:text/html,x",
  ])
    expect(() => readerResourceUrl("ios", "s", path)).toThrow();
  expect(() => readerResourceUrl("ios", "../s", "image")).toThrow();
});

declare global {
  interface Window {
    readerV3: typeof import("@powlshaw/reader-foliate");
  }
}

const hostile = `<!doctype html><html><head><base href="https://evil/"><meta http-equiv="refresh" content="0;url=https://evil"><style>@import "https://evil";p{background:url(https://evil)}</style></head><body><p onclick="window.__TAURI__()" style="background:url(https://evil)">甲🌙<a epub:type="noteref" href="#n">1</a><ruby>乙<rt>yi</rt></ruby></p><aside id="n" epub:type="footnote">注释</aside><script>window.__TAURI__()</script><img onerror="window.__TAURI__()" src="https://evil"><img src="data:text/html,bad"><svg onload="window.__TAURI__()"><script>bad()</script></svg><a href="j&#97;vascript:bad()">丙</a><iframe src="https://evil"></iframe><object data="https://evil"></object><embed src="https://evil"><form action="https://evil">bad</form></body></html>`;

describe("B0 prototype 3 in a real sandbox", () => {
  let browser: Browser, page: Page;
  const failures: string[] = [];
  beforeAll(async () => {
    const web = createRequire(resolve("apps/web/package.json"));
    const { chromium } = web(
      "@playwright/test",
    ) as typeof import("../node_modules/.pnpm/node_modules/playwright-core");
    const executablePath = [
      process.env.CHROME_PATH,
      "C:/Program Files/Google/Chrome/Application/chrome.exe",
      "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
      "/usr/bin/chromium",
      "/usr/bin/google-chrome",
    ].find((p) => p && existsSync(p));
    browser = await chromium.launch(executablePath ? { executablePath } : {});
    page = await browser.newPage();
    page.on("pageerror", (e) => failures.push(e.message));
    // Serve only the trusted ES modules, transpiled in memory. No dev server or filesystem output.
    const modules = new Map<string, string>();
    for (const name of readdirSync(join(root, "src"))) {
      const source = readFileSync(join(root, "src", name), "utf8");
      modules.set(
        "https://localhost/" + name,
        ts.transpileModule(source, {
          compilerOptions: {
            target: ts.ScriptTarget.ES2022,
            module: ts.ModuleKind.ESNext,
          },
        }).outputText,
      );
    }
    await page.route("**/*", (route) => {
      const url = route.request().url();
      if (url === "https://localhost/")
        return route.fulfill({
          contentType: "text/html",
          body: '<!doctype html><body><script type="module">import * as api from "/index.ts";window.readerV3=api</script></body>',
        });
      const body = modules.get(url);
      if (body) return route.fulfill({ contentType: "text/javascript", body });
      failures.push(url);
      return route.abort();
    });
    await page.goto("https://localhost/");
  }, 30000);
  afterAll(async () => {
    await browser?.close();
    expect(failures).toEqual([]);
  });

  it("drops active content before either renderer and indexes pure notes", async () => {
    const result = await page.evaluate((source) => {
      const { nodes, footnotes } = window.readerV3.sanitizeChapter(source);
      const images = window.readerV3.sanitizeChapter('<img onerror="bad()" src="img/a.png">');
      return { nodes, notes: [...footnotes], images: images.nodes };
    }, hostile);
    expect(JSON.stringify(result)).not.toMatch(
      /script|onerror|onload|iframe|object|embed|form|base|meta|evil|data:text|@import|url\(|__TAURI__|svg|bad/i,
    );
    expect(buildCanonicalParagraph(result.nodes).canonicalText).toBe("甲🌙乙丙");
    expect(result.notes).toEqual([["n", [expect.objectContaining({ text: "注释" })]]]);
    expect(result.images).toEqual([
      { type: "element", tag: "img", image: "img/a.png", children: [] },
    ]);
  });

  it("recognizes one-sided footnote metadata without treating ordinary links as notes", async () => {
    const result = await page.evaluate(() => {
      const { nodes, footnotes } = window.readerV3.sanitizeChapter(
        '<p id="section"><a href="#section">正文</a><sup><a href="#n">①</a></sup><a role="doc-noteref" href="#m">②</a></p><aside id="n" role="doc-footnote">甲</aside><div id="m">乙</div>',
      );
      return { nodes, ids: [...footnotes.keys()] };
    });
    expect(result.ids).toEqual(["n", "m"]);
    expect(buildCanonicalParagraph(result.nodes).canonicalText).toBe("正文");
  });

  it("cannot resurrect a revoked opening session on a late load", async () => {
    const result = await page.evaluate(async () => {
      const host = document.createElement("main");
      document.body.append(host);
      const revoked: string[] = [];
      const reader = new window.readerV3.TrustedReaderController<number>({
        host,
        platform: "linux",
        revokeResources: (id) => revoked.push(id),
        layout: {
          capture: () => 1,
          reindex: () => {},
          restore: () => {},
          refreshAnnotations: () => {},
        },
      });
      const start = reader.open("pending", "<p>正文</p>").then(
        () => "ready",
        () => "cancelled",
      );
      const opening = reader.sessionLifecycle;
      reader.revoke();
      reader.revoke();
      reader.close();
      const status = await start;
      return {
        opening,
        status,
        revoked,
        empty: !host.firstChild,
        session: reader.sessionId,
        lifecycle: reader.sessionLifecycle,
        input: reader.inputMode,
      };
    });
    expect(result).toEqual({
      opening: "opening",
      status: "cancelled",
      revoked: ["pending"],
      empty: true,
      session: null,
      lifecycle: "revoked",
      input: "blocked",
    });
  });

  it("keeps one live document through 100 overlay cycles, reflows and synchronous revocation", async () => {
    const result = await page.evaluate(async (source) => {
      const host = document.createElement("main");
      document.body.append(host);
      const log: string[] = [];
      const reader = new window.readerV3.TrustedReaderController<string>({
        host,
        platform: "windows",
        revokeResources: (id) => log.push("revoke:" + id),
        layout: {
          capture: ({ leaves }) => {
            for (const [id, node] of leaves) {
              const range = node.ownerDocument.createRange();
              range.selectNodeContents(node);
              if (range.getBoundingClientRect().bottom > 0) return id;
            }
            throw new Error("No visible anchor");
          },
          reindex: (_, rev) => log.push("index:" + rev),
          restore: ({ leaves }, id) => {
            leaves.get(id)?.parentElement?.scrollIntoView();
            log.push("restore:" + id);
          },
          refreshAnnotations: () => log.push("refresh"),
        },
      });
      const mode = await reader.open("session_1", source);
      const frame = host.querySelector("iframe")!;
      const doc = frame.contentDocument!;
      const snapshot = () => [reader.sessionId, reader.iframeInstanceId, reader.firstVisibleAnchor];
      const before = snapshot();
      let disruptions = 0;
      for (let i = 0; i < 100; i++) {
        for (const state of ["overlay", "selecting", "editing", "reading"] as const) {
          reader.setInputMode(state);
          if (
            reader.inputMode !== state ||
            reader.renderVisibility !== "visible" ||
            !frame.isConnected ||
            frame.contentDocument !== doc ||
            !frame.getClientRects().length ||
            getComputedStyle(frame).visibility !== "visible" ||
            !doc.body.getClientRects().length
          )
            disruptions++;
        }
      }
      reader.applyPaperTheme({ paper: "#fffafa", ink: "#221111" });
      const paperRevision = reader.layoutRevision;
      await Promise.all([
        reader.applyTypographyTransaction({ fontSize: 21 }),
        reader.applyTypographyTransaction({ margin: 12 }),
      ]);
      const style = doc.defaultView!.getComputedStyle(doc.body);
      const after = snapshot();
      const checks = {
        mode,
        before,
        after,
        disruptions,
        paperRevision,
        layoutRevision: reader.layoutRevision,
        size: style.fontSize,
        paper: style.backgroundColor,
        margin: style.paddingLeft,
        sameDocument: frame.contentDocument === doc,
        sandbox: frame.getAttribute("sandbox"),
        text: doc.body.textContent,
        displayNoneCount: reader.displayNoneCount,
        hidden: reader.visibilityTransitionsToHidden,
      };
      reader.resourceUrl("a.png");
      reader.revoke();
      let blocked = false;
      try {
        reader.resourceUrl("a.png");
      } catch {
        blocked = true;
      }
      return {
        ...checks,
        log,
        blocked,
        life: reader.sessionLifecycle,
        input: reader.inputMode,
        removed: !frame.isConnected,
      };
    }, hostile);
    expect(result.before).toEqual(["session_1", expect.any(Number), expect.any(String)]);
    expect(result.after).toEqual(result.before);
    expect(result).toMatchObject({
      mode: "iframe",
      disruptions: 0,
      paperRevision: 0,
      layoutRevision: 2,
      size: "21px",
      paper: "rgb(255, 250, 250)",
      margin: "12px",
      sameDocument: true,
      sandbox: "allow-same-origin",
      text: "甲🌙1乙yi丙",
      displayNoneCount: 0,
      hidden: 0,
      blocked: true,
      life: "revoked",
      input: "blocked",
      removed: true,
    });
    expect(result.log).toEqual([
      "index:1",
      "restore:" + result.before[2],
      "refresh",
      "index:2",
      "restore:" + result.before[2],
      "refresh",
      "revoke:session_1",
    ]);
  });

  it("falls back on event failure and cancels reflow if a book is taken down while fonts load", async () => {
    const result = await page.evaluate(async (source) => {
      const host = document.createElement("main");
      document.body.append(host);
      const log: string[] = [];
      let release!: () => void;
      const wait = new Promise<void>((resolve) => {
        release = resolve;
      });
      const reader = new window.readerV3.TrustedReaderController<number>({
        host,
        platform: "ios",
        revokeResources: (id) => log.push(id),
        probe(frame) {
          // Reproduce lost click delivery while leaving DOM access intact.
          const create = frame.contentDocument!.createElement.bind(frame.contentDocument!);
          frame.contentDocument!.createElement = (tag: string) => {
            const element = create(tag);
            element.click = () => {};
            return element;
          };
          return window.readerV3.detectIframeInteractionMode(frame);
        },
        layout: {
          capture: () => 1,
          waitForFonts: () => {
            log.push("fonts");
            return wait;
          },
          reindex: () => log.push("index"),
          restore: () => log.push("restore"),
          refreshAnnotations: () => log.push("refresh"),
        },
      });
      const mode = await reader.open("shadow_1", source);
      const shadow = host.firstElementChild!.shadowRoot!;
      const text = shadow.textContent;
      const unsafe = shadow.querySelector(
        "script,iframe,object,embed,svg,form,base,meta,[onerror],[onload],[onclick],[href],[src]",
      );
      const update = reader.applyTypographyTransaction({ fontSize: 22 }).then(
        () => "done",
        () => "aborted",
      );
      await Promise.resolve();
      reader.revoke();
      release();
      return { mode, text, unsafe: !!unsafe, log, state: await update, empty: !host.firstChild };
    }, hostile);
    expect(result).toEqual({
      mode: "shadow",
      text: "甲🌙1乙yi丙",
      unsafe: false,
      log: ["fonts", "shadow_1"],
      state: "aborted",
      empty: true,
    });
  });
});
