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
import { extname, join, relative, resolve } from "node:path";

// Encoded patterns so this gate script itself never triggers naive substring scans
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
  const violations = [];
  let scannedFiles = 0;

  for (const file of files) {
    const ext = extname(file).toLowerCase();
    // Skip font binaries & images to avoid noise, scan all JS/CSS/HTML/JSON/XML/DEX/SO/EXE UTF-8 strings
    if (ext === ".woff2" || ext === ".png" || ext === ".jpg" || ext === ".webp" || ext === ".ico") {
      continue;
    }
    const buf = await readFile(file);
    // Binary payloads can embed UTF-8 labels alongside arbitrary non-UTF-8 bytes.
    const utf8 = buf.toString("utf8");
    let alternate = TEXT_EXTS.has(ext) ? null : buf.toString("latin1");
    if (SCRIPT_EXTS.has(ext) && utf8.includes("\\u")) {
      alternate = decodeUnicodeEscapes(utf8);
    }
    scannedFiles += 1;
    const rel = st.isDirectory() ? relative(resolved, file).replaceAll("\\", "/") : file;
    for (const rule of FORBIDDEN_PATTERNS) {
      if (rule.re.test(utf8) || (alternate !== null && rule.re.test(alternate))) {
        violations.push(`[zero-demo:${rule.name}] ${rel}`);
      }
    }
  }

  return { target: resolved, scannedFiles, violations };
}

const targets = process.argv.slice(2);
const scanList = targets.length > 0 ? targets : ["apps/client/dist"];
const allViolations = [];
let totalFiles = 0;

for (const target of scanList) {
  const res = await scanTarget(target);
  totalFiles += res.scannedFiles;
  allViolations.push(...res.violations);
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
