import {
  exchangeGoogleOAuthToken,
  GoogleOAuthError,
  googleOAuthFailure,
  googleOAuthHeaders,
} from "../../../../../../server/mobile/gdrive-oauth";

export async function POST(request: Request): Promise<Response> {
  // No site session is involved. The proxy handles browser origins and the helper validates
  // the JSON grant before contacting Google.
  let input: unknown;
  try {
    input = await request.json();
  } catch {
    return googleOAuthFailure("invalid_input");
  }
  try {
    const { accessToken, refreshToken, expiresIn, accountEmail, accountName } =
      await exchangeGoogleOAuthToken(input);
    return Response.json(
      {
        version: "v3",
        ok: true,
        data: { accessToken, refreshToken, expiresIn, accountEmail, accountName },
      },
      { headers: googleOAuthHeaders() },
    );
  } catch (error) {
    return googleOAuthFailure(
      error instanceof GoogleOAuthError ? error.code : "gdrive_unavailable",
    );
  }
}
