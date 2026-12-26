import { readdirSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, posix, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const postcss = createRequire(new URL("../apps/web/package.json", import.meta.url))("postcss");

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const distRoot = resolve(process.argv[2] ?? resolve(repositoryRoot, "apps", "client", "dist"));
const warningBytes = 450_000;
const limitBytes = 500_000;
const entryLimitBytes = 1_100_000;
const coreFontLimitBytes = 250_000;
const expectedFontCount = 64;
const chunkExtension = /\.(?:m?js|css)$/i;
const fontExtension = /\.(?:woff2?|[ot]t[fc]|eot)$/i;

function fail(message) {
  console.error("FAIL\t" + message);
  process.exitCode = 1;
}

// Resolve URLs against the referring file, never against the process cwd.
// Look up decoded labels only in the inventory of regular files under dist.
function localAsset(from, url) {
  if (/^(?:[a-z][\w+.-]*:|\/\/|[?#])/i.test(url)) return;
  const path = decodeURIComponent(url.split(/[?#]/, 1)[0]);
  return path.startsWith("/")
    ? posix.normalize(path).slice(1)
    : posix.join(posix.dirname(from), path);
}

function collectAssets(directory, labels) {
  const files = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (/^(?:\.env|operations$|restore-private|\.codex$)/i.test(entry.name)) continue;
    const fullPath = resolve(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectAssets(fullPath, labels));
      continue;
    }
    if (!entry.isFile()) continue;
    const label = relative(distRoot, fullPath).replaceAll("\\", "/");
    const referenced = labels.has(label);
    if (/^og-display-subset\.ttf$/i.test(entry.name)) fail("Forbidden font in dist: " + label);
    // A directory entry and file size alone do not guarantee a readable asset.
    const bytes = referenced ? readFileSync(fullPath).length : statSync(fullPath).size;
    files.push({ label, bytes });
  }
  return files;
}

function indexAssets(html) {
  // Validate direct local assets, excluding navigation and remote URLs.
  const labels = new Set();
  const tags = html
    .replace(/<!--[\s\S]*?-->/g, "")
    .matchAll(/<(script|link|img|audio|video|source|track)\b([^>]*)>/gi);
  for (const [, tag, attributes] of tags) {
    const isLink = tag.toLowerCase() === "link";
    if (
      isLink &&
      /\srel\s*=\s*["']?(?:canonical|alternate|preconnect|dns-prefetch)\b/i.test(attributes)
    ) {
      continue;
    }
    const references = attributes.matchAll(
      /\s(href|src|poster|(?:image)?srcset)\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/gi,
    );
    for (const [, name, quoted, singleQuoted, bare] of references) {
      const value = (quoted ?? singleQuoted ?? bare).trim();
      // Ignore width/density descriptors and keep commas inside data URLs intact.
      const urls = /srcset$/i.test(name)
        ? Array.from(value.matchAll(/(?:^|,)\s*(\S+?)(?=,\s|\s|$)/g), (match) => match[1])
        : [value];
      for (const url of urls) {
        const label = localAsset("index.html", url);
        if (label) labels.add(label);
      }
    }
  }
  return labels;
}

function scanStylesheet(source, reference) {
  const sheet = postcss.parse(source);
  sheet.walkDecls((decl) => {
    const fontSource = decl.prop === "src" && decl.parent.name?.toLowerCase() === "font-face";
    const urls = decl.value.matchAll(/url\(\s*(?:"([^"]+)"|'([^']+)'|([^)"']+))\s*\)/gi);
    for (const [, double, single, bare] of urls) {
      const url = (double ?? single ?? bare).trim();
      if (/^data:/i.test(url)) continue;
      if (fontSource || fontExtension.test(decodeURIComponent(url.split(/[?#]/, 1)[0]))) {
        reference(url, "font", fontSource);
      }
    }
  });
  sheet.walkAtRules(/^import$/i, ({ params }) => {
    const url = params.match(/^(?:url\(\s*)?["']?([^"'\s)]+)/i)?.[1];
    if (url) reference(url, "static");
  });
}

function scanModule(label, source, reference) {
  const tree = ts.createSourceFile(label, source, ts.ScriptTarget.Latest);
  function visit(node) {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      if (node.moduleSpecifier) reference(node.moduleSpecifier.text, "static");
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      const target = node.arguments[0];
      if (target && ts.isStringLiteralLike(target)) reference(target.text, "dynamic");
    } else if (ts.isVariableDeclaration(node) && node.name.getText(tree) === "__vite__mapDeps") {
      // Vite also emits a lazy preload table, including split CSS dependencies.
      function preload(child) {
        if (ts.isStringLiteralLike(child) && chunkExtension.test(child.text))
          reference(child.text, "preload");
        ts.forEachChild(child, preload);
      }
      ts.forEachChild(node, preload);
      return;
    }
    ts.forEachChild(node, visit);
  }
  visit(tree);
}

function checkReferences(files, initial) {
  const sizes = new Map(files.map(({ label, bytes }) => [label, bytes]));
  const imports = new Map();
  const dynamic = new Set();
  const fontSheets = new Map([
    ["fonts.css", new Set()],
    ["fonts-optional.css", new Set()],
  ]);
  for (const { label } of files) {
    if (!chunkExtension.test(label)) continue;
    const source = readFileSync(resolve(distRoot, label), "utf8");
    if (!/\S/.test(source)) fail("Empty chunk: " + label);
    const dependencies = new Set();
    imports.set(label, dependencies);
    function reference(url, kind, fontSource = false) {
      const target = localAsset(label, url);
      if (!target) {
        if (kind === "font" || kind === "dynamic") fail("Non-local " + kind + " in " + label);
        return;
      }
      if (!sizes.get(target))
        fail("Missing or empty " + kind + " asset: " + target + " from " + label);
      if (fontSource && fontSheets.has(label)) {
        // A root-relative URL can resolve in dist but miss the packaged app's base.
        if (url.startsWith("/") || !target.startsWith("fonts/") || !fontExtension.test(target)) {
          fail("Expected a relative font URL under fonts/ in " + label + ": " + target);
        } else {
          fontSheets.get(label).add(target);
        }
      }
      if (kind === "dynamic") dynamic.add(target);
      if (kind === "static") dependencies.add(target);
    }
    if (/\.css$/i.test(label)) scanStylesheet(source, reference);
    else scanModule(label, source, reference);
  }
  if (!dynamic.size) fail("No dynamic chunks found");
  if (![...initial].some((label) => /\.m?js$/i.test(label))) fail("Missing JS entry in index.html");
  // Set iteration visits newly added dependencies once, even in cyclic graphs.
  // Fonts and lazy imports are not part of the entry unless explicitly preloaded.
  for (const label of initial) {
    for (const dependency of imports.get(label) ?? []) initial.add(dependency);
  }
  if (!initial.has("fonts.css")) fail("Missing core fonts.css in initial assets");
  if (initial.has("fonts-optional.css")) fail("Optional fonts must load on demand");
  if (sizes.get("fonts.css") >= coreFontLimitBytes)
    fail("Core fonts.css must be < " + coreFontLimitBytes + " B");
  const fonts = new Set();
  for (const [sheet, references] of fontSheets) {
    if (!references.size) fail("Missing stylesheet or no bundled font faces: " + sheet);
    for (const target of references) fonts.add(target);
  }
  if (fonts.size !== expectedFontCount)
    fail("Expected " + expectedFontCount + " distinct bundled fonts, found " + fonts.size);
  row("Dynamic chunks", dynamic.size, "literal imports");
  row("CSS fonts", fonts.size, "distinct files");
}

function totalBytes(files) {
  return files.reduce((total, file) => total + file.bytes, 0);
}

function row(metric, bytes, detail) {
  console.log(`${metric.padEnd(18)} ${String(bytes).padStart(10)}  ${detail}`);
}

function printSummary(files, labels) {
  const js = files.filter(({ label }) => /\.m?js$/i.test(label));
  const css = files.filter(({ label }) => /\.css$/i.test(label));
  row("Uncompressed", "Bytes", "File / count");
  row("Total JS", totalBytes(js), `${js.length} JS/MJS files`);
  row("Max JS chunk", js[0]?.bytes ?? "-", js[0]?.label ?? "none");
  row("Max CSS file", css[0]?.bytes ?? "-", css[0]?.label ?? "none");

  const initial = files.filter(({ label }) => labels.has(label));
  const bytes = totalBytes(initial);
  row(
    "Initial assets",
    bytes,
    initial.length + "/" + labels.size + " from index.html + static imports",
  );
  if (bytes > entryLimitBytes)
    fail("Entry total " + bytes + " B exceeds " + entryLimitBytes + " B uncompressed");
  for (const { label, bytes } of initial) {
    row("", bytes, label);
    labels.delete(label);
  }
  for (const missing of labels) row("", "MISSING", missing);
  if (labels.size > 0) process.exitCode = 1;
}

function main() {
  if (!statSync(distRoot, { throwIfNoEntry: false })?.isDirectory()) {
    console.error(`Client dist directory not found: ${distRoot}`);
    process.exitCode = 1;
    return;
  }

  const index = resolve(distRoot, "index.html");
  if (!statSync(index, { throwIfNoEntry: false })?.isFile()) {
    console.error(`Client index.html not found: ${index}`);
    process.exitCode = 1;
    return;
  }
  const labels = indexAssets(readFileSync(index, "utf8"));
  const files = collectAssets(distRoot, labels).sort((a, b) => b.bytes - a.bytes);
  checkReferences(files, labels);
  printSummary(files, labels);
  let failed = false;
  for (const { label, bytes } of files) {
    if (!chunkExtension.test(label) || bytes < warningBytes) continue;
    const status = bytes >= limitBytes ? "FAIL" : "WARN";
    console.log(`${status}\t${bytes} B\t${label}`);
    if (bytes >= limitBytes) failed = true;
  }

  if (failed) {
    console.error(
      `Client chunk gate failed: every JS, MJS, and CSS file must be < ${limitBytes} bytes.`,
    );
    process.exitCode = 1;
  }
}

try {
  main();
} catch (error) {
  console.error(`Client chunk gate failed: ${error.message}`);
  process.exitCode = 1;
}
