import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openZip, type ByteSource } from "../apps/mobile/src/formats/streaming-zip";
import {
  decodeText,
  detectEncoding,
  encodingPreview,
  rebindMark,
} from "../apps/mobile/src/formats/txt-stream";
import {
  handshakeGuard,
  exactOrigin,
  hostPort,
  nativeTransport,
} from "../apps/mobile/src/reader/protocol";
import type { Browser, Page } from "../node_modules/.pnpm/node_modules/playwright-core";
import type { ReaderEvent, ReaderHostPort } from "../apps/mobile/src/reader/protocol";

const web = createRequire(resolve("apps/web/package.json"));
const mobile = createRequire(resolve("apps/mobile/package.json"));
const { zipSync } = web("fflate") as typeof import("../apps/web/node_modules/fflate");
const utf = (s: string) => new TextEncoder().encode(s);
const source = (data: Uint8Array): ByteSource => ({
  size: data.length,
  async read(offset, length) {
    return data.slice(offset, offset + length);
  },
});

const xhtml =
  '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="en" xml:lang="en"><head><title>Test</title></head><body>';
function epub(injection = "", extra: Record<string, Uint8Array> = {}) {
  return zipSync({
    mimetype: [utf("application/epub+zip"), { level: 0 }],
    "META-INF/container.xml": utf(
      '<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OPS/book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
    ),
    "OPS/book.opf": utf(
      '<package xmlns="http://www.idpf.org/2007/opf" unique-identifier="uid" version="3.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Reader fixture</dc:title><dc:language>en</dc:language><dc:identifier id="uid">urn:uuid:bbd0d430-b2bc-41d0-a967-24a0fa76842e</dc:identifier><meta property="dcterms:modified">2026-12-24T00:00:00Z</meta></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="c" href="c.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c"/></spine></package>',
    ),
    "OPS/nav.xhtml": utf(
      xhtml +
        '<nav epub:type="toc"><h1>Contents</h1><ol><li><a href="c.xhtml">Chapter</a></li></ol></nav></body></html>',
    ),
    "OPS/c.xhtml": utf(
      xhtml +
        '<h1>Chapter</h1><p>Safe <a epub:type="noteref" href="#note">1</a></p><aside id="note" epub:type="footnote"><p>Note <em>one</em><strong>two</strong><sup>3</sup><sub>4</sub><br/>' +
        injection +
        "</p></aside></body></html>",
    ),
    ...extra,
  });
}

const runs = [
  { type: "text", text: "Note " },
  { type: "em", text: "one" },
  { type: "strong", text: "two" },
  { type: "sup", text: "3" },
  { type: "sub", text: "4" },
  { type: "break" },
];
const url = "https://sentinel.invalid/collect";
const probe = "window.Capacitor.postMessage('probe')";
const groups: Record<string, string[]> = {
  script: [
    "<script>" + probe + "</script>",
    "<ScRiPt>" + probe + "</ScRiPt>",
    '<script type="module">' + probe + "</script>",
    '<script src="' + url + '"/>',
    "<script><![CDATA[" + probe + "]]></script>",
    '<script type="text/javascript">' + probe + "</script>",
    '<script defer="defer" src="' + url + '"/>',
    '<script async="async" src="' + url + '"/>',
    '<script xmlns="">' + probe + "</script>",
    '<x:script xmlns:x="http://www.w3.org/1999/xhtml">' + probe + "</x:script>",
  ],
  event: [
    "onclick",
    "onload",
    "onerror",
    "onpointerdown",
    "onfocus",
    "onmouseover",
    "ontouchstart",
    "onanimationstart",
    "onkeydown",
    "oNcLiCk",
  ].map((attr) => "<span " + attr + '="' + probe + '"/>'),
  uri: [
    "javascript:",
    "JaVaScRiPt:",
    "&#106;avascript:",
    "jav&#x09;ascript:",
    "java&#10;script:",
    "javascript&#58;",
    " vbscript:",
    "data:text/html,",
    "data:application/xhtml+xml,",
    "file:///",
  ].map((s) => '<a href="' + s + probe + '"/>'),
  svg: [
    "<script>" + probe + "</script>",
    '<foreignObject><iframe src="' + url + '"/></foreignObject>',
    '<image href="' + url + '"/>',
    '<use href="' + url + '#x"/>',
    '<a href="javascript:' + probe + '"/>',
    '<animate attributeName="href" to="' + url + '"/>',
    '<set attributeName="onload" to="' + probe + '"/>',
    '<style>@import "' + url + '";</style>',
    '<path onload="' + probe + '"/>',
    '<feImage href="' + url + '"/>',
  ].map((s) => '<svg xmlns="http://www.w3.org/2000/svg">' + s + "</svg>"),
  embed: [
    '<iframe srcdoc="&lt;script&gt;' + probe + '&lt;/script&gt;"/>',
    '<iframe src="' + url + '"/>',
    '<frame src="' + url + '"/>',
    '<object data="' + url + '"/>',
    '<embed src="' + url + '"/>',
    '<applet code="' + url + '"/>',
    '<portal src="' + url + '"/>',
    '<fencedframe src="' + url + '"/>',
    '<object><param name="movie" value="' + url + '"/></object>',
    '<iframe src="data:text/html,' + probe + '"/>',
  ],
  css: [
    '@import "' + url + '";',
    "@import url(" + url + ");",
    "@font-face{font-family:x;src:url(" + url + ")}p{font-family:x}",
    "p{background:url(" + url + ")}",
    "p{cursor:url(" + url + "),auto}",
    "li{list-style-image:url(" + url + ")}",
    "p::before{content:url(" + url + ")}",
    "p{mask:url(" + url + ")}",
    'p{background:image-set("' + url + '" 1x)}',
    "p{background:u\\72l(" + url + ")}",
  ].map((css) => "<style>" + css + "</style>"),
  fetch: [
    '<img src="' + url + '"/>',
    '<img src="//sentinel.invalid/x"/>',
    '<img srcset="' + url + ' 2x"/>',
    '<picture><source srcset="' + url + '"/></picture>',
    '<video poster="' + url + '"/>',
    '<audio src="' + url + '"/>',
    '<track src="' + url + '"/>',
    '<link rel="preload" as="font" href="' + url + '"/>',
    '<link rel="stylesheet" href="' + url + '"/>',
    '<span style="background:url(' + url + ')"/>',
  ],
  navigation: [
    '<base href="' + url + '"/>',
    '<meta http-equiv="refresh" content="0;url=' + url + '"/>',
    '<form action="' + url + '"><input type="submit"/></form>',
    '<button formaction="' + url + '"/>',
    '<input type="image" src="' + url + '"/>',
    '<a href="' + url + '" target="_top"/>',
    '<a ping="' + url + '"/>',
    '<a download="x" href="blob:' + url + '"/>',
    '<link rel="prefetch" href="' + url + '"/>',
    '<area href="' + url + '"/>',
  ],
  footnote: [
    '<strong onpointerup="' + probe + '"/>',
    "<em><script>" + probe + "</script></em>",
    '<sup><img onerror="' + probe + '" src="x"/></sup>',
    '<sub><a href="javascript:' + probe + '"/></sub>',
    '<b id="Capacitor" onclick="' + probe + '"/>',
    '<i xmlns:x="http://www.w3.org/1999/xlink" x:href="' + url + '"/>',
    "<template><script>" + probe + "</script></template>",
    '<math xmlns="http://www.w3.org/1998/Math/MathML"><annotation-xml encoding="text/html"><script>' +
      probe +
      "</script></annotation-xml></math>",
    '<span>&lt;img onerror="probe"&gt;</span>',
    "<span><![CDATA[<script></script>]]></span>",
  ],
};
const malicious = Object.entries(groups).flatMap(([group, values]) =>
  values.map((markup, i) => ({ name: group + " " + (i + 1), markup })),
);
const malformed = [
  "<script>",
  "<p></aside>",
  "<img src='x' src='y'/>",
  "<unbound:script/>",
  "&undefinedEntity;",
];
const paths = ["../outside", "/absolute", "a\\b", "C:/file", "x/../../y", "%2e%2e/secret", "x//y"];
async function encrypted() {
  const { ZipWriter, Uint8ArrayWriter, Uint8ArrayReader } = mobile(
    "@zip.js/zip.js",
  ) as typeof import("../apps/mobile/node_modules/@zip.js/zip.js/index.js");
  const archive = new ZipWriter(new Uint8ArrayWriter(), {
    useWebWorkers: false,
    password: "fixture-only",
  });
  await archive.add("chapter.xhtml", new Uint8ArrayReader(utf("<p>protected</p>")));
  return archive.close();
}
const badZips = [
  ...paths.map((path) => ({
    name: path,
    make: () => epub("", { [path]: utf("x") }),
    reason: /path|filename/i,
  })),
  { name: "encrypted archive", make: encrypted, reason: /encrypt/i },
  {
    name: "deflate bomb",
    make: () => epub("", { bomb: new Uint8Array(1024 * 1024) }),
    reason: /Expansion limit/,
  },
  {
    name: "20001 entries",
    make: () =>
      zipSync(
        Object.fromEntries(Array.from({ length: 20001 }, (_, i) => ["p" + i, new Uint8Array()])),
        { level: 0 },
      ),
    reason: /Too many entries/,
  },
];

it("counts 105 distinct cases and checks each attack family", () => {
  expect(Object.values(groups).map((g) => g.length)).toEqual(Array(9).fill(10));
  const ids = [...malicious.map((x) => x.markup), ...malformed, ...badZips.map((x) => x.name)];
  expect(ids).toHaveLength(105);
  expect(new Set(ids).size).toBe(105);
});
it.each(badZips)(
  "rejects $name before opening a chapter",
  async ({ make, reason }) => {
    await expect(openZip(source(await make()))).rejects.toThrow(reason);
  },
  20000,
);

it("opens the central directory and one chapter without reading an unrelated large asset", async () => {
  const archive = zipSync(
    {
      "cover.png": new Uint8Array(2 * 1024 * 1024),
      "c.xhtml": utf("Chapter"),
    },
    { level: 0 },
  );
  const reads: number[] = [];
  const zip = await openZip({
    size: archive.length,
    async read(offset, length) {
      reads.push(length);
      return archive.slice(offset, offset + length);
    },
  });
  try {
    expect(await zip.text("c.xhtml")).toBe("Chapter");
    expect(reads.length).toBeGreaterThan(1);
    expect(Math.max(...reads)).toBeLessThanOrEqual(128 * 1024);
    expect(reads.reduce((a, b) => a + b, 0)).toBeLessThan(archive.length / 2);
  } finally {
    await zip.close();
  }
});

it("audits the complete pinned MIT tree including filenames and comments", () => {
  const dir = resolve("apps/mobile/vendor/foliate-js");
  const pin = JSON.parse(readFileSync(join(dir, "UPSTREAM_PIN.json"), "utf8"));
  expect(pin).toMatchObject({ commit: "78914aef4466eb960965702401634c2cb348e9b1", license: "MIT" });
  expect(readFileSync(join(dir, "LICENSE"), "utf8")).toContain("Copyright (c) 2022 John Factotum");
  const forbidden = /allow-scripts|pdf\.js|pdfjs|fflate\.js|BlobReader/i;
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    expect(entry.name).not.toMatch(forbidden);
    if (entry.isFile())
      expect(
        readFileSync(join(entry.parentPath, entry.name), "utf8").match(forbidden),
        entry.name,
      ).toBeNull();
  }
  for (const file of ["fixed-layout.js", "paginator.js"])
    expect(readFileSync(join(dir, file), "utf8")).toContain(
      "setAttribute('sandbox', 'allow-same-origin')",
    );
  expect(readFileSync("apps/mobile/public/reader-sandbox.html", "utf8")).not.toMatch(forbidden);
});

const checker = join(
  process.env.LOCALAPPDATA ?? "",
  "Programs",
  "epubcheck",
  "bin",
  "epubcheck.cmd",
);
it.skipIf(!existsSync(checker))(
  "passes EPUBCheck on the same EPUB 3 used for rendering",
  () => {
    const dir = mkdtempSync(join(tmpdir(), "powl-epub-"));
    const file = join(dir, "valid.epub");
    try {
      writeFileSync(file, epub());
      const output = execFileSync("cmd.exe", ["/d", "/c", "epubcheck.cmd", "valid.epub"], {
        cwd: dir,
        encoding: "utf8",
        env: { ...process.env, PATH: join(checker, "..") + ";" + process.env.PATH },
      });
      console.log(output.trim());
      expect(output).toMatch(
        /0 fatals \/ 0 errors \/ 0 warnings \/ 0 infos|没有错误或警告|未检测到错误或警告/i,
      );
    } finally {
      unlinkSync(file);
      rmdirSync(dir);
    }
  },
  30000,
);

it.each([
  ["big5", [0xa4, 0xa4, 0xa4, 0xe5]],
  ["gb18030", [0xd6, 0xd0, 0xce, 0xc4]],
  ["gb18030", [0x90, 0x30, 0x81, 0x30]],
] as const)("streams %s across a 64 KiB boundary", async (label, bytes) => {
  const data = new Uint8Array(65535 + bytes.length).fill(65);
  data.set(bytes, 65535);
  let result = "";
  for await (const text of decodeText(source(data), label, 65536)) result += text;
  expect(result).not.toContain("\uFFFD");
  expect(result.slice(65535)).toBe(bytes[0] === 0x90 ? "\u{10000}" : "中文");
});
it("bounds the three previews, detects UTF-16 before binary and flushes the final decoder", async () => {
  expect(detectEncoding(Uint8Array.of(0xfe, 0xff))).toBe("utf-16be");
  expect(detectEncoding(Uint8Array.of(65, 0, 66, 0))).toBe("utf-16le");
  expect(() => detectEncoding(Uint8Array.of(0, 0, 0, 0))).toThrow(/Binary/);
  const preview = await encodingPreview(source(new Uint8Array(300000).fill(65)));
  expect(preview.map((p) => [p.start, p.utf8.length])).toEqual([
    [0, 4096],
    [150000, 4096],
    [294000, 4096],
  ]);
  let tail = "";
  for await (const text of decodeText(source(Uint8Array.of(0xa4)), "big5")) tail += text;
  expect(tail).toBe("\uFFFD");
});
it("prioritizes byte boundaries and preserves unresolved marks", () => {
  const row = { text: "中文", bytes: Uint8Array.of(0xa4, 0xa4, 0xa4, 0xe5), sourceByteStart: 10 };
  const locator = {
    paragraphIndex: 0,
    startUtf16: 0,
    endUtf16: 1,
    startCodePoint: 0,
    endCodePoint: 1,
    sourceByteStart: 12,
    sourceByteEnd: 14,
  };
  const mark = { kind: "highlight", color: "green", note: "keep", quote: "中", locator };
  expect(rebindMark(mark, [row], "big5")).toMatchObject({
    anchor_state: "bound",
    locator: { startUtf16: 1, endUtf16: 2 },
  });
  expect(
    rebindMark({ ...mark, locator: { ...locator, sourceByteStart: 11 } }, [row], "big5"),
  ).toMatchObject({
    anchor_state: "needs_relocation",
    kind: "highlight",
    color: "green",
    note: "keep",
  });
});

it("binds a one-time nonce to the source and exact origin, never opaque origins", () => {
  const key = { sessionId: "s", generation: 3, nonce: "0123456789abcdef0123456789abcdef" };
  const origin = "https://reader.invalid",
    peer = {} as Window;
  const accept = handshakeGuard(peer, origin, key, "hello");
  const message = { origin, source: peer, data: { ...key, type: "hello" } };
  for (const patch of [
    { origin: "null" },
    { origin: origin + ".evil" },
    { source: {} },
    { data: { ...message.data, nonce: "wrong" } },
    { data: { ...message.data, generation: 2 } },
  ]) {
    expect(accept({ ...message, ...patch } as MessageEvent)).toBe(false);
  }
  expect(accept(message as MessageEvent)).toBe(true);
  expect(accept(message as MessageEvent)).toBe(false);
  for (const value of ["null", "*", "data:text/html,", "psreader://app"])
    expect(() => exactOrigin(value)).toThrow();
});

it("drops stale, extraneous and forged A′ replies before dispatch", () => {
  let deliver!: (json: string) => void;
  const got: ReaderEvent[] = [];
  const port = hostPort(
    { sessionId: "s", generation: 2 },
    nativeTransport(
      () => {},
      (fn) => {
        deliver = fn;
        return () => {};
      },
      () => {},
    ),
    (event) => got.push(event),
  );
  port.send({ type: "layout", fontSize: 18, lineHeight: 1.8, columns: 1, paper: "default" }, 4);
  const valid = {
    protocol: 1,
    sessionId: "s",
    generation: 2,
    seq: 1,
    ackSeq: 1,
    appearanceRevision: 4,
    payload: { type: "layoutApplied" },
  };
  deliver("not json");
  for (const patch of [
    { protocol: 2 },
    { sessionId: "other" },
    { generation: 1 },
    { appearanceRevision: 3 },
    { ackSeq: 0 },
    { ackSeq: 2 },
    { payload: { type: "sql" } },
    { payload: { type: "imageTap", assetHandle: "s:1:1" } },
    { payload: { type: "footnoteTap", runs: [{ type: "text", text: "<img>" }] } },
    { payload: { type: "footnoteTap", runs: [{ type: "break", html: "x" }] } },
  ]) {
    deliver(JSON.stringify({ ...valid, ...patch }));
  }
  expect(got).toEqual([]);
  deliver(JSON.stringify(valid));
  deliver(JSON.stringify(valid));
  port.close();
  expect(got).toEqual([valid.payload]);
});

type BrowserApi = typeof import("../apps/mobile/src/formats/epub-loader") &
  typeof import("../apps/mobile/src/reader/protocol");
declare global {
  interface Window {
    readerTest: BrowserApi;
    readerEvents: ReaderEvent[];
    control: ReaderHostPort;
    reportProbe: (s: string) => void;
  }
}

describe("real Chromium, network denied", () => {
  let browser: Browser, page: Page;
  const failures: string[] = [];
  beforeAll(async () => {
    const { build } = mobile(
      "vite",
    ) as typeof import("../apps/mobile/node_modules/vite/dist/node/index.js");
    const root = resolve("apps/mobile");
    const entry = join(root, "src/reader/sandbox-runtime.ts");
    const builds = await build({
      root,
      configFile: false,
      logLevel: "error",
      publicDir: false,
      resolve: { alias: { "@powlshaw/contracts": resolve("packages/contracts/src/index.ts") } },
      plugins: [
        {
          name: "test-exports",
          enforce: "pre",
          transform(code: string, id: string) {
            if (id.endsWith("/reader/sandbox-runtime.ts"))
              return (
                code +
                '\nexport { openEpub } from "../formats/epub-loader"; export { connectFrame } from "./protocol";'
              );
          },
        },
      ],
      build: { write: false, minify: false, lib: { entry, formats: ["es"] }, target: "es2022" },
    });
    const result = Array.isArray(builds) ? builds[0] : builds;
    if (!result || !("output" in result)) throw new Error("Unexpected build");
    const script = result.output.find(
      (c: { type: string; isEntry?: boolean }) => c.type === "chunk" && c.isEntry,
    );
    if (script?.type !== "chunk") throw new Error("Missing reader bundle");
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
    page.on("crash", () => failures.push("crash"));
    await page.exposeFunction("reportProbe", (s: string) => failures.push(s));
    await page.addInitScript(() => {
      Object.defineProperty(window, "Capacitor", {
        value: { postMessage: () => window.reportProbe("bridge") },
      });
      window.addEventListener("unhandledrejection", () =>
        window.reportProbe("unhandled rejection"),
      );
    });
    await page.route("**/*", (route) => {
      const url = new URL(route.request().url());
      if (url.href === "https://localhost/")
        return route.fulfill({
          contentType: "text/html",
          body: '<!doctype html><body><script type="module">import * as api from "/src/reader/sandbox-runtime.ts"; window.readerTest=api;</script></body>',
        });
      if (url.href === "https://psreader.androidplatform.net/reader-sandbox.html")
        return route.fulfill({
          contentType: "text/html",
          body: readFileSync(join(root, "public/reader-sandbox.html"), "utf8"),
        });
      if (
        ["https://localhost", "https://psreader.androidplatform.net"].includes(url.origin) &&
        url.pathname === "/src/reader/sandbox-runtime.ts"
      )
        return route.fulfill({ contentType: "text/javascript", body: script.code });
      failures.push(url.href);
      return route.abort();
    });
    await page.goto("https://localhost/");
    expect(await page.evaluate(() => typeof window.readerTest?.openEpub), failures.join("\n")).toBe(
      "function",
    );
  }, 40000);
  afterAll(async () => {
    await browser?.close();
    expect(failures).toEqual([]);
  });

  async function render(data: Uint8Array) {
    return page.evaluate(async (bytes) => {
      const data = Uint8Array.from(bytes);
      const book = await window.readerTest.openEpub({
        size: data.length,
        async read(offset, length) {
          return data.slice(offset, offset + length);
        },
      });
      try {
        const chapter = await book.chapter(0);
        const frame = document.createElement("iframe");
        frame.setAttribute("sandbox", "allow-same-origin");
        const loaded = new Promise<void>((resolve) => (frame.onload = () => resolve()));
        frame.srcdoc = chapter.doc.documentElement.outerHTML;
        document.body.append(frame);
        await loaded;
        const doc = frame.contentDocument!;
        const html = doc.body.innerHTML;
        // Escaped markup can be legitimate prose. Check the actual browser
        // tree after reparsing, including namespace and attribute changes.
        const violations = Array.from(doc.body.querySelectorAll("*"))
          .filter(
            (el) =>
              el.namespaceURI !== "http://www.w3.org/1999/xhtml" ||
              !/^(h1|p|a|aside|em|strong|sup|sub|br|span|b|i)$/.test(el.localName) ||
              Array.from(el.attributes).some(
                (attr) =>
                  !(attr.name === "id" && /^ps-[\w.-]+$/.test(attr.value)) &&
                  !(el.localName === "a" && attr.name === "href" && attr.value === "#note"),
              ),
          )
          .map((el) => el.outerHTML);
        const result = {
          violations,
          html,
          runs: chapter.notes.get("note"),
          scripts: doc.scripts.length,
          csp: doc.querySelector("meta[http-equiv]")?.getAttribute("content"),
        };
        frame.remove();
        chapter.dispose();
        return result;
      } finally {
        book.destroy();
      }
    }, Array.from(data));
  }

  it("opens a spec-compliant EPUB 3 and extracts all six pure run types", async () => {
    const result = await render(epub());
    expect(result.html).toContain("Chapter");
    expect(result.runs).toEqual(runs);
  });
  it.each(malicious)("neutralizes $name in a sandboxed chapter", async ({ markup }) => {
    const result = await render(epub(markup));
    expect(result.html).toContain("Safe");
    expect(result.violations).toEqual([]);
    expect(result.html).not.toMatch(
      /(?:javascript|vbscript|file|https?|data|blob):|sentinel\.invalid|Capacitor\.postMessage/i,
    );
    expect(result.csp).toContain("script-src 'none'");
    expect(result.scripts).toBe(0);
    expect(result.runs).toEqual(runs);
    expect(failures).toEqual([]);
  });
  it.each(malformed)("rejects malformed XHTML %s without mounting", async (markup) => {
    await expect(render(epub(markup))).rejects.toThrow(/Invalid XHTML/);
    expect(failures).toEqual([]);
  });
  it("handshakes across origins and delivers only the sanitized footnote on tap", async () => {
    await page.evaluate(
      (bytes) => {
        const data = Uint8Array.from(bytes);
        const frame = document.createElement("iframe");
        document.body.append(frame);
        window.readerEvents = [];
        window.control = window.readerTest.connectFrame(
          frame,
          "https://psreader.androidplatform.net",
          { sessionId: "session", generation: 1 },
          {
            size: data.length,
            async read(offset, length) {
              return data.slice(offset, offset + length);
            },
          },
          (event) => {
            window.readerEvents.push(event);
            if (event.type === "ready")
              window.control.send({ type: "open", bookId: "sample", contentRevision: 1 });
          },
        );
      },
      Array.from(epub("<script>" + probe + "</script>")),
    );
    await page.waitForFunction(
      () => window.readerEvents.some((e) => e.type === "opened" || e.type === "error"),
      null,
      { timeout: 5000 },
    );
    expect(await page.evaluate(() => window.readerEvents.map((e) => e.type))).toContain("opened");
    const chapter = page.frameLocator("iframe").frameLocator("iframe");
    await chapter.locator("a").click({ timeout: 3000 });
    await page.waitForFunction(
      () => window.readerEvents.some((e) => e.type === "footnoteTap"),
      null,
      { timeout: 3000 },
    );
    expect(
      await page.evaluate(() => window.readerEvents.find((e) => e.type === "footnoteTap")),
    ).toEqual({ type: "footnoteTap", runs });
    await chapter.locator("h1").evaluate((el) => {
      const range = el.ownerDocument.createRange();
      range.selectNodeContents(el);
      const selection = el.ownerDocument.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
    });
    await page.waitForFunction(
      () => window.readerEvents.some((e) => e.type === "selection"),
      null,
      { timeout: 3000 },
    );
    const selected = await page.evaluate(() => {
      const event = window.readerEvents.find((e) => e.type === "selection");
      if (event?.type === "selection")
        window.control.send({
          type: "marks",
          marks: [{ id: "mark", style: "highlight", color: "red", locator: event.locator }],
        });
      return event;
    });
    expect(selected).toEqual({
      type: "selection",
      text: "Chapter",
      locator: {
        paragraphIndex: 0,
        startUtf16: 0,
        endUtf16: 7,
        startCodePoint: 0,
        endCodePoint: 7,
      },
    });
    await chapter.locator("svg rect").first().waitFor({ state: "attached", timeout: 3000 });
    await page.evaluate(() =>
      window.control.send(
        { type: "layout", fontSize: 20, lineHeight: 1.8, paper: "default", columns: 1 },
        1,
      ),
    );
    await page.waitForFunction(
      () => window.readerEvents.some((e) => e.type === "layoutApplied"),
      null,
      { timeout: 3000 },
    );
    expect(await chapter.locator("body").evaluate((el) => getComputedStyle(el).fontSize)).toBe(
      "20px",
    );
    await page.evaluate(() => {
      window.control.send({ type: "destroy" });
      window.control.close();
    });
    expect(failures).toEqual([]);
  }, 16000);
});
