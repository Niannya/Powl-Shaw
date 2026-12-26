/**
 * P2 rework — D22 durable cache-invalidation queue.
 *
 * These are ordinary Flash tests (no locked red-team fixtures). They pin the
 * transactional merge / generation-confirm / bounded drain contract that the
 * package-2 rework requires: concurrent writers never lose tags, a confirm only
 * removes entries that were not re-registered, the queue never truncates, and
 * corruption / write failures are visible instead of silently dropping work.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { cacheTag } from "@powlshaw/contracts";

import { createDatabase, type DatabaseHandle, type LibsqlClient } from "../packages/db/src/client";
import { migrate } from "../packages/db/src/migrate";
import {
  drainPendingTags,
  loadPendingTags,
  loadOverflowPendingTags,
  MAX_PENDING_TAGS,
  mergePendingTags,
  mergePendingTagsWithOverflowInTransaction,
  PENDING_TAGS_CONFIRM_DELAY_MS,
  PENDING_TAGS_CORRUPT_KEY,
  PENDING_TAGS_DISPATCHED_KEY,
  PENDING_TAGS_GEN_KEY,
  PENDING_TAGS_HARD_LIMIT,
  PENDING_TAGS_KEY,
  PendingTagsCapacityError,
} from "../apps/web/src/server/cache/pending-tags";
import { createP2Database, readSiteSetting } from "./helpers/p2-db";

let handle: DatabaseHandle;

beforeEach(async () => {
  handle = await createP2Database();
});

afterEach(async () => {
  await handle.client.close();
});

function client(): LibsqlClient {
  return handle.client;
}

describe("mergePendingTags", () => {
  it("dedupes repeated writes without growing the queue", async () => {
    const first = await mergePendingTags(client(), [cacheTag.work("one"), cacheTag.home()]);
    const second = await mergePendingTags(client(), [cacheTag.work("one"), cacheTag.home()]);
    expect(first.tags).toEqual([cacheTag.work("one"), cacheTag.home()]);
    expect(second.tags).toEqual(first.tags);
    expect(await loadPendingTags(client())).toHaveLength(2);
  });

  it("keeps every tag when merges interleave", async () => {
    const batches = Array.from({ length: 12 }, (_, index) => [
      cacheTag.work(`interleave-${index}`),
      cacheTag.author(`author-${index}`),
    ]);
    for (const tags of batches) {
      await mergePendingTags(client(), tags);
    }
    const pending = await loadPendingTags(client());
    expect(pending).toHaveLength(batches.length * 2);
    expect(new Set(pending).size).toBe(pending.length);
    for (const tags of batches) {
      for (const tag of tags) expect(pending).toContain(tag);
    }
  });

  it("keeps every tag when two independent writers race", async () => {
    const dir = mkdtempSync(join(tmpdir(), "powlshaw-queue-"));
    const url = `file:${join(dir, "queue.db").replace(/\\/g, "/")}`;
    const first = await createDatabase({ url });
    await migrate(first.client);
    const second = await createDatabase({ url });
    try {
      await Promise.all(
        Array.from({ length: 8 }, (_, index) =>
          new Promise<void>((resolve) => setTimeout(resolve, index * 2)).then(() =>
            index % 2 === 0
              ? mergePendingTags(first.client, [cacheTag.work(`writer-a-${index}`)])
              : mergePendingTags(second.client, [cacheTag.work(`writer-b-${index}`)]),
          ),
        ),
      );
      const pending = await loadPendingTags(first.client);
      expect(pending).toHaveLength(8);
      expect(new Set(pending).size).toBe(8);
    } finally {
      first.client.close();
      second.client.close();
      try {
        rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
      } catch {
        // Windows may still hold the WAL handle briefly; the temp dir is disposable.
      }
    }
  }, 20_000);

  it("fails closed at the hard limit without truncating the queue", async () => {
    const bulk = Array.from({ length: PENDING_TAGS_HARD_LIMIT }, (_, index) =>
      cacheTag.work(`bulk-${index}`),
    );
    await mergePendingTags(client(), bulk);
    await expect(mergePendingTags(client(), [cacheTag.work("overflow")])).rejects.toBeInstanceOf(
      PendingTagsCapacityError,
    );
    const pending = await loadPendingTags(client());
    expect(pending).toHaveLength(PENDING_TAGS_HARD_LIMIT);
    expect(pending).not.toContain(cacheTag.work("overflow"));
    expect(MAX_PENDING_TAGS).toBeLessThan(PENDING_TAGS_HARD_LIMIT);
  });

  it("quarantines a corrupt queue instead of silently discarding it", async () => {
    await handle.client.execute({
      sql: `INSERT INTO site_settings (key, value_json, updated_by_id, updated_at)
            VALUES (?, ?, NULL, ?)`,
      args: [PENDING_TAGS_KEY, "{not-json", "2026-12-01T00:00:00.000Z"],
    });
    const merge = await mergePendingTags(client(), [cacheTag.work("after-corrupt")]);
    expect(merge.tags).toEqual([cacheTag.work("after-corrupt")]);
    expect(await loadPendingTags(client())).toEqual([cacheTag.work("after-corrupt")]);
    const quarantined = await readSiteSetting(client(), PENDING_TAGS_CORRUPT_KEY);
    expect(quarantined).toMatchObject({ raw: "{not-json" });
  });

  it("rolls back and keeps the queue when the queue write fails", async () => {
    await mergePendingTags(client(), [cacheTag.work("existing")]);
    await handle.client.execute(
      `CREATE TRIGGER fixture_pending_tags_abort
       BEFORE INSERT ON site_settings
       WHEN NEW.key = 'cache.pending_tags'
       BEGIN SELECT RAISE(ABORT, 'fixture pending tag write failure'); END`,
    );
    await expect(mergePendingTags(client(), [cacheTag.work("failed")])).rejects.toThrow(
      /fixture pending tag write failure/,
    );
    expect(await loadPendingTags(client())).toEqual([cacheTag.work("existing")]);
    const generations = await readSiteSetting(client(), PENDING_TAGS_GEN_KEY);
    expect(generations).not.toHaveProperty(cacheTag.work("failed"));
    await handle.client.execute("DROP TRIGGER fixture_pending_tags_abort");
  });
});

describe("drainPendingTags", () => {
  const afterConfirmDelay = () => new Date(Date.now() + PENDING_TAGS_CONFIRM_DELAY_MS + 1_000);

  it("dispatches every tag once and clears it only after a later confirmation", async () => {
    const tags = [cacheTag.work("a"), cacheTag.home(), cacheTag.feed()];
    await mergePendingTags(client(), tags);
    const seen: string[] = [];
    const first = await drainPendingTags(client(), (tag) => {
      seen.push(tag);
    });
    expect(first.dispatched.sort()).toEqual(tags.sort());
    expect(first.revalidated).toEqual([]);
    expect(first.remaining.sort()).toEqual(tags.sort());
    expect(seen.sort()).toEqual(tags.sort());
    expect(await loadPendingTags(client())).toHaveLength(tags.length);
    const dispatched = await readSiteSetting(client(), PENDING_TAGS_DISPATCHED_KEY);
    expect(dispatched).toMatchObject({
      [cacheTag.work("a")]: { at: expect.any(String) },
    });

    const second = await drainPendingTags(
      client(),
      (tag) => {
        seen.push(tag);
      },
      3,
      afterConfirmDelay(),
    );
    expect(second.revalidated.sort()).toEqual(tags.sort());
    expect(second.remaining).toEqual([]);
    expect(await loadPendingTags(client())).toEqual([]);
  });

  it("replays a confirmed generation on the next drain to repair a lost platform flush", async () => {
    await mergePendingTags(client(), [cacheTag.work("replay")]);
    const seen: string[] = [];
    await drainPendingTags(client(), (tag) => {
      seen.push(tag);
    });
    const confirmed = await drainPendingTags(
      client(),
      (tag) => {
        seen.push(tag);
      },
      3,
      afterConfirmDelay(),
    );
    expect(confirmed.revalidated).toEqual([cacheTag.work("replay")]);
    expect(await loadPendingTags(client())).toEqual([]);

    const replay = await drainPendingTags(client(), (tag) => {
      seen.push(tag);
    });
    expect(replay.revalidated).toEqual([cacheTag.work("replay")]);

    const settled = await drainPendingTags(client(), (tag) => {
      seen.push(tag);
    });
    expect(settled.revalidated).toEqual([]);
    expect(seen.filter((tag) => tag === cacheTag.work("replay"))).toHaveLength(3);
  });

  it("drains high-fanout overflow in bounded batches without truncation", async () => {
    const tags = Array.from({ length: 2_060 }, (_, index) => cacheTag.author(`overflow-${index}`));
    await mergePendingTagsWithOverflowInTransaction(client(), tags);
    expect(await loadPendingTags(client())).toHaveLength(PENDING_TAGS_HARD_LIMIT);
    expect(await loadOverflowPendingTags(client())).toHaveLength(60);

    const seen = new Set<string>();
    const replay = (tag: string) => {
      seen.add(tag);
    };
    for (let tick = 0; tick < 10; tick += 1) {
      await drainPendingTags(
        client(),
        replay,
        3,
        new Date(Date.now() + tick * (PENDING_TAGS_CONFIRM_DELAY_MS + 1_000)),
      );
      expect((await loadPendingTags(client())).length).toBeLessThanOrEqual(PENDING_TAGS_HARD_LIMIT);
    }
    expect(await loadPendingTags(client())).toEqual([]);
    expect(await loadOverflowPendingTags(client())).toEqual([]);
    expect(seen.size).toBe(2_060);
    for (const tag of tags) expect(seen.has(tag)).toBe(true);
  });

  it("keeps failed tags queued and reports them", async () => {
    await mergePendingTags(client(), [cacheTag.work("ok"), cacheTag.work("bad")]);
    const first = await drainPendingTags(client(), (tag) => {
      if (tag === cacheTag.work("bad")) throw new Error("fixture revalidate failure");
    });
    expect(first.dispatched).toEqual([cacheTag.work("ok")]);
    expect(first.failed).toEqual([cacheTag.work("bad")]);
    expect(first.remaining.sort()).toEqual([cacheTag.work("ok"), cacheTag.work("bad")].sort());

    const second = await drainPendingTags(
      client(),
      (tag) => {
        if (tag === cacheTag.work("bad")) throw new Error("fixture revalidate failure");
      },
      3,
      afterConfirmDelay(),
    );
    expect(second.revalidated).toEqual([cacheTag.work("ok")]);
    expect(second.failed).toEqual([cacheTag.work("bad")]);
    expect(await loadPendingTags(client())).toEqual([cacheTag.work("bad")]);
  });

  it("does not lose a tag registered while a drain is in flight", async () => {
    await mergePendingTags(client(), [cacheTag.work("first")]);
    let injected = false;
    const seen: string[] = [];
    const first = await drainPendingTags(client(), async (tag) => {
      seen.push(tag);
      if (!injected) {
        injected = true;
        await mergePendingTags(client(), [cacheTag.work("late")]);
      }
    });
    expect(first.conflicts).toBeGreaterThan(0);
    expect(seen).toContain(cacheTag.work("late"));
    expect(first.remaining.sort()).toEqual([cacheTag.work("first"), cacheTag.work("late")].sort());

    const second = await drainPendingTags(client(), () => {}, 3, afterConfirmDelay());
    expect(second.revalidated.sort()).toEqual(
      [cacheTag.work("first"), cacheTag.work("late")].sort(),
    );
    expect(await loadPendingTags(client())).toEqual([]);
  });

  it("drains a hard-limit queue in bounded batches", async () => {
    const bulk = Array.from({ length: PENDING_TAGS_HARD_LIMIT }, (_, index) =>
      cacheTag.work(`drain-${index}`),
    );
    await mergePendingTags(client(), bulk);
    let calls = 0;
    const first = await drainPendingTags(client(), () => {
      calls += 1;
    });
    expect(calls).toBe(PENDING_TAGS_HARD_LIMIT);
    expect(first.batches).toBeGreaterThan(1);
    expect(first.remaining).toHaveLength(PENDING_TAGS_HARD_LIMIT);

    const second = await drainPendingTags(
      client(),
      () => {
        calls += 1;
      },
      3,
      afterConfirmDelay(),
    );
    expect(calls).toBe(PENDING_TAGS_HARD_LIMIT * 2);
    expect(second.batches).toBeGreaterThan(1);
    expect(second.remaining).toEqual([]);
    expect(await loadPendingTags(client())).toEqual([]);
  });

  it("resets a corrupt queue once and continues", async () => {
    await handle.client.execute({
      sql: `INSERT INTO site_settings (key, value_json, updated_by_id, updated_at)
            VALUES (?, ?, NULL, ?)`,
      args: [PENDING_TAGS_KEY, "[broken", "2026-12-01T00:00:00.000Z"],
    });
    const result = await drainPendingTags(client(), () => {
      throw new Error("must not revalidate a corrupt queue");
    });
    expect(result.corrupt).toBe(true);
    expect(result.remaining).toEqual([]);
    expect(await loadPendingTags(client())).toEqual([]);
  });
});
