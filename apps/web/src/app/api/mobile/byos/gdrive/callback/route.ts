import { decodeOAuthState, googleOAuthHeaders } from "../../../../../../server/mobile/gdrive-oauth";

function callbackPage(returnUrl?: string): Response {
  const headers = googleOAuthHeaders();
  headers.set("Content-Type", "text/html; charset=utf-8");
  headers.set(
    "Content-Security-Policy",
    "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  );
  // The query has already been URL-encoded. Only interpolate it into quoted HTML attributes.
  const href = returnUrl
    ?.replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
  const html = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  ${href ? `<meta http-equiv="refresh" content="0;url=${href}">` : ""}
  <title>Google Drive 授权 · 破晓</title>
  <style>
    body { margin: 0; background: #faf7ef; color: #292622; text-align: center; }
    main { margin: 20vh auto 0; padding: 1.5rem; }
    h1 { font: 500 1.5rem/1.6 "Noto Serif SC", serif; }
    p, a { font: 500 1rem/1.6 system-ui, sans-serif; }
    a { display: inline-block; margin-top: 1rem; padding: 1rem 1.5rem; color: inherit; border: 1px solid; }
    a:focus-visible { outline: 2px solid; outline-offset: 4px; }
    @media (prefers-color-scheme: dark) { body { background: #1d1d21; color: #faf7ef; } }
  </style>
</head>
<body>
  <main>
    <h1>破晓 · Google Drive</h1>
    ${href ? `<a href="${href}">返回破晓完成连接</a>` : "<p>授权参数无效，请返回破晓重试</p>"}
  </main>
</body>
</html>`;
  return new Response(html, { status: href ? 200 : 400, headers });
}

export function GET(request: Request): Response {
  const params = new URL(request.url).searchParams;
  const states = params.getAll("state");
  const state = states.length === 1 && states[0] ? decodeOAuthState(states[0]) : null;
  const codes = params.getAll("code");
  const errors = params.getAll("error");
  const value = codes[0] ?? errors[0];
  if (!state || codes.length + errors.length !== 1 || !value || value.length > 2048) {
    return callbackPage();
  }

  const target = new URL(state.returnTo);
  target.searchParams.set(codes.length ? "code" : "error", value);
  target.searchParams.set("nonce", state.nonce);
  if (target.protocol === "http:") {
    const headers = googleOAuthHeaders();
    headers.set("Location", target.href);
    return new Response(null, { status: 302, headers });
  }
  return callbackPage(target.href);
}
