import { grantInputSchema } from "@powlshaw/contracts";
import { getDatabase } from "../../../../../server/db";
import { authenticateRequest } from "../../../../../server/auth/session-store";
import { setGrant } from "../../../../../server/auth/management";
import { privateJson } from "../../../../../server/http/private-response";
export async function POST(request: Request) {
  const { client } = await getDatabase();
  const { actor } = await authenticateRequest(client, request);
  if (!actor) return privateJson({ error: "unauthorized" }, 401);
  if (actor.role !== "admin") return privateJson({ error: "forbidden" }, 403);
  const input = grantInputSchema.safeParse(await request.json().catch(() => null));
  if (!input.success) return privateJson({ error: "invalid_input" }, 400);
  if (!(await setGrant(client, actor.id, input.data)))
    return privateJson({ error: "forbidden" }, 403);
  return privateJson({ ok: true, ...input.data });
}
