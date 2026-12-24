import { getDatabase } from "../../../../../server/db";
import { exchangeCode, invalidInput, unauthorized } from "../../../../../server/mobile/session";
import { privateJson } from "../../../../../server/http/private-response";

export async function POST(request: Request) {
  if (request.headers.has("authorization") || request.headers.has("cookie")) return unauthorized();
  const body = await request.json().catch(() => null);
  if (typeof body?.code !== "string" || body.code.length > 128) return invalidInput();
  const { client } = await getDatabase();
  const session = await exchangeCode(client, body.code);
  return session ? privateJson(session) : unauthorized();
}
