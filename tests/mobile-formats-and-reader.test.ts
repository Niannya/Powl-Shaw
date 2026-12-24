import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { expect, it, vi } from "vitest";
import { createTextLocator, dotsOverlap } from "@powlshaw/contracts";
import {
  importBook,
  decodeTxtChaptersFromBytes,
  streamingSha256,
  redecodeTxtBook,
  txtParagraphs,
} from "../apps/mobile/src/formats/importer";
import { inspectMobi, mobiText } from "../apps/mobile/src/formats/mobi-gate";
import { clusterDroplets } from "../apps/mobile/src/reader/chebyshev-clusters";
import { handleReaderKey } from "../apps/mobile/src/reader/keyboard-turner";
import { NativeReaderController } from "../apps/mobile/src/reader/native-controller";
import { hostPort, type ReaderEvent } from "../apps/mobile/src/reader/protocol";

const native = vi.hoisted(() => ({
  openNativeReader: vi.fn(),
  hasNativeReader: () => true,
  PowlShawReaderHost: { runSecurityProbe: vi.fn() },
}));
vi.mock("../apps/mobile/src/native/reader-host", () => native);

it("falls back from C to A′, closes the previous session and drops stale events", async () => {
  const seen = vi.fn(),
    send = vi.fn(),
    close = vi.fn();
  const controller = new NativeReaderController(seen);
  const frame = { ownerDocument: new EventTarget() } as unknown as HTMLIFrameElement;
  const options = {
    partition: "personal" as const,
    bookId: "a",
    contentRevision: 1,
    frame,
    source: source(utf("book")),
    chapterPaths: ["index.html", "second.html"],
  };
  native.PowlShawReaderHost.runSecurityProbe.mockResolvedValue({
    planC: true,
    generationInvalidated: true,
  });
  native.openNativeReader
    .mockRejectedValueOnce(new Error("handshake"))
    .mockResolvedValue({ send, close });
  await controller.open(options);
  expect(native.openNativeReader.mock.calls.map(([request]) => request.plan)).toEqual([
    "C",
    "A-prime",
  ]);
  const old = native.openNativeReader.mock.calls[1]![2] as (event: ReaderEvent) => void;
  old({ type: "opened" });
  controller.chapter(1);
  expect(send).toHaveBeenLastCalledWith(
    expect.objectContaining({
      type: "navigate",
      position: expect.objectContaining({ spineItemId: "second.html" }),
    }),
  );
  await controller.open({ ...options, bookId: "b" });
  expect(close).toHaveBeenCalledOnce();
  const footnote = { type: "footnoteTap", runs: [{ type: "text", text: "注" }] } as const;
  old(footnote);
  expect(seen).not.toHaveBeenCalledWith(footnote);
  const current = native.openNativeReader.mock.calls[2]![2] as (event: ReaderEvent) => void;
  current(footnote);
  expect(seen).toHaveBeenCalledWith(footnote);
  controller.close();
  expect(close).toHaveBeenCalledTimes(2);
});

async function collect<T>(stream: AsyncIterable<T>) {
  const values: T[] = [];
  for await (const value of stream) values.push(value);
  return values;
}
const utf = (s: string) => new TextEncoder().encode(s);
function source(data: Uint8Array) {
  return {
    size: data.length,
    read: vi.fn(async (offset: number, length: number) => data.slice(offset, offset + length)),
  };
}
const unsupported = { code: "UNSUPPORTED_FORMAT", message: "此文件暂不支持" };
function palm(text = utf("abc"), compression = 1, encrypted = 0, length = text.length) {
  const data = new Uint8Array(376 + text.length);
  const view = new DataView(data.buffer);
  data.set(utf("BOOKMOBI"), 60);
  view.setUint16(76, 2);
  view.setUint32(78, 96);
  view.setUint32(86, 376);
  view.setUint16(96, compression);
  view.setUint32(100, length);
  view.setUint16(104, 1);
  view.setUint16(106, 4096);
  view.setUint16(108, encrypted);
  data.set(utf("MOBI"), 112);
  view.setUint32(116, 264);
  view.setUint32(124, 65001);
  view.setUint32(132, 6);
  data.set(text, 376);
  return data;
}
it("hashes every byte including padding boundaries using bounded reads", async () => {
  for (const n of [0, 1, 55, 56, 63, 64, 65536, 196673]) {
    const data = Uint8Array.from({ length: n }, (_, i) => i % 251);
    const file = source(data);
    expect(await streamingSha256(file)).toBe(createHash("sha256").update(data).digest("hex"));
    expect(file.read.mock.calls.every(([, n]) => n <= 65536)).toBe(true);
  }
});
it("streams BOM, CRLF, chapter headings and absolute byte ranges across blocks", async () => {
  const prefix = "\ufeff第一章 开始\r\n";
  const long = "a".repeat(65535 - utf(prefix).length) + "𠮷";
  const file = source(utf(prefix + long + "\r第二章\n完"));
  const progress: number[] = [];
  const result = await importBook(file, "a.TXT", { onProgress: (e) => progress.push(e.percent) });
  if (result.format !== "txt") throw new Error();
  expect(result.stableIdentity).toMatch(/^sha256:[0-9a-f]{64}$/);
  expect(progress.at(-1)).toBe(100);
  expect(progress).toEqual([...progress].sort((a, b) => a - b));
  expect(result.chapters.map((c) => c.title)).toEqual(["第一章 开始", "第二章"]);
  const rows = await collect(result.paragraphs());
  expect(rows[1]).toMatchObject({
    text: long,
    sourceByteStart: utf(prefix).length,
    sourceByteEnd: 65539,
  });
  expect(rows.at(-1)?.text).toBe("完");
  const le = source(Buffer.from("\ufeff甲\n乙", "utf16le"));
  expect((await collect(txtParagraphs(le, "utf-16le")))[1]).toMatchObject({
    text: "乙",
    sourceByteStart: 6,
    sourceByteEnd: 8,
  });
});
it("maps Big5 and four-byte GB18030 through read boundaries, including split CRLF", async () => {
  for (const [encoding, bytes] of [
    ["big5", [164, 164]],
    ["gb18030", [0x90, 0x30, 0x81, 0x30]],
  ] as const) {
    const data = new Uint8Array(2 * 65536 + 2).fill(65);
    data.set(bytes, 65535);
    data.set([13, 10, 66], 2 * 65536 - 1);
    const result = await collect(txtParagraphs(source(data), encoding));
    expect(result[0]!.text.slice(65535, 65537)).toBe(encoding === "big5" ? "中A" : "𐀀");
    expect(result[1]).toMatchObject({ sourceByteStart: 131073, sourceByteEnd: 131074, text: "B" });
  }
  const data = Uint8Array.of(254, 255, 0, 65, 0, 10, 0, 66);
  expect((await collect(txtParagraphs(source(data), "utf-16be")))[1]!.text).toBe("B");
});
it("previews three windows, swaps once after staging and keeps lost mark semantics", async () => {
  const file = source(
    Uint8Array.from([...Array(2500).fill([164, 164, 164, 229, 13, 10]).flat(), 65]),
  );
  const mark = {
    kind: "underline",
    style: "wavy",
    color: "green",
    note: "n",
    quote: "いゅ",
    locator: createTextLocator("いゅ", 0, 2, 4, { sourceByteStart: 6, sourceByteEnd: 10 }),
  };
  const old = {
    generation: 7,
    marks: [
      mark,
      { ...mark, quote: "gone", locator: createTextLocator("gone", 0, 4) },
      { ...mark, quote: "A", locator: createTextLocator("A", 0, 1, 2500) },
    ],
  };
  const order: string[] = [];
  const swap = vi.fn(() => {
    order.push("swap");
  });
  const next = await redecodeTxtBook(file, "big5", old, {
    preview: (windows) => {
      expect(windows.map((w) => w.percent)).toEqual([0, 50, 98]);
      expect(windows[0]?.big5.startsWith("中文")).toBe(true);
      expect(windows[0]?.gb18030.startsWith("いゅ")).toBe(true);
      order.push("preview");
    },
    stage: async () => {
      order.push("stage");
    },
    swap,
  });
  expect(order).toEqual(["preview", "stage", "swap"]);
  expect(next.generation).toBe(8);
  expect(next.paragraphs[1]?.text).toBe("中文");
  expect(next.marks[0]).toMatchObject({
    anchor_state: "bound",
    locator: { paragraphIndex: 1, startUtf16: 0, endUtf16: 2 },
  });
  expect(next.marks[1]).toMatchObject({ ...old.marks[1], anchor_state: "needs_relocation" });
  expect(next.marks[2]?.anchor_state).toBe("bound");
  await expect(
    redecodeTxtBook(file, "gb18030", old, {
      stage: async () => {
        throw Error("disk");
      },
      swap,
    }),
  ).rejects.toThrow("disk");
  const cancellation = new AbortController();
  await expect(
    redecodeTxtBook(file, "gb18030", old, {
      stage: async () => cancellation.abort(),
      signal: cancellation.signal,
      swap,
    }),
  ).rejects.toMatchObject({ name: "AbortError" });
  expect(swap).toHaveBeenCalledTimes(1);
  expect(old.generation).toBe(7);
});
it("expands PalmDOC overlapping references and rejects forged lengths and records", async () => {
  const file = source(palm(Uint8Array.of(97, 98, 99, 128, 27), 2, 0, 9));
  expect((await collect(mobiText(file))).join("")).toBe("abcabcabc");
  expect((await importBook(file, "book.mobi")).format).toBe("mobi");
  for (const data of [
    palm(undefined, 1, 1),
    palm(undefined, 17480),
    palm(undefined, 1, 0, 33554433),
    palm(Uint8Array.of(128, 0), 2),
    palm().slice(0, 90),
  ]) {
    await expect(importBook(source(data), "x.azw3")).rejects.toMatchObject(unsupported);
  }
  const simpleKf8 = palm();
  const header = new DataView(simpleKf8.buffer);
  header.setUint32(96 + 36, 8);
  header.setUint32(96 + 172, 0xffffffff);
  expect((await importBook(source(simpleKf8), "x.azw3")).format).toBe("mobi");
  header.setUint32(96 + 248, 4);
  await expect(importBook(source(simpleKf8), "x.azw3")).rejects.toMatchObject(unsupported);
  const large = { ...file, size: 64 * 1024 * 1024 + 1 };
  await expect(inspectMobi(large)).rejects.toMatchObject(unsupported);
  await expect(
    importBook({ ...large, size: 512 * 1024 * 1024 + 1 }, "x.txt"),
  ).rejects.toMatchObject(unsupported);
});
it.each([
  ["a.pdf", "abc"],
  ["a.txt", "%PDF-1"],
  ["a.cbz", "Rar!"],
  ["a.cbr", "abc"],
])("rejects %s / %s", async (name, data) => {
  await expect(importBook(source(utf(data)), name)).rejects.toMatchObject(unsupported);
});
const point = (x: number, y: number, paragraphIndex = 0) => ({ x, y, column: 0, paragraphIndex });
const viewport = { width: 400, height: 900 };
it("clusters diagonals, filters unsafe hit boxes and respects hidden/private/chapter notes", () => {
  const dots = [
    point(90, 100),
    { ...point(130, 140, 1), count: 99 },
    point(41, 300),
    point(90, 10),
    point(180, 350),
    point(200, 480, -1),
    { ...point(200, 560), visibility: "private_self" as const },
  ];
  const options = { ...viewport, hinge: { left: 200, right: 208, top: 0, bottom: 900 } };
  expect(clusterDroplets(dots, options).clusters.map((c) => c.label)).toEqual(["99+"]);
  expect(clusterDroplets(dots, { ...options, hideSharedBubbles: true })).toEqual({
    clusters: [],
    fallbackFooterCount: 0,
  });
});
it("keeps dialogue local and rechecks displaced centroids across columns", () => {
  const { clusters, fallbackFooterCount } = clusterDroplets(
    Array.from({ length: 28 }, (_, i) => point(100, 50 + i * 28, i)),
    viewport,
  );
  expect(clusters.length).toBeGreaterThan(8);
  expect(clusters.reduce((n, c) => n + c.count, fallbackFooterCount)).toBe(28);
  for (const [i, a] of clusters.entries())
    for (const b of clusters.slice(i + 1)) expect(dotsOverlap(a, b)).toBe(false);
  expect(
    clusterDroplets([point(80, 100), point(80, 142), { ...point(80, 148), column: 1 }], viewport)
      .fallbackFooterCount,
  ).toBe(1);
});
it("maps keyboard and Bluetooth keys, yielding to event target and active controls", () => {
  const run = (
    key: string,
    vertical = false,
    oneHandMode = false,
    focus = false,
    target = false,
  ) => {
    const control = { closest: () => ({}) };
    const preventDefault = vi.fn();
    const result = handleReaderKey(
      { key, preventDefault, target: target ? control : null } as unknown as KeyboardEvent,
      { writingMode: vertical ? "vertical-rl" : "horizontal-tb", oneHandMode },
      focus ? (control as unknown as Element) : null,
    );
    expect(preventDefault).toHaveBeenCalledTimes(result ? 1 : 0);
    return result;
  };
  expect(
    ["ArrowRight", "ArrowLeft", " ", "PageDown", "PageUp", "b", "Escape"].map((k) => run(k)),
  ).toEqual(["next", "previous", "next", "next", "previous", "bookmark", "close"]);
  expect(run("ArrowLeft", true)).toBe("next");
  expect(run("ArrowRight", true)).toBe("previous");
  expect(run("ArrowRight", true, true)).toBe("next");
  expect(run("ArrowLeft", false, true)).toBe("next");
  expect(run(" ", false, false, true)).toBeUndefined();
  expect(run("b", false, false, false, true)).toBeUndefined();
});
it("admits only bounded layout fields", () => {
  const postMessage = vi.fn();
  const port = hostPort(
    { sessionId: "s", generation: 1 },
    { postMessage, listen: () => () => {}, close() {} },
    () => {},
  );
  const layout = {
    type: "layout",
    fontSize: 18,
    lineHeight: 1.8,
    paper: "p",
    columns: 1,
    writingMode: "vertical-rl",
    fontFamily: "Noto Serif SC",
    marginPx: 20,
    pageMode: "scroll",
  } as const;
  port.send(layout, 1);
  port.send({ ...layout, marginPx: -1 }, 2);
  port.send({ ...layout, fontFamily: "url(x)" }, 3);
  expect(postMessage).toHaveBeenCalledTimes(1);
});

const web = createRequire(resolve("apps/web/package.json"));
const mobile = createRequire(resolve("apps/mobile/package.json"));
const { zipSync } = web("fflate") as typeof import("../apps/web/node_modules/fflate");
function epub(fixed: boolean, illustration?: Uint8Array, spine = "a") {
  return Array.from(
    zipSync({
      mimetype: utf("application/epub+zip"),
      "META-INF/container.xml": utf(
        '<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
      ),
      "content.opf": utf(
        '<package xmlns="http://www.idpf.org/2007/opf" version="3.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Test</dc:title><meta property="rendition:layout">' +
          (fixed ? "pre-paginated" : "reflowable") +
          '</meta></metadata><manifest><item id="a" href="a.xhtml" media-type="application/xhtml+xml"/>' +
          (illustration
            ? '<item id="pic" href="art.png" media-type="image/png"/><item id="style" href="style.css" media-type="text/css"/>'
            : "") +
          `</manifest><spine><itemref idref="${spine}"/></spine></package>`,
      ),
      ...(illustration
        ? { "art.png": illustration, "style.css": utf("pre { white-space: pre-wrap }") }
        : {}),
      "a.xhtml": [
        utf(
          illustration
            ? '<html xmlns="http://www.w3.org/1999/xhtml"><head><link rel="stylesheet" href="style.css"/></head><body>' +
                (fixed
                  ? '<svg xmlns="http://www.w3.org/2000/svg"><image href="art.png"/></svg>'
                  : '<h1>Title</h1><blockquote><em>verse</em></blockquote><pre>a\nb</pre><a href="#fn">1</a><aside id="fn">Note</aside><img src="art.png" onerror="bad()"/><img src="https://invalid.example/"/><script>bad()</script>') +
                "</body></html>"
            : '<html xmlns="http://www.w3.org/1999/xhtml"><body><p>' +
                (fixed ? "第一行到这里结束之后还有第二行。" : "甲乙𠮷丙丁".repeat(1000)) +
                "</p></body></html>",
        ),
        { level: 0 },
      ],
    }),
  );
}
it("imports EPUB, MD, PalmDOC and comics and measures paginated and scrolling glyphs in Chromium", async () => {
  const { build } = mobile(
    "vite",
  ) as typeof import("../apps/mobile/node_modules/vite/dist/node/index.js");
  const root = resolve("apps/mobile");
  const result = await build({
    root,
    configFile: false,
    publicDir: false,
    logLevel: "error",
    resolve: { alias: { "@powlshaw/contracts": resolve("packages/contracts/src/index.ts") } },
    plugins: [
      {
        name: "reader-test",
        enforce: "pre",
        transform(code: string, id: string) {
          if (id.endsWith("/reader/native-controller.ts"))
            return (
              code +
              '\nexport {importBook} from "../formats/importer";export {handleReaderKey} from "./keyboard-turner";'
            );
        },
      },
    ],
    build: {
      write: false,
      lib: {
        entry: resolve(root, "src/reader/native-controller.ts"),
        formats: ["iife"],
        name: "Api",
      },
      target: "es2022",
    },
  });
  const buildResult = Array.isArray(result) ? result[0] : result;
  if (!buildResult || !("output" in buildResult)) throw Error();
  const chunk = buildResult.output.find(
    (c: { type: string; isEntry?: boolean }) => c.type === "chunk" && c.isEntry,
  );
  if (chunk?.type !== "chunk") throw Error();
  const { chromium } = web(
    "@playwright/test",
  ) as typeof import("../node_modules/.pnpm/node_modules/playwright-core");
  const executablePath = [
    process.env.CHROME_PATH,
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "/usr/bin/chromium",
  ].find((s) => s && existsSync(s));
  const browser = await chromium.launch(executablePath ? { executablePath } : {});
  try {
    const page = await browser.newPage();
    await page.route("https://localhost/", (route) =>
      route.fulfill({ contentType: "text/html", body: "<!doctype html><body></body>" }),
    );
    await page.goto("https://localhost/");
    const failures: string[] = [];
    page.on("pageerror", (err) => failures.push(err.message));
    await page.addScriptTag({ content: chunk.code });
    const sharp = mobile("sharp") as typeof import("../apps/mobile/node_modules/sharp").default;
    const png = (width: number, height: number) =>
      sharp({ create: { width, height, channels: 3, background: "white" } })
        .png()
        .toBuffer();
    const illustration = await png(116, 100);
    const comic = Array.from(
      zipSync({
        "1.png": illustration,
        "2.png": await png(115, 100),
        "3.png": await png(100, 220),
        "4.png": await png(100, 260),
      }),
    );
    const data = await page.evaluate(
      async ({ normal, fixed, mobi, comic, illustrated }) => {
        const api = (
          window as unknown as {
            Api: typeof import("../apps/mobile/src/reader/native-controller") &
              typeof import("../apps/mobile/src/formats/importer") &
              typeof import("../apps/mobile/src/reader/keyboard-turner");
          }
        ).Api;
        const src = (arr: number[] | Uint8Array) => ({
          size: arr.length,
          read: async (i: number, n: number) => Uint8Array.from(arr.slice(i, i + n)),
        });
        const preserved = [];
        for (const arr of illustrated) {
          const result = await api.importBook(src(arr), "illustrated.epub");
          if (result.format !== "epub") throw Error();
          const chapter = await result.book.chapter(0);
          chapter.dispose();
          result.book.destroy();
          preserved.push({
            fixed: result.isFixedLayout,
            html: chapter.sanitizedHtml,
            assets: chapter.assets.map((asset) => [
              asset.path,
              asset.mimeType,
              Array.from(asset.bytes),
            ]),
          });
        }
        const layouts = [];
        for (const arr of [normal, fixed]) {
          const b = await api.importBook(src(arr), "x.epub");
          if (b.format !== "epub") throw Error();
          const c = await b.book.chapter(0);
          layouts.push(c.fixed);
          c.dispose();
          b.book.destroy();
        }
        const md = await api.importBook(src(new TextEncoder().encode("# Heading\n*test*")), "x.md");
        const m = await api.importBook(src(mobi), "x.azw3");
        const cb = await api.importBook(src(comic), "x.zip");
        if (md.format !== "md" || m.format !== "mobi" || cb.format !== "cbz") throw Error();
        const markdown = (await md.pages().next()).value?.body.querySelector("h1")?.textContent;
        const html = (await m.pages().next()).value?.body.innerHTML;
        const yielded = [
          "input",
          "textarea",
          "select",
          "button",
          "div contenteditable",
          "div role=slider",
          "dialog open",
        ].map((tag) => {
          const el = document.createElement(tag.split(" ")[0]!);
          const attr = tag.split(" ")[1]?.split("=");
          if (attr) el.setAttribute(attr[0]!, attr[1] ?? "");
          document.body.append(el);
          let key;
          el.addEventListener("keydown", (e) => {
            key = api.handleReaderKey(e, {});
          });
          el.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft" }));
          return !key;
        });
        const frame = document.createElement("iframe");
        frame.width = "320";
        frame.height = "250";
        document.body.append(frame);
        const events: string[] = [];
        const positions: number[] = [];
        let applied = 0,
          opened = false;
        const ctrl = new api.NativeReaderController((e) => {
          events.push(e.type === "error" ? e.code : e.type);
          if (e.type === "position" && "locator" in e.position) {
            const loc = e.position.locator;
            if (
              loc.startCodePoint !==
              Array.from("甲乙𠮷丙丁".repeat(1000).slice(0, loc.startUtf16)).length
            )
              throw Error("Wrong Unicode offset");
            positions.push(loc.startUtf16);
          }
          if (e.type === "layoutApplied") applied++;
          if (e.type === "opened") opened = true;
        });
        const wait = async (ok: () => boolean) => {
          for (let i = 0; i < 120; i++) {
            if (ok()) return;
            await new Promise((r) => setTimeout(r, 16));
          }
          throw Error(JSON.stringify({ positions, applied, opened, events }));
        };
        await ctrl.open({
          partition: "personal",
          frame,
          source: src(normal),
          bookId: "demo",
          contentRevision: 1,
        });
        await wait(() => opened);
        const offsets: number[] = [];
        for (const mode of ["horizontal-tb", "vertical-rl"] as const)
          for (const pageMode of ["cover", "scroll"] as const) {
            const before = applied;
            ctrl.layout({ fontSize: 19 });
            ctrl.layout({
              fontSize: 20,
              writingMode: mode,
              pageMode,
              marginPx: 16,
              columns: mode === "horizontal-tb" ? 2 : 1,
            });
            await wait(() => applied > before);
            const oldLength = positions.length;
            ctrl.chapter(0);
            await wait(() => positions.length > oldLength && positions.at(-1) === 0);
            const n = positions.length;
            ctrl.turn("next");
            await wait(() => positions.length > n && positions.at(-1)! > 0);
            offsets.push(positions.at(-1)!);
            if (mode === "vertical-rl" && pageMode === "cover") {
              const d = frame.contentDocument!,
                range = d.createRange();
              range.selectNodeContents(d.querySelector("p")!);
              const clipped = Array.from(range.getClientRects()).some(
                (r) => r.right > 16 && r.left < 304 && (r.right > 304 || r.left < 16),
              );
              if (clipped || d.body.clientWidth !== 288 || d.body.scrollLeft !== -288)
                throw Error("Vertical page cut through a line");
            }
            if (pageMode === "scroll") {
              const win = frame.contentWindow!;
              win.scrollTo(mode === "vertical-rl" ? -640 : 0, mode === "vertical-rl" ? 0 : 500);
              await wait(() => positions.at(-1)! > offsets.at(-1)!);
              win.scrollTo(mode === "vertical-rl" ? -320 : 0, mode === "vertical-rl" ? 0 : 250);
              await wait(() => positions.at(-1) === offsets.at(-1));
            }
            const event = new KeyboardEvent("keydown", {
              key: mode === "vertical-rl" ? "ArrowRight" : "ArrowLeft",
              bubbles: true,
              cancelable: true,
            });
            frame.contentDocument!.body.dispatchEvent(event);
            await wait(() => positions.at(-1) === 0);
          }
        const l = {
          paragraphIndex: 0,
          startUtf16: 0,
          endUtf16: 2,
          startCodePoint: 0,
          endCodePoint: 2,
        };
        ctrl.send({
          type: "marks",
          marks: [{ id: "wave", locator: l, color: "red", style: "wavy" }],
        });
        ctrl.send({
          type: "annotations",
          annotations: [{ id: "shared", locator: l, paragraphIndex: 0 }],
        });
        await wait(() => !!frame.contentDocument?.querySelector("path[stroke-dasharray]"));
        const lines = Array.from(frame.contentDocument!.querySelectorAll("svg path"), (path) =>
          (path as SVGPathElement).getBBox(),
        );
        if (lines.length !== 2 || Math.abs(lines[0]!.x - lines[1]!.x - 2) > 0.01)
          throw Error("Expected a 1px horizontal gap between strokes");
        const writingMode = frame.contentDocument?.body.style.writingMode;
        opened = false;
        await ctrl.open({
          partition: "personal",
          frame,
          source: src(fixed),
          bookId: "another",
          contentRevision: 2,
        });
        await wait(() => opened && applied === 5);
        const notes = Array.from({ length: 105 }, (_, i) => ({ id: "n" + i, paragraphIndex: 0 }));
        ctrl.annotations(notes);
        await wait(
          () => frame.contentDocument?.querySelector("button[data-note]")?.textContent === "99+",
        );
        const rect = frame
          .contentDocument!.querySelector("button[data-note]")!
          .getBoundingClientRect();
        if (rect.width !== 44 || rect.height !== 44) throw Error("Wrong hit target");
        ctrl.annotations(notes, true);
        await wait(() => !frame.contentDocument?.querySelector("[data-note]"));
        ctrl.close();
        await cb.close();
        return {
          markdown,
          html,
          layouts,
          yielded,
          offsets,
          applied,
          writingMode,
          preserved,
          firstPage: [
            cb.pages[0]!.assetPath,
            cb.pages[0]!.mimeType,
            Array.from(cb.pages[0]!.bytes),
          ],
          wide: cb.pages.map((p) => p.wide),
          strip: cb.autoScroll,
        };
      },
      {
        illustrated: [
          epub(false, illustration),
          epub(true, illustration),
          epub(true, illustration, "pic"),
        ],
        normal: epub(false),
        fixed: epub(true),
        comic,
        mobi: Array.from(palm(utf("<p>ok<script>bad()</script></p>"))),
      },
    );
    expect(failures).toEqual([]);
    expect(data).toMatchObject({
      layouts: [false, true],
      markdown: "Heading",
      html: "<p>ok</p>",
      wide: [true, false, false, false],
      strip: true,
      yielded: Array(7).fill(true),
      writingMode: "vertical-rl",
      applied: 5,
    });
    expect(data.firstPage).toEqual(["1.png", "image/png", Array.from(illustration)]);
    for (const [i, chapter] of data.preserved.entries()) {
      expect(chapter.fixed).toBe(i > 0);
      expect(chapter.assets).toContainEqual(["art.png", "image/png", Array.from(illustration)]);
      if (i < 2)
        expect(chapter.assets).toContainEqual([
          "style.css",
          "text/css",
          Array.from(utf("pre { white-space: pre-wrap }")),
        ]);
      expect(chapter.html).toContain('data-ps-asset="art.png"');
      expect(chapter.html).not.toMatch(/blob:|script|onerror|https:|bad\(/);
    }
    expect(data.preserved[0]!.html).toContain(
      '<h1>Title</h1><blockquote><em>verse</em></blockquote><pre>a\nb</pre><a href="#ps-fn">1</a><aside id="ps-fn">Note</aside>',
    );
    expect(data.offsets.every((n) => n && n > 0)).toBe(true);
  } finally {
    await browser.close();
  }
}, 30000);

it("retains original TXT bytes and rebinds byte offsets to chapter-local paragraphs", async () => {
  const prefix = utf("Chapter 1\r\nabc\r\nChapter 2\r\n");
  const bytes = Uint8Array.from([...prefix, 164, 164, 164, 229]);
  const result = await importBook(source(bytes), "book.txt", { encoding: "gb18030" });
  if (result.format !== "txt") throw Error();
  expect(result.rawBytes).toEqual(bytes);
  const chapters = await decodeTxtChaptersFromBytes(result.rawBytes, "big5");
  expect(chapters.map((c) => c.paragraphs)).toEqual([
    ["Chapter 1", "abc"],
    ["Chapter 2", "中文"],
  ]);
  const next = await redecodeTxtBook(
    source(result.rawBytes),
    "big5",
    {
      generation: 1,
      marks: [
        {
          quote: "いゅ",
          locator: createTextLocator("いゅ", 0, 2, 3, {
            sourceByteStart: prefix.length,
            sourceByteEnd: bytes.length,
          }),
        },
      ],
    },
    { swap: () => {} },
  );
  expect(next.marks[0]).toMatchObject({
    chapterIndex: 1,
    locator: { paragraphIndex: 1, startUtf16: 0, endUtf16: 2 },
  });
});
