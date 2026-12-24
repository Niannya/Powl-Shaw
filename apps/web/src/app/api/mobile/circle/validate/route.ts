import { withDevice, invalidInput } from "../../../../../server/mobile/session";
import { circleRefs, validateCircle } from "../../../../../server/mobile/circle";
import { privateJson } from "../../../../../server/http/private-response";

export async function POST(request: Request) {
  return withDevice(request, async (client, userId) => {
    const input = circleRefs.safeParse((await request.json().catch(() => null))?.refs);
    if (!input.success) return invalidInput();
    return privateJson(await validateCircle(client, userId, input.data));
  });
}
