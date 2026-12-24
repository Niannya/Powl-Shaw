import type { PartitionContext } from "./repository";
import type { Rows } from "./schema";

export interface Installation {
  staged: string[];
  obsolete: string[];
  ftsRowIds: number[];
}
type RemoveFile = (path: string) => Promise<void>;
const active = new WeakMap<PartitionContext, Set<string>>();
// Downloads yield the partition queue to reads and urgent purges. Never recover a live download.
export function beginInstallation(ctx: PartitionContext, jobId: string) {
  const live = active.get(ctx) ?? new Set<string>();
  if (live.has(jobId)) throw Error("Another installation is active");
  active.set(ctx, live);
  live.add(jobId);
  return () => live.delete(jobId);
}

export async function recoverInstallations(ctx: PartitionContext, remove?: RemoveFile) {
  if (ctx.scope === "device") return;
  const jobs = await ctx.db.query<Rows["jobs"]>(
    "SELECT * FROM jobs WHERE kind='import' AND id GLOB 'install:*'",
  );
  let deferred = false;
  for (const job of jobs) {
    if (active.get(ctx)?.has(job.id)) continue;
    const id = job.id.slice("install:".length);
    const plan: Installation = JSON.parse(job.checkpoint_json!);
    const committed = job.phase === "committed";
    if (!committed && job.phase !== "staging") throw Error("Invalid installation phase");
    // The table and its removal are transactional with the FTS changes. Its absence
    // means either staging never finished or replay has already succeeded.
    const index = await ctx.index(id);
    await index.transaction(async () => {
      const pending = await index.query(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='install_pending'",
      );
      if (!pending.length) return;
      if (committed) {
        await index.exec("DELETE FROM fts WHERE rowid IN (SELECT rowid FROM install_pending)");
        await index.exec(
          "INSERT INTO fts(rowid,body) SELECT rowid,body FROM install_pending WHERE body IS NOT NULL",
        );
      }
      await index.exec("DROP TABLE install_pending");
    });
    const paths = committed ? plan.obsolete : plan.staged;
    // File access may only become available when the next sync supplies BookFiles.
    // Block normal reads until deferred file cleanup completes (and keep blocked if removal throws!).
    if (!remove && paths.length) {
      deferred = true;
      ctx.deferredInstallCleanup = true;
      continue;
    }
    if (remove && paths.length) {
      ctx.deferredInstallCleanup = true;
      for (const path of paths) await remove(path);
    }
    await ctx.db.exec("DELETE FROM jobs WHERE id=?", job.id);
  }
  ctx.deferredInstallCleanup = deferred;
}
