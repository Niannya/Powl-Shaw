import type { NextRequest } from "next/server";
import { getDatabase } from "../../../../../../server/db";
import { resolveActor } from "../../../../../../server/auth/session";
import { resolveWorkMedia } from "../../../../../../server/media/access";
import { mediaDenied, mediaRedirect } from "../../../../../../server/media/respond";
import { tryDecodeURIComponent } from "../../../../../../server/http/percent-decode";

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ workRef: string; file: string }> },
): Promise<Response> {
  const { workRef, file } = await context.params;
  const decodedWorkRef = tryDecodeURIComponent(workRef);
  const decodedFile = tryDecodeURIComponent(file);
  if (decodedWorkRef === null || decodedFile === null) {
    return mediaDenied({ allow: false, status: 404, reason: "not_found" });
  }
  const handle = await getDatabase();
  const actor = await resolveActor(handle.client, request);
  const decision = await resolveWorkMedia(handle.client, {
    workRef: decodedWorkRef,
    fileName: decodedFile,
    actor,
  });
  return decision.allow ? mediaRedirect(decision, request) : mediaDenied(decision);
}
