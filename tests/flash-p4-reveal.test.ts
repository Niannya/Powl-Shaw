/** Legacy callers can refresh public documents without changing access or answers. */
import { beforeEach, describe, expect, it } from "vitest";

import { cacheTag } from "@powlshaw/contracts";

import type { DatabaseHandle } from "../packages/db/src/client";
import { revealWorkCreditsInTransaction } from "../apps/web/src/server/events/reveal";
import {
  createP2Database,
  seedAskboxItem,
  seedAuthor,
  seedUser,
  seedWork,
  seedWorkAuthor,
} from "./helpers/p2-db";

let handle: DatabaseHandle;

beforeEach(async () => {
  handle = await createP2Database();
});

describe("reveal transaction", () => {
  it("reindexes public works without rewriting credits or publishing legacy answers", async () => {
    const owner = await seedAuthor(handle.client, { slug: "reveal-owner" });
    const sender = await seedUser(handle.client);
    const askTarget = await seedAuthor(handle.client, { slug: "reveal-ask-target" });
    const workId = await seedWork(handle.client, {
      slug: "reveal-public",
      visibility: "published",
    });
    await seedWorkAuthor(handle.client, {
      workId,
      authorId: owner,
      isRevealed: 0,
    });
    await seedAskboxItem(handle.client, {
      senderUserId: sender,
      targetWorkId: workId,
      status: "answered_held",
      answerHtml: "<p>答</p>",
    });
    await seedAskboxItem(handle.client, {
      senderUserId: sender,
      targetWorkId: workId,
      targetAuthorId: askTarget,
      status: "answered_held",
      answerHtml: "<p>答二</p>",
    });

    const outcome = await revealWorkCreditsInTransaction(handle.client, workId);
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.published).toBe(true);
    expect(outcome.creditsRevealed).toBe(0);
    expect(outcome.askboxItemsPublished).toBe(0);
    expect(outcome.cacheTags).toContain(cacheTag.work("reveal-public"));
    expect(outcome.cacheTags).toContain(cacheTag.author("reveal-owner"));
    expect(outcome.cacheTags).not.toContain(cacheTag.author("reveal-ask-target"));

    const credits = await handle.client.execute({
      sql: "SELECT is_revealed FROM work_authors WHERE work_id = ?",
      args: [workId],
    });
    expect(credits.rows[0]?.["is_revealed"]).toBe(0);
    const asks = await handle.client.execute({
      sql: "SELECT status FROM askbox_items WHERE target_work_id = ?",
      args: [workId],
    });
    expect(asks.rows.map((row) => row["status"])).toEqual(["answered_held", "answered_held"]);
    const work = await handle.client.execute({
      sql: "SELECT needs_search_reindex FROM works WHERE id = ?",
      args: [workId],
    });
    expect(work.rows[0]?.["needs_search_reindex"]).toBe(1);
  });

  it("refuses to reveal a work that is no longer public", async () => {
    const owner = await seedAuthor(handle.client, { slug: "held-owner" });
    const sender = await seedUser(handle.client);
    const workId = await seedWork(handle.client, {
      slug: "reveal-members",
      visibility: "members_only",
    });
    await seedWorkAuthor(handle.client, { workId, authorId: owner, isRevealed: 0 });
    await seedAskboxItem(handle.client, {
      senderUserId: sender,
      targetWorkId: workId,
      status: "answered_held",
      answerHtml: "<p>答</p>",
    });

    const outcome = await revealWorkCreditsInTransaction(handle.client, workId);
    expect(outcome).toEqual({ ok: false, code: "not_public" });

    const asks = await handle.client.execute({
      sql: "SELECT status FROM askbox_items WHERE target_work_id = ?",
      args: [workId],
    });
    expect(asks.rows[0]?.["status"]).toBe("answered_held");
    const credits = await handle.client.execute({
      sql: "SELECT is_revealed FROM work_authors WHERE work_id = ?",
      args: [workId],
    });
    expect(credits.rows[0]?.["is_revealed"]).toBe(0);
  });

  it("refuses a submission that does not belong to the claimed event", async () => {
    const owner = await seedAuthor(handle.client, { slug: "scope-owner" });
    const workId = await seedWork(handle.client, { slug: "scope-work", visibility: "published" });
    await seedWorkAuthor(handle.client, { workId, authorId: owner, isRevealed: 0 });

    const outcome = await revealWorkCreditsInTransaction(handle.client, workId, {
      eventId: "missing-event",
    });
    expect(outcome).toEqual({ ok: false, code: "not_submitted" });
  });

  it("returns not_found for an unknown work", async () => {
    const outcome = await revealWorkCreditsInTransaction(handle.client, "missing-work");
    expect(outcome).toEqual({ ok: false, code: "not_found" });
  });
});
