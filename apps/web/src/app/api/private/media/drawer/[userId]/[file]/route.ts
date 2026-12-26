import type { NextRequest } from "next/server";
import { getDatabase } from "../../../../../../../server/db";
import { resolveActor } from "../../../../../../../server/auth/session";
import { resolveDrawerMedia } from "../../../../../../../server/media/access";
import { mediaDenied, mediaRedirect } from "../../../../../../../server/media/respond";
import { tryDecodeURIComponent } from "../../../../../../../server/http/percent-decode";

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ userId: string; file: string }> },
): Promise<Response> {
  const { userId, file } = await context.params;
  const decodedUserId = tryDecodeURIComponent(userId);
  const decodedFile = tryDecodeURIComponent(file);
  if (decodedUserId === null || decodedFile === null) {
    return mediaDenied({ allow: false, status: 404, reason: "not_found" });
  }
  const handle = await getDatabase();
  const actor = await resolveActor(handle.client, request);
  const decision = await resolveDrawerMedia(handle.client, {
    userId: decodedUserId,
    fileName: decodedFile,
    actor,
  });
  return decision.allow ? mediaRedirect(decision, request) : mediaDenied(decision);
}
