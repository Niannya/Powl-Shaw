import { z } from "@powlshaw/contracts";
import { withPrivateNoStore } from "../http/private-response";

const DEFAULT_REDIRECT_URI = "https://powlshaw.com/api/mobile/byos/gdrive/callback";
const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.file";
const DRIVE_ABOUT =
  "https://www.googleapis.com/drive/v3/about?fields=user(emailAddress,displayName)";
const NONCE = /^[A-Za-z0-9_-]{16,128}$/;
// 256 bits = 42 full Base64URL characters and four bits in the last one.
// The two unused low bits must be zero for a canonical unpadded encoding.
const CHALLENGE = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;
const MAX_RETRY_AFTER_SECONDS = 3600;

export function getGoogleOAuthConfig() {
  const clientId = process.env.GOOGLE_OAUTH_CLIENT_ID?.trim();
  if (!clientId) return { configured: false } as const;
  return {
    configured: true,
    clientId,
    clientSecret: process.env.GOOGLE_OAUTH_CLIENT_SECRET?.trim() || undefined,
    redirectUri: process.env.GOOGLE_OAUTH_REDIRECT_URI?.trim() || DEFAULT_REDIRECT_URI,
  } as const;
}

export function googleOAuthHeaders(): Headers {
  const headers = withPrivateNoStore();
  headers.set("Cache-Control", "private, no-store");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Referrer-Policy", "no-referrer");
  return headers;
}

const failures = {
  gdrive_not_configured: [503, "尚未配置 Google Drive 同步服务"],
  invalid_input: [400, "授权参数无效，请返回破晓重试"],
  payload_too_large: [413, "授权请求过大，请返回破晓重试"],
  rate_limited: [429, "请求过于频繁，请稍后重试"],
  invalid_grant: [401, "Google Drive 授权已失效，请重新连接"],
  gdrive_unavailable: [502, "暂时无法连接 Google Drive，请稍后重试"],
} as const;

export class GoogleOAuthError extends Error {
  constructor(
    readonly code: keyof typeof failures,
    readonly retryAfterSec?: number,
  ) {
    super(failures[code][1]);
  }
}

export function googleOAuthFailure(code: keyof typeof failures, retryAfterSec?: number): Response {
  const [status, message] = failures[code];
  const headers = googleOAuthHeaders();
  if (retryAfterSec !== undefined) headers.set("Retry-After", String(retryAfterSec));
  return Response.json(
    { version: "v3", ok: false, error: { code, message, retryAfterSec } },
    { status, headers },
  );
}

export function validatePlatformReturnTarget(raw: string): boolean {
  if (raw === "com.powlshaw.app://oauth/gdrive") return true;
  // Check before URL parsing can normalize alternate IPv4 spellings or path segments.
  const match = /^http:\/\/127\.0\.0\.1:([1-9]\d{3,4})\/oauth\/gdrive$/.exec(raw);
  if (!match) return false;
  const port = Number(match[1]);
  return port >= 1024 && port <= 65535;
}

type OAuthState = { nonce: string; returnTo: string };

// The native client retains the verifier and checks the nonce against its pending request.
export function encodeOAuthState({ nonce, returnTo }: OAuthState): string {
  if (!NONCE.test(nonce) || !validatePlatformReturnTarget(returnTo)) {
    throw new GoogleOAuthError("invalid_input");
  }
  // Both fields are bounded above, so even the longest valid state fits in 512 characters.
  return `v1.${nonce}.${Buffer.from(returnTo).toString("base64url")}`;
}

export function decodeOAuthState(raw: string): OAuthState | null {
  if (raw.length > 512) return null;
  const [version, nonce, target, extra] = raw.split(".");
  if (version !== "v1" || !nonce || !NONCE.test(nonce) || !target || extra !== undefined) {
    return null;
  }
  const returnTo = Buffer.from(target, "base64url").toString("utf8");
  // Node's decoder tolerates padding, whitespace and mixed alphabets. Accept canonical input only.
  if (
    !validatePlatformReturnTarget(returnTo) ||
    Buffer.from(returnTo).toString("base64url") !== target
  ) {
    return null;
  }
  return { nonce, returnTo };
}

export function buildGoogleAuthorizeUrl(input: {
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  state: string;
}): string {
  if (!CHALLENGE.test(input.codeChallenge)) throw new GoogleOAuthError("invalid_input");
  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.search = new URLSearchParams({
    client_id: input.clientId,
    redirect_uri: input.redirectUri,
    response_type: "code",
    scope: DRIVE_SCOPE,
    access_type: "offline",
    prompt: "consent",
    code_challenge: input.codeChallenge,
    code_challenge_method: "S256",
    state: input.state,
  }).toString();
  return url.href;
}

const credential = z.string().min(1).max(2048);
const tokenRequest = z.discriminatedUnion("grantType", [
  z.strictObject({
    grantType: z.literal("authorization_code"),
    code: credential,
    codeVerifier: z.string().regex(/^[A-Za-z0-9._~-]{43,128}$/),
    redirectUri: z.string().optional(),
  }),
  z.strictObject({ grantType: z.literal("refresh_token"), refreshToken: credential }),
]);

const tokenResponse = z.object({
  access_token: z.string().min(1),
  refresh_token: credential.optional(),
  expires_in: z.number().int().positive(),
  scope: z.string().optional(),
});

const driveProfile = z.object({
  user: z.object({
    emailAddress: z.string().optional(),
    displayName: z.string().optional(),
  }),
});

async function getDriveAccount(accessToken: string, fetchImpl: typeof fetch) {
  try {
    const response = await fetchImpl(DRIVE_ABOUT, {
      headers: { Authorization: `Bearer ${accessToken}` },
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(3000),
    });
    if (response.ok) {
      const { user } = driveProfile.parse(await response.json());
      return { accountEmail: user.emailAddress, accountName: user.displayName };
    }
  } catch {
    // Fetch and parse failures get the same fallback as a non-2xx profile response.
  }
  // The code is already consumed. Keep both tokens and never log the exception or response.
  console.warn("Google Drive account details unavailable");
  return {};
}

export async function exchangeGoogleOAuthToken(
  input: unknown,
  fetchImpl: typeof fetch = fetch,
  { includeProfile = true } = {},
) {
  const parsed = tokenRequest.safeParse(input);
  if (!parsed.success) throw new GoogleOAuthError("invalid_input");
  const grant = parsed.data;
  const config = getGoogleOAuthConfig();
  if (!config.configured) throw new GoogleOAuthError("gdrive_not_configured");

  const body = new URLSearchParams({ client_id: config.clientId, grant_type: grant.grantType });
  if (config.clientSecret) body.set("client_secret", config.clientSecret);
  if (grant.grantType === "authorization_code") {
    if (grant.redirectUri !== undefined && grant.redirectUri !== config.redirectUri) {
      throw new GoogleOAuthError("invalid_input");
    }
    body.set("redirect_uri", config.redirectUri);
    body.set("code", grant.code);
    body.set("code_verifier", grant.codeVerifier);
  } else {
    body.set("refresh_token", grant.refreshToken);
  }

  try {
    const response = await fetchImpl("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(10000),
    });
    if (response.status === 429) {
      void response.body?.cancel().catch(() => undefined);
      const delay = response.headers.get("retry-after")?.trim();
      const seconds =
        delay && /^\d+$/.test(delay) ? Math.min(Number(delay), MAX_RETRY_AFTER_SECONDS) : undefined;
      throw new GoogleOAuthError("rate_limited", seconds);
    }
    const result = await response.json();
    if (!response.ok) {
      if (response.status === 400 || response.status === 401) {
        if (result?.error === "invalid_grant") throw new GoogleOAuthError("invalid_grant");
        if (result?.error === "invalid_client" || result?.error === "unauthorized_client") {
          throw new GoogleOAuthError("gdrive_not_configured");
        }
      }
      throw new GoogleOAuthError("gdrive_unavailable");
    }
    const token = tokenResponse.parse(result);
    // An omitted scope means unchanged. Never forward an explicitly different grant.
    if (token.scope !== undefined && token.scope !== DRIVE_SCOPE) {
      throw new GoogleOAuthError("invalid_grant");
    }
    const account =
      includeProfile && grant.grantType === "authorization_code"
        ? await getDriveAccount(token.access_token, fetchImpl)
        : {};
    return {
      accessToken: token.access_token,
      refreshToken: token.refresh_token,
      expiresIn: token.expires_in,
      scope: token.scope ?? DRIVE_SCOPE,
      ...account,
    };
  } catch (error) {
    if (error instanceof GoogleOAuthError) throw error;
    throw new GoogleOAuthError("gdrive_unavailable");
  }
}
