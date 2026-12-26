import { getPublicAccountAvatarKey } from "../../../../../../server/auth/account-profile";
import {
  AVATAR_SIZES,
  publicAvatarUrl,
  variantKey,
} from "../../../../../../server/auth/profile-shared";
import { getDatabase } from "../../../../../../server/db";
import { getStorageProvider } from "../../../../../../server/storage";
import { privateJson } from "../../../../../../server/http/private-response";

export async function GET(
  _request: Request,
  context: { params: Promise<{ slug: string; file: string }> },
): Promise<Response> {
  const { slug, file } = await context.params;
  const missing = () => privateJson({ error: "not_found" }, 404);
  if (!/^[a-f0-9]{64}-(512|192|96)\.webp$/u.test(file)) return missing();
  const { client } = await getDatabase();
  const key = await getPublicAccountAvatarKey(client, slug);
  if (!key) return missing();
  const size = AVATAR_SIZES.find(
    (s) => publicAvatarUrl(slug, key, s) === `/api/media/avatars/${slug}/${file}`,
  );
  if (!size) return missing();
  const object = variantKey(key, size);
  if (!object) return missing();
  const bytes = await getStorageProvider().getObject("media", object);
  if (!bytes) return missing();
  return new Response(new Uint8Array(bytes), {
    headers: {
      "Content-Type": "image/webp",
      "X-Content-Type-Options": "nosniff",
      "Content-Length": String(bytes.byteLength),
      "Cache-Control": "public, max-age=31536000, immutable",
    },
  });
}
