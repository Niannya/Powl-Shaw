import {
  exchangeGoogleOAuthToken,
  GoogleOAuthError,
  googleOAuthFailure,
  googleOAuthHeaders,
} from "../../../../../../server/mobile/gdrive-oauth";

const MAX_GRANT_BYTES = 8 * 1024;

async function readGrant(request: Request): Promise<unknown> {
  const reader = request.body?.getReader();
  if (!reader) throw new GoogleOAuthError("invalid_input");
  const bytes = new Uint8Array(MAX_GRANT_BYTES);
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value.byteLength > bytes.length - size) {
        void reader.cancel().catch(() => undefined);
        throw new GoogleOAuthError("payload_too_large");
      }
      bytes.set(value, size);
      size += value.byteLength;
    }
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, size)));
  } catch (error) {
    if (error instanceof GoogleOAuthError) throw error;
    throw new GoogleOAuthError("invalid_input");
  } finally {
    reader.releaseLock();
  }
}

export async function POST(request: Request): Promise<Response> {
  // No site session is involved. The proxy handles browser origins.
  try {
    const input = await readGrant(request);
    // Native v3 already reads Drive about.user in its mandatory connection check.
    const includeProfile = !request.headers.get("user-agent")?.startsWith("PowlShawClient/3.");
    const { accessToken, refreshToken, expiresIn, accountEmail, accountName } =
      await exchangeGoogleOAuthToken(input, fetch, { includeProfile });
    return Response.json(
      {
        version: "v3",
        ok: true,
        data: { accessToken, refreshToken, expiresIn, accountEmail, accountName },
      },
      { headers: googleOAuthHeaders() },
    );
  } catch (error) {
    return error instanceof GoogleOAuthError
      ? googleOAuthFailure(error.code, error.retryAfterSec)
      : googleOAuthFailure("gdrive_unavailable");
  }
}
