import type { AuthorRow, WorkAuthorRow } from "@powlshaw/contracts";

import type { LibsqlClient } from "../db/index.ts";

/** Blind review removed: all credits are treated as revealed. */
export const ALL_WORK_CREDITS_REVEALED_SQL = `1 = 1`;

export interface WorkCredit {
  readonly credit: WorkAuthorRow;
  readonly author: AuthorRow;
}

type CreditRow = WorkAuthorRow & {
  author_slug: string;
  author_display_name: string;
  author_bio_markdown: string;
  author_claimed_by_user_id: string | null;
  author_is_claimable: 0 | 1;
  author_link_visibility: "public_grouped" | "strictly_isolated";
  author_allow_robots_index: 0 | 1;
  author_askbox_enabled: 0 | 1;
  author_askbox_allow_anonymous: 0 | 1;
  author_inbox_rss_token_hash: string | null;
  author_created_at: string;
};

const toAuthor = (row: CreditRow): AuthorRow => ({
  id: row.author_id,
  slug: row.author_slug,
  display_name: row.author_display_name,
  bio_markdown: row.author_bio_markdown,
  claimed_by_user_id: row.author_claimed_by_user_id,
  is_claimable: row.author_is_claimable,
  link_visibility: row.author_link_visibility,
  allow_robots_index: row.author_allow_robots_index,
  askbox_enabled: row.author_askbox_enabled,
  askbox_allow_anonymous: row.author_askbox_allow_anonymous,
  inbox_rss_token_hash: row.author_inbox_rss_token_hash,
  created_at: row.author_created_at,
});

const toCredit = (row: CreditRow): WorkCredit => ({
  credit: {
    id: row.id,
    work_id: row.work_id,
    author_id: row.author_id,
    sort_order: row.sort_order,
    role: row.role,
    coauthor_postscript_md: row.coauthor_postscript_md,
    stage_alias_code: row.stage_alias_code,
    is_revealed: row.is_revealed,
  },
  author: toAuthor(row),
});

const CREDIT_COLUMNS = `
  wa.id, wa.work_id, wa.author_id, wa.sort_order, wa.role,
  wa.coauthor_postscript_md, wa.stage_alias_code, wa.is_revealed,
  a.slug AS author_slug, a.display_name AS author_display_name,
  a.bio_markdown AS author_bio_markdown,
  a.claimed_by_user_id AS author_claimed_by_user_id,
  a.is_claimable AS author_is_claimable,
  a.link_visibility AS author_link_visibility,
  a.allow_robots_index AS author_allow_robots_index,
  a.askbox_enabled AS author_askbox_enabled,
  a.askbox_allow_anonymous AS author_askbox_allow_anonymous,
  a.inbox_rss_token_hash AS author_inbox_rss_token_hash,
  a.created_at AS author_created_at
`;

/**
 * Load the full credit list (including unrevealed stage aliases) for one work.
 * Ordering is deterministic: sort_order, then author_id.
 */
export async function loadWorkCredits(client: LibsqlClient, workId: string): Promise<WorkCredit[]> {
  const result = await client.execute({
    sql: `SELECT ${CREDIT_COLUMNS}
            FROM work_authors wa
            JOIN authors a ON a.id = wa.author_id
           WHERE wa.work_id = ?
           ORDER BY wa.sort_order ASC, wa.author_id ASC`,
    args: [workId],
  });
  return result.rows.map((row) => toCredit(row as unknown as CreditRow));
}

/** Batch variant used by list/backlink queries; unknown work ids map to []. */
export async function loadWorkCreditsByWorkIds(
  client: LibsqlClient,
  workIds: readonly string[],
): Promise<Map<string, WorkCredit[]>> {
  const map = new Map<string, WorkCredit[]>();
  const unique = [...new Set(workIds)];
  if (unique.length === 0) return map;
  const placeholders = unique.map(() => "?").join(",");
  const result = await client.execute({
    sql: `SELECT ${CREDIT_COLUMNS}
            FROM work_authors wa
            JOIN authors a ON a.id = wa.author_id
           WHERE wa.work_id IN (${placeholders})
           ORDER BY wa.work_id ASC, wa.sort_order ASC, wa.author_id ASC`,
    args: unique,
  });
  for (const row of result.rows) {
    const credit = toCredit(row as unknown as CreditRow);
    const list = map.get(credit.credit.work_id);
    if (list) list.push(credit);
    else map.set(credit.credit.work_id, [credit]);
  }
  return map;
}

/** 作者列表 from ids, preserving the request order (unknown ids skipped). */
export async function loadAuthorsByIds(
  client: LibsqlClient,
  authorIds: readonly string[],
): Promise<AuthorRow[]> {
  const unique = [...new Set(authorIds)];
  if (unique.length === 0) return [];
  const placeholders = unique.map(() => "?").join(",");
  const result = await client.execute({
    sql: `SELECT id, slug, display_name, bio_markdown, claimed_by_user_id, is_claimable,
                 link_visibility, allow_robots_index, askbox_enabled, askbox_allow_anonymous,
                 inbox_rss_token_hash, created_at
            FROM authors WHERE id IN (${placeholders})`,
    args: unique,
  });
  const byId = new Map<string, AuthorRow>();
  for (const row of result.rows) {
    byId.set(String(row.id), row as unknown as AuthorRow);
  }
  return unique.flatMap((id) => {
    const row = byId.get(id);
    return row ? [row] : [];
  });
}

export async function loadAuthorBySlug(
  client: LibsqlClient,
  slug: string,
): Promise<AuthorRow | null> {
  const result = await client.execute({
    sql: `SELECT id, slug, display_name, bio_markdown, claimed_by_user_id, is_claimable,
                 link_visibility, allow_robots_index, askbox_enabled, askbox_allow_anonymous,
                 inbox_rss_token_hash, created_at
            FROM authors WHERE slug = ? LIMIT 1`,
    args: [slug],
  });
  const row = result.rows[0];
  return row ? (row as unknown as AuthorRow) : null;
}
