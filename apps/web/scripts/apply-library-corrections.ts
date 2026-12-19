#!/usr/bin/env node
/**
 * apply-library-corrections — replay the post-migration corrections that were
 * applied by hand to the preview database during the curation pass.
 *
 * Usage (repository root):
 *   node --import ./scripts/ts-run.mjs apps/web/scripts/apply-library-corrections.ts \
 *     --url <libsql-url> [--dry-run] [--json] [--data <dir>]
 *
 * `--url` wins, otherwise `TURSO_DATABASE_URL` or `POWLSHAW_DB_URL` is used, the
 * same contract as `apply-event-corrections.ts`; there is no implicit fallback,
 * so a forgotten flag can never rewrite the wrong database.
 *
 * Four replayable steps, each idempotent (a second run reports no changes):
 *   1. `title`   — `events.title` follows the `EVENT_ACTIVITY_META` registry.
 *   2. `placement` — every slug listed in `originalWorkSlugs` sits in its own
 *      activity's `-special` (原稿) track; the migration used to park the fifth
 *      edition's handed-over drafts in the fantasy track.
 *   3. `work`    — canonical title/layout/text/word count for the works whose
 *      text was recovered outside the archive (`works.json`), plus the thirteen
 *      PDF entries that are now typeset prose instead of `pdf_spread`.
 *   4. `review`  — review → submission attribution produced by the archive
 *      evidence pass (`review-attachments.json`). Only unattached reviews are
 *      linked; a review already pointing elsewhere is reported and left alone.
 *
 * The data files carry no reviewer identities: works.json holds only public
 * work text, and review-attachments.json only two internal ids per row.
 *
 * Exit codes: 0 = done (or dry run), 1 = database error, 2 = usage error.
 */
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createLibsqlClient } from "../../../packages/db/src/client.ts";
import {
  EVENT_ACTIVITY_META,
  getOriginalWorkSlugs,
} from "../../../packages/contracts/src/event-activity-meta.ts";

interface Args {
  readonly url: string;
  readonly dryRun: boolean;
  readonly json: boolean;
  readonly dataDir: string;
}

function parseArgs(argv: readonly string[]): Args | null {
  let url = process.env["TURSO_DATABASE_URL"] ?? process.env["POWLSHAW_DB_URL"] ?? "";
  let dataDir = "apps/web/scripts/migrations/library-corrections";
  let dryRun = false;
  let json = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--url") {
      url = argv[i + 1] ?? "";
      i += 1;
    } else if (arg === "--data") {
      dataDir = argv[i + 1] ?? "";
      i += 1;
    } else if (arg === "--dry-run") {
      dryRun = true;
    } else if (arg === "--json") {
      json = true;
    } else if (arg === "--help" || arg === "-h") {
      return null;
    }
  }
  return url.length > 0 && dataDir.length > 0 ? { url, dryRun, json, dataDir } : null;
}

const parsedArgs = parseArgs(process.argv.slice(2));
if (parsedArgs === null) {
  process.stderr.write(
    "usage: apply-library-corrections.ts --url <libsql-url> [--dry-run] [--json] [--data <dir>]\n",
  );
  process.exit(2);
}
const args: Args = parsedArgs;

interface CorrectionWork {
  readonly slug: string;
  readonly title: string;
  readonly eventSlug: string | null;
  readonly trackSlug: string | null;
  readonly layoutPreset: string;
  readonly wordCount: number;
  readonly authorName: string;
  readonly contentHtml: string;
}

interface Attachment {
  readonly reviewId: string;
  readonly submissionId: string;
}

function readJson<T>(name: string): T {
  return JSON.parse(readFileSync(join(resolve(args.dataDir), name), "utf8")) as T;
}

const works = readJson<CorrectionWork[]>("works.json");
const attachments = readJson<Attachment[]>("review-attachments.json");

const authToken = process.env["TURSO_AUTH_TOKEN"];
const client = createLibsqlClient(authToken ? { url: args.url, authToken } : { url: args.url });

const changes: Array<{ step: string; detail: string }> = [];
const problems: string[] = [];
let changeCount = 0;

function record(step: string, detail: string): void {
  changeCount += 1;
  changes.push({ step, detail });
}

async function rows(sql: string, sqlArgs: readonly (string | number | null)[] = []) {
  return (await client.execute({ sql, args: [...sqlArgs] })).rows;
}

async function run(sql: string, sqlArgs: readonly (string | number | null)[] = []): Promise<void> {
  if (args.dryRun) return;
  await client.execute({ sql, args: [...sqlArgs] });
}

const nowIso = new Date().toISOString();

async function syncTitles(): Promise<void> {
  for (const [slug, meta] of Object.entries(EVENT_ACTIVITY_META)) {
    const found = await rows("SELECT id, title FROM events WHERE slug = ? LIMIT 1", [slug]);
    const row = found[0];
    if (!row) {
      problems.push(`event ${slug}: missing, title left as is`);
      continue;
    }
    if (String(row["title"]) === meta.title) continue;
    record("title", `${slug}: ${String(row["title"])} -> ${meta.title}`);
    await run("UPDATE events SET title = ? WHERE slug = ?", [meta.title, slug]);
  }
}

interface EventRow {
  readonly id: string;
  readonly specialTrackId: string | null;
}

async function loadEvents(): Promise<Map<string, EventRow>> {
  const map = new Map<string, EventRow>();
  for (const row of await rows(
    `SELECT e.slug, e.id, t.id AS special_track_id
       FROM events e
       LEFT JOIN event_tracks t ON t.event_id = e.id AND t.slug = e.slug || '-special'`,
  )) {
    map.set(String(row["slug"]), {
      id: String(row["id"]),
      specialTrackId: row["special_track_id"] === null ? null : String(row["special_track_id"]),
    });
  }
  return map;
}

interface SubmissionRow {
  readonly id: string;
  readonly eventId: string;
  readonly trackId: string;
}

async function loadSubmissions(): Promise<Map<string, SubmissionRow[]>> {
  const map = new Map<string, SubmissionRow[]>();
  for (const row of await rows(
    `SELECT s.id, w.slug, s.event_id, s.track_id
       FROM event_submissions s
       JOIN works w ON w.id = s.work_id`,
  )) {
    const key = String(row["slug"]);
    const list = map.get(key) ?? [];
    list.push({
      id: String(row["id"]),
      eventId: String(row["event_id"]),
      trackId: String(row["track_id"]),
    });
    map.set(key, list);
  }
  return map;
}

function submissionId(): string {
  return crypto.randomUUID().replace(/-/g, "").slice(0, 26);
}

/** Step 2 — every handed-over original belongs to its own activity's 原稿 track. */
async function placeOriginals(
  events: Map<string, EventRow>,
  submissions: Map<string, SubmissionRow[]>,
): Promise<void> {
  for (const eventSlug of Object.keys(EVENT_ACTIVITY_META)) {
    const slugs = getOriginalWorkSlugs(eventSlug);
    if (slugs.length === 0) continue;
    const event = events.get(eventSlug);
    if (!event) {
      problems.push(`placement: event ${eventSlug} missing`);
      continue;
    }
    if (!event.specialTrackId) {
      problems.push(`placement: ${eventSlug} has no -special track`);
      continue;
    }
    for (const workSlug of slugs) {
      const current = submissions.get(workSlug);
      if (!current || current.length === 0) {
        const workRow = (
          await rows("SELECT id FROM works WHERE slug = ? LIMIT 1", [workSlug])
        )[0];
        if (!workRow) {
          problems.push(`placement: work ${workSlug} missing`);
          continue;
        }
        const resolvedWorkId = String(workRow["id"]);
        record("placement", `${workSlug}: no submission, add -> ${eventSlug}`);
        const newId = submissionId();
        await run(
          `INSERT INTO event_submissions (id, event_id, track_id, work_id, initial_submitted_at, sort_order)
           VALUES (?, ?, ?, ?, ?, 0)`,
          [newId, event.id, event.specialTrackId, resolvedWorkId, nowIso],
        );
        submissions.set(workSlug, [
          { id: newId, eventId: event.id, trackId: event.specialTrackId },
        ]);
        continue;
      }
      // A work can legitimately hold one submission per edition (the migration kept a
      // mirror copy per folder); only a work that never reached the activity is moved,
      // so an existing mirror is never collapsed into a duplicate in the 原稿 track.
      if (current.some((row) => row.eventId === event.id)) continue;
      if (current.length > 1) {
        problems.push(
          `placement: ${workSlug} has ${current.length} submissions and none in ${eventSlug}, left alone`,
        );
        continue;
      }
      for (const row of current) {
        record(
          "placement",
          `${workSlug}: ${row.eventId}/${row.trackId} -> ${eventSlug}/原稿 (${row.id})`,
        );
        await run("UPDATE event_submissions SET event_id = ?, track_id = ? WHERE id = ?", [
          event.id,
          event.specialTrackId,
          row.id,
        ]);
        submissions.set(workSlug, [
          { id: row.id, eventId: event.id, trackId: event.specialTrackId },
        ]);
      }
    }
  }
}

async function ensurePlacement(
  workId: string,
  workSlug: string,
  eventSlug: string,
  trackSlug: string,
  events: Map<string, EventRow>,
  submissions: Map<string, SubmissionRow[]>,
): Promise<void> {
  const event = events.get(eventSlug);
  if (!event) {
    problems.push(`work ${workSlug}: event ${eventSlug} missing`);
    return;
  }
  const track = (
    await rows("SELECT id FROM event_tracks WHERE event_id = ? AND slug = ? LIMIT 1", [
      event.id,
      trackSlug,
    ])
  )[0];
  if (!track) {
    problems.push(`work ${workSlug}: track ${trackSlug} missing`);
    return;
  }
  const trackId = String(track["id"]);
  const current = submissions.get(workSlug) ?? [];
  const already = current.some((row) => row.eventId === event.id && row.trackId === trackId);
  if (already) return;
  record("placement", `${workSlug}: attach to ${eventSlug}/${trackSlug}`);
  const newId = submissionId();
  await run(
    `INSERT INTO event_submissions (id, event_id, track_id, work_id, initial_submitted_at, sort_order)
     VALUES (?, ?, ?, ?, ?, 0)`,
    [newId, event.id, trackId, workId, nowIso],
  );
  current.push({ id: newId, eventId: event.id, trackId });
  submissions.set(workSlug, current);
}

/** Step 3 — authoritative text for works recovered or re-typeset outside the archive. */
async function upsertWorks(
  events: Map<string, EventRow>,
  submissions: Map<string, SubmissionRow[]>,
): Promise<void> {
  let authorId: string | null = null;
  for (const work of works) {
    const existing = (
      await rows(
        `SELECT id, title, content_html, layout_preset, word_count
           FROM works WHERE slug = ? LIMIT 1`,
        [work.slug],
      )
    )[0];
    if (!existing) {
      record("work", `${work.slug}: create (${work.title})`);
      const id = crypto.randomUUID().replace(/-/g, "").slice(0, 26);
      await run(
        `INSERT INTO works (id, slug, title, content_html, layout_preset, word_count, visibility,
                            content_updated_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 'published', ?, ?)`,
        [
          id,
          work.slug,
          work.title,
          work.contentHtml,
          work.layoutPreset,
          work.wordCount,
          nowIso,
          nowIso,
        ],
      );
      if (authorId === null) authorId = await ensureAnonymousAuthor();
      await run(
        `INSERT OR IGNORE INTO work_authors (id, work_id, author_id, sort_order, role, is_revealed)
         VALUES (?, ?, ?, 0, 'owner', 1)`,
        [submissionId(), id, authorId],
      );
      record("work", `${work.slug}: author 佚名 attached`);
      if (work.eventSlug !== null && work.trackSlug !== null) {
        submissions.set(work.slug, []);
        await ensurePlacement(id, work.slug, work.eventSlug, work.trackSlug, events, submissions);
      }
      continue;
    }
    const id = String(existing["id"]);
    const patches: Array<[string, string | number, string]> = [
      ["title", work.title, String(existing["title"])],
      ["layout_preset", work.layoutPreset, String(existing["layout_preset"])],
      ["word_count", work.wordCount, String(existing["word_count"])],
      ["content_html", work.contentHtml, String(existing["content_html"])],
    ];
    for (const [column, next, current] of patches) {
      if (typeof next === "number" ? Number(current) === next : current === next) continue;
      record("work", `${work.slug}: ${column} updated`);
      const reindex = column === "content_html" ? ", needs_search_reindex = 1" : "";
      await run(`UPDATE works SET ${column} = ?${reindex}, content_updated_at = ? WHERE id = ?`, [
        next,
        nowIso,
        id,
      ]);
    }
    const bylines = await rows("SELECT COUNT(*) AS n FROM work_authors WHERE work_id = ?", [id]);
    if (Number(bylines[0]?.["n"] ?? 0) === 0) {
      if (authorId === null) authorId = await ensureAnonymousAuthor();
      record("work", `${work.slug}: author 佚名 attached`);
      await run(
        `INSERT OR IGNORE INTO work_authors (id, work_id, author_id, sort_order, role, is_revealed)
         VALUES (?, ?, ?, 0, 'owner', 1)`,
        [submissionId(), id, authorId],
      );
    }
    if (work.eventSlug !== null && work.trackSlug !== null) {
      await ensurePlacement(id, work.slug, work.eventSlug, work.trackSlug, events, submissions);
    }
  }
}

async function ensureAnonymousAuthor(): Promise<string> {
  const bySlug = (await rows("SELECT id FROM authors WHERE slug = 'yiming' LIMIT 1"))[0];
  if (bySlug) return String(bySlug["id"]);
  const byName = (await rows("SELECT id FROM authors WHERE display_name = '佚名' LIMIT 1"))[0];
  if (byName) return String(byName["id"]);
  const id = crypto.randomUUID().replace(/-/g, "").slice(0, 26);
  record("work", "create author 佚名 (unclaimed)");
  await run(
    `INSERT INTO authors (id, slug, display_name, claimed_by_user_id, created_at)
     VALUES (?, 'yiming', '佚名', NULL, ?)`,
    [id, nowIso],
  );
  return id;
}

interface ReviewRow {
  readonly id: string;
  readonly submissionId: string | null;
  readonly judgeId: string | null;
  readonly eventId: string;
}

/** Step 4 — link the reviews whose work was identified from the archive evidence. */
async function attachReviews(submissions: Map<string, SubmissionRow[]>): Promise<void> {
  const reviewMap = new Map<string, ReviewRow>();
  for (const row of await rows("SELECT id, submission_id, judge_id, event_id FROM reviews")) {
    reviewMap.set(String(row["id"]), {
      id: String(row["id"]),
      submissionId: row["submission_id"] === null ? null : String(row["submission_id"]),
      judgeId: row["judge_id"] === null ? null : String(row["judge_id"]),
      eventId: String(row["event_id"]),
    });
  }
  const submissionEvent = new Map<string, string>();
  for (const list of submissions.values()) {
    for (const row of list) submissionEvent.set(row.id, row.eventId);
  }
  /** (submission, judge) pairs that already satisfy the unique index. */
  const taken = new Map<string, string>();
  for (const review of reviewMap.values()) {
    if (review.submissionId === null || review.judgeId === null) continue;
    taken.set(`${review.submissionId}|${review.judgeId}`, review.id);
  }

  for (const attachment of attachments) {
    const review = reviewMap.get(attachment.reviewId);
    if (!review) {
      problems.push(`review ${attachment.reviewId}: row missing`);
      continue;
    }
    if (review.submissionId === attachment.submissionId) continue;
    if (review.submissionId !== null) {
      problems.push(
        `review ${attachment.reviewId}: already on ${review.submissionId}, plan wants ${attachment.submissionId} — left alone`,
      );
      continue;
    }
    const eventId = submissionEvent.get(attachment.submissionId);
    if (eventId === undefined) {
      problems.push(
        `review ${attachment.reviewId}: submission ${attachment.submissionId} missing, skipped`,
      );
      continue;
    }
    if (eventId !== review.eventId) {
      problems.push(`review ${attachment.reviewId}: submission belongs to another event, skipped`);
      continue;
    }
    if (review.judgeId !== null) {
      const holder = taken.get(`${attachment.submissionId}|${review.judgeId}`);
      if (holder !== undefined && holder !== review.id) {
        problems.push(
          `review ${attachment.reviewId}: duplicate (submission, judge) held by ${holder}, skipped`,
        );
        continue;
      }
      taken.set(`${attachment.submissionId}|${review.judgeId}`, review.id);
    }
    record("review", `${attachment.reviewId} -> ${attachment.submissionId}`);
    await run("UPDATE reviews SET submission_id = ?, updated_at = ? WHERE id = ?", [
      attachment.submissionId,
      nowIso,
      attachment.reviewId,
    ]);
  }
}

try {
  await syncTitles();
  const events = await loadEvents();
  const submissions = await loadSubmissions();
  await placeOriginals(events, submissions);
  await upsertWorks(events, submissions);
  await attachReviews(submissions);
} catch (error) {
  process.stderr.write(`apply-library-corrections failed: ${String(error)}\n`);
  process.exit(1);
} finally {
  client.close();
}

const byStep = new Map<string, number>();
for (const change of changes) byStep.set(change.step, (byStep.get(change.step) ?? 0) + 1);

const report = {
  url: args.url.replace(/:\/\/[^/@]+@/u, "://***@"),
  dryRun: args.dryRun,
  changeCount,
  byStep: Object.fromEntries(byStep),
  changes: changes.slice(0, 400),
  truncatedChanges: Math.max(0, changes.length - 400),
  problems,
  note: "Text and attribution changes need `pnpm search:repair` afterwards.",
};

if (args.json) {
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
} else {
  process.stdout.write(
    `${args.dryRun ? "DRY RUN" : "APPLIED"} — ${changeCount} change(s)` +
      `${changes.length > 400 ? ` (first 400 shown)` : ""}\n`,
  );
  for (const [step, count] of byStep) process.stdout.write(`  ${step}: ${count}\n`);
  for (const change of changes.slice(0, 40))
    process.stdout.write(`  [${change.step}] ${change.detail}\n`);
  if (changes.length > 40) process.stdout.write(`  … ${changes.length - 40} more\n`);
  if (problems.length > 0) {
    process.stdout.write(`  ${problems.length} problem(s):\n`);
    for (const problem of problems.slice(0, 20)) process.stdout.write(`    ! ${problem}\n`);
    if (problems.length > 20) process.stdout.write(`    … ${problems.length - 20} more\n`);
  }
}
process.exit(0);
