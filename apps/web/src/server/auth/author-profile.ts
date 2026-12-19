import { published } from "../askbox/policy";
/**
 * 03 §3.2 / §6 — pure stateless author-profile query and private ownership check.
 *
 * `loadAuthorProfile` is deterministic: it only receives the database client and
 * a slug, never a request or a cookie, so it is safe inside `'use cache'`. The
 * private route uses `loadAuthorOwnership`, which answers a single ownership
 * question from two small reads and never loads the public profile.
 */
import type { LibsqlClient } from "../../../../../packages/db/src/client";
import {
  CACHE_TAGS,
  isTrackVariant,
  toAskboxItemDto,
  toPublicAuthorDto,
  type PublicAccountBadgeDto,
  toPublicWorkBylinesDto,
  toWorkIndexListEntryDto,
  type AskboxItemRow,
  type AuthorProfileViewDto,
  type AuthorRow,
  type PublicWorkBylinesDto,
  type TrackVariant,
  type WorkAuthorRow,
  type WorkIndexItemDto,
  type WorkRow,
} from "@powlshaw/contracts";
import { hiddenIds, publicAvatarUrl } from "./profile-shared";
import { loadAskboxBadges } from "../askbox/queries";
import { loadPenProfileSlugs, withProfileLinks } from "./profile-links.ts";

type RowRecord = Record<string, unknown>;
type Executor = Pick<LibsqlClient, "execute">;

const ULID_SLUG = /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/i;
const PROFILE_WORK_COLUMNS =
  "w.id, w.slug, w.title, w.subtitle_hook, w.motif_tag, w.folio_listed, w.folio_status, w.word_count, w.visibility, w.initial_published_at, w.created_at";
const REVIEW_EXCERPT_MAX = 160;
const MARK_TAG_MAX = 24;
const MARK_TAG_COUNT = 5;
const MARK_MEMO_MAX = 140;
const PROFILE_REVIEW_CAP = 50;

/**
 * A public profile's payload also depends on every work it projects (works,
 * reviews, reading marks and askbox links). Registering those `work:` tags here
 * lets D22/publish/withdraw invalidate reader and reviewer profiles through the
 * same work tags, without relying solely on per-reader author tags. Outside
 * `'use cache'` (unit tests and
 * the private ownership check) `cacheTag()` throws by contract, so the helper
 * treats that as "no cache entry to tag".
 */
async function registerProfileWorkTags(slugs: Iterable<string>): Promise<void> {
  const tags = Array.from(new Set(slugs))
    .filter((slug) => slug.length > 0 && !ULID_SLUG.test(slug))
    .map((slug) => CACHE_TAGS.work(slug));
  if (tags.length === 0) return;
  try {
    const { cacheTag } = await import("next/cache");
    cacheTag(...tags);
  } catch {
    // Pure loader call outside a cached scope.
  }
}

function readString(row: RowRecord, key: string): string {
  const value = row[key];
  return typeof value === "string" ? value : "";
}

function readNullableString(row: RowRecord, key: string): string | null {
  const value = row[key];
  return typeof value === "string" ? value : null;
}

function readNumber(row: RowRecord, key: string): number {
  const value = row[key];
  return typeof value === "number" ? value : Number(value ?? 0) || 0;
}

function readNullableNumber(row: RowRecord, key: string): number | null {
  const value = row[key];
  return typeof value === "number" ? value : null;
}

function toAuthorRow(row: RowRecord): AuthorRow {
  return {
    id: readString(row, "id"),
    slug: readString(row, "slug"),
    display_name: readString(row, "display_name"),
    bio_markdown: readString(row, "bio_markdown"),
    claimed_by_user_id: readNullableString(row, "claimed_by_user_id"),
    is_claimable: readNumber(row, "is_claimable") === 1 ? 1 : 0,
    link_visibility:
      readString(row, "link_visibility") === "strictly_isolated"
        ? "strictly_isolated"
        : "public_grouped",
    allow_robots_index: readNumber(row, "allow_robots_index") === 1 ? 1 : 0,
    askbox_enabled: readNumber(row, "askbox_enabled") === 1 ? 1 : 0,
    askbox_allow_anonymous: readNumber(row, "askbox_allow_anonymous") === 1 ? 1 : 0,
    inbox_rss_token_hash: readNullableString(row, "inbox_rss_token_hash"),
    created_at: readString(row, "created_at"),
  };
}

function toWorkRow(row: RowRecord): WorkRow {
  return {
    id: readString(row, "id"),
    slug: readString(row, "slug"),
    title: readString(row, "title"),
    subtitle_hook: readString(row, "subtitle_hook"),
    motif_tag: readString(row, "motif_tag"),
    folio_listed: readNumber(row, "folio_listed") === 1 ? 1 : 0,
    folio_status:
      row["folio_status"] === "serializing" || row["folio_status"] === "wip"
        ? row["folio_status"]
        : "completed",
    structure_mode:
      readString(row, "structure_mode") === "multi_chapter" ? "multi_chapter" : "single",
    toc_json: readString(row, "toc_json"),
    content_html: readString(row, "content_html"),
    content_doc_json: readNullableString(row, "content_doc_json"),
    sidenotes_json: readString(row, "sidenotes_json"),
    word_count: readNumber(row, "word_count"),
    layout_preset: readString(row, "layout_preset") as WorkRow["layout_preset"],
    typography_config_json: readString(row, "typography_config_json"),
    raw_custom_css: readString(row, "raw_custom_css"),
    compiled_scoped_css: readString(row, "compiled_scoped_css"),
    color_scheme_policy: readString(row, "color_scheme_policy") as WorkRow["color_scheme_policy"],
    bgm_meta_json: readNullableString(row, "bgm_meta_json"),
    attachment_keys_json: readString(row, "attachment_keys_json"),
    lore_universe_id: readNullableString(row, "lore_universe_id"),
    visibility: readString(row, "visibility") as WorkRow["visibility"],
    allow_robots_index: readNumber(row, "allow_robots_index") === 1 ? 1 : 0,
    needs_search_reindex: readNumber(row, "needs_search_reindex") === 1 ? 1 : 0,
    version: readNumber(row, "version"),
    initial_published_at: readNullableString(row, "initial_published_at"),
    content_updated_at: readNullableString(row, "content_updated_at"),
    created_at: readString(row, "created_at"),
  };
}

function toWorkAuthorRow(row: RowRecord): WorkAuthorRow {
  return {
    id: readString(row, "id"),
    work_id: readString(row, "work_id"),
    author_id: readString(row, "author_id"),
    sort_order: readNumber(row, "sort_order"),
    role: readString(row, "role") === "coauthor" ? "coauthor" : "owner",
    coauthor_postscript_md: readString(row, "coauthor_postscript_md"),
    stage_alias_code: readNullableString(row, "stage_alias_code"),
    is_revealed: readNumber(row, "is_revealed") === 1 ? 1 : 0,
  };
}

function toAuthorJoinRow(row: RowRecord): AuthorRow {
  return {
    ...toAuthorRow(row),
    id: readString(row, "author_row_id"),
    slug: readString(row, "author_slug"),
    display_name: readString(row, "author_display_name"),
  };
}

function dateLabel(value: string | null): string | null {
  return value === null || value.length < 10 ? null : value.slice(0, 10);
}

function plainText(html: string): string {
  return html
    .replace(/<[^>]*>/gu, " ")
    .replace(/&nbsp;/gu, " ")
    .replace(/&lt;/gu, "<")
    .replace(/&gt;/gu, ">")
    .replace(/&quot;/gu, '"')
    .replace(/&#39;/gu, "'")
    .replace(/&amp;/gu, "&")
    .replace(/\s+/gu, " ")
    .trim();
}

function excerptOf(html: string, max: number): string {
  const text = plainText(html);
  return text.length <= max ? text : text.slice(0, max);
}

function parseTagList(raw: string): string[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const tags: string[] = [];
  for (const value of parsed) {
    if (typeof value !== "string") continue;
    const tag = value.trim();
    if (tag.length === 0 || tag.length > MARK_TAG_MAX) continue;
    tags.push(tag);
    if (tags.length >= MARK_TAG_COUNT) break;
  }
  return tags;
}

function placeholders(count: number): string {
  return Array.from({ length: count }, () => "?").join(", ");
}

async function hiddenCreditWorkIds(
  executor: Executor,
  workIds: readonly string[],
): Promise<Set<string>> {
  const hidden = new Set<string>();
  if (workIds.length === 0) return hidden;
  const result = await executor.execute({
    sql: `SELECT work_id,
                 COUNT(*) AS credit_count,
                 SUM(CASE WHEN is_revealed = 0 THEN 1 ELSE 0 END) AS hidden_count
            FROM work_authors
           WHERE work_id IN (${placeholders(workIds.length)})
           GROUP BY work_id`,
    args: [...workIds],
  });
  for (const row of result.rows) {
    const record: RowRecord = row;
    if (readNumber(record, "hidden_count") > 0 || readNumber(record, "credit_count") === 0) {
      hidden.add(readString(record, "work_id"));
    }
  }
  return hidden;
}

interface ProfileWorkEvent {
  eventSlug: string;
  eventTitle: string;
  editionNumber: number | null;
  roundCode: string | null;
  trackVariant: TrackVariant;
  trackName: string | null;
}

/**
 * Loads the public `/authors/[slug]` payload. Returns `null` for an unknown slug.
 * Never selects `claimed_by_user_id` for output: the column is read only to decide
 * whether `public_grouped` sibling links are allowed.
 */
/**
 * Projects a batch of `works` rows into the public work-index DTOs used by
 * both unclaimed archives and account homepages. Bylines
 * come from the real attribution rows; a work whose credits cannot be
 * publicized (unrevealed credit, bad slug) is dropped, never half-serialized.
 */
export async function projectProfileWorks(
  client: LibsqlClient,
  works: readonly WorkRow[],
): Promise<WorkIndexItemDto[]> {
  const workIds = works.map((work) => work.id);
  const creditRows =
    workIds.length === 0
      ? { rows: [] as const }
      : await client.execute({
          sql: `SELECT wa.*, a.id AS author_row_id,
                       a.slug AS author_slug, a.display_name AS author_display_name,
                       a.link_visibility, a.claimed_by_user_id AS claimed_by_user_id
                  FROM work_authors wa
                  JOIN authors a ON a.id = wa.author_id
                 WHERE wa.work_id IN (${placeholders(workIds.length)})
                 ORDER BY wa.work_id ASC, wa.sort_order ASC, wa.id ASC`,
          args: [...workIds],
        });
  const creditsByWork = new Map<string, { credit: WorkAuthorRow; author: AuthorRow }[]>();
  for (const row of creditRows.rows) {
    const record: RowRecord = row;
    const credit = toWorkAuthorRow(record);
    const entries = creditsByWork.get(credit.work_id) ?? [];
    entries.push({ credit, author: toAuthorJoinRow(record) });
    creditsByWork.set(credit.work_id, entries);
  }

  const eventRows =
    workIds.length === 0
      ? { rows: [] as const }
      : await client.execute({
          sql: `SELECT work_id, event_slug, event_title, edition_number, round_code, track_variant, track_name
                  FROM (
                    SELECT es.work_id AS work_id,
                           e.slug AS event_slug,
                           e.title AS event_title,
                           e.edition_number AS edition_number,
                           e.round_code AS round_code,
                           t.track_variant AS track_variant,
                           t.name AS track_name,
                           ROW_NUMBER() OVER (
                             PARTITION BY es.work_id
                             ORDER BY CASE
                               -- Display attribution prefers the competitive volume:
                               -- the main round first, then its edition companions
                               -- (friendship 友谊赛 / off-site 外场), and only then
                               -- the loose specials. Mirrors
                               -- isEditionCompanionEvent in ../events/queries.ts.
                               WHEN e.category = 'powlshaw_main' THEN 0
                               WHEN e.slug LIKE '%-friendship'
                                 OR e.title LIKE '%友谊赛%'
                                 OR e.title LIKE '%外场%' THEN 1
                               ELSE 2
                             END ASC,
                             e.created_at DESC, e.id DESC
                           ) AS row_number
                      FROM event_submissions es
                      JOIN events e ON e.id = es.event_id
                      LEFT JOIN event_tracks t ON t.id = es.track_id
                     WHERE e.taken_down_at IS NULL AND es.advancement_status <> 'withdrawn' AND es.work_id IN (${placeholders(workIds.length)})
                  )
                 WHERE row_number = 1`,
          args: [...workIds],
        });
  const eventsByWork = new Map<string, ProfileWorkEvent>();
  for (const row of eventRows.rows) {
    const record: RowRecord = row;
    const trackVariant = readString(record, "track_variant");
    eventsByWork.set(readString(record, "work_id"), {
      eventSlug: readString(record, "event_slug"),
      eventTitle: readString(record, "event_title"),
      editionNumber: readNullableNumber(record, "edition_number"),
      roundCode: readNullableString(record, "round_code"),
      trackVariant: isTrackVariant(trackVariant) ? trackVariant : "special",
      trackName: readNullableString(record, "track_name"),
    });
  }

  const bylinePens = new Set<string>();
  for (const credits of creditsByWork.values()) {
    for (const entry of credits) bylinePens.add(entry.author.slug);
  }
  const penLinks = await loadPenProfileSlugs(client, bylinePens);

  const profileWorks: WorkIndexItemDto[] = [];
  for (const work of works) {
    const credits = creditsByWork.get(work.id) ?? [];
    const bylines: PublicWorkBylinesDto | null = toPublicWorkBylinesDto(work, credits);
    if (bylines === null) continue;
    const linkedBylines: PublicWorkBylinesDto =
      bylines.kind === "signed"
        ? { kind: "signed", authors: withProfileLinks(bylines.authors, penLinks) }
        : bylines;
    const event = eventsByWork.get(work.id);
    const entry = toWorkIndexListEntryDto({
      indexLabel: String(profileWorks.length + 1).padStart(2, "0"),
      work,
      bylines: linkedBylines,
      trackVariant: event?.trackVariant ?? "literary",
      trackName: event?.trackName ?? null,
      publishedDateLabel: dateLabel(work.initial_published_at),
      eventBadge:
        event === undefined
          ? null
          : {
              slug: event.eventSlug,
              title: event.eventTitle,
              editionNumber: event.editionNumber,
              roundCode: event.roundCode,
            },
      reviewsHref: event === undefined ? null : `/reviews/${event.eventSlug}`,
      tags: work.motif_tag.length > 0 ? [work.motif_tag] : [],
    });
    if (entry !== null && "slug" in entry) profileWorks.push(entry);
  }

  return profileWorks;
}

/**
 * Full `works` rows for the account's displayable set: published, credited to
 * one of the account's claimed pens through a revealed byline, and free of
 * unrevealed credits. `submitted_sealed`, `draft` and `members_only` never
 * qualify, and a same-name pen that nobody claimed is never matched.
 *
 * `workIds` narrows the batch to an explicit owner selection (`[]` = nothing).
 * Both the owner checklist and the curated public homepage read through this
 * predicate, so the two can never disagree.
 */
export async function loadAccountWorkRows(
  client: Pick<LibsqlClient, "execute">,
  accountId: string,
  workIds: readonly string[] | null = null,
  penIds: readonly string[] | null = null,
): Promise<WorkRow[]> {
  if (workIds !== null && workIds.length === 0) return [];
  if (penIds !== null && penIds.length === 0) return [];
  const filter = workIds === null ? "" : `AND w.id IN (${placeholders(workIds.length)})`;
  const penFilter = penIds === null ? "" : `AND a.id IN (${placeholders(penIds.length)})`;
  const rows = await client.execute({
    sql: `SELECT ${PROFILE_WORK_COLUMNS}
            FROM works w
           WHERE w.visibility = 'published'
             AND EXISTS (
               SELECT 1 FROM work_authors wa
                JOIN authors a ON a.id = wa.author_id
                WHERE wa.work_id = w.id
                  AND wa.is_revealed = 1
                  AND a.claimed_by_user_id = ?
                  ${penFilter}
             )
             AND NOT EXISTS (
               SELECT 1 FROM work_authors wa2
                WHERE wa2.work_id = w.id AND wa2.is_revealed <> 1
             )
             ${filter}
           ORDER BY (w.initial_published_at IS NULL) ASC,
                    w.initial_published_at DESC,
                    w.created_at DESC,
                    w.id DESC`,
    args: [accountId, ...(penIds ?? []), ...(workIds ?? [])],
  });
  return rows.rows
    .map((row): WorkRow => toWorkRow(row as RowRecord))
    .filter((work) => work.slug.length > 0 && !ULID_SLUG.test(work.slug));
}

export interface AccountHome extends AuthorProfileViewDto {
  readonly signature: string;
  readonly folios: AuthorProfileViewDto["works"];
  readonly unclaimed: boolean;
  readonly redirectTo?: string;
  readonly askboxItems: ReadonlyArray<
    AuthorProfileViewDto["askboxItems"][number] & { publicProfile?: PublicAccountBadgeDto }
  >;
}

/** Resolve account addresses first. Historical pen addresses point to the same account. */
export async function loadAuthorProfile(
  client: LibsqlClient,
  slug: string,
): Promise<AccountHome | null> {
  const userCols = `u.id, u.public_profile_slug, u.profile_nickname, u.profile_signature, u.profile_avatar_key,
    u.profile_bio_markdown, u.profile_hidden_author_ids_json, u.profile_hidden_work_ids_json,
    u.askbox_author_id, u.askbox_enabled, u.askbox_anonymous`;
  const directUser = await client.execute({
    sql: `SELECT ${userCols}
            FROM users u
           WHERE u.public_profile_slug = ?
             AND u.status = 'active'
             AND u.is_active = 1
           LIMIT 1`,
    args: [slug],
  });
  let user = directUser.rows[0];
  if (!user) {
    const byPen = await client.execute({
      sql: `SELECT ${userCols}
              FROM authors a
              JOIN users u ON u.id = a.claimed_by_user_id
             WHERE a.slug = ?
               AND u.status = 'active'
               AND u.is_active = 1
               AND u.public_profile_slug IS NOT NULL
             LIMIT 1`,
      args: [slug],
    });
    user = byPen.rows[0];
  }
  if (!user) {
    const byMergedSlug = await client.execute({
      sql: `SELECT ${userCols}
              FROM users u
             WHERE u.status = 'active'
               AND u.is_active = 1
               AND u.public_profile_slug IS NOT NULL
               AND json_valid(u.profile_merged_slugs_json) = 1
               AND EXISTS (
                 SELECT 1 FROM json_each(u.profile_merged_slugs_json) WHERE value = ?
               )
             LIMIT 1`,
      args: [slug],
    });
    user = byMergedSlug.rows[0];
  }
  if (!user) {
    const row = (
      await client.execute({
        sql: "SELECT * FROM authors WHERE slug=? AND claimed_by_user_id IS NULL",
        args: [slug],
      })
    ).rows[0];
    if (!row) return null;
    const pen = toAuthorRow(row);
    const rows = await client.execute({
      sql: `SELECT ${PROFILE_WORK_COLUMNS} FROM works w JOIN work_authors wa ON wa.work_id=w.id
  WHERE wa.author_id=? AND w.visibility='published' AND wa.is_revealed=1 AND NOT EXISTS
  (SELECT 1 FROM work_authors other WHERE other.work_id=w.id AND other.is_revealed<>1)
  ORDER BY w.initial_published_at DESC,w.id`,
      args: [pen.id],
    });
    const works = await projectProfileWorks(
      client,
      rows.rows.map(toWorkRow).filter((w) => w.slug && !ULID_SLUG.test(w.slug)),
    );
    return {
      author: { ...toPublicAuthorDto(pen), askboxEnabled: false, askboxAllowAnonymous: false },
      unclaimed: true,
      works,
      relatedAuthors: [],
      signature: "",
      folios: [],
      readingEssays: [],
      readingMarks: [],
      askboxItems: [],
      reviews: [],
    };
  }
  const ownerId = readString(user, "id");
  const accountSlug = readString(user, "public_profile_slug");
  const nickname = readString(user, "profile_nickname");
  const hiddenPens = hiddenIds(user["profile_hidden_author_ids_json"]);
  const hiddenWorks = hiddenIds(user["profile_hidden_work_ids_json"]);
  const penRows = await client.execute({
    sql: "SELECT * FROM authors WHERE claimed_by_user_id=? ORDER BY created_at,id",
    args: [ownerId],
  });
  const pens = penRows.rows.map(toAuthorRow);
  const visible = pens.filter((a) => hiddenPens && !hiddenPens.has(a.id));
  const relatedAuthors = visible.map((p) => ({ slug: p.slug, displayName: p.display_name }));
  const scopeAuthorIds = pens.map((a) => a.id);
  const authorIdSql = scopeAuthorIds.length ? placeholders(scopeAuthorIds.length) : "NULL";
  const visiblePenIds = visible.map((a) => a.id);
  const visiblePenIdSql = visiblePenIds.length ? placeholders(visiblePenIds.length) : "NULL";
  const works = (await loadAccountWorkRows(client, ownerId, null, visiblePenIds)).filter(
    (w) => hiddenWorks && !hiddenWorks.has(w.id),
  );
  const hiddenPenSlugs = new Set(pens.filter((p) => hiddenPens?.has(p.id)).map((p) => p.slug));
  const profileWorks = (await projectProfileWorks(client, works)).map((w) =>
    w.bylines.kind === "signed"
      ? {
          ...w,
          bylines: {
            kind: "signed" as const,
            authors: w.bylines.authors.filter((p) => !hiddenPenSlugs.has(p.slug)),
          },
        }
      : w,
  );
  const folioSlugs = new Set(works.filter((w) => w.folio_listed === 1).map((w) => w.slug));
  const folios = profileWorks.filter((w) => folioSlugs.has(w.slug));

  // D22/D48/D80: exclude hidden pens from bound reviews, and never expose reviews of
  // unpublished, sealed, or members-only works on the public author profile.
  const reviewRows = await client.execute({
    sql: `SELECT CASE WHEN r.as_self=1 THEN ? ELSE r.judge_display_name END AS judge_display_name,
                 CASE WHEN r.submission_id IS NULL OR w.visibility = 'published'
                   THEN r.body_html ELSE '' END AS body_html,
                 r.created_at AS created_at,
                 e.slug AS event_slug,
                 e.title AS event_title,
                 t.track_variant AS track_variant,
                 CASE WHEN w.visibility = 'published' THEN w.title END AS work_title,
                 CASE WHEN w.visibility = 'published' THEN w.slug END AS work_slug,
                 w.slug AS review_work_slug
            FROM reviews r
            LEFT JOIN event_judges j ON j.id = r.judge_id AND j.event_id = r.event_id
            JOIN events e ON e.id = r.event_id
            JOIN event_tracks t ON t.id = r.track_id
            LEFT JOIN event_submissions s ON s.id = r.submission_id
            LEFT JOIN works w ON w.id = s.work_id
           WHERE ((r.as_self=1 AND r.reviewer_user_id=?) OR (r.as_self=0 AND j.author_id IN (${visiblePenIdSql})))
             AND e.taken_down_at IS NULL AND (s.id IS NULL OR s.advancement_status<>'withdrawn')
             AND r.deleted_at IS NULL
             AND (r.submission_id IS NULL OR w.visibility IN ('published', 'submitted_sealed'))
           ORDER BY r.created_at DESC, r.id DESC
           LIMIT ?`,
    args: [nickname, ownerId, ...visiblePenIds, PROFILE_REVIEW_CAP],
  });
  const reviews: Array<AuthorProfileViewDto["reviews"][number]> = [];
  for (const row of reviewRows.rows) {
    const record: RowRecord = row;
    const trackVariant = readString(record, "track_variant");
    const workSlug = readNullableString(record, "work_slug");
    const publishedWorkSlug = workSlug !== null && workSlug.length > 0 && !ULID_SLUG.test(workSlug);
    const createdAt = readString(record, "created_at");
    reviews.push({
      eventSlug: readString(record, "event_slug"),
      eventTitle: readString(record, "event_title"),
      trackVariant: isTrackVariant(trackVariant) ? trackVariant : "special",
      workTitle: publishedWorkSlug ? readString(record, "work_title") : "",
      workSlug: publishedWorkSlug ? workSlug : null,
      judgeDisplayName: readString(record, "judge_display_name"),
      excerptText: excerptOf(readString(record, "body_html"), REVIEW_EXCERPT_MAX),
      publishedYear: createdAt.slice(0, 4),
    });
  }

  // Tag registration must not depend on the projection filters: a review of a
  // members_only work (or a review later un-hidden) still needs the work tag so
  // a publish/withdraw/reveal invalidates this cached profile.
  const reviewDeps = await client.execute({
    sql: `SELECT DISTINCT w.slug AS slug
            FROM reviews review
            LEFT JOIN event_judges judge ON judge.id = review.judge_id
            JOIN event_submissions submission ON submission.id = review.submission_id
            JOIN works w ON w.id = submission.work_id
           WHERE ((review.as_self = 1 AND review.reviewer_user_id = ?) OR judge.author_id IN (${authorIdSql}))
             AND review.deleted_at IS NULL`,
    args: [ownerId, ...scopeAuthorIds],
  });

  const markRows = await client.execute({
    sql: `SELECT m.target_type AS target_type,
                 m.read_status AS read_status,
                 m.tags_json AS tags_json,
                 m.short_memo AS short_memo,
                 m.updated_at AS updated_at,
                 w.id AS work_id,
                 w.slug AS work_slug,
                 w.title AS work_title,
                 w.visibility AS work_visibility,
                 b.slug AS book_slug,
                 b.title AS book_title,
                 b.status AS book_status
            FROM work_marks m
            LEFT JOIN works w ON m.target_type = 'work' AND w.id = m.target_id
            LEFT JOIN reading_books b ON m.target_type = 'reading_book' AND b.id = m.target_id
           WHERE m.user_id=? AND b.deleted_at IS NULL
             AND m.is_public = 1
           ORDER BY m.updated_at DESC, m.id DESC`,
    args: [ownerId],
  });
  const markWorkIds: string[] = [];
  for (const row of markRows.rows) {
    const record: RowRecord = row;
    if (readString(record, "target_type") === "work") {
      markWorkIds.push(readString(record, "work_id"));
    }
  }
  const hiddenMarkWorkIds = await hiddenCreditWorkIds(client, markWorkIds);
  const readingMarks: Array<AuthorProfileViewDto["readingMarks"][number]> = [];
  for (const row of markRows.rows) {
    const record: RowRecord = row;
    const targetType = readString(record, "target_type");
    const readStatus = readString(record, "read_status");
    if (targetType !== "work" && targetType !== "reading_book") continue;
    if (readStatus !== "wish" && readStatus !== "reading" && readStatus !== "done") continue;
    let targetSlug = "";
    let targetTitle = "";
    if (targetType === "work") {
      const workId = readString(record, "work_id");
      const slug = readString(record, "work_slug");
      if (readString(record, "work_visibility") !== "published") continue;
      if (slug.length === 0 || ULID_SLUG.test(slug)) continue;
      if (hiddenMarkWorkIds.has(workId)) continue;
      targetSlug = slug;
      targetTitle = readString(record, "work_title");
    } else if (targetType === "reading_book") {
      const status = readString(record, "book_status");
      if (status.length === 0 || status === "taken_down") continue;
      targetSlug = readString(record, "book_slug");
      targetTitle = readString(record, "book_title");
      if (targetSlug.length === 0) continue;
    } else {
      continue;
    }
    const memo = readString(record, "short_memo");
    readingMarks.push({
      targetType,
      slug: targetSlug,
      title: targetTitle,
      readStatus,
      tags: parseTagList(readString(record, "tags_json")),
      shortMemo: memo.length <= MARK_MEMO_MAX ? memo : memo.slice(0, MARK_MEMO_MAX),
      updatedDateLabel: readString(record, "updated_at").slice(0, 10),
    });
  }

  const essayRows = await client.execute({
    sql: `SELECT e.id AS id,
                 e.title AS title,
                 e.has_spoiler_warning AS has_spoiler_warning,
                 e.max_spoiler_chapter_index AS max_spoiler_chapter_index,
                 e.likes_count AS likes_count,
                 e.created_at AS created_at,
                 b.slug AS book_slug,
                 b.title AS book_title
            FROM reading_essays e
            JOIN reading_books b ON b.id = e.book_id
           WHERE e.author_id IN (${visiblePenIds.length ? placeholders(visiblePenIds.length) : "NULL"})
             AND e.visibility = 'public'
             AND b.status <> 'taken_down' AND b.deleted_at IS NULL
           ORDER BY e.created_at DESC, e.id DESC`,
    args: visiblePenIds,
  });
  const readingEssays: AuthorProfileViewDto["readingEssays"] = essayRows.rows.map((row) => {
    const record: RowRecord = row;
    return {
      bookSlug: readString(record, "book_slug"),
      bookTitle: readString(record, "book_title"),
      essayRef: readString(record, "id"),
      title: readString(record, "title"),
      hasSpoilerWarning: readNumber(record, "has_spoiler_warning") === 1,
      maxSpoilerChapterIndex: readNullableNumber(record, "max_spoiler_chapter_index"),
      likesCount: readNumber(record, "likes_count"),
      publishedDateLabel: readString(record, "created_at").slice(0, 10),
    };
  });

  const askboxRecipientSql = `(i.recipient_user_id=? OR (i.group_ref IS NULL AND i.recipient_user_id IS NULL AND (
    i.target_author_id IN (${visiblePenIdSql}) OR (
      i.scope_type = 'event_talk' AND i.target_author_id IS NULL AND EXISTS (
        SELECT 1 FROM work_authors wa
         WHERE wa.work_id = i.target_work_id AND wa.author_id IN (${visiblePenIdSql})
      )
    )
  ) AND NOT EXISTS (
    SELECT 1 FROM askbox_mutes m
     WHERE m.author_id IN (${authorIdSql}) AND m.muted_user_id = i.sender_user_id
  )))`;
  const askboxArgs = [ownerId, ...visiblePenIds, ...visiblePenIds, ...scopeAuthorIds];
  const askboxRows = await client.execute({
    sql: `SELECT i.*,
                 w.id AS work_id,
                 w.slug AS work_slug,
                 w.visibility AS work_visibility
            FROM askbox_items i
            LEFT JOIN works w ON w.id = i.target_work_id
           WHERE ${askboxRecipientSql}
             AND ${published(false)}
           ORDER BY COALESCE(i.answered_at, i.created_at) DESC, i.id DESC`,
    args: askboxArgs,
  });
  const askboxWorkIds: string[] = [];
  for (const row of askboxRows.rows) {
    const record: RowRecord = row;
    if (readNullableString(record, "target_work_id") !== null) {
      askboxWorkIds.push(readString(record, "work_id"));
    }
  }
  const hiddenAskboxWorkIds = await hiddenCreditWorkIds(client, askboxWorkIds);
  const badges = await loadAskboxBadges(client, askboxRows.rows);
  const askboxItems: Array<AccountHome["askboxItems"][number]> = [];
  for (const row of askboxRows.rows) {
    const record: RowRecord = row;
    const targetWorkId = readNullableString(record, "target_work_id");
    let work: { visibility: WorkRow["visibility"]; isRevealed: boolean } | null = null;
    if (targetWorkId !== null) {
      const workId = readString(record, "work_id");
      const visibility = readString(record, "work_visibility") as WorkRow["visibility"];
      const slug = readString(record, "work_slug");
      if (visibility !== "published" || slug.length === 0 || ULID_SLUG.test(slug)) continue;
      if (hiddenAskboxWorkIds.has(workId)) continue;
      work = { visibility, isRevealed: true };
    }
    const dto = toAskboxItemDto(record as unknown as AskboxItemRow, work, "guest");
    if (dto !== null) {
      const badge = badges.get(readString(record, "id"));
      askboxItems.push(
        badge
          ? {
              ...dto,
              publicProfile: badge,
              senderDisplayName: record["sender_author_id"]
                ? dto.senderDisplayName
                : badge.nickname,
            }
          : dto,
      );
    }
  }

  const askboxDeps = await client.execute({
    sql: `SELECT DISTINCT w.slug AS slug
            FROM askbox_items i
             JOIN works w ON w.id = i.target_work_id
            WHERE ${askboxRecipientSql}`,
    args: askboxArgs,
  });

  await registerProfileWorkTags([
    ...works.map((work) => work.slug),
    ...reviewDeps.rows.map((row) => readString(row as RowRecord, "slug")),
    ...reviewRows.rows.map((row) => readNullableString(row as RowRecord, "review_work_slug") ?? ""),
    ...markRows.rows
      .filter((row) => readString(row as RowRecord, "target_type") === "work")
      .map((row) => readString(row as RowRecord, "work_slug")),
    ...askboxDeps.rows.map((row) => readString(row as RowRecord, "slug")),
    ...askboxRows.rows.map((row) => readString(row as RowRecord, "work_slug")),
  ]);

  return {
    author: {
      slug: accountSlug,
      displayName: nickname,
      avatarUrl: publicAvatarUrl(accountSlug, readString(user, "profile_avatar_key")),
      bioMarkdown: readString(user, "profile_bio_markdown"),
      allowRobotsIndex: false,
      askboxEnabled: user["askbox_enabled"] === 1,
      askboxAllowAnonymous: user["askbox_enabled"] === 1 && user["askbox_anonymous"] === 1,
    },
    signature: readString(user, "profile_signature"),
    folios,
    unclaimed: false,
    ...(slug !== accountSlug ? { redirectTo: `/authors/${encodeURIComponent(accountSlug)}` } : {}),
    relatedAuthors,
    works: profileWorks,
    reviews,
    readingMarks,
    readingEssays,
    askboxItems,
  };
}

export type AuthorOwnershipCheck =
  | { readonly isOwner: true; readonly drawerHref: string; readonly authorSlug: string }
  | { readonly isOwner: false; readonly drawerHref: null; readonly authorSlug: string };

/**
 * Private ownership check (`03 §3.2`, `03 §6`). Callers must authenticate first;
 * this reads two small rows and never loads the profile payload.
 */
export async function loadAuthorOwnership(
  client: LibsqlClient,
  actor: { id: string },
  slug: string,
): Promise<AuthorOwnershipCheck | null> {
  const result = await client.execute({
    sql: `SELECT public_profile_slug AS slug,id AS claimed_by_user_id FROM users WHERE public_profile_slug=? AND status='active' AND is_active=1
 UNION ALL SELECT slug,claimed_by_user_id FROM authors WHERE slug=? LIMIT 1`,
    args: [slug, slug],
  });
  const row = result.rows[0];
  if (!row) return null;
  const record: RowRecord = row;
  const authorSlug = readString(record, "slug");
  if (readNullableString(record, "claimed_by_user_id") !== actor.id) {
    return { isOwner: false, drawerHref: null, authorSlug };
  }
  return {
    isOwner: true,
    drawerHref: "/desk/drawer",
    authorSlug,
  };
}
