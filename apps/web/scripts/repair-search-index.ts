#!/usr/bin/env node
/**
 * repair-search-index — operator repair for the `search_documents` work projection.
 *
 * Usage (repository root):
 *   node --import ./scripts/ts-run.mjs apps/web/scripts/repair-search-index.ts \
 *     --url <libsql-url> [--dry-run] [--json]
 *
 * The target is mandatory: `--url` wins, otherwise `TURSO_DATABASE_URL` or
 * `POWLSHAW_DB_URL` is used. There is deliberately no fallback to the shared
 * local database or to a deployment default, so a forgotten flag can never
 * rewrite the wrong database.
 *
 * Repairs three kinds of `doc_type='work'` drift, all through the canonical
 * writers in `apps/web/src/server/search/documents.ts`:
 *   dead      a work document whose `works` row no longer exists
 *             → delete the document and its FTS row (`deleteSearchDocument`);
 *   missing   a `published`/`members_only` work with no work document
 *             → rebuild it (`rebuildWorkSearchDocument`);
 *   unpaired  a work document that lost its FTS row (a crash between the two
 *             writes) → rebuild the same canonical document.
 * A draft, pending or sealed work is never invented or removed: draft and
 * pending must not be searchable, and a sealed work indexes only its stage
 * alias (01 §R7), which the writer itself decides.
 *
 * Every work is repaired inside its own short write transaction, so a re-run
 * after an interruption converges. Exit codes: 0 = clean (or dry run),
 * 1 = drift remains after a real run / database error, 2 = usage error.
 */
import { existsSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  createDatabase,
  createLibsqlClient,
  type LibsqlClient,
} from "../../../packages/db/src/client.ts";
import {
  deleteSearchDocument,
  rebuildBookChapterSearchDocument,
  rebuildEssaySearchDocument,
  rebuildReviewSearchDocument,
  rebuildSalonPostSearchDocument,
  rebuildWorkChapterSearchDocument,
  rebuildWorkSearchDocument,
  type SearchDocumentWriter,
} from "../src/server/search/documents.ts";

export type ExtraSearchDocType = "work_chapter" | "review" | "essay" | "salon" | "book_chapter";

export interface TypeRepairReport {
  readonly deadBefore: number;
  readonly missingBefore: number;
  readonly unpairedBefore: number;
  readonly deletedDead: number;
  readonly rebuiltMissing: number;
  readonly rebuiltUnpaired: number;
  readonly deadAfter: number;
  readonly missingAfter: number;
  readonly unpairedAfter: number;
}

export interface WorkDocumentRef {
  readonly rowid: number;
  readonly entityId: string;
  readonly visibilityScope: string;
  readonly updatedAt: string;
}

export interface MissingWorkRef {
  readonly id: string;
  readonly slug: string;
  readonly title: string;
  readonly visibility: string;
}

export interface SearchIndexSnapshot {
  readonly totalWorks: number;
  readonly indexableWorks: number;
  readonly workDocuments: number;
  readonly totalDocuments: number;
  readonly ftsRows: number;
  readonly orphanFtsRows: number;
  readonly deadWorkDocuments: number;
  readonly missingIndexableWorks: number;
  readonly workDocumentsWithoutFtsRow: number;
}

export interface SearchIndexDrift {
  readonly dead: readonly WorkDocumentRef[];
  readonly missing: readonly MissingWorkRef[];
  readonly unpaired: readonly WorkDocumentRef[];
}

export interface RepairCounters {
  readonly deletedDeadDocuments: number;
  readonly rebuiltMissingWorks: number;
  readonly rebuiltUnpairedDocuments: number;
}

export interface RepairSearchIndexReport {
  readonly database: string;
  readonly dryRun: boolean;
  readonly before: SearchIndexSnapshot;
  readonly drift: SearchIndexDrift;
  readonly repaired: RepairCounters;
  readonly orphanFts: {
    readonly detected: number;
    readonly deleted: number;
  };
  readonly allTypes?: Readonly<Record<ExtraSearchDocType, TypeRepairReport>>;
  readonly optimized?: boolean;
  readonly after: SearchIndexSnapshot;
  readonly remaining: {
    readonly deadWorkDocuments: number;
    readonly missingIndexableWorks: number;
    readonly workDocumentsWithoutFtsRow: number;
    readonly orphanFtsRows: number;
  };
  /** True only when no drift remains after the run. */
  readonly ok: boolean;
}

export interface RepairSearchIndexOptions {
  readonly dryRun?: boolean;
  readonly now?: Date;
  readonly allTypes?: boolean;
  readonly optimize?: boolean;
}

/** Errors that mean "the operator asked for something impossible", exit code 2. */
export class SearchRepairUsageError extends Error {}

type WriteTransaction = Pick<LibsqlClient, "execute"> & {
  commit(): Promise<void>;
  rollback(): Promise<void>;
};

/** Same shape as `withWriteTransaction` in `server/auth/identity.ts`. */
async function withWriteTransaction<T>(
  client: LibsqlClient,
  work: (tx: WriteTransaction) => Promise<T>,
): Promise<T> {
  const tx = (await client.transaction("write")) as unknown as WriteTransaction;
  try {
    const value = await work(tx);
    await tx.commit();
    return value;
  } catch (error) {
    await tx.rollback().catch(() => undefined);
    throw error;
  }
}

function numberValue(value: unknown): number {
  return typeof value === "number" ? value : Number(value ?? 0);
}

function textValue(value: unknown): string {
  return typeof value === "string" ? value : "";
}

async function countValue(
  client: LibsqlClient,
  sql: string,
  args: readonly (string | number)[] = [],
) {
  const result = await client.execute({ sql, args: [...args] });
  return numberValue(result.rows[0]?.["count"]);
}

async function readSnapshot(client: LibsqlClient): Promise<SearchIndexSnapshot> {
  const workSql = "FROM works w WHERE w.visibility IN ('published', 'members_only')";
  const totalWorks = await countValue(client, "SELECT COUNT(*) AS count FROM works");
  const indexableWorks = await countValue(client, `SELECT COUNT(*) AS count ${workSql}`);
  const workDocuments = await countValue(
    client,
    "SELECT COUNT(*) AS count FROM search_documents WHERE doc_type = 'work'",
  );
  const totalDocuments = await countValue(client, "SELECT COUNT(*) AS count FROM search_documents");
  const ftsRows = await countValue(client, "SELECT COUNT(*) AS count FROM search_documents_fts");
  const orphanFtsRows = await countValue(
    client,
    `SELECT COUNT(*) AS count
       FROM search_documents_fts f
      WHERE NOT EXISTS (SELECT 1 FROM search_documents sd WHERE sd.rowid = f.rowid)`,
  );
  const deadWorkDocuments = await countValue(
    client,
    `SELECT COUNT(*) AS count
       FROM search_documents sd
      WHERE sd.doc_type = 'work'
        AND NOT EXISTS (SELECT 1 FROM works w WHERE w.id = sd.entity_id)`,
  );
  const missingIndexableWorks = await countValue(
    client,
    `SELECT COUNT(*) AS count
       ${workSql}
       AND NOT EXISTS (
         SELECT 1 FROM search_documents sd
          WHERE sd.doc_type = 'work' AND sd.entity_id = w.id
       )`,
  );
  const workDocumentsWithoutFtsRow = await countValue(
    client,
    `SELECT COUNT(*) AS count
       FROM search_documents sd
       JOIN works w ON w.id = sd.entity_id
      WHERE sd.doc_type = 'work'
        AND NOT EXISTS (SELECT 1 FROM search_documents_fts f WHERE f.rowid = sd.rowid)`,
  );
  return {
    totalWorks,
    indexableWorks,
    workDocuments,
    totalDocuments,
    ftsRows,
    orphanFtsRows,
    deadWorkDocuments,
    missingIndexableWorks,
    workDocumentsWithoutFtsRow,
  };
}

interface ExtraDocTypeSpec {
  readonly docType: ExtraSearchDocType;
  /** SQL returning a single column `id` for every row that should own a search document. */
  readonly liveIdsSql: string;
  readonly rebuild: (
    writer: SearchDocumentWriter,
    entityId: string,
    nowIso: string,
  ) => Promise<void>;
}

const EXTRA_DOC_TYPE_SPECS: readonly ExtraDocTypeSpec[] = [
  {
    docType: "work_chapter",
    liveIdsSql: `SELECT c.id AS id
                   FROM work_chapters c
                   JOIN works w ON w.id = c.work_id AND w.structure_mode = 'multi_chapter'
                  WHERE (w.visibility IN ('published', 'members_only') AND c.visibility IN ('published', 'members_only'))
                     OR (w.visibility = 'submitted_sealed' AND c.visibility <> 'draft' AND EXISTS (
                           SELECT 1 FROM work_authors wa
                            WHERE wa.work_id = w.id AND wa.stage_alias_code IS NOT NULL AND wa.stage_alias_code <> ''
                         ))`,
    rebuild: rebuildWorkChapterSearchDocument,
  },
  {
    docType: "review",
    liveIdsSql: `SELECT r.id AS id
                   FROM reviews r
                   LEFT JOIN event_submissions s ON s.id = r.submission_id
                   LEFT JOIN works w ON w.id = s.work_id
                  WHERE r.deleted_at IS NULL
                    AND (w.id IS NULL
                         OR w.visibility IN ('published', 'members_only')
                         OR (w.visibility = 'submitted_sealed' AND EXISTS (
                               SELECT 1 FROM work_authors wa
                                WHERE wa.work_id = w.id AND wa.stage_alias_code IS NOT NULL AND wa.stage_alias_code <> ''
                             )))`,
    rebuild: rebuildReviewSearchDocument,
  },
  {
    docType: "essay",
    liveIdsSql: `SELECT e.id AS id
                   FROM reading_essays e
                   LEFT JOIN reading_books b ON b.id = e.book_id
                  WHERE b.id IS NULL OR (COALESCE(b.status, '') <> 'taken_down' AND b.taken_down_at IS NULL)`,
    rebuild: rebuildEssaySearchDocument,
  },
  {
    docType: "salon",
    liveIdsSql: `SELECT p.id AS id
                   FROM salon_posts p
                  WHERE p.deleted_at IS NULL`,
    rebuild: rebuildSalonPostSearchDocument,
  },
  {
    docType: "book_chapter",
    liveIdsSql: `SELECT c.id AS id
                   FROM reading_chapters c
                   JOIN reading_books b ON b.id = c.book_id
                  WHERE b.status <> 'taken_down' AND b.taken_down_at IS NULL`,
    rebuild: rebuildBookChapterSearchDocument,
  },
];

async function collectExtraTypeDrift(client: LibsqlClient, spec: ExtraDocTypeSpec) {
  const dead = await client.execute({
    sql: `SELECT sd.entity_id AS entity_id
            FROM search_documents sd
           WHERE sd.doc_type = ?
             AND sd.entity_id NOT IN (${spec.liveIdsSql})
           ORDER BY sd.rowid`,
    args: [spec.docType],
  });
  const missing = await client.execute({
    sql: `SELECT live.id AS id
            FROM (${spec.liveIdsSql}) live
           WHERE NOT EXISTS (
             SELECT 1 FROM search_documents sd
              WHERE sd.doc_type = ? AND sd.entity_id = live.id
           )
           ORDER BY live.id`,
    args: [spec.docType],
  });
  const unpaired = await client.execute({
    sql: `SELECT sd.entity_id AS entity_id
            FROM search_documents sd
           WHERE sd.doc_type = ?
             AND sd.entity_id IN (${spec.liveIdsSql})
             AND NOT EXISTS (SELECT 1 FROM search_documents_fts f WHERE f.rowid = sd.rowid)
           ORDER BY sd.rowid`,
    args: [spec.docType],
  });
  return {
    deadIds: dead.rows.map((row) => textValue(row["entity_id"])),
    missingIds: missing.rows.map((row) => textValue(row["id"])),
    unpairedIds: unpaired.rows.map((row) => textValue(row["entity_id"])),
  };
}

async function repairExtraTypes(
  client: LibsqlClient,
  dryRun: boolean,
  nowIso: string,
): Promise<Record<ExtraSearchDocType, TypeRepairReport>> {
  const reports = {} as Record<ExtraSearchDocType, TypeRepairReport>;
  for (const spec of EXTRA_DOC_TYPE_SPECS) {
    const beforeDrift = await collectExtraTypeDrift(client, spec);
    let deletedDead = 0;
    let rebuiltMissing = 0;
    let rebuiltUnpaired = 0;
    if (!dryRun) {
      for (const entityId of beforeDrift.deadIds) {
        await withWriteTransaction(client, (tx) =>
          deleteSearchDocument(tx, spec.docType, entityId),
        );
        deletedDead += 1;
      }
      for (const entityId of beforeDrift.missingIds) {
        await withWriteTransaction(client, (tx) => spec.rebuild(tx, entityId, nowIso));
        rebuiltMissing += 1;
      }
      for (const entityId of beforeDrift.unpairedIds) {
        await withWriteTransaction(client, (tx) => spec.rebuild(tx, entityId, nowIso));
        rebuiltUnpaired += 1;
      }
    }
    const afterDrift = await collectExtraTypeDrift(client, spec);
    reports[spec.docType] = {
      deadBefore: beforeDrift.deadIds.length,
      missingBefore: beforeDrift.missingIds.length,
      unpairedBefore: beforeDrift.unpairedIds.length,
      deletedDead,
      rebuiltMissing,
      rebuiltUnpaired,
      deadAfter: afterDrift.deadIds.length,
      missingAfter: afterDrift.missingIds.length,
      unpairedAfter: afterDrift.unpairedIds.length,
    };
  }
  return reports;
}

export async function collectWorkDocumentDrift(client: LibsqlClient): Promise<SearchIndexDrift> {
  const dead = await client.execute(
    `SELECT sd.rowid, sd.entity_id, sd.visibility_scope, sd.updated_at
       FROM search_documents sd
      WHERE sd.doc_type = 'work'
        AND NOT EXISTS (SELECT 1 FROM works w WHERE w.id = sd.entity_id)
      ORDER BY sd.rowid`,
  );
  const missing = await client.execute(
    `SELECT w.id, w.slug, w.title, w.visibility
       FROM works w
      WHERE w.visibility IN ('published', 'members_only')
        AND NOT EXISTS (
          SELECT 1 FROM search_documents sd
           WHERE sd.doc_type = 'work' AND sd.entity_id = w.id
        )
      ORDER BY w.created_at ASC, w.slug ASC`,
  );
  const unpaired = await client.execute(
    `SELECT sd.rowid, sd.entity_id, sd.visibility_scope, sd.updated_at
       FROM search_documents sd
       JOIN works w ON w.id = sd.entity_id
      WHERE sd.doc_type = 'work'
        AND NOT EXISTS (SELECT 1 FROM search_documents_fts f WHERE f.rowid = sd.rowid)
      ORDER BY sd.rowid`,
  );
  return {
    dead: dead.rows.map((row) => ({
      rowid: numberValue(row["rowid"]),
      entityId: textValue(row["entity_id"]),
      visibilityScope: textValue(row["visibility_scope"]),
      updatedAt: textValue(row["updated_at"]),
    })),
    missing: missing.rows.map((row) => ({
      id: textValue(row["id"]),
      slug: textValue(row["slug"]),
      title: textValue(row["title"]),
      visibility: textValue(row["visibility"]),
    })),
    unpaired: unpaired.rows.map((row) => ({
      rowid: numberValue(row["rowid"]),
      entityId: textValue(row["entity_id"]),
      visibilityScope: textValue(row["visibility_scope"]),
      updatedAt: textValue(row["updated_at"]),
    })),
  };
}

/**
 * Converges the work projection on an already-open database. Pure with respect
 * to process state: the CLI owns connecting and printing, the test owns the
 * synthetic database.
 */
export async function repairSearchIndex(
  client: LibsqlClient,
  database: string,
  options: RepairSearchIndexOptions = {},
): Promise<RepairSearchIndexReport> {
  const dryRun = options.dryRun ?? false;
  const allTypesEnabled = options.allTypes ?? false;
  const optimizeEnabled = options.optimize ?? false;
  const nowIso = (options.now ?? new Date()).toISOString();
  const before = await readSnapshot(client);
  const drift = await collectWorkDocumentDrift(client);
  let deletedDeadDocuments = 0;
  let rebuiltMissingWorks = 0;
  let rebuiltUnpairedDocuments = 0;
  let deletedOrphanFtsRows = 0;
  if (!dryRun) {
    for (const document of drift.dead) {
      await withWriteTransaction(client, (tx) =>
        deleteSearchDocument(tx, "work", document.entityId),
      );
      deletedDeadDocuments += 1;
    }
    for (const work of drift.missing) {
      await withWriteTransaction(client, (tx) => rebuildWorkSearchDocument(tx, work.id, nowIso));
      rebuiltMissingWorks += 1;
    }
    for (const document of drift.unpaired) {
      await withWriteTransaction(client, (tx) =>
        rebuildWorkSearchDocument(tx, document.entityId, nowIso),
      );
      rebuiltUnpairedDocuments += 1;
    }
  }
  const allTypesReport = allTypesEnabled
    ? await repairExtraTypes(client, dryRun, nowIso)
    : undefined;
  if (!dryRun) {
    deletedOrphanFtsRows = await withWriteTransaction(client, async (tx) => {
      const res = await tx.execute(
        `DELETE FROM search_documents_fts
          WHERE NOT EXISTS (
            SELECT 1 FROM search_documents sd WHERE sd.rowid = search_documents_fts.rowid
          )`,
      );
      return numberValue(res.rowsAffected);
    });
  }
  let optimized: boolean | undefined;
  if (optimizeEnabled) {
    if (!dryRun) {
      await client.execute(
        "INSERT INTO search_documents_fts(search_documents_fts) VALUES('optimize')",
      );
      optimized = true;
    } else {
      optimized = false;
    }
  }
  const after = await readSnapshot(client);
  const remaining = {
    deadWorkDocuments: after.deadWorkDocuments,
    missingIndexableWorks: after.missingIndexableWorks,
    workDocumentsWithoutFtsRow: after.workDocumentsWithoutFtsRow,
    orphanFtsRows: after.orphanFtsRows,
  };
  const extraOk =
    allTypesReport === undefined ||
    Object.values(allTypesReport).every(
      (item) => item.deadAfter === 0 && item.missingAfter === 0 && item.unpairedAfter === 0,
    );
  return {
    database,
    dryRun,
    before,
    drift,
    repaired: { deletedDeadDocuments, rebuiltMissingWorks, rebuiltUnpairedDocuments },
    orphanFts: { detected: before.orphanFtsRows, deleted: deletedOrphanFtsRows },
    ...(allTypesReport !== undefined ? { allTypes: allTypesReport } : {}),
    ...(optimized !== undefined ? { optimized } : {}),
    after,
    remaining,
    ok:
      remaining.deadWorkDocuments === 0 &&
      remaining.missingIndexableWorks === 0 &&
      remaining.workDocumentsWithoutFtsRow === 0 &&
      remaining.orphanFtsRows === 0 &&
      extraOk,
  };
}

function readArg(name: string): string | undefined {
  const prefix = "--" + name + "=";
  const inline = process.argv.find((arg) => arg.startsWith(prefix));
  if (inline !== undefined) return inline.slice(prefix.length);
  const index = process.argv.indexOf("--" + name);
  if (index < 0) return undefined;
  return process.argv[index + 1];
}

function resolveTarget(): { url: string; authToken?: string } {
  const explicit = readArg("url");
  const url = explicit ?? process.env["TURSO_DATABASE_URL"] ?? process.env["POWLSHAW_DB_URL"];
  if (url === undefined || url.trim() === "") {
    throw new SearchRepairUsageError(
      "missing database target: pass --url <libsql-url> or set TURSO_DATABASE_URL / POWLSHAW_DB_URL",
    );
  }
  const useEnvToken = explicit === undefined || explicit === process.env["TURSO_DATABASE_URL"];
  const authToken = useEnvToken ? process.env["TURSO_AUTH_TOKEN"] : undefined;
  return authToken === undefined || authToken === "" ? { url } : { url, authToken };
}

async function openTarget(dryRun: boolean): Promise<{ client: LibsqlClient; url: string }> {
  const config = resolveTarget();
  if (config.url.startsWith("file:")) {
    const path = config.url.slice("file:".length).split("?")[0] ?? "";
    if (path !== ":memory:" && path !== "" && !existsSync(path)) {
      throw new SearchRepairUsageError(`database file not found: ${path}`);
    }
  }
  if (dryRun && !config.url.startsWith("file:")) {
    const client = createLibsqlClient(
      config.authToken ? { url: config.url, authToken: config.authToken } : { url: config.url },
    );
    return { client, url: config.url };
  }
  const handle = await createDatabase(config);
  return { client: handle.client, url: handle.url };
}

function formatCounts(label: string, snapshot: SearchIndexSnapshot): string {
  return [
    `  ${label.padEnd(7)} works=${snapshot.totalWorks}`,
    `indexable=${snapshot.indexableWorks}`,
    `work_docs=${snapshot.workDocuments}`,
    `dead=${snapshot.deadWorkDocuments}`,
    `missing=${snapshot.missingIndexableWorks}`,
    `unpaired=${snapshot.workDocumentsWithoutFtsRow}`,
    `documents=${snapshot.totalDocuments}`,
    `fts=${snapshot.ftsRows}`,
    `orphan_fts=${snapshot.orphanFtsRows}`,
  ].join(" ");
}

function printHuman(report: RepairSearchIndexReport): void {
  console.log(`search:repair — ${report.database}${report.dryRun ? " (dry run: no writes)" : ""}`);
  console.log(formatCounts("before", report.before));
  if (report.drift.dead.length > 0) {
    console.log(`  dead    ${report.drift.dead.length} document(s):`);
    for (const document of report.drift.dead) {
      console.log(
        `          - rowid ${document.rowid} ${document.entityId} [${document.visibilityScope}]`,
      );
    }
  }
  if (report.drift.missing.length > 0) {
    console.log(`  missing ${report.drift.missing.length} work(s):`);
    for (const work of report.drift.missing) {
      console.log(`          - ${work.slug} ${work.title} [${work.visibility}]`);
    }
  }
  if (report.drift.unpaired.length > 0) {
    console.log(`  unpaired ${report.drift.unpaired.length} document(s) without an FTS row:`);
    for (const document of report.drift.unpaired) {
      console.log(`          - rowid ${document.rowid} ${document.entityId}`);
    }
  }
  if (report.orphanFts.detected > 0) {
    console.log(
      `  orphan  ${report.orphanFts.detected} orphan FTS row(s)` +
        (report.dryRun ? "" : ` (deleted=${report.orphanFts.deleted})`),
    );
  }
  if (report.allTypes !== undefined) {
    for (const [docType, item] of Object.entries(report.allTypes)) {
      console.log(
        `  type    ${docType.padEnd(13)} dead=${item.deadBefore}->${item.deadAfter} ` +
          `missing=${item.missingBefore}->${item.missingAfter} ` +
          `unpaired=${item.unpairedBefore}->${item.unpairedAfter}`,
      );
    }
  }
  if (report.optimized !== undefined) {
    console.log(`  fts_opt ${report.optimized ? "completed" : "skipped (dry run)"}`);
  }
  if (!report.dryRun) {
    console.log(
      `  repaired deleted_dead=${report.repaired.deletedDeadDocuments} ` +
        `rebuilt_missing=${report.repaired.rebuiltMissingWorks} ` +
        `rebuilt_unpaired=${report.repaired.rebuiltUnpairedDocuments} ` +
        `deleted_orphan_fts=${report.orphanFts.deleted}`,
    );
  }
  console.log(formatCounts("after", report.after));
  console.log(
    report.ok
      ? "  result  OK — no drift remains"
      : `  result  DRIFT REMAINS dead=${report.remaining.deadWorkDocuments} ` +
          `missing=${report.remaining.missingIndexableWorks} ` +
          `unpaired=${report.remaining.workDocumentsWithoutFtsRow} ` +
          `orphan_fts=${report.remaining.orphanFtsRows}`,
  );
}

async function main(): Promise<void> {
  if (process.argv.includes("--help") || process.argv.includes("-h")) {
    console.log(
      "usage: node --import ./scripts/ts-run.mjs apps/web/scripts/repair-search-index.ts " +
        "--url <libsql-url> [--dry-run] [--json] [--all-types] [--optimize]",
    );
    return;
  }
  const dryRun = process.argv.includes("--dry-run");
  const json = process.argv.includes("--json");
  const allTypes = process.argv.includes("--all-types");
  const optimize = process.argv.includes("--optimize");
  let opened: { client: LibsqlClient; url: string } | undefined;
  try {
    opened = await openTarget(dryRun);
    const schema = await opened.client.execute(
      "SELECT COUNT(*) AS count FROM sqlite_master WHERE type = 'table' AND name = 'works'",
    );
    if (numberValue(schema.rows[0]?.["count"]) === 0) {
      throw new SearchRepairUsageError(`not a Powlshaw database (no works table): ${opened.url}`);
    }
    const report = await repairSearchIndex(opened.client, opened.url, {
      dryRun,
      allTypes,
      optimize,
    });
    if (json) console.log(JSON.stringify(report, null, 2));
    else printHuman(report);
    // A dry run that finds drift is the point of the dry run, not a failure.
    if (!dryRun && !report.ok) process.exitCode = 1;
  } finally {
    if (opened !== undefined) opened.client.close();
  }
}

function isMainEntryPoint(): boolean {
  const entry = process.argv[1];
  if (entry === undefined) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMainEntryPoint()) {
  main().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`search:repair — ${message}`);
    process.exitCode = error instanceof SearchRepairUsageError ? 2 : 1;
  });
}
