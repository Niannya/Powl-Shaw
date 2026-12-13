"use server";

import { cookies } from "next/headers";
import {
  createReviewPostscriptInputSchema,
  toggleReviewSecondInputSchema,
  upsertReviewInputSchema,
  type ActionResult,
  type CreateReviewPostscriptInput,
  type ReviewPassVote,
  type ReviewWorkGroupDto,
  type ToggleReviewSecondInput,
  type UpsertReviewInput,
} from "@powlshaw/contracts";
import {
  loadPaginatedReviewWorkGroups,
  REVIEWS_PAGE_BATCH_SIZE,
} from "@/app/(editorial)/reviews/_data";
import { getResolvedSiteCopyCached } from "@/lib/ui/site-copy-server";
import { formatRetryAfterMessage } from "@/lib/ui/rate-limit-notice";
import {
  buildReviewWorkbook,
  type ReviewWorkbookCitation,
  type ReviewWorkbookPostscript,
  type ReviewWorkbookRecord,
} from "@/lib/server/xlsx-bridge";
import { getSessionActor, SESSION_COOKIE } from "@/server/auth/session";
import { getDatabase } from "@/server/db";
import {
  deleteReview,
  createReviewPostscript,
  toggleReviewSecond,
  upsertReview,
} from "@/server/reviews/write";

export type ReviewActionResult<T> =
  | { readonly ok: true; readonly data: T }
  | {
      readonly ok: false;
      readonly error: {
        readonly code: string;
        readonly message: string;
        readonly fieldErrors?: Readonly<Record<string, readonly string[]>>;
        readonly retryAfterSeconds?: number;
      };
    };

async function revalidateBestEffort(tags: readonly string[]): Promise<void> {
  try {
    const nextCache = await import("next/cache");
    for (const tag of tags) {
      nextCache.revalidateTag(tag, { expire: 0 });
    }
  } catch {
    // Ignore outside active request cache context
  }
}

async function resolveOptionalSession() {
  const cookieStore = await cookies();
  const rawToken = cookieStore.get(SESSION_COOKIE)?.value;
  const token = typeof rawToken === "string" && rawToken.length > 0 ? rawToken : null;
  const handle = await getDatabase();
  const actor = token ? await getSessionActor(handle.client, token) : null;
  return { actor, client: handle.client };
}

export async function submitReviewAction(input: UpsertReviewInput): Promise<
  ReviewActionResult<{
    readonly reviewId: string;
    readonly version: number;
    readonly netWordCount: number;
    readonly excerpt: string;
  }>
> {
  const siteCopy = await getResolvedSiteCopyCached();
  try {
    const { actor, client } = await resolveOptionalSession();
    if (!actor) {
      return { ok: false, error: { code: "unauthorized", message: siteCopy.errors.unauthorized } };
    }
    const parsed = upsertReviewInputSchema.safeParse(input);
    if (!parsed.success) {
      return {
        ok: false,
        error: {
          code: "invalid_input",
          message: parsed.error.issues[0]?.message ?? siteCopy.errors.unexpectedErrorDescription,
        },
      };
    }

    const outcome = await upsertReview(client, actor.id, parsed.data);
    if (!outcome.ok) {
      let message: string = siteCopy.errors.unexpectedErrorDescription;
      if (outcome.code === "rate_limited") {
        message = formatRetryAfterMessage(outcome.retryAfterSeconds);
      } else if (outcome.code === "self_vote") message = siteCopy.errors.selfPassVoteBlocked;
      else if (outcome.code === "vote_already_cast") {
        message = siteCopy.errors.duplicateReviewVoteBlocked;
      } else if (outcome.code === "version_conflict") message = siteCopy.errors.versionConflict;
      else if (outcome.code === "event_closed") {
        message = "本场活动当前不处于评议期，无法提交新评议。";
      } else if (outcome.code === "review_exists") {
        message = "你已对本篇作品提交过评议，请直接点击该条评议的「修订」更新。";
      } else if (outcome.code === "forbidden" || outcome.code === "author_not_claimed") {
        message = siteCopy.errors.unauthorized;
      }
      return {
        ok: false,
        error: {
          code: outcome.code,
          message,
          ...(outcome.retryAfterSeconds !== undefined
            ? { retryAfterSeconds: outcome.retryAfterSeconds }
            : {}),
        },
      };
    }

    await revalidateBestEffort(outcome.cacheTags);
    return {
      ok: true,
      data: {
        reviewId: outcome.reviewId,
        version: outcome.version,
        netWordCount: outcome.netWordCount,
        excerpt: outcome.excerpt,
      },
    };
  } catch {
    return {
      ok: false,
      error: { code: "server_error", message: siteCopy.errors.unexpectedErrorDescription },
    };
  }
}

export async function toggleReviewSecondAction(input: ToggleReviewSecondInput): Promise<
  ReviewActionResult<{
    readonly reviewId: string;
    readonly secondCount: number;
    readonly seconded: boolean;
  }>
> {
  const siteCopy = await getResolvedSiteCopyCached();
  try {
    const { actor, client } = await resolveOptionalSession();
    if (!actor) {
      return { ok: false, error: { code: "unauthorized", message: siteCopy.errors.unauthorized } };
    }
    const parsed = toggleReviewSecondInputSchema.safeParse(input);
    if (!parsed.success) {
      return {
        ok: false,
        error: { code: "invalid_input", message: siteCopy.errors.unexpectedErrorDescription },
      };
    }
    const outcome = await toggleReviewSecond(client, actor.id, parsed.data);
    if (!outcome.ok) {
      const message =
        outcome.code === "rate_limited"
          ? formatRetryAfterMessage(outcome.retryAfterSeconds)
          : outcome.reason === "self_second"
            ? "不能附议自己提交的评议。"
            : siteCopy.errors.unexpectedErrorDescription;
      return {
        ok: false,
        error: {
          code: outcome.code,
          message,
          ...(outcome.retryAfterSeconds !== undefined
            ? { retryAfterSeconds: outcome.retryAfterSeconds }
            : {}),
        },
      };
    }
    await revalidateBestEffort(outcome.cacheTags);
    return {
      ok: true,
      data: {
        reviewId: outcome.reviewId,
        secondCount: outcome.secondCount,
        seconded: outcome.seconded,
      },
    };
  } catch {
    return {
      ok: false,
      error: { code: "server_error", message: siteCopy.errors.unexpectedErrorDescription },
    };
  }
}

export async function createReviewPostscriptAction(
  input: CreateReviewPostscriptInput,
): Promise<ReviewActionResult<{ readonly postscriptId: string }>> {
  const siteCopy = await getResolvedSiteCopyCached();
  try {
    const { actor, client } = await resolveOptionalSession();
    if (!actor) {
      return { ok: false, error: { code: "unauthorized", message: siteCopy.errors.unauthorized } };
    }
    const parsed = createReviewPostscriptInputSchema.safeParse(input);
    if (!parsed.success) {
      return {
        ok: false,
        error: {
          code: "invalid_input",
          message: parsed.error.issues[0]?.message ?? siteCopy.errors.unexpectedErrorDescription,
        },
      };
    }
    const outcome = await createReviewPostscript(client, actor.id, parsed.data);
    if (!outcome.ok) {
      const message =
        outcome.code === "rate_limited"
          ? formatRetryAfterMessage(outcome.retryAfterSeconds)
          : outcome.code === "postscript_exists"
            ? "每条评议仅允许同一位成员追加一条单层附言。"
            : outcome.code === "forbidden"
              ? "仅作品作者本人或编务人员可追加单层附言。"
              : siteCopy.errors.unexpectedErrorDescription;
      return {
        ok: false,
        error: {
          code: outcome.code,
          message,
          ...(outcome.retryAfterSeconds !== undefined
            ? { retryAfterSeconds: outcome.retryAfterSeconds }
            : {}),
        },
      };
    }
    await revalidateBestEffort(outcome.cacheTags);
    return { ok: true, data: { postscriptId: outcome.postscriptId } };
  } catch {
    return {
      ok: false,
      error: { code: "server_error", message: siteCopy.errors.unexpectedErrorDescription },
    };
  }
}

export async function deleteReviewAction(reviewRef: string, version: number) {
  const siteCopy = await getResolvedSiteCopyCached();
  const { actor, client } = await resolveOptionalSession();
  if (!actor) return { ok: false, message: siteCopy.errors.unauthorized };
  const result = await deleteReview(client, actor.id, reviewRef, version);
  if (!result.ok)
    return {
      ok: false,
      message:
        result.status === 409
          ? siteCopy.errors.versionConflict
          : result.status === 403
            ? siteCopy.errors.forbiddenTitle
            : siteCopy.errors.unexpectedErrorDescription,
    };
  await revalidateBestEffort(result.cacheTags);
  return { ok: true, message: "" };
}

export async function loadMoreReviewGroupsAction(options: {
  readonly eventSlug: string;
  readonly trackSlug: string;
  readonly offset: number;
}): Promise<
  ActionResult<{
    readonly groups: readonly ReviewWorkGroupDto[];
    readonly totalWorks: number;
    readonly hasMore: boolean;
  }>
> {
  try {
    const { actor } = await resolveOptionalSession();
    const res = await loadPaginatedReviewWorkGroups({
      eventSlug: options.eventSlug,
      trackSlug: options.trackSlug,
      offset: Math.max(0, options.offset),
      limit: REVIEWS_PAGE_BATCH_SIZE,
      actorId: actor?.id,
    });
    return { ok: true, data: res };
  } catch {
    return {
      ok: false,
      error: {
        code: "server_error",
        message: (await getResolvedSiteCopyCached()).errors.unexpectedErrorDescription,
      },
    };
  }
}

/**
 * Reader-track `.xlsx` export (`06 §4 R2`):
 * Strictly omits `_ps_meta` and `reviewer_user_id`; guests never receive `members_only` works.
 */
export async function exportReaderWorkbookAction(
  eventSlug: string,
  trackSlug?: string,
): Promise<ActionResult<{ readonly fileName: string; readonly base64: string }>> {
  const siteCopy = await getResolvedSiteCopyCached();
  try {
    const { actor, client } = await resolveOptionalSession();
    const evRes = await client.execute({
      sql: "SELECT id, slug, title FROM events WHERE slug = ? AND taken_down_at IS NULL LIMIT 1",
      args: [eventSlug],
    });
    const ev = evRes.rows[0];
    if (!ev) {
      return { ok: false, error: { code: "not_found", message: siteCopy.errors.notFoundTitle } };
    }
    const eventId = String(ev["id"]);
    const eventTitle = String(ev["title"]);

    const visibilityFilter = actor
      ? "w.visibility IN ('published', 'members_only')"
      : "w.visibility = 'published'";
    const rowsRes = await client.execute({
      sql: `SELECT r.id, COALESCE(u.profile_nickname,r.judge_display_name) AS judge_display_name, r.body_markdown, r.pass_vote,
                   r.version, r.created_at,
                   et.slug AS track_slug, et.name AS track_name,
                   w.slug AS work_slug, w.title AS work_title,
                   (SELECT COUNT(*) FROM review_seconds rs WHERE rs.review_id = r.id) AS seconds_count
              FROM reviews r
              LEFT JOIN users u ON r.as_self=1 AND u.id=r.reviewer_user_id AND u.status='active' AND u.is_active=1
              JOIN event_tracks et ON et.id = r.track_id
              LEFT JOIN event_submissions es ON es.id = r.submission_id
              LEFT JOIN works w ON w.id = es.work_id
             WHERE r.event_id = ?
               AND r.deleted_at IS NULL
               AND (? IS NULL OR et.slug = ?)
               AND (r.submission_id IS NULL OR (
                 es.advancement_status <> 'withdrawn'
                 AND ${visibilityFilter}
                 AND NOT EXISTS (
                   SELECT 1 FROM work_authors wa WHERE wa.work_id = w.id AND wa.is_revealed <> 1
                 )
               ))
             ORDER BY et.sort_order ASC, r.created_at ASC, r.id ASC
             LIMIT 2500`,
      args: [eventId, trackSlug ?? null, trackSlug ?? null],
    });

    const reviewIds = rowsRes.rows.map((r) => String(r["id"]));
    const citByReview = new Map<string, ReviewWorkbookCitation[]>();
    const psByReview = new Map<string, ReviewWorkbookPostscript[]>();

    if (reviewIds.length > 0 && reviewIds.length <= 2500) {
      const targetVisibilityFilter = actor
        ? "tw.visibility IN ('published', 'members_only')"
        : "tw.visibility = 'published'";
      const [citRes, psRes] = await Promise.all([
        client.execute({
          sql: `SELECT c.from_review_id, c.quoted_excerpt,
                       tr.judge_display_name AS target_judge,
                       tw.title AS target_work_title
                  FROM review_citations c
                  JOIN reviews fr ON fr.id = c.from_review_id
                  JOIN reviews tr ON tr.id = c.to_review_id
                  LEFT JOIN event_submissions tes ON tes.id = tr.submission_id
                  LEFT JOIN works tw ON tw.id = tes.work_id
                 WHERE fr.event_id = ? AND fr.deleted_at IS NULL
                   AND tr.deleted_at IS NULL
                   AND (tr.submission_id IS NULL OR (
                     tes.advancement_status <> 'withdrawn'
                     AND ${targetVisibilityFilter}
                     AND NOT EXISTS (
                       SELECT 1 FROM work_authors wa WHERE wa.work_id = tw.id AND wa.is_revealed <> 1
                     )
                   ))`,
          args: [eventId],
        }),
        client.execute({
          sql: `SELECT p.review_id, p.display_alias, p.content_text
                  FROM review_postscripts p
                  JOIN reviews r ON r.id = p.review_id
                 WHERE r.event_id = ? AND r.deleted_at IS NULL
                 ORDER BY p.created_at ASC`,
          args: [eventId],
        }),
      ]);

      for (const c of citRes.rows) {
        const fromId = String(c["from_review_id"]);
        const list = citByReview.get(fromId) ?? [];
        list.push({
          judgeDisplayName: String(c["target_judge"] ?? ""),
          workTitle: String(c["target_work_title"] ?? ""),
          fragment: String(c["quoted_excerpt"] ?? ""),
        });
        citByReview.set(fromId, list);
      }

      for (const p of psRes.rows) {
        const rid = String(p["review_id"]);
        const list = psByReview.get(rid) ?? [];
        list.push({
          displayAlias: String(p["display_alias"] ?? ""),
          contentText: String(p["content_text"] ?? ""),
        });
        psByReview.set(rid, list);
      }
    }

    const records: ReviewWorkbookRecord[] = rowsRes.rows.map((row) => {
      const id = String(row["id"]);
      return {
        reviewRef: id,
        eventSlug,
        eventTitle,
        trackSlug: String(row["track_slug"] ?? ""),
        trackName: String(row["track_name"] ?? ""),
        workSlug: typeof row["work_slug"] === "string" ? row["work_slug"] : null,
        workTitle: typeof row["work_title"] === "string" ? row["work_title"] : "茶水间",
        judgeDisplayName: String(row["judge_display_name"] ?? ""),
        publishedDateLabel: String(row["created_at"] ?? "").slice(0, 10),
        passVote: (typeof row["pass_vote"] === "string"
          ? row["pass_vote"]
          : null) as ReviewPassVote | null,
        version: Number(row["version"] ?? 1),
        bodyMarkdown: String(row["body_markdown"] ?? ""),
        citations: citByReview.get(id) ?? [],
        postscripts: psByReview.get(id) ?? [],
        secondsCount: Number(row["seconds_count"] ?? 0),
      };
    });

    const bytes = await buildReviewWorkbook(records, {
      mode: "reader",
      eventTitle,
    });

    return {
      ok: true,
      data: {
        fileName: `${eventSlug}${trackSlug ? `-${trackSlug}` : ""}-reviews-reader.xlsx`,
        base64: Buffer.from(bytes).toString("base64"),
      },
    };
  } catch {
    return {
      ok: false,
      error: { code: "server_error", message: siteCopy.errors.unexpectedErrorDescription },
    };
  }
}
