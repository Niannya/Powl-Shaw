/**
 * P4 — reveal post-response drain (`I-12`).
 *
 * The reveal transaction only flips `needs_search_reindex`; this module schedules
 * the batched FTS5 rebuild with `after()` so the request returns immediately and
 * the cron route remains the fallback when a process is cut short.
 */
import { after } from "next/server";

import { drainPendingTagQueue } from "../cache/drain.ts";
import type { LibsqlClient } from "../db/index.ts";
import { reindexPendingWorks } from "./cron.ts";

/**
 * Any visibility/content mutation that flips `needs_search_reindex` should drain
 * post-response, not wait for the cron fallback: the flag only survives a process
 * cut short. `scheduleRevealSearchReindex` keeps the P4 name for existing callers.
 */
export function scheduleSearchReindex(client: LibsqlClient): void {
  try {
    after(async () => {
      try {
        await reindexPendingWorks(client);
      } catch {
        // The cron route retries the durable reindex flags.
      }
      await drainPendingTagQueue();
    });
  } catch {
    // Outside a Next request scope the successful write still has its durable flags and tags.
  }
}

export const scheduleRevealSearchReindex = scheduleSearchReindex;
