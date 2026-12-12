import { PROFILE_SLUG as PUBLIC_SLUG, publicAvatarUrl } from "./profile-shared";
import type { PublicAccountBadgeDto } from "@powlshaw/contracts";

import type { LibsqlClient } from "../db/index.ts";

export type PublicAccountBadge = PublicAccountBadgeDto;

export interface BadgeIdentityRow {
  /** Caller-owned opaque key, never rendered or sent to a client. */
  readonly key: string;
  readonly userId: string | null;
  readonly authorId: string | null;
  /** Anonymous stage aliases must never resolve to an account badge. */
  readonly anonymous?: boolean;
}

const ACTIVE_ACCOUNT = "status = 'active' AND is_active = 1";

function placeholders(count: number): string {
  return Array.from({ length: count }, () => "?").join(", ");
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function uniqueIds(values: readonly (string | null)[]): string[] {
  return [
    ...new Set(values.filter((value): value is string => value !== null && value.length > 0)),
  ];
}

/**
 * One query for every directly referenced account id. Rows that are inactive,
 * lack a published slug, or carry an empty nickname are omitted (no shell).
 */
type QueryClient = Pick<LibsqlClient, "execute">;

export async function loadPublicAccountBadges(
  client: QueryClient,
  userIds: readonly (string | null)[],
): Promise<Map<string, PublicAccountBadge>> {
  const ids = uniqueIds(userIds);
  const badges = new Map<string, PublicAccountBadge>();
  if (ids.length === 0) return badges;

  const result = await client.execute({
    sql: `SELECT id, public_profile_slug, profile_nickname, profile_avatar_key
            FROM users
           WHERE id IN (${placeholders(ids.length)}) AND ${ACTIVE_ACCOUNT}
             AND public_profile_slug IS NOT NULL AND public_profile_slug <> ''`,
    args: ids,
  });

  for (const row of result.rows) {
    const userId = text(row["id"]);
    const slug = text(row["public_profile_slug"]);
    const nickname = text(row["profile_nickname"]).trim();
    if (userId.length === 0 || !PUBLIC_SLUG.test(slug) || nickname.length === 0) continue;
    const avatarKey = text(row["profile_avatar_key"]);
    badges.set(userId, {
      slug,
      nickname,
      avatarUrl: publicAvatarUrl(slug, avatarKey),
    });
  }
  return badges;
}

interface PenOwnerRow {
  readonly id: string;

  readonly claimed_by_user_id: string | null;
}

/**
 * Resolve all claimed pen names to their owning account in one query. The
 * author row is still the public byline; this map only supplies an optional
 * account badge, never a replacement slug.
 */
export async function loadPublicPenOwners(
  client: QueryClient,
  authorIds: readonly (string | null)[],
): Promise<Map<string, string>> {
  const ids = uniqueIds(authorIds);
  const owners = new Map<string, string>();
  if (ids.length === 0) return owners;

  const result = await client.execute({
    sql: `SELECT id, claimed_by_user_id
            FROM authors
           WHERE id IN (${placeholders(ids.length)})

             AND claimed_by_user_id IS NOT NULL`,
    args: ids,
  });
  for (const raw of result.rows) {
    const row = raw as unknown as PenOwnerRow;
    if (row.claimed_by_user_id !== null) owners.set(row.id, row.claimed_by_user_id);
  }
  return owners;
}

/**
 * Batch-resolve badges for a mixed page of account and pen-name rows. Two
 * queries total (pen owners + accounts), independent of the row count.
 */
export async function loadPublicBadgesForRows(
  client: QueryClient,
  rows: readonly BadgeIdentityRow[],
): Promise<Map<string, PublicAccountBadge>> {
  const visible = rows.filter((row) => row.anonymous !== true);
  const owners = await loadPublicPenOwners(
    client,
    visible.map((row) => row.authorId),
  );
  const accountIds = visible.flatMap((row) => {
    if (row.authorId !== null) {
      const owner = owners.get(row.authorId);
      return owner === undefined ? [] : [owner];
    }
    return row.userId === null ? [] : [row.userId];
  });
  const accounts = await loadPublicAccountBadges(client, accountIds);

  const badges = new Map<string, PublicAccountBadge>();
  for (const row of visible) {
    const ownerId = row.authorId !== null ? owners.get(row.authorId) : row.userId;
    if (ownerId === undefined || ownerId === null) continue;
    const badge = accounts.get(ownerId);
    if (badge !== undefined) badges.set(row.key, badge);
  }
  return badges;
}
