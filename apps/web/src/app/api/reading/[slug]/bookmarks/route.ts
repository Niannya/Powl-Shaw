import { NextResponse } from "next/server";
import { authenticateRequest } from "../../../../../server/auth/session-store";
import { getDatabase } from "../../../../../server/db";
import { privateJsonHeaders } from "../../../../../server/http/private-response";
import { listBookBookmarks, upsertBookBookmark } from "../../../../../server/reading/bookmarks";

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
  const handle = await getDatabase();
  const { actor } = await authenticateRequest(handle.client, request);
  if (!actor) return json({ error: "unauthorized" }, 401);
  const result = await listBookBookmarks(handle.client, actor.id, slug);
  if (!result.ok) return json({ error: result.code }, result.status);
  return json({ bookmarks: result.bookmarks }, 200);
}

export async function POST(
  request: Request,
  context: { params: Promise<{ slug: string }> },
): Promise<Response> {
  const { slug } = await context.params;
  const handle = await getDatabase();
  const { actor } = await authenticateRequest(handle.client, request);
  if (!actor) return json({ error: "unauthorized" }, 401);
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return json({ error: "invalid_json" }, 400);
  }
  const result = await upsertBookBookmark(handle.client, actor.id, slug, body);
  if (!result.ok) {
    if (result.retryAfterSeconds !== undefined) {
      return new NextResponse(
        JSON.stringify({ error: result.code, retryAfterSeconds: result.retryAfterSeconds }),
        {
          status: result.status,
          headers: privateJsonHeaders({
            "content-type": "application/json",
            "retry-after": String(result.retryAfterSeconds),
          }),
        },
      );
    }
    return json({ error: result.code }, result.status);
  }
  return json({ bookmark: result.bookmark, created: result.created }, result.created ? 201 : 200);
}
