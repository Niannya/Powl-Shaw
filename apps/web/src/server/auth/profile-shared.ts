import { cacheTag } from "@powlshaw/contracts";
import type { LibsqlClient } from "../db/index.ts";

/** The account name is public. User IDs and private object keys never enter avatar URLs. */
export const PROFILE_SLUG = /^[a-z0-9_-]{2,32}$/u;
export const RESERVED_AUTHOR_SLUGS: ReadonlySet<string> = new Set([
  "me",
  "new",
  "edit",
  "profile",
  "admin",
  "system",
]);

/**
 * Checks whether a candidate author/profile slug collides with a reserved route segment,
 * an existing `authors.slug`, an existing `users.public_profile_slug`, or a merged historic slug.
 */
export async function isAuthorPathReserved(
  executor: Pick<LibsqlClient, "execute">,
  slug: string,
  options?: { readonly excludeUserId?: string; readonly excludeAuthorId?: string },
): Promise<boolean> {
  const normalized = slug.trim().toLowerCase();
  if (!normalized || RESERVED_AUTHOR_SLUGS.has(normalized)) return true;
  const authorRes = await executor.execute({
    sql: options?.excludeAuthorId
      ? "SELECT 1 FROM authors WHERE lower(slug) = ? AND id <> ? LIMIT 1"
      : "SELECT 1 FROM authors WHERE lower(slug) = ? LIMIT 1",
    args: options?.excludeAuthorId ? [normalized, options.excludeAuthorId] : [normalized],
  });
  if (authorRes.rows.length > 0) return true;
  const userRes = await executor.execute({
    sql: options?.excludeUserId
      ? `SELECT 1 FROM users
          WHERE id <> ?
            AND (
              lower(public_profile_slug) = ?
              OR EXISTS (
                SELECT 1 FROM json_each(
                  CASE WHEN json_valid(profile_merged_slugs_json) THEN profile_merged_slugs_json ELSE '[]' END
                ) WHERE lower(value) = ?
              )
            )
          LIMIT 1`
      : `SELECT 1 FROM users
          WHERE lower(public_profile_slug) = ?
             OR EXISTS (
               SELECT 1 FROM json_each(
                 CASE WHEN json_valid(profile_merged_slugs_json) THEN profile_merged_slugs_json ELSE '[]' END
               ) WHERE lower(value) = ?
             )
          LIMIT 1`,
    args: options?.excludeUserId
      ? [options.excludeUserId, normalized, normalized]
      : [normalized, normalized],
  });
  return userRes.rows.length > 0;
}
export const AVATAR_SIZES = [512, 192, 96] as const;
export type AvatarSize = (typeof AVATAR_SIZES)[number];
const AVATAR_KEY = /^avatars\/([a-f0-9]{64})\/512\/[a-f0-9-]{36}\.webp$/u;

export function publicAvatarUrl(slug: string, key: string, size: AvatarSize = 512): string | null {
  const hash = AVATAR_KEY.exec(key)?.[1];
  return hash && PROFILE_SLUG.test(slug) ? `/api/media/avatars/${slug}/${hash}-${size}.webp` : null;
}

export function variantKey(key: string, size: AvatarSize): string | null {
  return AVATAR_KEY.test(key) ? key.replace("/512/", `/${size}/`) : null;
}

export function hiddenIds(raw: unknown): Set<string> | null {
  if (raw === null || raw === undefined) return new Set<string>();
  const text = String(raw).trim();
  if (!text) return new Set<string>();
  try {
    const ids: unknown = JSON.parse(text);
    return Array.isArray(ids) && ids.every((id) => typeof id === "string")
      ? new Set<string>(ids)
      : null;
  } catch {
    return null;
  }
}

export async function invalidatePublicProfiles(
  userId: string,
  workSlugs: readonly string[] = [],
): Promise<void> {
  try {
    const { revalidateTag } = await import("next/cache");
    const tags = [
      cacheTag.publicProfiles(),
      cacheTag.user(userId),
      cacheTag.salon("folios"),
      ...workSlugs.map((slug) => cacheTag.work(slug)),
    ];
    for (const tag of new Set(tags)) revalidateTag(tag, { expire: 0 });
  } catch {
    // Scripts and isolated tests have no Next request store.
  }
}
