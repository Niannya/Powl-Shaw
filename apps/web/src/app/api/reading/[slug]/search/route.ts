import { NextResponse } from "next/server";
import { authenticateRequest } from "../../../../../server/auth/session-store";
import { getDatabase } from "../../../../../server/db";
import { privateJsonHeaders } from "../../../../../server/http/private-response";
import { searchReadingBook } from "../../../../../server/reading/search";

function json(body: unknown, status: number): Response {
  return new NextResponse(JSON.stringify(body), {
    status,
    headers: privateJsonHeaders({ "content-type": "application/json" }),
  });
}

export async function GET(
  request: Request,
  context: { params: Promise<{ slug: string }> },
): Promise<Response> {
  const { slug } = await context.params;
  const url = new URL(request.url);
  const q = url.searchParams.get("q") ?? "";
  const scope = url.searchParams.get("scope") === "bubbles" ? "bubbles" : "text";
  const handle = await getDatabase();
  const { actor } = await authenticateRequest(handle.client, request);
  if (!actor) return json({ error: "unauthorized" }, 401);
  const result = await searchReadingBook(handle.client, actor.id, slug, { scope, q });
  if (!result.ok) return json({ error: result.code }, result.status);
  return json(result, 200);
}
