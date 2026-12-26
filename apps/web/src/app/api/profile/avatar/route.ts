/**
 * Avatar replacement for the signed-in account.
 *
 * The upload must be a genuine, bounded JPEG/PNG/WebP; the service decodes it,
 * rejects extra frames and unsafe dimensions, strips metadata and stores only a
 * 512×512 WebP and two smaller variants under a random key in the private media bucket.
 */
import {
  AccountAvatarValidationError,
  MAX_AVATAR_BYTES,
  updateAccountAvatar,
} from "../../../../server/auth/account-profile";
import { authenticateRequest } from "../../../../server/auth/session-store";
import { enforceNamedAction } from "../../../../server/auth/rate-limit";
import { getDatabase } from "../../../../server/db";
import { privateJson } from "../../../../server/http/private-response";

const MULTIPART_OVERHEAD = 128 * 1024;

function parseExpectedVersion(value: unknown): number | null {
  if (typeof value !== "string" || !/^\d{1,16}$/u.test(value)) return null;
  const version = Number(value);
  return Number.isSafeInteger(version) ? version : null;
}

export async function POST(request: Request): Promise<Response> {
  const handle = await getDatabase();
  const { actor } = await authenticateRequest(handle.client, request);
  if (!actor) return privateJson({ error: "unauthorized" }, 401);
  const limited = await enforceNamedAction(handle.client, "avatar_upload", actor.id);
  if (!limited.allowed) {
    return privateJson(
      { error: "rate_limited", retryAfterSeconds: limited.retryAfterSeconds },
      429,
      { "retry-after": String(limited.retryAfterSeconds) },
    );
  }

  const declared = Number(request.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > MAX_AVATAR_BYTES + MULTIPART_OVERHEAD) {
    return privateJson({ error: "avatar_too_large" }, 413);
  }

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return privateJson({ error: "invalid_multipart" }, 400);
  }
  const expectedVersion = parseExpectedVersion(form.get("expectedVersion"));
  if (expectedVersion === null) return privateJson({ error: "invalid_input" }, 400);
  const avatar = form.get("avatar");
  if (avatar === null || typeof avatar === "string") {
    return privateJson({ error: "invalid_input" }, 400);
  }
  if (avatar.size === 0) return privateJson({ error: "avatar_invalid" }, 400);
  if (avatar.size > MAX_AVATAR_BYTES) {
    return privateJson({ error: "avatar_too_large" }, 413);
  }

  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(await avatar.arrayBuffer());
  } catch {
    return privateJson({ error: "invalid_multipart" }, 400);
  }
  if (bytes.byteLength === 0) return privateJson({ error: "avatar_invalid" }, 400);
  if (bytes.byteLength > MAX_AVATAR_BYTES) {
    return privateJson({ error: "avatar_too_large" }, 413);
  }

  try {
    const result = await updateAccountAvatar(handle.client, actor.id, bytes, expectedVersion);
    if (!result.ok) {
      return privateJson({ error: result.code }, result.status);
    }
    return privateJson({ ok: true, profile: result.profile, version: result.version });
  } catch (error) {
    if (error instanceof AccountAvatarValidationError) {
      return privateJson({ error: error.code }, error.status);
    }
    return privateJson({ error: "avatar_not_saved" }, 500);
  }
}

export async function DELETE(request: Request): Promise<Response> {
  const { client } = await getDatabase();
  const { actor } = await authenticateRequest(client, request);
  if (!actor) return privateJson({ error: "unauthorized" }, 401);
  const limited = await enforceNamedAction(client, "avatar_upload", actor.id);
  if (!limited.allowed) {
    return privateJson(
      { error: "rate_limited", retryAfterSeconds: limited.retryAfterSeconds },
      429,
      { "retry-after": String(limited.retryAfterSeconds) },
    );
  }
  const expectedVersion = parseExpectedVersion(
    new URL(request.url).searchParams.get("expectedVersion"),
  );
  if (expectedVersion === null) return privateJson({ error: "invalid_input" }, 400);
  const result = await updateAccountAvatar(client, actor.id, null, expectedVersion);
  return result.ok ? privateJson(result) : privateJson({ error: result.code }, result.status);
}
