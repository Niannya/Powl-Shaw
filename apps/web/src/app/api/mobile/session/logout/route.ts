import { mobileResultV3Schema, sessionEndOutput, sessionLogoutInput } from "@powlshaw/contracts";
import { withDevice } from "../../../../../server/mobile/session";
import { revokeSessionByToken } from "../../../../../server/auth/session-store";
import { privateJson } from "../../../../../server/http/private-response";

const logoutResult = mobileResultV3Schema(sessionEndOutput);
const logoutErrors = {
  400: "invalid_input",
  401: "unauthorized",
  500: "internal_error",
} as const;

function logoutFailure(status: keyof typeof logoutErrors) {
  const code = logoutErrors[status];
  return privateJson(
    logoutResult.parse({
      version: "v3",
      ok: false,
      error: { code, message: code, retryable: status === 500 },
    }),
    status,
  );
}

export async function POST(request: Request) {
  const v3 = request.headers.get("X-PowlShaw-Client-Api") === "v3";
  try {
    const response = await withDevice(request, async (client, _userId, token) => {
      if (v3) {
        const body = await request.json().catch(() => null);
        if (!sessionLogoutInput.safeParse(body).success) return logoutFailure(400);
      }
      await revokeSessionByToken(client, token, "device");
      if (!v3) return privateJson({ ok: true });
      return privateJson(logoutResult.parse({ version: "v3", ok: true, data: { revoked: true } }));
    });
    return v3 && response.status === 401 ? logoutFailure(401) : response;
  } catch (error) {
    if (!v3) throw error;
    return logoutFailure(500);
  }
}
