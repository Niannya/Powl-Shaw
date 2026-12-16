import { NextResponse } from "next/server";
import { authenticateRequest } from "../../../../../server/auth/session-store";
import { getDatabase } from "../../../../../server/db";
import { privateJsonHeaders } from "../../../../../server/http/private-response";
import { loadSingleBookBubbleReveal } from "../../../../../server/reading/bubble-queries";

export async function GET(
  request: Request,
  context: { params: Promise<{ slug: string }> },
): Promise<Response> {
  const { slug } = await context.params;
  const url = new URL(request.url);
  const bubbleRef = url.searchParams.get("bubbleRef")?.trim() ?? "";
  if (!bubbleRef) {
    return new NextResponse(JSON.stringify({ error: "invalid_input" }), {
      status: 400,
      headers: privateJsonHeaders({ "content-type": "application/json" }),
    });
  }
  const handle = await getDatabase();
  const { actor } = await authenticateRequest(handle.client, request);
  if (!actor) {
    return new NextResponse(JSON.stringify({ error: "unauthorized" }), {
      status: 401,
      headers: privateJsonHeaders({ "content-type": "application/json" }),
    });
  }
  const result = await loadSingleBookBubbleReveal(handle.client, actor.id, slug, bubbleRef);
  if (!result.ok) {
    return new NextResponse(JSON.stringify({ error: result.code }), {
      status: result.status,
      headers: privateJsonHeaders({ "content-type": "application/json" }),
    });
  }
  return new NextResponse(
    JSON.stringify({ quoteExact: result.quoteExact, noteText: result.noteText }),
    {
      status: 200,
      headers: privateJsonHeaders({ "content-type": "application/json" }),
    },
  );
}
