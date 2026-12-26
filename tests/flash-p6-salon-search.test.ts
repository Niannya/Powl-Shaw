/**
 * P6 · 08 §4 R1 / t35 — the salon write paths own their search projection.
 *
 * The three write entry points must converge `search_documents` + `search_documents_fts`
 * inside the same transaction as the post row: create/update make the document
 * visible (and keep body/excerpt/scope aligned with the post), delete removes it.
 * These tests drive the public server functions and read the persisted projection.
 */
import { beforeEach, describe, expect, it } from "vitest";

import type { SessionActor } from "../apps/web/src/server/auth/session.js";
import type { DatabaseHandle, LibsqlClient } from "../packages/db/src/client";
import { buildSegmentedColumns } from "../apps/web/src/lib/server/search-segmenter";
import { buildSearchExcerpt, searchBodyText } from "../apps/web/src/lib/server/search-text";
import {
  createSalonPost,
  deleteSalonPost,
  updateSalonPost,
} from "../apps/web/src/server/salon/write.js";
import { createP2Database, seedUser } from "./helpers/p2-db.js";

let handle: DatabaseHandle;
let client: LibsqlClient;
let owner: SessionActor;

const NOW = new Date("2026-12-09T10:00:00.000Z");

beforeEach(async () => {
  handle = await createP2Database();
  client = handle.client;
  const userId = await seedUser(client, { username: "沙龙主笔" });
  owner = { id: userId, username: "沙龙主笔", role: "member", status: "active" };
});

function postInput(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    channel: "notes",
    authorSlug: null,
    prefixTag: null,
    title: null,
    bodyMarkdown: "海面起风了。",
    visibility: "public",
    quoteSource: null,
    ...overrides,
  };
}

async function readSalonDocument(postId: string) {
  const result = await client.execute({
    sql: `SELECT sd.rowid, sd.visibility_scope, sd.plain_excerpt_text,
                 f.title_seg_tokens, f.body_seg_tokens
            FROM search_documents sd
            LEFT JOIN search_documents_fts f ON f.rowid = sd.rowid
           WHERE sd.doc_type = 'salon' AND sd.entity_id = ?`,
    args: [postId],
  });
  return result.rows[0];
}

async function countSalonDocuments(): Promise<number> {
  const result = await client.execute({
    sql: "SELECT COUNT(*) AS n FROM search_documents WHERE doc_type = 'salon'",
  });
  return Number(result.rows[0]?.["n"] ?? 0);
}

async function countFtsOrphans(): Promise<number> {
  const result = await client.execute({
    sql: `SELECT COUNT(*) AS n FROM search_documents_fts
           WHERE rowid NOT IN (SELECT rowid FROM search_documents)`,
  });
  return Number(result.rows[0]?.["n"] ?? 0);
}

describe("salon search producer", () => {
  it("createSalonPost writes the document and its FTS row in the same commit", async () => {
    const body = "海面起风了，船灯在雾里晃。";
    const created = await createSalonPost(client, {
      actor: owner,
      rawInput: postInput({ bodyMarkdown: body }),
      now: NOW,
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const expectedBody = searchBodyText(body);
    const doc = await readSalonDocument(created.postId);
    expect(doc).toBeDefined();
    expect(doc?.["visibility_scope"]).toBe("public");
    expect(doc?.["plain_excerpt_text"]).toBe(buildSearchExcerpt(expectedBody));
    expect(doc?.["body_seg_tokens"]).toBe(buildSegmentedColumns(expectedBody).segTokens);
    expect(String(doc?.["body_seg_tokens"])).toContain("海面");
    expect(await countFtsOrphans()).toBe(0);
  });

  it("members_only posts index with the members-only scope", async () => {
    const created = await createSalonPost(client, {
      actor: owner,
      rawInput: postInput({ visibility: "members_only", bodyMarkdown: "室内的话。" }),
      now: NOW,
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const doc = await readSalonDocument(created.postId);
    expect(doc?.["visibility_scope"]).toBe("members_only");
  });

  it("updateSalonPost rewrites title, body and scope, and drops stale FTS tokens", async () => {
    const created = await createSalonPost(client, {
      actor: owner,
      rawInput: postInput({
        channel: "threads",
        title: "旧标题",
        bodyMarkdown: "旧海面起风了。",
      }),
      now: NOW,
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const edited = await updateSalonPost(client, {
      actor: owner,
      postId: created.postId,
      rawInput: postInput({
        channel: "threads",
        title: "新标题",
        bodyMarkdown: "新雪落在窗台。",
        visibility: "members_only",
      }),
      now: new Date(NOW.getTime() + 60_000),
    });
    expect(edited.ok).toBe(true);

    const doc = await readSalonDocument(created.postId);
    expect(doc?.["visibility_scope"]).toBe("members_only");
    expect(doc?.["title_seg_tokens"]).toBe(buildSegmentedColumns("新标题").segTokens);
    const expectedBody = buildSegmentedColumns(searchBodyText("新雪落在窗台。")).segTokens;
    expect(doc?.["body_seg_tokens"]).toBe(expectedBody);
    expect(String(doc?.["body_seg_tokens"])).not.toContain("海面");
    expect(String(doc?.["plain_excerpt_text"])).toContain("新雪");
    expect(await countFtsOrphans()).toBe(0);
  });

  it("hard delete removes the document and its FTS row", async () => {
    const created = await createSalonPost(client, {
      actor: owner,
      rawInput: postInput(),
      now: NOW,
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    expect(await countSalonDocuments()).toBe(1);

    const deleted = await deleteSalonPost(client, {
      actor: owner,
      postId: created.postId,
      now: new Date(NOW.getTime() + 60_000),
    });
    expect(deleted.ok).toBe(true);
    if (!deleted.ok) return;
    expect(deleted.mode).toBe("hard");
    expect(await countSalonDocuments()).toBe(0);
    expect(await countFtsOrphans()).toBe(0);
  });

  it("soft delete (surviving replies) also removes the document", async () => {
    const created = await createSalonPost(client, {
      actor: owner,
      rawInput: postInput(),
      now: NOW,
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    await client.execute({
      sql: "UPDATE salon_posts SET replies_count = 1 WHERE id = ?",
      args: [created.postId],
    });

    const deleted = await deleteSalonPost(client, {
      actor: owner,
      postId: created.postId,
      now: new Date(NOW.getTime() + 60_000),
    });
    expect(deleted.ok).toBe(true);
    if (!deleted.ok) return;
    expect(deleted.mode).toBe("soft");
    expect(await countSalonDocuments()).toBe(0);
    expect(await countFtsOrphans()).toBe(0);
  });

  it("rejected create leaves no document behind", async () => {
    const result = await createSalonPost(client, {
      actor: owner,
      rawInput: postInput({ channel: "threads", title: null }),
      now: NOW,
    });
    expect(result.ok).toBe(false);
    expect(await countSalonDocuments()).toBe(0);
    expect(await countFtsOrphans()).toBe(0);
  });
});
