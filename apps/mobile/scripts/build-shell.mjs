import { createHash } from "node:crypto";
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

// Same geometry as the site's `<Icon />` (1.35px, square caps, miter joins).
function chevronSvg(direction) {
  const points = direction === "up" ? "18 15 12 9 6 15" : "6 9 12 15 18 9";
  return `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="square" stroke-linejoin="miter" aria-hidden="true"><polyline points="${points}" /></svg>`;
}

/**
 * Pins the page's only inline script by hash. This page can reach the native Filesystem bridge,
 * so inline handlers or `javascript:` URLs inside cached prose must never be executable.
 */
function sealInlineScript(html) {
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  if (scripts.length !== 1) throw new Error(`Expected one inline script, found ${scripts.length}`);
  const digest = createHash("sha256").update(scripts[0][1]).digest("base64");
  return html.replace("{{SCRIPT_HASH}}", `'sha256-${digest}'`);
}

function buildHtmlDocument({ mode, serverUrl, brandMarkSvg, appVersion }) {
  const isOffline = mode === "offline";
  const title = isOffline ? "破晓 · 离线中心与连接诊断" : "破晓 · PowlShaw";

  return sealInlineScript(`<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
    <meta http-equiv="Content-Security-Policy" content="default-src 'self'; script-src {{SCRIPT_HASH}}; style-src 'unsafe-inline'; img-src 'self' data: https:; connect-src 'self' https: http://localhost:* http://127.0.0.1:*; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none';" />
    <meta name="color-scheme" content="light dark" />
    <meta name="theme-color" media="(prefers-color-scheme: light)" content="#F7F6F3" />
    <meta name="theme-color" media="(prefers-color-scheme: dark)" content="#161412" />
    <title>${title}</title>
    <style>
      :root {
        color-scheme: light;
        --heimu-bg: var(--ink-primary);
        --bg-page: #f7f6f3;
        --bg-sheet: #fefdfb;
        --bg-whisper: #f2efe8;
        --ink-primary: #1b1a18;
        --ink-secondary: #504d47;
        --ink-muted: #6a665e;
        --border-hair: rgba(27, 26, 24, 0.12);
        --border-control: #7d7870;
        --brand-accent: #b2342c;
        --brand-ink: #9e2a22;
        --ok-ink: #2b665b;
        --safe-top: var(--safe-area-inset-top, env(safe-area-inset-top, 0px));
        --safe-bottom: var(--safe-area-inset-bottom, env(safe-area-inset-bottom, 0px));
        --reader-size: 16px;
        --reader-leading: 1.92;
        --reader-lh: calc(var(--reader-leading) * 1em);
        --reader-bar-h: 48px;
      }
      :root[data-paper="porcelain"] {
        --bg-page: #f4f4f2;
        --bg-sheet: #fdfdfb;
        --bg-whisper: #f0f0ed;
        --ink-primary: #1b1b19;
        --ink-secondary: #4f4e4a;
        --ink-muted: #686660;
      }
      :root[data-paper="dawn"] {
        --bg-page: #f2f4f4;
        --bg-sheet: #fbfdfd;
        --bg-whisper: #edf1f1;
        --ink-primary: #191c1d;
        --ink-secondary: #4b5255;
        --ink-muted: #61696c;
      }
      :root[data-paper="gallery"] {
        --bg-page: #f6f6f5;
        --bg-sheet: #ffffff;
        --bg-whisper: #eff0ee;
        --ink-primary: #1a1a1a;
        --ink-secondary: #505050;
        --ink-muted: #686868;
      }
      @media (prefers-color-scheme: dark) {
        :root:not([data-theme="light"]) {
          color-scheme: dark;
          --heimu-bg: #52504c;
          --bg-page: #161412;
          --bg-sheet: #221f1c;
          --bg-whisper: #292521;
          --ink-primary: #ebe6de;
          --ink-secondary: #c2bbb0;
          --ink-muted: #9e968a;
          --border-hair: color-mix(in oklab, var(--ink-primary) 16%, transparent);
          --border-control: #847d72;
          --brand-accent: #cc6258;
          --brand-ink: #f09f95;
          --ok-ink: #82c2b5;
        }
      }
      :root[data-theme="dark"] {
        color-scheme: dark;
        --heimu-bg: #52504c;
        --bg-page: #161412;
        --bg-sheet: #221f1c;
        --bg-whisper: #292521;
        --ink-primary: #ebe6de;
        --ink-secondary: #c2bbb0;
        --ink-muted: #9e968a;
        --border-hair: color-mix(in oklab, var(--ink-primary) 16%, transparent);
        --border-control: #847d72;
        --brand-accent: #cc6258;
        --brand-ink: #f09f95;
        --ok-ink: #82c2b5;
      }
      @media (prefers-color-scheme: dark) {
        :root:not([data-theme="light"])[data-paper="porcelain"] {
          --bg-page: #141517;
          --bg-sheet: #202125;
          --bg-whisper: #25272b;
          --ink-primary: #e9e8e4;
          --ink-secondary: #bfbdb8;
          --ink-muted: #9c9a95;
        }
        :root:not([data-theme="light"])[data-paper="dawn"] {
          --bg-page: #10151a;
          --bg-sheet: #1b2229;
          --bg-whisper: #202932;
          --ink-primary: #e6ebef;
          --ink-secondary: #bcc6cd;
          --ink-muted: #98a4ad;
        }
        :root:not([data-theme="light"])[data-paper="gallery"] {
          --bg-page: #0b0b0c;
          --heimu-bg: #56565e;
          --bg-sheet: #1d1d21;
          --bg-whisper: #28282e;
          --ink-primary: #e9e9eb;
          --ink-secondary: #c0c0c4;
          --ink-muted: #9d9da2;
          --border-control: #8d8d94;
          --border-hair: color-mix(in oklab, var(--ink-primary) 22%, transparent);
        }
      }
      :root[data-theme="dark"][data-paper="porcelain"] {
        --bg-page: #141517;
        --bg-sheet: #202125;
        --bg-whisper: #25272b;
        --ink-primary: #e9e8e4;
        --ink-secondary: #bfbdb8;
        --ink-muted: #9c9a95;
      }
      :root[data-theme="dark"][data-paper="dawn"] {
        --bg-page: #10151a;
        --bg-sheet: #1b2229;
        --bg-whisper: #202932;
        --ink-primary: #e6ebef;
        --ink-secondary: #bcc6cd;
        --ink-muted: #98a4ad;
      }
      :root[data-theme="dark"][data-paper="gallery"] {
        --bg-page: #0b0b0c;
        --heimu-bg: #56565e;
        --bg-sheet: #1d1d21;
        --bg-whisper: #28282e;
        --ink-primary: #e9e9eb;
        --ink-secondary: #c0c0c4;
        --ink-muted: #9d9da2;
        --border-control: #8d8d94;
        --border-hair: color-mix(in oklab, var(--ink-primary) 22%, transparent);
      }
      :root[data-theme="light"] [data-reading-surface="true"] {
        --bg-sheet: #ffffff;
        --bg-whisper: #f4f2ec;
        --ink-primary: #1b1a18;
        --ink-secondary: #53504a;
        --ink-muted: #716d65;
        --border-control: #807b73;
        --border-hair: color-mix(in oklab, var(--ink-primary) 12%, transparent);
      }
      :root[data-theme="light"][data-reading-paper-day="warm"] [data-reading-surface="true"] {
        --bg-sheet: #faf5ea;
        --bg-whisper: #f2ebdc;
        --ink-primary: #221e17;
        --ink-secondary: #52493d;
        --ink-muted: #6a6052;
        --border-control: #7a7061;
        --border-hair: color-mix(in oklab, var(--ink-primary) 14%, transparent);
      }
      :root[data-theme="light"][data-reading-paper-day="sage"] [data-reading-surface="true"] {
        --bg-sheet: #eff6f1;
        --bg-whisper: #e4efe7;
        --ink-primary: #19231d;
        --ink-secondary: #44534a;
        --ink-muted: #5b6c62;
        --border-control: #6e7f75;
        --border-hair: color-mix(in oklab, var(--ink-primary) 14%, transparent);
      }
      :root[data-theme="light"][data-reading-paper-day="mist"] [data-reading-surface="true"] {
        --bg-sheet: #f1f2f3;
        --bg-whisper: #e7e9eb;
        --ink-primary: #1c1e1e;
        --ink-secondary: #4c5050;
        --ink-muted: #636767;
        --border-control: #747979;
        --border-hair: color-mix(in oklab, var(--ink-primary) 14%, transparent);
      }
      :root[data-theme="light"][data-reading-paper-day="sepia"] [data-reading-surface="true"] {
        --bg-sheet: #f5eee0;
        --bg-whisper: #ece2cf;
        --ink-primary: #272017;
        --ink-secondary: #524536;
        --ink-muted: #665847;
        --border-control: #766756;
        --border-hair: color-mix(in oklab, var(--ink-primary) 14%, transparent);
      }
      @media (prefers-color-scheme: light) {
        :root:not([data-theme="dark"]) [data-reading-surface="true"] {
          --bg-sheet: #ffffff;
          --bg-whisper: #f4f2ec;
          --ink-primary: #1b1a18;
          --ink-secondary: #53504a;
          --ink-muted: #716d65;
          --border-control: #807b73;
          --border-hair: color-mix(in oklab, var(--ink-primary) 12%, transparent);
        }
        :root:not([data-theme="dark"])[data-reading-paper-day="warm"] [data-reading-surface="true"] {
          --bg-sheet: #faf5ea;
          --bg-whisper: #f2ebdc;
          --ink-primary: #221e17;
          --ink-secondary: #52493d;
          --ink-muted: #6a6052;
          --border-control: #7a7061;
          --border-hair: color-mix(in oklab, var(--ink-primary) 14%, transparent);
        }
        :root:not([data-theme="dark"])[data-reading-paper-day="sage"] [data-reading-surface="true"] {
          --bg-sheet: #eff6f1;
          --bg-whisper: #e4efe7;
          --ink-primary: #19231d;
          --ink-secondary: #44534a;
          --ink-muted: #5b6c62;
          --border-control: #6e7f75;
          --border-hair: color-mix(in oklab, var(--ink-primary) 14%, transparent);
        }
        :root:not([data-theme="dark"])[data-reading-paper-day="mist"] [data-reading-surface="true"] {
          --bg-sheet: #f1f2f3;
          --bg-whisper: #e7e9eb;
          --ink-primary: #1c1e1e;
          --ink-secondary: #4c5050;
          --ink-muted: #636767;
          --border-control: #747979;
          --border-hair: color-mix(in oklab, var(--ink-primary) 14%, transparent);
        }
        :root:not([data-theme="dark"])[data-reading-paper-day="sepia"] [data-reading-surface="true"] {
          --bg-sheet: #f5eee0;
          --bg-whisper: #ece2cf;
          --ink-primary: #272017;
          --ink-secondary: #524536;
          --ink-muted: #665847;
          --border-control: #766756;
          --border-hair: color-mix(in oklab, var(--ink-primary) 14%, transparent);
        }
      }
      :root[data-theme="dark"] [data-reading-surface="true"] {
        --bg-sheet: #1c1a18;
        --bg-whisper: #22201d;
        --ink-primary: #e4dfd6;
        --ink-secondary: #b8b1a5;
        --ink-muted: #978f83;
        --border-control: #7e786e;
        --border-hair: color-mix(in oklab, var(--ink-primary) 16%, transparent);
      }
      :root[data-theme="dark"][data-reading-paper-night="warm"] [data-reading-surface="true"] {
        --bg-sheet: #221e19;
        --bg-whisper: #29241e;
        --ink-primary: #e4dbce;
        --ink-secondary: #baaea0;
        --ink-muted: #9d9180;
        --border-control: #877b6b;
        --border-hair: color-mix(in oklab, var(--ink-primary) 16%, transparent);
      }
      :root[data-theme="dark"][data-reading-paper-night="sage"] [data-reading-surface="true"] {
        --bg-sheet: #1a211e;
        --bg-whisper: #212a26;
        --ink-primary: #dce5df;
        --ink-secondary: #aebcb3;
        --ink-muted: #90a095;
        --border-control: #798a7f;
        --border-hair: color-mix(in oklab, var(--ink-primary) 16%, transparent);
      }
      :root[data-theme="dark"][data-reading-paper-night="indigo"] [data-reading-surface="true"] {
        --bg-sheet: #1d2024;
        --bg-whisper: #24282e;
        --ink-primary: #dce2e8;
        --ink-secondary: #b0b9c3;
        --ink-muted: #929da9;
        --border-control: #7d8996;
        --border-hair: color-mix(in oklab, var(--ink-primary) 16%, transparent);
      }
      :root[data-theme="dark"][data-reading-paper-night="obsidian"] [data-reading-surface="true"] {
        --heimu-bg: #56565e;
        --bg-sheet: #151514;
        --bg-whisper: #21211f;
        --ink-primary: #dbd7cf;
        --ink-secondary: #aaa59c;
        --ink-muted: #928d84;
        --border-control: #77736a;
        --border-hair: color-mix(in oklab, var(--ink-primary) 19%, transparent);
      }
      @media (prefers-color-scheme: dark) {
        :root:not([data-theme="light"]) [data-reading-surface="true"] {
          --bg-sheet: #1c1a18;
          --bg-whisper: #22201d;
          --ink-primary: #e4dfd6;
          --ink-secondary: #b8b1a5;
          --ink-muted: #978f83;
          --border-control: #7e786e;
          --border-hair: color-mix(in oklab, var(--ink-primary) 16%, transparent);
        }
        :root:not([data-theme="light"])[data-reading-paper-night="warm"] [data-reading-surface="true"] {
          --bg-sheet: #221e19;
          --bg-whisper: #29241e;
          --ink-primary: #e4dbce;
          --ink-secondary: #baaea0;
          --ink-muted: #9d9180;
          --border-control: #877b6b;
          --border-hair: color-mix(in oklab, var(--ink-primary) 16%, transparent);
        }
        :root:not([data-theme="light"])[data-reading-paper-night="sage"] [data-reading-surface="true"] {
          --bg-sheet: #1a211e;
          --bg-whisper: #212a26;
          --ink-primary: #dce5df;
          --ink-secondary: #aebcb3;
          --ink-muted: #90a095;
          --border-control: #798a7f;
          --border-hair: color-mix(in oklab, var(--ink-primary) 16%, transparent);
        }
        :root:not([data-theme="light"])[data-reading-paper-night="indigo"] [data-reading-surface="true"] {
          --bg-sheet: #1d2024;
          --bg-whisper: #24282e;
          --ink-primary: #dce2e8;
          --ink-secondary: #b0b9c3;
          --ink-muted: #929da9;
          --border-control: #7d8996;
          --border-hair: color-mix(in oklab, var(--ink-primary) 16%, transparent);
        }
        :root:not([data-theme="light"])[data-reading-paper-night="obsidian"] [data-reading-surface="true"] {
          --heimu-bg: #56565e;
          --bg-sheet: #151514;
          --bg-whisper: #21211f;
          --ink-primary: #dbd7cf;
          --ink-secondary: #aaa59c;
          --ink-muted: #928d84;
          --border-control: #77736a;
          --border-hair: color-mix(in oklab, var(--ink-primary) 19%, transparent);
        }
      }
      .read-progress {
        position: fixed;
        top: var(--safe-top);
        left: 0;
        right: 0;
        height: 1px;
        background: transparent;
        z-index: 42;
        pointer-events: none;
      }
      .read-progress-fill {
        height: 100%;
        width: 100%;
        background: var(--brand-accent);
        transform-origin: 0 50%;
        transform: scaleX(0);
      }
      .paper-strip {
        display: grid;
        grid-template-columns: repeat(5, minmax(0, 1fr));
        gap: 0.4rem;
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
        font-feature-settings: "kern" 1, "liga" 1, "onum" 1, "chws" 1;
        text-spacing-trim: trim-start;
        hanging-punctuation: allow-end;
        text-autospace: normal;
        -webkit-text-size-adjust: 100%;
        -webkit-tap-highlight-color: transparent;
      }
      body {
        padding: calc(1.25rem + var(--safe-top)) 1rem calc(2rem + var(--safe-bottom));
      }
      :focus-visible {
        outline: 2px solid var(--ink-primary);
        outline-offset: 2px;
      }
      h1[tabindex="-1"]:focus { outline: none; }
      /* Edge-to-edge: text scrolls beneath this strip, never behind the status-bar glyphs. */
      .status-scrim {
        position: fixed;
        inset: 0 0 auto;
        height: var(--safe-top);
        background: var(--bg-page);
        z-index: 41;
        pointer-events: none;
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
      .btn-row > .btn { flex: 1 1 auto; }
      .btn-row > .btn-primary { flex-basis: 100%; }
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
        border-color: var(--brand-accent);
        color: var(--brand-ink);
      }
      .btn-quiet {
        min-width: 44px;
        min-height: 44px;
        padding: 0 0.35rem;
        border: 0;
        background: transparent;
        color: var(--ink-muted);
        font-size: 12px;
        font-weight: 500;
        letter-spacing: 0.04em;
        cursor: pointer;
      }
      .btn:disabled {
        color: var(--ink-muted);
        background: var(--bg-whisper);
        border: 1px dashed var(--border-control);
        cursor: wait;
      }
      .btn:active:not(:disabled) {
        background: var(--bg-whisper);
        color: var(--ink-primary);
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
      .lib-toolbar {
        display: flex;
        flex-direction: column;
        gap: 0.65rem;
        margin-bottom: 0.85rem;
      }
      .lib-search {
        font-family: system-ui, -apple-system, "PingFang SC", "Noto Sans CJK SC", sans-serif;
      }
      .segment {
        display: grid;
        grid-auto-columns: minmax(0, 1fr);
        grid-auto-flow: column;
        border: 1px solid var(--border-control);
        background: var(--bg-sheet);
      }
      .segment-btn {
        min-height: 44px;
        border: 0;
        background: transparent;
        color: var(--ink-secondary);
        font-size: 12px;
        font-weight: 500;
        letter-spacing: 0.04em;
        cursor: pointer;
      }
      .segment-btn + .segment-btn { border-left: 1px solid var(--border-hair); }
      .segment-btn:focus-visible { outline-offset: -2px; }
      .segment-btn[aria-pressed="true"] {
        background: var(--bg-whisper);
        color: var(--brand-ink);
        box-shadow: inset 0 -2px 0 var(--brand-accent);
      }
      .lib-status {
        min-height: 1.2rem;
        font-size: 12px;
        color: var(--ink-muted);
      }
      .list {
        border: 1px solid var(--border-hair);
        background: var(--bg-sheet);
      }
      .list-item {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 0.65rem;
        padding: 0.8rem 0.9rem;
        border-bottom: 1px solid var(--border-hair);
      }
      .list-item:last-child { border-bottom: 0; }
      .item-main {
        flex: 1;
        min-width: 0;
        min-height: 44px;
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
        line-height: 1.45;
      }
      .badge {
        display: inline-block;
        margin-right: 0.35rem;
        padding: 0 0.3rem;
        border: 1px solid var(--brand-accent);
        color: var(--brand-ink);
        font-size: 11px;
      }
      /* Reading view: the page itself becomes the sheet, chrome is overlaid so toggling it never reflows. */
      html[data-view="reader"] .topbar,
      html[data-view="reader"] .tabs { display: none; }
      html[data-view="reader"] body {
        padding: 0 0 calc(3.5rem + var(--safe-bottom));
        background: var(--bg-sheet);
      }
      html[data-view="reader"] .status-scrim { background: var(--bg-sheet); }
      .reader-head {
        position: fixed;
        inset: 0 0 auto;
        z-index: 40;
        padding-top: var(--safe-top);
        border-bottom: 1px solid var(--border-hair);
        background: var(--bg-sheet);
        color: var(--ink-primary);
        transition: transform 160ms cubic-bezier(0.2, 0, 0, 1), visibility 0s;
      }
      html[data-immersive="1"] .reader-head {
        visibility: hidden;
        transform: translateY(-100%);
        transition: transform 160ms cubic-bezier(0.2, 0, 0, 1), visibility 0s 160ms;
      }
      .reader-bar {
        display: flex;
        align-items: center;
        width: min(100%, 44rem);
        height: var(--reader-bar-h);
        margin: 0 auto;
        padding: 0 0.5rem;
      }
      .bar-btn {
        display: inline-flex;
        flex-shrink: 0;
        align-items: center;
        justify-content: center;
        min-width: 44px;
        min-height: 44px;
        padding: 0 0.6rem;
        border: 0;
        background: transparent;
        color: var(--ink-primary);
        font-size: 12px;
        font-weight: 500;
        letter-spacing: 0.04em;
        cursor: pointer;
      }
      .bar-btn:focus-visible { outline-offset: -3px; }
      .bar-btn[aria-expanded="true"] {
        color: var(--brand-ink);
        text-decoration: underline;
        text-underline-offset: 0.3em;
      }
      .bar-btn.is-icon { border-left: 1px solid var(--border-hair); color: var(--ink-muted); }
      .reader-running {
        flex: 1;
        min-width: 0;
        overflow: hidden;
        color: var(--ink-muted);
        font-size: 12px;
        text-align: center;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .reader-format {
        display: grid;
        gap: 0.75rem;
        width: min(100%, 44rem);
        max-height: calc(100dvh - var(--safe-top) - var(--reader-bar-h) - 1rem);
        margin: 0 auto;
        padding: 0.85rem 1rem 1rem;
        overflow-y: auto;
        overscroll-behavior: contain;
        border-top: 1px solid var(--border-hair);
      }
      .reader-format.hidden { display: none; }
      .format-row {
        display: grid;
        grid-template-columns: 2.5rem minmax(0, 1fr);
        align-items: center;
        gap: 0.75rem;
      }
      .format-label { color: var(--ink-muted); font-size: 12px; font-weight: 500; }
      .format-value {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        color: var(--ink-secondary);
        font-size: 12px;
        font-variant-numeric: tabular-nums;
      }
      .ear-tab {
        position: fixed;
        top: var(--safe-top);
        right: 6px;
        z-index: 40;
        display: none;
        align-items: flex-start;
        justify-content: flex-end;
        width: 44px;
        height: 44px;
        padding: 6px 4px 0 0;
        border: 0;
        background: transparent;
        color: var(--ink-secondary);
        cursor: pointer;
      }
      html[data-view="reader"][data-immersive="1"] .ear-tab { display: flex; }
      .ear-tab span {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 30px;
        height: 26px;
        border: 1px solid var(--border-control);
        background: var(--bg-sheet);
        background: color-mix(in oklab, var(--bg-sheet) 72%, transparent);
      }
      .reader-sheet {
        width: min(100%, 44rem);
        margin: 0 auto;
        padding: calc(var(--safe-top) + var(--reader-bar-h) + 2rem) 1.35rem 0;
        color: var(--ink-primary);
      }
      .reader-front {
        margin-bottom: 2.25rem;
        padding-bottom: 1.35rem;
        border-bottom: 1px solid var(--border-hair);
      }
      .reader-front h1 {
        margin: 0.5rem 0 0;
        font-size: 1.45rem;
        font-weight: 400;
        line-height: 1.45;
        letter-spacing: 0.03em;
        text-wrap: balance;
      }
      .reader-front p { margin: 0.4rem 0 0; font-size: 0.95rem; line-height: 1.6; }
      .reader-front .reader-meta { margin: 0; color: var(--ink-muted); font-size: 12px; font-weight: 500; }

      .reader-prose {
        max-width: 40em;
        margin: 0 auto;
        font-family: var(--reader-font, "Songti SC", "STSong", "Noto Serif CJK SC", "SimSun", Georgia, serif);
        font-size: calc(var(--reader-size) * var(--reader-font-scale, 1));
        line-height: var(--reader-leading);
        color: var(--ink-primary);
        line-break: strict;
        overflow-wrap: break-word;
      }
      .font-grid {
        display: grid;
        grid-template-columns: repeat(4, minmax(0, 1fr));
        gap: 0.35rem;
        flex: 1;
      }
      .font-grid .segment-btn {
        border: 1px solid var(--border-hair);
        font-family: var(--font-ui);
        font-size: 12px;
        font-weight: 500;
      }
      .font-grid .segment-btn + .segment-btn { border-left: 1px solid var(--border-hair); }
      .font-local-row {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 0.45rem;
        margin-top: 0.45rem;
      }
      .font-local-hint {
        font-size: 12px;
        font-weight: 500;
        color: var(--ink-muted);
      }
      .reader-prose > :first-child { margin-top: 0; }
      .reader-prose p {
        margin: 0 0 var(--reader-lh);
        font: inherit;
        color: inherit;
      }
      .reader-prose[data-paragraph-mode="cjk_indent"] p { margin: 0; text-indent: 2em; }
      /* Verse keeps its own line breaks: flush left, one blank line between stanzas. */
      .reader-prose .verse,
      .reader-prose[data-paragraph-mode="cjk_indent"] .verse {
        margin: 0 0 var(--reader-lh);
        text-indent: 0;
        letter-spacing: 0.03em;
      }
      .reader-prose p + .verse { margin-top: var(--reader-lh); }
      .reader-prose .verse + .verse { margin-top: 0; }
      .reader-prose h1,
      .reader-prose h2,
      .reader-prose h3,
      .reader-prose h4,
      .reader-prose h5,
      .reader-prose h6 {
        font-weight: 500;
        line-height: 1.5;
        letter-spacing: 0.03em;
        text-wrap: balance;
      }
      .reader-prose h1,
      .reader-prose h2 { margin: 2.2em 0 1em; font-size: 1.32em; }
      .reader-prose h3 { margin: 1.9em 0 0.85em; font-size: 1.12em; }
      .reader-prose h4,
      .reader-prose h5,
      .reader-prose h6 { margin: 1.7em 0 0.7em; font-size: 1em; }
      .reader-prose blockquote {
        margin: var(--reader-lh) 0 var(--reader-lh) 0.5em;
        padding: 0.1em 0 0.1em 1.15em;
        border-left: 1px solid var(--border-control);
        color: var(--ink-secondary);
        font-size: 0.94em;
      }
      .reader-prose blockquote p,
      .reader-prose[data-paragraph-mode="cjk_indent"] blockquote p { margin: 0 0 0.35em; text-indent: 0; }
      .reader-prose blockquote > :last-child { margin-bottom: 0; }
      .reader-prose hr {
        width: 4.5em;
        margin: calc(1.4 * var(--reader-lh)) auto;
        border: 0;
        border-top: 1px solid var(--border-control);
      }
      .reader-prose hr + :is(h1, h2, h3, h4, h5, h6) { margin-top: 0; }
      .reader-prose ruby { ruby-position: over; }
      .reader-prose rt {
        color: var(--ink-secondary);
        font-size: 0.5em;
        line-height: 1.1;
        letter-spacing: 0;
        text-indent: 0;
        -webkit-user-select: none;
        user-select: none;
      }
      .reader-prose sup,
      .reader-prose sub { font-size: 0.68em; line-height: 0; }
      .reader-prose sup a { padding: 1em 0.45em; margin: 0 -0.3em; text-decoration: none; }
      .reader-prose a {
        color: inherit;
        text-decoration: underline 1px var(--border-control);
        text-underline-offset: 0.22em;
      }
      .reader-prose sup a { color: var(--brand-ink); }
      .reader-prose small { color: var(--ink-secondary); font-size: 0.86em; }
      .reader-prose ul,
      .reader-prose ol { margin: 0 0 var(--reader-lh); padding-left: 1.7em; }
      .reader-prose figure { margin: var(--reader-lh) 0; }
      .reader-prose figcaption,
      .reader-prose .img-missing {
        display: block;
        margin-top: 0.6em;
        color: var(--ink-muted);
        font-size: 12.5px;
        line-height: 1.6;
        text-align: center;
        text-indent: 0;
      }
      .reader-prose img { display: block; max-width: 100%; height: auto; margin: 0 auto; }
      .reader-prose pre { overflow-x: auto; font-size: 0.86em; line-height: 1.65; white-space: pre-wrap; }
      .reader-prose table { display: block; max-width: 100%; overflow-x: auto; border-collapse: collapse; font-size: 0.92em; }
      .reader-prose th,
      .reader-prose td { padding: 0.35em 0.7em; border: 1px solid var(--border-hair); font-weight: inherit; text-align: left; }
      .reader-prose mark { background: var(--bg-whisper); color: inherit; box-shadow: inset 0 -1px 0 var(--brand-accent); }
      .reader-prose .ps-block-heimu { cursor: pointer; }
      .reader-prose .ps-block-heimu:not([data-revealed="true"]) {
        background: var(--heimu-bg);
        color: var(--heimu-bg);
        -webkit-text-fill-color: var(--heimu-bg);
      }
      .reader-prose .ps-block-heimu:not([data-revealed="true"]) > * { visibility: hidden; }
      .reader-prose .ps-block-heimu[data-revealed="true"] { background: var(--bg-whisper); }

      .reader-siblings {
        display: grid;
        grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
        max-width: 40rem;
        margin: 3.5rem auto 0;
        border-top: 1px solid var(--border-hair);
      }
      .reader-siblings.hidden { display: none; }
      .sibling {
        display: flex;
        flex-direction: column;
        gap: 0.3rem;
        min-height: 72px;
        padding: 1rem 0.35rem;
        border: 0;
        background: transparent;
        color: var(--ink-primary);
        text-align: left;
        cursor: pointer;
      }
      .sibling.is-next { grid-column: 2; text-align: right; }
      .sibling-label { color: var(--ink-muted); font-size: 12px; font-weight: 500; letter-spacing: 0.04em; }
      .sibling-title {
        font-family: "Noto Serif SC", "Source Han Serif SC", "Songti SC", Georgia, serif;
        font-size: 0.95rem;
        line-height: 1.5;
        overflow-wrap: anywhere;
      }
      .reader-note {
        position: fixed;
        inset: auto 1rem calc(1rem + var(--safe-bottom));
        z-index: 43;
        width: fit-content;
        max-width: calc(100% - 2rem);
        margin: 0 auto;
        padding: 0.55rem 0.9rem;
        border: 1px solid var(--border-control);
        background: var(--bg-sheet);
        color: var(--ink-primary);
        font-size: 12px;
        font-weight: 500;
        line-height: 1.6;
        pointer-events: none;
      }
      .reader-note:empty { display: none; }
      .hidden { display: none; }
      @media (prefers-reduced-motion: reduce) {
        *, *::before, *::after {
          animation-duration: 0.01ms !important;
          animation-iteration-count: 1 !important;
          transition-duration: 0.01ms !important;
          transition-delay: 0s !important;
          scroll-behavior: auto !important;
        }
      }
    </style>
  </head>
  <body data-default-server="${escapeAttr(serverUrl)}" data-mode="${mode}">
    <div id="status-scrim" class="status-scrim" aria-hidden="true"></div>
    <div id="read-progress" class="read-progress hidden" aria-hidden="true">
      <div id="read-progress-fill" class="read-progress-fill"></div>
    </div>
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

      <div class="tabs ui-font" role="tablist" aria-label="离线中心">
        <button id="tab-network" type="button" role="tab" class="tab" aria-selected="true" aria-controls="panel-network">网络连接与线路</button>
        <button id="tab-library" type="button" role="tab" class="tab" aria-selected="false" aria-controls="panel-library" tabindex="-1">离线书架 (<span id="lib-count">0</span>)</button>
      </div>

      <section id="panel-network" class="card" role="tabpanel" aria-labelledby="tab-network">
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

      <section id="panel-library" class="hidden" role="tabpanel" aria-labelledby="tab-library">
        <div id="library-list-view">
          <div id="library-toolbar" class="lib-toolbar ui-font hidden">
            <input id="library-search" class="input lib-search" type="search" placeholder="搜索书名、副题或作者…" aria-label="搜索离线书架" autocomplete="off" />
            <div class="segment" role="group" aria-label="离线书架筛选">
              <button type="button" class="segment-btn" data-filter="all" aria-pressed="true">全部</button>
              <button type="button" class="segment-btn" data-filter="pinned" aria-pressed="false">已保存</button>
              <button type="button" class="segment-btn" data-filter="reading" aria-pressed="false">共读</button>
              <button type="button" class="segment-btn" data-filter="work" aria-pressed="false">作品</button>
            </div>
            <div id="library-status" class="lib-status" role="status" aria-live="polite"></div>
          </div>
          <div id="library-error" class="card hidden">
            <p role="alert" class="ui-font">暂时无法读取离线书架，请重试。</p>
            <button type="button" id="library-retry" class="btn">重试</button>
          </div>
          <div id="library-empty" class="card hidden">
            <h1 id="library-empty-title">离线书架暂无内容</h1>
            <p id="library-empty-desc" class="ui-font">联网阅读任意公开作品或已解锁共读章节后会自动留存近期记录；也可在阅读页点击「离线保存」永久留存，彻底断网时即可在此继续阅读。</p>
          </div>
          <div id="library-list" class="list"></div>
        </div>

        <div id="library-reader-view" class="hidden">
          <header class="reader-head ui-font">
            <div class="reader-bar">
              <button id="reader-back-btn" type="button" class="bar-btn">← 返回书架</button>
              <span id="reader-running" class="reader-running" aria-hidden="true"></span>
              <button id="reader-format-btn" type="button" class="bar-btn" aria-label="纸色：调整阅读纸色、字号与行距" aria-expanded="false" aria-controls="reader-format">纸色</button>
              <button id="reader-hide-btn" type="button" class="bar-btn is-icon" aria-label="隐藏顶栏">${chevronSvg("up")}</button>
            </div>
            <div id="reader-format" class="reader-format hidden">
              <div class="format-row">
                <span id="paper-label" class="format-label">纸色</span>
                <div id="reader-paper-strip" class="paper-strip" role="group" aria-labelledby="paper-label"></div>
              </div>
              <div class="format-row">
                <span id="font-family-label" class="format-label">字体</span>
                <div style="flex:1;min-width:0;">
                  <div id="reader-font-family" class="font-grid" role="group" aria-labelledby="font-family-label"></div>
                  <div class="font-local-row">
                    <input id="reader-font-file" type="file" accept=".ttf,.otf,.woff2,font/ttf,font/otf,font/woff2" class="hidden" tabindex="-1" aria-hidden="true" />
                    <button id="reader-font-import-btn" type="button" class="btn" style="min-height:44px;padding:0 0.7rem;font-size:12px;">导入本地字体</button>
                    <button id="reader-font-clear-btn" type="button" class="btn hidden" style="min-height:44px;padding:0 0.7rem;font-size:12px;">移除本地字体</button>
                    <span id="reader-font-local-status" class="font-local-hint"></span>
                  </div>
                </div>
              </div>
              <div class="format-row">
                <span id="leading-label" class="format-label">行距</span>
                <div id="reader-leading" class="segment" role="group" aria-labelledby="leading-label"></div>
              </div>
              <div class="format-row">
                <span id="size-label" class="format-label">字号</span>
                <div class="segment" role="group" aria-labelledby="size-label">
                  <button id="font-dec-btn" type="button" class="segment-btn" aria-label="减小字号">A-</button>
                  <span id="font-size-value" class="format-value" role="status"></span>
                  <button id="font-inc-btn" type="button" class="segment-btn" aria-label="增大字号">A+</button>
                </div>
              </div>
              <div class="format-row">
                <span class="format-label">昼夜</span>
                <div class="segment"><button id="reader-theme-toggle" type="button" class="segment-btn">浅 / 深</button></div>
              </div>
            </div>
          </header>
          <button id="reader-restore-btn" type="button" class="ear-tab" aria-label="展开顶栏"><span>${chevronSvg("down")}</span></button>
          <article class="reader-sheet" data-reading-surface="true">
            <header class="reader-front">
              <p id="reader-meta" class="reader-meta ui-font"></p>
              <h1 id="reader-title" tabindex="-1"></h1>
              <p id="reader-subtitle"></p>
            </header>
            <div id="reader-body" class="reader-prose"></div>
            <nav id="reader-siblings" class="reader-siblings ui-font hidden" aria-label="同书章节"></nav>
          </article>
          <div id="reader-note" class="reader-note ui-font" role="status" aria-live="polite"></div>
        </div>
      </section>
    </div>

    <script>
      (function () {
        var STORAGE_URL_KEY = "ps-mobile-server-url";
        var STORAGE_PAPER_KEY = "ps-paper";
        var SITE_PAPERS = ["washi", "porcelain", "dawn", "gallery"];
        var STORAGE_THEME_KEY = "ps-mobile-offline-theme";
        var STORAGE_FONT_KEY = "ps-mobile-offline-font";
        var STORAGE_READING_DAY_KEY = "ps-reading-paper-day";
        var STORAGE_READING_NIGHT_KEY = "ps-reading-paper-night";
        var STORAGE_READING_LEADING_KEY = "ps-reading-leading";
        var STORAGE_READING_FONT_KEY = "ps-reading-font";
        var STORAGE_OFFLINE_CUSTOM_ACTIVE_KEY = "ps-offline-custom-font-active";
        var STORAGE_APPEARANCE_UPDATED_AT_KEY = "ps-appearance-updated-at";
        var STORAGE_IMMERSIVE_KEY = "ps-mobile-offline-immersive";
        var APPEARANCE_PATH = "offline-library/appearance.json";
        var OFFLINE_FONT_DB_NAME = "powlshaw-offline-fonts";
        var OFFLINE_FONT_STORE = "custom";
        var OFFLINE_FONT_RECORD_KEY = "active";
        var OFFLINE_CUSTOM_FONT_FAMILY = "PS-Offline-Custom-Font";
        var MAX_LOCAL_FONT_BYTES = 30 * 1024 * 1024;
        var SCROLL_KEY_PREFIX = "ps-mobile-offline-scroll:";
        var SCROLL_INDEX_KEY = "ps-mobile-offline-scroll-index";
        var MAX_SCROLL_KEYS = 60;
        var OFFLINE_FONTS = [
          { key: "default", label: "思源宋", scale: "1", stack: '"Songti SC", "STSong", "Noto Serif CJK SC", "SimSun", Georgia, serif' },
          { key: "genryumin", label: "源流明", scale: "1.02", stack: '"Songti TC", "Songti SC", "STSong", "Noto Serif CJK SC", Georgia, serif' },
          { key: "fangsong", label: "仿宋", scale: "1.05", stack: '"STFangsong", "FangSong", "Noto Serif CJK SC", serif' },
          { key: "wenkai", label: "文楷", scale: "1.03", stack: '"Kaiti SC", "STKaiti", "KaiTi", "Noto Serif CJK SC", serif' },
          { key: "sans", label: "思源黑", scale: "0.97", stack: 'system-ui, -apple-system, "PingFang SC", "HarmonyOS Sans SC", "Noto Sans CJK SC", sans-serif' },
          { key: "rounded", label: "圆体", scale: "0.98", stack: '"PingFang SC", "YouYuan", "HarmonyOS Sans SC", "Noto Sans CJK SC", sans-serif' },
          { key: "system_sans", label: "系统黑", scale: "0.97", stack: 'system-ui, -apple-system, "PingFang SC", "HarmonyOS Sans SC", "Noto Sans CJK SC", sans-serif' },
          { key: "system_serif", label: "系统宋", scale: "1", stack: '"Songti SC", "STSong", "SimSun", "Noto Serif CJK SC", Georgia, serif' }
        ];
        // Keys and ratios mirror READING_LEADING_OPTIONS in apps/web/src/lib/ui/appearance.ts.
        var LEADINGS = [
          { key: "compact", label: "紧凑", ratio: "1.68" },
          { key: "normal", label: "标准", ratio: "1.92" },
          { key: "relaxed", label: "舒展", ratio: "2.16" }
        ];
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
        var LAUNCHED_WITH_LIBRARY_HASH = window.location.hash === "#library";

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
        var libToolbarEl = document.getElementById("library-toolbar");
        var libSearchEl = document.getElementById("library-search");
        var libStatusEl = document.getElementById("library-status");
        var libErrorEl = document.getElementById("library-error");
        var libListEl = document.getElementById("library-list");
        var libEmptyEl = document.getElementById("library-empty");
        var libEmptyTitleEl = document.getElementById("library-empty-title");
        var libEmptyDescEl = document.getElementById("library-empty-desc");
        var libListView = document.getElementById("library-list-view");
        var libReaderView = document.getElementById("library-reader-view");
        var readerBackBtn = document.getElementById("reader-back-btn");
        var readerMetaEl = document.getElementById("reader-meta");
        var readerTitleEl = document.getElementById("reader-title");
        var readerSubtitleEl = document.getElementById("reader-subtitle");
        var readerBodyEl = document.getElementById("reader-body");
        var readProgressWrap = document.getElementById("read-progress");
        var readProgressFill = document.getElementById("read-progress-fill");
        var themeToggleBtn = document.getElementById("theme-toggle");
        var fontDecBtn = document.getElementById("font-dec-btn");
        var fontIncBtn = document.getElementById("font-inc-btn");
        var readerPaperStrip = document.getElementById("reader-paper-strip");
        var readerFontGroup = document.getElementById("reader-font-family");
        var readerFontFileInput = document.getElementById("reader-font-file");
        var readerFontImportBtn = document.getElementById("reader-font-import-btn");
        var readerFontClearBtn = document.getElementById("reader-font-clear-btn");
        var readerFontLocalStatus = document.getElementById("reader-font-local-status");
        var readerLeadingGroup = document.getElementById("reader-leading");
        var readerFormatBtn = document.getElementById("reader-format-btn");
        var readerFormatPanel = document.getElementById("reader-format");
        var readerHideBtn = document.getElementById("reader-hide-btn");
        var readerRestoreBtn = document.getElementById("reader-restore-btn");
        var readerThemeBtn = document.getElementById("reader-theme-toggle");
        var readerRunningEl = document.getElementById("reader-running");
        var readerSiblingsEl = document.getElementById("reader-siblings");
        var readerNoteEl = document.getElementById("reader-note");
        var fontSizeValueEl = document.getElementById("font-size-value");
        var scrimEl = document.getElementById("status-scrim");
        var filterButtons = Array.prototype.slice.call(document.querySelectorAll("[data-filter]"));
        var root = document.documentElement;
        var osDarkQuery = window.matchMedia ? window.matchMedia("(prefers-color-scheme: dark)") : null;

        var activeTab = "network";
        var activeFilter = "all";
        var searchQuery = "";
        var cachedLibraryItems = [];
        var activeReaderKey = null;
        var activeReaderHref = "/";
        var openRequest = 0;
        var shelfScrollY = 0;
        var progressRaf = 0;
        var positionTimer = 0;
        var noteTimer = 0;
        var liveOnlineOverride = null;

        function readStored(key) {
          try { return localStorage.getItem(key); } catch (e) { return null; }
        }
        function writeStored(key, value) {
          try {
            if (value === null) localStorage.removeItem(key);
            else localStorage.setItem(key, value);
          } catch (e) {}
        }
        function findOption(list, key) {
          for (var i = 0; i < list.length; i++) {
            if (list[i].key === key) return list[i];
          }
          return null;
        }

        function isDarkEffective() {
          var cur = root.getAttribute("data-theme");
          if (cur === "dark") return true;
          if (cur === "light") return false;
          return Boolean(osDarkQuery && osDarkQuery.matches);
        }

        function isReaderOpen() {
          return root.getAttribute("data-view") === "reader";
        }

        function readReadingPaper(mode) {
          var dark = mode === "dark";
          var key = readStored(dark ? STORAGE_READING_NIGHT_KEY : STORAGE_READING_DAY_KEY);
          return (findOption(dark ? NIGHT_PAPERS : DAY_PAPERS, key) || { key: "default" }).key;
        }

        function readLeading() {
          return (findOption(LEADINGS, readStored(STORAGE_READING_LEADING_KEY)) || LEADINGS[1]).key;
        }

        var loadedOfflineCustomFace = null;
        var loadedOfflineCustomLabel = "";

        function openOfflineFontDb() {
          if (!window.indexedDB) return Promise.resolve(null);
          return new Promise(function (resolve) {
            try {
              var req = window.indexedDB.open(OFFLINE_FONT_DB_NAME, 1);
              req.onupgradeneeded = function () {
                if (!req.result.objectStoreNames.contains(OFFLINE_FONT_STORE)) {
                  req.result.createObjectStore(OFFLINE_FONT_STORE, { keyPath: "id" });
                }
              };
              req.onsuccess = function () { resolve(req.result); };
              req.onerror = function () { resolve(null); };
            } catch (e) { resolve(null); }
          });
        }

        function validateOfflineFontBytes(bytes, fileName) {
          if (!bytes || bytes.byteLength < 12) return "format";
          if (bytes.byteLength > MAX_LOCAL_FONT_BYTES) return "size";
          var sig = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
          if (sig === "ttcf" || /\.ttc$/i.test(String(fileName || ""))) return "format";
          var ok = (bytes[0] === 0 && bytes[1] === 1 && bytes[2] === 0 && bytes[3] === 0) || sig === "true" || sig === "OTTO" || sig === "wOF2";
          return ok ? "ok" : "format";
        }

        function syncOfflineLocalFontUi() {
          if (!readerFontClearBtn || !readerFontLocalStatus) return;
          if (loadedOfflineCustomLabel) {
            readerFontClearBtn.classList.remove("hidden");
            readerFontLocalStatus.textContent = "已导入：" + loadedOfflineCustomLabel;
          } else {
            readerFontClearBtn.classList.add("hidden");
            readerFontLocalStatus.textContent = "支持 .ttf/.otf/.woff2（≤30MB）";
          }
        }

        function registerOfflineCustomBuffer(buffer, label) {
          if (typeof FontFace === "undefined" || !document.fonts) return Promise.resolve(false);
          try {
            if (loadedOfflineCustomFace) {
              try { document.fonts.delete(loadedOfflineCustomFace); } catch (e) {}
              loadedOfflineCustomFace = null;
            }
            var face = new FontFace(OFFLINE_CUSTOM_FONT_FAMILY, buffer.slice(0), { style: "normal", weight: "100 900", display: "swap" });
            return face.load().then(function (loaded) {
              document.fonts.add(loaded);
              loadedOfflineCustomFace = loaded;
              loadedOfflineCustomLabel = label || "本地字体";
              syncOfflineLocalFontUi();
              return true;
            }).catch(function () { return false; });
          } catch (e) {
            return Promise.resolve(false);
          }
        }

        function hydrateOfflineCustomFont() {
          return openOfflineFontDb().then(function (db) {
            if (!db) return false;
            return new Promise(function (resolve) {
              try {
                var tx = db.transaction(OFFLINE_FONT_STORE, "readonly");
                var req = tx.objectStore(OFFLINE_FONT_STORE).get(OFFLINE_FONT_RECORD_KEY);
                req.onsuccess = function () {
                  var rec = req.result;
                  db.close();
                  if (rec && rec.data instanceof ArrayBuffer) {
                    registerOfflineCustomBuffer(rec.data, rec.label).then(resolve);
                  } else {
                    resolve(false);
                  }
                };
                req.onerror = function () { db.close(); resolve(false); };
              } catch (e) { db.close(); resolve(false); }
            });
          });
        }

        function isValidOfflineReadingFont(raw) {
          return Boolean(findOption(OFFLINE_FONTS, raw));
        }

        function readOfflineFont() {
          if (readStored(STORAGE_OFFLINE_CUSTOM_ACTIVE_KEY) === "1" && loadedOfflineCustomFace) {
            return "custom:offline";
          }
          var raw = readStored(STORAGE_READING_FONT_KEY);
          if (findOption(OFFLINE_FONTS, raw)) return raw;
          return "default";
        }

        // The status bar follows whichever sheet is on screen: page ground on the shelf, reading paper in the reader.
        // Android 15+ ignores setBackgroundColor (edge-to-edge); there the scrim painted by the page does the same job.
        function currentGroundHex() {
          var dark = isDarkEffective();
          if (!isReaderOpen()) return getComputedStyle(root).getPropertyValue("--bg-page").trim().toUpperCase();
          return findOption(dark ? NIGHT_PAPERS : DAY_PAPERS, readReadingPaper(dark ? "dark" : "light")).hex;
        }

        function syncNativeBars() {
          var barStyle = isDarkEffective() ? "DARK" : "LIGHT";
          var groundHex = currentGroundHex();
          root.style.backgroundColor = isReaderOpen() ? groundHex : "";
          var metas = document.querySelectorAll('meta[name="theme-color"]');
          for (var i = 0; i < metas.length; i++) {
            metas[i].setAttribute("content", groundHex);
          }
          var plugins = window.Capacitor && window.Capacitor.Plugins;
          if (!plugins) return;
          try {
            if (plugins.SystemBars && typeof plugins.SystemBars.setStyle === "function") {
              Promise.resolve(plugins.SystemBars.setStyle({ style: barStyle })).catch(function () {});
            }
          } catch (e) {}
          try {
            if (plugins.StatusBar && typeof plugins.StatusBar.setStyle === "function") {
              Promise.resolve(plugins.StatusBar.setStyle({ style: barStyle })).catch(function () {});
            }
          } catch (e) {}
          try {
            if (plugins.StatusBar && typeof plugins.StatusBar.setBackgroundColor === "function") {
              Promise.resolve(plugins.StatusBar.setBackgroundColor({ color: groundHex })).catch(function () {});
            }
          } catch (e) {}
        }

        var paperStripMode = "";
        function renderPaperStrip() {
          var mode = isDarkEffective() ? "dark" : "light";
          if (paperStripMode !== mode) {
            paperStripMode = mode;
            readerPaperStrip.textContent = "";
            (mode === "dark" ? NIGHT_PAPERS : DAY_PAPERS).forEach(function (opt) {
              var btn = document.createElement("button");
              btn.type = "button";
              btn.className = "paper-btn";
              btn.setAttribute("data-key", opt.key);
              var chip = document.createElement("span");
              chip.className = "paper-chip";
              chip.style.backgroundColor = opt.hex;
              var txt = document.createElement("span");
              txt.textContent = opt.label;
              btn.appendChild(chip);
              btn.appendChild(txt);
              btn.addEventListener("click", function () {
                writeStored(mode === "dark" ? STORAGE_READING_NIGHT_KEY : STORAGE_READING_DAY_KEY, opt.key);
                applyAppearance();
                persistAppearance();
              });
              readerPaperStrip.appendChild(btn);
            });
          }
          markPressed(readerPaperStrip, readReadingPaper(mode));
        }

        function markPressed(group, key) {
          Array.prototype.forEach.call(group.children, function (btn) {
            btn.setAttribute("aria-pressed", btn.getAttribute("data-key") === key ? "true" : "false");
          });
        }

        OFFLINE_FONTS.forEach(function (opt) {
          var btn = document.createElement("button");
          btn.type = "button";
          btn.className = "segment-btn";
          btn.setAttribute("data-key", opt.key);
          btn.textContent = opt.label;
          btn.addEventListener("click", function () {
            writeStored(STORAGE_OFFLINE_CUSTOM_ACTIVE_KEY, null);
            writeStored(STORAGE_READING_FONT_KEY, opt.key);
            writeStored(STORAGE_APPEARANCE_UPDATED_AT_KEY, String(Date.now()));
            holdPosition(applyAppearance);
            persistAppearance();
          });
          readerFontGroup.appendChild(btn);
        });

        if (readerFontImportBtn && readerFontFileInput) {
          readerFontImportBtn.addEventListener("click", function () { readerFontFileInput.click(); });
          readerFontFileInput.addEventListener("change", function () {
            var file = readerFontFileInput.files && readerFontFileInput.files[0];
            readerFontFileInput.value = "";
            if (!file) return;
            if (file.size > MAX_LOCAL_FONT_BYTES) {
              if (readerFontLocalStatus) readerFontLocalStatus.textContent = "字体文件不能超过 30 MB。";
              return;
            }
            file.arrayBuffer().then(function (buf) {
              var verdict = validateOfflineFontBytes(new Uint8Array(buf), file.name);
              if (verdict !== "ok") {
                if (readerFontLocalStatus) readerFontLocalStatus.textContent = "仅支持 .ttf / .otf / .woff2 单字体文件。";
                return;
              }
              var label = String(file.name || "本地字体").replace(/\.(ttf|otf|woff2)$/i, "").slice(0, 20) || "本地字体";
              return registerOfflineCustomBuffer(buf, label).then(function (ok) {
                if (!ok) {
                  if (readerFontLocalStatus) readerFontLocalStatus.textContent = "字体解析失败，请更换文件重试。";
                  return;
                }
                return openOfflineFontDb().then(function (db) {
                  if (!db) return false;
                  return new Promise(function (resolve) {
                    try {
                      var tx = db.transaction(OFFLINE_FONT_STORE, "readwrite");
                      tx.objectStore(OFFLINE_FONT_STORE).put({ id: OFFLINE_FONT_RECORD_KEY, label: label, data: buf });
                      tx.oncomplete = function () { db.close(); resolve(true); };
                      tx.onerror = function () { db.close(); resolve(false); };
                      tx.onabort = function () { db.close(); resolve(false); };
                    } catch (e) { db.close(); resolve(false); }
                  });
                }).then(function (saved) {
                  if (!saved) {
                    if (loadedOfflineCustomFace) {
                      try { document.fonts.delete(loadedOfflineCustomFace); } catch (e) {}
                      loadedOfflineCustomFace = null;
                    }
                    loadedOfflineCustomLabel = "";
                    syncOfflineLocalFontUi();
                    if (readerFontLocalStatus) readerFontLocalStatus.textContent = "本地字体保存失败，请检查存储空间。";
                    return;
                  }
                  writeStored(STORAGE_OFFLINE_CUSTOM_ACTIVE_KEY, "1");
                  holdPosition(applyAppearance);
                });
              });
            }).catch(function () {
              if (readerFontLocalStatus) readerFontLocalStatus.textContent = "读取字体文件失败。";
            });
          });
        }

        if (readerFontClearBtn) {
          readerFontClearBtn.addEventListener("click", function () {
            openOfflineFontDb().then(function (db) {
              if (!db) return;
              return new Promise(function (resolve) {
                try {
                  var tx = db.transaction(OFFLINE_FONT_STORE, "readwrite");
                  tx.objectStore(OFFLINE_FONT_STORE).delete(OFFLINE_FONT_RECORD_KEY);
                  tx.oncomplete = function () { db.close(); resolve(true); };
                  tx.onerror = function () { db.close(); resolve(false); };
                } catch (e) { db.close(); resolve(false); }
              });
            }).then(function () {
              if (loadedOfflineCustomFace) {
                try { document.fonts.delete(loadedOfflineCustomFace); } catch (e) {}
                loadedOfflineCustomFace = null;
              }
              loadedOfflineCustomLabel = "";
              writeStored(STORAGE_OFFLINE_CUSTOM_ACTIVE_KEY, null);
              syncOfflineLocalFontUi();
              holdPosition(applyAppearance);
            });
          });
        }
        syncOfflineLocalFontUi();
        hydrateOfflineCustomFont().then(function (loaded) {
          if (loaded) holdPosition(applyAppearance);
        });

        LEADINGS.forEach(function (opt) {
          var btn = document.createElement("button");
          btn.type = "button";
          btn.className = "segment-btn";
          btn.setAttribute("data-key", opt.key);
          btn.textContent = opt.label;
          btn.addEventListener("click", function () {
            writeStored(STORAGE_READING_LEADING_KEY, opt.key);
            holdPosition(applyAppearance);
            persistAppearance();
          });
          readerLeadingGroup.appendChild(btn);
        });

        function applyAppearance() {
          var paper = readStored(STORAGE_PAPER_KEY);
          root.setAttribute("data-paper", SITE_PAPERS.includes(paper) ? paper : "washi");
          var theme = readStored(STORAGE_THEME_KEY);
          if (theme === "dark" || theme === "light") root.setAttribute("data-theme", theme);
          else root.removeAttribute("data-theme");
          root.setAttribute("data-reading-paper-day", readReadingPaper("light"));
          root.setAttribute("data-reading-paper-night", readReadingPaper("dark"));
          var leading = findOption(LEADINGS, readLeading());
          root.setAttribute("data-reading-leading", leading.key);
          root.style.setProperty("--reader-leading", leading.ratio);
          var activeFontKey = readOfflineFont();
          if (activeFontKey === "custom:offline" && loadedOfflineCustomFace) {
            root.setAttribute("data-reading-font", "custom");
            root.style.setProperty("--reader-font", '"' + OFFLINE_CUSTOM_FONT_FAMILY + '", "Songti SC", "STSong", "Noto Serif CJK SC", Georgia, serif');
            root.style.setProperty("--reader-font-scale", "1");
            markPressed(readerFontGroup, "");
          } else {
            var fontOpt = findOption(OFFLINE_FONTS, activeFontKey) || OFFLINE_FONTS[0];
            root.setAttribute("data-reading-font", fontOpt.key);
            root.style.setProperty("--reader-font", fontOpt.stack);
            root.style.setProperty("--reader-font-scale", fontOpt.scale || "1");
            markPressed(readerFontGroup, fontOpt.key);
          }
          renderPaperStrip();
          markPressed(readerLeadingGroup, leading.key);
          syncNativeBars();
        }

        // Native file calls may finish out of order, so writes from this page go through one queue.
        var fileWrites = Promise.resolve();

        // The site and this page share one file; whoever changed a preference last wins.
        var appearanceTouched = false;
        function persistAppearance() {
          appearanceTouched = true;
          var now = Date.now();
          writeStored(STORAGE_APPEARANCE_UPDATED_AT_KEY, String(now));
          var rawFont = readStored(STORAGE_READING_FONT_KEY) || "default";
          var syncableFont = isValidOfflineReadingFont(rawFont) ? rawFont : "default";
          fileWrites = fileWrites.then(function () {
            return writeNativeJson(APPEARANCE_PATH, {
              theme: root.getAttribute("data-theme") || "system",
              readingPaperDay: readReadingPaper("light"),
              readingPaperNight: readReadingPaper("dark"),
              readingLeading: readLeading(),
              readingFont: syncableFont,
              updatedAt: now
            });
          }).catch(function () {});
        }

        // Same rule as the site: choosing what the OS already prefers goes back to following the OS.
        function toggleTheme() {
          var next = isDarkEffective() ? "light" : "dark";
          var osTheme = osDarkQuery && osDarkQuery.matches ? "dark" : "light";
          writeStored(STORAGE_THEME_KEY, next === osTheme ? null : next);
          applyAppearance();
          persistAppearance();
        }

        var fontSizePx = Number(readStored(STORAGE_FONT_KEY)) || 16;
        function applyFontSize(next) {
          fontSizePx = Math.max(13, Math.min(22, next));
          root.style.setProperty("--reader-size", fontSizePx + "px");
          fontSizeValueEl.textContent = fontSizePx + " px";
          fontDecBtn.disabled = fontSizePx <= 13;
          fontIncBtn.disabled = fontSizePx >= 22;
          writeStored(STORAGE_FONT_KEY, String(fontSizePx));
        }

        function setImmersive(on, moveFocus) {
          if (on) root.setAttribute("data-immersive", "1");
          else root.removeAttribute("data-immersive");
          writeStored(STORAGE_IMMERSIVE_KEY, on ? "1" : null);
          if (on) toggleFormatPanel(false);
          if (moveFocus) (on ? readerRestoreBtn : readerHideBtn).focus({ preventScroll: true });
        }

        function toggleFormatPanel(open) {
          readerFormatPanel.classList.toggle("hidden", !open);
          readerFormatBtn.setAttribute("aria-expanded", open ? "true" : "false");
        }

        applyFontSize(fontSizePx);
        applyAppearance();
        setImmersive(readStored(STORAGE_IMMERSIVE_KEY) === "1", false);
        if (osDarkQuery && osDarkQuery.addEventListener) {
          osDarkQuery.addEventListener("change", applyAppearance);
        }
        themeToggleBtn.addEventListener("click", toggleTheme);
        readerThemeBtn.addEventListener("click", toggleTheme);
        readerFormatBtn.addEventListener("click", function () {
          toggleFormatPanel(readerFormatPanel.classList.contains("hidden"));
        });
        readerHideBtn.addEventListener("click", function () { setImmersive(true, true); });
        readerRestoreBtn.addEventListener("click", function () { setImmersive(false, true); });

        function setStatus(text, tone) {
          if (!statusEl) return;
          statusEl.textContent = text || "";
          if (tone) statusEl.setAttribute("data-tone", tone);
          else statusEl.removeAttribute("data-tone");
        }

        function setLibraryStatus(text) {
          if (!libStatusEl) return;
          libStatusEl.textContent = text || "";
        }

        function sanitizeHtmlToFragment(html) {
          var tpl = document.createElement("template");
          tpl.innerHTML = String(html || "");
          var blocked = tpl.content.querySelectorAll(
            "script,style,iframe,object,embed,link,meta,base,form,svg,math,template"
          );
          for (var i = 0; i < blocked.length; i++) {
            if (blocked[i].parentNode) blocked[i].parentNode.removeChild(blocked[i]);
          }
          var all = tpl.content.querySelectorAll("*");
          for (var j = 0; j < all.length; j++) {
            var attrs = Array.prototype.slice.call(all[j].attributes || []);
            for (var k = 0; k < attrs.length; k++) {
              var rawName = attrs[k].name;
              var name = rawName.toLowerCase();
              var val = String(attrs[k].value || "").replace(/[\\s\\u0000-\\u001f]+/g, "").toLowerCase();
              if (name.indexOf("on") === 0 || name === "style") {
                all[j].removeAttribute(rawName);
                continue;
              }
              if (
                name === "href" ||
                name === "src" ||
                name === "xlink:href" ||
                name === "formaction"
              ) {
                if (
                  val.indexOf("javascript:") === 0 ||
                  val.indexOf("vbscript:") === 0 ||
                  val.indexOf("data:text/html") === 0
                ) {
                  all[j].removeAttribute(rawName);
                }
              }
            }
          }
          return tpl.content;
        }

        /*
         * Reading positions are kept as "<block index>:<ratio inside it>" rather than pixels, so they survive a
         * change of size, leading, paper or orientation. An empty string means the top of the page.
         */
        function proseBlocks() {
          var list = readerBodyEl.querySelectorAll("p,h1,h2,h3,h4,h5,h6,li,pre,figure,hr,tr");
          return list.length ? list : [readerBodyEl];
        }

        function readingLine() {
          return scrimEl.offsetHeight + 64;
        }

        function captureAnchor() {
          if (window.scrollY < 8) return "";
          var blocks = proseBlocks();
          var line = readingLine();
          var lo = 0;
          var hi = blocks.length - 1;
          while (lo < hi) {
            var mid = (lo + hi + 1) >> 1;
            if (blocks[mid].getBoundingClientRect().top <= line) lo = mid;
            else hi = mid - 1;
          }
          var rect = blocks[lo].getBoundingClientRect();
          var ratio = rect.height > 0 ? (line - rect.top) / rect.height : 0;
          return lo + ":" + Math.min(1, Math.max(0, ratio)).toFixed(4);
        }

        function restoreAnchor(anchor) {
          var parts = /^(\\d+):([01]\\.\\d+)$/.exec(anchor || "");
          var block = parts && proseBlocks()[Number(parts[1])];
          if (!block) {
            window.scrollTo(0, 0);
            return;
          }
          var rect = block.getBoundingClientRect();
          window.scrollTo(0, window.scrollY + rect.top + rect.height * Number(parts[2]) - readingLine());
        }

        function holdPosition(change) {
          var anchor = isReaderOpen() ? captureAnchor() : "";
          change();
          if (anchor) restoreAnchor(anchor);
        }

        function forgetPosition(key) {
          writeStored(SCROLL_KEY_PREFIX + key, null);
        }

        function savePosition() {
          window.clearTimeout(positionTimer);
          positionTimer = 0;
          if (!activeReaderKey || !isReaderOpen()) return;
          try {
            var anchor = captureAnchor();
            if (!anchor) {
              forgetPosition(activeReaderKey);
              return;
            }
            localStorage.setItem(SCROLL_KEY_PREFIX + activeReaderKey, anchor);
            var idx = JSON.parse(localStorage.getItem(SCROLL_INDEX_KEY) || "[]");
            if (!Array.isArray(idx)) idx = [];
            idx = idx.filter(function (k) { return k !== activeReaderKey; });
            idx.push(activeReaderKey);
            while (idx.length > MAX_SCROLL_KEYS) forgetPosition(idx.shift());
            localStorage.setItem(SCROLL_INDEX_KEY, JSON.stringify(idx));
          } catch (e) {}
        }

        function updateReaderProgressBar() {
          var maxScroll = Math.max(0, root.scrollHeight - window.innerHeight);
          var ratio = maxScroll > 0 ? Math.min(1, Math.max(0, window.scrollY / maxScroll)) : 1;
          readProgressFill.style.transform = "scaleX(" + ratio.toFixed(4) + ")";
        }

        window.addEventListener("scroll", function () {
          if (!isReaderOpen()) return;
          if (!progressRaf) {
            progressRaf = window.requestAnimationFrame(function () {
              progressRaf = 0;
              updateReaderProgressBar();
            });
          }
          window.clearTimeout(positionTimer);
          positionTimer = window.setTimeout(savePosition, 300);
        }, { passive: true });
        window.addEventListener("pagehide", savePosition);
        document.addEventListener("visibilitychange", function () {
          if (document.visibilityState === "hidden") savePosition();
        });

        function showReaderNote(text) {
          window.clearTimeout(noteTimer);
          readerNoteEl.textContent = text;
          noteTimer = window.setTimeout(function () { readerNoteEl.textContent = ""; }, 2800);
        }

        // "reading:<book>:<n>" / "work:<slug>:<chapter>" → shared prefix; standalone works have no series.
        function seriesOf(key) {
          var cut = key.lastIndexOf(":");
          return cut > key.indexOf(":") ? key.slice(0, cut) : null;
        }

        function chapterOrderOf(item) {
          if (item.kind === "reading") return Number(item.key.slice(item.key.lastIndexOf(":") + 1));
          return typeof item.chapterOrder === "number" ? item.chapterOrder : NaN;
        }

        function findSiblings(item, activeScope) {
          var series = seriesOf(item.key);
          var order = chapterOrderOf(item);
          var found = { prev: null, next: null };
          if (!series || !isFinite(order)) return found;
          cachedLibraryItems.forEach(function (row) {
            if (row.kind !== item.kind || seriesOf(row.key) !== series) return;
            if (!isOfflineItemVisible(row, activeScope)) return;
            var gap = chapterOrderOf(row) - order;
            if (gap < 0 && (!found.prev || gap > found.prev.gap)) found.prev = { item: row, gap: gap };
            if (gap > 0 && (!found.next || gap < found.next.gap)) found.next = { item: row, gap: gap };
          });
          return found;
        }

        function renderSiblings(item, activeScope) {
          var found = findSiblings(item, activeScope);
          readerSiblingsEl.textContent = "";
          readerSiblingsEl.classList.toggle("hidden", !found.prev && !found.next);
          [["prev", found.prev], ["next", found.next]].forEach(function (pair) {
            var hit = pair[1];
            if (!hit) return;
            var isNext = pair[0] === "next";
            // Say so when chapters in between were never cached, instead of passing a jump off as "next".
            var name = (isNext ? "下" : "上") + (Math.abs(hit.gap) === 1 ? "一章" : "一篇已缓存章节");
            var btn = document.createElement("button");
            btn.type = "button";
            btn.className = "sibling is-" + pair[0];
            var label = document.createElement("span");
            label.className = "sibling-label";
            label.textContent = isNext ? name + " →" : "← " + name;
            var title = document.createElement("span");
            title.className = "sibling-title";
            title.textContent = hit.item.subtitle || hit.item.title;
            btn.appendChild(label);
            btn.appendChild(title);
            btn.addEventListener("click", function () { openOfflineItem(hit.item, true); });
            readerSiblingsEl.appendChild(btn);
          });
        }

        function dressProse(fragment) {
          Array.prototype.forEach.call(fragment.querySelectorAll("p"), function (p) {
            if (p.querySelectorAll("br").length >= 2) p.classList.add("verse");
          });
          // A note mark belongs to the word before it and must never open the next line.
          Array.prototype.forEach.call(fragment.querySelectorAll("sup"), function (sup) {
            if (sup.previousSibling) sup.before("\\u2060");
          });
          Array.prototype.forEach.call(fragment.querySelectorAll(".ps-block-heimu"), function (node) {
            node.setAttribute("role", "button");
            node.setAttribute("tabindex", "0");
            node.setAttribute("aria-pressed", "false");
            node.setAttribute("data-revealed", "false");
          });
          Array.prototype.forEach.call(fragment.querySelectorAll("img"), function (img) {
            var src = img.getAttribute("src") || "";
            if (/^\\/(?!\\/)/.test(src)) img.setAttribute("src", getActiveServerUrl() + src);
            img.addEventListener("error", function () {
              var note = document.createElement("span");
              note.className = "img-missing ui-font";
              note.textContent = "［插图" + (img.alt ? "：" + img.alt : "") + "，联网后可见］";
              img.replaceWith(note);
            }, { once: true });
          });
          return fragment;
        }

        function toggleHeimu(node) {
          var next = node.getAttribute("data-revealed") === "true" ? "false" : "true";
          node.setAttribute("data-revealed", next);
          node.setAttribute("aria-pressed", next);
        }

        function openOfflineItem(item, fromTop) {
          if (!item || !item.filePath) return;
          var request = ++openRequest;
          Promise.all([readNativeJson(item.filePath), readNativeSessionScope()]).then(function (pair) {
            if (request !== openRequest) return;
            var doc = pair[0];
            var liveScope = pair[1];
            if (!doc || doc.key !== item.key || !isOfflineItemVisible(doc, liveScope)) {
              var message = "这一篇暂时无法读取，请返回书架重试。";
              if (isReaderOpen()) showReaderNote(message);
              else setLibraryStatus(message);
              return;
            }
            if (isReaderOpen()) savePosition();
            else shelfScrollY = window.scrollY;
            activeReaderKey = doc.key;
            activeReaderHref = doc.href || "/";
            readerMetaEl.textContent = (doc.kind === "reading" ? "共读章节" : "原创作品") + (doc.authorLabel ? " · " + doc.authorLabel : "");
            readerTitleEl.textContent = doc.title || "";
            readerSubtitleEl.textContent = doc.subtitle || "";
            readerSubtitleEl.classList.toggle("hidden", !doc.subtitle);
            readerRunningEl.textContent = doc.subtitle || doc.title || "";
            readerBodyEl.setAttribute(
              "data-paragraph-mode",
              doc.paragraphMode || (doc.kind === "reading" ? "cjk_indent" : "modern_block")
            );
            readerBodyEl.textContent = "";
            readerBodyEl.appendChild(sanitizeHtmlToFragment(doc.contentHtml || ""));
            dressProse(readerBodyEl);
            renderSiblings(item, liveScope);
            libListView.classList.add("hidden");
            libReaderView.classList.remove("hidden");
            readProgressWrap.classList.remove("hidden");
            root.setAttribute("data-view", "reader");
            document.body.setAttribute("data-reading-surface", "true");
            toggleFormatPanel(false);
            syncNativeBars();
            restoreAnchor(fromTop ? "" : readStored(SCROLL_KEY_PREFIX + activeReaderKey));
            updateReaderProgressBar();
            readerTitleEl.focus({ preventScroll: true });
          });
        }

        function closeReaderView() {
          openRequest += 1;
          if (!isReaderOpen()) return;
          savePosition();
          var closedKey = activeReaderKey;
          activeReaderKey = null;
          root.removeAttribute("data-view");
          document.body.removeAttribute("data-reading-surface");
          readProgressWrap.classList.add("hidden");
          libReaderView.classList.add("hidden");
          libListView.classList.remove("hidden");
          readerBodyEl.textContent = "";
          readerNoteEl.textContent = "";
          syncNativeBars();
          window.scrollTo(0, shelfScrollY);
          Array.prototype.some.call(libListEl.querySelectorAll(".item-main"), function (btn) {
            if (btn.getAttribute("data-key") !== closedKey) return false;
            btn.focus({ preventScroll: true });
            return true;
          });
        }

        readerBodyEl.addEventListener("click", function (ev) {
          var target = ev.target instanceof Element ? ev.target : null;
          var heimu = target && target.closest(".ps-block-heimu");
          if (heimu) {
            toggleHeimu(heimu);
            return;
          }
          var link = target && target.closest("a[href]");
          if (!link) return;
          var href = link.getAttribute("href") || "";
          if (/^mailto:/i.test(href)) return;
          // Left to itself a site-relative link would resolve against the bundled shell and drop the reader.
          ev.preventDefault();
          if (href.charAt(0) === "#") {
            var id = href.slice(1);
            var note = document.getElementById(id) || document.getElementById("ws-id-" + id);
            if (note && readerBodyEl.contains(note)) {
              window.scrollTo(0, window.scrollY + note.getBoundingClientRect().top - readingLine());
            }
            return;
          }
          if (!isDeviceOnline()) {
            showReaderNote("当前处于离线状态，联网后可打开该链接。");
            return;
          }
          try {
            var url = new URL(href, getActiveServerUrl() + activeReaderHref);
            if (url.protocol !== "https:" && url.protocol !== "http:") return;
            if (url.origin === getActiveServerUrl()) window.location.assign(url.href);
            else openExternally(url.href);
          } catch (e) {}
        });
        readerBodyEl.addEventListener("keydown", function (ev) {
          if (ev.key !== "Enter" && ev.key !== " ") return;
          var node = ev.target instanceof Element ? ev.target.closest(".ps-block-heimu") : null;
          if (!node) return;
          ev.preventDefault();
          toggleHeimu(node);
        });
        document.addEventListener("keydown", function (ev) {
          if (ev.key !== "Escape" || readerFormatPanel.classList.contains("hidden")) return;
          toggleFormatPanel(false);
          readerFormatBtn.focus({ preventScroll: true });
        });

        function formatCachedDate(ts) {
          if (!ts || !isFinite(ts)) return "";
          try {
            var d = new Date(ts);
            var mm = String(d.getMonth() + 1).padStart(2, "0");
            var dd = String(d.getDate()).padStart(2, "0");
            return mm + "-" + dd;
          } catch (e) {
            return "";
          }
        }

        function formatWordCount(count) {
          if (!count || !isFinite(count) || count <= 0) return "";
          return count >= 10000 ? (count / 10000).toFixed(1) + " 万字" : Math.round(count) + " 字";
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

        function openExternally(href) {
          var browserPlugin = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.Browser;
          if (!browserPlugin || typeof browserPlugin.open !== "function") {
            window.open(href, "_blank", "noopener,noreferrer");
            return;
          }
          Promise.resolve(browserPlugin.open({ url: href })).catch(function () {
            window.open(href, "_blank", "noopener,noreferrer");
          });
        }

        function wireExternalLink(el, preferSystemBrowserOnAndroid) {
          if (!el) return;
          el.addEventListener("click", function (ev) {
            if (preferSystemBrowserOnAndroid && !isIosShell) return;
            ev.preventDefault();
            openExternally(el.href);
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

        // Chromium folds many distinct failures into a few WebView codes (often plain -1), so its ERR_* name wins
        // over the number whenever MainActivity could pass one along.
        var NET_REASONS = {
          offline: "设备当前没有可用网络。请关闭飞行模式，并确认系统设置里允许破晓使用 Wi-Fi 与移动数据。",
          switched: "网络刚刚切换（例如从 Wi-Fi 换到移动数据），稍候几秒重新连接即可。",
          dns: "域名解析（DNS）失败，多为运营商线路抖动。可切换 Wi-Fi / 移动数据，或开启系统的加密 DNS 后重试。",
          timeout: "连接超时，当前线路波动较大。请稍后重试，或换一个网络。",
          reset: "连接在中途被重置，常见于弱网或线路干扰。请直接重试；反复出现时切换 Wi-Fi / 移动数据，或改用备用镜像地址。",
          refused: "当前线路暂时无法抵达主站。请切换 Wi-Fi / 移动数据后重试，或改用备用镜像地址。",
          protocol: "当前网络对新版传输协议（HTTP/2、QUIC）支持不稳定。重试通常即可恢复，反复出现时请换一个网络。",
          tls: "HTTPS 安全校验未通过。请核对系统日期与时间；若正在使用公共 Wi-Fi，请先完成它的网页登录认证。",
          proxy: "系统代理或 VPN 没有正常工作，请关闭或更换后重试。",
          redirect: "页面重定向次数过多。请点击下方「恢复默认地址」后重试。",
          scheme: "站点地址使用了不受支持的协议，请填写以 https:// 开头的地址。",
          url: "站点地址格式有误，请检查填写内容，或恢复默认地址。",
          busy: "短时间内请求过多，系统网络资源暂时不足。请稍候片刻再重试。"
        };
        var NET_REASON_BY_NAME = [
          [/^ERR_(INTERNET_DISCONNECTED|NETWORK_ACCESS_DENIED)$/, "offline"],
          [/^ERR_NETWORK_(CHANGED|IO_SUSPENDED)$/, "switched"],
          [/^ERR_(NAME_|DNS_|ICANN_NAME_)/, "dns"],
          [/TIMED_OUT$/, "timeout"],
          [/^ERR_(PROXY_|TUNNEL_|SOCKS_|NO_SUPPORTED_PROXIES|MANDATORY_PROXY_)/, "proxy"],
          [/^ERR_(CERT_|SSL_|BAD_SSL_|ECH_)/, "tls"],
          [/^ERR_(QUIC_|HTTP2_|HTTP_1_1_REQUIRED|INVALID_HTTP_RESPONSE|ALPN_)/, "protocol"],
          [/^ERR_(CONNECTION_(RESET|CLOSED|ABORTED)|EMPTY_RESPONSE|SOCKET_NOT_CONNECTED|CONTENT_LENGTH_MISMATCH|INCOMPLETE_CHUNKED_ENCODING)$/, "reset"],
          [/^ERR_(CONNECTION_(REFUSED|FAILED)|ADDRESS_(UNREACHABLE|INVALID))$/, "refused"],
          [/^ERR_TOO_MANY_REDIRECTS$/, "redirect"],
          [/^ERR_(CLEARTEXT_NOT_PERMITTED|UNKNOWN_URL_SCHEME|DISALLOWED_URL_SCHEME)$/, "scheme"],
          [/^ERR_INVALID_URL$/, "url"],
          [/^ERR_(INSUFFICIENT_RESOURCES|OUT_OF_MEMORY|HOST_RESOLVER_QUEUE_TOO_LARGE)$/, "busy"]
        ];
        // Negative two-digit codes: android.webkit.WebViewClient.ERROR_*. Four-digit: NSURLError*.
        var NET_REASON_BY_CODE = {
          "-2": "dns", "-5": "proxy", "-6": "refused", "-7": "reset", "-8": "timeout", "-9": "redirect",
          "-10": "scheme", "-11": "tls", "-12": "url", "-15": "busy",
          "-1000": "url", "-1001": "timeout", "-1002": "scheme", "-1003": "dns", "-1004": "refused",
          "-1005": "reset", "-1006": "dns", "-1007": "redirect", "-1009": "offline", "-1020": "offline",
          "-1200": "tls", "-1201": "tls", "-1202": "tls", "-1203": "tls", "-1204": "tls"
        };

        function explainNetCode(code, desc) {
          var name = /^ERR_[A-Z0-9_]{2,60}$/.test(desc || "") ? desc : "";
          var c = /^-?\\d{1,5}$/.test(code || "") ? code : "";
          var reason = "";
          for (var i = 0; name && !reason && i < NET_REASON_BY_NAME.length; i++) {
            if (NET_REASON_BY_NAME[i][0].test(name)) reason = NET_REASON_BY_NAME[i][1];
          }
          reason = reason || NET_REASON_BY_CODE[c] || "";
          var text = NET_REASONS[reason] || "网络连接失败。请切换 Wi-Fi / 移动数据后重试，或在下方填写备用镜像地址。";
          var trace = [name, c].filter(Boolean).join(" · ");
          return text + (trace ? "（" + trace + "）" : "");
        }

        function isDeviceOnline() {
          if (liveOnlineOverride !== null) return liveOnlineOverride;
          return navigator.onLine !== false;
        }

        function explainDiagnostics() {
          var params = new URLSearchParams(window.location.search);
          var reason = params.get("reason");
          var code = params.get("code");
          var activeUrl = getActiveServerUrl();
          var online = isDeviceOnline();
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
            var isLegacyVercel = /\\.vercel\\.app$/i.test((new URL(activeUrl)).hostname);
            lines.push(
              isLegacyVercel
                ? "错误详情：旧版 vercel.app 在中国大陆直连易受阻，请点击下方「恢复默认地址」切回直连主站 " + DEFAULT_URL + "。"
                : "错误详情：" + explainNetCode(code, params.get("desc"))
            );
          } else if (reason === "crash") {
            lines.push("错误详情：页面连续异常退出，已停在这里以免反复重启。可重新连接，或先阅读离线书架。");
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
              var controller = typeof AbortController === "function" ? new AbortController() : null;
              var timer = setTimeout(function () {
                if (settled) return;
                settled = true;
                if (controller) {
                  try { controller.abort(); } catch (e) {}
                }
                reject(new Error("timeout"));
              }, limit);
              var init = { method: "GET", mode: mode, cache: "no-store" };
              if (controller) init.signal = controller.signal;
              fetch(url, init)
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
                  : "连接失败：当前网络未能直达 " + origin + "。请检查网络后重试，或进入「离线书架」。";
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
            fetch("/__ps_reset_host", { method: "POST" }).catch(function () {});
            pendingHostAction = "reset";
            if (serverInput) serverInput.value = DEFAULT_URL;
            syncDirectDownloadHref();
            explainDiagnostics();
            setStatus("已恢复默认地址：" + DEFAULT_URL, "ok");
          });
        }

        function switchTab(target, skipReload) {
          closeReaderView();
          var isLib = target === "library";
          activeTab = isLib ? "library" : "network";
          [[tabNetwork, panelNetwork, !isLib], [tabLibrary, panelLibrary, isLib]].forEach(function (row) {
            row[0].setAttribute("aria-selected", row[2] ? "true" : "false");
            row[0].tabIndex = row[2] ? 0 : -1;
            row[1].classList.toggle("hidden", !row[2]);
          });
          if (isLib && !skipReload) loadNativeOfflineLibrary();
        }

        [tabNetwork, tabLibrary].forEach(function (tab) {
          tab.addEventListener("click", function () { switchTab(tab === tabLibrary ? "library" : "network"); });
          tab.addEventListener("keydown", function (ev) {
            if (ev.key !== "ArrowLeft" && ev.key !== "ArrowRight") return;
            ev.preventDefault();
            var other = tab === tabLibrary ? tabNetwork : tabLibrary;
            switchTab(other === tabLibrary ? "library" : "network");
            other.focus();
          });
        });
        gotoLibBtn.addEventListener("click", function () { switchTab("library"); tabLibrary.focus(); });
        // A launcher shortcut aimed at an already open offline center only changes the hash.
        window.addEventListener("hashchange", function () {
          if (window.location.hash === "#library") switchTab("library");
          else if (window.location.hash === "#network") switchTab("network");
        });
        readerBackBtn.addEventListener("click", closeReaderView);
        fontDecBtn.addEventListener("click", function () { holdPosition(function () { applyFontSize(fontSizePx - 1); }); });
        fontIncBtn.addEventListener("click", function () { holdPosition(function () { applyFontSize(fontSizePx + 1); }); });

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
              return path === "offline-library/index.json" && detail && detail.code === "OS-PLUG-FILE-0008" ? { items: [] } : null;
            });
        }

        function writeNativeJson(path, payload) {
          var fs = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.Filesystem;
          if (!fs || typeof fs.writeFile !== "function") return Promise.resolve(false);
          return Promise.resolve().then(function () {
            return fs.writeFile({
              path: path,
              data: JSON.stringify(payload),
              directory: "DATA",
              encoding: "utf8",
              recursive: true
            });
          }).then(function () { return true; }).catch(function () { return false; });
        }

        function deleteNativeFile(path) {
          var fs = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.Filesystem;
          if (!fs || typeof fs.deleteFile !== "function") return Promise.resolve(false);
          return Promise.resolve().then(function () {
            return fs.deleteFile({ path: path, directory: "DATA" });
          }).then(function () { return true; }).catch(function (error) {
            var detail = error && (error.code ? error : error.error);
            return Boolean(detail && detail.code === "OS-PLUG-FILE-0008");
          });
        }

        function syncAppearanceFromNative() {
          // The hosted site and local shell have separate localStorage origins.
          readNativeJson("offline-library/paper.json").then(function (doc) {
            if (!doc || !SITE_PAPERS.includes(doc.paper)) return;
            writeStored(STORAGE_PAPER_KEY, doc.paper);
            root.setAttribute("data-paper", doc.paper);
            syncNativeBars();
          });
          readNativeJson(APPEARANCE_PATH).then(function (doc) {
            if (!doc || typeof doc !== "object" || appearanceTouched) return;
            var localUpdatedAt = Number(readStored(STORAGE_APPEARANCE_UPDATED_AT_KEY)) || 0;
            var fileUpdatedAt = typeof doc.updatedAt === "number" && isFinite(doc.updatedAt) ? doc.updatedAt : 0;
            if (localUpdatedAt > 0 && fileUpdatedAt > 0 && fileUpdatedAt < localUpdatedAt) return;
            if (doc.theme === "dark" || doc.theme === "light") writeStored(STORAGE_THEME_KEY, doc.theme);
            else if (doc.theme === "system") writeStored(STORAGE_THEME_KEY, null);
            if (findOption(DAY_PAPERS, doc.readingPaperDay)) writeStored(STORAGE_READING_DAY_KEY, doc.readingPaperDay);
            if (findOption(NIGHT_PAPERS, doc.readingPaperNight)) writeStored(STORAGE_READING_NIGHT_KEY, doc.readingPaperNight);
            if (findOption(LEADINGS, doc.readingLeading)) writeStored(STORAGE_READING_LEADING_KEY, doc.readingLeading);
            if (isValidOfflineReadingFont(doc.readingFont)) {
              writeStored(STORAGE_READING_FONT_KEY, doc.readingFont);
            }
            if (fileUpdatedAt > 0) {
              writeStored(STORAGE_APPEARANCE_UPDATED_AT_KEY, String(Math.trunc(fileUpdatedAt)));
            }
            holdPosition(applyAppearance);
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

        function matchesFilterAndSearch(item) {
          if (activeFilter === "pinned" && !item.pinned) return false;
          if (activeFilter === "reading" && item.kind !== "reading") return false;
          if (activeFilter === "work" && item.kind !== "work") return false;
          var q = searchQuery.trim().toLowerCase();
          if (!q) return true;
          var hay = ((item.title || "") + " " + (item.subtitle || "") + " " + (item.authorLabel || "")).toLowerCase();
          return hay.indexOf(q) !== -1;
        }

        // Each removal rewrites the whole index, so two quick taps must not read the same snapshot.
        function removeOfflineItem(targetItem) {
          if (!targetItem || !targetItem.key) return;
          setLibraryStatus("正在移除「" + (targetItem.title || "") + "」…");
          fileWrites = fileWrites.then(function () {
            return readNativeJson("offline-library/index.json").then(function (index) {
              if (!index || !Array.isArray(index.items)) {
                setLibraryStatus("移除失败：无法读取本地索引，请重试。");
                return;
              }
              var remaining = index.items.filter(function (row) { return row && row.key !== targetItem.key; });
              return writeNativeJson("offline-library/index.json", {
                version: 1,
                updatedAt: Date.now(),
                items: remaining
              }).then(function (ok) {
                if (!ok) {
                  setLibraryStatus("移除失败：未能更新离线索引，请重试。");
                  return;
                }
                if (targetItem.filePath) deleteNativeFile(targetItem.filePath);
                forgetPosition(targetItem.key);
                var position = Array.prototype.findIndex.call(libListEl.children, function (row) {
                  return row.contains(document.activeElement);
                });
                cachedLibraryItems = cachedLibraryItems.filter(function (row) { return row.key !== targetItem.key; });
                libCountEl.textContent = String(cachedLibraryItems.length);
                renderLibraryList();
                setLibraryStatus("已从离线书架移除「" + (targetItem.title || "") + "」。");
                if (position < 0) return;
                var next = libListEl.children[Math.min(position, libListEl.children.length - 1)];
                (next ? next.querySelector(".btn-quiet") : tabLibrary).focus();
              });
            });
          }).catch(function () {});
        }

        function renderLibraryList() {
          if (!libListEl || !libEmptyEl) return;
          if (libToolbarEl) {
            libToolbarEl.classList.toggle("hidden", cachedLibraryItems.length === 0);
          }
          var filtered = cachedLibraryItems.filter(matchesFilterAndSearch);
          libListEl.textContent = "";
          if (filtered.length === 0) {
            setLibraryStatus("");
            if (cachedLibraryItems.length === 0) {
              if (libEmptyTitleEl) libEmptyTitleEl.textContent = "离线书架暂无内容";
              if (libEmptyDescEl) libEmptyDescEl.textContent = "联网阅读任意公开作品或已解锁共读章节后会自动留存近期记录；也可在阅读页点击「离线保存」永久留存，彻底断网时即可在此继续阅读。";
            } else {
              if (libEmptyTitleEl) libEmptyTitleEl.textContent = "未找到匹配的篇目";
              if (libEmptyDescEl) libEmptyDescEl.textContent = "请调整上方关键词或筛选条件后重试。";
            }
            libEmptyEl.classList.remove("hidden");
            libListEl.classList.add("hidden");
            return;
          }
          libEmptyEl.classList.add("hidden");
          libListEl.classList.remove("hidden");
          setLibraryStatus(
            filtered.length === cachedLibraryItems.length
              ? "共 " + filtered.length + " 篇，断网亦可阅读"
              : "筛得 " + filtered.length + " / " + cachedLibraryItems.length + " 篇"
          );

          filtered.forEach(function (item) {
            var row = document.createElement("div");
            row.className = "list-item";
            var btn = document.createElement("button");
            btn.type = "button";
            btn.className = "item-main";
            btn.setAttribute("data-key", item.key);
            var titleDiv = document.createElement("div");
            titleDiv.className = "item-title";
            if (item.pinned) {
              var badge = document.createElement("span");
              badge.className = "badge ui-font";
              badge.textContent = "已保存";
              titleDiv.appendChild(badge);
            }
            titleDiv.appendChild(document.createTextNode(item.title + (item.subtitle ? " · " + item.subtitle : "")));
            var metaParts = [item.kind === "reading" ? "共读章节" : "原创作品"];
            if (item.authorLabel) metaParts.push(item.authorLabel);
            var wcLabel = formatWordCount(item.wordCount);
            if (wcLabel) metaParts.push(wcLabel);
            var dateLabel = formatCachedDate(item.updatedAt);
            if (dateLabel) metaParts.push(dateLabel);
            var metaDiv = document.createElement("div");
            metaDiv.className = "item-meta ui-font";
            metaDiv.textContent = metaParts.join(" · ");
            btn.appendChild(titleDiv);
            btn.appendChild(metaDiv);
            btn.addEventListener("click", function () { openOfflineItem(item, false); });

            var removeBtn = document.createElement("button");
            removeBtn.type = "button";
            removeBtn.className = "btn-quiet ui-font";
            removeBtn.textContent = "移除";
            removeBtn.setAttribute(
              "aria-label",
              "移除 " + (item.title || "缓存篇目") + (item.subtitle ? " · " + item.subtitle : "")
            );
            removeBtn.addEventListener("click", function () { removeOfflineItem(item); });

            row.appendChild(btn);
            row.appendChild(removeBtn);
            libListEl.appendChild(row);
          });
        }

        if (libSearchEl) {
          libSearchEl.addEventListener("input", function () {
            searchQuery = libSearchEl.value || "";
            renderLibraryList();
          });
        }
        filterButtons.forEach(function (btn) {
          btn.addEventListener("click", function () {
            activeFilter = btn.getAttribute("data-filter") || "all";
            filterButtons.forEach(function (other) {
              other.setAttribute("aria-pressed", other === btn ? "true" : "false");
            });
            renderLibraryList();
          });
        });

        document.getElementById("library-retry").addEventListener("click", loadNativeOfflineLibrary);
        var libraryRequest = 0;
        function loadNativeOfflineLibrary() {
          var request = ++libraryRequest;
          Promise.all([
            readNativeJson("offline-library/index.json"),
            readNativeSessionScope()
          ]).then(function (pair) {
            var index = pair[0];
            var activeScope = pair[1];
            if (request !== libraryRequest) return;
            if (!index || !Array.isArray(index.items) || !index.items.every(function (item) { return item && typeof item.key === "string" && typeof item.filePath === "string"; })) {
              cachedLibraryItems = [];
              if (libToolbarEl) libToolbarEl.classList.add("hidden");
              if (libEmptyEl) libEmptyEl.classList.add("hidden");
              if (libListEl) libListEl.classList.add("hidden");
              if (libErrorEl) libErrorEl.classList.remove("hidden");
              if (libCountEl) libCountEl.textContent = "—";
              return;
            }
            if (libErrorEl) libErrorEl.classList.add("hidden");
            cachedLibraryItems = index.items.filter(function (item) {
              return isOfflineItemVisible(item, activeScope);
            });
            if (libCountEl) libCountEl.textContent = String(cachedLibraryItems.length);
            renderLibraryList();
          });
        }

        // Exposed for MainActivity.java predictive back button integration.
        window.__psHandleNativeBack = function () {
          if (isReaderOpen()) {
            if (!readerFormatPanel.classList.contains("hidden")) toggleFormatPanel(false);
            else closeReaderView();
            return true;
          }
          if (activeTab === "library" && !LAUNCHED_WITH_LIBRARY_HASH) {
            switchTab("network");
            return true;
          }
          return false;
        };

        // Sync appearance & load library once (avoid double read on #library launch).
        syncAppearanceFromNative();
        if (LAUNCHED_WITH_LIBRARY_HASH) {
          switchTab("library", true);
        }
        loadNativeOfflineLibrary();

        function handleConnectivityUpdate(connected) {
          liveOnlineOverride = Boolean(connected);
          explainDiagnostics();
          if (connected) {
            setStatus("检测到网络已恢复，正在自动确认主站直连状态…");
            setTimeout(function () {
              if (!busy && isDeviceOnline()) {
                connectTo(getActiveServerUrl(), MODE === "boot");
              }
            }, 600);
          } else {
            setStatus("当前已断开网络连接，可切换至「离线书架」阅读已缓存篇目。", "err");
          }
        }

        window.addEventListener("online", function () { handleConnectivityUpdate(true); });
        window.addEventListener("offline", function () { handleConnectivityUpdate(false); });

        try {
          var netPlugin = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.Network;
          if (netPlugin && typeof netPlugin.getStatus === "function") {
            Promise.resolve(netPlugin.getStatus()).then(function (status) {
              if (!status || typeof status.connected !== "boolean" || liveOnlineOverride !== null) return;
              liveOnlineOverride = status.connected;
              explainDiagnostics();
            }).catch(function () {});
          }
          if (netPlugin && typeof netPlugin.addListener === "function") {
            var handle = netPlugin.addListener("networkStatusChange", function (status) {
              if (status && typeof status.connected === "boolean") {
                handleConnectivityUpdate(status.connected);
              }
            });
            window.addEventListener("pagehide", function () {
              Promise.resolve(handle).then(function (h) {
                if (h && typeof h.remove === "function") h.remove();
              }).catch(function () {});
            }, { once: true });
          }
        } catch (e) {}

        // Hide native splash screen safely if still visible.
        try {
          var splash = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.SplashScreen;
          if (splash && typeof splash.hide === "function") {
            Promise.resolve(splash.hide({ fadeOutDuration: 150 })).catch(function () {});
          }
        } catch (e) {}

        if (MODE === "boot" && isDeviceOnline()) {
          setTimeout(function () { connectTo(getActiveServerUrl(), true); }, 100);
        }
      })();
    </script>
  </body>
</html>
`);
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

  const offlineOnly = process.argv.includes("--offline-only");
  const outDirFlagIdx = process.argv.indexOf("--out-dir");
  const targetDir =
    outDirFlagIdx >= 0 && process.argv[outDirFlagIdx + 1]
      ? resolve(process.argv[outDirFlagIdx + 1])
      : distDir;
  await mkdir(targetDir, { recursive: true });
  const writes = [
    writeFile(
      resolve(targetDir, "offline.html"),
      buildHtmlDocument({ mode: "offline", serverUrl, brandMarkSvg, appVersion }),
      "utf8",
    ),
  ];
  if (!offlineOnly) {
    writes.unshift(
      writeFile(
        resolve(targetDir, "index.html"),
        buildHtmlDocument({ mode: "boot", serverUrl, brandMarkSvg, appVersion }),
        "utf8",
      ),
    );
  }
  await Promise.all(writes);

  console.log(
    `[mobile:shell] Built ${offlineOnly ? "offline.html only" : "boot + offline center"} v${appVersion} for ${serverUrl}`,
  );
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
