import { NextResponse } from "next/server";
import { authenticateRequest } from "../../../../../../server/auth/session-store";
import { getDatabase } from "../../../../../../server/db";
import { privateJsonHeaders } from "../../../../../../server/http/private-response";
import {
  deleteBookBookmark,
  updateBookBookmarkNote,
} from "../../../../../../server/reading/bookmarks";

function json(body: unknown, status: number): Response {
  return new NextResponse(JSON.stringify(body), {
    status,
    headers: privateJsonHeaders({ "content-type": "application/json" }),
  });
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ slug: string; bookmarkId: string }> },
): Promise<Response> {
  const { slug, bookmarkId } = await context.params;
  const handle = await getDatabase();
  const { actor } = await authenticateRequest(handle.client, request);
  if (!actor) return json({ error: "unauthorized" }, 401);
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return json({ error: "invalid_json" }, 400);
  }
  const result = await updateBookBookmarkNote(handle.client, actor.id, slug, bookmarkId, body);
  if (!result.ok) return json({ error: result.code }, result.status);
  return json(
    { ok: true, id: result.id, noteLabel: result.noteLabel, updatedAt: result.updatedAt },
    200,
  );
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ slug: string; bookmarkId: string }> },
): Promise<Response> {
  const { slug, bookmarkId } = await context.params;
  const handle = await getDatabase();
  const { actor } = await authenticateRequest(handle.client, request);
  if (!actor) return json({ error: "unauthorized" }, 401);
  const result = await deleteBookBookmark(handle.client, actor.id, slug, bookmarkId);
  if (!result.ok) return json({ error: result.code }, result.status);
  return json({ ok: true }, 200);
}
