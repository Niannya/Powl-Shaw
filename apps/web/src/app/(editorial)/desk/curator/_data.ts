import "server-only";

import {
  type EventBlindReleaseMode,
  type EventCategory,
  type EventEmblemAssetKey,
  type EventErratumDto,
  type EventStatus,
  type EventVisibilityMode,
  type TrackVariant,
} from "@powlshaw/contracts";
import { requireDeskActor } from "@/app/(editorial)/desk/_data";
import { canManageEvent, canPlanEvents, listManageableEventIds } from "@/server/auth/management";
import type { SessionActor } from "@/server/auth/session";
import { getDatabase } from "@/server/db";
import { readEventLifecycle, eventAllowsIntake } from "@/server/events/lifecycle";
import { isAdminEngagedWithEvent, isAdminEngagedWithWork } from "@/server/events/conflicts";
import { canEditManuscript } from "@/server/works/manuscript-access";

export interface CuratorTrackSummary {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly trackVariant: TrackVariant;
  readonly isOutOfCompBucket: boolean;
  readonly isTeaRoom: boolean;
}

export interface CuratorJudge {
  readonly id: string;
  readonly judgePersonaAlias: string;
  readonly userId: string | null;
  readonly authorId: string | null;
}
export interface CuratorEventRecord {
  readonly judges: readonly CuratorJudge[];
  readonly id: string;
  readonly slug: string;
  readonly title: string;
  readonly category: EventCategory;
  readonly editionNumber: number | null;
  readonly roundCode: string | null;
  readonly status: EventStatus;
  readonly version: number;
  readonly parentEventSlug: string | null;
  readonly blindReleaseMode: EventBlindReleaseMode;
  readonly requireSubmissionAudit: boolean;
  readonly enablePassTicket: boolean;
  readonly visibilityMode: EventVisibilityMode;
  readonly allowOfflineKeywordsDisplay: boolean;
  readonly talkSummaryThreadId: string | null;
  readonly manifestoMarkdown: string;
  readonly writingDeadlineAt: string | null;
  readonly reviewDeadlineAt: string | null;
  readonly emblemAssetKey: EventEmblemAssetKey | null;
  readonly coverNumeral: string | null;
  readonly errata: readonly EventErratumDto[];
  readonly submissionCount: number;
  readonly reviewCount: number;
  readonly longReviewCount: number;
  readonly isEngagedConflict: boolean;
  readonly intakeOpen: boolean;
  readonly reviewOpen: boolean;
  readonly takenDownAt: string | null;
  readonly takenDownReason: string | null;
  readonly tracks: readonly CuratorTrackSummary[];
}

export interface CuratorSubmissionRow {
  readonly submissionId: string;
  readonly workId: string;
  readonly workSlug: string;
  readonly workTitle: string;
  readonly authorDisplay: string;
  readonly trackName: string;
  readonly trackVariant: TrackVariant;
  readonly advancementStatus: "none" | "passed" | "finalist" | "loss_once" | "eliminated";
  readonly manualResultLabel: string;
  readonly passVotes: number;
  readonly failVotes: number;
  readonly abstainVotes: number;
  readonly reviewCount: number;
  readonly longReviewCount: number;
  /** True only when `canEditManuscript` allows this actor into /desk/editor/[id]. */
  readonly canEdit: boolean;
  readonly workVersion: number;
  /** Capability flags are computed server-side; nothing here reveals a sealed body or name. */
  readonly canReleaseBody: boolean;
  readonly canRevealBylines: boolean;
}

export interface CuratorDashboardData {
  readonly actor: SessionActor;
  readonly events: readonly CuratorEventRecord[];
  readonly accounts: readonly { id: string; label: string }[];
  readonly salonThreads: readonly { readonly id: string; readonly title: string }[];
}

export interface CuratorEventDetailData {
  readonly actor: SessionActor;
  readonly event: CuratorEventRecord;
  readonly allEventSlugs: readonly { readonly slug: string; readonly title: string }[];
  readonly submissions: readonly CuratorSubmissionRow[];
  readonly blindConflictLocked: boolean;
}

function parseCapabilities(raw: string): {
  visibilityMode: EventVisibilityMode;
  allowOfflineKeywordsDisplay: boolean;
  talkSummaryThreadId: string | null;
} {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    return {
      visibilityMode:
        parsed["visibilityMode"] === "stage_anonymous" ? "stage_anonymous" : "public_signed",
      allowOfflineKeywordsDisplay: Boolean(parsed["allowOfflineKeywordsDisplay"]),
      talkSummaryThreadId:
        typeof parsed["talkSummaryThreadId"] === "string" &&
        parsed["talkSummaryThreadId"].trim().length > 0
          ? parsed["talkSummaryThreadId"].trim()
          : null,
    };
  } catch {
    return {
      visibilityMode: "public_signed",
      allowOfflineKeywordsDisplay: false,
      talkSummaryThreadId: null,
    };
  }
}

function parseErrata(raw: string): EventErratumDto[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item): item is { reason: string; changesSummary: string } =>
          typeof item === "object" &&
          item !== null &&
          typeof (item as Record<string, unknown>)["reason"] === "string" &&
          typeof (item as Record<string, unknown>)["changesSummary"] === "string",
      )
      .map((item) => ({ reason: item.reason, changesSummary: item.changesSummary }));
  } catch {
    return [];
  }
}

function readNullableFlag(raw: unknown): number | null {
  if (raw === null || raw === undefined) return null;
  const value = Number(raw);
  return Number.isFinite(value) ? value : null;
}

function readNullableText(raw: unknown): string | null {
  return typeof raw === "string" && raw.length > 0 ? raw : null;
}

export async function requireCuratorActor(
  nextPath = "/desk/curator",
): Promise<SessionActor | null> {
  const actor = await requireDeskActor(nextPath);
  if (!(await canPlanEvents((await getDatabase()).client, actor.id))) {
    return null;
  }
  return actor;
}

async function hydrateCuratorEventRow(
  row: Record<string, unknown>,
  slugById: ReadonlyMap<string, string>,
  tracksByEventId: ReadonlyMap<string, CuratorTrackSummary[]>,
  judgesByEventId: ReadonlyMap<string, CuratorJudge[]>,
): Promise<CuratorEventRecord> {
  const id = String(row["id"] ?? "");
  const caps = parseCapabilities(String(row["capabilities_config_json"] ?? "{}"));
  const parentId = typeof row["parent_event_id"] === "string" ? row["parent_event_id"] : null;
  const lifecycle = readEventLifecycle({
    status: String(row["status"] ?? "prep"),
    intake_open: readNullableFlag(row["intake_open"]),
    review_open: readNullableFlag(row["review_open"]),
    taken_down_at: readNullableText(row["taken_down_at"]),
    taken_down_reason: readNullableText(row["taken_down_reason"]),
  });

  return {
    id,
    slug: String(row["slug"] ?? ""),
    title: String(row["title"] ?? ""),
    category: row["category"] === "powlshaw_main" ? "powlshaw_main" : "special_event",
    editionNumber:
      row["edition_number"] === null || row["edition_number"] === undefined
        ? null
        : Number(row["edition_number"]),
    roundCode: typeof row["round_code"] === "string" ? row["round_code"] : null,
    status: String(row["status"] ?? "prep") as EventStatus,
    version: Number(row["version"] ?? 1),
    parentEventSlug: parentId ? (slugById.get(parentId) ?? null) : null,
    blindReleaseMode: row["blind_release_mode"] === "at_deadline" ? "at_deadline" : "immediate",
    requireSubmissionAudit: Number(row["require_submission_audit"] ?? 0) === 1,
    enablePassTicket: Number(row["enable_pass_ticket"] ?? 0) === 1,
    visibilityMode: caps.visibilityMode,
    allowOfflineKeywordsDisplay: caps.allowOfflineKeywordsDisplay,
    talkSummaryThreadId: caps.talkSummaryThreadId,
    manifestoMarkdown: String(row["manifesto_markdown"] ?? ""),
    writingDeadlineAt:
      typeof row["writing_deadline_at"] === "string" ? row["writing_deadline_at"] : null,
    reviewDeadlineAt:
      typeof row["review_deadline_at"] === "string" ? row["review_deadline_at"] : null,
    emblemAssetKey: (typeof row["emblem_asset_key"] === "string"
      ? row["emblem_asset_key"]
      : null) as EventEmblemAssetKey | null,
    coverNumeral: typeof row["cover_numeral"] === "string" ? row["cover_numeral"] : null,
    errata: parseErrata(String(row["errata_log_json"] ?? "[]")),
    submissionCount: Number(row["submission_count"] ?? 0),
    reviewCount: Number(row["review_count"] ?? 0),
    longReviewCount: Number(row["long_review_count"] ?? 0),
    isEngagedConflict: false,
    intakeOpen: eventAllowsIntake({
      status: String(row["status"] ?? "prep"),
      intake_open: readNullableFlag(row["intake_open"]),
    }),
    reviewOpen: lifecycle.reviewOpen,
    takenDownAt: lifecycle.takenDownAt,
    takenDownReason: lifecycle.takenDownReason,
    tracks: tracksByEventId.get(id) ?? [],
    judges: judgesByEventId.get(id) ?? [],
  };
}

export async function loadCuratorDashboardData(actor: SessionActor): Promise<CuratorDashboardData> {
  const handle = await getDatabase();
  const client = handle.client;

  // Authorization is resolved in the database, never from the URL or the client.
  const manageableIds = await listManageableEventIds(client, actor.id);

  if (!(await canPlanEvents(client, actor.id)))
    return { actor, events: [], salonThreads: [], accounts: [] };
  const accounts = (
    await client.execute(`SELECT id, profile_nickname,public_profile_slug FROM users
    WHERE status='active' AND is_active=1 ORDER BY profile_nickname, public_profile_slug`)
  ).rows.map((row) => ({
    id: String(row["id"]),
    label: `${row["profile_nickname"]} · ${row["public_profile_slug"]}`,
  }));
  const threadsRes = await client.execute({
    sql: `SELECT id, title
            FROM salon_posts
           WHERE channel = 'threads' AND deleted_at IS NULL AND title IS NOT NULL
           ORDER BY created_at DESC
           LIMIT 40`,
    args: [],
  });

  const events: CuratorEventRecord[] = [];

  if (manageableIds.length > 0) {
    const placeholders = manageableIds.map(() => "?").join(", ");

    const [eventsRes, tracksRes] = await Promise.all([
      client.execute({
        sql: `SELECT e.*,
                     (SELECT COUNT(*) FROM event_submissions es
                       WHERE es.event_id = e.id AND es.advancement_status <> 'withdrawn') AS submission_count,
                     (SELECT COUNT(*) FROM reviews r
                       WHERE r.event_id = e.id AND r.deleted_at IS NULL AND (r.submission_id IS NULL OR EXISTS(SELECT 1 FROM event_submissions es WHERE es.id=r.submission_id AND es.track_id=r.track_id AND es.event_id=e.id AND es.advancement_status<>'withdrawn'))) AS review_count,
                     (SELECT COUNT(*) FROM reviews r
                       WHERE r.event_id = e.id AND r.deleted_at IS NULL AND (r.submission_id IS NULL OR EXISTS(SELECT 1 FROM event_submissions es WHERE es.id=r.submission_id AND es.track_id=r.track_id AND es.event_id=e.id AND es.advancement_status<>'withdrawn')) AND r.is_long_review = 1) AS long_review_count
                FROM events e
               WHERE e.id IN (${placeholders})
               ORDER BY e.created_at DESC, e.sort_order DESC
               `,
        args: manageableIds,
      }),
      client.execute({
        sql: `SELECT id, event_id, slug, name, track_variant, is_out_of_comp_bucket, is_tea_room
                FROM event_tracks
               WHERE event_id IN (${placeholders})
               ORDER BY sort_order ASC, slug ASC`,
        args: manageableIds,
      }),
    ]);

    const judgesByEventId = new Map<string, CuratorJudge[]>();
    const judgesRes = await client.execute({
      sql: `SELECT id,event_id,user_id,author_id,judge_persona_alias FROM event_judges
        WHERE event_id IN (${placeholders}) AND trim(judge_persona_alias)<>''
        ORDER BY sort_order,created_at,id`,
      args: manageableIds,
    });
    for (const row of judgesRes.rows) {
      const eventId = String(row["event_id"]);
      const list = judgesByEventId.get(eventId) ?? [];
      list.push({
        id: String(row["id"]),
        userId: readNullableText(row["user_id"]),
        authorId: readNullableText(row["author_id"]),
        judgePersonaAlias: String(row["judge_persona_alias"]),
      });
      judgesByEventId.set(eventId, list);
    }
    const slugById = new Map<string, string>();
    for (const r of eventsRes.rows) {
      slugById.set(String(r["id"]), String(r["slug"]));
    }

    const tracksByEventId = new Map<string, CuratorTrackSummary[]>();
    for (const r of tracksRes.rows) {
      const evId = String(r["event_id"]);
      const list = tracksByEventId.get(evId) ?? [];
      list.push({
        id: String(r["id"]),
        slug: String(r["slug"]),
        name: String(r["name"]),
        trackVariant: String(r["track_variant"]) as TrackVariant,
        isOutOfCompBucket: Number(r["is_out_of_comp_bucket"] ?? 0) === 1,
        isTeaRoom: Number(r["is_tea_room"] ?? 0) === 1,
      });
      tracksByEventId.set(evId, list);
    }

    for (const r of eventsRes.rows) {
      events.push(
        await hydrateCuratorEventRow(
          r as Record<string, unknown>,
          slugById,
          tracksByEventId,
          judgesByEventId,
        ),
      );
    }
  }

  const salonThreads = threadsRes.rows.map((r) => ({
    id: String(r["id"]),
    title: String(r["title"] ?? ""),
  }));

  return { actor, events, salonThreads, accounts };
}

export async function loadCuratorEventDetailData(
  actor: SessionActor,
  eventSlug: string,
  loaded?: CuratorDashboardData,
): Promise<CuratorEventDetailData | null> {
  const dashboard = loaded ?? (await loadCuratorDashboardData(actor));
  const event = dashboard.events.find((e) => e.slug === eventSlug);
  if (!event) return null;

  const handle = await getDatabase();
  const client = handle.client;

  // The page-level gate is never a substitute for write-side checks; both read
  // and every server action re-verify the same per-event grant.
  if (!(await canManageEvent(client, actor.id, event.id))) return null;

  const blindConflictLocked = await isAdminEngagedWithEvent(client, event.id, actor.id);
  if (blindConflictLocked || event.takenDownAt)
    return { actor, event, allEventSlugs: [], submissions: [], blindConflictLocked };
  const visibilitySql =
    "w.visibility IN ('published', 'members_only', 'submitted_sealed', 'pending_review')";

  const subRes = await client.execute({
    sql: `SELECT es.id AS submission_id, es.advancement_status, es.manual_result_label,
                 et.name AS track_name, et.track_variant,
                 w.id AS work_id, w.slug AS work_slug, w.title AS work_title,
                 w.visibility AS work_visibility, w.version AS work_version,
                 (SELECT COUNT(*) FROM reviews r WHERE r.submission_id = es.id AND r.track_id=es.track_id AND r.event_id=es.event_id AND r.deleted_at IS NULL) AS review_count,
                 (SELECT COUNT(*) FROM reviews r WHERE r.submission_id = es.id AND r.track_id=es.track_id AND r.event_id=es.event_id AND r.deleted_at IS NULL AND r.is_long_review = 1) AS long_review_count,
                 (SELECT COUNT(*) FROM reviews r WHERE r.submission_id = es.id AND r.track_id=es.track_id AND r.event_id=es.event_id AND r.deleted_at IS NULL AND r.pass_vote = 'pass') AS pass_votes,
                 (SELECT COUNT(*) FROM reviews r WHERE r.submission_id = es.id AND r.track_id=es.track_id AND r.event_id=es.event_id AND r.deleted_at IS NULL AND r.pass_vote = 'fail') AS fail_votes,
                 (SELECT COUNT(*) FROM reviews r WHERE r.submission_id = es.id AND r.track_id=es.track_id AND r.event_id=es.event_id AND r.deleted_at IS NULL AND r.pass_vote = 'abstain') AS abstain_votes
            FROM event_submissions es
            JOIN event_tracks et ON et.id = es.track_id
            JOIN works w ON w.id = es.work_id
           WHERE es.event_id = ?
             AND es.advancement_status <> 'withdrawn'
             AND ${visibilitySql}
           ORDER BY et.sort_order ASC, pass_votes DESC, review_count DESC, w.title ASC
           `,
    args: [event.id],
  });

  const workIds = subRes.rows.map((r) => String(r["work_id"]));
  const authorLabelByWork = new Map<string, string>();
  const visibilityByWork = new Map<string, string>();
  for (const r of subRes.rows) {
    visibilityByWork.set(String(r["work_id"]), String(r["work_visibility"] ?? ""));
  }

  const creditStats = new Map<
    string,
    { total: number; revealed: number; ownerUserId: string | null }
  >();
  if (workIds.length > 0) {
    const placeholders = workIds.map(() => "?").join(", ");
    const credRes = await client.execute({
      sql: `SELECT wa.work_id, wa.is_revealed, wa.stage_alias_code, wa.role,
                   a.display_name, a.claimed_by_user_id
              FROM work_authors wa
              JOIN authors a ON a.id = wa.author_id
             WHERE wa.work_id IN (${placeholders})
             ORDER BY wa.sort_order ASC`,
      args: workIds,
    });
    const buckets = new Map<string, string[]>();

    for (const r of credRes.rows) {
      const cw = String(r["work_id"]);
      const stat = creditStats.get(cw) ?? { total: 0, revealed: 0, ownerUserId: null };
      stat.total += 1;
      if (Number(r["is_revealed"] ?? 0) === 1) stat.revealed += 1;
      if (String(r["role"] ?? "") === "owner") {
        const claimed = r["claimed_by_user_id"];
        stat.ownerUserId = typeof claimed === "string" ? claimed : null;
      }
      creditStats.set(cw, stat);
      const wid = String(r["work_id"]);
      const revealed = Number(r["is_revealed"] ?? 0) === 1;
      const visibility = visibilityByWork.get(wid) ?? "";
      // Sealed/hidden works never carry a real byline to the editorial client,
      // even if `is_revealed` was set by an earlier release. Only works that are
      // already public (or members-only) may surface `authors.display_name`.
      const bylineIsPublic = visibility === "published" || visibility === "members_only";
      const displayName = String(r["display_name"] ?? "").trim();
      const label =
        revealed && bylineIsPublic && displayName.length > 0
          ? displayName
          : String(r["stage_alias_code"] ?? "").trim() || "—";
      const list = buckets.get(wid) ?? [];
      list.push(label);
      buckets.set(wid, list);
    }
    for (const [wid, names] of buckets) {
      authorLabelByWork.set(wid, names.join(" · "));
    }
  }

  const editableByWork = new Map<string, boolean>();
  const conflicted = new Set<string>();
  await Promise.all(
    [...new Set(workIds)].map(async (workId) => {
      const stats = creditStats.get(workId);
      if (
        (visibilityByWork.get(workId) === "submitted_sealed" ||
          (stats && stats.total > stats.revealed)) &&
        (await isAdminEngagedWithWork(client, workId, actor.id))
      ) {
        conflicted.add(workId);
        return;
      }
      editableByWork.set(workId, await canEditManuscript(client, workId, actor.id));
    }),
  );
  const submissions: CuratorSubmissionRow[] = subRes.rows
    .filter((r) => !conflicted.has(String(r["work_id"])))
    .map((r) => {
      const rawAdv = String(r["advancement_status"] ?? "none");
      const advancementStatus: CuratorSubmissionRow["advancementStatus"] =
        rawAdv === "passed" ||
        rawAdv === "finalist" ||
        rawAdv === "loss_once" ||
        rawAdv === "eliminated"
          ? rawAdv
          : "none";
      const workId = String(r["work_id"]);
      const visibility = String(r["work_visibility"] ?? "");
      const stats = creditStats.get(workId) ?? { total: 0, revealed: 0, ownerUserId: null };
      return {
        submissionId: String(r["submission_id"]),
        workId: String(r["work_id"]),
        workSlug: String(r["work_slug"]),
        workTitle: String(r["work_title"]),
        authorDisplay: authorLabelByWork.get(String(r["work_id"])) ?? "—",
        trackName: String(r["track_name"]),
        trackVariant: String(r["track_variant"]) as TrackVariant,
        advancementStatus,
        manualResultLabel:
          typeof r["manual_result_label"] === "string" ? r["manual_result_label"] : "",
        passVotes: Number(r["pass_votes"] ?? 0),
        failVotes: Number(r["fail_votes"] ?? 0),
        abstainVotes: Number(r["abstain_votes"] ?? 0),
        reviewCount: Number(r["review_count"] ?? 0),
        longReviewCount: Number(r["long_review_count"] ?? 0),
        canEdit: editableByWork.get(workId) ?? false,
        workVersion: Number(r["work_version"] ?? 0),
        canReleaseBody: visibility === "submitted_sealed",
        canRevealBylines: visibility === "published" && stats.total > stats.revealed,
      };
    });

  return {
    actor,
    event,
    allEventSlugs: dashboard.events.map((e) => ({ slug: e.slug, title: e.title })),
    submissions,
    blindConflictLocked,
  };
}
