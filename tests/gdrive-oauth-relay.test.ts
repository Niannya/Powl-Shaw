import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as callback } from "../apps/web/src/app/api/mobile/byos/gdrive/callback/route";
import { GET as start } from "../apps/web/src/app/api/mobile/byos/gdrive/start/route";
import { POST as token } from "../apps/web/src/app/api/mobile/byos/gdrive/token/route";
import {
  decodeOAuthState,
  encodeOAuthState,
  exchangeGoogleOAuthToken,
  validatePlatformReturnTarget,
} from "../apps/web/src/server/mobile/gdrive-oauth";

const base = "https://powlshaw.com/api/mobile/byos/gdrive";
const mobile = "com.powlshaw.app://oauth/gdrive";
const desktop = "http://127.0.0.1:43210/oauth/gdrive";
const nonce = "abcdefghij_1234-";
const challenge = Buffer.alloc(32, 255).toString("base64url");
const scope = "https://www.googleapis.com/auth/drive.file";
const grant = { grantType: "authorization_code", code: "c+/=&", codeVerifier: "a._~-".repeat(9) };
const refresh = { grantType: "refresh_token", refreshToken: "test-refresh" };
const success = { access_token: "test-access", expires_in: 3600, scope };
const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.stubEnv("GOOGLE_OAUTH_CLIENT_ID", " test-client ");
  vi.stubEnv("GOOGLE_OAUTH_CLIENT_SECRET", " test-secret ");
  vi.stubEnv("GOOGLE_OAUTH_REDIRECT_URI", undefined);
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  fetchMock.mockReset();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

function checkResponse(response: Response, status: number) {
  expect(response.status).toBe(status);
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  expect(response.headers.get("referrer-policy")).toBe("no-referrer");
  expect(response.headers.has("set-cookie")).toBe(false);
}

function request(path: string, fields: Record<string, string>) {
  return new Request(`${base}/${path}?${new URLSearchParams(fields)}`);
}

function post(body: unknown) {
  return token(
    new Request(`${base}/token`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  );
}

describe("Google Drive OAuth state", () => {
  it("allows only the exact app URL or a canonical loopback URL in range", () => {
    for (const target of [
      mobile,
      desktop,
      desktop.replace("43210", "1024"),
      desktop.replace("43210", "65535"),
    ]) {
      expect(validatePlatformReturnTarget(target)).toBe(true);
    }
    for (const target of [
      "https://evil.com",
      "javascript:alert(1)",
      "http://127.0.0.1:80/oauth/gdrive",
      "http://localhost:8080/other",
      "http://localhost:8080/oauth/gdrive",
      "http://127.1:43210/oauth/gdrive",
      "http://127.0.0.1:43210@evil.com/oauth/gdrive",
      desktop.replace("43210", "1023"),
      desktop.replace("43210", "65536"),
      desktop.replace("43210", "01024"),
      desktop.replace("/oauth/", "/other/../oauth/"),
      desktop + "\n",
      desktop + "?next=evil",
      mobile + "#fragment",
      mobile + "/",
      " " + mobile,
    ]) {
      expect(validatePlatformReturnTarget(target)).toBe(false);
    }
  });

  it("round-trips bounded state and rejects bad fields and noncanonical encodings", () => {
    for (const returnTo of [mobile, desktop]) {
      const input = { nonce: "x".repeat(128), returnTo };
      const state = encodeOAuthState(input);
      expect(state.length).toBeLessThanOrEqual(512);
      expect(decodeOAuthState(state)).toEqual(input);
      expect(decodeOAuthState(state + "=")).toBeNull();
      expect(decodeOAuthState(state + ".")).toBeNull();
    }
    expect(() => encodeOAuthState({ nonce: "short", returnTo: mobile })).toThrow();
    expect(() => encodeOAuthState({ nonce, returnTo: "https://evil.com" })).toThrow();
    const forged = Buffer.from("https://evil.com").toString("base64url");
    for (const value of [
      "",
      "garbage",
      "a".repeat(513),
      `v1.${nonce}.${forged}`,
      `v1.${nonce}.!`,
    ]) {
      expect(decodeOAuthState(value)).toBeNull();
    }
  });
});

describe("GET Google Drive start", () => {
  const params = { nonce, code_challenge: challenge, return_to: mobile };

  it("returns the same S256 authorization URL in JSON and the browser redirect", async () => {
    const response = start(request("start", { ...params, mode: "json" }));
    checkResponse(response, 200);
    const redirectUri = `${base}/callback`;
    const payload = await response.json();
    const url = new URL(payload.data.authUrl);
    expect(payload).toEqual({
      version: "v3",
      ok: true,
      data: { configured: true, authUrl: url.href, redirectUri },
    });
    expect(url.origin + url.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: "test-client",
      redirect_uri: redirectUri,
      response_type: "code",
      scope,
      access_type: "offline",
      prompt: "consent",
      code_challenge: challenge,
      code_challenge_method: "S256",
      state: encodeOAuthState({ nonce, returnTo: mobile }),
    });
    const redirect = start(request("start", params));
    checkResponse(redirect, 302);
    expect(redirect.headers.get("location")).toBe(url.href);
  });

  it("rejects unsafe or malformed requests before redirecting", () => {
    for (const field of [
      { return_to: "https://evil.com" },
      { code_challenge: "x".repeat(42) },
      { code_challenge: challenge + "A" },
      { code_challenge: challenge + "=" },
      // Same decoded bytes, but the two padding bits are nonzero.
      { code_challenge: challenge.slice(0, -1) + "9" },
      { code_challenge: challenge + "+" },
      { nonce: nonce + "=" },
      { nonce: "x".repeat(129) },
    ]) {
      const response = start(request("start", { ...params, ...field }));
      checkResponse(response, 400);
      expect(response.headers.has("location")).toBe(false);
    }
    checkResponse(start(new Request(request("start", params).url + "&nonce=duplicate")), 400);
    checkResponse(start(request("start", { nonce, return_to: desktop })), 400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reports missing configuration without contacting Google", async () => {
    vi.stubEnv("GOOGLE_OAUTH_CLIENT_ID", undefined);
    const response = start(request("start", { ...params, mode: "json" }));
    checkResponse(response, 503);
    expect(await response.json()).toEqual({
      version: "v3",
      ok: false,
      error: { code: "gdrive_not_configured", message: "尚未配置 Google Drive 同步服务" },
    });
    checkResponse(await post(refresh), 503);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("GET Google Drive callback", () => {
  const state = encodeOAuthState({ nonce, returnTo: mobile });

  it("uses an escaped meta refresh and manual link without scripts", async () => {
    const code = `a&nonce=bad"><script>injected</script>`;
    const response = callback(request("callback", { code, state, scope }));
    checkResponse(response, 200);
    const html = await response.text();
    const target = `${mobile}?code=${encodeURIComponent(code)}&amp;nonce=${nonce}`;
    expect(html).toContain(`<meta http-equiv="refresh" content="0;url=${target}">`);
    expect(html).toContain(`<a href="${target}">返回破晓完成连接</a>`);
    expect(html).not.toMatch(/<script/i);
  });

  it("passes a denial to the app without reflecting other Google parameters", async () => {
    const response = callback(
      request("callback", { state, error: "access_denied", error_description: "sensitive" }),
    );
    checkResponse(response, 200);
    expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
    const html = await response.text();
    expect(html).toContain(`href="${mobile}?error=access_denied&amp;nonce=${nonce}"`);
    expect(html).not.toMatch(/sensitive|<script/i);
  });

  it("relays either a code or a denial directly to the validated loopback listener", () => {
    const loopback = encodeOAuthState({ nonce, returnTo: desktop });
    for (const result of [{ code: "a+b" }, { error: "access_denied" }] as const) {
      const response = callback(request("callback", { state: loopback, ...result }));
      checkResponse(response, 302);
      expect(response.headers.get("location")).toBe(
        `${desktop}?${new URLSearchParams({ ...result, nonce })}`,
      );
    }
  });

  it("rejects malformed state and ambiguous results without reflecting them", async () => {
    for (const query of [
      "state=bad&code=secret",
      `state=${state}`,
      `state=${state}&state=bad&code=secret`,
      `state=${state}&code=secret&error=x`,
      `state=${state}&code=secret&code=y`,
      `state=${state}&code=`,
      `state=${state}&code=${"x".repeat(2049)}`,
    ]) {
      const response = callback(new Request(`${base}/callback?${query}`));
      checkResponse(response, 400);
      expect(response.headers.has("location")).toBe(false);
      const html = await response.text();
      expect(html).toContain("授权参数无效，请返回破晓重试");
      expect(html).not.toMatch(/secret|href=|http-equiv/i);
    }
  });
});

describe("POST Google Drive token", () => {
  it.each([
    [null, "42", 42],
    ["busy", "99999999999999999999999999", 3600],
    ["busy", "0", 0],
    ["busy", "1.5", undefined],
    [null, null, undefined],
  ] as const)(
    "handles 429 before parsing %s with Retry-After %s",
    async (body, header, seconds) => {
      const upstream = new Response(body, {
        status: 429,
        headers: header === null ? {} : { "Retry-After": header },
      });
      const parse = vi.spyOn(upstream, "json");
      fetchMock.mockResolvedValueOnce(upstream);
      const response = await post(refresh);
      checkResponse(response, 429);
      expect(parse).not.toHaveBeenCalled();
      expect(response.headers.get("retry-after")).toBe(
        seconds === undefined ? null : String(seconds),
      );
      const result = await response.json();
      expect(result).toMatchObject({ version: "v3", ok: false, error: { code: "rate_limited" } });
      expect(result.error.retryAfterSec).toBe(seconds);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    },
  );

  it.each([undefined, "12"])("stops an oversized stream with Content-Length %s", async (length) => {
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        const encoder = new TextEncoder();
        controller.enqueue(encoder.encode(JSON.stringify(grant)));
        controller.enqueue(encoder.encode(" ".repeat(4096)));
        controller.enqueue(encoder.encode(" ".repeat(4096)));
        // Keep data queued past the limit so the source hasn't closed before cancellation.
        controller.enqueue(encoder.encode(" "));
      },
      pull(controller) {
        controller.close();
      },
      cancel,
    });
    const init: RequestInit & { duplex: "half" } = {
      method: "POST",
      duplex: "half",
      headers: length ? { "Content-Length": length } : {},
      body,
    };
    const response = await token(new Request(`${base}/token`, init));
    checkResponse(response, 413);
    expect((await response.json()).error.code).toBe("payload_too_large");
    expect(cancel).toHaveBeenCalledOnce();
    expect(body.locked).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("counts UTF-8 bytes and accepts exactly the grant budget", async () => {
    const json = JSON.stringify({ ...grant, code: "书".repeat(100) });
    const exact = json + " ".repeat(8192 - Buffer.byteLength(json));
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 429 }));
    checkResponse(await post(exact), 429);
    checkResponse(await post(exact + " "), 413);
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("lets the native v3 connection check supply the optional profile", async () => {
    fetchMock.mockResolvedValueOnce(Response.json(success));
    const response = await token(
      new Request(`${base}/token`, {
        method: "POST",
        headers: { "User-Agent": "PowlShawClient/3.0.0" },
        body: JSON.stringify(grant),
      }),
    );
    checkResponse(response, 200);
    const { data } = await response.json();
    expect(data).not.toHaveProperty("accountEmail");
    expect(data).not.toHaveProperty("accountName");
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("exchanges a code with the server secret and fetches only the Drive account fields", async () => {
    const redirectUri = "https://example.test/callback";
    vi.stubEnv("GOOGLE_OAUTH_REDIRECT_URI", ` ${redirectUri} `);
    const user = { emailAddress: "test@example.test", displayName: "示例" };
    fetchMock
      .mockResolvedValueOnce(Response.json({ ...success, refresh_token: "test-refresh" }))
      .mockResolvedValueOnce(Response.json({ user }));
    const response = await post({ ...grant, redirectUri });
    checkResponse(response, 200);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("https://oauth2.googleapis.com/token");
    expect(init).toMatchObject({
      method: "POST",
      cache: "no-store",
      redirect: "error",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
    });
    expect(Object.fromEntries(init?.body as URLSearchParams)).toEqual({
      client_id: "test-client",
      client_secret: "test-secret",
      grant_type: grant.grantType,
      code: grant.code,
      code_verifier: grant.codeVerifier,
      redirect_uri: redirectUri,
    });
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "https://www.googleapis.com/drive/v3/about?fields=user(emailAddress,displayName)",
      expect.objectContaining({
        cache: "no-store",
        redirect: "error",
        headers: { Authorization: "Bearer test-access" },
      }),
    );
    expect(await response.json()).toEqual({
      version: "v3",
      ok: true,
      data: {
        accessToken: "test-access",
        refreshToken: "test-refresh",
        expiresIn: 3600,
        accountEmail: user.emailAddress,
        accountName: user.displayName,
      },
    });
  });

  it("refreshes without a profile lookup, a secret or a replacement refresh token", async () => {
    vi.stubEnv("GOOGLE_OAUTH_CLIENT_SECRET", " ");
    fetchMock.mockResolvedValueOnce(Response.json(success));
    const response = await post(refresh);
    checkResponse(response, 200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(Object.fromEntries(fetchMock.mock.calls[0]?.[1]?.body as URLSearchParams)).toEqual({
      grant_type: "refresh_token",
      refresh_token: "test-refresh",
      client_id: "test-client",
    });
    expect(await response.json()).toEqual({
      version: "v3",
      ok: true,
      data: { accessToken: "test-access", expiresIn: 3600 },
    });
  });

  it("keeps the tokens on profile failure and emits only a fixed diagnostic", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const profileFailure = new Error("sensitive");
    for (const failure of [
      profileFailure,
      new Response("sensitive", { status: 403 }),
      Response.json({}),
    ]) {
      fetchMock.mockResolvedValueOnce(Response.json({ ...success, refresh_token: "test-refresh" }));
      if (failure instanceof Error) fetchMock.mockRejectedValueOnce(failure);
      else fetchMock.mockResolvedValueOnce(failure);
      const data = await exchangeGoogleOAuthToken(grant, fetchMock);
      expect(data).toEqual({
        accessToken: "test-access",
        refreshToken: "test-refresh",
        scope,
        expiresIn: 3600,
      });
    }
    expect(fetchMock).toHaveBeenCalledTimes(6);
    expect(warn.mock.calls).toEqual(Array(3).fill(["Google Drive account details unavailable"]));
  });

  it("rejects an explicit scope mismatch before using or returning the access token", async () => {
    for (const requested of [grant, refresh]) {
      for (const mismatch of ["", "openid", `${scope} https://www.googleapis.com/auth/drive`]) {
        fetchMock.mockResolvedValueOnce(Response.json({ ...success, scope: mismatch }));
        const response = await post(requested);
        checkResponse(response, 401);
        expect(await response.text()).not.toContain(success.access_token);
      }
    }
    expect(fetchMock).toHaveBeenCalledTimes(6);
  });

  it("keeps the requested scope when Google omits it and accepts boundary-length inputs", async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ access_token: "test-access", expires_in: 60 }));
    const data = await exchangeGoogleOAuthToken(
      { ...refresh, refreshToken: "a".repeat(2048) },
      fetchMock,
    );
    expect(data.scope).toBe(scope);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("maps a rejected client configuration to 503 without revealing Google details", async () => {
    fetchMock.mockResolvedValueOnce(
      Response.json({ error: "invalid_client", error_description: "sensitive" }, { status: 401 }),
    );
    const response = await post(grant);
    checkResponse(response, 503);
    expect(await response.text()).not.toContain("sensitive");
  });

  it("rejects malformed grants and redirect overrides before making any requests", async () => {
    for (const input of [
      "{",
      {},
      { ...grant, code: "" },
      { ...grant, code: "x".repeat(2049) },
      { ...grant, codeVerifier: "x".repeat(42) },
      { ...grant, codeVerifier: "x".repeat(129) },
      { ...grant, codeVerifier: challenge + "+" },
      { ...grant, redirectUri: "https://evil.com" },
      { ...refresh, refreshToken: "x".repeat(2049) },
      { ...refresh, refreshToken: "" },
      { ...refresh, code: "mixed" },
    ]) {
      checkResponse(await post(input), 400);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("distinguishes expired grants from upstream failures without forwarding sensitive details", async () => {
    fetchMock
      .mockResolvedValueOnce(
        Response.json({ error: "invalid_grant", error_description: "sensitive" }, { status: 400 }),
      )
      .mockResolvedValueOnce(new Response("sensitive", { status: 503 }))
      .mockResolvedValueOnce(Response.json({ access_token: "sensitive" }))
      .mockRejectedValueOnce(new Error("sensitive"));
    for (const status of [401, 502, 502, 502]) {
      const response = await post(refresh);
      checkResponse(response, status);
      const payload = await response.json();
      expect(payload).toMatchObject({
        version: "v3",
        ok: false,
        error: {
          code: status === 401 ? "invalid_grant" : "gdrive_unavailable",
          message: expect.any(String),
        },
      });
      expect(JSON.stringify(payload)).not.toMatch(/sensitive|test-secret|test-refresh/);
    }
  });
});
