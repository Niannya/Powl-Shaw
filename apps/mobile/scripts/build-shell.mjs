import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const mobileRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = resolve(mobileRoot, "..", "..");
const distDir = resolve(mobileRoot, "dist");
const brandSvgPath = resolve(repoRoot, "apps", "web", "public", "brand-mark.svg");

const DEFAULT_SERVER_URL = "https://powlshaw.com";
const LEGACY_DEFAULT_URLS = ["https://powlshaw.vercel.app"];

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

function buildHtmlDocument({ mode, serverUrl, brandMarkSvg, appVersion }) {
  const isOffline = mode === "offline";
  const title = isOffline ? "破晓 · 离线中心与连接诊断" : "破晓 · PowlShaw";

  return `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
    <meta http-equiv="Content-Security-Policy" content="default-src 'self' 'unsafe-inline' https: capacitor:; img-src 'self' data: https:; connect-src 'self' https: http://localhost:* http://127.0.0.1:*; object-src 'none'; base-uri 'self';" />
    <meta name="color-scheme" content="light dark" />
    <meta name="theme-color" media="(prefers-color-scheme: light)" content="#F9F8F5" />
    <meta name="theme-color" media="(prefers-color-scheme: dark)" content="#181511" />
    <title>${title}</title>
    <style>
      :root {
        --bg-page: #f9f8f5;
        --bg-sheet: #ffffff;
        --bg-whisper: #f4f2ec;
        --ink-primary: #1b1a18;
        --ink-secondary: #53504a;
        --ink-muted: #716d65;
        --border-hair: rgba(27, 26, 24, 0.13);
        --border-control: #807b73;
        --brand-accent: #b2342c;
        --brand-ink: #9e2a22;
        --ok-ink: #2b665b;
        --safe-top: var(--safe-area-inset-top, env(safe-area-inset-top, 0px));
        --safe-bottom: var(--safe-area-inset-bottom, env(safe-area-inset-bottom, 0px));
        --reader-size: 16px;
      }
      @media (prefers-color-scheme: dark) {
        :root:not([data-theme="light"]) {
          --bg-page: #181511;
          --bg-sheet: #1c1a18;
          --bg-whisper: #22201d;
          --ink-primary: #ebe6dd;
          --ink-secondary: #bcb5a9;
          --ink-muted: #989084;
          --border-hair: rgba(235, 230, 221, 0.14);
          --border-control: #7e786e;
          --brand-accent: #cc6258;
          --brand-ink: #f09f95;
          --ok-ink: #82c2b5;
        }
      }
      :root[data-theme="dark"] {
        --bg-page: #181511;
        --bg-sheet: #1c1a18;
        --bg-whisper: #22201d;
        --ink-primary: #ebe6dd;
        --ink-secondary: #bcb5a9;
        --ink-muted: #989084;
        --border-hair: rgba(235, 230, 221, 0.14);
        --border-control: #7e786e;
        --brand-accent: #cc6258;
        --brand-ink: #f09f95;
        --ok-ink: #82c2b5;
      }
      /* Dedicated Reading-Surface Paper Palettes (Option A · 5 Day + 5 Night, independent per mode) */
      :root[data-theme="light"][data-reading-paper-day="warm"] [data-reading-surface="true"] {
        --bg-sheet: #faf5ea;
        --bg-whisper: #f2ebdc;
        --ink-primary: #221e17;
        --ink-secondary: #52493d;
        --ink-muted: #6a6052;
        --border-hair: rgba(34, 30, 23, 0.14);
        --border-control: #7a7061;
      }
      :root[data-theme="light"][data-reading-paper-day="sage"] [data-reading-surface="true"] {
        --bg-sheet: #eff6f1;
        --bg-whisper: #e4efe7;
        --ink-primary: #19231d;
        --ink-secondary: #44534a;
        --ink-muted: #5b6c62;
        --border-hair: rgba(25, 35, 29, 0.14);
        --border-control: #6e7f75;
      }
      :root[data-theme="light"][data-reading-paper-day="mist"] [data-reading-surface="true"] {
        --bg-sheet: #f1f2f3;
        --bg-whisper: #e7e9eb;
        --ink-primary: #1c1e1e;
        --ink-secondary: #4c5050;
        --ink-muted: #636767;
        --border-hair: rgba(28, 30, 30, 0.14);
        --border-control: #747979;
      }
      :root[data-theme="light"][data-reading-paper-day="sepia"] [data-reading-surface="true"] {
        --bg-sheet: #f5eee0;
        --bg-whisper: #ece2cf;
        --ink-primary: #272017;
        --ink-secondary: #524536;
        --ink-muted: #665847;
        --border-hair: rgba(39, 32, 23, 0.14);
        --border-control: #766756;
      }
      @media (prefers-color-scheme: light) {
        :root:not([data-theme="dark"])[data-reading-paper-day="warm"] [data-reading-surface="true"] {
          --bg-sheet: #faf5ea;
          --bg-whisper: #f2ebdc;
          --ink-primary: #221e17;
          --ink-secondary: #52493d;
          --ink-muted: #6a6052;
          --border-hair: rgba(34, 30, 23, 0.14);
          --border-control: #7a7061;
        }
        :root:not([data-theme="dark"])[data-reading-paper-day="sage"] [data-reading-surface="true"] {
          --bg-sheet: #eff6f1;
          --bg-whisper: #e4efe7;
          --ink-primary: #19231d;
          --ink-secondary: #44534a;
          --ink-muted: #5b6c62;
          --border-hair: rgba(25, 35, 29, 0.14);
          --border-control: #6e7f75;
        }
        :root:not([data-theme="dark"])[data-reading-paper-day="mist"] [data-reading-surface="true"] {
          --bg-sheet: #f1f2f3;
          --bg-whisper: #e7e9eb;
          --ink-primary: #1c1e1e;
          --ink-secondary: #4c5050;
          --ink-muted: #636767;
          --border-hair: rgba(28, 30, 30, 0.14);
          --border-control: #747979;
        }
        :root:not([data-theme="dark"])[data-reading-paper-day="sepia"] [data-reading-surface="true"] {
          --bg-sheet: #f5eee0;
          --bg-whisper: #ece2cf;
          --ink-primary: #272017;
          --ink-secondary: #524536;
          --ink-muted: #665847;
          --border-hair: rgba(39, 32, 23, 0.14);
          --border-control: #766756;
        }
      }
      @media (prefers-color-scheme: dark) {
        :root:not([data-theme="light"]) [data-reading-surface="true"] {
          --bg-sheet: #1c1a18;
          --bg-whisper: #22201d;
          --ink-primary: #e4dfd6;
          --ink-secondary: #b8b1a5;
          --ink-muted: #978f83;
          --border-hair: rgba(235, 230, 221, 0.14);
          --border-control: #7e786e;
        }
        :root:not([data-theme="light"])[data-reading-paper-night="warm"] [data-reading-surface="true"] {
          --bg-sheet: #221e19;
          --bg-whisper: #29241e;
          --ink-primary: #e4dbce;
          --ink-secondary: #baaea0;
          --ink-muted: #9d9180;
          --border-hair: rgba(228, 219, 206, 0.15);
          --border-control: #877b6b;
        }
        :root:not([data-theme="light"])[data-reading-paper-night="sage"] [data-reading-surface="true"] {
          --bg-sheet: #1a211e;
          --bg-whisper: #212a26;
          --ink-primary: #dce5df;
          --ink-secondary: #aebcb3;
          --ink-muted: #90a095;
          --border-hair: rgba(220, 229, 223, 0.15);
          --border-control: #798a7f;
        }
        :root:not([data-theme="light"])[data-reading-paper-night="indigo"] [data-reading-surface="true"] {
          --bg-sheet: #1d2024;
          --bg-whisper: #24282e;
          --ink-primary: #dce2e8;
          --ink-secondary: #b0b9c3;
          --ink-muted: #929da9;
          --border-hair: rgba(220, 226, 232, 0.15);
          --border-control: #7d8996;
        }
        :root:not([data-theme="light"])[data-reading-paper-night="obsidian"] [data-reading-surface="true"] {
          --bg-sheet: #151514;
          --bg-whisper: #1d1d1b;
          --ink-primary: #d6d2ca;
          --ink-secondary: #aaa59c;
          --ink-muted: #8e8980;
          --border-hair: rgba(214, 210, 202, 0.16);
          --border-control: #77736a;
        }
      }
      :root[data-theme="dark"] [data-reading-surface="true"] {
        --bg-sheet: #1c1a18;
        --bg-whisper: #22201d;
        --ink-primary: #e4dfd6;
        --ink-secondary: #b8b1a5;
        --ink-muted: #978f83;
        --border-hair: rgba(235, 230, 221, 0.14);
        --border-control: #7e786e;
      }
      :root[data-theme="dark"][data-reading-paper-night="warm"] [data-reading-surface="true"] {
        --bg-sheet: #221e19;
        --bg-whisper: #29241e;
        --ink-primary: #e4dbce;
        --ink-secondary: #baaea0;
        --ink-muted: #9d9180;
        --border-hair: rgba(228, 219, 206, 0.15);
        --border-control: #877b6b;
      }
      :root[data-theme="dark"][data-reading-paper-night="sage"] [data-reading-surface="true"] {
        --bg-sheet: #1a211e;
        --bg-whisper: #212a26;
        --ink-primary: #dce5df;
        --ink-secondary: #aebcb3;
        --ink-muted: #90a095;
        --border-hair: rgba(220, 229, 223, 0.15);
        --border-control: #798a7f;
      }
      :root[data-theme="dark"][data-reading-paper-night="indigo"] [data-reading-surface="true"] {
        --bg-sheet: #1d2024;
        --bg-whisper: #24282e;
        --ink-primary: #dce2e8;
        --ink-secondary: #b0b9c3;
        --ink-muted: #929da9;
        --border-hair: rgba(220, 226, 232, 0.15);
        --border-control: #7d8996;
      }
      :root[data-theme="dark"][data-reading-paper-night="obsidian"] [data-reading-surface="true"] {
        --bg-sheet: #151514;
        --bg-whisper: #1d1d1b;
        --ink-primary: #d6d2ca;
        --ink-secondary: #aaa59c;
        --ink-muted: #8e8980;
        --border-hair: rgba(214, 210, 202, 0.16);
        --border-control: #77736a;
      }
      .paper-strip {
        display: grid;
        grid-template-columns: repeat(5, minmax(0, 1fr));
        gap: 0.4rem;
        margin-bottom: 0.85rem;
      }
      .paper-btn {
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        gap: 0.25rem;
        min-height: 48px;
        padding: 0.3rem 0.25rem;
        border: 1px solid var(--border-control);
        background: var(--bg-sheet);
        color: var(--ink-primary);
        font-size: 12px;
        font-weight: 500;
        cursor: pointer;
      }
      .paper-btn[aria-pressed="true"] {
        border-color: var(--brand-accent);
        background: var(--bg-whisper);
        color: var(--brand-ink);
        text-decoration: underline;
        text-underline-offset: 0.18em;
      }
      .paper-chip {
        display: block;
        width: 24px;
        height: 14px;
        border: 1px solid var(--border-control);
      }
      * { box-sizing: border-box; }
      html, body {
        margin: 0;
        min-height: 100dvh;
        background-color: var(--bg-page);
        color: var(--ink-primary);
        font-family: "Noto Serif SC", "Source Han Serif SC", "Songti SC", Georgia, serif;
        -webkit-text-size-adjust: 100%;
      }
      body {
        padding: calc(1.25rem + var(--safe-top)) 1rem calc(2rem + var(--safe-bottom));
      }
      .shell {
        width: min(100%, 42rem);
        margin: 0 auto;
      }
      .topbar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 0.75rem;
        padding-bottom: 0.75rem;
        margin-bottom: 1rem;
        border-bottom: 1px solid var(--border-hair);
      }
      .brand {
        display: inline-flex;
        align-items: center;
        gap: 0.6rem;
      }
      .brand-mark {
        width: 28px;
        height: 28px;
        color: var(--ink-primary);
      }
      .brand-mark svg { display: block; width: 100%; height: 100%; }
      .brand-title {
        font-size: 1rem;
        letter-spacing: 0.08em;
      }
      .brand-sub {
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        font-size: 11px;
        letter-spacing: 0.12em;
        color: var(--ink-muted);
      }
      .ui-font {
        font-family: system-ui, -apple-system, "PingFang SC", "Noto Sans CJK SC", sans-serif;
      }
      .tabs {
        display: grid;
        grid-template-columns: 1fr 1fr;
        border: 1px solid var(--border-hair);
        background: var(--bg-sheet);
        margin-bottom: 1rem;
      }
      .tab {
        min-height: 44px;
        border: 0;
        background: transparent;
        color: var(--ink-secondary);
        font-size: 13px;
        font-weight: 500;
        letter-spacing: 0.06em;
        cursor: pointer;
        border-bottom: 2px solid transparent;
      }
      .tab[aria-selected="true"] {
        color: var(--brand-ink);
        border-bottom-color: var(--brand-accent);
        background: var(--bg-whisper);
      }
      .card {
        border: 1px solid var(--border-hair);
        border-top: 2px solid var(--ink-primary);
        background: var(--bg-sheet);
        padding: 1.5rem 1.25rem;
      }
      h1 {
        margin: 0 0 0.5rem;
        font-size: 1.28rem;
        font-weight: 500;
        letter-spacing: 0.04em;
      }
      p {
        margin: 0 0 1rem;
        font-size: 0.875rem;
        line-height: 1.75;
        color: var(--ink-secondary);
      }
      .diag {
        margin: 0 0 1.25rem;
        padding: 0.75rem 0.9rem;
        border-left: 2px solid var(--border-control);
        background: var(--bg-whisper);
        font-size: 12.5px;
        line-height: 1.65;
        color: var(--ink-secondary);
      }
      .btn-row {
        display: flex;
        flex-wrap: wrap;
        gap: 0.65rem;
      }
      .btn {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        min-height: 44px;
        padding: 0 1.1rem;
        border: 1px solid var(--border-control);
        background: transparent;
        color: var(--ink-primary);
        font-size: 13px;
        font-weight: 500;
        letter-spacing: 0.06em;
        cursor: pointer;
      }
      .btn-primary {
        flex: 1 1 10rem;
        border-color: var(--brand-accent);
        color: var(--brand-ink);
      }
      .btn:disabled {
        opacity: 0.55;
        cursor: wait;
      }
      .btn:active:not(:disabled) {
        opacity: 0.75;
      }
      .status {
        margin-top: 0.85rem;
        min-height: 1.4rem;
        font-size: 12.5px;
        line-height: 1.6;
        color: var(--ink-muted);
      }
      .status[data-tone="ok"] { color: var(--ok-ink); }
      .status[data-tone="err"] { color: var(--brand-ink); }
      .field-group {
        margin-top: 1.25rem;
        padding-top: 1.1rem;
        border-top: 1px solid var(--border-hair);
      }
      .field-label {
        display: block;
        margin-bottom: 0.45rem;
        font-size: 12px;
        font-weight: 500;
        color: var(--ink-muted);
      }
      .input {
        width: 100%;
        min-height: 44px;
        padding: 0.5rem 0.75rem;
        border: 1px solid var(--border-control);
        background: var(--bg-page);
        color: var(--ink-primary);
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        font-size: 16px;
      }
      .list {
        border: 1px solid var(--border-hair);
        background: var(--bg-sheet);
      }
      .list-item {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 0.75rem;
        padding: 0.85rem 1rem;
        border-bottom: 1px solid var(--border-hair);
      }
      .list-item:last-child { border-bottom: 0; }
      .item-main {
        flex: 1;
        min-width: 0;
        border: 0;
        background: transparent;
        padding: 0;
        text-align: left;
        color: inherit;
        cursor: pointer;
      }
      .item-title {
        font-size: 1rem;
        color: var(--ink-primary);
        line-height: 1.45;
      }
      .item-meta {
        margin-top: 0.25rem;
        font-size: 12px;
        color: var(--ink-muted);
      }
      .badge {
        display: inline-block;
        margin-right: 0.35rem;
        padding: 0 0.3rem;
        border: 1px solid var(--brand-accent);
        color: var(--brand-ink);
        font-size: 11px;
      }
      .reader-bar {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 0.5rem;
        margin-bottom: 0.85rem;
      }
      .reader-prose {
        font-size: var(--reader-size);
        line-height: 1.92;
        color: var(--ink-primary);
        overflow-wrap: break-word;
      }
      .reader-prose p {
        font-family: inherit;
        font-size: inherit;
        line-height: inherit;
        color: inherit;
        margin: 0 0 1em;
      }
      .reader-prose img { max-width: 100%; height: auto; }
      .hidden { display: none; }
    </style>
  </head>
  <body data-default-server="${escapeAttr(serverUrl)}" data-mode="${mode}">
    <div class="shell">
      <header class="topbar">
        <div class="brand">
          <div class="brand-mark" aria-hidden="true">${brandMarkSvg}</div>
          <div>
            <div class="brand-title">破晓</div>
            <div class="brand-sub">POWLSHAW · EST. 2017</div>
          </div>
        </div>
        <button id="theme-toggle" type="button" class="btn ui-font" style="min-height: 44px; padding: 0 0.75rem;">浅 / 深</button>
      </header>

      <div class="tabs ui-font" role="tablist">
        <button id="tab-network" type="button" role="tab" class="tab" aria-selected="true">网络连接与线路</button>
        <button id="tab-library" type="button" role="tab" class="tab" aria-selected="false">离线书架 (<span id="lib-count">0</span>)</button>
      </div>

      <section id="panel-network" class="card">
        <h1 id="net-heading">${isOffline ? "暂未能连上破晓" : "正在连接破晓"}</h1>
        <p id="net-lead" class="ui-font">${isOffline ? "设备当前未能访问破晓线上站点。你可以检测当前线路、切换备用镜像域名，或直接切到上方「离线书架」阅读已缓存作品。" : "正在连接破晓…"}</p>
        <div id="diag-box" class="diag ui-font"></div>

        <div class="btn-row ui-font">
          <button id="retry-btn" type="button" class="btn btn-primary">重新连接并进入</button>
          <button id="probe-btn" type="button" class="btn">测速诊断</button>
          <button id="goto-lib-btn" type="button" class="btn">打开离线书架</button>
        </div>
        <div id="status" class="status ui-font" role="status" aria-live="polite"></div>

        <div class="field-group ui-font">
          <label for="server-input" class="field-label">当前站点地址（支持自定义 HTTPS 域名或反代镜像）</label>
          <input id="server-input" class="input" type="url" inputmode="url" autocomplete="off" spellcheck="false" value="${escapeAttr(serverUrl)}" />
          <div class="btn-row" style="margin-top: 0.65rem;">
            <button id="save-url-btn" type="button" class="btn">保存并连接该地址</button>
            <button id="reset-url-btn" type="button" class="btn">恢复默认地址</button>
          </div>
        </div>

        <div class="field-group ui-font" style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:0.65rem;">
          <span style="font-size:12px;color:var(--ink-muted);">客户端壳版本 v${escapeAttr(appVersion)}</span>
          <div class="btn-row">
            <a id="direct-download-link" href="${escapeAttr(serverUrl)}/api/app/download/latest/android" target="_blank" rel="noopener noreferrer" class="btn" style="text-decoration:none;display:inline-flex;align-items:center;min-height:44px;">直连下载新版</a>
            <a id="github-releases-link" href="https://github.com/Tzimtzum414/PowlShaw/releases/latest" target="_blank" rel="noopener noreferrer" class="btn" style="text-decoration:none;display:inline-flex;align-items:center;min-height:44px;">GitHub 备用 →</a>
          </div>
        </div>
      </section>

      <section id="panel-library" class="hidden">
        <div id="library-list-view">
          <div id="library-error" class="card hidden">
            <p role="alert" class="ui-font">暂时无法读取离线书架，请重试。</p>
            <button type="button" id="library-retry" class="btn">重试</button>
          </div>
          <div id="library-empty" class="card hidden">
            <h1>离线书架暂无内容</h1>
            <p class="ui-font">联网阅读任意公开作品或已解锁共读章节后会自动留存近期记录；也可在阅读页点击「离线保存」永久留存，彻底断网时即可在此继续阅读。</p>
          </div>
          <div id="library-list" class="list"></div>
        </div>

        <div id="library-reader-view" class="hidden">
          <div class="reader-bar ui-font">
            <button id="reader-back-btn" type="button" class="btn">← 返回书架</button>
            <div class="btn-row">
              <button id="font-dec-btn" type="button" class="btn">A-</button>
              <button id="font-inc-btn" type="button" class="btn">A+</button>
            </div>
          </div>
          <div id="reader-paper-strip" class="paper-strip ui-font" role="group" aria-label="阅读纸色"></div>
          <article class="card" data-reading-surface="true">
            <div id="reader-meta" class="ui-font" style="font-size: 12px; color: var(--ink-muted); margin-bottom: 0.4rem;"></div>
            <h1 id="reader-title" style="margin-bottom: 0.35rem; color: var(--ink-primary);"></h1>
            <p id="reader-subtitle" class="ui-font" style="margin-bottom: 1.25rem; padding-bottom: 0.85rem; border-bottom: 1px solid var(--border-hair); color: var(--ink-secondary);"></p>
            <div id="reader-body" class="reader-prose"></div>
          </article>
        </div>
      </section>
    </div>

    <script>
      (function () {
        var STORAGE_URL_KEY = "ps-mobile-server-url";
        var STORAGE_THEME_KEY = "ps-mobile-offline-theme";
        var STORAGE_FONT_KEY = "ps-mobile-offline-font";
        var STORAGE_READING_DAY_KEY = "ps-reading-paper-day";
        var STORAGE_READING_NIGHT_KEY = "ps-reading-paper-night";
        var DAY_PAPERS = [
          { key: "default", label: "纯白", hex: "#FFFFFF" },
          { key: "warm", label: "米白", hex: "#FAF5EA" },
          { key: "sage", label: "浅绿", hex: "#EFF6F1" },
          { key: "mist", label: "浅灰", hex: "#F1F2F3" },
          { key: "sepia", label: "暖黄", hex: "#F5EEE0" }
        ];
        var NIGHT_PAPERS = [
          { key: "default", label: "深灰", hex: "#1C1A18" },
          { key: "warm", label: "暖黑", hex: "#221E19" },
          { key: "sage", label: "墨绿", hex: "#1A211E" },
          { key: "indigo", label: "深蓝", hex: "#1D2024" },
          { key: "obsidian", label: "纯黑", hex: "#151514" }
        ];
        var DEFAULT_URL = document.body.getAttribute("data-default-server") || "${DEFAULT_SERVER_URL}";
        var LEGACY_DEFAULT_URLS = ${JSON.stringify(LEGACY_DEFAULT_URLS)};
        var MODE = document.body.getAttribute("data-mode") || "offline";

        var statusEl = document.getElementById("status");
        var diagEl = document.getElementById("diag-box");
        var retryBtn = document.getElementById("retry-btn");
        var probeBtn = document.getElementById("probe-btn");
        var gotoLibBtn = document.getElementById("goto-lib-btn");
        var serverInput = document.getElementById("server-input");
        var saveUrlBtn = document.getElementById("save-url-btn");
        var resetUrlBtn = document.getElementById("reset-url-btn");
        var tabNetwork = document.getElementById("tab-network");
        var tabLibrary = document.getElementById("tab-library");
        var panelNetwork = document.getElementById("panel-network");
        var panelLibrary = document.getElementById("panel-library");
        var libCountEl = document.getElementById("lib-count");
        var libListEl = document.getElementById("library-list");
        var libEmptyEl = document.getElementById("library-empty");
        var libListView = document.getElementById("library-list-view");
        var libReaderView = document.getElementById("library-reader-view");
        var readerBackBtn = document.getElementById("reader-back-btn");
        var readerMetaEl = document.getElementById("reader-meta");
        var readerTitleEl = document.getElementById("reader-title");
        var readerSubtitleEl = document.getElementById("reader-subtitle");
        var readerBodyEl = document.getElementById("reader-body");
        var themeToggleBtn = document.getElementById("theme-toggle");
        var fontDecBtn = document.getElementById("font-dec-btn");
        var fontIncBtn = document.getElementById("font-inc-btn");
        var readerPaperStrip = document.getElementById("reader-paper-strip");

        function isDarkEffective() {
          var cur = document.documentElement.getAttribute("data-theme");
          if (cur === "dark") return true;
          if (cur === "light") return false;
          return Boolean(window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches);
        }

        function readReadingPaper(mode) {
          var key = mode === "dark" ? STORAGE_READING_NIGHT_KEY : STORAGE_READING_DAY_KEY;
          var list = mode === "dark" ? NIGHT_PAPERS : DAY_PAPERS;
          try {
            var v = localStorage.getItem(key);
            for (var i = 0; i < list.length; i++) {
              if (list[i].key === v) return v;
            }
          } catch (e) {}
          return "default";
        }

        function applyReadingPapers() {
          var dayVal = readReadingPaper("light");
          var nightVal = readReadingPaper("dark");
          document.documentElement.setAttribute("data-reading-paper-day", dayVal);
          document.documentElement.setAttribute("data-reading-paper-night", nightVal);
          if (!readerPaperStrip) return;
          var dark = isDarkEffective();
          var list = dark ? NIGHT_PAPERS : DAY_PAPERS;
          var activeKey = dark ? nightVal : dayVal;
          readerPaperStrip.innerHTML = "";
          list.forEach(function (opt) {
            var btn = document.createElement("button");
            btn.type = "button";
            btn.className = "paper-btn";
            btn.setAttribute("aria-pressed", opt.key === activeKey ? "true" : "false");
            var chip = document.createElement("span");
            chip.className = "paper-chip";
            chip.style.backgroundColor = opt.hex;
            var txt = document.createElement("span");
            txt.textContent = opt.label;
            btn.appendChild(chip);
            btn.appendChild(txt);
            btn.addEventListener("click", function () {
              var storageKey = dark ? STORAGE_READING_NIGHT_KEY : STORAGE_READING_DAY_KEY;
              try { localStorage.setItem(storageKey, opt.key); } catch (e) {}
              applyReadingPapers();
            });
            readerPaperStrip.appendChild(btn);
          });
        }

        var fontSizePx = 16;
        try { fontSizePx = Number(localStorage.getItem(STORAGE_FONT_KEY) || "16") || 16; } catch (e) {}
        function applyFontSize(next) {
          fontSizePx = Math.max(13, Math.min(22, next));
          document.documentElement.style.setProperty("--reader-size", fontSizePx + "px");
          try { localStorage.setItem(STORAGE_FONT_KEY, String(fontSizePx)); } catch (e) {}
        }
        applyFontSize(fontSizePx);

        var savedTheme = null;
        try { savedTheme = localStorage.getItem(STORAGE_THEME_KEY); } catch (e) {}
        if (savedTheme === "dark" || savedTheme === "light") {
          document.documentElement.setAttribute("data-theme", savedTheme);
        }
        if (themeToggleBtn) {
          themeToggleBtn.addEventListener("click", function () {
            var cur = document.documentElement.getAttribute("data-theme");
            var osDark = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
            var effective = cur || (osDark ? "dark" : "light");
            var next = effective === "dark" ? "light" : "dark";
            document.documentElement.setAttribute("data-theme", next);
            try { localStorage.setItem(STORAGE_THEME_KEY, next); } catch (e) {}
            applyReadingPapers();
          });
        }
        applyReadingPapers();

        function setStatus(text, tone) {
          if (!statusEl) return;
          statusEl.textContent = text || "";
          if (tone) statusEl.setAttribute("data-tone", tone);
          else statusEl.removeAttribute("data-tone");
        }

        function normalizeUrl(raw) {
          try {
            var u = new URL(String(raw || "").trim());
            if (u.protocol === "https:") return u.origin;
            if (u.protocol === "http:" && (u.hostname === "localhost" || u.hostname === "127.0.0.1")) {
              return u.origin;
            }
            return null;
          } catch (e) {
            return null;
          }
        }

        function getActiveServerUrl() {
          try {
            var stored = localStorage.getItem(STORAGE_URL_KEY);
            var valid = normalizeUrl(stored);
            if (valid) {
              if (
                LEGACY_DEFAULT_URLS.indexOf(valid) !== -1 &&
                LEGACY_DEFAULT_URLS.indexOf(DEFAULT_URL) === -1
              ) {
                localStorage.removeItem(STORAGE_URL_KEY);
                return DEFAULT_URL;
              }
              return valid;
            }
          } catch (e) {}
          return DEFAULT_URL;
        }

        var isIosShell = /iPhone|iPad|iPod/i.test(navigator.userAgent || "") ||
          (window.Capacitor && typeof window.Capacitor.getPlatform === "function" && window.Capacitor.getPlatform() === "ios");
        var directDownloadLink = document.getElementById("direct-download-link");
        function syncDirectDownloadHref() {
          if (!directDownloadLink) return;
          directDownloadLink.href = getActiveServerUrl() + "/api/app/download/latest/" + (isIosShell ? "ios" : "android");
          directDownloadLink.textContent = isIosShell ? "直连下载 iOS 版" : "直连下载 Android 版";
        }
        syncDirectDownloadHref();

        function wireExternalLink(el, preferSystemBrowserOnAndroid) {
          if (!el) return;
          el.addEventListener("click", function (ev) {
            // On Android, APK downloads inside Chrome Custom Tabs (@capacitor/browser) can stall
            // on DownloadInterstitial; let normal external navigation trigger Intent.ACTION_VIEW.
            if (preferSystemBrowserOnAndroid && !isIosShell) {
              return;
            }
            var browserPlugin = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.Browser;
            if (browserPlugin && typeof browserPlugin.open === "function") {
              ev.preventDefault();
              browserPlugin.open({ url: el.href }).catch(function () {
                window.open(el.href, "_blank", "noopener,noreferrer");
              });
            }
          });
        }
        wireExternalLink(directDownloadLink, true);
        wireExternalLink(document.getElementById("github-releases-link"), false);

        if (serverInput) serverInput.value = getActiveServerUrl();

        function resolveReturnUrl(targetOrigin) {
          var fallback = new URL("/home", targetOrigin);
          try {
            var fromRaw = new URLSearchParams(window.location.search).get("from");
            if (!fromRaw) return fallback;
            var parsed = new URL(fromRaw);
            if (parsed.origin !== targetOrigin) return fallback;
            if (!parsed.pathname || parsed.pathname.indexOf("//") === 0) return fallback;
            if (parsed.pathname === "/offline.html" || parsed.pathname === "/index.html") {
              return fallback;
            }
            return parsed;
          } catch (e) {
            return fallback;
          }
        }

        function explainNetCode(code) {
          var c = String(code || "").trim();
          if (c === "-1009") return "设备当前处于无网络或飞行模式。";
          if (c === "-2" || c === "-1003") return "域名 DNS 解析失败，可能是当前运营商 DNS 抖动，可切换 Wi-Fi / 4G-5G 或开启系统加密 DNS 后重试。";
          if (c === "-8" || c === "-1001") return "连接超时，当前线路波动较大，请点击重试或稍后再试。";
          if (c === "-6" || c === "-1004" || c === "-1005") return "网络握手中断或被重置，可切换 Wi-Fi / 移动数据后重试，或配置备用镜像地址。";
          if (c === "-11" || c === "-1200") return "HTTPS 安全握手异常，请检查系统时间是否准确或网络是否劫持证书。";
          return "底层网络连接失败（代码 " + (c || "NET") + "），可切换 Wi-Fi / 流量后重试，或在下方填写备用镜像域名。";
        }

        function explainDiagnostics() {
          var params = new URLSearchParams(window.location.search);
          var reason = params.get("reason");
          var code = params.get("code");
          var activeUrl = getActiveServerUrl();
          var online = navigator.onLine !== false;
          var returnUrl = resolveReturnUrl(activeUrl);
          var lines = [];
          lines.push(
            "目标地址：" +
              activeUrl +
              (returnUrl.pathname !== "/home" || returnUrl.search || returnUrl.hash
                ? "（重连后将返回原阅读页）"
                : "")
          );
          lines.push("系统网络：" + (online ? "已接入网络（正在等待主站响应）" : "离线（未检测到可用网络）"));
          if (reason === "net") {
            var isLegacyVercel = /\.vercel\.app$/i.test((new URL(activeUrl)).hostname);
            lines.push(
              isLegacyVercel
                ? "错误详情：旧版 vercel.app 在中国大陆直连易受阻，请点击下方「恢复默认地址」切回直连主站 " + DEFAULT_URL + "。"
                : "错误详情：" + explainNetCode(code)
            );
          } else if (reason === "http") {
            lines.push("错误详情：上游服务网关暂时繁忙（HTTP " + (code || "503") + "），请稍后点击重试。");
          } else {
            lines.push("提示：您可以直接点击「测速诊断」确认直连延迟，或打开「离线书架」阅读已缓存篇目。");
          }
          if (diagEl) {
            diagEl.textContent = "";
            lines.forEach(function (l) {
              var row = document.createElement("div");
              row.textContent = l;
              diagEl.appendChild(row);
            });
          }
        }
        explainDiagnostics();

        function probeReachability(origin, timeoutMs) {
          var start = Date.now();
          var limit = timeoutMs || 7000;
          function fetchWithTimeout(url, mode) {
            return new Promise(function (resolve, reject) {
              var settled = false;
              var timer = setTimeout(function () {
                if (settled) return;
                settled = true;
                reject(new Error("timeout"));
              }, limit);
              fetch(url, { method: "GET", mode: mode, cache: "no-store" })
                .then(function (res) {
                  if (settled) return;
                  settled = true;
                  clearTimeout(timer);
                  resolve(res);
                })
                .catch(function (err) {
                  if (settled) return;
                  settled = true;
                  clearTimeout(timer);
                  reject(err);
                });
            });
          }

          return fetchWithTimeout(origin + "/api/ping?t=" + Date.now(), "cors")
            .then(function (res) {
              if (res && res.ok) {
                return { ok: true, ms: Date.now() - start, status: res.status };
              }
              return { ok: false, reason: "http_" + (res ? res.status : "err"), ms: Date.now() - start };
            })
            .catch(function (err) {
              if (err && err.message === "timeout") {
                return { ok: false, reason: "timeout", ms: Date.now() - start };
              }
              // Custom reverse-proxy mirrors without /api/ping CORS headers still fall back to /api/health.
              if (origin !== DEFAULT_URL) {
                return fetchWithTimeout(origin + "/api/health?t=" + Date.now(), "no-cors")
                  .then(function () {
                    return { ok: true, ms: Date.now() - start };
                  })
                  .catch(function (fallbackErr) {
                    return {
                      ok: false,
                      reason: (fallbackErr && fallbackErr.message) || "network_error",
                      ms: Date.now() - start
                    };
                  });
              }
              return { ok: false, reason: (err && err.message) || "network_error", ms: Date.now() - start };
            });
        }

        var busy = false;
        var pendingHostAction = null;
        function connectTo(origin, autoNavigate, hostAction) {
          if (busy) return;
          busy = true;
          if (retryBtn) { retryBtn.disabled = true; retryBtn.textContent = "正在连接…"; }
          if (probeBtn) probeBtn.disabled = true;
          setStatus("正在探测 " + origin + " 的直连延迟（最长 7 秒）…");

          probeReachability(origin, 7000).then(function (res) {
            busy = false;
            if (retryBtn) { retryBtn.disabled = false; retryBtn.textContent = "重新连接并进入"; }
            if (probeBtn) probeBtn.disabled = false;

            if (res.ok) {
              setStatus("直连线路畅通（延迟 " + res.ms + "ms）" + (autoNavigate ? "，正在进入破晓…" : "。"), "ok");
              if (autoNavigate) {
                var effectiveAction = hostAction || pendingHostAction;
                var targetUrlObj = resolveReturnUrl(origin);
                if (effectiveAction === "save") {
                  targetUrlObj.searchParams.set("ps_save_host", "1");
                } else if (effectiveAction === "reset") {
                  targetUrlObj.searchParams.set("ps_reset_host", "1");
                }
                if (targetUrlObj.origin !== origin) {
                  targetUrlObj = new URL("/home", origin);
                }
                pendingHostAction = null;
                setTimeout(function () {
                  window.location.replace(targetUrlObj.toString());
                }, 150);
              }
            } else {
              var msg = res.reason === "timeout"
                ? "连接超时（" + res.ms + "ms）：当前网络未能直达 " + origin + "。建议切换 Wi-Fi / 流量后重试，或先在「离线书架」阅读。"
                : String(res.reason || "").indexOf("http_") === 0
                  ? "上游网关暂时异常（HTTP " + String(res.reason).slice(5) + "，耗时 " + res.ms + "ms）：请稍后重试或先阅读离线书架。"
                  : "连接失败（" + res.reason + "）：请检查网络后重试，或进入「离线书架」。";
              setStatus(msg, "err");
            }
          });
        }

        if (retryBtn) {
          retryBtn.addEventListener("click", function () {
            connectTo(getActiveServerUrl(), true);
          });
        }
        if (probeBtn) {
          probeBtn.addEventListener("click", function () {
            connectTo(getActiveServerUrl(), false);
          });
        }
        if (saveUrlBtn) {
          saveUrlBtn.addEventListener("click", function () {
            var next = normalizeUrl(serverInput && serverInput.value);
            if (!next) {
              setStatus("请输入有效的 https:// 站点地址。", "err");
              return;
            }
            try { localStorage.setItem(STORAGE_URL_KEY, next); } catch (e) {}
            if (serverInput) serverInput.value = next;
            syncDirectDownloadHref();
            var hostAction = next === DEFAULT_URL ? "reset" : "save";
            pendingHostAction = hostAction;
            explainDiagnostics();
            connectTo(next, true, hostAction);
          });
        }
        if (resetUrlBtn) {
          resetUrlBtn.addEventListener("click", function () {
            try { localStorage.removeItem(STORAGE_URL_KEY); } catch (e) {}
            pendingHostAction = "reset";
            if (serverInput) serverInput.value = DEFAULT_URL;
            syncDirectDownloadHref();
            explainDiagnostics();
            setStatus("已恢复默认地址：" + DEFAULT_URL, "ok");
          });
        }

        function switchTab(target) {
          var isLib = target === "library";
          if (tabNetwork) tabNetwork.setAttribute("aria-selected", isLib ? "false" : "true");
          if (tabLibrary) tabLibrary.setAttribute("aria-selected", isLib ? "true" : "false");
          if (panelNetwork) panelNetwork.classList.toggle("hidden", isLib);
          if (panelLibrary) panelLibrary.classList.toggle("hidden", !isLib);
          if (isLib) loadNativeOfflineLibrary();
        }

        if (tabNetwork) tabNetwork.addEventListener("click", function () { switchTab("network"); });
        if (tabLibrary) tabLibrary.addEventListener("click", function () { switchTab("library"); });
        if (gotoLibBtn) gotoLibBtn.addEventListener("click", function () { switchTab("library"); });
        if (readerBackBtn) {
          readerBackBtn.addEventListener("click", function () {
            libReaderView.classList.add("hidden");
            libListView.classList.remove("hidden");
          });
        }
        if (fontDecBtn) fontDecBtn.addEventListener("click", function () { applyFontSize(fontSizePx - 1); });
        if (fontIncBtn) fontIncBtn.addEventListener("click", function () { applyFontSize(fontSizePx + 1); });

        var libErrorEl = document.getElementById("library-error");
        document.getElementById("library-retry").addEventListener("click", loadNativeOfflineLibrary);
        function readNativeJson(path) {
          var fs = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.Filesystem;
          if (!fs || typeof fs.readFile !== "function") return Promise.resolve(null);
          return Promise.resolve().then(function () { return fs.readFile({ path: path, directory: "DATA", encoding: "utf8" }); })
            .then(function (res) {
              if (!res || typeof res.data !== "string") return null;
              return JSON.parse(res.data);
            })
            .catch(function (error) {
              var detail = error && (error.code ? error : error.error);
              return path === "offline-library/index.json" && detail && detail.code === "OS-PLUG-FILE-0008" ? {items: []} : null;
            });
        }

        function readNativeSessionScope() {
          return readNativeJson("offline-library/session.json").then(function (doc) {
            return doc && typeof doc.activeScope === "string" && /^[a-f0-9]{16}$/.test(doc.activeScope)
              ? doc.activeScope
              : null;
          });
        }

        function isOfflineItemVisible(item, activeScope) {
          var restricted = item.accessScope !== "public";
          if (!restricted) return true;
          return Boolean(activeScope && item.ownerScope === activeScope);
        }

        var libraryRequest = 0;
        function loadNativeOfflineLibrary() {
          var request = ++libraryRequest;
          Promise.all([
            readNativeJson("offline-library/index.json"),
            readNativeSessionScope(),
          ]).then(function (pair) {
            var index = pair[0];
            var activeScope = pair[1];
            if (request !== libraryRequest) return;
            if (!index || !Array.isArray(index.items) || !index.items.every(function(item) { return item && typeof item.key === "string" && typeof item.filePath === "string"; })) {
              libEmptyEl.classList.add("hidden");
              libErrorEl.classList.remove("hidden");
              if (libCountEl) libCountEl.textContent = "—";
              return;
            }
            libErrorEl.classList.add("hidden");
            var items = index.items.filter(function (item) {
              return isOfflineItemVisible(item, activeScope);
            });
            if (libCountEl) libCountEl.textContent = String(items.length);
            if (!libListEl || !libEmptyEl) return;
            libListEl.innerHTML = "";
            if (items.length === 0) {
              libEmptyEl.classList.remove("hidden");
              libListEl.classList.add("hidden");
              return;
            }
            libEmptyEl.classList.add("hidden");
            libListEl.classList.remove("hidden");

            items.forEach(function (item) {
              var row = document.createElement("div");
              row.className = "list-item";
              var btn = document.createElement("button");
              btn.type = "button";
              btn.className = "item-main";
              var titleDiv = document.createElement("div");
              titleDiv.className = "item-title";
              if (item.pinned) {
                var badge = document.createElement("span");
                badge.className = "badge ui-font";
                badge.textContent = "已保存";
                titleDiv.appendChild(badge);
              }
              titleDiv.appendChild(document.createTextNode(item.title + (item.subtitle ? " · " + item.subtitle : "")));
              var metaDiv = document.createElement("div");
              metaDiv.className = "item-meta ui-font";
              metaDiv.textContent = (item.kind === "reading" ? "共读章节" : "原创作品") + (item.authorLabel ? " · " + item.authorLabel : "");
              btn.appendChild(titleDiv);
              btn.appendChild(metaDiv);
              btn.addEventListener("click", function () {
                if (!item.filePath) return;
                Promise.all([
                  readNativeJson(item.filePath),
                  readNativeSessionScope(),
                ]).then(function (pair) {
                  var doc = pair[0];
                  var liveScope = pair[1];
                  if (!doc || !isOfflineItemVisible(doc, liveScope)) return;
                  readerMetaEl.textContent = (doc.kind === "reading" ? "共读章节" : "原创作品") + (doc.authorLabel ? " · " + doc.authorLabel : "");
                  readerTitleEl.textContent = doc.title || "";
                  readerSubtitleEl.textContent = doc.subtitle || "";
                  readerSubtitleEl.classList.toggle("hidden", !doc.subtitle);
                  readerBodyEl.innerHTML = doc.contentHtml || "";
                  libListView.classList.add("hidden");
                  libReaderView.classList.remove("hidden");
                  window.scrollTo(0, 0);
                });
              });
              row.appendChild(btn);
              libListEl.appendChild(row);
            });
          });
        }

        // Preload cached count badge immediately and honor #library hash.
        loadNativeOfflineLibrary();
        if (window.location.hash === "#library") {
          switchTab("library");
        }

        window.addEventListener("online", function () {
          explainDiagnostics();
          setStatus("检测到网络已恢复，正在自动确认主站直连状态…");
          setTimeout(function () {
            if (!busy && navigator.onLine !== false) {
              connectTo(getActiveServerUrl(), MODE === "boot");
            }
          }, 600);
        });

        // Hide native splash screen safely if still visible.
        try {
          var splash = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.SplashScreen;
          if (splash && typeof splash.hide === "function") {
            Promise.resolve(splash.hide({ fadeOutDuration: 150 })).catch(function () {});
          }
        } catch (e) {}

        if (MODE === "boot" && navigator.onLine !== false) {
          setTimeout(function () { connectTo(getActiveServerUrl(), true); }, 100);
        }
      })();
    </script>
  </body>
</html>
`;
}

async function main() {
  const serverUrl = resolveServerUrl();
  const pkg = JSON.parse(await readFile(resolve(mobileRoot, "package.json"), "utf8"));
  const envVersion = (process.env.POWLSHAW_VERSION_NAME ?? "").trim().replace(/^v/i, "");
  const appVersion = envVersion || pkg.version;
  if (!/^\d+\.\d+\.\d+$/.test(appVersion)) throw new Error("Invalid app version");
  const brandMarkSvg = (await readFile(brandSvgPath, "utf8"))
    .replaceAll('color="#1b1a18"', 'color="currentColor"')
    .trim();

  await mkdir(distDir, { recursive: true });
  await Promise.all([
    writeFile(
      resolve(distDir, "index.html"),
      buildHtmlDocument({ mode: "boot", serverUrl, brandMarkSvg, appVersion }),
      "utf8",
    ),
    writeFile(
      resolve(distDir, "offline.html"),
      buildHtmlDocument({ mode: "offline", serverUrl, brandMarkSvg, appVersion }),
      "utf8",
    ),
  ]);

  console.log(`[mobile:shell] Built boot + offline center v${appVersion} for ${serverUrl}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
