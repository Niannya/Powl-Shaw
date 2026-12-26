import type { LibsqlClient } from "../db/index";
import { loadPenProfileSlugs } from "./profile-links";
export { loadAuthorProfile as loadUserProfile } from "./author-profile";

export async function resolvePublicPenProfileSlug(
  client: LibsqlClient,
  penSlug: string,
): Promise<string | null> {
  const slug = penSlug.trim();
  if (!slug) return null;
  const links = await loadPenProfileSlugs(client, [slug]);
  return links.get(slug) ?? null;
}
