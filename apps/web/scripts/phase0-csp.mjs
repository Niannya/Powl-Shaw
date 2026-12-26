import { createHash } from "node:crypto";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const cspHeader = "content-security-policy";
const requiredAppShells = ["server/app/index.html", "server/app/_not-found.html"];
const optionalPageShells = ["server/pages/404.html", "server/pages/500.html"];
// Kept byte-identical to the placeholders in apps/web/src/lib/server/csp.ts.
// The compiled proxy chunk is the only expected hit: it carries the script-src
// hash allowlist, the frozen non-script directives, and the prerendered route
// list that must not receive a per-request nonce.
export const PHASE0_CSP_SCRIPT_SRC_PLACEHOLDER = "__PHASE0_CSP_SCRIPT_SRC__";
export const PHASE0_CSP_POLICY_PREFIX_PLACEHOLDER = "__PHASE0_CSP_POLICY_PREFIX__";
export const PHASE0_CSP_POLICY_REST_PLACEHOLDER = "__PHASE0_CSP_POLICY_REST__";
export const PHASE0_CSP_PRERENDERED_ROUTES_PLACEHOLDER = "__PHASE0_CSP_PRERENDERED_ROUTES__";
const cspPlaceholders = [
  PHASE0_CSP_POLICY_PREFIX_PLACEHOLDER,
  PHASE0_CSP_SCRIPT_SRC_PLACEHOLDER,
  PHASE0_CSP_POLICY_REST_PLACEHOLDER,
  PHASE0_CSP_PRERENDERED_ROUTES_PLACEHOLDER,
];

export const THEME_INIT_SCRIPT =
  '(function(){try{var s=localStorage.getItem("ps-theme");var t=s==="light"||s==="dark"?s:window.matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light";var p=localStorage.getItem("ps-paper");var paper=p==="washi"||p==="porcelain"||p==="dawn"||p==="gallery"?p:"washi";var rd=localStorage.getItem("ps-reading-paper-day");var rDay=rd==="default"||rd==="warm"||rd==="sage"||rd==="mist"||rd==="sepia"?rd:"default";var rn=localStorage.getItem("ps-reading-paper-night");var rNight=rn==="default"||rn==="warm"||rn==="sage"||rn==="indigo"||rn==="obsidian"?rn:"default";var rl=localStorage.getItem("ps-reading-leading");var rLead=rl==="compact"||rl==="normal"||rl==="relaxed"?rl:"normal";var rf=localStorage.getItem("ps-reading-font");var rFont=rf==="default"||rf==="genryumin"||rf==="fangsong"||rf==="wenkai"||rf==="sans"||rf==="rounded"||rf==="system_sans"||rf==="system_serif"?rf:rf&&rf.indexOf("custom:")===0?"custom":"default";var d=document.documentElement;d.setAttribute("data-theme",t);d.setAttribute("data-paper",paper);d.setAttribute("data-reading-paper-day",rDay);d.setAttribute("data-reading-paper-night",rNight);d.setAttribute("data-reading-leading",rLead);d.setAttribute("data-reading-font",rFont);d.style.colorScheme=t;var m=document.querySelector(\'meta[name="color-scheme"]\');if(m)m.setAttribute("content",t)}catch(e){}})();';

export const PROLOGUE_EPIGRAPH_INIT_SCRIPT =
  '(function(){try{var el=document.getElementById("ps-epigraph");var src=document.getElementById("ps-epigraph-pool");if(!el||!src)return;var pool=JSON.parse(src.textContent||"[]");if(!Array.isArray(pool)||pool.length<2)return;var i=Math.floor(Math.random()*pool.length);var line=pool[i];if(typeof line!=="string")return;el.setAttribute("data-epigraph-index",String(i));var lead="哦，对了，";var leadEl=document.getElementById("ps-epigraph-lead");var bodyEl=document.getElementById("ps-epigraph-body");if(leadEl&&bodyEl){if(line.indexOf(lead)===0){leadEl.textContent=lead;bodyEl.textContent=line.slice(lead.length)}else{leadEl.textContent="";bodyEl.textContent=line}}else{el.textContent=line}}catch(e){}})();';

async function readOptional(path) {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}

async function listAppHtmlFiles(rootDir, currentDir = rootDir) {
  let entries;
  try {
    entries = await readdir(currentDir, { withFileTypes: true });
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
  const files = [];
  for (const entry of entries) {
    const full = join(currentDir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await listAppHtmlFiles(rootDir, full)));
    } else if (entry.isFile() && entry.name.endsWith(".html")) {
      files.push("server/app/" + relative(rootDir, full).replaceAll("\\", "/"));
    }
  }
  return files;
}

function inlineScripts(html) {
  // The Phase 0 inputs are Next-generated documents, not user-supplied HTML.
  // Skip comments, quoted attributes and non-script raw text.
  const elements =
    /<!--[\s\S]*?-->|<(script|style|textarea|title)(?=[\t\n\f\r />])((?:[^<>"']|"[^"]*"|'[^']*')*)>([\s\S]*?)<\/\1\s*>|<\/?[a-z](?:[^<>"']|"[^"]*"|'[^']*')*>/gi;
  const attributes = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
  const blocks = [];
  for (const [, tag, attrs, body] of html.matchAll(elements)) {
    if (tag?.toLowerCase() !== "script" || !body) continue;
    const props = new Map();
    for (const [, name, quoted, singleQuoted, unquoted] of attrs.matchAll(attributes)) {
      if (!props.has(name.toLowerCase()))
        props.set(name.toLowerCase(), quoted ?? singleQuoted ?? unquoted ?? "");
    }
    if (props.has("src") || props.get("type") === "application/json") continue;
    // The HTML parser normalizes CRLF/CR; it does not entity-decode script text.
    blocks.push(body.replace(/\r\n?/g, "\n"));
  }
  return blocks;
}

/**
 * Split the catch-all production CSP into the frozen prefix, the script-src
 * directive (bare on the first run, finalized on a no-op rerun) and the frozen
 * suffix. The proxy template can then rebuild the exact same policy at runtime
 * and only append the per-request nonce to script-src.
 */
function parseProductionPolicy(policy) {
  const directives = policy
    .split(";")
    .map((directive) => directive.trim())
    .filter(Boolean);
  const scriptIndexes = directives
    .map((directive, index) => (/^script-src(?:\s|$)/i.test(directive) ? index : -1))
    .filter((index) => index >= 0);
  if (
    scriptIndexes.length !== 1 ||
    directives.some((directive) => /^script-src-(?:elem|attr)(?:\s|$)/i.test(directive))
  ) {
    throw new Error("Unexpected production script policy; cannot apply Phase 0 hashes");
  }
  const [scriptIndex] = scriptIndexes;
  const scriptSrc = directives[scriptIndex];
  const finalized = /^script-src 'self'(?: 'sha256-[A-Za-z0-9+/]{43}=')+$/.test(scriptSrc);
  if (!finalized && scriptSrc !== "script-src 'self'") {
    throw new Error("Unexpected production script policy; cannot apply Phase 0 hashes");
  }
  const prefix = directives.slice(0, scriptIndex).join("; ") + (scriptIndex > 0 ? "; " : "");
  if (prefix.length === 0) {
    throw new Error("Production CSP must declare default-src before script-src");
  }
  const rest = directives
    .slice(scriptIndex + 1)
    .map((directive) => "; " + directive)
    .join("");
  if (prefix + scriptSrc + rest !== policy) {
    throw new Error("Production CSP is not in canonical Phase 0 form");
  }
  return { prefix, rest, scriptSrc, finalized };
}

/** Prerendered/ISR routes stay hash-only: their cached body can never carry a fresh nonce. */
async function readPrerenderedRoutes(dist) {
  const manifestPath = join(dist, "prerender-manifest.json");
  let source;
  try {
    source = await readFile(manifestPath, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") {
      throw new Error("Missing .next/prerender-manifest.json; cannot freeze prerendered routes");
    }
    throw error;
  }
  const manifest = JSON.parse(source);
  const complete = Object.entries(manifest.routes ?? {})
    .filter(([, entry]) => entry?.response === "complete")
    .map(([route]) => route);
  if (complete.length === 0) {
    throw new Error("Missing prerendered routes in .next/prerender-manifest.json");
  }
  // /feed.xml is a rewrite to a prerendered API route and shares the same
  // hash-only policy.
  return [...new Set([...complete, "/feed.xml"])].sort();
}

// Only the data-only Turbopack bootstrap, Next Flight payloads, and the deterministic
// RootLayout theme/paper & prologue epigraph pre-paint scripts emitted for static shells are trusted.
const turbopack =
  /^\(globalThis\["TURBOPACK"\] \|\| \(globalThis\["TURBOPACK"\] = \[\]\)\)\.push\(\{"otherChunks":\[(?:"static\/chunks\/[a-zA-Z0-9_.~-]+\.js"(?:,"static\/chunks\/[a-zA-Z0-9_.~-]+\.js")*)?\],"runtimeModuleIds":\[(?:(?:0|[1-9]\d*)(?:,(?:0|[1-9]\d*))*)?\]\}\);$/;
const flight =
  /^(?:\(self\.__next_f=self\.__next_f\|\|\[\]\)\.push\(\[0\]\);?|self\.__next_f\.push\(\[(?:[13],"(?:[^"\\]|\\.)*"|2,null)\]\);?)+$/;

function isAuthorizedInlineScript(script) {
  return (
    script === THEME_INIT_SCRIPT ||
    script === PROLOGUE_EPIGRAPH_INIT_SCRIPT ||
    flight.test(script) ||
    turbopack.test(script)
  );
}

const patchableExtensions = [".js", ".js.map"];

// Never follow Next's generated .next/node_modules junctions or walk the
// multi-hundred-megabyte turbopack cache: only emitted build artifacts carry the
// CSP template, and following symlinks could read or rewrite files outside the
// build output.
const unscannedDirectories = new Set(["cache", "node_modules", "types"]);

async function listPatchableFiles(currentDir) {
  let entries;
  try {
    entries = await readdir(currentDir, { withFileTypes: true });
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
  const files = [];
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    const full = join(currentDir, entry.name);
    if (entry.isDirectory()) {
      if (unscannedDirectories.has(entry.name)) continue;
      files.push(...(await listPatchableFiles(full)));
    } else if (
      entry.isFile() &&
      patchableExtensions.some((extension) => entry.name.endsWith(extension))
    ) {
      files.push(full);
    }
  }
  return files;
}

async function listEveryFile(currentDir, distRoot = currentDir) {
  let entries;
  try {
    entries = await readdir(currentDir, { withFileTypes: true });
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
  const files = [];
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    const full = join(currentDir, entry.name);
    if (entry.isDirectory()) {
      if (unscannedDirectories.has(entry.name)) continue;
      // Next keeps the independent development server output alongside production.
      if (currentDir === distRoot && entry.name === "dev") continue;
      files.push(...(await listEveryFile(full, distRoot)));
    } else if (entry.isFile()) {
      files.push(full);
    }
  }
  return files;
}

/**
 * Final guard: once the build is finalized the placeholder must not survive in
 * any deployable artifact - not only the executable chunks but also the source
 * maps that carry the compiled template verbatim.
 */
async function assertNoResidualPlaceholder(dist) {
  for (const file of await listEveryFile(dist)) {
    const source = await readFile(file, "utf8");
    for (const placeholder of cspPlaceholders) {
      if (source.includes(placeholder)) {
        throw new Error("CSP placeholder " + placeholder + " survived finalization in " + file);
      }
    }
  }
}

/**
 * The proxy chunk is compiled before this script runs, so its CSP template still
 * contains four placeholder tokens. Rewrite every copy (server chunks and, under
 * the Vercel adapter, the request handlers compiled into .next/output/functions)
 * with the exact sorted hash list, the frozen non-script directives and the
 * prerendered route list that also go into the routes manifests. A build without
 * any hit - or with a leftover token - is unrecoverable and must fail instead of
 * shipping a CSP that blocks the static shell.
 */
async function patchCompiledCspTemplate(dist, replacements, expectedScriptSrc) {
  const distRoots = [join(dist, "server"), join(dist, "output", "functions")];
  const files = [];
  for (const root of distRoots) files.push(...(await listPatchableFiles(root)));
  const pending = [];
  const seen = new Set();
  let occurrences = 0;
  for (const file of files) {
    let source = await readFile(file, "utf8");
    let hits = 0;
    for (const [placeholder, value] of replacements) {
      const count = source.split(placeholder).length - 1;
      if (count === 0) continue;
      seen.add(placeholder);
      hits += count;
      source = source.split(placeholder).join(value);
    }
    if (hits === 0) continue;
    occurrences += hits;
    for (const placeholder of cspPlaceholders) {
      if (source.includes(placeholder)) {
        throw new Error("CSP placeholder " + placeholder + " survived replacement in " + file);
      }
    }
    pending.push([file, source]);
  }
  if (occurrences === 0) {
    // A rerun against an already finalized build (for example a CI double build)
    // is a no-op, but only if the compiled chunk really carries the expected
    // hash allowlist. An unpatched or stale chunk must still fail the build.
    for (const file of files) {
      const source = await readFile(file, "utf8");
      if (source.includes(expectedScriptSrc)) {
        return { files: 0, occurrences: 0, skipped: true };
      }
    }
    throw new Error(
      "Missing " +
        PHASE0_CSP_SCRIPT_SRC_PLACEHOLDER +
        " in compiled .next/server proxy chunks; cannot authorize the static shell",
    );
  }
  const missing = replacements
    .map(([placeholder]) => placeholder)
    .filter((placeholder) => !seen.has(placeholder));
  if (missing.length > 0) {
    throw new Error(
      "Missing " +
        missing.join(", ") +
        " in compiled .next/server proxy chunks; cannot authorize the static shell",
    );
  }
  await Promise.all(pending.map(([file, contents]) => writeFile(file, contents)));
  await assertNoResidualPlaceholder(dist);
  return { files: pending.length, occurrences, skipped: false };
}

function matchesShellRoutes(route, pattern) {
  if (typeof pattern !== "string" || route.has?.length || route.missing?.length) return false;
  const regex = new RegExp(pattern);
  return ["/", "/404", "/500", "/missing/deep-page"].every((path) => regex.test(path));
}

export async function applyPhase0Csp(dist, vercelAdapter = false) {
  const nextPath = join(dist, "routes-manifest.json");
  const outputPath = join(dist, "output", "config.json");
  const discoveredAppHtmls = await listAppHtmlFiles(join(dist, "server", "app"));
  const extraAppShells = discoveredAppHtmls
    .filter((file) => !requiredAppShells.includes(file))
    .sort();
  const shellFiles = vercelAdapter
    ? [...requiredAppShells, ...extraAppShells]
    : [...requiredAppShells, ...extraAppShells, ...optionalPageShells];

  const [nextJson, outputJson, ...htmlFiles] = await Promise.all([
    readFile(nextPath, "utf8"),
    readOptional(outputPath),
    ...shellFiles.map((file) => readOptional(join(dist, file))),
  ]);
  if (vercelAdapter && outputJson === undefined) {
    throw new Error("Missing Vercel build output .next/output/config.json");
  }
  const next = JSON.parse(nextJson);
  const nextHeaders = next.headers?.flatMap((route) =>
    route.headers
      .filter(({ key }) => key.toLowerCase() === cspHeader)
      .map((header) => ({ route, header })),
  );
  if (
    next.version !== 3 ||
    nextHeaders?.length !== 1 ||
    nextHeaders[0].route.source !== "/:path*" ||
    !matchesShellRoutes(nextHeaders[0].route, nextHeaders[0].route.regex)
  ) {
    throw new Error("Missing unique catch-all CSP in Next routes-manifest.json");
  }
  const nextHeader = nextHeaders[0].header;
  const originalPolicy = nextHeader.value;
  const productionPolicy = parseProductionPolicy(originalPolicy);
  const prerenderedRoutes = await readPrerenderedRoutes(dist);

  let sources = [];
  if (!productionPolicy.finalized) {
    // Always authorize the frozen pre-paint theme script even on Vercel Build Output
    // builds where `_not-found.html` is omitted or relocated from `server/app/`.
    const hashes = new Set([
      "'sha256-" + createHash("sha256").update(THEME_INIT_SCRIPT).digest("base64") + "'",
    ]);
    for (const [index, html] of htmlFiles.entries()) {
      const blocks = inlineScripts(html ?? "");
      // A route that Next renders per request (e.g. `/` under ruling A) emits an
      // empty or missing `server/app/index.html`: the shell carries no Flight
      // scripts and contributes no hashes, so a blank index shell is allowed.
      // `_not-found.html` stays mandatory for standard builds — on Vercel's
      // Build Output adapter, Next may relocate/omit `server/app/_not-found.html`.
      const blankDynamicIndexShell =
        shellFiles[index] === "server/app/index.html" && (html ?? "").trim().length === 0;
      const missingVercelAdapterNotFound =
        vercelAdapter &&
        shellFiles[index] === "server/app/_not-found.html" &&
        (html ?? "").trim().length === 0;
      if (
        index < requiredAppShells.length &&
        !blankDynamicIndexShell &&
        !missingVercelAdapterNotFound &&
        !blocks.some((block) => flight.test(block.trim()))
      ) {
        throw new Error("Missing prerendered Next Flight scripts in " + shellFiles[index]);
      }
      for (const block of blocks) {
        const script = block.trim();
        if (!isAuthorizedInlineScript(script)) {
          throw new Error("Unexpected inline script in " + shellFiles[index]);
        }
        hashes.add("'sha256-" + createHash("sha256").update(block).digest("base64") + "'");
      }
    }
    sources = [...hashes].sort();
    productionPolicy.scriptSrc = ["script-src 'self'", ...sources].join(" ");
    nextHeader.value = productionPolicy.prefix + productionPolicy.scriptSrc + productionPolicy.rest;
  }

  // With Vercel's adapter, the Build Output API v3 routing config is compiled
  // before the build script returns. Update that actual routing header too.
  let output;
  if (outputJson !== undefined) {
    output = JSON.parse(outputJson);
    const outputHeaders = output.routes?.flatMap((route) =>
      Object.keys(route.headers ?? {})
        .filter((key) => key.toLowerCase() === cspHeader)
        .map((key) => ({ route, key })),
    );
    if (
      output.version !== 3 ||
      outputHeaders?.length !== 1 ||
      outputHeaders[0].route.continue !== true ||
      !matchesShellRoutes(outputHeaders[0].route, outputHeaders[0].route.src) ||
      output.routes
        .slice(0, output.routes.indexOf(outputHeaders[0].route))
        .some((route) => route.handle)
    ) {
      throw new Error("Missing unique catch-all CSP in Vercel build output config.json");
    }
    const [
      {
        route: { headers },
        key,
      },
    ] = outputHeaders;
    if (headers[key] !== originalPolicy) {
      throw new Error("Vercel build output CSP differs from the Next routes manifest");
    }
    headers[key] = nextHeader.value;
  }
  // The proxy template is `script-src 'self' __PHASE0_CSP_SCRIPT_SRC__`, so the
  // script placeholder expands to the hash sources only, not the directive.
  const scriptHashSources = productionPolicy.scriptSrc.replace(/^script-src 'self'\s*/, "").trim();
  // Patch the compiled proxy only after every manifest check above passed, so a
  // failed build never publishes partially rewritten output.
  const patch = await patchCompiledCspTemplate(
    dist,
    [
      [PHASE0_CSP_POLICY_PREFIX_PLACEHOLDER, productionPolicy.prefix],
      [PHASE0_CSP_SCRIPT_SRC_PLACEHOLDER, scriptHashSources],
      [PHASE0_CSP_POLICY_REST_PLACEHOLDER, productionPolicy.rest],
      [PHASE0_CSP_PRERENDERED_ROUTES_PLACEHOLDER, prerenderedRoutes.join(",")],
    ],
    productionPolicy.scriptSrc,
  );
  if (output !== undefined) {
    await writeFile(outputPath, JSON.stringify(output) + "\n");
  }
  await writeFile(nextPath, JSON.stringify(next) + "\n");
  return {
    finalized: productionPolicy.finalized,
    hashes: sources.length,
    prerenderedRoutes: prerenderedRoutes.length,
    patch,
  };
}

if (import.meta.main) {
  await applyPhase0Csp(
    fileURLToPath(new URL("../.next", import.meta.url)),
    Boolean(process.env.NEXT_ADAPTER_PATH) || process.env.NEXT_ENABLE_ADAPTER === "1",
  );
}
