import { withDevice, invalidInput } from "../../../../../server/mobile/session";
import {
  readingChanges,
  streamInput,
  progressInput,
  timeInput,
  syncTime,
} from "../../../../../server/mobile/sync";
import { syncReadingProgress } from "../../../../../server/reading/enroll";
import { compatibleV3 } from "../../../../../server/mobile/v3-auth-reading";
import { privateJson } from "../../../../../server/http/private-response";

const handle = compatibleV3("POST reading/sync", legacy);

export async function POST(request: Request) {
  try {
    return await handle(request);
  } catch {
    return privateJson({ error: "internal_error" }, 500);
  }
}

async function legacy(request: Request) {
  return withDevice(request, async (client, userId) => {
    const body = await request.json().catch(() => null);
    const stream = streamInput.safeParse(body);
    if (stream.success) {
      const page = await readingChanges(client, userId, stream.data);
      return page ? privateJson(page) : privateJson({ error: "not_found" }, 404);
    }
    if (body?.timeOnly === true) {
      const time = timeInput.safeParse(body);
      if (!time.success) return invalidInput();
      const result = await syncTime(client, userId, time.data);
      return result.ok ? privateJson(result) : privateJson({ error: result.code }, result.status);
    }
    const progress = progressInput.safeParse(body);
    if (!progress.success) return invalidInput();
    const result = await syncReadingProgress(client, userId, progress.data);
    return result.ok ? privateJson(result) : privateJson({ error: result.code }, result.status);
  });
}
