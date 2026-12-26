import { feedV3 } from "../../../../../server/mobile/v3-circle-powlshaw";
import { withDevice, invalidInput } from "../../../../../server/mobile/session";
import { circleFeed } from "../../../../../server/mobile/circle";
import { privateJson } from "../../../../../server/http/private-response";

export async function GET(request: Request) {
  if (request.headers.get("X-PowlShaw-Client-Api") === "v3") return feedV3(request);
  return withDevice(request, async (client, userId) => {
    const cursor = Number(
      new URL(request.url).searchParams.get("cursor") ?? Number.MAX_SAFE_INTEGER,
    );
    if (!Number.isSafeInteger(cursor) || cursor < 1) return invalidInput();
    return privateJson(await circleFeed(client, userId, cursor));
  });
}
