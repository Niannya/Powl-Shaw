/**
 * Public avatar bytes for an active account.
 *
 * The path contains only the immutable public slug; there is deliberately no
 * storage-key parameter. Unknown, unpublished or deactivated accounts all
 * return the same 404 so the endpoint cannot be used to enumerate accounts.
 */
import { getPublicAccountAvatarKey } from "../../../../../server/auth/account-profile";
import { getDatabase } from "../../../../../server/db";
import { privateJson, withPrivateNoStore } from "../../../../../server/http/private-response";
import { getStorageProvider } from "../../../../../server/storage";

interface RouteContext {
  params: Promise<{ slug: string }>;
}

function payloadBytes(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy;
}

export async function GET(_request: Request, context: RouteContext): Promise<Response> {
  const { slug } = await context.params;
  const handle = await getDatabase();
  const key = await getPublicAccountAvatarKey(handle.client, slug);
  if (key === null) return privateJson({ error: "not_found" }, 404);

  const bytes = await getStorageProvider().getObject("media", key);
  if (!bytes) return privateJson({ error: "not_found" }, 404);

  return new Response(payloadBytes(bytes), {
    status: 200,
    headers: withPrivateNoStore(
      new Headers({
        "content-type": "image/webp",
        "content-length": String(bytes.byteLength),
        "x-content-type-options": "nosniff",
        "content-disposition": "inline",
      }),
    ),
  });
}
