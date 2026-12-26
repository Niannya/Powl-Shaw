/**
 * Run after serving apps/client/dist:
 * node tests/e2e/client-v3/qa-journey-playwright.mjs --url <origin> --out-dir <directory>
 * No account or external services required. Never submit, restore or export real data.
 */
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

const web = createRequire(new URL("../../../apps/web/package.json", import.meta.url));
const { chromium } = web("@playwright/test");
const { values } = parseArgs({
  options: { url: { type: "string" }, "out-dir": { type: "string" } },
});
const target = new URL(values.url ?? process.env.CLIENT_URL ?? "about:blank");
if (!["http:", "https:"].includes(target.protocol) || target.username || target.password) {
  throw new Error("Provide a served client URL via --url or CLIENT_URL without credentials.");
}
const output = resolve(values["out-dir"] ?? "client-v3-qa");
const dimensions = [
  [390, 844],
  [360, 800],
  [1280, 800],
  [1440, 900],
];
const fixtures = [
  { title: "潮汐手记", ext: "txt", mimeType: "text/plain", quote: "灯塔映在安静的海面上" },
  { title: "林间来信", ext: "md", mimeType: "text/markdown", quote: "晨光落在山间的小路上" },
];

function files() {
  return fixtures.map(({ title, ext, mimeType, quote }) => ({
    name: title + "." + ext,
    mimeType,
    buffer: Buffer.from(
      ["初见", "再访", "归途"]
        .map((heading, i) =>
          [
            ext === "md" ? "# " + heading : "第" + (i + 1) + "章 " + heading,
            quote + "，远处传来一声汽笛。",
            "我们沿着旧路慢慢往前走。",
            "风从窗外吹进来，翻动了桌上的书页。",
          ].join("\n"),
        )
        .join("\n"),
      "utf8",
    ),
  }));
}

// The browser port intentionally returns no Library works and has no native file
// picker cancellation. Use a separate context at the Tauri boundary for those flows.
// No selectors, component state, styles, or rendered content are patched.
function installIpc({ appearance, typography }) {
  const passage = "旧港的钟声响过，渔船沿着防波堤缓缓驶出。";
  const edition = {
    id: "edition",
    slug: "spring",
    title: "春季正赛",
    kind: "contest",
    theme: "春天",
    editionNumber: "1",
    workCount: 1,
  };
  const work = {
    id: "work",
    slug: "tide",
    title: "候潮小记",
    editionSlug: edition.slug,
    ordinal: "1",
    penName: "林舟",
    trackLabel: "短篇",
    wordCount: passage.length,
  };
  const content = {
    ...work,
    penNames: [work.penName],
    editionTitle: edition.title,
    allowBookshelf: false,
    sanitizedHtml: "<p>" + passage + "</p>",
    paragraphs: [{ id: "tide-0", index: 0, text: passage }],
    comments: [],
    toc: [],
    currentChapter: null,
    chapterSlug: null,
    sidenotes: [],
    backlinks: [],
    adjacent: { prev: null, next: null },
  };
  const posts = ["official_work", "personal_collection"].map((folioType, i) => ({
    id: "folio-" + i,
    kind: "folio",
    folioType,
    title: i ? "春日短篇集" : work.title,
    ...(i ? { linkedWorks: [work], entryCount: 1 } : { workSlug: work.slug }),
    summary: i ? "收录写在春天的短篇。" : "一座小港的早晨。",
    body: "春天的故事。",
    authorName: work.penName,
    authorAvatarUrl: null,
    categoryLabel: "",
    likeCount: 0,
    replyCount: 0,
    viewerLiked: false,
    createdAt: "2026-03-0" + (2 - i) + "T08:00:00Z",
    lastReplyAt: null,
    replies: [],
  }));
  let seq = 0;
  const callbacks = new Map();
  const audit = (window.qaIpc = {
    cancelled: 0,
    unknown: 0,
    workReads: 0,
    chrome: null,
    paperWrites: 0,
  });
  const empty = new Set([
    "library_list_groups",
    "library_list_shelf",
    "library_list_watch_roots",
    "reader_list_marks",
    "reader_list_bookmarks",
    "wishlist_list",
    "fonts_list_custom",
    "reading_list_lobby",
    "auth_list_devices",
    "inbox_list",
    "powlshaw_list_bulletins",
  ]);
  const responses = {
    prefs_get_appearance: appearance,
    prefs_get_typography: typography,
    auth_get_cached_session: null,
    auth_get_session: null,
    applock_get_config: {
      enabled: false,
      hasPin: false,
      biometricEnabled: false,
      idleLockSeconds: 300,
      privacyMaskOnBackground: false,
      hideTitleInShortcuts: false,
    },
    stats_get_summary: {
      totalMinutes: 0,
      monthActiveDays: 0,
      finishedCount: 0,
      notesCount: 0,
      days: [],
    },
    storage_get_usage: {
      localBooksBytes: 0,
      coReadingCacheBytes: 0,
      coverThumbnailsBytes: 0,
      ftsIndexBytes: 0,
    },
    byos_get_status: {
      available: true,
      connected: false,
      provider: null,
      endpointLabel: "",
      syncBookFiles: false,
      autoSyncOnLaunch: false,
      lastSyncAt: null,
      pendingOps: 0,
      conflicts: [],
    },
    byos_gdrive_take_pending_callback: { url: null },
    circle_list_feed: { items: [], hasMore: false },
    powlshaw_list_library_editions: [edition],
    // Keep one duplicate slug in the response to verify catalog deduplication.
    powlshaw_list_library_works: [work, { ...work, id: "work-duplicate" }],
    app_check_update: {
      status: "current",
      hasUpdate: false,
      currentVersion: "3.0.2",
      latestVersion: "3.0.2",
      tagName: "app-v3.0.2",
      title: "破晓",
      notesSummary: [],
      publishedAt: null,
      downloadUrl: null,
      releaseUrl: "",
    },
  };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
  window.__TAURI_INTERNALS__ = {
    metadata: {
      currentWindow: { label: "main" },
      currentWebview: { label: "main", windowLabel: "main" },
    },
    transformCallback(fn) {
      callbacks.set(++seq, fn);
      return seq;
    },
    unregisterCallback(id) {
      callbacks.delete(id);
    },
    async invoke(cmd, args = {}) {
      if (empty.has(cmd)) return [];
      if (Object.hasOwn(responses, cmd)) return structuredClone(responses[cmd]);
      switch (cmd) {
        case "plugin:event|listen":
          return ++seq;
        case "plugin:event|unlisten":
        case "back_intercept_set":
        case "selection_menu_set":
        case "volume_turn_set":
          return;
        case "chrome_apply":
          audit.chrome = args.state.surfaceHex.toLowerCase();
          return;
        case "prefs_save_typography":
          if (args.prefs.dayPaper !== typography.dayPaper) audit.paperWrites++;
          return;
        case "powlshaw_list_salon":
          return { items: args.kind === "folio" ? posts : [], hasMore: false };
        case "powlshaw_load_library_work":
          if (args.workSlug !== work.slug) return null;
          audit.workReads++;
          return content;
        case "backup_export_local":
          if (typeof args.includeOriginals !== "boolean") throw new Error("Missing backup scope");
          audit.cancelled++;
          return { status: "cancelled" };
        default:
          audit.unknown++;
          throw new Error("Unmapped QA command");
      }
    },
  };
}

const visible = (scope, selector) => scope.locator(selector).filter({ visible: true });
const exact = (scope, text) =>
  scope.getByText(text, { exact: true }).filter({ visible: true }).first();
const nav = (page) => visible(page, '[aria-label="主导航"]');
const modal = (page) => visible(page, "dialog[open]").last();
const go = (page, label) => nav(page).getByRole("button", { name: label, exact: true }).click();
async function settle(page) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));
  });
}
async function dismiss(page) {
  const dialog = modal(page);
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
}
async function background(locator) {
  return locator.evaluate((element) => {
    for (let item = element; item; item = item.parentElement) {
      const color = getComputedStyle(item).backgroundColor;
      if (color !== "rgba(0, 0, 0, 0)" && color !== "transparent") return color;
    }
    return "transparent";
  });
}

async function journeys(browser, width, height, dark) {
  const mobile = width < 640;
  const theme = dark ? "dk2" : "day";
  const key = width + "x" + height + "-" + theme;
  const result = { key, passed: 0, failures: [], screenshots: [], measurements: {} };
  let stage = "start",
    consoleErrors = 0,
    pageErrors = 0,
    external = 0;
  const check = (name, ok, actual) => {
    if (ok) result.passed++;
    else result.failures.push({ stage, name, ...(actual !== undefined && { actual }) });
  };
  async function assertShelfHasNoFocusOutlines(page) {
    const outlines = await page.evaluate(() => {
      const main = document.querySelector("main");
      const books = [...document.querySelectorAll("[data-shelf-book]")];
      const shelfAncestors = [...document.querySelectorAll('[tabindex="-1"]')].filter((element) =>
        books.some((book) => element.contains(book)),
      );
      const describe = (element) => {
        if (!element) return { found: false };
        const style = getComputedStyle(element);
        return {
          found: true,
          outlineStyle: style.outlineStyle,
          outlineWidth: style.outlineWidth,
          outlineColor: style.outlineColor,
        };
      };
      return {
        main: describe(main),
        shelfAncestors: shelfAncestors.map(describe),
      };
    });
    check(
      "main has no focus rectangle",
      outlines.main.found && outlines.main.outlineStyle === "none",
      outlines.main,
    );
    check(
      "bookshelf focus ancestors have no focus rectangles",
      outlines.shelfAncestors.every((outline) => outline.outlineStyle === "none"),
      outlines.shelfAncestors,
    );
  }
  const appearance = {
    themePreference: dark ? "dark" : "light",
    interfacePaper: "gallery",
    paperMist: false,
    largeText: false,
  };
  const typography = {
    dayPaper: "default",
    nightPaper: "obsidian",
    extraDim: 0,
    pageTurnMode: "scroll",
    fontSizePx: 18,
    lineHeight: 1.85,
    marginPreset: "standard",
    fontKey: "default",
    usePublisherStyles: false,
    writingDirection: "horizontal",
    twoColumnDesktop: false,
    oneHandNextOnly: false,
    // Exercise immersive reading. User-enabled running titles are independent of the HUD.
    showHeaderFooterMeta: false,
    immersiveHideStatusBar: false,
    volumeKeyTurn: false,
    defaultHighlightStyle: "fill",
  };
  const shellColor = dark ? "rgb(11, 11, 12)" : "rgb(246, 246, 245)";
  const contextOptions = {
    viewport: { width, height },
    hasTouch: mobile,
    isMobile: mobile,
    deviceScaleFactor: 1,
    locale: "zh-CN",
    reducedMotion: "reduce",
    colorScheme: dark ? "dark" : "light",
    serviceWorkers: "block",
  };
  async function capture(page, name, failed = false) {
    await settle(page);
    const quality = await page.evaluate(
      ({ coarse }) => {
        const roots = [
          document.documentElement,
          document.body,
          ...document.querySelectorAll("main,dialog[open],dialog[open] .ps-drawer-scroll"),
        ];
        const overflow = Math.max(0, ...roots.map((root) => root.scrollWidth - root.clientWidth));
        const visible = (element) => {
          const style = getComputedStyle(element);
          return (
            Boolean(element.getClientRects().length) &&
            style.display !== "none" &&
            style.visibility !== "hidden"
          );
        };
        const controls = [
          ...document.querySelectorAll(
            "button,a[href],input,select,textarea,[role=button],[role=checkbox],[role=radio],[role=switch],[role=tab]",
          ),
        ].filter(visible);
        const smallTargets = controls.filter((element) => {
          if (element instanceof HTMLInputElement && /^(checkbox|radio)$/.test(element.type)) {
            const label = element.closest("label");
            if (
              label &&
              Math.min(label.getBoundingClientRect().width, label.getBoundingClientRect().height) >=
                44
            )
              return false;
          }
          const box = element.getBoundingClientRect();
          return box.width < 44 || box.height < 44;
        });
        const alpha = (color) => {
          const canvas = document.createElement("canvas");
          canvas.width = 1;
          canvas.height = 1;
          const context = canvas.getContext("2d");
          if (!context) return 0;
          context.clearRect(0, 0, 1, 1);
          context.fillStyle = color || "transparent";
          context.fillRect(0, 0, 1, 1);
          return context.getImageData(0, 0, 1, 1).data[3] / 255;
        };
        const dialogs = [...document.querySelectorAll("dialog[open]")].map((dialog) => {
          const panel = dialog.querySelector(".ps-sheet-panel,.ps-dialog-panel") || dialog;
          const style = getComputedStyle(panel);
          return alpha(style.backgroundColor) * Number(style.opacity || 1);
        });
        return {
          overflow,
          smallTargets: coarse ? smallTargets.length : 0,
          smallTargetSamples: coarse
            ? smallTargets.slice(0, 5).map((element) => ({
                tag: element.tagName.toLowerCase(),
                role: element.getAttribute("role"),
                label: element.getAttribute("aria-label"),
              }))
            : [],
          transparentDialogs: dialogs.filter((value) => value < 0.99).length,
          dialogAlphas: dialogs,
        };
      },
      { coarse: mobile },
    );
    result.measurements.maxHorizontalOverflow = Math.max(
      result.measurements.maxHorizontalOverflow ?? 0,
      quality.overflow,
    );
    check(name + " horizontal overflow", quality.overflow === 0, quality.overflow);
    if (mobile)
      check(
        name + " coarse targets >=44x44",
        quality.smallTargets === 0,
        quality.smallTargetSamples,
      );
    check(name + " open dialogs opaque", quality.transparentDialogs === 0, quality.dialogAlphas);
    const filename = key + "-" + name + (failed ? "-failure" : "") + ".png";
    await page.screenshot({
      path: join(output, filename),
      animations: "disabled",
      caret: "hide",
      scale: "css",
    });
    result.screenshots.push(filename);
  }
  async function step(page, name, action) {
    stage = name;
    try {
      await action();
      check(name + " completed", true);
    } catch (error) {
      // Never include browser output, page markup or URLs in the report.
      check(
        name + " completed",
        false,
        error?.name === "TimeoutError" ? "timeout" : "interaction failed",
      );
      await capture(page, name, true).catch(() => check("failure screenshot", false));
      await page.reload({ waitUntil: "domcontentloaded" }).catch(() => {});
    }
  }
  async function session(native, run) {
    stage = native ? "ipc-start" : "browser-start";
    const context = await browser.newContext(contextOptions);
    try {
      await context.route("**/*", (route) => {
        if (new URL(route.request().url()).origin === target.origin) return route.continue();
        external++;
        return route.abort();
      });
      // A saved, non-white shelf paper must not leak into the Library.
      if (native)
        await context.addInitScript(installIpc, {
          appearance,
          typography: { ...typography, dayPaper: "warm" },
        });
      else
        await context.addInitScript(
          ({ appearance, typography }) => {
            localStorage.setItem("ps_v3_color_scheme", appearance.themePreference);
            localStorage.setItem("ps_v3_appearance", JSON.stringify(appearance));
            localStorage.setItem("ps_v3_typography", JSON.stringify(typography));
          },
          { appearance, typography },
        );
      const page = await context.newPage();
      page.setDefaultTimeout(6000);
      page.setDefaultNavigationTimeout(15000);
      page.on("console", (message) => {
        if (message.type() === "error") consoleErrors++;
      });
      page.on("pageerror", () => pageErrors++);
      await page.goto(target.href, { waitUntil: "domcontentloaded" });
      await nav(page).waitFor();
      await page
        .locator('html[data-paper="gallery"][data-theme="' + appearance.themePreference + '"]')
        .waitFor({ state: "attached" });
      const shell = await page.evaluate(() => ({
        page: getComputedStyle(document.documentElement)
          .getPropertyValue("--bg-page")
          .trim()
          .toLowerCase(),
        coarse: matchMedia("(pointer: coarse)").matches,
      }));
      check(
        "effective shell color",
        (dark ? ["#0b0b0c", "#121315"] : ["#f6f6f5"]).includes(shell.page) ||
          shell.page === shellColor,
        shell.page,
      );
      check("pointer mode", shell.coarse === mobile);
      await run(page);
    } catch (error) {
      check("session", false, error?.name === "TimeoutError" ? "timeout" : "failed");
      const page = context.pages()[0];
      if (page) await capture(page, stage, true).catch(() => check("session screenshot", false));
    } finally {
      await context.close();
    }
  }

  async function inspectShelf(page, name) {
    const shelf = page.getByRole("region", { name: "书架", exact: true });
    await shelf.waitFor();
    const metrics = await shelf.evaluate((root) => {
      const nodes = [
        ...root.querySelectorAll(
          "button, [role=button], a[href], .ps-book-tile, [data-shelf-book], [data-shelf-book] img, section",
        ),
      ].filter((n) => n.getClientRects().length);
      const controls = nodes.filter((n) => n.matches("button,[role=button],a[href]"));
      const maxRadius = Math.max(
        0,
        ...nodes.flatMap((n) => {
          const s = getComputedStyle(n);
          return [
            s.borderTopLeftRadius,
            s.borderTopRightRadius,
            s.borderBottomLeftRadius,
            s.borderBottomRightRadius,
          ].map(parseFloat);
        }),
      );
      return {
        controls: controls.length,
        maxRadius,
        small: controls.filter((n) => {
          const r = n.getBoundingClientRect();
          return r.width < 44 || r.height < 44;
        }).length,
        hero: [...root.querySelectorAll("section svg")].filter(
          (n) => !n.closest("button,a,[data-shelf-book]"),
        ).length,
        slogan: root.textContent.includes("让第一本书留下第一道光"),
      };
    });
    check("no decorative hero or slogan", !metrics.hero && !metrics.slogan, metrics.hero);
    check(
      "publication controls use <=6px corners",
      metrics.controls > 0 && metrics.maxRadius <= 6,
      metrics.maxRadius,
    );
    if (mobile) check("coarse targets >=44x44", metrics.small === 0, metrics.small);
    await capture(page, name);
  }
  async function inspectModal(page) {
    const box = modal(page);
    await box.waitFor();
    await settle(page);
    const info = await box.evaluate((dialog) => {
      const panel = dialog.querySelector(".ps-sheet-panel,.ps-dialog-panel");
      const scrim = dialog.querySelector(".ps-sheet-scrim");
      const alpha = (css) => {
        const ctx = document.createElement("canvas").getContext("2d");
        ctx.fillStyle = css.backgroundColor;
        ctx.fillRect(0, 0, 1, 1);
        return (ctx.getImageData(0, 0, 1, 1).data[3] / 255) * Number(css.opacity);
      };
      const panelAlpha = panel ? alpha(getComputedStyle(panel)) : 0;
      const backdropAlpha = alpha(getComputedStyle(dialog, "::backdrop"));
      const sheetScrimAlpha = scrim ? alpha(getComputedStyle(scrim)) : 0;
      return {
        panelAlpha,
        backdropAlpha,
        sheetScrimAlpha,
        jargon: /\b(?:BYOS|SQLite|Tauri|PKCE|FTS5|SQLCipher)\b|[{}]/i.test(dialog.innerText),
      };
    });
    check("opaque modal surface", info.panelAlpha >= 0.99, info.panelAlpha);
    const effectiveScrimAlpha = Math.max(info.backdropAlpha, info.sheetScrimAlpha);
    check("D-002 backdrop opacity", effectiveScrimAlpha >= 0.35 && effectiveScrimAlpha <= 0.85, {
      effectiveScrimAlpha,
      backdropAlpha: info.backdropAlpha,
      sheetScrimAlpha: info.sheetScrimAlpha,
    });
    check("plain language", !info.jargon);
    return box;
  }

  async function read(page, book) {
    const prefix = book.ext + "-";
    await page.locator("[data-shelf-book]").filter({ hasText: book.title }).first().click();
    const root = visible(page, ".ps-reader-root");
    const line = visible(root, "[data-para-index]").filter({ hasText: book.quote }).first();
    await line.waitFor();
    const hud = root.locator(".reader-top");
    async function togglePoint() {
      const point = await line.evaluate((paragraph) => {
        const canvas = paragraph.closest(".reader-canvas");
        const stage = paragraph.closest(".reader-stage");
        if (!canvas || !stage) return null;
        const canvasBox = canvas.getBoundingClientRect();
        const paragraphBox = paragraph.getBoundingClientRect();
        const footer = canvas.querySelector(".reader-finis");
        const footerTop = footer?.getBoundingClientRect().top ?? canvasBox.bottom;
        const x = Math.min(innerWidth - 1, Math.max(1, innerWidth / 2));
        const candidates = [
          paragraphBox.top + paragraphBox.height / 2,
          canvasBox.top + canvasBox.height * 0.28,
          canvasBox.top + canvasBox.height * 0.2,
          canvasBox.top + canvasBox.height * 0.36,
        ];
        for (const candidate of candidates) {
          const y = Math.min(
            innerHeight - 1,
            canvasBox.bottom - 1,
            footerTop - 24,
            Math.max(canvasBox.top + 1, candidate),
          );
          if (y <= canvasBox.top || y >= footerTop - 8) continue;
          const target = document.elementFromPoint(x, y);
          if (
            !target ||
            !stage.contains(target) ||
            target.closest(
              "a,button,[role='button'],input,select,textarea,[contenteditable='true']",
            )
          )
            continue;
          return { x, y };
        }
        return null;
      });
      if (!point) throw new Error("No safe reader HUD toggle point");
      return point;
    }
    async function toggle(show) {
      if ((await hud.isVisible()) === show) return;
      const point = await togglePoint();
      if (mobile) await page.touchscreen.tap(point.x, point.y);
      else await page.mouse.click(point.x, point.y);
      await hud.waitFor({ state: show ? "visible" : "hidden" });
    }
    await toggle(false);
    await settle(page);
    const painted = await line.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const css = getComputedStyle(el);
      return (
        r.width > 0 &&
        r.height > 0 &&
        r.top < innerHeight &&
        r.bottom > 0 &&
        css.color !== "transparent" &&
        Number(css.opacity) > 0 &&
        el.innerText.trim().length > 0
      );
    });
    check("nonblank reader", painted);
    const ghosts = await root
      .locator(
        ".reader-hud,.reader-scrubber,.reader-running,.reader-folio,.reader-ghost,.ps-hud-top,.ps-hud-bottom",
      )
      .count();
    check("hidden HUD leaves no ghost elements", ghosts === 0, ghosts);
    check(
      "no quiet hairline",
      (await root.locator('.reader-filament,[data-quiet="true"]').count()) === 0,
    );
    await capture(page, prefix + "reader");
    await toggle(true);
    const buttons = root.locator(".reader-scrubber-step");
    await buttons.first().waitFor();
    const symmetry = await buttons.evaluateAll((nodes) => {
      if (nodes.length !== 2) return false;
      const [left, right] = nodes;
      const a = left.getBoundingClientRect(),
        b = right.getBoundingClientRect();
      const start = left.innerText.trim(),
        end = right.innerText.trim();
      const arrow = (node, first) => {
        const icon = first ? node.firstElementChild : node.lastElementChild;
        if (!icon?.matches("svg") || !icon.getBoundingClientRect().width) return false;
        const range = new Range();
        const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
        for (let text = walker.nextNode(); text; text = walker.nextNode()) {
          if (!text.textContent.includes("章")) continue;
          range.selectNodeContents(text);
          const r = range.getBoundingClientRect(),
            x = icon.getBoundingClientRect();
          return first ? x.right <= r.left + 1 : x.left >= r.right - 1;
        }
        return false;
      };
      return (
        Math.abs(a.width - b.width) < 1 &&
        a.height === b.height &&
        a.y === b.y &&
        ((start === "上一章" && arrow(left, true)) || /^‹\s*上一章$/.test(start)) &&
        ((end === "下一章" && arrow(right, false)) || /^下一章\s*›$/.test(end))
      );
    });
    check("symmetric previous and next chapter controls", symmetry);
    await capture(page, prefix + "hud");
    await toggle(false);
    // Use Chromium's actual Selection and Range. The reader observes selectionchange
    // and computes its own UTF-16 spans and dock placement, including on touch.
    const selected = await line.evaluate((el, quote) => {
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let text = walker.nextNode(); text; text = walker.nextNode()) {
        const start = text.data.indexOf(quote);
        if (start < 0) continue;
        const selection = window.getSelection();
        selection.setBaseAndExtent(text, start, text, start + quote.length);
        return selection.toString() === quote;
      }
      return false;
    }, book.quote);
    check("select exact passage", selected);
    const dock = visible(page, '.reader-selection[aria-label="选区操作"]');
    await dock.waitFor();
    await settle(page);
    const dockMetrics = await dock.evaluate((element) => {
      const capsule = element.querySelector(".ps-dock-capsule");
      const dots = [...element.querySelectorAll(".ps-ink-dot")];
      const radius = capsule ? parseFloat(getComputedStyle(capsule).borderTopLeftRadius) : 0;
      return {
        radius,
        dots: dots.map((dot) => {
          const box = dot.getBoundingClientRect();
          const style = getComputedStyle(dot);
          return {
            width: box.width,
            height: box.height,
            radius: parseFloat(style.borderTopLeftRadius),
          };
        }),
      };
    });
    check(
      "SelectionDock uses a rounded floating island",
      dockMetrics.radius >= 10,
      dockMetrics.radius,
    );
    check(
      "SelectionDock ink dots are circular",
      dockMetrics.dots.length > 0 &&
        dockMetrics.dots.every(
          (dot) => Math.abs(dot.width - dot.height) < 0.5 && dot.radius >= dot.width / 2 - 0.5,
        ),
      dockMetrics.dots,
    );
    const free = await dock.evaluate((el) => {
      const selection = getSelection();
      if (!selection?.rangeCount || selection.isCollapsed) return false;
      const r = el.getBoundingClientRect();
      return (
        r.width > 0 &&
        r.height > 0 &&
        r.left >= 0 &&
        r.top >= 0 &&
        r.right <= innerWidth &&
        r.bottom <= innerHeight &&
        [...selection.getRangeAt(0).getClientRects()].every(
          (s) => r.right <= s.left || r.left >= s.right || r.bottom <= s.top || r.top >= s.bottom,
        )
      );
    });
    check("SelectionDock clear of selected text and viewport edges", free);
    await capture(page, prefix + "selection");
    await exact(dock, "书摘图").click();
    const dialog = await inspectModal(page);
    const actions = ["分享图片", "复制图片", "保存图片"];
    await exact(dialog, book.quote).waitFor();
    await dialog.locator("button:enabled").filter({ hasText: "保存图片" }).waitFor();
    for (const label of actions) {
      const action = dialog.getByRole("button", { name: label, exact: true });
      check(label, (await action.isVisible()) && (await action.isEnabled()));
    }
    const paperLabels = ["素白", "暖纸", "墨黑", "浅青"];
    check(
      "excerpt paper palette uses the four named surfaces",
      (await dialog.getByRole("group", { name: "纸色", exact: true }).count()) === 1 &&
        (
          await Promise.all(
            paperLabels.map(async (label) =>
              dialog.getByRole("button", { name: label, exact: true }).isVisible(),
            ),
          )
        ).every(Boolean),
    );
    await capture(page, prefix + "excerpt");
    await dismiss(page);
    await toggle(true);
    await root.getByRole("button", { name: "更多阅读选项", exact: true }).click();
    await root.getByRole("button", { name: "读完藏书票", exact: true }).click();
    const finisDialog = await inspectModal(page);
    const bookplate = finisDialog.locator("svg.reader-bookplate");
    const bookplateMetrics = await bookplate.evaluate((svg) => ({
      paths: svg.querySelectorAll("path").length,
      width: svg.getBoundingClientRect().width,
      height: svg.getBoundingClientRect().height,
    }));
    check(
      "finish bookplate renders the Sun-Bird SVG emblem",
      bookplateMetrics.paths >= 4 && bookplateMetrics.width > 0 && bookplateMetrics.height > 0,
      bookplateMetrics,
    );
    check(
      "finish bookplate keeps the four paper surfaces",
      (
        await Promise.all(
          ["素白", "暖纸", "墨黑", "浅青"].map(async (label) =>
            finisDialog.getByRole("button", { name: label, exact: true }).isVisible(),
          ),
        )
      ).every(Boolean),
    );
    await capture(page, prefix + "finis");
    await dismiss(page);
    await toggle(true);
    await root.getByRole("button", { name: "排版", exact: true }).click();
    const typoDialog = page.locator("dialog.ps-drawer[open]").last();
    await typoDialog.waitFor();
    const typoPanel = typoDialog.locator(".ps-sheet-panel.reader-drawer").first();
    await typoPanel.waitFor();
    const typoRadius = await typoPanel.evaluate((element) =>
      parseFloat(getComputedStyle(element).borderTopLeftRadius),
    );
    check("typography drawer has an 18px mobile sheet", !mobile || typoRadius >= 17.5, typoRadius);
    const paperSwatches = typoDialog.getByRole("group", { name: "纸色选项", exact: true });
    check(
      "typography drawer exposes paper swatches",
      (await paperSwatches.isVisible()) && (await paperSwatches.getByRole("button").count()) >= 4,
    );
    await capture(page, prefix + "typo");
    await typoDialog.getByRole("button", { name: "关闭排版与纸色", exact: true }).click();
    const returnToShelf = root.getByRole("button", { name: "返回书架" });
    if (!(await returnToShelf.isVisible())) await toggle(true);
    await returnToShelf.click();
    await nav(page).waitFor();
    await assertShelfHasNoFocusOutlines(page);
  }

  async function circle(page) {
    await go(page, "共读");
    const switcher = visible(page, '[aria-label="共读分区"]');
    const strip = page.locator('[aria-label="筛选动态"]');
    async function geometry() {
      await settle(page);
      return switcher.evaluate((node) => {
        const header = node.closest("header");
        return [header, header.querySelector("h1"), node].map((el) => {
          const r = el.getBoundingClientRect();
          return { x: r.x, w: r.width };
        });
      });
    }
    await switcher.waitFor();
    const room = await geometry();
    await capture(page, "room");
    await exact(switcher, "书友圈").click();
    await strip.waitFor();
    const feed = await geometry();
    check(
      "书单 filter label",
      (await exact(strip, "书单").isVisible()) && !(await exact(strip, "精选书单").count()),
    );
    const before = await strip.evaluate((el) => {
      const max = el.scrollWidth - el.clientWidth;
      el.scrollLeft = Math.min(61, max);
      return { max, left: el.scrollLeft };
    });
    if (before.max > 0) check("filter actually scrolled", before.left > 0);
    await capture(page, "circle");
    await exact(switcher, "共读室").click();
    await strip.waitFor({ state: "hidden" });
    const again = await geometry();
    await exact(switcher, "书友圈").click();
    await strip.waitFor();
    const back = await geometry();
    const left = await strip.evaluate((el) => el.scrollLeft);
    const delta = (field) =>
      Math.max(
        ...[feed, again, back].flatMap((row) =>
          row.map((b, i) => Math.abs(b[field] - room[i][field])),
        ),
      );
    const dx = delta("x"),
      dw = delta("w");
    result.measurements.circle = {
      dx,
      dw,
      scrollMax: before.max,
      leftBefore: before.left,
      leftAfter: left,
    };
    check("dx === 0", dx === 0, dx);
    check("no width squeeze", dw === 0, dw);
    check("filter scrollLeft restored", left === before.left, left);
    await capture(page, "circle-return");
  }

  async function salon(page) {
    await go(page, "破晓");
    const sections = page.locator('[aria-label="展厅分类"]');
    await exact(sections, "合集").click();
    const filter = page.locator('select[aria-label="筛选合集"]');
    await filter.waitFor();
    const rows = page.locator(".ps-salon-entry[data-preview]");
    const kickers = rows.locator(".ps-salon-kicker");
    await rows.nth(1).waitFor();
    const filterOptions = await filter.locator("option").allTextContents();
    check(
      "collection filter options",
      ["全部", "个人发布", "个人合集"].every((label) => filterOptions.includes(label)),
      filterOptions,
    );
    check("个人发布", await exact(kickers, "个人发布").isVisible());
    check("个人合集", await exact(kickers, "个人合集").isVisible());
    check("no official picks", (await page.getByText("官方精选").count()) === 0);
    check("no essay composer on collections", (await exact(page, "写随笔").count()) === 0);
    const separation = await rows.evaluateAll((nodes) => {
      const [a, b] = nodes.map((n) => n.getBoundingClientRect());
      const gap = Math.max(b.top - a.bottom, b.left - a.right);
      const edge = Math.min(
        ...nodes.map((n) => {
          const s = getComputedStyle(n);
          return s.borderLeftStyle === "none" || s.borderLeftColor === "rgba(0, 0, 0, 0)"
            ? 0
            : parseFloat(s.borderLeftWidth);
        }),
      );
      return { gap, edge };
    });
    result.measurements.salon = separation;
    check(
      "separate entries with accent edge",
      separation.gap >= 0 && separation.edge >= 2,
      separation,
    );
    await capture(page, "salon");
    await filter.selectOption({ label: "个人合集" });
    await rows.nth(1).waitFor({ state: "detached" });
    check(
      "collection filter",
      (await filter.inputValue()) === "personal_collection" &&
        (await rows.count()) === 1 &&
        (await exact(kickers, "个人合集").isVisible()),
    );
    await capture(page, "salon-collections");
  }

  async function library(page) {
    await go(page, "破晓");
    await exact(page.locator('[aria-label="破晓分区"]'), "文库").click();
    const searchToggle = page.getByRole("button", { name: "搜索破晓内容", exact: true });
    check(
      "library search starts collapsed",
      (await searchToggle.getAttribute("aria-expanded")) === "false",
    );
    await searchToggle.click();
    const searchInput = page.locator('input[placeholder="搜索篇名或笔名"]');
    check("library search expands with the catalog placeholder", await searchInput.isVisible());
    const closeSearch = page.getByRole("button", { name: "关闭搜索", exact: true });
    await closeSearch.click();
    await searchInput.waitFor({ state: "hidden" });
    const work = page.locator(".ps-library-entry").filter({ hasText: "候潮小记" }).first();
    await work.waitFor();
    const catalogTrigger = page.locator(".ps-library-edition-trigger");
    check(
      "library deduplicates repeated work slugs",
      (await page.locator(".ps-library-entry").count()) === 1,
    );
    check(
      "library count header reports one distinct work",
      await catalogTrigger.getByText("全部作品 · 1", { exact: true }).isVisible(),
    );
    await settle(page);
    const shell = async () =>
      page.evaluate(() => {
        const root = document.documentElement;
        return [
          root.dataset.paper,
          root.dataset.theme,
          getComputedStyle(root).getPropertyValue("--bg-page").trim(),
          getComputedStyle(document.body).backgroundColor,
          getComputedStyle(document.querySelector("main") ?? root).backgroundColor,
        ];
      });
    const before = await shell();
    const behind = await background(page.locator('[aria-label="破晓分区"]'));
    await capture(page, "library");
    await work.click();
    const dialog = page.locator("dialog[data-ps-library-reader][open]");
    const prose = dialog
      .getByText("旧港的钟声响过", { exact: false })
      .filter({ visible: true })
      .first();
    await prose.waitFor();
    await settle(page);
    const paper = await background(prose);
    result.measurements.library = { paper, behind };
    // Gallery is the shell. The Library uses its own white day or Obsidian night paper.
    check(
      dark ? "Library Obsidian" : "Library pure white",
      dark
        ? ["rgb(21, 21, 20)", "rgb(21, 22, 24)"].includes(paper)
        : paper === "rgb(255, 255, 255)",
      paper,
    );
    const readerChrome = await page.evaluate(() => window.qaIpc.chrome);
    check(
      "Library system chrome matches paper",
      dark
        ? ["#151514", "rgb(21, 21, 20)", "#151618", "rgb(21, 22, 24)"].includes(readerChrome)
        : readerChrome === "#ffffff",
      readerChrome,
    );
    check("work loaded via IPC", await page.evaluate(() => window.qaIpc.workReads > 0));
    await capture(page, "library-reading");
    await dialog.getByRole("button", { name: "返回", exact: true }).click();
    await dialog.waitFor({ state: "hidden" });
    await work.waitFor();
    await settle(page);
    const after = await shell();
    const { chrome, paperWrites } = await page.evaluate(() => window.qaIpc);
    check("Library exit restores system chrome", chrome === (dark ? "#0b0b0c" : "#f6f6f5"), chrome);
    check("Library leaves saved shelf paper intact", paperWrites === 0, paperWrites);
    const restored = await background(page.locator('[aria-label="破晓分区"]'));
    check(
      "Library exit restores shell paper and theme",
      JSON.stringify(before) === JSON.stringify(after) && restored === behind,
      restored,
    );
    await capture(page, "library-return");
  }

  await session(false, async (page) => {
    await step(page, "shelf-empty", async () => {
      await exact(page, "书架还是空的").waitFor();
      check("zero books", (await page.locator("[data-shelf-book]").count()) === 0);
      const emptyShelf = await page.evaluate(() => {
        const heading = [...document.querySelectorAll("h2")].find(
          (node) => node.textContent?.trim() === "书架还是空的",
        );
        const hero = heading?.closest("section");
        const shelf = document.querySelector('[aria-label="书架"]');
        const header = shelf?.querySelector("header");
        const canvas = document.createElement("canvas").getContext("2d");
        const normalize = (value) => {
          if (!canvas) return value;
          canvas.fillStyle = value;
          return canvas.fillStyle;
        };
        const pageToken = getComputedStyle(document.documentElement)
          .getPropertyValue("--bg-page")
          .trim();
        const heroBackground = hero ? getComputedStyle(hero).backgroundColor : "";
        return {
          headerHeight: header?.getBoundingClientRect().height ?? 0,
          heroBackground,
          pageToken,
          transparent: heroBackground === "transparent" || heroBackground === "rgba(0, 0, 0, 0)",
          matchesPage: normalize(heroBackground) === normalize(pageToken),
        };
      });
      check("empty bookshelf keeps its 56px header", emptyShelf.headerHeight >= 56, emptyShelf);
      check(
        "empty bookshelf hero follows --bg-page without a white slab",
        emptyShelf.transparent || emptyShelf.matchesPage,
        emptyShelf,
      );
      await inspectShelf(page, "shelf-empty");
    });
    await step(page, "shelf-import", async () => {
      const [chooser] = await Promise.all([
        page.waitForEvent("filechooser"),
        exact(page, "导入本地电子书").click(),
      ]);
      await chooser.setFiles(files());
      await page.locator("[data-shelf-book]").nth(1).waitFor();
      await page.reload({ waitUntil: "domcontentloaded" });
      for (const { title } of fixtures)
        await page.locator("[data-shelf-book]").filter({ hasText: title }).first().waitFor();
      check("two persisted imports", (await page.locator("[data-shelf-book]").count()) === 2);
      const importButton = page.getByRole("button", { name: "导入", exact: true }).first();
      await importButton.waitFor();
      const importControl = await importButton.evaluate((button) => {
        const rect = button.getBoundingClientRect();
        return {
          text: button.innerText.trim(),
          width: rect.width,
          height: rect.height,
          arictia: button.matches(".ps-arictia-btn"),
        };
      });
      check("populated shelf import is a routine button", !importControl.arictia, importControl);
      check(
        "populated shelf import has full text and a coarse target",
        importControl.text === "导入" && importControl.width >= 44 && importControl.height >= 44,
        importControl,
      );
      const viewSort = page.getByRole("button", { name: "视图与排序", exact: true }).first();
      check(
        "bookshelf view and sort control is merged",
        (await viewSort.isVisible()) &&
          (await page.getByRole("button", { name: "排序书架", exact: true }).count()) === 0,
      );
      await inspectShelf(page, "shelf-populated");
      await assertShelfHasNoFocusOutlines(page);
    });
    for (const book of fixtures) await step(page, "read-" + book.ext, () => read(page, book));
    await step(page, "circle", () => circle(page));
  });

  await session(true, async (page) => {
    await step(page, "salon", () => salon(page));
    await step(page, "library", () => library(page));
    await step(page, "profile", async () => {
      await go(page, "我的");
      await exact(page, "跨设备云同步").waitFor();
      await exact(page, "本机书架").waitFor();
      check("guest profile has no 破 initial", (await exact(page, "破").count()) === 0);
      await exact(page, "关于 PowlShaw").waitFor();
      const profileSwitch = page.locator('.profile-switch [role="switch"]').first();
      await profileSwitch.waitFor();
      const switchMetrics = await profileSwitch.evaluate((button) => {
        const track = button.querySelector(":scope > span");
        const thumb = track?.firstElementChild;
        const trackBox = track?.getBoundingClientRect();
        const thumbBox = thumb?.getBoundingClientRect();
        return {
          trackWidth: trackBox?.width ?? 0,
          trackHeight: trackBox?.height ?? 0,
          trackRadius: track ? parseFloat(getComputedStyle(track).borderTopLeftRadius) : 0,
          thumbWidth: thumbBox?.width ?? 0,
          thumbHeight: thumbBox?.height ?? 0,
          thumbRadius: thumb ? parseFloat(getComputedStyle(thumb).borderTopLeftRadius) : 0,
        };
      });
      check(
        "WarmSwitch renders a rounded pill track",
        switchMetrics.trackWidth >= 44 &&
          switchMetrics.trackHeight >= 26 &&
          switchMetrics.trackRadius >= switchMetrics.trackHeight / 2,
        switchMetrics,
      );
      check(
        "WarmSwitch renders a circular thumb",
        Math.abs(switchMetrics.thumbWidth - switchMetrics.thumbHeight) < 0.5 &&
          switchMetrics.thumbRadius >= switchMetrics.thumbWidth / 2 - 0.5,
        switchMetrics,
      );
      check(
        "no fake sync success",
        !(await page.getByText(/同步成功|已与云盘同步|备份已导出/).count()),
      );
      await capture(page, "profile");
    });
    for (const [id, title] of [
      ["sync", "跨设备云同步"],
      ["notes", "全部笔记与书摘"],
      ["backup", "导出本地备份"],
    ]) {
      await step(page, id, async () => {
        await go(page, "我的");
        await exact(page, title).click();
        const dialog = await inspectModal(page);
        const text = await dialog.innerText();
        if (id === "sync") {
          check(
            "cloud setup explains personal storage",
            /个人云盘/.test(text) && /进度/.test(text) && /笔记/.test(text),
          );
          check("disconnected status", !/已连接|已与云盘同步|同步成功/.test(text));
          const driveConnect = dialog.getByRole("button", {
            name: "一键连接 Google Drive",
            exact: true,
          });
          await driveConnect.waitFor();
          const driveControl = await driveConnect.evaluate((button) => ({
            arictia: button.matches(".ps-arictia-btn"),
            visible: Boolean(button.getClientRects().length),
          }));
          check("Google Drive connect is immediately visible", driveControl.visible, driveControl);
          check("Google Drive connect is a routine button", !driveControl.arictia, driveControl);
        } else if (id === "notes") {
          check("honest empty notes", /还没有笔记|暂无笔记/.test(text) && /划线|选中/.test(text));
        } else {
          check("backup scope", /进度/.test(text) && /笔记/.test(text) && /原书|原文件/.test(text));
          await capture(page, "backup");
          await exact(dialog, "导出备份").click();
          await dialog.getByText(/已取消导出|导出已取消/).waitFor();
          check("picker cancelled once", await page.evaluate(() => window.qaIpc.cancelled === 1));
          check(
            "no success or failure on cancel",
            !/备份已导出|导出成功|导出失败/.test(await dialog.innerText()),
          );
        }
        await capture(page, id === "backup" ? "backup-cancel" : id);
        await dismiss(page);
      });
    }
    const unknown = await page.evaluate(() => window.qaIpc.unknown);
    check("no unmapped IPC commands", unknown === 0, unknown);
  });
  stage = "runtime";
  check(
    "zero horizontal overflow",
    result.measurements.maxHorizontalOverflow === 0,
    result.measurements.maxHorizontalOverflow,
  );
  result.measurements.errors = { consoleErrors, pageErrors, external };
  check("console errors", consoleErrors === 0, consoleErrors);
  check("page errors", pageErrors === 0, pageErrors);
  check("external requests", external === 0, external);
  return result;
}

await mkdir(output, { recursive: true });
const report = {
  sources: {
    browser: ["shelf", "txt", "md", "circle"],
    fixtureIpc: ["salon", "library", "profile", "sync", "notes", "backup"],
  },
  runs: [],
  complete: false,
};
const save = () => writeFile(join(output, "qa-report.json"), JSON.stringify(report) + "\n", "utf8");
const executablePath = [
  process.env.CHROME_PATH,
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
].find((p) => p && existsSync(p));
let browser;
try {
  browser = await chromium.launch({ headless: true, ...(executablePath && { executablePath }) });
  for (const [width, height] of dimensions) {
    for (const dark of [false, true]) {
      const run = await journeys(browser, width, height, dark);
      report.runs.push(run);
      if (run.failures.length) process.exitCode = 1;
      console.log(
        run.key,
        run.passed + " passed",
        run.failures.length + " failed",
        run.screenshots.length + " PNGs",
      );
      await save();
    }
  }
  const expectedRuns = dimensions.length * 2;
  report.complete =
    report.runs.length === expectedRuns &&
    report.runs.every(({ failures }) => failures.length === 0);
  if (!report.complete) process.exitCode = 1;
} catch {
  process.exitCode = 1;
  report.error = browser ? "Browser run interrupted" : "Chromium launch failed";
} finally {
  await browser?.close().catch(() => {
    process.exitCode = 1;
  });
  await save();
}
