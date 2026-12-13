import { cacheTag } from "@powlshaw/contracts";

/** The account name is public. User IDs and private object keys never enter avatar URLs. */
export const PROFILE_SLUG = /^[a-z0-9_-]{2,32}$/u;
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
  try {
    const ids: unknown = JSON.parse(String(raw));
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
