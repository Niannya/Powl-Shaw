import { getDatabase } from "../../../../server/db";
import { privateJson } from "../../../../server/http/private-response";
import { authenticateRequest } from "../../../../server/auth/session-store";
import { editPenNames, listPenNames } from "../../../../server/works/pen-names";

export async function GET(request: Request) {
  const { client } = await getDatabase();
  const { actor } = await authenticateRequest(client, request);
  if (!actor) return privateJson({ error: "unauthorized" }, 401);
  return privateJson(await listPenNames(client, actor.id));
}
export async function POST(request: Request) {
  const { client } = await getDatabase();
  const { actor } = await authenticateRequest(client, request);
  if (!actor) return privateJson({ error: "unauthorized" }, 401);
  const data: unknown = await request.json().catch(() => null);
  const result = await editPenNames(client, actor.id, data);
  return result.ok ? privateJson(result) : privateJson({ error: result.error }, result.status);
}
