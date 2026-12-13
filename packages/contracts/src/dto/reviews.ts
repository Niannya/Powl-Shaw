import type { WorkVisibility } from "../constants.ts";
import type {
  AskboxItemRow,
  ReviewCitationRow,
  ReviewPassVote,
  ReviewPostscriptRow,
  ReviewRow,
} from "../entities/reviews.ts";

const removedReviewLabel = "[原评议已移除]" as const;

export type ReviewAudience = "guest" | "member";

/** Context from the server's scoped join, never from the viewer's request. */
export type ReviewReadScope =
  { kind: "tea_room" } | { kind: "work"; visibility: WorkVisibility; isRevealed: boolean };

function canReadWork(visibility: WorkVisibility, audience: ReviewAudience): boolean {
  return visibility === "published" || (visibility === "members_only" && audience === "member");
}

function canReadScope(scope: ReviewReadScope, audience: ReviewAudience): boolean {
  return scope.kind === "tea_room" || canReadWork(scope.visibility, audience);
}

/**
 * Public/member review DTO (`06 §4 R1`, `D71`, `D72`).
 * Strictly omits `reviewer_user_id` and `judge_id` so free-alias reviews stay zero-bound to accounts.
 */
export type ReviewDto =
  | { kind: "removed"; label: typeof removedReviewLabel }
  | {
      kind: "review";
      judgeDisplayName: string;
      isBoundJudge: boolean;
      bodyHtml: string;
      passVote: ReviewPassVote | null;
    };

/** The deleted variant belongs only in the history fold, not the active matrix. */
export function toReviewDto(
  row: ReviewRow,
  scope: ReviewReadScope,
  audience: ReviewAudience,
  showPassTicket: boolean,
): ReviewDto | null {
  if ((row.submission_id === null) !== (scope.kind === "tea_room")) return null;
  if (!canReadScope(scope, audience)) return null;
  if (row.deleted_at !== null) return { kind: "removed", label: removedReviewLabel };
  return {
    kind: "review",
    judgeDisplayName: row.judge_display_name,
    isBoundJudge: row.judge_id !== null,
    bodyHtml: row.body_html,
    passVote: scope.kind === "work" && showPassTicket ? row.pass_vote : null,
  };
}

export type ReviewCitationDto =
  | { kind: "removed"; label: typeof removedReviewLabel }
  | {
      kind: "quote";
      quotedExcerpt: string;
      quotePrefix: string;
      quoteSuffix: string;
      targetParagraphIndex: number;
    };

/** Check both sides of an anchor before releasing context from the target review. */
export function toReviewCitationDto(
  row: ReviewCitationRow,
  source: ReviewReadScope,
  target: { scope: ReviewReadScope; isRemoved: boolean } | null,
  audience: ReviewAudience,
): ReviewCitationDto | null {
  if (!canReadScope(source, audience)) return null;
  if (row.to_review_id === null) return { kind: "removed", label: removedReviewLabel };
  if (target === null || !canReadScope(target.scope, audience)) return null;
  if (target.isRemoved) return { kind: "removed", label: removedReviewLabel };
  return {
    kind: "quote",
    quotedExcerpt: row.quoted_excerpt,
    quotePrefix: row.quote_prefix,
    quoteSuffix: row.quote_suffix,
    targetParagraphIndex: row.target_paragraph_index,
  };
}

export interface ReviewPostscriptDto {
  displayAlias: string;
  isWorkAuthor: boolean;
  contentText: string;
}

const blindAuthorAlias = /^#[A-Z0-9]+(?:-[A-Z0-9]+)*-[A-Z0-9]{4} \(作者\)$/;

export function toReviewPostscriptDto(
  row: ReviewPostscriptRow,
  scope: ReviewReadScope,
  audience: ReviewAudience,
): ReviewPostscriptDto | null {
  if (!canReadScope(scope, audience)) return null;
  const isWorkAuthor = scope.kind === "work" && row.is_work_author === 1;
  if (
    isWorkAuthor &&
    scope.kind === "work" &&
    !scope.isRevealed &&
    (row.author_id !== null || !blindAuthorAlias.test(row.display_alias))
  ) {
    return null;
  }

  return {
    displayAlias: row.display_alias,
    isWorkAuthor,
    contentText: row.content_text,
  };
}

export interface ReviewSecondDto {
  judgeDisplayName: string;
}

/** Named seconds use a joined, event-scoped persona, not the junction row or its FK. */
export function toReviewSecondDto(
  judgeDisplayName: string,
  scope: ReviewReadScope,
  audience: ReviewAudience,
): ReviewSecondDto | null {
  return canReadScope(scope, audience) ? { judgeDisplayName } : null;
}

export interface AskboxItemDto {
  senderDisplayName: string | null;
  questionText: string;
  answerHtml: string;
}

/** A members-only result is for private no-store rendering, not the shared public cache. */
export function toAskboxItemDto(
  row: AskboxItemRow,
  work: { visibility: WorkVisibility; isRevealed: boolean } | null,
  audience: ReviewAudience,
): AskboxItemDto | null {
  if (row.status !== "answered_public" || row.answer_html === null) return null;
  if ((row.target_work_id === null) !== (work === null)) return null;
  if (work !== null && (!work.isRevealed || !canReadWork(work.visibility, audience))) return null;

  return {
    senderDisplayName: row.is_anonymous === 0 ? row.sender_display_name : "匿名读者",
    questionText: row.question_text,
    answerHtml: row.answer_html,
  };
}
