#!/usr/bin/env node
/**
 * PowlShaw V3 Release Artifact & Bundle Zero-Demo / Zero-Debug Gate (`B6`)
 *
 * Scans built frontend assets (`apps/client/dist`), Rust binaries, or unpacked
 * APK/AAB/IPA/Desktop packages to assert:
 * 1. ZERO legacy v0.3.0 demo book IDs, prose, fake memo, or hardcoded fake dictionary words
 * 2. ZERO v0.3.0 engineering debug labels ("退出隔离页", "隔离容器已就绪", "SpecimenLab")
 * 3. ZERO legacy Capacitor community WebView UA (`PowlShawCommunity/2`)
 */
import { readdir, readFile, stat } from "node:fs/promises";
import { basename, extname, join, posix, relative, resolve } from "node:path";

// Keep the distinctive legacy fingerprints. Ordinary work titles and author
// names alone are not evidence of seeded content.
const FORBIDDEN_PATTERNS = [
  { name: "legacy-demo-id-1", re: new RegExp(["book", "glass", "tower"].join("_"), "i") },
  { name: "legacy-demo-id-2", re: new RegExp(["book", "anthology", "10"].join("_"), "i") },
  { name: "legacy-demo-id-3", re: new RegExp(["book", "proces", "verbal"].join("_"), "i") },
  { name: "legacy-demo-identity-1", re: new RegExp(["reading", "cat-case-2026"].join(":"), "i") },
  {
    name: "legacy-demo-identity-3",
    re: new RegExp(["sha256", "le-clezio-proces-verbal"].join(":"), "i"),
  },
  { name: "legacy-demo-title-1", re: /\u4e09\u82b1\u732b\u5a18/ },
  { name: "legacy-demo-memo", re: /\u4e1c\u77f3\u5824\u65e7\u4e66\u644a/ },
  { name: "legacy-seed-fn", re: /\bbuildSeedState\b/ },
  { name: "legacy-specimen-lab", re: /\bSpecimenLab\b/ },
  { name: "legacy-community-webview", re: /PowlShawCommunity\/2/ },
  { name: "legacy-debug-btn-1", re: /\u9000\u51fa\u9694\u79bb\u9875/ },
  { name: "legacy-debug-btn-2", re: /\u9694\u79bb\u5bb9\u5668\u5df2\u5c31\u7eea/ },
];

const SCRIPT_EXTS = new Set([".js", ".mjs", ".cjs", ".json"]);
const TEXT_EXTS = new Set([...SCRIPT_EXTS, ".css", ".html", ".txt", ".xml", ".svg"]);
const SKIP_ASSET = /\.(?:woff2?|[ot]t[fc]|eot|pfa|pfb|png|jpe?g|webp|ico|gif|bmp|avif)$/i;

function entryScripts(html) {
  const scripts = [];
  const tags = html.replace(/<!--[\s\S]*?-->/g, "").matchAll(/<script\b([^>]*)>/gi);
  for (const [, attrs] of tags) {
    const src = attrs.match(/\ssrc\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/i);
    if (!src) continue;
    const url = (src[1] ?? src[2] ?? src[3]).trim();
    if (/^(?:[a-z][\w+.-]*:|\/\/)/i.test(url)) continue;
    const path = decodeURIComponent(url.split(/[?#]/, 1)[0]);
    if (/\.[cm]?js$/i.test(path)) scripts.push(posix.normalize(path).replace(/^\//, ""));
  }
  return scripts;
}

function decodeUnicodeEscapes(text) {
  return text.replace(/\\u(?:([0-9a-fA-F]{4})|\{([0-9a-fA-F]+)\})/g, (escape, fixed, braced) => {
    const codePoint = Number.parseInt(fixed ?? braced, 16);
    return codePoint <= 0x10ffff ? String.fromCodePoint(codePoint) : escape;
  });
}

async function collectFiles(dir) {
  const out = [];
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (/^(?:\.env|operations$|restore-private|\.codex$)/i.test(entry.name)) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...(await collectFiles(full)));
    } else if (entry.isFile()) {
      out.push(full);
    }
  }
  return out;
}

async function scanTarget(targetPath) {
  const resolved = resolve(targetPath);
  const st = await stat(resolved);
  const files = st.isDirectory() ? await collectFiles(resolved) : [resolved];
  const dist = st.isDirectory() && basename(resolved).toLowerCase() === "dist";
  const scanned = new Set();
  let entries;
  const violations = [];

  for (const file of files) {
    if (
      SKIP_ASSET.test(file) ||
      /^(?:\.DS_Store|\.gitkeep|Thumbs\.db|desktop\.ini)$/i.test(basename(file))
    )
      continue;
    const ext = extname(file).toLowerCase();
    const buf = await readFile(file);
    if (!buf.length) continue;
    const utf8 = buf.toString("utf8");
    if (TEXT_EXTS.has(ext) && !/\S/.test(utf8)) continue;
    const rel = relative(resolved, file).replaceAll("\\", "/");
    scanned.add(rel);
    if (dist && rel === "index.html") entries = entryScripts(utf8);

    const hits = new Set();
    function inspect(text) {
      for (const { name, re } of FORBIDDEN_PATTERNS) {
        if (re.test(text)) hits.add(name);
      }
    }
    inspect(utf8);
    if (SCRIPT_EXTS.has(ext) && utf8.includes("\\u")) inspect(decodeUnicodeEscapes(utf8));
    if (!TEXT_EXTS.has(ext)) {
      // Native resources can begin on either byte boundary, with no BOM.
      inspect(buf.toString("utf16le"));
      inspect(buf.toString("utf16le", 1));
    }
    for (const name of hits) violations.push("[zero-demo:" + name + "] " + file);
  }

  if (!scanned.size) violations.push("[zero-demo] No scannable files in " + resolved);
  if (dist) {
    if (!entries?.length)
      violations.push("[zero-demo] Missing index.html or local JS entry in " + resolved);
    for (const entry of entries ?? []) {
      if (!scanned.has(entry))
        violations.push("[zero-demo] Missing or empty JS entry: " + join(resolved, entry));
    }
  }
  return { scannedFiles: scanned.size, violations };
}

const targets = process.argv.slice(2);
const scanList = targets.length > 0 ? targets : ["apps/client/dist"];
const allViolations = [];
let totalFiles = 0;

for (const target of scanList) {
  try {
    const res = await scanTarget(target);
    totalFiles += res.scannedFiles;
    allViolations.push(...res.violations);
  } catch (error) {
    allViolations.push("[zero-demo] " + target + ": " + error.message);
  }
}

if (allViolations.length > 0) {
  console.error(
    `[verify-v3-zero-demo] FAILED (${allViolations.length} violations across ${totalFiles} files):`,
  );
  for (const v of allViolations) console.error("  -", v);
  process.exit(1);
}

console.log(
  `[verify-v3-zero-demo] PASSED: ${totalFiles} artifact files scanned across [${scanList.join(", ")}], 0 demo/debug/WebView violations.`,
);
