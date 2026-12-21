/**
 * 04 §3.2 / §4 R5 / 05 §4 R4 — deterministic prev/next navigation for
 * `/works/[slug]` plus the "随机漫游" entry.
 *
 * ## Blind-review ordering rule (D48 / D71 / D75)
 *
 * An event is in its *blind phase* when the audience must not learn anything
 * that correlates with submission time: during review, during an explicitly
 * stage-anonymous event before talk, or during a legacy at-deadline blind
 * window. A stage-anonymous event stays blind until the actual reveal.
 *
 * During the blind phase the adjacent works of the same event volume are
 * ordered by `SHA256(event_id + ":" + work_id)` ascending (ties by `work_id`).
 * Timestamps, `event_submissions.sort_order` and every other insertion-order
 * column are deliberately ignored: a prev/next pair otherwise leaks which
 * submission came first and lets a reviewer correlate two sealed works.
 *
 * This module is also the leaf home of the read-only row readers shared by
 * `reading.ts`, `backlinks.ts` and `preview.ts`. It imports none of them, so the
 * dependency graph stays acyclic.
 */
import { createHash } from "node:crypto";

import {
  toPublicWorkBylinesDto,
  type CommentRow,
  type EventRow,
  type PublicWorkBylinesDto,
  type SalonPostRow,
  type WorkAdjacentLinkDto,
  type WorkChapterRow,
  type WorkMarkRow,
  type WorkRow,
} from "@powlshaw/contracts";

import type { SessionActor } from "../auth/session.ts";
import type { LibsqlClient } from "../db/index.ts";
import { readEventVisibility } from "../events/visibility.ts";
import { loadWorkCreditsByWorkIds } from "./credits.ts";
import { isPublicWorkSlug } from "./ids.ts";

type RowRecord = Record<string, unknown>;

/** The minimal authenticated shape accepted by the public reading surface. */
export type WorksViewer = Pick<SessionActor, "id" | "status">;

/**
 * A suspended / deactivated actor never counts as a member. `authenticateRequest`
 * already refuses to return such an actor, but the loaders are also called from
 * server components and tests, so the gate is repeated here.
 */
export function isActiveViewer(viewer: WorksViewer | null): viewer is WorksViewer {
  return viewer !== null && viewer.status === "active";
}

export function readString(row: RowRecord, key: string): string {
  const value = row[key];
  return typeof value === "string" ? value : "";
}

export function readNullableString(row: RowRecord, key: string): string | null {
  const value = row[key];
  return typeof value === "string" ? value : null;
}

export function readNumber(row: RowRecord, key: string): number {
  const value = row[key];
  return typeof value === "number" ? value : Number(value ?? 0) || 0;
}

export function readNullableNumber(row: RowRecord, key: string): number | null {
  const value = row[key];
  return typeof value === "number" ? value : null;
}

export function toWorkRow(row: RowRecord): WorkRow {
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

export function toChapterRow(row: RowRecord): WorkChapterRow {
  return {
    id: readString(row, "id"),
    work_id: readString(row, "work_id"),
    slug: readString(row, "slug"),
    title: readString(row, "title"),
    sort_order: readNumber(row, "sort_order"),
    content_html: readString(row, "content_html"),
    content_doc_json: readNullableString(row, "content_doc_json"),
    sidenotes_json: readString(row, "sidenotes_json"),
    word_count: readNumber(row, "word_count"),
    version: readNumber(row, "version"),
    visibility: readString(row, "visibility") as WorkChapterRow["visibility"],
    created_at: readString(row, "created_at"),
    updated_at: readString(row, "updated_at"),
  };
}

export function toCommentRow(row: RowRecord): CommentRow {
  return {
    id: readString(row, "id"),
    work_id: readString(row, "work_id"),
    user_id: readNullableString(row, "user_id"),
    author_id: readNullableString(row, "author_id"),
    display_name: readString(row, "display_name"),
    is_work_author_anon: readNumber(row, "is_work_author_anon") === 1 ? 1 : 0,
    parent_comment_id: readNullableString(row, "parent_comment_id"),
    content_html: readString(row, "content_html"),
    has_heimu_spoiler: readNumber(row, "has_heimu_spoiler") === 1 ? 1 : 0,
    deleted_at: readNullableString(row, "deleted_at"),
    created_at: readString(row, "created_at"),
  };
}

export function toWorkMarkRow(row: RowRecord): WorkMarkRow {
  return {
    id: readString(row, "id"),
    user_id: readString(row, "user_id"),
    author_id: readNullableString(row, "author_id"),
    target_type: readString(row, "target_type") as WorkMarkRow["target_type"],
    target_id: readString(row, "target_id"),
    liked: readNumber(row, "liked") === 1 ? 1 : 0,
    read_status: readNullableString(row, "read_status") as WorkMarkRow["read_status"],
    tags_json: readString(row, "tags_json"),
    short_memo: readString(row, "short_memo"),
    is_public: readNumber(row, "is_public") === 1 ? 1 : 0,
    updated_at: readString(row, "updated_at"),
  };
}

export function toEventRow(row: RowRecord): EventRow {
  return {
    id: readString(row, "id"),
    parent_event_id: readNullableString(row, "parent_event_id"),
    slug: readString(row, "slug"),
    title: readString(row, "title"),
    category: readString(row, "category") as EventRow["category"],
    edition_number: readNullableNumber(row, "edition_number"),
    round_code: readNullableString(row, "round_code"),
    status: readString(row, "status") as EventRow["status"],
    version: readNumber(row, "version"),
    cron_notified_flags: readNumber(row, "cron_notified_flags"),
    blind_release_mode:
      readString(row, "blind_release_mode") === "at_deadline" ? "at_deadline" : "immediate",
    require_submission_audit: readNumber(row, "require_submission_audit") === 1 ? 1 : 0,
    enable_pass_ticket: readNumber(row, "enable_pass_ticket") === 1 ? 1 : 0,
    capabilities_config_json: readString(row, "capabilities_config_json"),
    intake_open: readNullableNumber(row, "intake_open") as 0 | 1 | null,
    review_open: readNullableNumber(row, "review_open") as 0 | 1 | null,
    taken_down_at: readNullableString(row, "taken_down_at"),
    taken_down_reason: readNullableString(row, "taken_down_reason"),
    active_rule_snapshot_id: readNullableString(row, "active_rule_snapshot_id"),
    manifesto_markdown: readString(row, "manifesto_markdown"),
    errata_log_json: readString(row, "errata_log_json"),
    writing_deadline_at: readNullableString(row, "writing_deadline_at"),
    review_deadline_at: readNullableString(row, "review_deadline_at"),
    emblem_asset_key: readNullableString(row, "emblem_asset_key") as EventRow["emblem_asset_key"],
    accent_key: readNullableString(row, "accent_key") as EventRow["accent_key"],
    cover_numeral: readNullableString(row, "cover_numeral"),
    sort_order: readNumber(row, "sort_order"),
    created_at: readString(row, "created_at"),
  };
}

export function toSalonPostRow(row: RowRecord): SalonPostRow {
  return {
    id: readString(row, "id"),
    user_id: readString(row, "user_id"),
    author_id: readNullableString(row, "author_id"),
    display_name: readString(row, "display_name"),
    prefix_tag: readNullableString(row, "prefix_tag") as SalonPostRow["prefix_tag"],
    channel: readString(row, "channel") === "threads" ? "threads" : "notes",
    referenced_work_ids_json: readString(row, "referenced_work_ids_json"),
    collection_notes_json: readString(row, "collection_notes_json") || "{}",
    proposal_status: readNullableString(row, "proposal_status") as SalonPostRow["proposal_status"],
    title: readNullableString(row, "title"),
    body_markdown: readString(row, "body_markdown"),
    body_html: readString(row, "body_html"),
    source_work_id: readNullableString(row, "source_work_id"),
    source_ref_json: readNullableString(row, "source_ref_json"),
    visibility: readString(row, "visibility") === "members_only" ? "members_only" : "public",
    is_pinned: readNumber(row, "is_pinned") === 1 ? 1 : 0,
    is_collapsed: readNumber(row, "is_collapsed") === 1 ? 1 : 0,
    collapsed_reason: readNullableString(row, "collapsed_reason"),
    replies_count: readNumber(row, "replies_count"),
    deleted_at: readNullableString(row, "deleted_at"),
    updated_at: readString(row, "updated_at"),
    last_activity_at: readString(row, "last_activity_at"),
    created_at: readString(row, "created_at"),
  };
}

export function sha256Hex(input: string): string {
  return createHash("sha256").update(input).digest("hex");
}

/** `YYYY-MM-DD` taken from a stored ISO timestamp without locale formatting. */
export function isoDay(value: string | null): string | null {
  return value !== null && value.length >= 10 ? value.slice(0, 10) : null;
}

/** HTML → single-line plain text; the sanitizer already ran, this only strips tags. */
export function plainText(html: string): string {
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

/**
 * Projection clone used only *after* the audience gate has already accepted the
 * viewer. The shared `toPublic*` projectors hard-gate on
 * `visibility === "published"`, while a `members_only` work is legitimately
 * readable by a signed-in member. Returning a clone with the gate satisfied
 * keeps every other projector rule (reveal state, consistency checks) intact.
 */
export function asPublished(work: WorkRow): WorkRow {
  return work.visibility === "published" ? work : { ...work, visibility: "published" };
}

export const UNKNOWN_STAGE_ALIAS = "匿名";

export function safeBylines(
  work: WorkRow,
  credits: Parameters<typeof toPublicWorkBylinesDto>[1],
): PublicWorkBylinesDto {
  return (
    toPublicWorkBylinesDto(asPublished(work), credits) ?? {
      kind: "anonymous",
      stageAliasCode: UNKNOWN_STAGE_ALIAS,
    }
  );
}

export function bylineLabel(bylines: PublicWorkBylinesDto): string {
  if (bylines.kind === "anonymous") return bylines.stageAliasCode;
  const names = bylines.authors
    .map((author) => author.displayName.trim())
    .filter((name) => name.length > 0);
  // Unclaimed historical pen names are omitted from the public byline. Keep
  // that surface genuinely blank rather than substituting a placeholder.
  return names.join("、");
}

export function audienceCanSee(work: WorkRow, viewer: WorksViewer | null): boolean {
  if (work.visibility === "published") return true;
  return work.visibility === "members_only" && isActiveViewer(viewer);
}

export async function loadWorkBySlug(client: LibsqlClient, slug: string): Promise<WorkRow | null> {
  const result = await client.execute({
    sql: "SELECT * FROM works WHERE slug = ? LIMIT 1",
    args: [slug],
  });
  const row = result.rows[0];
  return row ? toWorkRow(row) : null;
}

function loadPrimaryEvent(client: LibsqlClient, workId: string): Promise<EventRow | null> {
  return client
    .execute({
      sql: `SELECT e.*
              FROM event_submissions es
              JOIN events e ON e.id = es.event_id
             WHERE es.work_id = ? AND e.taken_down_at IS NULL AND es.advancement_status <> 'withdrawn'
           ORDER BY e.created_at DESC, e.id DESC
             LIMIT 1`,
      args: [workId],
    })
    .then((result) => {
      const row = result.rows[0];
      return row ? toEventRow(row) : null;
    });
}

/**
 * The blind-phase predicate documented at the top of this file. `nowIso` is an
 * explicit parameter so callers/tests can pin the reveal point.
 */
export function isBlindEvent(
  event: Pick<
    EventRow,
    "status" | "blind_release_mode" | "review_deadline_at" | "capabilities_config_json"
  >,
  nowIso: string,
): boolean {
  if (event.status === "talk" || event.status === "archived") return false;
  return (
    event.status === "review" ||
    readEventVisibility(event.capabilities_config_json).visibilityMode === "stage_anonymous" ||
    (event.blind_release_mode === "at_deadline" &&
      (event.review_deadline_at === null ||
        Date.parse(nowIso) < Date.parse(event.review_deadline_at)))
  );
}

/** `SHA256(event_id + ":" + work_id)` — the only permitted blind-phase key. */
export function blindOrderKey(eventId: string, workId: string): string {
  return sha256Hex(`${eventId}:${workId}`);
}

function orderBlind(works: readonly WorkRow[], eventId: string): WorkRow[] {
  return [...works].sort((left, right) => {
    const leftKey = blindOrderKey(eventId, left.id);
    const rightKey = blindOrderKey(eventId, right.id);
    if (leftKey !== rightKey) return leftKey < rightKey ? -1 : 1;
    if (left.id === right.id) return 0;
    return left.id < right.id ? -1 : 1;
  });
}

function orderBySlug(works: readonly WorkRow[]): WorkRow[] {
  return [...works].sort((left, right) => {
    if (left.slug !== right.slug) return left.slug < right.slug ? -1 : 1;
    if (left.id === right.id) return 0;
    return left.id < right.id ? -1 : 1;
  });
}

async function loadEventWorks(
  client: LibsqlClient,
  eventId: string,
  viewer: WorksViewer | null,
): Promise<WorkRow[]> {
  const result = await client.execute({
    // Only the neighbour candidate's identity and link fields are read below
    // (`id`/`slug` for ordering, `title`/`visibility` for the link + byline
    // projector). Selecting `w.*` used to pull every submission's full
    // `content_html` into memory for a prev/next pair.
    sql: `SELECT w.id, w.slug, w.title, w.visibility
            FROM event_submissions es
            JOIN works w ON w.id = es.work_id
           WHERE es.event_id = ? AND es.advancement_status <> 'withdrawn'`,
    args: [eventId],
  });
  return result.rows
    .map(toWorkRow)
    .filter((work) => isPublicWorkSlug(work.slug) && audienceCanSee(work, viewer));
}

async function loadAdjacentAudienceNeighbor(
  client: LibsqlClient,
  slug: string,
  direction: "prev" | "next",
  viewer: WorksViewer | null,
): Promise<WorkRow | undefined> {
  const visClause = isActiveViewer(viewer)
    ? "visibility IN ('published', 'members_only')"
    : "visibility = 'published'";
  const cmp = direction === "prev" ? "<" : ">";
  const dir = direction === "prev" ? "DESC" : "ASC";
  // Usually returns on the very first probe; loops only if adjacent slugs are ULID-like.
  let cursor = slug;
  const pageSize = 10;
  for (;;) {
    const result = await client.execute({
      sql: `SELECT id, slug, title, visibility
              FROM works
             WHERE ${visClause} AND slug ${cmp} ?
             ORDER BY slug ${dir}
             LIMIT ?`,
      args: [cursor, pageSize],
    });
    if (result.rows.length === 0) return undefined;
    for (const raw of result.rows) {
      const candidate = toWorkRow(raw);
      if (isPublicWorkSlug(candidate.slug)) return candidate;
      cursor = candidate.slug;
    }
    if (result.rows.length < pageSize) return undefined;
  }
}

async function loadRandomWorkHref(client: LibsqlClient, work: WorkRow): Promise<string | null> {
  const result = await client.execute({
    sql: `SELECT w.id, w.slug
            FROM works w
           WHERE w.visibility = 'published' AND w.id <> ?
             AND EXISTS (SELECT 1 FROM work_authors wa WHERE wa.work_id = w.id)
             AND NOT EXISTS (
               SELECT 1 FROM work_authors wa WHERE wa.work_id = w.id AND wa.is_revealed <> 1
             )`,
    args: [work.id],
  });
  const pool = result.rows
    .map((row) => ({ id: readString(row, "id"), slug: readString(row, "slug") }))
    .filter((entry) => entry.id.length > 0 && isPublicWorkSlug(entry.slug));
  if (pool.length === 0) return null;
  const ranked = pool
    .map((entry) => ({ slug: entry.slug, key: sha256Hex(`${work.id}:${entry.id}`) }))
    .sort((left, right) => {
      if (left.key !== right.key) return left.key < right.key ? -1 : 1;
      return left.slug < right.slug ? -1 : 1;
    });
  const picked = ranked[0];
  return picked ? `/works/${picked.slug}` : null;
}

export interface ComputeAdjacentOptions {
  readonly work: WorkRow;
  readonly viewerMember: WorksViewer | null;
  /** Test/SSR pin for the reveal point; defaults to the wall clock. */
  readonly now?: string;
}

/**
 * Prev/next links inside the work's event volume (blind phase: SHA-256 order),
 * or inside the global published catalogue when the work was never submitted.
 * A work that is not in the audience-visible list yields `null` links, so a
 * sealed or restricted neighbour is never echoed.
 */
export async function computeAdjacentNavigation(
  client: LibsqlClient,
  options: ComputeAdjacentOptions,
): Promise<{
  readonly prevWork: WorkAdjacentLinkDto | null;
  readonly nextWork: WorkAdjacentLinkDto | null;
  readonly randomWorkHref: string | null;
}> {
  const { work, viewerMember } = options;
  const nowIso = options.now ?? new Date().toISOString();
  const event = await loadPrimaryEvent(client, work.id);
  let previous: WorkRow | undefined;
  let next: WorkRow | undefined;
  if (event !== null) {
    const candidates = await loadEventWorks(client, event.id, viewerMember);
    const ordered = isBlindEvent(event, nowIso)
      ? orderBlind(candidates, event.id)
      : orderBySlug(candidates);
    const index = ordered.findIndex((candidate) => candidate.id === work.id);
    previous = index > 0 ? ordered[index - 1] : undefined;
    next = index >= 0 ? ordered[index + 1] : undefined;
  } else if (audienceCanSee(work, viewerMember) && isPublicWorkSlug(work.slug)) {
    [previous, next] = await Promise.all([
      loadAdjacentAudienceNeighbor(client, work.slug, "prev", viewerMember),
      loadAdjacentAudienceNeighbor(client, work.slug, "next", viewerMember),
    ]);
  }

  const neighborhood = [previous, next].filter(
    (candidate): candidate is WorkRow => candidate !== undefined,
  );
  const credits = await loadWorkCreditsByWorkIds(
    client,
    neighborhood.map((candidate) => candidate.id),
  );
  const toLink = (candidate: WorkRow): WorkAdjacentLinkDto => ({
    slug: candidate.slug,
    title: candidate.title,
    bylineLabel: bylineLabel(safeBylines(candidate, credits.get(candidate.id) ?? [])),
    href: `/works/${candidate.slug}`,
  });

  return {
    prevWork: previous ? toLink(previous) : null,
    nextWork: next ? toLink(next) : null,
    randomWorkHref: await loadRandomWorkHref(client, work),
  };
}
