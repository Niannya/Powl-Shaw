import type { LibsqlClient } from "../db/index.ts";
import { PROFILE_SLUG, publicAvatarUrl } from "./profile-shared";
class PenLinks extends Map<string, string> {
  readonly avatars = new Map<string, string>();
}

export const ACTIVE_ACCOUNT_SQL = "status = 'active' AND is_active = 1";

/** Pen slugs are public archive slugs; this only bounds the lookup payload. */
const PEN_SLUG_MAX_LENGTH = 200;

function placeholders(count: number): string {
  return Array.from({ length: count }, () => "?").join(",");
}

function readString(row: unknown, key: string): string {
  const value =
    typeof row === "object" && row !== null ? (row as Record<string, unknown>)[key] : undefined;
  return typeof value === "string" ? value : "";
}

/**
 * Maps pen slug → account profile slug for the given pens. A pen that is
 * unclaimed or owned by an inactive/unpublished account is simply
 * absent from the map.
 */
export async function loadPenProfileSlugs(
  client: LibsqlClient,
  penSlugs: Iterable<string>,
): Promise<Map<string, string>> {
  const links = new PenLinks();
  const unique = Array.from(
    new Set(
      Array.from(penSlugs).filter((slug) => slug.length > 0 && slug.length <= PEN_SLUG_MAX_LENGTH),
    ),
  ).sort();
  if (unique.length === 0) return links;

  const result = await client.execute({
    sql: `SELECT a.slug AS pen_slug, u.public_profile_slug AS profile_slug,u.profile_avatar_key
            FROM authors a
            JOIN users u ON u.id = a.claimed_by_user_id
           WHERE a.slug IN (${placeholders(unique.length)})
             AND u.status = 'active' AND u.is_active = 1
             AND u.public_profile_slug IS NOT NULL
             AND u.public_profile_slug <> ''`,
    args: [...unique],
  });
  for (const row of result.rows) {
    const penSlug = readString(row, "pen_slug");
    const profileSlug = readString(row, "profile_slug");
    if (penSlug.length === 0 || !PROFILE_SLUG.test(profileSlug)) continue;
    links.set(penSlug, profileSlug);
    const avatar = publicAvatarUrl(profileSlug, readString(row, "profile_avatar_key"));
    if (avatar) links.avatars.set(penSlug, avatar);
  }
  return links;
}

export interface PenProfileLink {
  readonly slug: string;
  readonly displayName: string;
  readonly profileSlug?: string;
  readonly avatarUrl?: string;
}

type NamedPen = { readonly slug: string; readonly displayName: string };

/** Copies each byline entry, adding `profileSlug` only when it really resolves. */
export function withProfileLinks<T extends NamedPen>(
  pens: readonly T[],
  links: ReadonlyMap<string, string>,
): Array<T & { readonly profileSlug?: string; readonly avatarUrl?: string }> {
  return pens.map((pen) => {
    const profileSlug = links.get(pen.slug);
    const avatarUrl = links instanceof PenLinks ? links.avatars.get(pen.slug) : undefined;
    return profileSlug === undefined
      ? { ...pen }
      : { ...pen, profileSlug, ...(avatarUrl ? { avatarUrl } : {}) };
  });
}

/** Single-pen lookup for callers that only have one byline at hand. */
export function penProfileSlug(links: ReadonlyMap<string, string>, penSlug: string): string | null {
  return links.get(penSlug) ?? null;
}
