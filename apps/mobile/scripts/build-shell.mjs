import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const mobileRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = resolve(mobileRoot, "..", "..");
const distDir = resolve(mobileRoot, "dist");
const brandSvgPath = resolve(repoRoot, "apps", "web", "public", "brand-mark.svg");

const DEFAULT_SERVER_URL = "https://powlshaw.vercel.app";

function resolveServerUrl() {
  const raw = (process.env.POWLSHAW_APP_URL ?? DEFAULT_SERVER_URL).trim();
  const parsed = new URL(raw);
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error(`Unsupported POWLSHAW_APP_URL protocol: ${parsed.protocol}`);
  }
  return parsed.origin;
}

function escapeAttr(value) {
  return value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");
}

function buildHtmlDocument({ mode, serverUrl, brandMarkSvg }) {
  const isOffline = mode === "offline";
  const title = isOffline ? "破晓 · 暂未连线" : "破晓 · PowlShaw";
  const heading = isOffline ? "暂未能连上破晓" : "破晓 · PowlShaw";
  const lead = isOffline
    ? "当前设备似乎处于离线或网络波动状态。请检查网络连接后点击下方按钮重新进入。"
    : "正在展开素纸，连接破晓文学档案与共同体阅读空间…";
  const actionLabel = isOffline ? "重新连接" : "立即进入";

  return `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="utf-8" />
    <meta
      name="viewport"
      content="width=device-width, initial-scale=1, viewport-fit=cover"
    />
    <meta name="color-scheme" content="light dark" />
    <meta name="theme-color" media="(prefers-color-scheme: light)" content="#F9F8F5" />
    <meta name="theme-color" media="(prefers-color-scheme: dark)" content="#141311" />
    <title>${title}</title>
    <style>
      :root {
        --bg-page: #f9f8f5;
        --bg-sheet: #ffffff;
        --ink-primary: #1b1a18;
        --ink-secondary: #53504a;
        --ink-muted: #716d65;
        --border-hair: rgba(27, 26, 24, 0.13);
        --border-control: #807b73;
        --brand-accent: #b2342c;
        --brand-ink: #9e2a22;
        --safe-top: var(--safe-area-inset-top, env(safe-area-inset-top, 0px));
        --safe-bottom: var(--safe-area-inset-bottom, env(safe-area-inset-bottom, 0px));
      }
      @media (prefers-color-scheme: dark) {
        :root {
          --bg-page: #141311;
          --bg-sheet: #1c1a18;
          --ink-primary: #ebe6dd;
          --ink-secondary: #bcb5a9;
          --ink-muted: #989084;
          --border-hair: rgba(235, 230, 221, 0.14);
          --border-control: #7e786e;
          --brand-accent: #cc6258;
          --brand-ink: #f09f95;
        }
      }
      * {
        box-sizing: border-box;
      }
      html,
      body {
        margin: 0;
        min-height: 100dvh;
        background-color: var(--bg-page);
        color: var(--ink-primary);
        font-family:
          "Noto Serif SC", "Source Han Serif SC", "Songti SC", Georgia, serif;
        -webkit-text-size-adjust: 100%;
      }
      body {
        display: flex;
        align-items: center;
        justify-content: center;
        padding: calc(2rem + var(--safe-top)) 1.5rem calc(2rem + var(--safe-bottom));
      }
      .folio {
        width: min(100%, 26rem);
        border: 1px solid var(--border-hair);
        border-top: 2px solid var(--ink-primary);
        background: var(--bg-sheet);
        padding: 2rem 1.75rem;
        text-align: center;
      }
      .mark {
        width: 56px;
        height: 56px;
        margin: 0 auto 1.25rem;
        color: var(--ink-primary);
      }
      .mark svg {
        display: block;
        width: 100%;
        height: 100%;
      }
      .eyebrow {
        margin: 0 0 0.5rem;
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        font-size: 11px;
        letter-spacing: 0.16em;
        color: var(--ink-muted);
      }
      h1 {
        margin: 0 0 0.75rem;
        font-size: 1.35rem;
        font-weight: 500;
        letter-spacing: 0.06em;
      }
      p {
        margin: 0 0 1.5rem;
        font-family: system-ui, -apple-system, "PingFang SC", "Noto Sans CJK SC", sans-serif;
        font-size: 0.875rem;
        line-height: 1.75;
        color: var(--ink-secondary);
      }
      .actions {
        display: flex;
        flex-direction: column;
        gap: 0.75rem;
      }
      button {
        min-height: 44px;
        width: 100%;
        cursor: pointer;
        border: 1px solid var(--brand-accent);
        background: transparent;
        color: var(--brand-ink);
        font-family: system-ui, -apple-system, "PingFang SC", "Noto Sans CJK SC", sans-serif;
        font-size: 0.875rem;
        font-weight: 500;
        letter-spacing: 0.12em;
      }
      button:active {
        opacity: 0.78;
      }
      .host {
        margin-top: 1.25rem;
        padding-top: 0.9rem;
        border-top: 1px solid var(--border-hair);
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        font-size: 11px;
        color: var(--ink-muted);
        word-break: break-all;
      }
      .status {
        margin-top: 0.75rem;
        min-height: 1.25rem;
        font-family: system-ui, -apple-system, "PingFang SC", sans-serif;
        font-size: 12px;
        color: var(--ink-muted);
      }
    </style>
  </head>
  <body data-server-url="${escapeAttr(serverUrl)}" data-mode="${mode}">
    <main class="folio">
      <div class="mark" aria-hidden="true">${brandMarkSvg}</div>
      <div class="eyebrow">POWLSHAW · EST. 2017</div>
      <h1>${heading}</h1>
      <p>${lead}</p>
      <div class="actions">
        <button id="retry-btn" type="button">${actionLabel}</button>
      </div>
      <div id="status" class="status" role="status" aria-live="polite"></div>
      <div class="host">${escapeAttr(serverUrl)}</div>
    </main>
    <script>
      (function () {
        var target = document.body.getAttribute("data-server-url") || "${DEFAULT_SERVER_URL}";
        var mode = document.body.getAttribute("data-mode");
        var statusEl = document.getElementById("status");
        var retryBtn = document.getElementById("retry-btn");
        function go() {
          if (statusEl) statusEl.textContent = "正在连接破晓…";
          window.location.replace(target + "/home");
        }
        if (retryBtn) {
          retryBtn.addEventListener("click", go);
        }
        window.addEventListener("online", function () {
          if (statusEl) statusEl.textContent = "网络已恢复，正在重连…";
          window.setTimeout(go, 350);
        });
        if (mode === "boot" && navigator.onLine !== false) {
          window.setTimeout(go, 120);
        }
      })();
    </script>
  </body>
</html>
`;
}

async function main() {
  const serverUrl = resolveServerUrl();
  const brandMarkSvg = (await readFile(brandSvgPath, "utf8"))
    .replaceAll('color="#1b1a18"', 'color="currentColor"')
    .trim();

  await mkdir(distDir, { recursive: true });
  await Promise.all([
    writeFile(
      resolve(distDir, "index.html"),
      buildHtmlDocument({ mode: "boot", serverUrl, brandMarkSvg }),
      "utf8",
    ),
    writeFile(
      resolve(distDir, "offline.html"),
      buildHtmlDocument({ mode: "offline", serverUrl, brandMarkSvg }),
      "utf8",
    ),
  ]);

  console.log(`[mobile:shell] Built boot + offline shell for ${serverUrl}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
