import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, posix, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const distRoot = resolve(process.argv[2] ?? resolve(repositoryRoot, "apps", "client", "dist"));
const warningBytes = 450_000;
const limitBytes = 500_000;
const chunkExtension = /\.(?:m?js|css)$/i;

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
    if (!referenced && !chunkExtension.test(label)) continue;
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
        if (/^(?:[a-z][\w+.-]*:|\/\/|[?#])/i.test(url)) continue;
        const path = decodeURIComponent(url.split(/[?#]/, 1)[0]);
        labels.add(posix.normalize("/" + path).slice(1));
      }
    }
  }
  return labels;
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
  row("Initial assets", totalBytes(initial), `${initial.length}/${labels.size} from index.html`);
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
