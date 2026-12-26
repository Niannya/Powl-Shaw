import { z } from "@powlshaw/contracts";
import { getDatabase } from "../../../../../server/db";
import { authenticateRequest } from "../../../../../server/auth/session-store";
import {
  MobileSessionCodeRateLimitError,
  issueCode,
  invalidInput,
  unauthorized,
} from "../../../../../server/mobile/session";
import { privateJson } from "../../../../../server/http/private-response";

export async function POST(request: Request) {
  if (request.headers.has("authorization")) return unauthorized();
  const origin = request.headers.get("origin");
  if (origin && origin !== new URL(request.url).origin) return unauthorized();
  const { client } = await getDatabase();
  const { actor } = await authenticateRequest(client, request);
  if (!actor) return unauthorized();
  const input = z
    .object({ deviceLabel: z.string().trim().min(1).max(100).default("Mobile") })
    .safeParse(await request.json().catch(() => null));
  if (!input.success) return invalidInput();
  try {
    return privateJson(await issueCode(client, actor.id, input.data.deviceLabel));
  } catch (error) {
    if (!(error instanceof MobileSessionCodeRateLimitError)) throw error;
    return privateJson({ error: "rate_limited", retryAfterSeconds: error.retryAfterSeconds }, 429, {
      "retry-after": String(error.retryAfterSeconds),
    });
  }
}
