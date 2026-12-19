import { randomUUID } from "node:crypto";
import { eventAllowsIntake } from "../events/lifecycle.ts";
import {
  readNumber,
  readString,
  worksWriteFailure,
  type Executor,
  type WorksWriteFailure,
} from "./drafts.ts";
import type { PublishWorkPayload } from "./publish.ts";
import type { WorkWriteCacheEvent } from "./write-cache.ts";

type Submission = { readonly eventSlug: string; readonly trackSlug: string | null };
interface SubmissionPlan {
  events: WorkWriteCacheEvent[];
  add: { eventId: string; trackId: string; previousId: string | null }[];
  withdraw: string[];
  assignedOutOfComp: boolean;
}

/** D79. Resolve every requested change before writing anything. An omitted
 * affiliation is left alone, including when a legacy client sends eventSlug=null. */
export async function planSubmissions(
  tx: Executor,
  workId: string,
  actorId: string,
  payload: PublishWorkPayload,
  anonymous: boolean,
  actorIsOwner: boolean,
): Promise<SubmissionPlan | WorksWriteFailure> {
  if (
    !actorIsOwner &&
    (payload.eventSlug ||
      payload.trackSlug ||
      payload.submissions?.length ||
      payload.withdrawEventSlugs?.length)
  )
    return worksWriteFailure("forbidden", 403);
  const plan: SubmissionPlan = { events: [], add: [], withdraw: [], assignedOutOfComp: false };
  const previous = await tx.execute({
    sql: `SELECT es.id, es.advancement_status, e.id AS event_id, e.slug, e.intake_open, e.status,
                 e.taken_down_at, t.slug AS track_slug
           FROM event_submissions es JOIN events e ON e.id = es.event_id
           JOIN event_tracks t ON t.id = es.track_id WHERE es.work_id = ?
           ORDER BY es.advancement_status <> 'withdrawn', json_extract(es.status_history_json, '$[#-1].at'), es.rowid`,
    args: [workId],
  });
  const existing = new Map(previous.rows.map((row) => [readString(row["slug"]), row]));
  for (const [slug, row] of existing) {
    if (row["advancement_status"] !== "withdrawn") {
      plan.events.push({ id: readString(row["event_id"]), slug });
    }
  }
  if (payload.visibility === "draft" && !plan.events.length) return plan;
  const requests: readonly Submission[] =
    payload.submissions ??
    (payload.eventSlug
      ? [{ eventSlug: payload.eventSlug, trackSlug: payload.trackSlug ?? null }]
      : []);
  const withdraw = new Set(payload.withdrawEventSlugs);
  if (
    (plan.events.length || requests.length || withdraw.size) &&
    payload.visibility !== "published" &&
    payload.visibility !== "members_only" &&
    payload.visibility !== "submitted_sealed"
  )
    return worksWriteFailure("invalid_input", 400);
  if (!requests.length && !withdraw.size) return plan;
  const allowed = (row: Record<string, unknown>) =>
    row["taken_down_at"] === null &&
    eventAllowsIntake({
      status: readString(row["status"]),
      intake_open: row["intake_open"] === null ? null : readNumber(row["intake_open"]),
    });

  for (const slug of withdraw) {
    const prior = existing.get(slug);
    if (!prior) return worksWriteFailure("event_not_found", 404);
    if (!allowed(prior)) return worksWriteFailure("event_closed", 409);
    if (prior["advancement_status"] === "withdrawn") continue;
    if (anonymous) return worksWriteFailure("event_conflict", 409);
    plan.withdraw.push(readString(prior["id"]));
  }
  const seen = new Set<string>();
  for (const { eventSlug, trackSlug } of requests) {
    if (withdraw.has(eventSlug) || seen.has(eventSlug))
      return worksWriteFailure("event_conflict", 409);
    seen.add(eventSlug);
    const prior = existing.get(eventSlug);
    if (prior && prior["advancement_status"] !== "withdrawn") {
      if (trackSlug && prior["track_slug"] !== trackSlug)
        return worksWriteFailure("event_conflict", 409);
      continue;
    }
    if (anonymous) return worksWriteFailure("event_conflict", 409);
    const event = (
      await tx.execute({
        sql: "SELECT id, status, intake_open, taken_down_at FROM events WHERE slug = ?",
        args: [eventSlug],
      })
    ).rows[0];
    if (!event) return worksWriteFailure("event_not_found", 404);
    if (!allowed(event)) return worksWriteFailure("event_closed", 409);
    const eventId = readString(event["id"]);
    const requestedTrack = trackSlug ?? prior?.["track_slug"] ?? null;
    const track = (
      await tx.execute({
        sql: `SELECT id, track_variant, is_out_of_comp_bucket FROM event_tracks
            WHERE event_id = ? AND is_tea_room = 0 AND (? IS NULL OR slug = ?)
            ORDER BY is_out_of_comp_bucket, sort_order, id LIMIT 1`,
        args: [eventId, requestedTrack, requestedTrack],
      })
    ).rows[0];
    if (!track) return worksWriteFailure("track_not_found", 400);
    plan.assignedOutOfComp ||=
      track["track_variant"] === "out_of_comp" || readNumber(track["is_out_of_comp_bucket"]) === 1;
    const sameTrack = previous.rows.find(
      (row) => row["event_id"] === eventId && row["track_slug"] === requestedTrack,
    );
    plan.add.push({
      eventId,
      trackId: readString(track["id"]),
      previousId: sameTrack ? readString(sameTrack["id"]) : null,
    });
    plan.events.push({ id: eventId, slug: eventSlug });
  }
  return plan;
}

export async function applySubmissions(
  tx: Executor,
  workId: string,
  plan: SubmissionPlan,
  nowIso: string,
) {
  for (const id of plan.withdraw) {
    await tx.execute({
      sql: "UPDATE event_submissions SET advancement_status = 'withdrawn', status_history_json=json_insert(status_history_json,'$[#]',json_object('at',?,'status','withdrawn')) WHERE work_id = ? AND id = ?",
      args: [nowIso, workId, id],
    });
  }
  for (const { eventId, trackId, previousId } of plan.add) {
    if (previousId) {
      // Restore the original row and its votes, reviews and first timestamp.
      await tx.execute({
        sql: "UPDATE event_submissions SET advancement_status = 'none', status_history_json=json_insert(status_history_json,'$[#]',json_object('at',?,'status','resumed')) WHERE id = ? AND work_id = ? AND track_id = ?",
        args: [nowIso, previousId, workId, trackId],
      });
    } else {
      await tx.execute({
        sql: `INSERT INTO event_submissions
          (id, event_id, track_id, match_group_id, work_id, initial_submitted_at,
           advancement_status, selected_keywords_json, sort_order)
          VALUES (?, ?, ?, NULL, ?, ?, 'none', '[]', 0)`,
        args: [randomUUID(), eventId, trackId, workId, nowIso],
      });
    }
  }
}
