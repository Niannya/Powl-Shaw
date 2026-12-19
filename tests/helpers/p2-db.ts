/**
 * P2 shared in-memory database fixtures.
 *
 * Every P2 Flash test opens a fresh `:memory:` libSQL database, applies the
 * real migrations, and seeds rows through these helpers. No network, no shared
 * state between test files (vitest runs with `pool: forks`).
 */
import { randomUUID } from "node:crypto";
import type { LibsqlClient } from "../../packages/db/src/client";
import { createMemoryDatabase, type DatabaseHandle } from "../../packages/db/src/client";
import { migrate } from "../../packages/db/src/migrate";

export const P2_NOW = "2026-12-01T00:00:00.000Z";

export function isoAt(offsetMs = 0): string {
  return new Date(Date.parse(P2_NOW) + offsetMs).toISOString();
}

export async function createP2Database(): Promise<DatabaseHandle> {
  const handle = await createMemoryDatabase();
  await migrate(handle.client);
  return handle;
}

export interface SeedUserInput {
  id?: string;
  username?: string;
  passwordHash?: string;
  role?: "member" | "curator" | "admin";
  status?: "active" | "suspended" | "deactivated";
  requirePreReview?: 0 | 1;
  resetTokenHash?: string | null;
  resetExpiresAt?: string | null;
  inboxRssTokenHash?: string | null;
  isActive?: 0 | 1;
  profileNickname?: string;
  createdAt?: string;
}

export async function seedUser(client: LibsqlClient, input: SeedUserInput = {}): Promise<string> {
  const id = input.id ?? randomUUID();
  const hasNickname = typeof input.profileNickname === "string";
  await client.execute({
    sql: hasNickname
      ? `INSERT INTO users
            (id, username, password_hash, role, status, require_pre_review, reset_token_hash,
             reset_expires_at, inbox_rss_token_hash, is_active, profile_nickname, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      : `INSERT INTO users
            (id, username, password_hash, role, status, require_pre_review, reset_token_hash,
             reset_expires_at, inbox_rss_token_hash, is_active, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    args: hasNickname
      ? [
          id,
          input.username ?? `user-${id.slice(0, 8)}`,
          input.passwordHash ?? "scrypt-placeholder",
          input.role ?? "member",
          input.status ?? "active",
          input.requirePreReview ?? 0,
          input.resetTokenHash ?? null,
          input.resetExpiresAt ?? null,
          input.inboxRssTokenHash ?? null,
          input.isActive ?? 1,
          input.profileNickname!,
          input.createdAt ?? P2_NOW,
        ]
      : [
          id,
          input.username ?? `user-${id.slice(0, 8)}`,
          input.passwordHash ?? "scrypt-placeholder",
          input.role ?? "member",
          input.status ?? "active",
          input.requirePreReview ?? 0,
          input.resetTokenHash ?? null,
          input.resetExpiresAt ?? null,
          input.inboxRssTokenHash ?? null,
          input.isActive ?? 1,
          input.createdAt ?? P2_NOW,
        ],
  });
  return id;
}

export interface SeedAuthorInput {
  id?: string;
  slug?: string;
  displayName?: string;
  bioMarkdown?: string;
  claimedByUserId?: string | null;
  isClaimable?: 0 | 1;
  linkVisibility?: "public_grouped" | "strictly_isolated";
  allowRobotsIndex?: 0 | 1;
  askboxEnabled?: 0 | 1;
  askboxAllowAnonymous?: 0 | 1;
  inboxRssTokenHash?: string | null;
  createdAt?: string;
}

export async function seedAuthor(
  client: LibsqlClient,
  input: SeedAuthorInput = {},
): Promise<string> {
  const id = input.id ?? randomUUID();
  const slug = input.slug ?? `author-${id.slice(0, 8)}`;
  await client.execute({
    sql: `INSERT INTO authors
            (id, slug, display_name, bio_markdown, claimed_by_user_id, is_claimable,
             link_visibility, allow_robots_index, askbox_enabled, askbox_allow_anonymous,
             inbox_rss_token_hash, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    args: [
      id,
      slug,
      input.displayName ?? slug,
      input.bioMarkdown ?? "",
      input.claimedByUserId ?? null,
      input.isClaimable ?? 1,
      input.linkVisibility ?? "public_grouped",
      input.allowRobotsIndex ?? 0,
      input.askboxEnabled ?? 1,
      input.askboxAllowAnonymous ?? 1,
      input.inboxRssTokenHash ?? null,
      input.createdAt ?? P2_NOW,
    ],
  });
  return id;
}

export interface SeedSessionInput {
  userId: string;
  tokenHash: string;
  expiresAt?: string;
  createdAt?: string;
}

export async function seedSession(client: LibsqlClient, input: SeedSessionInput): Promise<string> {
  const id = randomUUID();
  await client.execute({
    sql: `INSERT INTO sessions (id, user_id, token_hash, expires_at, created_at)
          VALUES (?, ?, ?, ?, ?)`,
    args: [
      id,
      input.userId,
      input.tokenHash,
      input.expiresAt ?? isoAt(30 * 24 * 3600 * 1000),
      input.createdAt ?? P2_NOW,
    ],
  });
  return id;
}

export interface SeedInviteInput {
  id?: string;
  code?: string;
  createdById: string;
  batchLabel?: string;
  maxUses?: number;
  usedCount?: number;
  expiresAt?: string | null;
  createdAt?: string;
}

export async function seedInviteCode(
  client: LibsqlClient,
  input: SeedInviteInput,
): Promise<string> {
  const id = input.id ?? randomUUID();
  await client.execute({
    sql: `INSERT INTO invite_codes
            (id, code, created_by_id, batch_label, max_uses, used_count, expires_at, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    args: [
      id,
      input.code ?? `INV-${id.slice(0, 8)}`,
      input.createdById,
      input.batchLabel ?? "p2-test",
      input.maxUses ?? 1,
      input.usedCount ?? 0,
      input.expiresAt ?? null,
      input.createdAt ?? P2_NOW,
    ],
  });
  return id;
}

export interface SeedWorkInput {
  id?: string;
  slug?: string;
  title?: string;
  subtitleHook?: string;
  motifTag?: string;
  structureMode?: "single" | "multi_chapter";
  visibility?: "draft" | "pending_review" | "submitted_sealed" | "published" | "members_only";
  layoutPreset?: string;
  typographyConfigJson?: string;
  rawCustomCss?: string;
  compiledScopedCss?: string;
  contentHtml?: string;
  contentDocJson?: string | null;
  wordCount?: number;
  version?: number;
  allowRobotsIndex?: 0 | 1;
  needsSearchReindex?: 0 | 1;
  initialPublishedAt?: string | null;
  contentUpdatedAt?: string | null;
  createdAt?: string;
  colorSchemePolicy?: "follow_site" | "light_only" | "custom_only";
}

export async function seedWork(client: LibsqlClient, input: SeedWorkInput = {}): Promise<string> {
  const id = input.id ?? randomUUID();
  const slug = input.slug ?? `work-${id.slice(0, 8)}`;
  await client.execute({
    sql: `INSERT INTO works
            (id, slug, title, subtitle_hook, motif_tag, structure_mode, toc_json, content_html,
             content_doc_json, sidenotes_json, word_count, layout_preset, typography_config_json,
             raw_custom_css, compiled_scoped_css, color_scheme_policy, bgm_meta_json,
             attachment_keys_json, lore_universe_id, visibility, allow_robots_index,
             needs_search_reindex, version, initial_published_at, content_updated_at, created_at)
          VALUES (?, ?, ?, ?, ?, ?, '[]', ?, ?, '[]', ?, ?, ?, ?, ?, ?, NULL, '[]', NULL,
                  ?, ?, ?, ?, ?, ?, ?)`,
    args: [
      id,
      slug,
      input.title ?? slug,
      input.subtitleHook ?? "",
      input.motifTag ?? "",
      input.structureMode ?? "single",
      input.contentHtml ?? "<p>正文</p>",
      input.contentDocJson ?? null,
      input.wordCount ?? 2,
      input.layoutPreset ?? "classic_book",
      input.typographyConfigJson ?? "{}",
      input.rawCustomCss ?? "",
      input.compiledScopedCss ?? "",
      input.colorSchemePolicy ?? "follow_site",
      input.visibility ?? "published",
      input.allowRobotsIndex ?? 0,
      input.needsSearchReindex ?? 0,
      input.version ?? 1,
      input.initialPublishedAt ?? (input.visibility === "published" ? P2_NOW : null),
      input.contentUpdatedAt ?? null,
      input.createdAt ?? P2_NOW,
    ],
  });
  return id;
}

export interface SeedWorkAuthorInput {
  workId: string;
  authorId: string;
  sortOrder?: number;
  role?: "owner" | "coauthor";
  postscript?: string;
  stageAliasCode?: string | null;
  isRevealed?: 0 | 1;
}

export async function seedWorkAuthor(
  client: LibsqlClient,
  input: SeedWorkAuthorInput,
): Promise<string> {
  const id = randomUUID();
  await client.execute({
    sql: `INSERT INTO work_authors
            (id, work_id, author_id, sort_order, role, coauthor_postscript_md, stage_alias_code, is_revealed)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    args: [
      id,
      input.workId,
      input.authorId,
      input.sortOrder ?? 0,
      input.role ?? "owner",
      input.postscript ?? "",
      input.stageAliasCode ?? null,
      input.isRevealed ?? 1,
    ],
  });
  return id;
}

export interface SeedChapterInput {
  id?: string;
  workId: string;
  slug?: string;
  title?: string;
  sortOrder?: number;
  contentHtml?: string;
  contentDocJson?: string | null;
  wordCount?: number;
  version?: number;
  visibility?: "draft" | "published" | "members_only";
}

export async function seedChapter(client: LibsqlClient, input: SeedChapterInput): Promise<string> {
  const id = input.id ?? randomUUID();
  await client.execute({
    sql: `INSERT INTO work_chapters
            (id, work_id, slug, title, sort_order, content_html, content_doc_json,
             sidenotes_json, word_count, version, visibility, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, '[]', ?, ?, ?, ?, ?)`,
    args: [
      id,
      input.workId,
      input.slug ?? `chapter-${(input.sortOrder ?? 0) + 1}`,
      input.title ?? "第一章",
      input.sortOrder ?? 0,
      input.contentHtml ?? "<p>章正文</p>",
      input.contentDocJson ?? null,
      input.wordCount ?? 3,
      input.version ?? 1,
      input.visibility ?? "published",
      P2_NOW,
      P2_NOW,
    ],
  });
  return id;
}

export interface SeedEventInput {
  id?: string;
  slug?: string;
  title?: string;
  category?: string;
  status?: string;
  blindReleaseMode?: "immediate" | "at_deadline";
  reviewDeadlineAt?: string | null;
  createdAt?: string;
}

export async function seedEvent(client: LibsqlClient, input: SeedEventInput = {}): Promise<string> {
  const id = input.id ?? randomUUID();
  await client.execute({
    sql: `INSERT INTO events
            (id, parent_event_id, slug, title, category, status, blind_release_mode,
             review_deadline_at, created_at)
          VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?)`,
    args: [
      id,
      input.slug ?? `event-${id.slice(0, 8)}`,
      input.title ?? "正赛",
      input.category ?? "powlshaw_main",
      input.status ?? "writing",
      input.blindReleaseMode ?? "immediate",
      input.reviewDeadlineAt ?? null,
      input.createdAt ?? P2_NOW,
    ],
  });
  return id;
}

export interface SeedTrackInput {
  id?: string;
  eventId: string;
  slug?: string;
  name?: string;
  trackVariant?: string;
  isOutOfCompBucket?: 0 | 1;
  sortOrder?: number;
}

export async function seedTrack(client: LibsqlClient, input: SeedTrackInput): Promise<string> {
  const id = input.id ?? randomUUID();
  await client.execute({
    sql: `INSERT INTO event_tracks
            (id, event_id, slug, name, track_variant, is_out_of_comp_bucket, is_tea_room, sort_order)
          VALUES (?, ?, ?, ?, ?, ?, 0, ?)`,
    args: [
      id,
      input.eventId,
      input.slug ?? `track-${id.slice(0, 8)}`,
      input.name ?? "文学",
      input.trackVariant ?? "literary",
      input.isOutOfCompBucket ?? 0,
      input.sortOrder ?? 0,
    ],
  });
  return id;
}

export interface SeedJudgeInput {
  id?: string;
  eventId: string;
  userId?: string | null;
  authorId?: string | null;
  alias?: string;
}

export async function seedJudge(client: LibsqlClient, input: SeedJudgeInput): Promise<string> {
  const id = input.id ?? randomUUID();
  await client.execute({
    sql: `INSERT INTO event_judges
            (id, event_id, user_id, author_id, judge_persona_alias, sort_order, created_at)
          VALUES (?, ?, ?, ?, ?, 0, ?)`,
    args: [
      id,
      input.eventId,
      input.userId ?? null,
      input.authorId ?? null,
      input.alias ?? "评委",
      P2_NOW,
    ],
  });
  return id;
}

export interface SeedSubmissionInput {
  id?: string;
  eventId: string;
  trackId: string;
  workId: string;
  initialSubmittedAt?: string;
  advancementStatus?: string;
  sortOrder?: number;
}

export async function seedSubmission(
  client: LibsqlClient,
  input: SeedSubmissionInput,
): Promise<string> {
  const id = input.id ?? randomUUID();
  await client.execute({
    sql: `INSERT INTO event_submissions
            (id, event_id, track_id, match_group_id, work_id, initial_submitted_at,
             advancement_status, selected_keywords_json, sort_order)
          VALUES (?, ?, ?, NULL, ?, ?, ?, '[]', ?)`,
    args: [
      id,
      input.eventId,
      input.trackId,
      input.workId,
      input.initialSubmittedAt ?? P2_NOW,
      input.advancementStatus ?? "none",
      input.sortOrder ?? 0,
    ],
  });
  return id;
}

export interface SeedReviewInput {
  id?: string;
  eventId: string;
  trackId: string;
  submissionId?: string | null;
  judgeId?: string | null;
  judgeDisplayName?: string;
  reviewerUserId?: string | null;
  bodyMarkdown?: string;
  bodyHtml?: string;
  passVote?: string | null;
  deletedAt?: string | null;
  createdAt?: string;
}

export async function seedReview(client: LibsqlClient, input: SeedReviewInput): Promise<string> {
  const id = input.id ?? randomUUID();
  await client.execute({
    sql: `INSERT INTO reviews
            (id, event_id, track_id, submission_id, judge_id, judge_display_name,
             reviewer_user_id, body_markdown, body_html, pass_vote,
             import_dedup_hash, version, deleted_at, updated_at, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 1, ?, ?, ?)`,
    args: [
      id,
      input.eventId,
      input.trackId,
      input.submissionId ?? null,
      input.judgeId ?? null,
      input.judgeDisplayName ?? "自由署名",
      input.reviewerUserId ?? null,
      input.bodyMarkdown ?? "评议",
      input.bodyHtml ?? "<p>评议</p>",
      input.passVote ?? null,
      input.deletedAt ?? null,
      input.createdAt ?? P2_NOW,
      input.createdAt ?? P2_NOW,
    ],
  });
  return id;
}

export interface SeedSalonPostInput {
  id?: string;
  userId: string;
  authorId?: string | null;
  displayName?: string;
  channel?: "notes" | "threads";
  title?: string;
  bodyMarkdown?: string;
  bodyHtml?: string;
  referencedWorkIds?: string[];
  visibility?: "public" | "members_only";
  deletedAt?: string | null;
  lastActivityAt?: string;
  createdAt?: string;
}

export async function seedSalonPost(
  client: LibsqlClient,
  input: SeedSalonPostInput,
): Promise<string> {
  const id = input.id ?? randomUUID();
  await client.execute({
    sql: `INSERT INTO salon_posts
            (id, user_id, author_id, display_name, prefix_tag, channel, referenced_work_ids_json,
             proposal_status, title, body_markdown, body_html, source_work_id, source_ref_json,
             visibility, is_pinned, is_collapsed, collapsed_reason, replies_count, deleted_at,
             updated_at, last_activity_at, created_at)
          VALUES (?, ?, ?, ?, NULL, ?, ?, NULL, ?, ?, ?, NULL, NULL, ?, 0, 0, NULL, 0, ?, ?, ?, ?)`,
    args: [
      id,
      input.userId,
      input.authorId ?? null,
      input.displayName ?? "读者",
      input.channel ?? "notes",
      JSON.stringify(input.referencedWorkIds ?? []),
      input.title ?? "回声",
      input.bodyMarkdown ?? "提及",
      input.bodyHtml ?? "<p>提及</p>",
      input.visibility ?? "public",
      input.deletedAt ?? null,
      input.lastActivityAt ?? P2_NOW,
      input.lastActivityAt ?? P2_NOW,
      input.createdAt ?? P2_NOW,
    ],
  });
  return id;
}

export interface SeedWorkMarkInput {
  id?: string;
  userId: string;
  authorId?: string | null;
  targetType?: "work" | "reading_book";
  targetId: string;
  liked?: 0 | 1;
  readStatus?: "wish" | "reading" | "done" | null;
  tags?: string[];
  shortMemo?: string;
  isPublic?: 0 | 1;
  updatedAt?: string;
}

export async function seedWorkMark(
  client: LibsqlClient,
  input: SeedWorkMarkInput,
): Promise<string> {
  const id = input.id ?? randomUUID();
  await client.execute({
    sql: `INSERT INTO work_marks
            (id, user_id, author_id, target_type, target_id, liked, read_status, tags_json,
             short_memo, is_public, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    args: [
      id,
      input.userId,
      input.authorId ?? null,
      input.targetType ?? "work",
      input.targetId,
      input.liked ?? 0,
      input.readStatus ?? null,
      JSON.stringify(input.tags ?? []),
      input.shortMemo ?? "",
      input.isPublic ?? 1,
      input.updatedAt ?? P2_NOW,
    ],
  });
  return id;
}

export interface SeedCommentInput {
  id?: string;
  workId: string;
  userId?: string | null;
  authorId?: string | null;
  displayName?: string;
  isWorkAuthorAnon?: 0 | 1;
  parentCommentId?: string | null;
  contentHtml?: string;
  hasHeimuSpoiler?: 0 | 1;
  deletedAt?: string | null;
  createdAt?: string;
}

export async function seedComment(client: LibsqlClient, input: SeedCommentInput): Promise<string> {
  const id = input.id ?? randomUUID();
  await client.execute({
    sql: `INSERT INTO comments
            (id, work_id, user_id, author_id, display_name, is_work_author_anon,
             parent_comment_id, content_html, has_heimu_spoiler, deleted_at, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    args: [
      id,
      input.workId,
      input.userId ?? null,
      input.authorId ?? null,
      input.displayName ?? "读者",
      input.isWorkAuthorAnon ?? 0,
      input.parentCommentId ?? null,
      input.contentHtml ?? "<p>评论</p>",
      input.hasHeimuSpoiler ?? 0,
      input.deletedAt ?? null,
      input.createdAt ?? P2_NOW,
    ],
  });
  return id;
}

export interface SeedReadingBookInput {
  id?: string;
  slug?: string;
  title?: string;
  bookAuthor?: string;
  status?: string;
  accessMode?: string;
  uploadedById: string;
}

export async function seedReadingBook(
  client: LibsqlClient,
  input: SeedReadingBookInput,
): Promise<string> {
  const id = input.id ?? randomUUID();
  await client.execute({
    sql: `INSERT INTO reading_books
            (id, slug, title, book_author, intro_markdown, schedule_weeks_json, status,
             access_mode, copyright_basis, copyright_note, taken_down_at, total_chapters,
             uploaded_by_id, created_at)
          VALUES (?, ?, ?, ?, '', '[]', ?, ?, 'public_domain', '', NULL, 0, ?, ?)`,
    args: [
      id,
      input.slug ?? `book-${id.slice(0, 8)}`,
      input.title ?? "共读书",
      input.bookAuthor ?? "作者",
      input.status ?? "active",
      input.accessMode ?? "open",
      input.uploadedById,
      P2_NOW,
    ],
  });
  return id;
}

export interface SeedReadingEssayInput {
  id?: string;
  bookId: string;
  authorId: string;
  title?: string;
  contentHtml?: string;
  visibility?: "public" | "members_only" | string;
  createdAt?: string;
}

export async function seedReadingEssay(
  client: LibsqlClient,
  input: SeedReadingEssayInput,
): Promise<string> {
  const id = input.id ?? randomUUID();
  await client.execute({
    sql: `INSERT INTO reading_essays
            (id, book_id, author_id, title, content_html, content_doc_json,
             has_spoiler_warning, max_spoiler_chapter_index, likes_count, visibility,
             created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, '{}', 0, NULL, 0, ?, ?, ?)`,
    args: [
      id,
      input.bookId,
      input.authorId,
      input.title ?? "读后感",
      input.contentHtml ?? "<p>读后感</p>",
      input.visibility ?? "public",
      input.createdAt ?? P2_NOW,
      input.createdAt ?? P2_NOW,
    ],
  });
  return id;
}

export interface SeedAskboxInput {
  id?: string;
  scopeType?: string;
  targetAuthorId?: string;
  targetWorkId?: string | null;
  senderUserId: string;
  questionText?: string;
  answerMarkdown?: string | null;
  answerHtml?: string | null;
  status?: string;
  answeredAt?: string | null;
  createdAt?: string;
}

export async function seedAskboxItem(
  client: LibsqlClient,
  input: SeedAskboxInput,
): Promise<string> {
  const id = input.id ?? randomUUID();
  await client.execute({
    sql: `INSERT INTO askbox_items
            (id, scope_type, target_event_id, target_author_id, target_work_id, sender_user_id,
             sender_display_name, is_anonymous, question_text, answer_markdown, answer_html,
             answered_by_id, version, status, answered_at, created_at)
          VALUES (?, ?, NULL, ?, ?, ?, NULL, 0, ?, ?, ?, NULL, 1, ?, ?, ?)`,
    args: [
      id,
      input.scopeType ?? "author",
      input.targetAuthorId ?? null,
      input.targetWorkId ?? null,
      input.senderUserId,
      input.questionText ?? "提问",
      input.answerMarkdown ?? null,
      input.answerHtml ?? null,
      input.status ?? "pending_private",
      input.answeredAt ?? null,
      input.createdAt ?? P2_NOW,
    ],
  });
  return id;
}

export interface SeedClaimInput {
  id?: string;
  userId: string;
  authorId: string;
  requestedLinkVisibility?: "public_grouped" | "strictly_isolated";
  proofNote?: string;
  status?: "pending" | "approved" | "rejected";
  reviewedById?: string | null;
  reviewedAt?: string | null;
  createdAt?: string;
}

export async function seedClaim(client: LibsqlClient, input: SeedClaimInput): Promise<string> {
  const id = input.id ?? randomUUID();
  await client.execute({
    sql: `INSERT INTO pen_name_claims
            (id, user_id, author_id, target_work_ids_json, requested_link_visibility,
             proof_note, status, reviewed_by_id, reviewed_at, created_at)
          VALUES (?, ?, ?, '[]', ?, ?, ?, ?, ?, ?)`,
    args: [
      id,
      input.userId,
      input.authorId,
      input.requestedLinkVisibility ?? "public_grouped",
      input.proofNote ?? "证明",
      input.status ?? "pending",
      input.reviewedById ?? null,
      input.reviewedAt ?? null,
      input.createdAt ?? P2_NOW,
    ],
  });
  return id;
}

export async function seedSiteSetting(
  client: LibsqlClient,
  key: string,
  value: unknown,
): Promise<void> {
  await client.execute({
    sql: `INSERT INTO site_settings (key, value_json, updated_by_id, updated_at)
          VALUES (?, ?, NULL, ?)
          ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
    args: [key, JSON.stringify(value), P2_NOW],
  });
}

export async function readSiteSetting(client: LibsqlClient, key: string): Promise<unknown> {
  const result = await client.execute({
    sql: "SELECT value_json FROM site_settings WHERE key = ? LIMIT 1",
    args: [key],
  });
  const raw = result.rows[0]?.["value_json"];
  if (typeof raw !== "string") return null;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
}

export async function countRows(
  client: LibsqlClient,
  table: string,
  where = "1 = 1",
  args: (string | number | null)[] = [],
): Promise<number> {
  const result = await client.execute({
    sql: `SELECT COUNT(*) AS count FROM ${table} WHERE ${where}`,
    args,
  });
  return Number(result.rows[0]?.["count"] ?? 0);
}

export function jsonRequest(
  url: string,
  body: unknown,
  init: { method?: string; headers?: Record<string, string> } = {},
): Request {
  return new Request(url, {
    method: init.method ?? "POST",
    headers: { "content-type": "application/json", ...init.headers },
    body: JSON.stringify(body),
  });
}
