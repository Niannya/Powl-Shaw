import type { Provider } from "./types";
import { encode } from "./journal";

type Config = { VITE_GDRIVE_CLIENT_ID?: string; VITE_ONEDRIVE_CLIENT_ID?: string };
const microsoft = "https://login.microsoftonline.com/common/oauth2/v2.0/";
const endpoints = {
  gdrive: {
    key: "VITE_GDRIVE_CLIENT_ID",
    scope: "https://www.googleapis.com/auth/drive.file",
    authorize: "https://accounts.google.com/o/oauth2/v2/auth",
    token: "https://oauth2.googleapis.com/token",
  },
  onedrive: {
    key: "VITE_ONEDRIVE_CLIENT_ID",
    scope: "Files.ReadWrite.AppFolder offline_access",
    authorize: microsoft + "authorize",
    token: microsoft + "token",
  },
} as const;
function base64url(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}
const random = () => base64url(crypto.getRandomValues(new Uint8Array(32)));
export async function challenge(verifier: string) {
  return base64url(new Uint8Array(await crypto.subtle.digest("SHA-256", encode(verifier))));
}
export interface Authorization {
  url: string;
  state: string;
  verifier: string;
  redirectUri: string;
}
export interface Tokens {
  access_token: string;
  refresh_token?: string;
  expires_in?: number;
}
export interface OAuthAdapter {
  ok: true;
  authorize(redirectUri: string): Promise<Authorization>;
  exchange(flow: Authorization, code: string, state: string): Promise<Tokens>;
  refresh(refreshToken: string): Promise<Tokens>;
}
// Refresh credentials belong in the caller's native secure store, never in a journal.
export function oauth(
  provider: Provider,
  config: Config = (import.meta as ImportMeta & { env?: Config }).env ?? {},
  http: typeof fetch = fetch,
): OAuthAdapter | { ok: false; code: "OAUTH_NOT_CONFIGURED"; envKey: keyof Config } {
  const ep = endpoints[provider];
  const client_id = config[ep.key]?.trim();
  if (!client_id) return { ok: false, code: "OAUTH_NOT_CONFIGURED", envKey: ep.key };
  const token = async (fields: Record<string, string>) => {
    const res = await http(ep.token, {
      method: "POST",
      body: new URLSearchParams({ client_id, ...fields }),
      redirect: "error",
    });
    if (!res.ok) throw Error("OAuth token request failed " + res.status);
    const tokens: Tokens = await res.json();
    if (typeof tokens.access_token !== "string" || !tokens.access_token)
      throw Error("Invalid OAuth response");
    return tokens;
  };
  return {
    ok: true,
    async authorize(redirectUri) {
      const state = random(),
        verifier = random();
      const params = new URLSearchParams({
        client_id,
        response_type: "code",
        redirect_uri: redirectUri,
        scope: ep.scope,
        state,
        code_challenge: await challenge(verifier),
        code_challenge_method: "S256",
      });
      if (provider === "gdrive") params.set("access_type", "offline");
      return { url: ep.authorize + "?" + params, state, verifier, redirectUri };
    },
    async exchange(flow, code, state) {
      if (!code || !state || flow.state !== state) throw Error("Invalid OAuth callback");
      return token({
        grant_type: "authorization_code",
        code,
        code_verifier: flow.verifier,
        redirect_uri: flow.redirectUri,
      });
    },
    refresh: (refresh_token) => token({ grant_type: "refresh_token", refresh_token }),
  };
}
