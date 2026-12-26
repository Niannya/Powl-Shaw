import {
  buildGoogleAuthorizeUrl,
  encodeOAuthState,
  getGoogleOAuthConfig,
  GoogleOAuthError,
  googleOAuthFailure,
  googleOAuthHeaders,
} from "../../../../../../server/mobile/gdrive-oauth";

export function GET(request: Request): Response {
  const params = new URL(request.url).searchParams;
  const config = getGoogleOAuthConfig();
  if (!config.configured) return googleOAuthFailure("gdrive_not_configured");

  function required(name: string): string {
    const values = params.getAll(name);
    if (values.length !== 1 || !values[0]) throw new GoogleOAuthError("invalid_input");
    return values[0];
  }

  try {
    const { clientId, redirectUri } = config;
    const authUrl = buildGoogleAuthorizeUrl({
      clientId,
      redirectUri,
      codeChallenge: required("code_challenge"),
      state: encodeOAuthState({ nonce: required("nonce"), returnTo: required("return_to") }),
    });
    const headers = googleOAuthHeaders();
    if (params.get("mode") === "json") {
      return Response.json(
        { version: "v3", ok: true, data: { configured: true, authUrl, redirectUri } },
        { headers },
      );
    }
    headers.set("Location", authUrl);
    return new Response(null, { status: 302, headers });
  } catch (error) {
    if (error instanceof GoogleOAuthError) return googleOAuthFailure(error.code);
    throw error;
  }
}
