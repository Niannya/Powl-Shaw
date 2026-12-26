import { withDevice, invalidInput } from "../../../../../server/mobile/session";
import { syncTime, timeInput } from "../../../../../server/mobile/sync";
import { compatibleV3 } from "../../../../../server/mobile/v3-auth-reading";
import { privateJson } from "../../../../../server/http/private-response";

const handle = compatibleV3("POST reading/time", legacy);

export async function POST(request: Request) {
  try {
    return await handle(request);
  } catch {
    return privateJson({ error: "internal_error" }, 500);
  }
}

async function legacy(request: Request) {
  return withDevice(request, async (client, userId) => {
    const input = timeInput.safeParse(await request.json().catch(() => null));
    if (!input.success) return invalidInput();
    const result = await syncTime(client, userId, input.data);
    return result.ok ? privateJson(result) : privateJson({ error: result.code }, result.status);
  });
}
