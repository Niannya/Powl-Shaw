import { withDevice } from "../../../../../server/mobile/session";
import { revokeSessionByToken } from "../../../../../server/auth/session-store";
import { privateJson } from "../../../../../server/http/private-response";

export async function POST(request: Request) {
  return withDevice(request, async (client, _userId, token) => {
    await revokeSessionByToken(client, token, "device");
    return privateJson({ ok: true });
  });
}
