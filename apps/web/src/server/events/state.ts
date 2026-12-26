/** D76–D78. All event edits are authorized, versioned and atomic. */
import { randomUUID } from "node:crypto";

import {
  cacheTag,
  validateEventCapabilities,
  upsertEventInputSchema,
  type CacheTag,
  type EventStatus,
  type UpsertEventInput,
  type AppendEventErratumInput,
} from "@powlshaw/contracts";

import { withWriteTransaction } from "../auth/identity.ts";
import { canPlanEvents } from "../auth/management.ts";
import { recordAdminAuditLog } from "../admin/audit.ts";
import { mergePendingTagsInTransaction } from "../cache/pending-tags.ts";
import type { LibsqlClient } from "../db/index.ts";
import { eventAllowsIntake, eventAllowsReview } from "./lifecycle.ts";

export type EventWriteErrorCode =
  | "invalid_input"
  | "forbidden"
  | "not_found"
  | "version_conflict"
  | "invalid_transition"
  | "track_in_use"
  | "judge_in_use"
  | "invalid_judge"
  | "duplicate_track"
  | "duplicate_judge"
  | "reserved_slug"
  | "deferred_dimension"
  | "slug_taken"
  | "active_edition"
  | "duplicate_round"
  | "edition_exists"
  | "invalid_round"
  | "parent_not_found";

export interface EventWriteFailure {
  readonly ok: false;
  readonly code: EventWriteErrorCode;
  readonly status: number;
  readonly currentVersion?: number;
  readonly reason?: string;
}

export function eventWriteFailure(
  code: EventWriteErrorCode,
  status: number,
  extra: { currentVersion?: number; reason?: string } = {},
): EventWriteFailure {
  return { ok: false, code, status, ...extra };
}

type Executor = Pick<LibsqlClient, "execute">;

type EventStateRow = {
  readonly id: string;
  readonly slug: string;
  readonly status: EventStatus;
  readonly version: number;
  readonly parent_event_id: string | null;
  readonly title: string;
  readonly round_code: string | null;
  readonly category: "powlshaw_main" | "special_event";
  readonly edition_number: number | null;
  readonly intake_open: number | null;
  readonly review_open: number | null;
  readonly taken_down_at: string | null;
  readonly taken_down_reason: string | null;
  readonly writing_deadline_at: string | null;
  readonly review_deadline_at: string | null;
  readonly errata_log_json: string;
};

const UTC_MS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

/** `05 §2` UTC guard: every persisted deadline is an ISO string with millisecond precision. */
export function normalizeUtcMilliseconds(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  if (!UTC_MS.test(value)) return null;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return null;
  const iso = parsed.toISOString();
  return iso === value ? iso : null;
}

async function loadEventBySlug(
  tx: Pick<LibsqlClient, "execute">,
  slug: string,
  eventId?: string,
): Promise<EventStateRow | null> {
  const result = await tx.execute({
    sql: `SELECT id, slug, title, round_code, status, version, parent_event_id, category, edition_number,
                 intake_open, review_open,
                 taken_down_at, taken_down_reason, writing_deadline_at,
                 review_deadline_at, errata_log_json
            FROM events WHERE ${eventId ? "id" : "slug"} = ? LIMIT 1`,
    args: [eventId ?? slug],
  });
  const row = result.rows[0];
  if (!row) return null;
  return row as unknown as EventStateRow;
}

function readCapabilities(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

function assertCapabilities(text: string): EventWriteFailure | null {
  const parsed = readCapabilities(text);
  const result = validateEventCapabilities(parsed);
  if (result.ok) return null;
  return eventWriteFailure("deferred_dimension", 400, { reason: result.reason });
}

function eventTags(slug: string, eventId: string): CacheTag[] {
  return [
    cacheTag.event(slug),
    cacheTag.eventsIndex(),
    cacheTag.reviewsIndex(),
    cacheTag.reviews(eventId),
    cacheTag.home(),
    cacheTag.feed(),
    cacheTag.searchFacets(),
    cacheTag.publicProfiles(),
    cacheTag.salon("folios"),
  ];
}

function dedupeTags(tags: readonly string[]): CacheTag[] {
  return [...new Set(tags)] as CacheTag[];
}

async function mergeEventTags(
  tx: Executor,
  slug: string,
  id: string,
  now: Date,
  previousSlug?: string,
  extraParentIds: readonly (string | null | undefined)[] = [],
) {
  const tags = eventTags(slug, id);
  if (previousSlug && previousSlug !== slug) tags.push(cacheTag.event(previousSlug));
  const works = await tx.execute({
    sql: "SELECT w.slug FROM works w JOIN event_submissions es ON es.work_id = w.id WHERE es.event_id = ?",
    args: [id],
  });
  for (const row of works.rows) tags.push(cacheTag.work(String(row["slug"])));
  const parentIds = [...new Set(extraParentIds.filter((p): p is string => Boolean(p)))];
  for (const pid of parentIds) {
    const pRes = await tx.execute({
      sql: "SELECT slug FROM events WHERE id = ? LIMIT 1",
      args: [pid],
    });
    const pSlug = pRes.rows[0]?.["slug"];
    if (typeof pSlug === "string" && pSlug.length > 0) {
      tags.push(cacheTag.event(pSlug));
    }
    tags.push(cacheTag.reviews(pid));
  }
  return mergePendingTagsInTransaction(tx, dedupeTags(tags), now);
}

export interface EventWriteSuccessBase {
  readonly eventId: string;
  readonly eventSlug: string;
  readonly status: EventStatus;
  readonly version: number;
  readonly cacheTags: readonly CacheTag[];
}

export interface CreateEventSuccess extends EventWriteSuccessBase {
  readonly ok: true;
}

export interface EventAdvanceSuccess extends EventWriteSuccessBase {
  readonly ok: true;
  readonly revealedWorks: number;
  readonly releasedWorks: number;
}

export type CreateEventOutcome = CreateEventSuccess | EventWriteFailure;
export type UpdateEventOutcome = CreateEventSuccess | EventWriteFailure;
export type AdvanceEventOutcome = EventAdvanceSuccess | EventWriteFailure;
export type AppendErratumOutcome =
  (EventWriteSuccessBase & { ok: true; errataCount: number }) | EventWriteFailure;

export interface AdvanceEventParams {
  readonly actorId: string;
  readonly eventSlug: string;
  readonly targetStatus: EventStatus;
  readonly expectedVersion: number;
  readonly now?: Date;
}

const stages = new Set<EventStatus>(["prep", "writing", "review", "talk", "archived"]);

export async function setEventStatus(
  client: LibsqlClient,
  params: AdvanceEventParams,
): Promise<AdvanceEventOutcome> {
  if (!stages.has(params.targetStatus)) return eventWriteFailure("invalid_input", 400);
  const outcome = await changeLifecycle(
    client,
    params,
    { status: params.targetStatus },
    params.now,
  );
  return outcome.ok ? { ...outcome, revealedWorks: 0, releasedWorks: 0 } : outcome;
}

export const advanceEvent = setEventStatus;

type Track = NonNullable<UpsertEventInput["tracks"]>[number];
type Judge = NonNullable<UpsertEventInput["judges"]>[number];

function duplicates(values: readonly (string | null | undefined)[]): boolean {
  const present = values.filter(Boolean);
  return new Set(present).size !== present.length;
}

/** Build the roster before the first write. No partial event survives a rejected edit. */
async function planRoster(tx: Executor, id: string, input: UpsertEventInput, now: Date) {
  const tracks = input.tracks;
  const judges = input.judges;
  const orphanTracks: string[] = [];
  const orphanJudges: string[] = [];
  const judgeIds = new Map<Judge, string>();
  if (tracks) {
    if (duplicates(tracks.map((t) => t.id)) || duplicates(tracks.map((t) => t.slug)))
      return eventWriteFailure("duplicate_track", 400);
    const existing = await tx.execute({
      sql: `SELECT t.id, EXISTS(SELECT 1 FROM event_submissions WHERE track_id = t.id)
                   OR EXISTS(SELECT 1 FROM reviews WHERE track_id = t.id) AS used
              FROM event_tracks t WHERE t.event_id = ?`,
      args: [id],
    });
    const retained = new Set(tracks.map((t) => t.id).filter(Boolean));
    for (const row of existing.rows) {
      const trackId = String(row["id"]);
      if (retained.delete(trackId)) continue;
      if (row["used"]) return eventWriteFailure("track_in_use", 409);
      orphanTracks.push(trackId);
    }
    if (retained.size) return eventWriteFailure("invalid_input", 400);
  }
  if (judges) {
    if (duplicates(judges.map((j) => j.id)) || duplicates(judges.map((j) => j.userId)))
      return eventWriteFailure("duplicate_judge", 400);
    const existing = await tx.execute({
      sql: `SELECT j.id, j.user_id, j.author_id, j.judge_persona_alias,
                   EXISTS(SELECT 1 FROM reviews WHERE judge_id = j.id)
                   OR EXISTS(SELECT 1 FROM review_seconds WHERE judge_id = j.id) AS used
              FROM event_judges j WHERE j.event_id = ?`,
      args: [id],
    });
    const retained = new Map(judges.filter((j) => j.id).map((j) => [j.id, j]));
    for (const row of existing.rows) {
      const judgeId = String(row["id"]);
      if (!row["judge_persona_alias"]) {
        // A seconds-only sentinel can become a real appointment without losing its FK.
        const match = judges.find((j) => j.userId && j.userId === row["user_id"]);
        if (match?.id) return eventWriteFailure("judge_in_use", 409);
        if (match) judgeIds.set(match, judgeId);
        continue;
      }
      const judge = retained.get(judgeId);
      if (
        row["used"] &&
        (!judge ||
          (judge.userId ?? null) !== row["user_id"] ||
          (judge.authorId ?? null) !== row["author_id"])
      )
        return eventWriteFailure("judge_in_use", 409);
      if (judge) {
        retained.delete(judgeId);
        judgeIds.set(judge, judgeId);
      } else orphanJudges.push(judgeId);
    }
    if (retained.size) return eventWriteFailure("invalid_input", 400);
    for (const j of judges) {
      const prev = existing.rows.find((r) => r["id"] === j.id);
      if (
        prev &&
        prev["user_id"] === (j.userId ?? null) &&
        prev["author_id"] === (j.authorId ?? null)
      )
        continue;
      if (j.userId || j.authorId) {
        const valid = await tx.execute({
          sql: `SELECT 1 WHERE (? IS NULL OR EXISTS (
            SELECT 1 FROM users WHERE id = ? AND status = 'active' AND is_active = 1
          )) AND (? IS NULL OR EXISTS (
            SELECT 1 FROM authors WHERE id = ? AND (? IS NULL OR claimed_by_user_id = ?)
          ))`,
          args: [
            j.userId ?? null,
            j.userId ?? null,
            j.authorId ?? null,
            j.authorId ?? null,
            j.userId ?? null,
            j.userId ?? null,
          ],
        });
        if (!valid.rows.length) return eventWriteFailure("invalid_judge", 400);
      }
    }
  }
  return {
    ok: true as const,
    async apply() {
      // Free unique keys before swapping two slugs or two unreferenced appointments.
      for (const trackId of orphanTracks) {
        await tx.execute({
          sql: "DELETE FROM event_tracks WHERE event_id = ? AND id = ?",
          args: [id, trackId],
        });
      }
      if (tracks?.some((t) => t.id))
        await tx.execute({
          sql: "UPDATE event_tracks SET slug = lower(hex(randomblob(16))) WHERE event_id = ?",
          args: [id],
        });
      for (const [order, t] of (tracks ?? []).entries()) await saveTrack(tx, id, t, order);
      for (const judgeId of orphanJudges) {
        await tx.execute({
          sql: "DELETE FROM event_judges WHERE event_id = ? AND id = ?",
          args: [id, judgeId],
        });
      }
      if (judges?.some((j) => j.id))
        await tx.execute({
          sql: "UPDATE event_judges SET user_id = NULL WHERE event_id = ? AND judge_persona_alias <> ''",
          args: [id],
        });
      for (const [order, j] of (judges ?? []).entries()) {
        const judgeId = judgeIds.get(j);
        const fields = [j.userId ?? null, j.authorId ?? null, j.judgePersonaAlias, order];
        await tx.execute(
          judgeId
            ? {
                sql: "UPDATE event_judges SET user_id=?, author_id=?, judge_persona_alias=?, sort_order=? WHERE event_id=? AND id=?",
                args: [...fields, id, judgeId],
              }
            : {
                sql: "INSERT INTO event_judges (user_id,author_id,judge_persona_alias,sort_order,event_id,id,created_at) VALUES(?,?,?,?,?,?,?)",
                args: [...fields, id, randomUUID(), now.toISOString()],
              },
        );
      }
    },
  };
}

async function saveTrack(tx: Executor, eventId: string, t: Track, order: number) {
  const fields = [
    t.slug,
    t.name,
    t.trackVariant ?? "special",
    Number(t.isOutOfCompBucket ?? false),
    Number(t.isTeaRoom ?? false),
    order,
    eventId,
  ];
  await tx.execute(
    t.id
      ? {
          sql: "UPDATE event_tracks SET slug=?,name=?,track_variant=?,is_out_of_comp_bucket=?,is_tea_room=?,sort_order=? WHERE event_id=? AND id=?",
          args: [...fields, t.id],
        }
      : {
          sql: `INSERT INTO event_tracks
             (slug,name,track_variant,is_out_of_comp_bucket,is_tea_room,sort_order,event_id,id)
           VALUES(?,?,?,?,?,?,?,?)`,
          args: [...fields, randomUUID()],
        },
  );
}

export async function createEvent(
  client: LibsqlClient,
  actorId: string,
  input: UpsertEventInput,
  now = new Date(),
): Promise<CreateEventOutcome> {
  const capabilitiesJson = JSON.stringify(input.capabilities ?? {});
  const deferred = assertCapabilities(capabilitiesJson);
  if (deferred) return deferred;
  return saveEvent(client, actorId, input, "create", now);
}

export async function updateEvent(
  client: LibsqlClient,
  actorId: string,
  input: UpsertEventInput & { expectedVersion: number },
  now = new Date(),
): Promise<UpdateEventOutcome> {
  const capabilitiesJson = JSON.stringify(input.capabilities ?? {});
  const deferred = assertCapabilities(capabilitiesJson);
  if (deferred) return deferred;
  return saveEvent(client, actorId, input, "edit", now);
}

// Always run under the same write lock as publication, rollback or restoration.
async function conflictingEdition(tx: Executor, edition: number) {
  const result = await tx.execute({
    sql: "SELECT 1 FROM events WHERE category='powlshaw_main' AND edition_number IS NOT ? AND taken_down_at IS NULL AND status<>'archived' LIMIT 1",
    args: [edition],
  });
  return result.rows.length !== 0;
}

// Give each round independent submission, review and roster keys. Copy the initial
// track layout only. No manuscripts, votes, assignments or deadlines move with it.
async function appendRounds(
  tx: Executor,
  id: string,
  names: string[],
  now: Date,
  isMain: boolean,
  seriesRootId: string | null,
) {
  if (!names.length) return;
  if (isMain) {
    await tx.execute({
      sql: "INSERT INTO events(id,slug,title,category,edition_number,round_code,status,intake_open,review_open,require_submission_audit,enable_pass_ticket,capabilities_config_json,sort_order,created_at) SELECT lower(hex(randomblob(16))), 'round-' || lower(hex(randomblob(12))), e.title,e.category,e.edition_number,j.value,'prep',0,0,e.require_submission_audit,e.enable_pass_ticket,e.capabilities_config_json,(SELECT COALESCE(MAX(sort_order), 0) FROM events WHERE category=e.category AND edition_number=e.edition_number)+1+j.key,? FROM events e CROSS JOIN json_each(?) j WHERE e.id=?",
      args: [now.toISOString(), JSON.stringify(names), id],
    });
    await tx.execute({
      sql: "INSERT INTO event_tracks(id,event_id,slug,name,track_variant,is_out_of_comp_bucket,is_tea_room,sort_order) SELECT lower(hex(randomblob(16))),r.id,t.slug,t.name,t.track_variant,t.is_out_of_comp_bucket,t.is_tea_room,t.sort_order FROM event_tracks t JOIN events src ON src.id=t.event_id JOIN events r ON r.category=src.category AND r.edition_number=src.edition_number WHERE src.id=? AND r.round_code IN(SELECT value FROM json_each(?)) AND NOT EXISTS (SELECT 1 FROM event_tracks existing WHERE existing.event_id = r.id AND existing.slug = t.slug)",
      args: [id, JSON.stringify(names)],
    });
    return;
  }
  const rootId = seriesRootId ?? id;
  await tx.execute({
    sql: `INSERT INTO events(id,parent_event_id,slug,title,category,edition_number,round_code,status,intake_open,review_open,require_submission_audit,enable_pass_ticket,capabilities_config_json,emblem_asset_key,cover_numeral,sort_order,created_at)
          SELECT lower(hex(randomblob(16))), ?, 'round-' || lower(hex(randomblob(12))), e.title, e.category, e.edition_number, j.value, 'prep', 0, 0, e.require_submission_audit, e.enable_pass_ticket, e.capabilities_config_json, e.emblem_asset_key, e.cover_numeral,
                 (SELECT COALESCE(MAX(sort_order), 0) FROM events WHERE id = ? OR parent_event_id = ?) + 1 + j.key, ?
            FROM events e CROSS JOIN json_each(?) j WHERE e.id = ?`,
    args: [rootId, rootId, rootId, now.toISOString(), JSON.stringify(names), id],
  });
  await tx.execute({
    sql: `INSERT INTO event_tracks(id,event_id,slug,name,track_variant,is_out_of_comp_bucket,is_tea_room,sort_order)
          SELECT lower(hex(randomblob(16))), r.id, t.slug, t.name, t.track_variant, t.is_out_of_comp_bucket, t.is_tea_room, t.sort_order
            FROM event_tracks t
            JOIN events r ON r.parent_event_id = ?
           WHERE t.event_id = ?
             AND r.round_code IN (SELECT value FROM json_each(?))
             AND NOT EXISTS (SELECT 1 FROM event_tracks existing WHERE existing.event_id = r.id AND existing.slug = t.slug)`,
    args: [rootId, id, JSON.stringify(names)],
  });
}

async function saveEvent(
  client: LibsqlClient,
  actorId: string,
  raw: UpsertEventInput,
  mode: "create" | "edit",
  now: Date,
): Promise<CreateEventOutcome> {
  const parsed = upsertEventInputSchema.safeParse(raw);
  if (!parsed.success) return eventWriteFailure("invalid_input", 400);
  const input = parsed.data;
  if (input.slug === "current") return eventWriteFailure("reserved_slug", 400);
  if (!input.title.trim()) return eventWriteFailure("invalid_input", 400);
  return withWriteTransaction(client, async (tx) => {
    if (!(await canPlanEvents(tx, actorId))) return eventWriteFailure("forbidden", 403);
    const event = mode === "edit" ? await loadEventBySlug(tx, input.slug, input.eventId) : null;
    if (mode === "edit" && (!event || event.taken_down_at !== null))
      return eventWriteFailure("not_found", 404);
    if (event && event.version !== input.expectedVersion)
      return eventWriteFailure("version_conflict", 409, { currentVersion: event.version });
    const id = event?.id ?? randomUUID();
    const existing = await tx.execute({
      sql: "SELECT 1 FROM events WHERE slug = ? AND id <> ?",
      args: [input.slug, id],
    });
    if (existing.rows.length) return eventWriteFailure("slug_taken", 409);
    let parentId: string | null = null;
    if (input.parentEventSlug) {
      const parent = await loadEventBySlug(tx, input.parentEventSlug);
      if (!parent || (parent.taken_down_at && parent.id !== event?.parent_event_id))
        return eventWriteFailure("parent_not_found", 400);
      // D91: parent and child must share the same category, and series nesting is strictly 1-level deep.
      if (parent.category !== input.category || parent.parent_event_id !== null) {
        return eventWriteFailure("invalid_input", 400);
      }
      if (event) {
        const hasChildren = await tx.execute({
          sql: "SELECT 1 FROM events WHERE parent_event_id = ? LIMIT 1",
          args: [id],
        });
        if (hasChildren.rows.length > 0) return eventWriteFailure("invalid_input", 400);
      }
      const cycle = await tx.execute({
        sql: `WITH RECURSIVE ancestors(id) AS (SELECT ? UNION
          SELECT e.parent_event_id FROM events e JOIN ancestors a ON e.id=a.id WHERE e.parent_event_id IS NOT NULL)
          SELECT 1 FROM ancestors WHERE id=?`,
        args: [parent.id, id],
      });
      if (cycle.rows.length) return eventWriteFailure("invalid_input", 400);
      parentId = parent.id;
    }
    const additional = input.additionalRounds ?? [];
    const round = input.roundCode?.trim() || null;
    const main = input.category === "powlshaw_main";
    const status = input.status ?? event?.status ?? "prep";
    if (
      event &&
      event.edition_number !== null &&
      (event.category !== input.category || (main && event.edition_number !== input.editionNumber))
    )
      return eventWriteFailure("invalid_round", 400);
    if (additional.length && main && (!round || input.editionNumber === null))
      return eventWriteFailure("invalid_round", 400);
    if (additional.length && !main && !round) return eventWriteFailure("invalid_round", 400);
    if (!main && (additional.length > 0 || parentId !== null)) {
      const seriesRootId = parentId ?? id;
      const peers = (
        await tx.execute({
          sql: "SELECT round_code FROM events WHERE (id = ? OR parent_event_id = ?) AND id <> ? AND taken_down_at IS NULL",
          args: [seriesRootId, seriesRootId, event?.id ?? ""],
        })
      ).rows;
      const names = [...peers.map((row) => row["round_code"]), round, ...additional].filter(
        Boolean,
      );
      if (new Set(names).size !== names.length) return eventWriteFailure("duplicate_round", 409);
    }
    if (main && input.editionNumber !== null) {
      if (!round && (!event || event.round_code)) return eventWriteFailure("invalid_round", 400);
      const peers = (
        await tx.execute({
          sql: "SELECT round_code FROM events WHERE category='powlshaw_main' AND edition_number=? AND id<>?",
          args: [input.editionNumber, event?.id ?? ""],
        })
      ).rows;
      if (!event && peers.length) return eventWriteFailure("edition_exists", 409);
      const names = [...peers.map((row) => row["round_code"]), round, ...additional].filter(
        Boolean,
      );
      if (new Set(names).size !== names.length) return eventWriteFailure("duplicate_round", 409);
      if (
        (status !== "archived" || additional.length) &&
        (await conflictingEdition(tx, input.editionNumber))
      )
        return eventWriteFailure("active_edition", 409);
    }
    const roster = await planRoster(tx, id, input, now);
    if (!roster.ok) return roster;
    const intake = input.acceptingSubmissions ?? (event ? eventAllowsIntake(event) : false);
    const capabilities = JSON.stringify({
      visibilityMode: "public_signed",
      ...(input.capabilities.allowOfflineKeywordsDisplay !== undefined
        ? { allowOfflineKeywordsDisplay: input.capabilities.allowOfflineKeywordsDisplay }
        : {}),
      ...(input.capabilities.talkSummaryThreadId !== undefined
        ? { talkSummaryThreadId: input.capabilities.talkSummaryThreadId }
        : {}),
      ...(input.capabilities.pairingMode !== undefined
        ? { pairingMode: input.capabilities.pairingMode }
        : {}),
      ...(input.capabilities.credentialMode !== undefined
        ? { credentialMode: input.capabilities.credentialMode }
        : {}),
      ...(input.capabilities.readingMode !== undefined
        ? { readingMode: input.capabilities.readingMode }
        : {}),
      ...(input.capabilities.interactionMode !== undefined
        ? { interactionMode: input.capabilities.interactionMode }
        : {}),
      ...(input.capabilities.ruleSnapshotKind !== undefined
        ? { ruleSnapshotKind: input.capabilities.ruleSnapshotKind }
        : {}),
    });
    const fields = [
      parentId,
      input.slug,
      input.title.trim(),
      input.category,
      input.editionNumber,
      round,
      status,
      Number(input.reviewOpen ?? (event ? eventAllowsReview(event) : false)),
      Number(intake),
      Number(input.requireSubmissionAudit),
      Number(input.enablePassTicket),
      capabilities,
      input.manifestoMarkdown,
      input.writingDeadlineAt,
      input.reviewDeadlineAt,
      input.emblemAssetKey,
      input.coverNumeral,
    ];
    const version = (event?.version ?? 0) + 1;
    if (!event) {
      await tx.execute({
        sql: `INSERT INTO events (parent_event_id,slug,title,category,edition_number,round_code,status,review_open,
          intake_open,require_submission_audit,enable_pass_ticket,capabilities_config_json,manifesto_markdown,
          writing_deadline_at,review_deadline_at,emblem_asset_key,cover_numeral,id,created_at)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        args: [...fields, id, now.toISOString()],
      });
    } else {
      const reset =
        (event.writing_deadline_at !== input.writingDeadlineAt ? 1 : 0) |
        (event.review_deadline_at !== input.reviewDeadlineAt ? 2 : 0);
      const updated = await tx.execute({
        sql: `UPDATE events SET parent_event_id=?,slug=?,title=?,category=?,edition_number=?,round_code=?,status=?,review_open=?,
          intake_open=?,require_submission_audit=?,enable_pass_ticket=?,capabilities_config_json=?,manifesto_markdown=?,
          writing_deadline_at=?,review_deadline_at=?,emblem_asset_key=?,cover_numeral=?,version=?,
          cron_notified_flags=cron_notified_flags & ~?
          WHERE id=? AND version=?`,
        args: [...fields, version, reset, id, event.version],
      });
      if (!updated.rowsAffected) return eventWriteFailure("version_conflict", 409);
    }
    await roster.apply();
    if (main && event && event.title !== input.title.trim() && input.editionNumber !== null) {
      await tx.execute({
        sql: "UPDATE events SET title=?, version=version+1 WHERE category='powlshaw_main' AND edition_number=? AND id<>?",
        args: [input.title.trim(), input.editionNumber, id],
      });
    }
    await appendRounds(tx, id, additional, now, main, parentId);
    const merge = await mergeEventTags(tx, input.slug, id, now, event?.slug, [
      parentId,
      event?.parent_event_id,
    ]);
    return {
      ok: true as const,
      eventId: id,
      eventSlug: input.slug,
      status,
      version,
      cacheTags: merge.requested,
    };
  });
}

export async function appendEventErratum(
  client: LibsqlClient,
  actorId: string,
  input: AppendEventErratumInput,
  now = new Date(),
): Promise<AppendErratumOutcome> {
  return withWriteTransaction(client, async (tx) => {
    const event = await loadEventBySlug(tx, input.eventSlug);
    if (!event || event.taken_down_at) return eventWriteFailure("not_found", 404);
    if (!(await canPlanEvents(tx, actorId))) {
      return eventWriteFailure("forbidden", 403);
    }
    if (event.status !== "archived") {
      return eventWriteFailure("invalid_transition", 409, { reason: "errata_requires_archived" });
    }
    if (event.version !== input.expectedVersion) {
      return eventWriteFailure("version_conflict", 409, { currentVersion: event.version });
    }
    const entries = (() => {
      try {
        const parsed = JSON.parse(event.errata_log_json) as unknown;
        return Array.isArray(parsed) ? parsed : [];
      } catch {
        return [];
      }
    })();
    entries.push({ reason: input.reason, changesSummary: input.changesSummary });
    const nextVersion = event.version + 1;
    const updated = await tx.execute({
      sql: `UPDATE events
               SET errata_log_json = ?, version = ?
             WHERE id = ? AND version = ?`,
      args: [JSON.stringify(entries), nextVersion, event.id, event.version],
    });
    if (updated.rowsAffected === 0) {
      return eventWriteFailure("version_conflict", 409, { currentVersion: event.version });
    }
    const merge = await mergePendingTagsInTransaction(
      tx,
      dedupeTags(eventTags(event.slug, event.id)),
      now,
    );
    return {
      ok: true as const,
      eventId: event.id,
      eventSlug: event.slug,
      status: event.status,
      version: nextVersion,
      errataCount: entries.length,
      cacheTags: merge.requested,
    };
  });
}

export interface EventLifecycleWriteSuccess extends EventWriteSuccessBase {
  readonly ok: true;
  readonly intakeOpen: boolean;
  readonly reviewOpen: boolean;
  readonly takenDownAt: string | null;
}

interface LifecycleInput {
  readonly actorId: string;
  readonly eventSlug: string;
  readonly expectedVersion: number;
}

type Change =
  | { status: EventStatus }
  | { review: boolean }
  | { enabled: boolean }
  | { reason: string }
  | { restore: true };

async function changeLifecycle(
  client: LibsqlClient,
  input: LifecycleInput,
  change: Change,
  now = new Date(),
): Promise<EventLifecycleWriteSuccess | EventWriteFailure> {
  return withWriteTransaction(client, async (tx) => {
    const event = await loadEventBySlug(tx, input.eventSlug);
    if (!event) return eventWriteFailure("not_found", 404);
    if (!(await canPlanEvents(tx, input.actorId))) return eventWriteFailure("forbidden", 403);
    if (event.version !== input.expectedVersion)
      return eventWriteFailure("version_conflict", 409, { currentVersion: event.version });
    if (Boolean(event.taken_down_at) !== "restore" in change)
      return eventWriteFailure("invalid_transition", 409);
    const version = event.version + 1;
    const status = "status" in change ? change.status : event.status;
    const intake =
      "enabled" in change ? change.enabled : eventAllowsIntake({ ...event, taken_down_at: null });
    const takenDownAt = "reason" in change ? now.toISOString() : null;
    if (
      !takenDownAt &&
      status !== "archived" &&
      event.category === "powlshaw_main" &&
      event.edition_number !== null &&
      ("restore" in change || "status" in change) &&
      (await conflictingEdition(tx, event.edition_number))
    )
      return eventWriteFailure("active_edition", 409);
    const review =
      "review" in change
        ? Number(change.review)
        : "status" in change
          ? Number(eventAllowsReview(event))
          : event.review_open;
    const updated = await tx.execute({
      sql: `UPDATE events SET status=?, review_open=?, intake_open=?, taken_down_at=?, taken_down_reason=?, version=?
           WHERE id=? AND version=?`,
      args: [
        status,
        review,
        Number(intake),
        takenDownAt,
        "reason" in change ? change.reason : null,
        version,
        event.id,
        event.version,
      ],
    });
    if (!updated.rowsAffected) return eventWriteFailure("version_conflict", 409);
    if (
      "reason" in change ||
      "restore" in change ||
      ("status" in change && change.status === "archived")
    ) {
      await recordAdminAuditLog(tx, {
        actorUserId: input.actorId,
        action:
          "reason" in change
            ? "event_takedown"
            : "restore" in change
              ? "event_restore"
              : "event_archive",
        targetType: "event",
        targetId: event.id,
        metadata: {
          eventSlug: event.slug,
          status,
          reason: "reason" in change ? change.reason : null,
        },
        createdAt: now.toISOString(),
      });
    }
    const merge = await mergeEventTags(tx, event.slug, event.id, now, undefined, [
      event.parent_event_id,
    ]);
    return {
      ok: true as const,
      eventId: event.id,
      eventSlug: event.slug,
      status,
      version,
      cacheTags: merge.requested,
      intakeOpen: !takenDownAt && intake,
      reviewOpen: eventAllowsReview({ status, review_open: review, taken_down_at: takenDownAt }),
      takenDownAt,
    };
  });
}

export async function setEventReview(
  client: LibsqlClient,
  input: LifecycleInput & { enabled: boolean },
  now?: Date,
) {
  if (typeof input.enabled !== "boolean") return eventWriteFailure("invalid_input", 400);
  return changeLifecycle(client, input, { review: input.enabled }, now);
}

export async function setEventIntake(
  client: LibsqlClient,
  input: LifecycleInput & { enabled: boolean },
  now?: Date,
) {
  if (typeof input.enabled !== "boolean") return eventWriteFailure("invalid_input", 400);
  return changeLifecycle(client, input, { enabled: input.enabled }, now);
}

export async function takeDownEvent(
  client: LibsqlClient,
  input: LifecycleInput & { reason: string },
  now?: Date,
) {
  const reason = input.reason.trim();
  if (!reason || reason.length > 500) return eventWriteFailure("invalid_input", 400);
  return changeLifecycle(client, input, { reason }, now);
}

export async function restoreEvent(client: LibsqlClient, input: LifecycleInput, now?: Date) {
  return changeLifecycle(client, input, { restore: true }, now);
}

export async function archiveEvent(client: LibsqlClient, input: LifecycleInput, now?: Date) {
  return changeLifecycle(client, input, { status: "archived" }, now);
}

/** Withdrawal only changes this entry, including for a multiply submitted work. */
export async function decideSubmission(
  client: LibsqlClient,
  actorId: string,
  input: {
    eventSlug: string;
    submissionId: string;
    advancementStatus: string;
    manualResultLabel: string;
  },
  now = new Date(),
) {
  if (
    !["none", "passed", "finalist", "loss_once", "eliminated", "withdrawn"].includes(
      input.advancementStatus,
    )
  )
    return eventWriteFailure("invalid_input", 400);
  return withWriteTransaction(client, async (tx) => {
    const event = await loadEventBySlug(tx, input.eventSlug);
    if (!event || event.taken_down_at) return eventWriteFailure("not_found", 404);
    if (!(await canPlanEvents(tx, actorId))) return eventWriteFailure("forbidden", 403);
    const updated = await tx.execute({
      sql: `UPDATE event_submissions SET status_history_json=CASE WHEN ?='withdrawn' THEN json_insert(status_history_json,'$[#]',json_object('at',?,'status','withdrawn')) ELSE status_history_json END, advancement_status=?,manual_result_label=?,decided_by_id=?,decided_at=?
          WHERE id=? AND event_id=? AND advancement_status <> 'withdrawn'`,
      args: [
        input.advancementStatus,
        now.toISOString(),
        input.advancementStatus,
        input.manualResultLabel.trim().slice(0, 80) || null,
        actorId,
        now.toISOString(),
        input.submissionId,
        event.id,
      ],
    });
    if (!updated.rowsAffected) return eventWriteFailure("not_found", 404);
    const merge = await mergeEventTags(tx, event.slug, event.id, now, undefined, [
      event.parent_event_id,
    ]);
    return { ok: true as const, cacheTags: merge.requested };
  });
}
