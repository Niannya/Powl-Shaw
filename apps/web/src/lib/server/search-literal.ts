/**
 * 01 §4 R7 — literal LIKE fallback for single-character / pure-symbol queries.
 *
 * FTS5 tokenization cannot express a one-character CJK query or a query made
 * only of punctuation, so those inputs skip MATCH and run a parameterized
 * LIKE scan with wildcard escaping (`LIKE ? ESCAPE '\\'`). The same
 * visibility / reveal filters as the main search apply here.
 *
 * Every piece of user text travels through bound parameters; only
 * code-controlled fragments are concatenated into SQL.
 */
import type { LibsqlClient } from "../../../../../packages/db/src/client";
import type { SessionActor } from "../../server/auth/session";

/** The executor only needs identity + role; a SessionActor satisfies this. */
export type LiteralSearchActor = Pick<SessionActor, "id" | "role"> | null;

export type LiteralSearchKind = "work" | "author";

export interface LiteralSearchWorkResult {
  type: "work";
  id: string;
  slug: string;
  title: string;
}

export interface LiteralSearchAuthorResult {
  type: "author";
  id: string;
  slug: string;
  displayName: string;
}

export type LiteralSearchResult = LiteralSearchWorkResult | LiteralSearchAuthorResult;

export interface LiteralSearchStatement {
  kind: LiteralSearchKind;
  sql: string;
  args: (string | number)[];
}

export interface LiteralSearchOutcome {
  /** False when the query is not short/pure-symbol and must go through FTS. */
  applied: boolean;
  normalizedQuery: string;
  results: LiteralSearchResult[];
}

export const LITERAL_SEARCH_DEFAULT_LIMIT = 20;
const LITERAL_SEARCH_MAX_LIMIT = 100;

const WORD_CHARACTER = /[\p{L}\p{N}]/u;
const KIND_ORDER: Record<LiteralSearchKind, number> = { work: 0, author: 1 };

interface ScoredResult {
  result: LiteralSearchResult;
  rank: number;
  order: number;
}

/** NFKC + trim; the sanitized form used for length and literal checks. */
export function normalizeLiteralQuery(raw: string): string {
  return raw.normalize("NFKC").trim();
}

/**
 * True when the sanitized query is exactly one code point or contains no
 * letter/number at all (pure symbols). Blank input is not a literal query.
 */
export function isShortLiteralQuery(raw: string): boolean {
  const normalized = normalizeLiteralQuery(raw);
  if (normalized.length === 0) return false;
  if (Array.from(normalized).length === 1) return true;
  return !WORD_CHARACTER.test(normalized);
}

/** Escapes the LIKE metacharacters \, % and _ for `ESCAPE '\\'`. */
export function escapeLikePattern(raw: string): string {
  return raw.replace(/[\\%_]/g, (character) => `\\${character}`);
}

/** Static, code-controlled visibility fragment; no user text is interpolated. */
function visibilityPredicate(actor: LiteralSearchActor): string {
  return actor === null
    ? "w.visibility = 'published'"
    : "w.visibility IN ('published', 'members_only')";
}

function normalizeLimit(limit: number | undefined): number {
  if (limit === undefined || !Number.isFinite(limit)) return LITERAL_SEARCH_DEFAULT_LIMIT;
  return Math.max(0, Math.min(LITERAL_SEARCH_MAX_LIMIT, Math.trunc(limit)));
}

function workStatement(
  normalizedQuery: string,
  actor: LiteralSearchActor,
  limit: number,
): LiteralSearchStatement {
  const escaped = escapeLikePattern(normalizedQuery);
  return {
    kind: "work",
    sql: `SELECT w.id AS id, w.slug AS slug, w.title AS title
FROM works w
WHERE w.title LIKE ? ESCAPE '\\'
  AND ${visibilityPredicate(actor)}
ORDER BY CASE
  WHEN w.title = ? THEN 0
  WHEN w.title LIKE ? ESCAPE '\\' THEN 1
  ELSE 2
END, w.initial_published_at DESC, w.id ASC
LIMIT ?`,
    args: [`%${escaped}%`, normalizedQuery, `${escaped}%`, limit],
  };
}

function authorStatement(
  normalizedQuery: string,
  actor: LiteralSearchActor,
  limit: number,
): LiteralSearchStatement {
  const escaped = escapeLikePattern(normalizedQuery);
  return {
    kind: "author",
    sql: `SELECT a.id AS id, a.slug AS slug, a.display_name AS display_name
FROM authors a
WHERE a.display_name LIKE ? ESCAPE '\\'
  AND a.claimed_by_user_id IS NOT NULL
  AND EXISTS (
    SELECT 1
    FROM work_authors wa
    JOIN works w ON w.id = wa.work_id
    WHERE wa.author_id = a.id
      AND ${visibilityPredicate(actor)}
  )
ORDER BY CASE
  WHEN a.display_name = ? THEN 0
  WHEN a.display_name LIKE ? ESCAPE '\\' THEN 1
  ELSE 2
END, a.display_name ASC, a.id ASC
LIMIT ?`,
    args: [`%${escaped}%`, normalizedQuery, `${escaped}%`, limit],
  };
}

/**
 * Builds the parameterized statements for a short/pure-symbol query.
 * Returns an empty list when the query belongs in the FTS path.
 */
export function buildLiteralSearchStatements(
  raw: string,
  options: {
    actor?: LiteralSearchActor;
    limit?: number;
  } = {},
): LiteralSearchStatement[] {
  const normalizedQuery = normalizeLiteralQuery(raw);
  if (!isShortLiteralQuery(normalizedQuery)) return [];
  const limit = normalizeLimit(options.limit);
  if (limit === 0) return [];

  const actor = options.actor ?? null;
  return [
    workStatement(normalizedQuery, actor, limit),
    authorStatement(normalizedQuery, actor, limit),
  ];
}

function rankOf(value: string, normalizedQuery: string): number {
  const haystack = value.toLocaleLowerCase();
  const needle = normalizedQuery.toLocaleLowerCase();
  if (haystack === needle) return 0;
  if (haystack.startsWith(needle)) return 1;
  return 2;
}

function toResult(kind: LiteralSearchKind, row: Record<string, unknown>): LiteralSearchResult {
  if (kind === "author") {
    return {
      type: "author",
      id: String(row["id"] ?? ""),
      slug: String(row["slug"] ?? ""),
      displayName: String(row["display_name"] ?? ""),
    };
  }
  return {
    type: "work",
    id: String(row["id"] ?? ""),
    slug: String(row["slug"] ?? ""),
    title: String(row["title"] ?? ""),
  };
}

function rankOfRow(
  kind: LiteralSearchKind,
  row: Record<string, unknown>,
  normalizedQuery: string,
): number {
  if (kind === "author") {
    return rankOf(String(row["display_name"] ?? ""), normalizedQuery);
  }
  return rankOf(String(row["title"] ?? ""), normalizedQuery);
}

/**
 * Runs the literal fallback. `applied: false` means the caller should use
 * FTS instead; `applied: true` with an empty list is a genuine no-match.
 */
export async function runLiteralSearch(
  client: LibsqlClient,
  raw: string,
  actor: LiteralSearchActor = null,
  options: { limit?: number } = {},
): Promise<LiteralSearchOutcome> {
  const normalizedQuery = normalizeLiteralQuery(raw);
  if (!isShortLiteralQuery(normalizedQuery)) {
    return { applied: false, normalizedQuery, results: [] };
  }

  const limit = normalizeLimit(options.limit);
  if (limit === 0) {
    return { applied: true, normalizedQuery, results: [] };
  }

  const statements = buildLiteralSearchStatements(normalizedQuery, { actor, limit });

  const scored: ScoredResult[] = [];
  for (const statement of statements) {
    const result = await client.execute({ sql: statement.sql, args: statement.args });
    for (const row of result.rows) {
      scored.push({
        result: toResult(statement.kind, row),
        rank: rankOfRow(statement.kind, row, normalizedQuery),
        order: scored.length,
      });
    }
  }

  const seen = new Set<string>();
  const deduped = scored.filter(({ result }) => {
    const key = `${result.type}:${result.id}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  deduped.sort(
    (left, right) =>
      left.rank - right.rank ||
      KIND_ORDER[left.result.type] - KIND_ORDER[right.result.type] ||
      left.order - right.order,
  );

  return {
    applied: true,
    normalizedQuery,
    results: deduped.slice(0, limit).map(({ result }) => result),
  };
}
