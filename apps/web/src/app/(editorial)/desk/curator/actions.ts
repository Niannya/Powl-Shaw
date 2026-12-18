"use server";

import { createHash, randomUUID } from "node:crypto";
import { cookies } from "next/headers";
import {
  appendEventErratumInputSchema,
  cacheTag,
  REVIEW_DISPLAY_NAME_MAX_LENGTH,
  upsertEventInputSchema,
  type ActionResult,
  type AppendEventErratumInput,
  type EventStatus,
  type ReviewPassVote,
  type UpsertEventInput,
} from "@powlshaw/contracts";
import { EVENT_COPY } from "@/config/event-copy";
import { isAdminEngagedWithEvent } from "@/server/events/conflicts";
import { getResolvedSiteCopyCached } from "@/lib/ui/site-copy-server";
import { renderReviewBodyHtml } from "@/lib/server/review-body-html";
import {
  buildReviewWorkbook,
  parseReviewWorkbook,
  type ReviewWorkbookCitation,
  type ReviewWorkbookPostscript,
  type ReviewWorkbookRecord,
} from "@/lib/server/xlsx-bridge";
import { assertZipSafe, inspectZip } from "@/server/uploads/validation";
import { withWriteTransaction } from "@/server/auth/identity";
import { canManageEvent, canPlanEvents } from "@/server/auth/management";
import { getSessionActor, SESSION_COOKIE } from "@/server/auth/session";
import { rebuildReviewSearchDocument } from "@/server/search/documents";
import { mergePendingTagsInTransaction } from "@/server/cache/pending-tags";
import { getDatabase } from "@/server/db";
import {
  advanceEvent,
  appendEventErratum,
  createEvent,
  restoreEvent,
  setEventIntake,
  setEventReview,
  decideSubmission,
  takeDownEvent,
  updateEvent,
} from "@/server/events/state";

export interface SaveCuratorEventPayload extends UpsertEventInput {
  readonly mode: "create" | "update";
}

export interface WorkbookDiffPreviewRow {
  readonly rowIndex: number;
  readonly reviewRef: string;
  readonly workSlug: string | null;
  readonly workTitle: string;
  readonly trackSlug: string;
  readonly trackName: string;
  readonly judgeDisplayName: string;
  readonly passVote: ReviewPassVote | null;
  readonly version: number;
  readonly status: "create" | "update" | "unchanged" | "conflict" | "error";
  readonly reason: string | null;
  readonly oldBodyMarkdown: string;
  readonly newBodyMarkdown: string;
}

export interface WorkbookImportPreviewResult {
  readonly eventSlug: string;
  readonly rows: readonly WorkbookDiffPreviewRow[];
  readonly parseErrors: readonly string[];
  readonly counts: {
    readonly total: number;
    readonly create: number;
    readonly update: number;
    readonly unchanged: number;
    readonly errors: number;
  };
}

function validateWorkbookCommitRow(
  raw: WorkbookDiffPreviewRow,
):
  | { readonly ok: true; readonly row: WorkbookDiffPreviewRow }
  | { readonly ok: false; readonly message: string } {
  const reviewRef = typeof raw.reviewRef === "string" ? raw.reviewRef.trim() : "";
  const trackSlug = typeof raw.trackSlug === "string" ? raw.trackSlug.trim() : "";
  const judgeDisplayName =
    typeof raw.judgeDisplayName === "string" ? raw.judgeDisplayName.trim() : "";
  const newBodyMarkdown = typeof raw.newBodyMarkdown === "string" ? raw.newBodyMarkdown.trim() : "";
  if (reviewRef.length === 0 || reviewRef.length > 128) {
    return { ok: false, message: "无效的评议编号（reviewRef）。" };
  }
  if (trackSlug.length === 0 || trackSlug.length > 128) {
    return { ok: false, message: "缺少有效赛道标识（trackSlug）。" };
  }
  if (judgeDisplayName.length === 0 || judgeDisplayName.length > REVIEW_DISPLAY_NAME_MAX_LENGTH) {
    return { ok: false, message: `评议署名须为 1–${REVIEW_DISPLAY_NAME_MAX_LENGTH} 字。` };
  }
  if (newBodyMarkdown.length === 0 || newBodyMarkdown.length > 50_000) {
    return { ok: false, message: "评议正文不能为空且不超过 50,000 字。" };
  }
  if (
    raw.passVote !== null &&
    raw.passVote !== "pass" &&
    raw.passVote !== "fail" &&
    raw.passVote !== "abstain"
  ) {
    return { ok: false, message: "无效的通过票枚举值。" };
  }
  if (!Number.isInteger(raw.version) || raw.version < 1) {
    return { ok: false, message: "无效的评议版本号。" };
  }
  return {
    ok: true,
    row: {
      ...raw,
      reviewRef,
      trackSlug,
      judgeDisplayName,
      newBodyMarkdown,
    },
  };
}

// Export, preview and commit must agree even when the workbook is stale.
function workbookReviewInScope(alias: "r" | "tr" | "reviews") {
  return `(${alias}.submission_id IS NULL OR EXISTS (
   SELECT 1 FROM event_submissions ws
   JOIN works ww ON ww.id=ws.work_id
   WHERE ws.id=${alias}.submission_id AND ws.event_id=${alias}.event_id
      AND ws.track_id=${alias}.track_id AND ws.advancement_status <> 'withdrawn'
      AND ww.visibility IN ('published','members_only')
      AND NOT EXISTS(SELECT 1 FROM work_authors wa WHERE wa.work_id=ww.id AND wa.is_revealed=0)
 ))`;
}

async function isEventBlindConflictBlocked(
  client: Pick<Awaited<ReturnType<typeof getDatabase>>["client"], "execute">,
  eventSlug: string,
  actorId: string,
): Promise<{
  readonly eventId: string | null;
  readonly eventTitle: string;
  readonly blocked: boolean;
}> {
  const evRes = await client.execute({
    sql: "SELECT id, title FROM events WHERE slug = ? AND taken_down_at IS NULL LIMIT 1",
    args: [eventSlug],
  });
  const ev = evRes.rows[0];
  if (!ev) return { eventId: null, eventTitle: "", blocked: false };
  const eventId = String(ev["id"]);
  const eventTitle = String(ev["title"] ?? "");
  return { eventId, eventTitle, blocked: await isAdminEngagedWithEvent(client, eventId, actorId) };
}

type ManagementClient = Pick<Awaited<ReturnType<typeof getDatabase>>["client"], "execute">;
// Lifecycle writes open their own transaction, so they need the full client
// (execute + batch + transaction), not the read-only management slice.
type LifecycleClient = Awaited<ReturnType<typeof getDatabase>>["client"];

/**
 * Per-event authorization for every write path. The page gate already hides
 * events the actor cannot manage, but a server action is its own entry point:
 * URL tampering or a stale tab must not be able to mutate another event.
 */
async function canManageEventBySlug(
  client: ManagementClient,
  actorId: string,
  eventSlug: string,
): Promise<boolean> {
  const res = await client.execute({
    sql: "SELECT id FROM events WHERE slug = ? LIMIT 1",
    args: [eventSlug],
  });
  const row = res.rows[0];
  if (!row) return false;
  return canManageEvent(client, actorId, String(row["id"]));
}

async function revalidateBestEffort(tags: readonly string[]): Promise<void> {
  try {
    const nextCache = await import("next/cache");
    for (const tag of tags) {
      nextCache.revalidateTag(tag, { expire: 0 });
    }
    for (const path of [
      "/powlshaw/current",
      "/events/current",
      "/powlshaw",
      "/events",
      "/reviews",
      "/desk/editor",
      "/desk/curator",
    ]) {
      nextCache.revalidatePath(path);
    }
  } catch {
    // Ignore outside request cache context.
  }
}

async function requireStaffSession() {
  const cookieStore = await cookies();
  const rawToken = cookieStore.get(SESSION_COOKIE)?.value;
  const token = typeof rawToken === "string" && rawToken.length > 0 ? rawToken : null;
  if (!token) return null;
  const handle = await getDatabase();
  const actor = await getSessionActor(handle.client, token);
  if (!actor || !(await canPlanEvents(handle.client, actor.id))) return null;
  return { actor, client: handle.client };
}

function mapEventError(fallback: string, code: string): string {
  return EVENT_COPY.errors[code as keyof typeof EVENT_COPY.errors] ?? fallback;
}

export async function saveCuratorEventAction(
  payload: SaveCuratorEventPayload,
): Promise<ActionResult<{ eventSlug: string; version: number; status: EventStatus }>> {
  const siteCopy = await getResolvedSiteCopyCached();
  try {
    const staff = await requireStaffSession();
    if (!staff)
      return {
        ok: false,
        error: {
          code: "forbidden",
          message: mapEventError(siteCopy.errors.unexpectedErrorDescription, "forbidden"),
        },
      };
    const parsed = upsertEventInputSchema.safeParse(payload);
    if (
      !parsed.success ||
      (payload.mode !== "create" && payload.mode !== "update") ||
      (payload.mode === "update" && (!parsed.data.eventId || !parsed.data.expectedVersion))
    )
      return {
        ok: false,
        error: {
          code: "invalid_input",
          message: mapEventError(siteCopy.errors.unexpectedErrorDescription, "invalid_input"),
        },
      };
    if (
      parsed.data.category === "powlshaw_main" &&
      payload.mode === "create" &&
      (!parsed.data.editionNumber || !parsed.data.roundCode?.trim())
    )
      return {
        ok: false,
        error: {
          code: "invalid_round",
          message: mapEventError(siteCopy.errors.unexpectedErrorDescription, "invalid_round"),
        },
      };
    const result =
      payload.mode === "create"
        ? await createEvent(staff.client, staff.actor.id, parsed.data)
        : await updateEvent(staff.client, staff.actor.id, {
            ...parsed.data,
            expectedVersion: parsed.data.expectedVersion!,
          });
    if (!result.ok)
      return {
        ok: false,
        error: {
          code: result.code,
          message: mapEventError(siteCopy.errors.unexpectedErrorDescription, result.code),
        },
      };
    await revalidateBestEffort(result.cacheTags);
    return {
      ok: true,
      data: { eventSlug: result.eventSlug, version: result.version, status: result.status },
    };
  } catch {
    return {
      ok: false,
      error: { code: "server_error", message: siteCopy.errors.unexpectedErrorDescription },
    };
  }
}

const VALID_EVENT_STATUSES = new Set<EventStatus>([
  "prep",
  "writing",
  "review",
  "talk",
  "archived",
]);
const VALID_ADVANCEMENT_STATUSES = new Set<
  "none" | "passed" | "finalist" | "loss_once" | "eliminated" | "withdrawn"
>(["none", "passed", "finalist", "loss_once", "eliminated", "withdrawn"]);

function parseAdvanceCuratorEventInput(
  fallback: string,
  raw: unknown,
):
  | {
      readonly ok: true;
      readonly data: {
        readonly eventSlug: string;
        readonly targetStatus: EventStatus;
        readonly expectedVersion: number;
      };
    }
  | { readonly ok: false; readonly message: string } {
  if (typeof raw !== "object" || raw === null) {
    return { ok: false, message: fallback };
  }
  const obj = raw as Record<string, unknown>;
  const eventSlug = typeof obj["eventSlug"] === "string" ? obj["eventSlug"].trim() : "";
  const targetStatus = obj["targetStatus"];
  const expectedVersion = obj["expectedVersion"];
  if (
    !eventSlug ||
    eventSlug.length > 128 ||
    typeof targetStatus !== "string" ||
    !VALID_EVENT_STATUSES.has(targetStatus as EventStatus) ||
    typeof expectedVersion !== "number" ||
    !Number.isInteger(expectedVersion) ||
    expectedVersion < 1
  ) {
    return { ok: false, message: fallback };
  }
  return {
    ok: true,
    data: {
      eventSlug,
      targetStatus: targetStatus as EventStatus,
      expectedVersion,
    },
  };
}

function parseConfirmSubmissionAdvancementInput(
  fallback: string,
  raw: unknown,
):
  | {
      readonly ok: true;
      readonly data: {
        readonly eventSlug: string;
        readonly submissionId: string;
        readonly advancementStatus:
          "none" | "passed" | "finalist" | "loss_once" | "eliminated" | "withdrawn";
        readonly manualResultLabel: string;
      };
    }
  | { readonly ok: false; readonly message: string } {
  if (typeof raw !== "object" || raw === null) {
    return { ok: false, message: fallback };
  }
  const obj = raw as Record<string, unknown>;
  const eventSlug = typeof obj["eventSlug"] === "string" ? obj["eventSlug"].trim() : "";
  const submissionId = typeof obj["submissionId"] === "string" ? obj["submissionId"].trim() : "";
  const advancementStatus = obj["advancementStatus"];
  const manualResultLabel = obj["manualResultLabel"];
  if (
    !eventSlug ||
    eventSlug.length > 128 ||
    !submissionId ||
    submissionId.length > 128 ||
    typeof advancementStatus !== "string" ||
    !VALID_ADVANCEMENT_STATUSES.has(
      advancementStatus as
        "none" | "passed" | "finalist" | "loss_once" | "eliminated" | "withdrawn",
    ) ||
    typeof manualResultLabel !== "string" ||
    manualResultLabel.length > 200
  ) {
    return { ok: false, message: fallback };
  }
  return {
    ok: true,
    data: {
      eventSlug,
      submissionId,
      advancementStatus: advancementStatus as
        "none" | "passed" | "finalist" | "loss_once" | "eliminated" | "withdrawn",
      manualResultLabel,
    },
  };
}

export async function advanceCuratorEventAction(options: {
  readonly eventSlug: string;
  readonly targetStatus: EventStatus;
  readonly expectedVersion: number;
}): Promise<
  ActionResult<{
    readonly status: EventStatus;
    readonly version: number;
    readonly revealedWorks: number;
    readonly releasedWorks: number;
  }>
> {
  const siteCopy = await getResolvedSiteCopyCached();
  try {
    const staff = await requireStaffSession();
    if (!staff) {
      return { ok: false, error: { code: "forbidden", message: siteCopy.errors.unauthorized } };
    }
    const parsed = parseAdvanceCuratorEventInput(
      siteCopy.errors.unexpectedErrorDescription,
      options,
    );
    if (!parsed.ok) {
      return {
        ok: false,
        error: {
          code: "invalid_input",
          message: parsed.message,
        },
      };
    }
    const outcome = await advanceEvent(staff.client, {
      actorId: staff.actor.id,
      eventSlug: parsed.data.eventSlug,
      targetStatus: parsed.data.targetStatus,
      expectedVersion: parsed.data.expectedVersion,
    });
    if (!outcome.ok) {
      return {
        ok: false,
        error: {
          code: outcome.code,
          message: mapEventError(siteCopy.errors.unexpectedErrorDescription, outcome.code),
        },
      };
    }
    await revalidateBestEffort(outcome.cacheTags);
    return {
      ok: true,
      data: {
        status: outcome.status,
        version: outcome.version,
        revealedWorks: outcome.revealedWorks,
        releasedWorks: outcome.releasedWorks,
      },
    };
  } catch {
    return {
      ok: false,
      error: { code: "server_error", message: siteCopy.errors.unexpectedErrorDescription },
    };
  }
}

export interface CuratorLifecycleWriteOptions {
  readonly eventSlug: string;
  readonly expectedVersion: number;
}

function parseLifecycleWriteOptions(
  fallback: string,
  raw: unknown,
):
  | {
      readonly ok: true;
      readonly data: CuratorLifecycleWriteOptions;
    }
  | { readonly ok: false; readonly message: string } {
  const message = fallback;
  if (typeof raw !== "object" || raw === null) return { ok: false, message };
  const obj = raw as Record<string, unknown>;
  const eventSlug = typeof obj["eventSlug"] === "string" ? obj["eventSlug"].trim() : "";
  const expectedVersion = obj["expectedVersion"];
  if (
    eventSlug.length === 0 ||
    eventSlug.length > 128 ||
    typeof expectedVersion !== "number" ||
    !Number.isInteger(expectedVersion) ||
    expectedVersion < 1
  ) {
    return { ok: false, message };
  }
  return { ok: true, data: { eventSlug, expectedVersion } };
}

async function runLifecycleWrite(
  write: (
    client: LifecycleClient,
    actorId: string,
  ) => Promise<
    | { readonly ok: true; readonly version: number; readonly cacheTags: readonly string[] }
    | { readonly ok: false; readonly code: string; readonly reason?: string }
  >,
): Promise<ActionResult<{ readonly version: number }>> {
  const siteCopy = await getResolvedSiteCopyCached();
  try {
    const staff = await requireStaffSession();
    if (!staff) {
      return { ok: false, error: { code: "forbidden", message: siteCopy.errors.unauthorized } };
    }
    const outcome = await write(staff.client, staff.actor.id);
    if (!outcome.ok) {
      return {
        ok: false,
        error: {
          code: outcome.code,
          message: mapEventError(siteCopy.errors.unexpectedErrorDescription, outcome.code),
        },
      };
    }
    await revalidateBestEffort(outcome.cacheTags);
    return { ok: true, data: { version: outcome.version } };
  } catch {
    return {
      ok: false,
      error: { code: "server_error", message: siteCopy.errors.unexpectedErrorDescription },
    };
  }
}

export async function setCuratorEventIntakeAction(
  options: CuratorLifecycleWriteOptions & { readonly enabled: boolean },
): Promise<ActionResult<{ readonly version: number }>> {
  const siteCopy = await getResolvedSiteCopyCached();
  const parsed = parseLifecycleWriteOptions(siteCopy.errors.unexpectedErrorDescription, options);
  if (!parsed.ok) {
    return { ok: false, error: { code: "invalid_input", message: parsed.message } };
  }
  if (typeof options.enabled !== "boolean") {
    return {
      ok: false,
      error: { code: "invalid_input", message: siteCopy.errors.unexpectedErrorDescription },
    };
  }
  return runLifecycleWrite(async (client, actorId) => {
    if (!(await canManageEventBySlug(client, actorId, parsed.data.eventSlug))) {
      return { ok: false, code: "forbidden" };
    }
    return setEventIntake(client, {
      actorId,
      eventSlug: parsed.data.eventSlug,
      expectedVersion: parsed.data.expectedVersion,
      enabled: options.enabled,
    });
  });
}

export async function setCuratorEventReviewAction(
  options: CuratorLifecycleWriteOptions & { readonly enabled: boolean },
): Promise<ActionResult<{ readonly version: number }>> {
  const siteCopy = await getResolvedSiteCopyCached();
  const parsed = parseLifecycleWriteOptions(siteCopy.errors.unexpectedErrorDescription, options);
  if (!parsed.ok) {
    return { ok: false, error: { code: "invalid_input", message: parsed.message } };
  }
  if (typeof options.enabled !== "boolean") {
    return {
      ok: false,
      error: { code: "invalid_input", message: siteCopy.errors.unexpectedErrorDescription },
    };
  }
  return runLifecycleWrite(async (client, actorId) => {
    if (!(await canManageEventBySlug(client, actorId, parsed.data.eventSlug))) {
      return { ok: false, code: "forbidden" };
    }
    return setEventReview(client, {
      actorId,
      eventSlug: parsed.data.eventSlug,
      expectedVersion: parsed.data.expectedVersion,
      enabled: options.enabled,
    });
  });
}

export async function takeDownCuratorEventAction(
  options: CuratorLifecycleWriteOptions & { readonly reason: string },
): Promise<ActionResult<{ readonly version: number }>> {
  const parsed = parseLifecycleWriteOptions(
    (await getResolvedSiteCopyCached()).errors.unexpectedErrorDescription,
    options,
  );
  if (!parsed.ok) {
    return { ok: false, error: { code: "invalid_input", message: parsed.message } };
  }
  const reason = typeof options.reason === "string" ? options.reason.trim() : "";
  if (!reason || reason.length > 160) {
    return {
      ok: false,
      error: { code: "invalid_input", message: EVENT_COPY.errors.invalid_input },
    };
  }
  return runLifecycleWrite(async (client, actorId) => {
    if (!(await canManageEventBySlug(client, actorId, parsed.data.eventSlug))) {
      return { ok: false, code: "forbidden" };
    }
    const check = await client.execute({
      sql: "SELECT 1 FROM events WHERE slug=? AND title=? AND taken_down_at IS NULL",
      args: [parsed.data.eventSlug, reason],
    });
    if (!check.rows.length) return { ok: false, code: "invalid_input" };
    return takeDownEvent(client, {
      actorId,
      eventSlug: parsed.data.eventSlug,
      expectedVersion: parsed.data.expectedVersion,
      reason,
    });
  });
}

export async function restoreCuratorEventAction(
  options: CuratorLifecycleWriteOptions,
): Promise<ActionResult<{ readonly version: number }>> {
  const parsed = parseLifecycleWriteOptions(
    (await getResolvedSiteCopyCached()).errors.unexpectedErrorDescription,
    options,
  );
  if (!parsed.ok) {
    return { ok: false, error: { code: "invalid_input", message: parsed.message } };
  }
  return runLifecycleWrite(async (client, actorId) => {
    if (!(await canManageEventBySlug(client, actorId, parsed.data.eventSlug))) {
      return { ok: false, code: "forbidden" };
    }
    return restoreEvent(client, {
      actorId,
      eventSlug: parsed.data.eventSlug,
      expectedVersion: parsed.data.expectedVersion,
    });
  });
}

export async function appendCuratorErratumAction(
  input: AppendEventErratumInput,
): Promise<ActionResult<{ readonly version: number; readonly errataCount: number }>> {
  const siteCopy = await getResolvedSiteCopyCached();
  try {
    const staff = await requireStaffSession();
    if (!staff) {
      return { ok: false, error: { code: "forbidden", message: siteCopy.errors.unauthorized } };
    }
    const parsed = appendEventErratumInputSchema.safeParse(input);
    if (!parsed.success) {
      return {
        ok: false,
        error: {
          code: "invalid_input",
          message: parsed.error.issues[0]?.message ?? siteCopy.errors.unexpectedErrorDescription,
        },
      };
    }
    if (!(await canManageEventBySlug(staff.client, staff.actor.id, parsed.data.eventSlug))) {
      return {
        ok: false,
        error: {
          code: "forbidden",
          message: mapEventError(siteCopy.errors.unexpectedErrorDescription, "forbidden"),
        },
      };
    }
    const outcome = await appendEventErratum(staff.client, staff.actor.id, parsed.data);
    if (!outcome.ok) {
      return {
        ok: false,
        error: {
          code: outcome.code,
          message: mapEventError(siteCopy.errors.unexpectedErrorDescription, outcome.code),
        },
      };
    }
    await revalidateBestEffort(outcome.cacheTags);
    return { ok: true, data: { version: outcome.version, errataCount: outcome.errataCount } };
  } catch {
    return {
      ok: false,
      error: { code: "server_error", message: siteCopy.errors.unexpectedErrorDescription },
    };
  }
}

/**
 * Manual Finalist / Advancement Confirmation (`05 §4 R3`, `D09`):
 * Never automatic; strictly records explicit curator/admin confirmation and rejects competing staff during blind phase.
 */
export async function confirmSubmissionAdvancementAction(options: {
  readonly eventSlug: string;
  readonly submissionId: string;
  readonly advancementStatus:
    "none" | "passed" | "finalist" | "loss_once" | "eliminated" | "withdrawn";
  readonly manualResultLabel: string;
}): Promise<ActionResult<{ readonly submissionId: string }>> {
  const siteCopy = await getResolvedSiteCopyCached();
  try {
    const staff = await requireStaffSession();
    if (!staff) {
      return { ok: false, error: { code: "forbidden", message: siteCopy.errors.unauthorized } };
    }
    const parsed = parseConfirmSubmissionAdvancementInput(
      siteCopy.errors.unexpectedErrorDescription,
      options,
    );
    if (!parsed.ok) {
      return {
        ok: false,
        error: {
          code: "invalid_input",
          message: parsed.message,
        },
      };
    }
    const outcome = await decideSubmission(staff.client, staff.actor.id, parsed.data);

    if (!outcome.ok) {
      return {
        ok: false,
        error: {
          code: outcome.code,
          message: mapEventError(siteCopy.errors.unexpectedErrorDescription, outcome.code),
        },
      };
    }
    await revalidateBestEffort(outcome.cacheTags);
    return { ok: true, data: { submissionId: parsed.data.submissionId } };
  } catch {
    return {
      ok: false,
      error: { code: "server_error", message: siteCopy.errors.unexpectedErrorDescription },
    };
  }
}

/**
 * Editorial-track `.xlsx` export with `_ps_meta` (`06 §4 R2`):
 * Strictly staff-only, formula-escaped, ZERO `user_id` or `reviewer_user_id`.
 */
export async function exportEditorialWorkbookAction(
  eventSlug: string,
): Promise<ActionResult<{ readonly fileName: string; readonly base64: string }>> {
  const siteCopy = await getResolvedSiteCopyCached();
  try {
    const staff = await requireStaffSession();
    if (!staff) {
      return { ok: false, error: { code: "forbidden", message: siteCopy.errors.unauthorized } };
    }
    const conflictCheck = await isEventBlindConflictBlocked(
      staff.client,
      eventSlug,
      staff.actor.id,
    );
    if (!conflictCheck.eventId) {
      return { ok: false, error: { code: "not_found", message: siteCopy.errors.notFoundTitle } };
    }
    if (conflictCheck.blocked) {
      return {
        ok: false,
        error: {
          code: "forbidden",
          message: mapEventError(siteCopy.errors.unexpectedErrorDescription, "forbidden"),
        },
      };
    }
    const eventId = conflictCheck.eventId;
    const eventTitle = conflictCheck.eventTitle;
    if (!(await canManageEvent(staff.client, staff.actor.id, eventId))) {
      return {
        ok: false,
        error: {
          code: "forbidden",
          message: mapEventError(siteCopy.errors.unexpectedErrorDescription, "forbidden"),
        },
      };
    }

    const rowsRes = await staff.client.execute({
      sql: `SELECT r.id, COALESCE(NULLIF(u.profile_nickname,''),r.judge_display_name) AS judge_display_name, r.body_markdown, r.pass_vote,
                   r.version, r.created_at,
                   et.slug AS track_slug, et.name AS track_name,
                   w.slug AS work_slug, w.title AS work_title,
                   (SELECT COUNT(*) FROM review_seconds rs WHERE rs.review_id = r.id) AS seconds_count
              FROM reviews r
              JOIN event_tracks et ON et.id = r.track_id
              LEFT JOIN users u ON r.as_self=1 AND u.id=r.reviewer_user_id AND u.status='active' AND u.is_active=1
              LEFT JOIN event_submissions es ON es.id = r.submission_id
              LEFT JOIN works w ON w.id = es.work_id
             WHERE r.event_id = ? AND r.deleted_at IS NULL
               AND ${workbookReviewInScope("r")}
             ORDER BY et.sort_order ASC, r.created_at ASC, r.id ASC
             LIMIT 3000`,
      args: [eventId],
    });

    const [citRes, psRes] = await Promise.all([
      staff.client.execute({
        sql: `SELECT c.from_review_id, c.quoted_excerpt,
                     COALESCE(NULLIF(tu.profile_nickname,''),tr.judge_display_name) AS target_judge,
                     tw.title AS target_work_title
                FROM review_citations c
                JOIN reviews fr ON fr.id = c.from_review_id
                JOIN reviews tr ON tr.id = c.to_review_id
                LEFT JOIN users tu ON tr.as_self=1 AND tu.id=tr.reviewer_user_id AND tu.status='active' AND tu.is_active=1
                LEFT JOIN event_submissions tes ON tes.id = tr.submission_id
                LEFT JOIN works tw ON tw.id = tes.work_id
               WHERE fr.event_id = ? AND fr.deleted_at IS NULL
                 AND tr.deleted_at IS NULL
                 AND tr.event_id=fr.event_id
                 AND ${workbookReviewInScope("tr")}`,
        args: [eventId],
      }),
      staff.client.execute({
        sql: `SELECT p.review_id, p.display_alias, p.content_text
                FROM review_postscripts p
                JOIN reviews r ON r.id = p.review_id
               WHERE r.event_id = ? AND r.deleted_at IS NULL
               ORDER BY p.created_at ASC`,
        args: [eventId],
      }),
    ]);

    const citByReview = new Map<string, ReviewWorkbookCitation[]>();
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

    const psByReview = new Map<string, ReviewWorkbookPostscript[]>();
    for (const p of psRes.rows) {
      const rid = String(p["review_id"]);
      const list = psByReview.get(rid) ?? [];
      list.push({
        displayAlias: String(p["display_alias"] ?? ""),
        contentText: String(p["content_text"] ?? ""),
      });
      psByReview.set(rid, list);
    }

    const records: ReviewWorkbookRecord[] = rowsRes.rows.map((r) => {
      const id = String(r["id"]);
      return {
        reviewRef: id,
        eventSlug,
        eventTitle,
        trackSlug: String(r["track_slug"] ?? ""),
        trackName: String(r["track_name"] ?? ""),
        workSlug: typeof r["work_slug"] === "string" ? r["work_slug"] : null,
        workTitle: typeof r["work_title"] === "string" ? r["work_title"] : "茶水间",
        judgeDisplayName: String(r["judge_display_name"] ?? ""),
        publishedDateLabel: String(r["created_at"] ?? "").slice(0, 10),
        passVote: (typeof r["pass_vote"] === "string"
          ? r["pass_vote"]
          : null) as ReviewPassVote | null,
        version: Number(r["version"] ?? 1),
        bodyMarkdown: String(r["body_markdown"] ?? ""),
        citations: citByReview.get(id) ?? [],
        postscripts: psByReview.get(id) ?? [],
        secondsCount: Number(r["seconds_count"] ?? 0),
      };
    });

    const bytes = await buildReviewWorkbook(records, {
      mode: "editorial",
      eventTitle,
    });

    return {
      ok: true,
      data: {
        fileName: `${eventSlug}-editorial-reviews.xlsx`,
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

export async function previewEditorialWorkbookImportAction(
  eventSlug: string,
  formData: FormData,
): Promise<ActionResult<WorkbookImportPreviewResult>> {
  const siteCopy = await getResolvedSiteCopyCached();
  try {
    const staff = await requireStaffSession();
    if (!staff) {
      return { ok: false, error: { code: "forbidden", message: siteCopy.errors.unauthorized } };
    }
    const file = formData.get("file");
    if (!(file instanceof File) || file.size === 0 || file.size > 10 * 1024 * 1024) {
      return {
        ok: false,
        error: { code: "invalid_input", message: "请上传 10MB 以内的有效 .xlsx 编务工作簿。" },
      };
    }

    const conflictCheck = await isEventBlindConflictBlocked(
      staff.client,
      eventSlug,
      staff.actor.id,
    );
    if (!conflictCheck.eventId) {
      return { ok: false, error: { code: "not_found", message: siteCopy.errors.notFoundTitle } };
    }
    if (conflictCheck.blocked) {
      return {
        ok: false,
        error: {
          code: "forbidden",
          message: mapEventError(siteCopy.errors.unexpectedErrorDescription, "forbidden"),
        },
      };
    }
    const eventId = conflictCheck.eventId;
    if (!(await canManageEvent(staff.client, staff.actor.id, eventId))) {
      return {
        ok: false,
        error: {
          code: "forbidden",
          message: mapEventError(siteCopy.errors.unexpectedErrorDescription, "forbidden"),
        },
      };
    }

    const bytes = new Uint8Array(await file.arrayBuffer());
    assertZipSafe(inspectZip(bytes));
    const parsed = await parseReviewWorkbook(bytes);

    const [existingRes, tracksRes, withdrawnRes] = await Promise.all([
      staff.client.execute({
        sql: `SELECT r.id, COALESCE(NULLIF(u.profile_nickname,''),r.judge_display_name) AS judge_display_name, r.body_markdown, r.pass_vote, r.version, r.deleted_at
                FROM reviews r
                LEFT JOIN users u ON r.as_self=1 AND u.id=r.reviewer_user_id AND u.status='active' AND u.is_active=1
               WHERE r.event_id = ? AND ${workbookReviewInScope("r")}`,
        args: [eventId],
      }),
      staff.client.execute({
        sql: "SELECT slug, name FROM event_tracks WHERE event_id = ?",
        args: [eventId],
      }),
      staff.client.execute({
        sql: "SELECT r.id FROM reviews r JOIN event_submissions es ON es.id=r.submission_id WHERE r.event_id=? AND es.advancement_status='withdrawn'",
        args: [eventId],
      }),
    ]);
    const withdrawnIds = new Set(withdrawnRes.rows.map((r) => String(r["id"])));

    const existingById = new Map<
      string,
      {
        judgeDisplayName: string;
        bodyMarkdown: string;
        passVote: string | null;
        version: number;
        deleted: boolean;
      }
    >();
    for (const r of existingRes.rows) {
      existingById.set(String(r["id"]), {
        judgeDisplayName: String(r["judge_display_name"] ?? ""),
        bodyMarkdown: String(r["body_markdown"] ?? ""),
        passVote: typeof r["pass_vote"] === "string" ? r["pass_vote"] : null,
        version: Number(r["version"] ?? 1),
        deleted: r["deleted_at"] !== null,
      });
    }

    const trackSlugByName = new Map<string, string>();
    const validTrackSlugs = new Set<string>();
    for (const t of tracksRes.rows) {
      const slug = String(t["slug"]);
      validTrackSlugs.add(slug);
      trackSlugByName.set(String(t["name"]), slug);
    }

    const previewRows: WorkbookDiffPreviewRow[] = [];
    let createCount = 0;
    let updateCount = 0;
    let unchangedCount = 0;
    let errorCount = parsed.errors.length;

    parsed.records.forEach((rec, idx) => {
      const resolvedTrackSlug =
        (rec.trackSlug && validTrackSlugs.has(rec.trackSlug) ? rec.trackSlug : null) ??
        trackSlugByName.get(rec.trackName) ??
        (validTrackSlugs.size === 1 && !rec.trackSlug && !rec.trackName
          ? [...validTrackSlugs][0]
          : undefined) ??
        "";

      if (rec.eventSlug && rec.eventSlug !== eventSlug) {
        errorCount += 1;
        previewRows.push({
          rowIndex: idx + 2,
          reviewRef: rec.reviewRef,
          workSlug: rec.workSlug,
          workTitle: rec.workTitle,
          trackSlug: resolvedTrackSlug,
          trackName: rec.trackName,
          judgeDisplayName: rec.judgeDisplayName,
          passVote: rec.passVote,
          version: rec.version,
          status: "error",
          reason: `工作簿归属活动为 ${rec.eventSlug}，与当前活动 ${eventSlug} 不符`,
          oldBodyMarkdown: "",
          newBodyMarkdown: rec.bodyMarkdown,
        });
        return;
      }

      const existing = existingById.get(rec.reviewRef);
      if (existing || withdrawnIds.has(rec.reviewRef)) {
        if (!existing || existing.deleted) {
          errorCount += 1;
          previewRows.push({
            rowIndex: idx + 2,
            reviewRef: rec.reviewRef,
            workSlug: rec.workSlug,
            workTitle: rec.workTitle,
            trackSlug: resolvedTrackSlug,
            trackName: rec.trackName,
            judgeDisplayName: rec.judgeDisplayName,
            passVote: rec.passVote,
            version: rec.version,
            status: "conflict",
            reason: existing ? "原评议已被软删除，不可覆盖恢复" : "作品已撤稿，原评议仅供查阅",
            oldBodyMarkdown: "",
            newBodyMarkdown: rec.bodyMarkdown,
          });
          return;
        }
        if (existing.version !== rec.version) {
          errorCount += 1;
          previewRows.push({
            rowIndex: idx + 2,
            reviewRef: rec.reviewRef,
            workSlug: rec.workSlug,
            workTitle: rec.workTitle,
            trackSlug: resolvedTrackSlug,
            trackName: rec.trackName,
            judgeDisplayName: rec.judgeDisplayName,
            passVote: rec.passVote,
            version: rec.version,
            status: "conflict",
            reason: `版本冲突：库内为 v${existing.version}，表格为 v${rec.version}`,
            oldBodyMarkdown: existing.bodyMarkdown,
            newBodyMarkdown: rec.bodyMarkdown,
          });
          return;
        }
        if (
          existing.judgeDisplayName !== rec.judgeDisplayName ||
          existing.passVote !== rec.passVote
        ) {
          errorCount += 1;
          previewRows.push({
            rowIndex: idx + 2,
            reviewRef: rec.reviewRef,
            workSlug: rec.workSlug,
            workTitle: rec.workTitle,
            trackSlug: resolvedTrackSlug,
            trackName: rec.trackName,
            judgeDisplayName: rec.judgeDisplayName,
            passVote: rec.passVote,
            version: rec.version,
            status: "conflict",
            reason: EVENT_COPY.workbookIdentityConflict,
            oldBodyMarkdown: existing.bodyMarkdown,
            newBodyMarkdown: rec.bodyMarkdown,
          });
          return;
        }
        if (existing.bodyMarkdown === rec.bodyMarkdown) {
          unchangedCount += 1;
          previewRows.push({
            rowIndex: idx + 2,
            reviewRef: rec.reviewRef,
            workSlug: rec.workSlug,
            workTitle: rec.workTitle,
            trackSlug: resolvedTrackSlug,
            trackName: rec.trackName,
            judgeDisplayName: rec.judgeDisplayName,
            passVote: rec.passVote,
            version: rec.version,
            status: "unchanged",
            reason: null,
            oldBodyMarkdown: existing.bodyMarkdown,
            newBodyMarkdown: rec.bodyMarkdown,
          });
        } else {
          updateCount += 1;
          previewRows.push({
            rowIndex: idx + 2,
            reviewRef: rec.reviewRef,
            workSlug: rec.workSlug,
            workTitle: rec.workTitle,
            trackSlug: resolvedTrackSlug,
            trackName: rec.trackName,
            judgeDisplayName: rec.judgeDisplayName,
            passVote: rec.passVote,
            version: rec.version,
            status: "update",
            reason: null,
            oldBodyMarkdown: existing.bodyMarkdown,
            newBodyMarkdown: rec.bodyMarkdown,
          });
        }
        return;
      }

      if (!resolvedTrackSlug) {
        errorCount += 1;
        previewRows.push({
          rowIndex: idx + 2,
          reviewRef: rec.reviewRef,
          workSlug: rec.workSlug,
          workTitle: rec.workTitle,
          trackSlug: "",
          trackName: rec.trackName,
          judgeDisplayName: rec.judgeDisplayName,
          passVote: rec.passVote,
          version: rec.version,
          status: "error",
          reason: "未能匹配到有效赛道",
          oldBodyMarkdown: "",
          newBodyMarkdown: rec.bodyMarkdown,
        });
        return;
      }

      createCount += 1;
      previewRows.push({
        rowIndex: idx + 2,
        reviewRef: rec.reviewRef,
        workSlug: rec.workSlug,
        workTitle: rec.workTitle,
        trackSlug: resolvedTrackSlug,
        trackName: rec.trackName,
        judgeDisplayName: rec.judgeDisplayName,
        passVote: rec.passVote,
        version: rec.version,
        status: "create",
        reason: null,
        oldBodyMarkdown: "",
        newBodyMarkdown: rec.bodyMarkdown,
      });
    });

    return {
      ok: true,
      data: {
        eventSlug,
        rows: previewRows,
        parseErrors: parsed.errors,
        counts: {
          total: previewRows.length,
          create: createCount,
          update: updateCount,
          unchanged: unchangedCount,
          errors: errorCount,
        },
      },
    };
  } catch {
    return {
      ok: false,
      error: { code: "server_error", message: "解析 .xlsx 文件失败，请确认文件格式有效。" },
    };
  }
}

export async function commitEditorialWorkbookImportAction(options: {
  readonly eventSlug: string;
  readonly rows: readonly WorkbookDiffPreviewRow[];
}): Promise<
  ActionResult<{ readonly created: number; readonly updated: number; readonly skipped: number }>
> {
  const siteCopy = await getResolvedSiteCopyCached();
  try {
    const staff = await requireStaffSession();
    if (!staff) {
      return { ok: false, error: { code: "forbidden", message: siteCopy.errors.unauthorized } };
    }
    const conflictCheck = await isEventBlindConflictBlocked(
      staff.client,
      options.eventSlug,
      staff.actor.id,
    );
    if (!conflictCheck.eventId) {
      return { ok: false, error: { code: "not_found", message: siteCopy.errors.notFoundTitle } };
    }
    if (conflictCheck.blocked) {
      return {
        ok: false,
        error: {
          code: "forbidden",
          message: mapEventError(siteCopy.errors.unexpectedErrorDescription, "forbidden"),
        },
      };
    }
    if (!(await canManageEvent(staff.client, staff.actor.id, conflictCheck.eventId!))) {
      return {
        ok: false,
        error: {
          code: "forbidden",
          message: mapEventError(siteCopy.errors.unexpectedErrorDescription, "forbidden"),
        },
      };
    }

    if (!Array.isArray(options.rows) || options.rows.length > 3000) {
      return {
        ok: false,
        error: { code: "invalid_input", message: "单次工作簿导入行数超出上限（最多 3000 行）。" },
      };
    }

    const parsedActionable: WorkbookDiffPreviewRow[] = [];
    for (const rawRow of options.rows) {
      if (rawRow.status !== "create" && rawRow.status !== "update") continue;
      const checked = validateWorkbookCommitRow(rawRow);
      if (!checked.ok) {
        return {
          ok: false,
          error: {
            code: "invalid_input",
            message: checked.message,
          },
        };
      }
      parsedActionable.push(checked.row);
    }
    const actionable = parsedActionable;
    if (actionable.length === 0) {
      return { ok: true, data: { created: 0, updated: 0, skipped: options.rows.length } };
    }

    const now = new Date();
    const nowIso = now.toISOString();

    const outcome = await withWriteTransaction(staff.client, async (tx) => {
      const evRes = await tx.execute({
        sql: "SELECT id, slug FROM events WHERE slug = ? AND taken_down_at IS NULL LIMIT 1",
        args: [options.eventSlug],
      });
      const ev = evRes.rows[0];
      if (!ev) return null;
      const eventId = String(ev["id"]);

      if (
        !(await canManageEvent(tx, staff.actor.id, eventId)) ||
        (await isAdminEngagedWithEvent(tx, eventId, staff.actor.id))
      )
        return null;
      const [tracksRes, subsRes] = await Promise.all([
        tx.execute({
          sql: "SELECT id, slug FROM event_tracks WHERE event_id = ?",
          args: [eventId],
        }),
        tx.execute({
          sql: `SELECT es.id, es.track_id, w.slug AS work_slug, w.title AS work_title
                  FROM event_submissions es
                  JOIN works w ON w.id = es.work_id
                 WHERE es.event_id = ? AND es.advancement_status <> 'withdrawn'
                   AND w.visibility IN ('published','members_only')
                   AND NOT EXISTS (SELECT 1 FROM work_authors wa WHERE wa.work_id=w.id AND wa.is_revealed=0)`,
          args: [eventId],
        }),
      ]);

      const trackIdBySlug = new Map<string, string>();
      for (const t of tracksRes.rows) trackIdBySlug.set(String(t["slug"]), String(t["id"]));
      const subIdByWorkSlug = new Map<string, string>();
      const subIdByTitle = new Map<string, string | null>();
      for (const sub of subsRes.rows) {
        const trackId = String(sub["track_id"]);
        const titleKey = JSON.stringify([trackId, sub["work_title"]]);
        subIdByWorkSlug.set(JSON.stringify([trackId, sub["work_slug"]]), String(sub["id"]));
        subIdByTitle.set(titleKey, subIdByTitle.has(titleKey) ? null : String(sub["id"]));
      }

      let created = 0;
      let updated = 0;
      let skipped = options.rows.length - actionable.length;

      for (const row of actionable) {
        const bodyHtml = renderReviewBodyHtml(row.newBodyMarkdown);

        if (row.status === "update") {
          const upd = await tx.execute({
            sql: `UPDATE reviews
                     SET edit_history_json=json_insert(edit_history_json,'$[#]',json_object(
                         'version',version,'body',body_markdown,'at',updated_at,'editor',last_editor_id)),
                         last_editor_id=?, body_markdown = ?,
                         body_html = ?,
                         version = version + 1,
                         updated_at = ?
                   WHERE id = ? AND event_id = ? AND version = ? AND deleted_at IS NULL
                     AND ${workbookReviewInScope("reviews")}`,
            args: [
              staff.actor.id,
              row.newBodyMarkdown,
              bodyHtml,
              nowIso,
              row.reviewRef,
              eventId,
              row.version,
            ],
          });
          if (upd.rowsAffected > 0) {
            await rebuildReviewSearchDocument(tx, row.reviewRef, nowIso);
            updated += 1;
          } else skipped += 1;
        } else {
          const trackId = trackIdBySlug.get(row.trackSlug);
          if (!trackId) {
            skipped += 1;
            continue;
          }
          const teaRoom =
            !row.workSlug && (row.workTitle === "" || row.workTitle === EVENT_COPY.tea);
          const submissionId = teaRoom
            ? null
            : row.workSlug
              ? subIdByWorkSlug.get(JSON.stringify([trackId, row.workSlug]))
              : subIdByTitle.get(JSON.stringify([trackId, row.workTitle]));
          if (!teaRoom && !submissionId) {
            skipped += 1;
            continue;
          }
          const dedupHash = createHash("sha256")
            .update(
              `${eventId}:${trackId}:${submissionId ?? "tea"}:${row.judgeDisplayName}:${row.newBodyMarkdown}`,
            )
            .digest("hex");
          const existingDup = await tx.execute({
            sql: `SELECT 1 FROM reviews
                   WHERE event_id = ? AND track_id = ? AND submission_id IS ?
                     AND import_dedup_hash = ? AND deleted_at IS NULL
                   LIMIT 1`,
            args: [eventId, trackId, submissionId ?? null, dedupHash],
          });
          if (existingDup.rows.length > 0) {
            skipped += 1;
            continue;
          }
          const insertId = randomUUID();
          const ins = await tx.execute({
            sql: `INSERT OR IGNORE INTO reviews
                    (id, event_id, track_id, submission_id, judge_id, judge_display_name,
                     reviewer_user_id, body_markdown, body_html, pass_vote,
                     import_dedup_hash, version, deleted_at, updated_at, created_at)
                  VALUES (?, ?, ?, ?, NULL, ?, NULL, ?, ?, ?, ?, 1, NULL, ?, ?)`,
            args: [
              insertId,
              eventId,
              trackId,
              submissionId ?? null,
              row.judgeDisplayName.trim() || "匿名评委",
              row.newBodyMarkdown,
              bodyHtml,
              row.passVote,
              dedupHash,
              nowIso,
              nowIso,
            ],
          });
          if (ins.rowsAffected > 0) {
            await rebuildReviewSearchDocument(tx, insertId, nowIso);
            created += 1;
          } else skipped += 1;
        }
      }

      const tags = [
        cacheTag.event(options.eventSlug),
        cacheTag.searchFacets(),
        cacheTag.publicProfiles(),
        cacheTag.eventsIndex(),
        cacheTag.reviews(eventId),
        cacheTag.reviewsIndex(),
      ];
      const merge = await mergePendingTagsInTransaction(tx, tags, now);
      return { created, updated, skipped, cacheTags: merge.requested };
    });

    if (!outcome) {
      return { ok: false, error: { code: "not_found", message: siteCopy.errors.notFoundTitle } };
    }
    await revalidateBestEffort(outcome.cacheTags);
    return {
      ok: true,
      data: { created: outcome.created, updated: outcome.updated, skipped: outcome.skipped },
    };
  } catch {
    return {
      ok: false,
      error: { code: "server_error", message: siteCopy.errors.unexpectedErrorDescription },
    };
  }
}
