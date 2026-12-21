import { getDatabase } from "@/server/db";
import { authenticateRequest } from "@/server/auth/session-store";
import { privateJson } from "@/server/http/private-response";
import { listAskboxWorksByScope } from "@/server/askbox/targets";

/**
 * Lightweight on-demand directory endpoint for the `/askbox` cascading work/event picker.
 * Guests see only `published` works; signed-in members also see `members_only` works.
 * Blind-review works never expose unrevealed bylines or author accounts.
 */
export async function GET(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const scope = url.searchParams.get("scope")?.trim() ?? "";
  const eventSlug = url.searchParams.get("event")?.trim() ?? "";

  if (scope !== "event" && scope !== "standalone") {
    return privateJson({ error: "invalid_scope" }, 400);
  }
  if (scope === "event" && (!eventSlug || eventSlug.length > 200)) {
    return privateJson({ error: "invalid_event" }, 400);
  }

  const handle = await getDatabase();
  const { actor } = await authenticateRequest(handle.client, request);
  const works = await listAskboxWorksByScope(
    handle.client,
    actor?.id ?? null,
    scope === "event" ? { kind: "event", eventSlug } : { kind: "standalone" },
  );
  return privateJson({ works }, 200);
}
