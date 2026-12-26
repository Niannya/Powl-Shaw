#!/usr/bin/env node
/**
 * apply-event-corrections — replayable content corrections for migrated events.
 *
 * Usage (repository root):
 *   node --import ./scripts/ts-run.mjs apps/web/scripts/apply-event-corrections.ts \
 *     --url <libsql-url> [--dry-run] [--json]
 *
 * The target is mandatory: `--url` wins, otherwise `TURSO_DATABASE_URL` or
 * `POWLSHAW_DB_URL` is used, matching `repair-search-index.ts`. There is no
 * implicit fallback, so a forgotten flag can never rewrite the wrong database.
 *
 * Corrections applied here are the ones approved in the activity rename table:
 *   1. `events.title` follows `EVENT_ACTIVITY_META` (contracts registry);
 *   2. the tenth edition's 文学组 track is renamed 新月;
 *   3. the stray `legacy-5-human-moon` event no longer exists — its single
 *      submission (《可可拉恰（人月计划外场）》) moves to the fifth edition's
 *      外场 track, then the empty event and its track are removed.
 *
 * Every step is idempotent: a second run reports zero changes. Exit codes:
 * 0 = done (or dry run), 1 = database error, 2 = usage error.
 */
import { createLibsqlClient } from "../../../packages/db/src/client.ts";
import { EVENT_ACTIVITY_META } from "../../../packages/contracts/src/event-activity-meta.ts";

interface Args {
  readonly url: string;
  readonly dryRun: boolean;
  readonly json: boolean;
}

function parseArgs(argv: readonly string[]): Args | null {
  let url = process.env["TURSO_DATABASE_URL"] ?? process.env["POWLSHAW_DB_URL"] ?? "";
  let dryRun = false;
  let json = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--url") {
      url = argv[i + 1] ?? "";
      i += 1;
    } else if (arg === "--dry-run") {
      dryRun = true;
    } else if (arg === "--json") {
      json = true;
    } else if (arg === "--help" || arg === "-h") {
      return null;
    }
  }
  return url.length > 0 ? { url, dryRun, json } : null;
}

const parsedArgs = parseArgs(process.argv.slice(2));
if (parsedArgs === null) {
  process.stderr.write(
    "usage: apply-event-corrections.ts --url <libsql-url> [--dry-run] [--json]\n",
  );
  process.exit(2);
}
const args: Args = parsedArgs;

const authToken = process.env["TURSO_AUTH_TOKEN"];
const client = createLibsqlClient(authToken ? { url: args.url, authToken } : { url: args.url });
const changes: Array<{ step: string; detail: string }> = [];

async function titleUpdates(): Promise<void> {
  for (const [slug, meta] of Object.entries(EVENT_ACTIVITY_META)) {
    const found = await client.execute({
      sql: "SELECT id, title FROM events WHERE slug = ? LIMIT 1",
      args: [slug],
    });
    const row = found.rows[0];
    if (!row) {
      changes.push({ step: "title", detail: `${slug}: missing event, skipped` });
      continue;
    }
    if (String(row["title"]) === meta.title) continue;
    changes.push({ step: "title", detail: `${slug}: ${String(row["title"])} -> ${meta.title}` });
    if (!args.dryRun) {
      await client.execute({
        sql: "UPDATE events SET title = ? WHERE slug = ?",
        args: [meta.title, slug],
      });
    }
  }
}

async function renameTenthEditionTrack(): Promise<void> {
  const found = await client.execute({
    sql: `SELECT t.id, t.name
            FROM event_tracks t
            JOIN events e ON e.id = t.event_id
           WHERE e.slug = 'legacy-10' AND t.name = '文学组'`,
  });
  for (const row of found.rows) {
    changes.push({ step: "track", detail: `legacy-10 文学组 -> 新月 (${String(row["id"])})` });
    if (!args.dryRun) {
      await client.execute({
        sql: "UPDATE event_tracks SET name = '新月' WHERE id = ?",
        args: [String(row["id"])],
      });
    }
  }
}

async function absorbStrayHumanMoon(): Promise<void> {
  const stray = await client.execute({
    sql: "SELECT id FROM events WHERE slug = 'legacy-5-human-moon' LIMIT 1",
  });
  if (stray.rows.length === 0) return;
  const strayId = String(stray.rows[0]!["id"]);

  const target = await client.execute({
    sql: `SELECT e.id AS event_id, t.id AS track_id
            FROM events e
            JOIN event_tracks t ON t.event_id = e.id AND t.slug = 'legacy-5-out_of_comp'
           WHERE e.slug = 'legacy-5' LIMIT 1`,
  });
  const targetRow = target.rows[0];
  if (!targetRow) {
    changes.push({
      step: "absorb",
      detail: "legacy-5 外场 track missing, stray event left intact",
    });
    return;
  }

  const moved = await client.execute({
    sql: `SELECT id, work_id FROM event_submissions WHERE event_id = ?`,
    args: [strayId],
  });
  for (const row of moved.rows) {
    changes.push({
      step: "absorb",
      detail: `move submission ${String(row["id"])} -> legacy-5 / 外场`,
    });
    if (!args.dryRun) {
      await client.execute({
        sql: `UPDATE event_submissions SET event_id = ?, track_id = ? WHERE id = ?`,
        args: [String(targetRow["event_id"]), String(targetRow["track_id"]), String(row["id"])],
      });
    }
  }

  const reviews = await client.execute({
    sql: "SELECT COUNT(*) AS n FROM reviews WHERE event_id = ? AND deleted_at IS NULL",
    args: [strayId],
  });
  if (Number(reviews.rows[0]?.["n"] ?? 0) > 0) {
    changes.push({ step: "absorb", detail: "stray event still owns reviews, left intact" });
    return;
  }

  changes.push({ step: "absorb", detail: "drop event legacy-5-human-moon and its track" });
  if (!args.dryRun) {
    await client.execute({ sql: "DELETE FROM event_tracks WHERE event_id = ?", args: [strayId] });
    await client.execute({ sql: "DELETE FROM events WHERE id = ?", args: [strayId] });
  }
}

try {
  await titleUpdates();
  await renameTenthEditionTrack();
  await absorbStrayHumanMoon();
} catch (error) {
  process.stderr.write(`apply-event-corrections failed: ${String(error)}\n`);
  process.exit(1);
} finally {
  client.close();
}

const report = {
  url: args.url,
  dryRun: args.dryRun,
  changes,
  changeCount: changes.length,
  note: "Titles and track names can affect search documents; run `pnpm search:repair` afterwards if work/review text embeds them.",
};

if (args.json) {
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
} else {
  process.stdout.write(`${args.dryRun ? "DRY RUN" : "APPLIED"} — ${changes.length} change(s)\n`);
  for (const change of changes) process.stdout.write(`  [${change.step}] ${change.detail}\n`);
}
process.exit(0);
