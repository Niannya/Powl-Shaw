import { NextResponse } from "next/server";

/**
 * First-byte 403 for every `rewrite` gate decision.
 *
 * Next 16 drops `ResponseInit.status` when a middleware response carries
 * `x-middleware-rewrite` (`resolve-routes.js`: the rewrite branch returns
 * `{ parsedUrl, resHeaders, finished: true }` with no status), so
 * `NextResponse.rewrite('/_forbidden', { status: 403 })` was served as `200`
 * with the forbidden body. The gate therefore returns the forbidden document
 * directly, which keeps the status under proxy control and still never touches
 * the UI-owned `app/%5Fforbidden/**` route.
 *
 * The document is intentionally script-free: no inline handler, no external
 * script, and no reference to the withheld page. CSP is a frozen, stricter
 * policy than the site shell so the response cannot grow executable content.
 */

export const FORBIDDEN_TITLE = "门不能从这一侧打开";

/** Stricter than the site policy: no script-src at all, no default fallback. */
export const FORBIDDEN_CSP =
  "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; style-src 'unsafe-inline'";

export function forbiddenHtml(): string {
  return [
    "<!doctype html>",
    '<html lang="zh-CN">',
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta name="robots" content="noindex, nofollow, noarchive">',
    "<title>403 · 破晓</title>",
    "<style>",
    "html,body{margin:0;min-height:100%;}",
    "body{background:#f5f1e8;color:#2a2724;",
    'font-family:"Noto Serif SC","Songti SC",Georgia,serif;',
    "display:grid;place-items:center;padding:3rem 1.5rem;box-sizing:border-box;}",
    "main{max-width:34rem;text-align:center;}",
    ".brand{font-size:.75rem;letter-spacing:.28em;text-transform:uppercase;color:#6b645b;margin:0 0 2.5rem;}",
    "h1{font-size:clamp(1.6rem,4vw,2.4rem);font-weight:500;line-height:1.4;margin:0 0 1rem;}",
    ".hint{font-size:.95rem;line-height:1.9;color:#544e46;margin:0 0 2.25rem;}",
    "a{color:#7c2f28;text-decoration:none;border-bottom:1px solid currentColor;padding-bottom:.15rem;}",
    "a:focus-visible{outline:2px solid #7c2f28;outline-offset:4px;}",
    "</style>",
    "</head>",
    "<body>",
    "<main>",
    '<p class="brand">破晓 · POWLSHAW</p>',
    "<h1>" + FORBIDDEN_TITLE + "</h1>",
    '<p class="hint">这一页当前不对你开放。</p>',
    '<p><a href="/">回到门廊</a></p>',
    "</main>",
    "</body>",
    "</html>",
  ].join("");
}

/**
 * Bare 403 document. The proxy layers the gate headers (`x-ps-gate`,
 * `private, no-store`, `noindex`, cleared cookies) on top via
 * `applyDecisionHeaders`.
 */
export function createForbiddenResponse(): NextResponse {
  return new NextResponse(forbiddenHtml(), {
    status: 403,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": FORBIDDEN_CSP,
      "x-content-type-options": "nosniff",
      "x-frame-options": "DENY",
      "referrer-policy": "no-referrer",
    },
  });
}
