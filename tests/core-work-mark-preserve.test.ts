/**
 * Round-8: a progress-style mark upsert must not clobber the curation the member
 * typed in the studio. `preserveMarkMetadata` refreshes only `read_status`,
 * `is_public` and `updated_at` on the existing row; tags, memo, `liked` and the
 * attribution stay at their stored values. The default stays a full overwrite so
 * the studio form keeps working.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { SessionActor } from "../apps/web/src/server/auth/session";
import { upsertWorkMark } from "../apps/web/src/server/works/marks";
import { createP2Database, isoAt, P2_NOW, seedAuthor, seedUser, seedWork } from "./helpers/p2-db";

type Database = Awaited<ReturnType<typeof createP2Database>>;

let db: Database;

beforeEach(async () => {
  db = await createP2Database();
});

afterEach(async () => {
  await db.client.close();
});

function actorFor(id: string, username: string): SessionActor {
  return { id, username, role: "member", status: "active" };
}

function markBody(
  targetSlug: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    targetType: "work",
    targetSlug,
    authorSlug: null,
    liked: false,
    readStatus: null,
    tags: [],
    shortMemo: "",
    isPublic: false,
    ...overrides,
  };
}

async function readStoredMark(userId: string, workId: string): Promise<Record<string, unknown>> {
  const result = await db.client.execute({
    sql: "SELECT * FROM work_marks WHERE user_id = ? AND target_id = ? LIMIT 1",
    args: [userId, workId],
  });
  const row = result.rows[0];
  if (!row) throw new Error("expected a stored work mark");
  return row as unknown as Record<string, unknown>;
}

describe("upsertWorkMark preserveMarkMetadata", () => {
  it("keeps tags, memo, liked and attribution while refreshing progress", async () => {
    const userId = await seedUser(db.client, { username: "progress-reader" });
    const actor = actorFor(userId, "progress-reader");
    const authorId = await seedAuthor(db.client, {
      slug: "progress-pen",
      displayName: "进度笔名",
      claimedByUserId: userId,
    });
    const workId = await seedWork(db.client, { slug: "progress-work", visibility: "published" });

    const created = await upsertWorkMark(db.client, {
      actor,
      rawInput: markBody("progress-work", {
        authorSlug: "progress-pen",
        liked: true,
        readStatus: "reading",
        tags: ["慢读", "科幻"],
        shortMemo: "读到第三章",
        isPublic: true,
      }),
      now: new Date(P2_NOW),
    });
    if (!created.ok) throw new Error(`unexpected failure: ${created.code}`);

    const preserved = await upsertWorkMark(db.client, {
      actor,
      rawInput: markBody("progress-work", {
        readStatus: "done",
        isPublic: false,
        preserveMarkMetadata: true,
      }),
      now: new Date(isoAt(60_000)),
    });
    if (!preserved.ok) throw new Error(`unexpected failure: ${preserved.code}`);

    const stored = await readStoredMark(userId, workId);
    expect(stored["read_status"]).toBe("done");
    expect(stored["is_public"]).toBe(0);
    expect(stored["updated_at"]).toBe(isoAt(60_000));
    // Preserved: nothing the studio owns may be blanked by a progress ping.
    expect(stored["tags_json"]).toBe(JSON.stringify(["慢读", "科幻"]));
    expect(stored["short_memo"]).toBe("读到第三章");
    expect(stored["liked"]).toBe(1);
    expect(stored["author_id"]).toBe(authorId);

    expect(preserved.privateMark.tags).toEqual(["慢读", "科幻"]);
    expect(preserved.privateMark.shortMemo).toBe("读到第三章");
    expect(preserved.privateMark.liked).toBe(true);
  });

  it("still inserts a first row from the supplied values", async () => {
    const userId = await seedUser(db.client, { username: "fresh-reader" });
    await seedWork(db.client, { slug: "fresh-work", visibility: "published" });

    const created = await upsertWorkMark(db.client, {
      actor: actorFor(userId, "fresh-reader"),
      rawInput: markBody("fresh-work", {
        liked: true,
        readStatus: "wish",
        tags: ["待读"],
        shortMemo: "排入书单",
        isPublic: true,
        preserveMarkMetadata: true,
      }),
      now: new Date(P2_NOW),
    });
    if (!created.ok) throw new Error(`unexpected failure: ${created.code}`);

    expect(created.privateMark.tags).toEqual(["待读"]);
    expect(created.privateMark.shortMemo).toBe("排入书单");
    expect(created.privateMark.liked).toBe(true);
    expect(created.privateMark.readStatus).toBe("wish");
    expect(created.privateMark.isPublic).toBe(true);
  });

  it("keeps the full overwrite semantics when the flag is absent", async () => {
    const userId = await seedUser(db.client, { username: "studio-reader" });
    const actor = actorFor(userId, "studio-reader");
    const authorId = await seedAuthor(db.client, {
      slug: "studio-pen",
      displayName: "工作室笔名",
      claimedByUserId: userId,
    });
    const workId = await seedWork(db.client, { slug: "studio-work", visibility: "published" });

    const created = await upsertWorkMark(db.client, {
      actor,
      rawInput: markBody("studio-work", {
        authorSlug: "studio-pen",
        liked: true,
        readStatus: "reading",
        tags: ["慢读"],
        shortMemo: "已写书评",
        isPublic: true,
      }),
      now: new Date(P2_NOW),
    });
    if (!created.ok) throw new Error(`unexpected failure: ${created.code}`);

    const overwritten = await upsertWorkMark(db.client, {
      actor,
      rawInput: markBody("studio-work", { readStatus: "done" }),
      now: new Date(isoAt(60_000)),
    });
    if (!overwritten.ok) throw new Error(`unexpected failure: ${overwritten.code}`);

    const stored = await readStoredMark(userId, workId);
    expect(stored["read_status"]).toBe("done");
    expect(stored["tags_json"]).toBe(JSON.stringify([]));
    expect(stored["short_memo"]).toBe("");
    expect(stored["liked"]).toBe(0);
    expect(stored["author_id"]).toBeNull();
    expect(stored["author_id"]).not.toBe(authorId);
  });
});
