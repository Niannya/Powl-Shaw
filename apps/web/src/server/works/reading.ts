/**
 * 04 §3.2 / §6 — read-only work reading view for `/works/[slug]`.
 *
 * The loader is deliberately audience-first: an unauthorized slug returns
 * `null` before any projection runs, so a draft / sealed / members-only work
 * never leaks even its title, byline or CSS through this module. For
 * `members_only` works the audience gate accepts a signed-in member and the
 * shared projectors are then called with a gate-satisfied clone (see
 * `asPublished` in `adjacent.ts`); every other projector rule (reveal state,
 * credit consistency, mark visibility) still applies.
 *
 * D75: `rawCustomCssSource` follows the shared public gate: the work is
 * published, every credit is revealed (signed byline), and the author explicitly
 * set `typography_config_json.shareCustomCssSource === true`. Every reader of
 * such a work may open the read-only source drawer; blind, unpublished,
 * unrevealed or non-opted-in works always get `null`.
 */
import {
  toPublicCommentDto,
  toPublicCustomCssSource,
  toPublicWorkChapterDto,
  toPublicWorkDto,
  toPublicWorkMarkDto,
  toPublicWorkReadingDto,
  workTypographyConfigSchema,
  type PublicAuthorLinkDto,
  type PublicWorkBylinesDto,
  type PublicWorkMarkDto,
  type PublicWorkReadingDto,
  type WorkChapterRow,
  type WorkCommentReplyDto,
  type WorkCommentThreadDto,
  type WorkReadingViewDto,
  type WorkRow,
  type WorkTocItemDto,
  type WorkTypographyConfigDto,
} from "@powlshaw/contracts";

import { sanitizeCompiledCss } from "../../lib/server/workskin-sandbox.ts";
import { loadPublicBadgesForRows, type PublicAccountBadge } from "../auth/public-badges.ts";
import { loadPenProfileSlugs, withProfileLinks } from "../auth/profile-links.ts";
import type { LibsqlClient } from "../db/index.ts";
import { loadWorkCredits, loadAuthorsByIds, type WorkCredit } from "./credits.ts";
import { isPublicWorkSlug, isUlidLike } from "./ids.ts";
import { computeBacklinks } from "./backlinks.ts";
import {
  asPublished,
  audienceCanSee,
  bylineLabel,
  computeAdjacentNavigation,
  isActiveViewer,
  isoDay,
  loadWorkBySlug,
  plainText,
  readNumber,
  readString,
  safeBylines,
  sha256Hex,
  toChapterRow,
  toCommentRow,
  toWorkMarkRow,
  type WorksViewer,
} from "./adjacent.ts";

const TOP_LEVEL_COMMENT_CAP = 100;
const REPLY_CAP_PER_FLOOR = 50;
const RECENT_MEMO_CAP = 3;
const RECENT_MEMO_SCAN = 12;
const TOP_TAG_CAP = 8;
const MARK_MEMO_MAX = 140;
const ATTACHMENT_CAP = 20;

const IMAGE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "webp", "gif", "avif", "svg"]);
const MIME_BY_EXTENSION: Readonly<Record<string, string>> = {
  pdf: "application/pdf",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  avif: "image/avif",
  svg: "image/svg+xml",
  txt: "text/plain",
  md: "text/markdown",
  epub: "application/epub+zip",
  zip: "application/zip",
};

export interface LoadWorkReadingViewOptions {
  readonly slug: string;
  readonly viewer: WorksViewer | null;
  /** Requested chapter slug; unknown/hidden chapters fall back to the first visible one. */
  readonly chapterSlug?: string;
}

function readTypography(raw: string): WorkTypographyConfigDto {
  try {
    const parsed: unknown = JSON.parse(raw.length > 0 ? raw : "{}");
    return workTypographyConfigSchema.parse(parsed);
  } catch {
    return workTypographyConfigSchema.parse({});
  }
}

function dottedDay(value: string | null): string | null {
  const day = isoDay(value);
  return day === null ? null : day.replaceAll("-", "·");
}

/** `'YY/MM/DD UPDATE` review stamp; `null` until the content changes after publish. */
function updatedStampLabel(work: WorkRow): string | null {
  const publishedAt = work.initial_published_at;
  const updatedAt = work.content_updated_at;
  if (publishedAt === null || updatedAt === null || updatedAt <= publishedAt) return null;
  const day = isoDay(updatedAt);
  if (day === null) return null;
  return `${day.slice(2, 4)}/${day.slice(5, 7)}/${day.slice(8, 10)} UPDATE`;
}

/** Only the basename is public; the R2 key prefix is never echoed. */
function attachmentFileName(key: string): string {
  const trimmed = key.trim();
  const separator = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  const name = (separator >= 0 ? trimmed.slice(separator + 1) : trimmed).replace(
    /[\u0000-\u001f\u007f]/gu,
    "",
  );
  return name.trim();
}

function readAttachmentKeys(raw: string): string[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  return parsed.filter((value): value is string => typeof value === "string" && value.length > 0);
}

function projectAttachments(raw: string): readonly {
  fileName: string;
  kind: "pdf" | "gallery_image" | "attachment";
  mimeType: string;
  pageCount: number | null;
}[] {
  const seen = new Set<string>();
  const attachments: {
    fileName: string;
    kind: "pdf" | "gallery_image" | "attachment";
    mimeType: string;
    pageCount: number | null;
  }[] = [];
  for (const key of readAttachmentKeys(raw)) {
    const fileName = attachmentFileName(key);
    if (fileName.length === 0 || fileName.length > 160 || fileName.includes("..")) continue;
    if (seen.has(fileName)) continue;
    seen.add(fileName);
    const dot = fileName.lastIndexOf(".");
    const extension = dot >= 0 ? fileName.slice(dot + 1).toLowerCase() : "";
    const kind =
      extension === "pdf"
        ? "pdf"
        : IMAGE_EXTENSIONS.has(extension)
          ? "gallery_image"
          : "attachment";
    attachments.push({
      fileName,
      kind,
      mimeType: MIME_BY_EXTENSION[extension] ?? "application/octet-stream",
      pageCount: null,
    });
    if (attachments.length >= ATTACHMENT_CAP) break;
  }
  return attachments;
}

async function loadChapters(client: LibsqlClient, workId: string): Promise<WorkChapterRow[]> {
  const result = await client.execute({
    sql: `SELECT *
            FROM work_chapters
           WHERE work_id = ?
           ORDER BY sort_order ASC, slug ASC`,
    args: [workId],
  });
  return result.rows.map(toChapterRow);
}

function chapterVisibleTo(chapter: WorkChapterRow, viewer: WorksViewer | null): boolean {
  if (chapter.visibility === "published") return true;
  return chapter.visibility === "members_only" && isActiveViewer(viewer);
}

interface ChapterSelection {
  readonly toc: readonly WorkTocItemDto[];
  readonly currentChapter: WorkReadingViewDto["currentChapter"];
  /** The selected chapter row, retained so the reading body can be projected. */
  readonly currentChapterRow: WorkChapterRow | null;
}

function selectChapters(
  chapters: readonly WorkChapterRow[],
  requestedSlug: string | undefined,
  viewer: WorksViewer | null,
): ChapterSelection {
  const visible = chapters
    .filter((chapter) => chapterVisibleTo(chapter, viewer))
    .sort((left, right) => {
      if (left.sort_order !== right.sort_order) return left.sort_order - right.sort_order;
      return left.slug < right.slug ? -1 : 1;
    });
  const toc: WorkTocItemDto[] = visible.map((chapter) => ({
    id: `toc-${chapter.slug}`,
    chapterSlug: chapter.slug,
    title: chapter.title,
    level: 1,
    wordCount: chapter.word_count,
  }));
  const requested =
    requestedSlug === undefined
      ? undefined
      : visible.find((chapter) => chapter.slug === requestedSlug);
  const current = requested ?? visible[0];
  if (current === undefined) return { toc, currentChapter: null, currentChapterRow: null };
  const index = visible.indexOf(current);
  const previous = index > 0 ? visible[index - 1] : undefined;
  const next = index >= 0 ? visible[index + 1] : undefined;
  return {
    toc,
    currentChapter: {
      slug: current.slug,
      title: current.title,
      prevChapterSlug: previous?.slug ?? null,
      nextChapterSlug: next?.slug ?? null,
    },
    currentChapterRow: current,
  };
}

async function loadToc(
  client: LibsqlClient,
  work: WorkRow,
  requestedSlug: string | undefined,
  viewer: WorksViewer | null,
): Promise<ChapterSelection> {
  if (work.structure_mode !== "multi_chapter") {
    return { toc: [], currentChapter: null, currentChapterRow: null };
  }
  const chapters = await loadChapters(client, work.id);
  return selectChapters(chapters, requestedSlug, viewer);
}

interface MarkSummary {
  readonly likesCount: number;
  readonly wishCount: number;
  readonly readingCount: number;
  readonly doneCount: number;
  readonly topTags: readonly { tag: string; count: number }[];
  readonly recentMemos: readonly { author: PublicAuthorLinkDto; mark: PublicWorkMarkDto }[];
}

function countTags(rawTags: readonly string[]): ReadonlyMap<string, number> {
  const counts = new Map<string, number>();
  for (const raw of rawTags) {
    const tag = raw.trim();
    if (tag.length === 0 || tag.length > 24) continue;
    counts.set(tag, (counts.get(tag) ?? 0) + 1);
  }
  return counts;
}

async function loadMarkSummary(
  client: LibsqlClient,
  work: WorkRow,
  publicWork: WorkRow,
  credits: readonly WorkCredit[],
): Promise<MarkSummary> {
  const countsResult = await client.execute({
    sql: `SELECT
            SUM(CASE WHEN liked = 1 THEN 1 ELSE 0 END) AS likes_count,
            SUM(CASE WHEN read_status = 'wish' THEN 1 ELSE 0 END) AS wish_count,
            SUM(CASE WHEN read_status = 'reading' THEN 1 ELSE 0 END) AS reading_count,
            SUM(CASE WHEN read_status = 'done' THEN 1 ELSE 0 END) AS done_count
          FROM work_marks
          WHERE target_type = 'work' AND target_id = ?`,
    args: [work.id],
  });
  const countsRow = countsResult.rows[0] ?? {};
  const tagsResult = await client.execute({
    sql: "SELECT tags_json FROM work_marks WHERE target_type = 'work' AND target_id = ?",
    args: [work.id],
  });
  const rawTags: string[] = [];
  for (const row of tagsResult.rows) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(readString(row, "tags_json"));
    } catch {
      continue;
    }
    if (!Array.isArray(parsed)) continue;
    for (const value of parsed) {
      if (typeof value === "string") rawTags.push(value);
    }
  }
  const counts = countTags(rawTags);
  const topTags = [...counts.entries()]
    .map(([tag, count]) => ({ tag, count }))
    .sort((left, right) => {
      if (left.count !== right.count) return right.count - left.count;
      return left.tag < right.tag ? -1 : left.tag > right.tag ? 1 : 0;
    })
    .slice(0, TOP_TAG_CAP);

  const memoResult = await client.execute({
    sql: `SELECT *
            FROM work_marks
           WHERE target_type = 'work'
             AND target_id = ?
             AND is_public = 1
             AND short_memo <> ''
           ORDER BY updated_at DESC, id DESC
           LIMIT ?`,
    args: [work.id, RECENT_MEMO_SCAN],
  });
  const memoRows = memoResult.rows.map((row) => toWorkMarkRow(row));
  const authorIds = memoRows.flatMap((row) => (row.author_id === null ? [] : [row.author_id]));
  const authors = await loadAuthorsByIds(client, authorIds);
  const authorById = new Map(authors.map((author) => [author.id, author]));
  const creditRows = credits.map((entry) => entry.credit);
  const recentMemos: { author: PublicAuthorLinkDto; mark: PublicWorkMarkDto }[] = [];
  for (const row of memoRows) {
    const author = row.author_id === null ? undefined : authorById.get(row.author_id);
    if (author === undefined) continue;
    const mark = toPublicWorkMarkDto(row, author, publicWork, creditRows);
    if (mark === null) continue;
    recentMemos.push({
      author: { slug: author.slug, displayName: author.display_name },
      mark: { ...mark, shortMemo: plainText(mark.shortMemo).slice(0, MARK_MEMO_MAX) },
    });
    if (recentMemos.length >= RECENT_MEMO_CAP) break;
  }

  return {
    likesCount: readNumber(countsRow, "likes_count"),
    wishCount: readNumber(countsRow, "wish_count"),
    readingCount: readNumber(countsRow, "reading_count"),
    doneCount: readNumber(countsRow, "done_count"),
    topTags,
    recentMemos,
  };
}

function commentRef(commentId: string): string {
  return `c-${sha256Hex(`comment:${commentId}`).slice(0, 16)}`;
}

async function loadCommentThreads(
  client: LibsqlClient,
  work: WorkRow,
  publicWork: WorkRow,
  credits: readonly WorkCredit[],
): Promise<readonly WorkCommentThreadDto[]> {
  const topResult = await client.execute({
    sql: `SELECT *
            FROM comments
           WHERE work_id = ?
             AND parent_comment_id IS NULL
           ORDER BY created_at ASC, id ASC
           LIMIT ?`,
    args: [work.id, TOP_LEVEL_COMMENT_CAP],
  });
  const topRows = topResult.rows.map((row) => toCommentRow(row));
  if (topRows.length === 0) return [];

  const replyResult = await client.execute({
    sql: `SELECT *
            FROM comments
           WHERE work_id = ?
             AND parent_comment_id IS NOT NULL
           ORDER BY created_at ASC, id ASC`,
    args: [work.id],
  });
  const allReplyRows = replyResult.rows.map((row) => toCommentRow(row));
  const repliesByParent = new Map<string, ReturnType<typeof toCommentRow>[]>();
  for (const reply of allReplyRows) {
    const parent = reply.parent_comment_id;
    if (parent === null) continue;
    const bucket = repliesByParent.get(parent);
    if (bucket) bucket.push(reply);
    else repliesByParent.set(parent, [reply]);
  }

  const creditRows = credits.map((entry) => entry.credit);
  const visibleCommentRows = [...topRows, ...allReplyRows].filter((row) => row.deleted_at === null);
  const badges = await loadPublicBadgesForRows(
    client,
    visibleCommentRows.map((row) => ({
      key: row.id,
      userId: row.user_id,
      authorId: row.author_id,
      anonymous: row.is_work_author_anon === 1,
    })),
  );
  const selfIds = new Set(
    visibleCommentRows.filter((row) => row.author_id === null).map((row) => row.id),
  );
  const withBadge = <T extends { kind: string }>(
    entry: T,
    commentId: string,
  ): T & { publicProfile?: PublicAccountBadge } => {
    if (entry.kind !== "comment") return entry;
    const badge = badges.get(commentId);
    return badge === undefined
      ? entry
      : {
          ...entry,
          ...(selfIds.has(commentId) ? { displayName: badge.nickname } : {}),
          publicProfile: badge,
        };
  };

  const buildReplies = (
    parentId: string,
    parentDisplayName: string | null,
    budget: { remaining: number },
    visited: Set<string>,
  ): WorkCommentReplyDto[] => {
    const result: WorkCommentReplyDto[] = [];
    for (const child of repliesByParent.get(parentId) ?? []) {
      if (budget.remaining <= 0) break;
      if (visited.has(child.id)) continue;
      visited.add(child.id);
      const projected = toPublicCommentDto(child, publicWork, creditRows);
      if (projected === null) continue;
      const entry = projected.kind === "comment" ? withBadge(projected, child.id) : projected;
      const childDisplayName = entry.kind === "comment" ? entry.displayName : null;
      if (entry.kind === "comment") {
        budget.remaining -= 1;
      }
      const nested = buildReplies(child.id, childDisplayName, budget, visited);
      // Drop soft-deleted leaf replies that no longer anchor surviving descendants.
      if (entry.kind === "removed" && nested.length === 0) continue;
      if (entry.kind === "removed") {
        budget.remaining -= 1;
      }
      result.push({
        commentRef: commentRef(child.id),
        parentCommentRef: commentRef(parentId),
        ...(parentDisplayName !== null ? { replyToDisplayName: parentDisplayName } : {}),
        entry,
        dateLabel: isoDay(child.created_at),
        replies: nested,
      });
    }
    return result;
  };

  return topRows.map((row, index) => {
    const projected = toPublicCommentDto(row, publicWork, creditRows);
    const entry =
      projected === null ? ({ kind: "removed" as const } as const) : withBadge(projected, row.id);
    const topDisplayName = entry.kind === "comment" ? entry.displayName : null;
    const replies = buildReplies(
      row.id,
      topDisplayName,
      { remaining: REPLY_CAP_PER_FLOOR },
      new Set([row.id]),
    );
    return {
      floorNumber: index + 1,
      commentRef: commentRef(row.id),
      entry,
      dateLabel: isoDay(row.created_at),
      replies,
    };
  });
}

/**
 * Load the public reading view. Returns `null` for every audience it must not
 * serve (draft, pending review, sealed, members-only to a guest, ULID or
 * malformed slug, unknown slug) with zero distinguishing metadata.
 */
export async function loadWorkReadingView(
  client: LibsqlClient,
  options: LoadWorkReadingViewOptions,
): Promise<WorkReadingViewDto | null> {
  const { slug, viewer } = options;
  if (slug.length === 0 || isUlidLike(slug) || !isPublicWorkSlug(slug)) return null;
  const work = await loadWorkBySlug(client, slug);
  if (work === null) return null;
  if (!audienceCanSee(work, viewer)) return null;

  const publicWork = asPublished(work);
  const workDto = toPublicWorkDto(publicWork);
  if (workDto === null) return null;

  const credits = await loadWorkCredits(client, work.id);
  // D77: a signed byline links to the account homepage only when the pen is an
  // explicitly public pen of an active, published account. Otherwise the plain
  // pen name stands — no inferred identity, no dead link.
  const rawBylines: PublicWorkBylinesDto = safeBylines(work, credits);
  const bylines: PublicWorkBylinesDto =
    rawBylines.kind === "signed"
      ? {
          kind: "signed",
          authors: withProfileLinks(
            rawBylines.authors,
            await loadPenProfileSlugs(
              client,
              rawBylines.authors.map((author) => author.slug),
            ),
          ),
        }
      : rawBylines;
  const typography = readTypography(work.typography_config_json);
  // D75: the shared gate already requires `published` + revealed signed
  // bylines + the author's explicit opt-in; every reader of a revealed work may
  // therefore open the read-only source drawer.
  const rawCustomCssSource = toPublicCustomCssSource(work, bylines);
  const chapter = await loadToc(client, work, options.chapterSlug, viewer);
  const [backlinks, adjacentNavigation, markSummary, comments] = await Promise.all([
    computeBacklinks(client, { work, viewerMember: viewer }),
    computeAdjacentNavigation(client, { work, viewerMember: viewer }),
    loadMarkSummary(client, work, publicWork, credits),
    loadCommentThreads(client, work, publicWork, credits),
  ]);
  const workReading: PublicWorkReadingDto = toPublicWorkReadingDto(publicWork) ?? {
    contentHtml: "",
    sidenotes: [],
    bgm: null,
  };
  // A multi-chapter work reads the selected chapter, not the work-level preface.
  // The audience gate has already accepted the viewer, so a members-only chapter
  // is projected through a gate-satisfied clone (the shared projector otherwise
  // hard-gates on `visibility === "published"`).
  const selected = chapter.currentChapterRow;
  let reading = workReading;
  if (selected !== null) {
    const gateSatisfied: WorkChapterRow =
      selected.visibility === "published" ? selected : { ...selected, visibility: "published" };
    const chapterDto = toPublicWorkChapterDto(publicWork, gateSatisfied);
    if (chapterDto !== null) {
      reading = {
        contentHtml: chapterDto.contentHtml,
        sidenotes: chapterDto.sidenotes,
        bgm: workReading.bgm,
      };
    }
  }

  return {
    work: workDto,
    colorSchemePolicy: work.color_scheme_policy,
    // Legacy rows may still embed authored comments or violate the current CSS
    // policy; revalidate the compiled artifact against this work's identity.
    compiledScopedCss: work.compiled_scoped_css
      ? sanitizeCompiledCss(work.compiled_scoped_css, {
          workId: work.id,
          workSlug: work.slug,
        })
      : "",
    rawCustomCssSource,
    typography,
    bylines,
    publishedDateLabel: bylines.kind === "signed" ? dottedDay(work.initial_published_at) : null,
    updatedStampLabel: bylines.kind === "signed" ? updatedStampLabel(work) : null,
    toc: chapter.toc,
    currentChapter: chapter.currentChapter,
    reading,
    attachments: projectAttachments(work.attachment_keys_json),
    backlinks,
    adjacentNavigation,
    markSummary,
    comments,
  };
}

/** Shared by callers that need the byline label without loading the full view. */
export function workBylineLabel(bylines: PublicWorkBylinesDto): string {
  return bylineLabel(bylines);
}
