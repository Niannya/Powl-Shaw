import { GRANT_KEYS } from "../entities/identity.ts";
import { z } from "zod";
import {
  CHAPTER_NOTE_PARAGRAPH_INDEX,
  EVENT_EMBLEM_ASSET_KEYS,
  LAYOUT_PRESETS,
  isTrackVariant,
  type TrackVariant,
  MULTIMODAL_LAYOUTS,
  PASSWORD_MAX_LENGTH,
  PEN_NAME_MAX_CHARS,
  ROLES,
  WORK_VISIBILITIES,
} from "../constants.ts";
import { copyOverridesSchema, prologueAudioAssetKeySchema } from "../site-settings.ts";
import { DISALLOWED_NAME_CHAR_RE, hasVisibleText, isValidDisplayName } from "../text-validation.ts";
import {
  eventCapabilitiesConfigSchema,
  workTypographyConfigSchema,
  type CssSandboxWarningDto,
} from "./views.ts";

export const ASKBOX_MAX_QUESTION_LENGTH = 1000;
export const READING_ESSAY_MAX_PUBLIC_QUOTE_WORDS = 1000;
export const WORK_MARK_MAX_TAGS = 5;
export const WORK_MARK_MAX_TAG_LENGTH = 24;
export const WORK_MARK_MAX_MEMO_LENGTH = 140;
export const WORK_MOTIF_TAG_MAX_LENGTH = 16;
export const WORK_CUSTOM_CSS_MAX_BYTES = 65_536;
export const REVIEW_DISPLAY_NAME_MAX_LENGTH = 32;
export const SALON_EDIT_WINDOW_MINUTES = 30;
export const WORK_SELF_WITHDRAW_WINDOW_MINUTES = 15;

const ulidPattern = /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/i;

/** Safe internal redirect path guard (`01 §4 R6`: rejects `//evil.com`, `/\evil.com`, control chars `\t/\r/\n`, external URLs). */
export const SAFE_INTERNAL_PATH_REGEX = /^\/(?!\/|\\)/;

function hasAsciiControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

export function normalizeSafeNextPath(next: string | null | undefined, fallback = "/home"): string {
  if (
    typeof next !== "string" ||
    hasAsciiControlChar(next) ||
    !SAFE_INTERNAL_PATH_REGEX.test(next)
  ) {
    return fallback;
  }
  try {
    const resolved = new URL(next, "https://powlshaw.invalid");
    if (resolved.origin !== "https://powlshaw.invalid") {
      return fallback;
    }
    return next;
  } catch {
    return fallback;
  }
}

// ---------------------------------------------------------------------------
// 03 · Auth, Pen Names, Claims & Admin User Governance Schemas
// ---------------------------------------------------------------------------

export const penNameSchema = z
  .string()
  .trim()
  .min(1)
  .refine(
    (value) => isValidDisplayName(value, PEN_NAME_MAX_CHARS),
    `Pen name must be 1-${PEN_NAME_MAX_CHARS} visible characters without control or invisible characters`,
  );

export const loginInputSchema = z.object({
  username: z.string().min(2).max(64),
  password: z.string().min(8).max(PASSWORD_MAX_LENGTH),
  nextPath: z.string().optional(),
});
export type LoginInput = z.input<typeof loginInputSchema>;

export const registerWithInviteInputSchema = z.object({
  inviteCode: z.string().min(4).max(64),
  username: z
    .string()
    .min(2)
    .max(32)
    .regex(/^[a-z0-9_-]+$/, "Username must be lowercase alphanumeric, underscore, or hyphen"),
  password: z.string().min(8).max(PASSWORD_MAX_LENGTH),
  initialDisplayName: penNameSchema,
  initialAuthorSlug: z
    .string()
    .min(2)
    .max(48)
    .regex(/^[a-z0-9-]+$/),
});
export type RegisterWithInviteInput = z.input<typeof registerWithInviteInputSchema>;

export const resetPasswordInputSchema = z.object({
  username: z.string().min(2).max(64),
  resetToken: z.string().min(8).max(64),
  newPassword: z.string().min(8).max(PASSWORD_MAX_LENGTH),
});
export type ResetPasswordInput = z.input<typeof resetPasswordInputSchema>;

export const changePasswordInputSchema = z.object({
  currentPassword: z.string().min(1).max(PASSWORD_MAX_LENGTH),
  newPassword: z.string().min(8).max(PASSWORD_MAX_LENGTH),
});
export type ChangePasswordInput = z.input<typeof changePasswordInputSchema>;

export const upsertAuthorProfileInputSchema = z.object({
  authorSlug: z.string().min(2).max(64),
  displayName: penNameSchema,
  bioMarkdown: z.string().max(4000),
  linkVisibility: z.enum(["public_grouped", "strictly_isolated"]),
  allowRobotsIndex: z.boolean(),
  askboxEnabled: z.boolean(),
  askboxAllowAnonymous: z.boolean(),
});
export type UpsertAuthorProfileInput = z.input<typeof upsertAuthorProfileInputSchema>;

export const submitPenNameClaimInputSchema = z
  .object({
    authorSlug: z.string().min(1).max(64).optional(),
    targetWorkSlugs: z.array(z.string().min(1).max(200)).max(100).default([]),
    requestedLinkVisibility: z
      .enum(["public_grouped", "strictly_isolated"])
      .default("public_grouped"),
    preferredPenName: penNameSchema.optional(),
    targetAuthorSlug: z
      .string()
      .trim()
      .min(1)
      .max(64)
      .refine(
        (v) => !DISALLOWED_NAME_CHAR_RE.test(v) && hasVisibleText(v),
        "Invalid target author slug",
      )
      .optional(),
    proofNote: z.string().trim().max(2000).optional().default(""),
  })
  .refine((value) => value.authorSlug !== undefined || value.targetWorkSlugs.length > 0, {
    message: "Provide a pen-name slug or at least one work to claim.",
    path: ["targetWorkSlugs"],
  });
export type SubmitPenNameClaimInput = z.input<typeof submitPenNameClaimInputSchema>;

export const adminIssueInviteInputSchema = z.object({
  batchLabel: z.string().trim().min(1).max(64).refine(hasVisibleText, "Batch label required"),
  maxUses: z.number().int().min(1).max(500),
  expiresAt: z.iso.datetime({ precision: 3 }).nullable(),
});
export type AdminIssueInviteInput = z.input<typeof adminIssueInviteInputSchema>;

export const adminUpdateUserStatusInputSchema = z.object({
  userId: z.string().min(1),
  status: z.enum(["active", "suspended", "deactivated"]),
  role: z.enum(["member", "curator", "admin"]).optional(),
  requirePreReview: z.boolean().optional(),
});
export type AdminUpdateUserStatusInput = z.input<typeof adminUpdateUserStatusInputSchema>;
export type RoleEditable = Exclude<(typeof ROLES)[number], "guest">;

// ---------------------------------------------------------------------------
// 04 · Upload Studio Drafts, Publishing, Work Marks & Comments Schemas
// ---------------------------------------------------------------------------

export const ALL_WORK_LAYOUTS = [...LAYOUT_PRESETS, ...MULTIMODAL_LAYOUTS] as const;

export const saveWorkDraftInputSchema = z.object({
  workId: z.string().min(1),
  chapterId: z.string().min(1).nullable(),
  baseVersion: z.number().int().min(1),
  draftTitle: z.string().max(200),
  draftDocJson: z.string().nullable(),
  draftRawCss: z.string().max(WORK_CUSTOM_CSS_MAX_BYTES),
  draftSidenotesJson: z.string(),
});
export type SaveWorkDraftInput = z.input<typeof saveWorkDraftInputSchema>;

export const publishWorkChapterInputSchema = z.object({
  id: z.string().min(1).max(128).optional(),
  slug: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .regex(/^[a-z0-9-]+$/)
    .optional(),
  title: z.string().trim().min(1).max(200).refine(hasVisibleText, "Chapter title required"),
  contentHtml: z.string(),
  contentDocJson: z.string().nullable().default(null),
  sidenotesJson: z.string().default("[]"),
  visibility: z.enum(["draft", "published", "members_only"]).default("published"),
});
export type PublishWorkChapterInput = z.input<typeof publishWorkChapterInputSchema>;

export const publishWorkInputSchema = z
  .object({
    workId: z.string().min(1).optional(),
    expectedVersion: z.number().int().min(1).optional(),
    slug: z
      .string()
      .min(2)
      .max(80)
      .regex(/^[a-z0-9-]+$/)
      .refine((value) => !ulidPattern.test(value), "Work slug cannot be a raw ULID")
      .optional(),
    title: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .refine(hasVisibleText, "Title must contain visible text"),
    subtitleHook: z.string().trim().max(240).default(""),
    /** V6 optional author-authored motif tag (`<= 16` chars, `04 §5`, `D69`). */
    motifTag: z.string().trim().max(WORK_MOTIF_TAG_MAX_LENGTH).default(""),
    structureMode: z.enum(["single", "multi_chapter"]).default("single"),
    privateDraftDocJson: z.string().optional(),
    sidenotesJson: z.string().optional(),
    bgm: z
      .object({ title: z.string(), artist: z.string(), lyricQuote: z.string() })
      .nullable()
      .optional(),
    chapters: z.array(publishWorkChapterInputSchema).max(200).optional(),
    contentDocJson: z.string().nullable(),
    contentHtml: z.string(),
    rawCustomCss: z.string().max(WORK_CUSTOM_CSS_MAX_BYTES).default(""),
    layoutPreset: z.enum(ALL_WORK_LAYOUTS).default("classic_book"),
    typographyConfig: workTypographyConfigSchema,
    colorSchemePolicy: z.enum(["follow_site", "light_only", "custom_only"]).default("follow_site"),
    visibility: z.enum(WORK_VISIBILITIES),
    allowRobotsIndex: z.boolean().default(false),
    authorSlugs: z.array(z.string().min(1)).max(12).default([]),
    bylines: z
      .array(z.object({ penName: penNameSchema }))
      .max(12)
      .optional(),
    submissions: z
      .array(z.object({ eventSlug: z.string().min(1), trackSlug: z.string().nullable() }))
      .optional(),
    withdrawEventSlugs: z.array(z.string().min(1)).optional(),
    /** A display name, not a lookup key for somebody else's author profile. */
    newPenName: penNameSchema.optional(),
    folioListed: z.boolean().optional(),
    folioStatus: z.enum(["completed", "serializing", "wip"]).optional(),
    eventSlug: z.string().min(1).nullable().optional(),
    trackSlug: z.string().min(1).nullable().optional(),
    isMilestone: z.boolean().default(false),
    changeNote: z.string().max(500).default(""),
  })
  .refine(
    (work) => {
      if (work.visibility === "draft") return true;
      const credits =
        (work.bylines?.length ?? 0) +
        work.authorSlugs.length +
        (work.newPenName === undefined ? 0 : 1);
      return credits >= 1 && credits <= 12;
    },
    { path: ["authorSlugs"], message: "Choose between one and twelve bylines" },
  );
export type PublishWorkInput = z.input<typeof publishWorkInputSchema> & { authorSlugs: string[] };

export interface PublishWorkResultDto {
  readonly workSlug: string;
  readonly version: number;
  readonly visibility: (typeof WORK_VISIBILITIES)[number];
  readonly isFirstEventSubmission: boolean;
  readonly assignedOutOfComp: boolean;
  readonly cssWarnings: readonly CssSandboxWarningDto[];
  readonly chapters?: readonly {
    readonly id: string;
    readonly slug: string;
    readonly title: string;
    readonly sortOrder: number;
    readonly visibility: "draft" | "published" | "members_only";
  }[];
}
export type PublishWorkResultDTO = PublishWorkResultDto;

export const upsertWorkMarkInputSchema = z.object({
  targetType: z.enum(["work", "reading_book"]),
  targetSlug: z.string().min(1),
  authorSlug: z.string().min(1).nullable(),
  liked: z.boolean(),
  readStatus: z.enum(["wish", "reading", "done"]).nullable(),
  tags: z
    .array(z.string().trim().min(1).max(WORK_MARK_MAX_TAG_LENGTH).refine(hasVisibleText))
    .max(WORK_MARK_MAX_TAGS),
  shortMemo: z.string().max(WORK_MARK_MAX_MEMO_LENGTH),
  isPublic: z.boolean(),
  /**
   * Keep the stored tags, memo, liked flag and pen-name attribution when this
   * upsert only flips `read_status`/`is_public` (e.g. publishing a private
   * progress mark to the reading wall). Off by default so existing callers keep
   * the full overwrite semantics.
   */
  preserveMarkMetadata: z.boolean().optional(),
});
export type UpsertWorkMarkInput = z.input<typeof upsertWorkMarkInputSchema>;

export const createWorkCommentInputSchema = z.object({
  workSlug: z.string().min(1),
  parentCommentRef: z.string().min(1).nullable(),
  authorSlug: z.string().min(1).nullable(),
  asAnonymousWorkAuthor: z.boolean().default(false),
  contentMarkdown: z.string().trim().min(1).max(4000).refine(hasVisibleText, "Comment required"),
});
export type CreateWorkCommentInput = z.input<typeof createWorkCommentInputSchema>;

// ---------------------------------------------------------------------------
// 05 · Events & Curator Actions Schemas (D73-Constrained)
// ---------------------------------------------------------------------------

export const upsertEventInputSchema = z.object({
  status: z.enum(["prep", "writing", "review", "talk", "archived"]).optional(),
  acceptingSubmissions: z.boolean().optional(),
  reviewOpen: z.boolean().optional(),
  additionalRounds: z.array(z.string().trim().min(1).max(32)).optional(),
  tracks: z
    .array(
      z.object({
        id: z.string().optional(),
        slug: z.string().trim().min(1).max(80),
        name: z.string().trim().min(1).max(100),
        trackVariant: z.custom<TrackVariant>(isTrackVariant).optional(),
        isOutOfCompBucket: z.boolean().optional(),
        isTeaRoom: z.boolean().optional(),
      }),
    )
    .optional(),
  judges: z
    .array(
      z.object({
        id: z.string().optional(),
        userId: z.string().nullable().optional(),
        authorId: z.string().nullable().optional(),
        judgePersonaAlias: z.string().trim().min(1).max(80),
      }),
    )
    .optional(),
  eventId: z.string().min(1).optional(),
  expectedVersion: z.number().int().min(1).optional(),
  parentEventSlug: z.string().min(1).nullable(),
  slug: z
    .string()
    .min(2)
    .max(80)
    .regex(/^[a-z0-9-]+$/),
  title: z.string().trim().min(1).max(160).refine(hasVisibleText, "Event title required"),
  category: z.enum(["powlshaw_main", "special_event"]),
  editionNumber: z.number().int().min(1).max(999).nullable(),
  roundCode: z.string().max(32).nullable(),
  blindReleaseMode: z.enum(["immediate", "at_deadline"]).default("immediate"),
  requireSubmissionAudit: z.boolean().default(false),
  enablePassTicket: z.boolean().default(false),
  capabilities: eventCapabilitiesConfigSchema,
  manifestoMarkdown: z.string().max(20_000).default(""),
  writingDeadlineAt: z.iso.datetime({ precision: 3 }).nullable(),
  reviewDeadlineAt: z.iso.datetime({ precision: 3 }).nullable(),
  emblemAssetKey: z.enum(EVENT_EMBLEM_ASSET_KEYS).nullable(),
  coverNumeral: z.string().max(8).nullable(),
});
export type UpsertEventInput = z.input<typeof upsertEventInputSchema>;

export const appendEventErratumInputSchema = z.object({
  eventSlug: z.string().min(1),
  expectedVersion: z.number().int().min(1),
  reason: z.string().trim().min(2).max(500).refine(hasVisibleText),
  changesSummary: z.string().trim().min(2).max(1000).refine(hasVisibleText),
});
export type AppendEventErratumInput = z.input<typeof appendEventErratumInputSchema>;

// ---------------------------------------------------------------------------
// 06 · Free-Alias Reviews, Seconds, Postscripts & Askbox Schemas
// ---------------------------------------------------------------------------

/**
 * V6 free-alias review submission (`06 §4 R1`, `D71`, `D72`).
 * - `judgeDisplayName` is freely chosen per submission (1..32 chars);
 * - `bindPublicJudgeProfile` defaults to `false` (leaves `reviews.judge_id = NULL`, zero author-profile link);
 * - Backend silently records `session.user_id` into `reviews.reviewer_user_id` for edit/delete, rate-limit, and anti-self-vote.
 */
export const upsertReviewInputSchema = z
  .object({
    eventSlug: z.string().min(1),
    trackSlug: z.string().min(1),
    workSlug: z.string().min(1).nullable(),
    reviewRef: z.string().min(1).optional(),
    expectedVersion: z.number().int().min(1).optional(),
    judgeDisplayName: z
      .string()
      .trim()
      .min(1)
      .refine(
        (value) => isValidDisplayName(value, REVIEW_DISPLAY_NAME_MAX_LENGTH),
        `Display name must be 1-${REVIEW_DISPLAY_NAME_MAX_LENGTH} visible characters`,
      ),
    asSelf: z.boolean().optional(),
    bindPublicJudgeProfile: z.boolean().default(false),
    /** Required when `bindPublicJudgeProfile === true` so multi-pen-name accounts never infer identity from `user_id` (`03 §4 R2`). */
    bindAuthorSlug: z.string().min(1).nullable().optional(),
    bodyMarkdown: z.string().min(1).max(50_000),
    passVote: z.enum(["pass", "fail", "abstain"]).nullable(),
    citations: z
      .array(
        z.object({
          toReviewRef: z.string().min(1),
          quotedExcerpt: z.string().min(1).max(1000),
          quotePrefix: z.string().max(24),
          quoteSuffix: z.string().max(24),
          targetParagraphIndex: z.number().int().min(0),
        }),
      )
      .max(50)
      .default([]),
  })
  .superRefine((val, ctx) => {
    if (val.asSelf && val.bindPublicJudgeProfile)
      ctx.addIssue({ code: "custom", path: ["asSelf"], message: "Choose one identity" });
    if (val.bindPublicJudgeProfile && !val.bindAuthorSlug) {
      ctx.addIssue({
        code: "custom",
        path: ["bindAuthorSlug"],
        message: "bindAuthorSlug is required when bindPublicJudgeProfile is true (03 §4 R2)",
      });
    }
  });
export type UpsertReviewInput = z.input<typeof upsertReviewInputSchema>;

export const toggleReviewSecondInputSchema = z.object({
  reviewRef: z.string().min(1),
  action: z.enum(["add", "remove"]),
});
export type ToggleReviewSecondInput = z.input<typeof toggleReviewSecondInputSchema>;

export const createReviewPostscriptInputSchema = z.object({
  reviewRef: z.string().min(1),
  parentPostscriptRef: z.string().min(1).nullable().optional(),
  authorSlug: z.string().min(1).nullable(),
  asAnonymousWorkAuthor: z.boolean().default(false),
  contentText: z.string().trim().min(1).max(1500).refine(hasVisibleText),
});
export type CreateReviewPostscriptInput = z.input<typeof createReviewPostscriptInputSchema>;

/**
 * Enforces P0-07 (member-only) and D55 (`event_talk` + `targetWorkSlug` strictly forbids `targetAuthorSlug`).
 */
export const submitAskboxQuestionInputSchema = z
  .object({
    scopeType: z.enum(["event_talk", "author_room"]),
    targetEventSlug: z.string().min(1).nullable(),
    targetAuthorSlug: z.string().min(1).nullable(),
    targetWorkSlug: z.string().min(1).nullable(),
    senderAuthorSlug: z.string().min(1).nullable(),
    isAnonymous: z.boolean(),
    questionText: z.string().trim().min(1).max(ASKBOX_MAX_QUESTION_LENGTH).refine(hasVisibleText),
  })
  .superRefine((val, ctx) => {
    if (
      val.scopeType === "event_talk" &&
      val.targetWorkSlug !== null &&
      val.targetAuthorSlug !== null
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["targetAuthorSlug"],
        message: "targetAuthorSlug must be null when asking a work in event_talk (D55)",
      });
    }
    if (val.scopeType === "author_room" && val.targetAuthorSlug === null) {
      ctx.addIssue({
        code: "custom",
        path: ["targetAuthorSlug"],
        message: "targetAuthorSlug is required for author_room askbox",
      });
    }
  });
export type SubmitAskboxQuestionInput = z.input<typeof submitAskboxQuestionInputSchema>;

export const answerAskboxItemInputSchema = z.object({
  itemRef: z.string().min(1),
  expectedVersion: z.number().int().min(1),
  answerMarkdown: z.string().trim().min(1).max(20_000).refine(hasVisibleText),
});
export type AnswerAskboxItemInput = z.input<typeof answerAskboxItemInputSchema>;

// ---------------------------------------------------------------------------
// 07 · Co-Reading Enrollment, Progress, Margin Bubbles & Reading Essays
// ---------------------------------------------------------------------------

export const enrollReadingBookInputSchema = z.object({
  bookSlug: z.string().min(1),
  authorSlug: z.string().min(1).nullable(),
  spoilerLockEnabled: z.boolean().default(false),
});
export type EnrollReadingBookInput = z.input<typeof enrollReadingBookInputSchema>;

export const readingTimeIntervalSchema = z
  .object({
    startEpochSec: z.number().int().min(1_577_836_800),
    endEpochSec: z.number().int().min(1_577_836_800),
  })
  .refine(
    (val) => val.endEpochSec > val.startEpochSec && val.endEpochSec - val.startEpochSec <= 900,
    {
      message: "Reading interval must be positive and at most 900 seconds",
    },
  );
export type ReadingTimeIntervalInput = z.input<typeof readingTimeIntervalSchema>;

export const syncReadingProgressInputSchema = z.object({
  bookSlug: z.string().min(1),
  lastChapterIndex: z.number().int().min(1),
  lastScrollParagraph: z.number().int().min(0),
  currentChapterIndex: z.number().int().min(1).optional(),
  currentScrollParagraph: z.number().int().min(0).optional(),
  currentScrollRatio: z.number().min(0).max(1).optional(),
  /** True when the reading room is recording an active reading position (may move backward when re-reading). */
  updatePosition: z.boolean().optional(),
  /** True when the payload only flushes foreground reading time without overwriting position timestamps. */
  timeOnly: z.boolean().optional(),
  /** Bounded foreground active-reading intervals (Unix seconds) credited idempotently against reading_time_through. */
  readingIntervals: z.array(readingTimeIntervalSchema).max(24).optional(),
  completedChapterIndices: z.array(z.number().int().min(1)).max(2000),
  replaceCompleted: z.boolean().optional(),
  spoilerLockEnabled: z.boolean().optional(),
  clientRecordedAt: z.iso.datetime({ precision: 3 }).optional(),
});
export type SyncReadingProgressInput = z.input<typeof syncReadingProgressInputSchema>;

export const createMarginBubbleInputSchema = z
  .object({
    targetType: z.enum(["work", "work_chapter", "book_chapter"]),
    targetRef: z.string().min(1),
    authorSlug: z.string().min(1).nullable(),
    quoteExact: z.string().max(1000),
    quotePrefix: z.string().max(24),
    quoteSuffix: z.string().max(24),
    /** `>= 0` for quote-anchored margin bubbles; `-1` (`CHAPTER_NOTE_PARAGRAPH_INDEX`) for whole-chapter notes (`07 §4 R1`, `D75`). */
    paragraphIndex: z.number().int().min(CHAPTER_NOTE_PARAGRAPH_INDEX),
    charOffsetStart: z.number().int().min(0),
    charOffsetEnd: z.number().int().min(0),
    noteText: z.string().max(2000),
    visibility: z.enum(["co_reading_shared", "private_self"]),
  })
  .superRefine((val, ctx) => {
    if (val.paragraphIndex === CHAPTER_NOTE_PARAGRAPH_INDEX) {
      if (val.quoteExact !== "" || val.quotePrefix !== "" || val.quoteSuffix !== "") {
        ctx.addIssue({
          code: "custom",
          path: ["quoteExact"],
          message: "Chapter notes (paragraphIndex = -1) must have empty quote fields (07 §4 R1)",
        });
      }
      if (val.charOffsetStart !== 0 || val.charOffsetEnd !== 0) {
        ctx.addIssue({
          code: "custom",
          path: ["charOffsetEnd"],
          message: "Chapter notes (paragraphIndex = -1) must use zero offsets (07 §4 R1)",
        });
      }
      if (val.noteText.trim().length === 0) {
        ctx.addIssue({
          code: "custom",
          path: ["noteText"],
          message: "Chapter notes require non-empty noteText (07 §4 R1)",
        });
      }
      return;
    }

    if (val.quoteExact.length === 0) {
      ctx.addIssue({
        code: "custom",
        path: ["quoteExact"],
        message: "Quote-anchored margin bubbles require non-empty quoteExact",
      });
    }
    if (val.charOffsetEnd <= val.charOffsetStart) {
      ctx.addIssue({
        code: "custom",
        path: ["charOffsetEnd"],
        message: "charOffsetEnd must be greater than charOffsetStart",
      });
    }
  });
export type CreateMarginBubbleInput = z.input<typeof createMarginBubbleInputSchema>;

export const toggleBubbleReactionInputSchema = z.object({
  bubbleRef: z.string().min(1),
  kind: z.enum(["clever", "agree"]),
  action: z.enum(["add", "remove"]),
});
export type ToggleBubbleReactionInput = z.input<typeof toggleBubbleReactionInputSchema>;

export const upsertReadingEssayInputSchema = z
  .object({
    bookSlug: z.string().min(1),
    authorSlug: z.string().min(1),
    title: z.string().trim().min(1).max(200).refine(hasVisibleText),
    contentDocJson: z.string(),
    contentHtml: z.string(),
    quotedOriginalWordsCount: z.number().int().min(0),
    hasSpoilerWarning: z.boolean(),
    maxSpoilerChapterIndex: z.number().int().min(1).nullable(),
    visibility: z.enum(["public", "members_only"]),
  })
  .superRefine((val, ctx) => {
    if (
      val.visibility === "public" &&
      val.quotedOriginalWordsCount > READING_ESSAY_MAX_PUBLIC_QUOTE_WORDS
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["quotedOriginalWordsCount"],
        message: "Public reading essays cannot quote more than 1000 words from the book (07 §4 R4)",
      });
    }
  });
export type UpsertReadingEssayInput = z.input<typeof upsertReadingEssayInputSchema>;

// ---------------------------------------------------------------------------
// 08 · Salon (NOTES / THREADS) Schemas (`D71`, `D72`)
// ---------------------------------------------------------------------------

export const createSalonPostInputSchema = z
  .object({
    channel: z.enum(["notes", "threads"]),
    authorSlug: z.string().min(1).nullable(),
    prefixTag: z.enum(["漫谈", "手账", "摘句", "提案"]).nullable().optional(),
    title: z.string().trim().max(160).nullable(),
    bodyMarkdown: z.string().trim().min(1).max(20_000).refine(hasVisibleText),
    visibility: z.enum(["public", "members_only"]),
    quoteSource: z
      .object({
        targetType: z.enum(["work", "work_chapter", "book_chapter"]),
        slug: z.string().min(1),
        chapterIndex: z.number().int().min(1).optional(),
        quoteText: z.string().min(1).max(1000),
      })
      .nullable()
      .optional(),
  })
  .superRefine((val, ctx) => {
    if (val.channel === "threads" && (!val.title || val.title.length === 0)) {
      ctx.addIssue({
        code: "custom",
        path: ["title"],
        message: "THREADS posts require a non-empty title (08 §4 R1)",
      });
    }
    if (val.quoteSource?.targetType === "book_chapter" && val.visibility === "public") {
      ctx.addIssue({
        code: "custom",
        path: ["visibility"],
        message:
          "Co-reading book chapter quotes cannot be posted to public salon stream (08 §4 R1)",
      });
    }
  });
export type CreateSalonPostInput = z.input<typeof createSalonPostInputSchema>;

// ---------------------------------------------------------------------------
// 01 / 09 · Admin Copy Overrides, Epigraph Pool, Audio & Bulletins
// ---------------------------------------------------------------------------

export const updateSiteCopyOverridesInputSchema = z.object({
  overrides: copyOverridesSchema,
});
export type UpdateSiteCopyOverridesInput = z.input<typeof updateSiteCopyOverridesInputSchema>;

export const updateEpigraphPoolInputSchema = z.object({
  epigraphPool: z.array(z.string().trim().min(1).max(200).refine(hasVisibleText)).min(1).max(200),
});
export type UpdateEpigraphPoolInput = z.input<typeof updateEpigraphPoolInputSchema>;

export const updatePrologueAudioInputSchema = z.object({
  audioAssetKey: prologueAudioAssetKeySchema,
});
export type UpdatePrologueAudioInput = z.input<typeof updatePrologueAudioInputSchema>;

export const upsertBulletinInputSchema = z.object({
  bulletinId: z.string().min(1).optional(),
  bodyMd: z.string().trim().min(1).max(500).refine(hasVisibleText),
  detailMarkdown: z.string().max(20_000).nullable().optional(),
  isPinned: z.boolean().default(false),
});
export type UpsertBulletinInput = z.input<typeof upsertBulletinInputSchema>;

export const grantInputSchema = z
  .object({ userId: z.string().min(1), key: z.enum(GRANT_KEYS), enabled: z.boolean() })
  .strict();
export const updateProfileInputSchema = z.object({
  expectedVersion: z.number().int().nonnegative(),
  nickname: z
    .string()
    .trim()
    .min(1)
    .refine((value) => isValidDisplayName(value, 24), "Nickname must be 1-24 visible characters"),
  signature: z
    .string()
    .trim()
    .max(60)
    .refine(
      (value) => value.length === 0 || !DISALLOWED_NAME_CHAR_RE.test(value),
      "Signature contains invalid characters",
    ),
  profileSlug: z
    .string()
    .regex(/^[a-z0-9-]{3,32}$/)
    .optional(),
  bioMarkdown: z.string().max(800).optional(),
  askboxAuthorId: z.string().nullable().optional(),
  defaultMarkPublic: z.boolean().optional(),
  askboxEnabled: z.boolean().optional(),
  askboxAllowAnonymous: z.boolean().optional(),
});
export const proxyBatchSubmitInputSchema = z.object({
  eventSlug: z.string().min(1),
  rows: z
    .array(
      z.object({
        idempotencyKey: z.string().min(1).max(128),
        title: z.string().trim().min(1).max(200).refine(hasVisibleText),
        penName: z
          .string()
          .trim()
          .refine(
            (value) => value.length === 0 || isValidDisplayName(value, PEN_NAME_MAX_CHARS),
            "Invalid pen name",
          )
          .transform((value) => (value.length === 0 ? null : value))
          .nullable(),
        trackSlug: z.string().min(1),
        contentHtml: z.string().min(1),
        layoutPreset: z.enum(ALL_WORK_LAYOUTS),
      }),
    )
    .min(1),
});
