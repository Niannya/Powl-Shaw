/** P5.4 — private drawer: drafts, private bubbles and pending askbox count. */
import { authenticateRequest } from "../../../../server/auth/session-store";
import { getDatabase } from "../../../../server/db";
import { privateJson } from "../../../../server/http/private-response";
import { loadPrivateDrawer } from "../../../../server/reading/drawer";

export async function GET(request: Request): Promise<Response> {
  const handle = await getDatabase();
  const { actor } = await authenticateRequest(handle.client, request);
  if (!actor) return privateJson({ error: "unauthorized" }, 401);
  return privateJson(await loadPrivateDrawer(handle.client, actor.id));
}
