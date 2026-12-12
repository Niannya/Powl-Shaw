/**
 * D77 — owner-side homepage curation (`GET/PATCH /api/profile/showcase`).
 *
 * Two independent lists (pens = which claimed pen names are public signatures,
 * works = which displayable own works are listed) saved under the same
 * optimistic-concurrency version as the account profile. Every case runs on a
 * brand-new `:memory:` database built from the real migrations.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  getOwnerShowcase,
  loadDisplayableAccountWorks,
  parseShowcaseInput,
  parseStoredWorkSelection,
  SHOWCASE_PEN_MAX,
  updateOwnerShowcase,
} from "../apps/web/src/server/auth/account-curation";
import { createP2Database, seedAuthor, seedUser, seedWork, seedWorkAuthor } from "./helpers/p2-db";

type Database = Awaited<ReturnType<typeof createP2Database>>;

/** Reads one column out of a raw libSQL row without casting the row type. */
function cell(row: unknown, key: string): unknown {
  const value =
    typeof row === "object" && row !== null ? (row as Record<string, unknown>)[key] : undefined;
  return value ?? null;
}

let db: Database;

beforeEach(async () => {
  db = await createP2Database();
});

afterEach(async () => {
  await db.client.close();
});

async function publishProfile(userId: string, slug: string, nickname = "主页主人"): Promise<void> {
  await db.client.execute({
    sql: `UPDATE users SET public_profile_slug = ?, profile_nickname = ? WHERE id = ?`,
    args: [slug, nickname, userId],
  });
}

async function readVersion(userId: string): Promise<number> {
  const result = await db.client.execute({
    sql: `SELECT profile_version FROM users WHERE id = ?`,
    args: [userId],
  });
  return Number(cell(result.rows[0], "profile_version") ?? 0);
}

async function readWorkIdsJson(userId: string): Promise<unknown> {
  const result = await db.client.execute({
    sql: `SELECT profile_work_ids_json FROM users WHERE id = ?`,
    args: [userId],
  });
  return cell(result.rows[0], "profile_work_ids_json");
}

/** One account with two claimed pens and three displayable works. */
async function seedOwner(): Promise<{
  userId: string;
  penA: string;
  penB: string;
  workA: string;
  workB: string;
  joint: string;
  draft: string;
}> {
  const userId = await seedUser(db.client, { username: "curation-owner" });
  const penA = await seedAuthor(db.client, {
    slug: "curation-pen-a",
    displayName: "青禾",
    claimedByUserId: userId,
  });
  const penB = await seedAuthor(db.client, {
    slug: "curation-pen-b",
    displayName: "白露",
    claimedByUserId: userId,
  });
  const workA = await seedWork(db.client, { slug: "curation-work-a", title: "潮声" });
  const workB = await seedWork(db.client, { slug: "curation-work-b", title: "沙洲" });
  const joint = await seedWork(db.client, { slug: "curation-work-joint", title: "合著" });
  const draft = await seedWork(db.client, {
    slug: "curation-work-draft",
    title: "草稿",
    visibility: "draft",
  });
  await seedWorkAuthor(db.client, { workId: workA, authorId: penA });
  await seedWorkAuthor(db.client, { workId: workB, authorId: penB });
  await seedWorkAuthor(db.client, { workId: joint, authorId: penA, sortOrder: 0 });
  await seedWorkAuthor(db.client, {
    workId: joint,
    authorId: penB,
    role: "coauthor",
    sortOrder: 1,
  });
  await seedWorkAuthor(db.client, { workId: draft, authorId: penA });
  return { userId, penA, penB, workA, workB, joint, draft };
}

describe("profile curation migration", () => {
  it("replays the real migration chain on a fresh database", async () => {
    const columns = await db.client.execute({
      sql: `SELECT name, type, "notnull", dflt_value FROM pragma_table_info('users')`,
    });
    const names = columns.rows.map((row) => String(cell(row, "name")));
    expect(names).toContain("profile_work_ids_json");
    expect(names).toContain("profile_version");

    // A second migrate pass over an already-migrated database is a no-op.
    const { migrate } = await import("../packages/db/src/migrate");
    await migrate(db.client);
    const after = await db.client.execute({
      sql: `SELECT COUNT(*) AS n FROM pragma_table_info('users') WHERE name = 'profile_work_ids_json'`,
    });
    expect(Number(cell(after.rows[0], "n"))).toBe(1);
  });
});

describe("owner checklist snapshot", () => {
  it("offers the claimed pens and displayable works before the first profile save", async () => {
    const { userId } = await seedOwner();
    const snapshot = await getOwnerShowcase(db.client, userId);
    expect(snapshot).not.toBeNull();
    if (snapshot === null) return;

    expect(snapshot.published).toBe(true);
    expect(snapshot.version).toBe(0);
    // Legacy accounts have never curated: every public pen and every
    // displayable work is checked, so the page keeps what it already showed.
    expect(snapshot.pens.map((pen) => pen.slug).sort()).toEqual([
      "curation-pen-a",
      "curation-pen-b",
    ]);
    expect(snapshot.pens.every((pen) => pen.shown)).toBe(true);
    expect(snapshot.works.map((work) => work.slug).sort()).toEqual([
      "curation-work-a",
      "curation-work-b",
      "curation-work-joint",
    ]);
    expect(snapshot.works.every((work) => work.shown)).toBe(true);
  });

  it("never offers a draft, and never offers another account's work", async () => {
    const { userId } = await seedOwner();
    const stranger = await seedUser(db.client, { username: "curation-stranger" });
    const strangerPen = await seedAuthor(db.client, {
      slug: "curation-stranger-pen",
      displayName: "青禾",
      claimedByUserId: stranger,
    });
    const strangerWork = await seedWork(db.client, {
      slug: "curation-stranger-work",
      title: "同名他人作品",
    });
    await seedWorkAuthor(db.client, { workId: strangerWork, authorId: strangerPen });

    const snapshot = await getOwnerShowcase(db.client, userId);
    if (snapshot === null) throw new Error("snapshot missing");
    const slugs = snapshot.works.map((work) => work.slug);
    expect(slugs).not.toContain("curation-work-draft");
    expect(slugs).not.toContain("curation-stranger-work");
  });

  it("works for a member who never claimed a pen name", async () => {
    const userId = await seedUser(db.client, { username: "curation-no-pen" });
    await publishProfile(userId, "no-pen-account");

    const snapshot = await getOwnerShowcase(db.client, userId);
    expect(snapshot).not.toBeNull();
    if (snapshot === null) return;
    expect(snapshot.pens).toEqual([]);
    expect(snapshot.works).toEqual([]);

    const saved = await updateOwnerShowcase(db.client, userId, {
      expectedVersion: 0,
      penSlugs: [],
      workSlugs: [],
    });
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;
    expect(saved.snapshot.version).toBe(1);
    expect(await readWorkIdsJson(userId)).toBe("[]");
  });

  it("returns null for an inactive account", async () => {
    const userId = await seedUser(db.client, { username: "curation-suspended" });
    await db.client.execute({
      sql: `UPDATE users SET status = 'suspended' WHERE id = ?`,
      args: [userId],
    });
    expect(await getOwnerShowcase(db.client, userId)).toBeNull();
  });
});

describe("saving both lists", () => {
  it("stores the lists before publication and advances the shared version", async () => {
    const { userId } = await seedOwner();
    const saved = await updateOwnerShowcase(db.client, userId, {
      expectedVersion: 0,
      penSlugs: ["curation-pen-a"],
      workSlugs: ["curation-work-a"],
    });
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;
    expect(saved.snapshot.published).toBe(true);
    // Every save advances one counter, published or not, so two tabs that both
    // read version 0 cannot both save.
    expect(saved.snapshot.version).toBe(1);
    expect(await readVersion(userId)).toBe(1);
    const stale = await updateOwnerShowcase(db.client, userId, {
      expectedVersion: 0,
      penSlugs: [],
      workSlugs: [],
    });
    expect(stale).toMatchObject({ ok: false, code: "version_conflict", status: 409 });
    expect(await readVersion(userId)).toBe(1);

    const reread = await getOwnerShowcase(db.client, userId);
    if (reread === null) throw new Error("snapshot missing");
    expect(reread.pens.filter((pen) => pen.shown).map((pen) => pen.slug)).toEqual([
      "curation-pen-a",
    ]);
    expect(reread.works.filter((work) => work.shown).map((work) => work.slug)).toEqual([
      "curation-work-a",
    ]);

    // Nothing was published by the save itself.
    const row = await db.client.execute({
      sql: `SELECT public_profile_slug FROM users WHERE id = ?`,
      args: [userId],
    });
    expect(cell(row.rows[0], "public_profile_slug")).toMatch(/^[a-f0-9]{8}$/u);
  });

  it("saves and clears each list independently under the shared version", async () => {
    const { userId } = await seedOwner();
    await publishProfile(userId, "curation-published");

    const first = await updateOwnerShowcase(db.client, userId, {
      expectedVersion: 0,
      penSlugs: ["curation-pen-a", "curation-pen-b"],
      workSlugs: [],
    });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.snapshot.version).toBe(1);

    const second = await updateOwnerShowcase(db.client, userId, {
      expectedVersion: 1,
      penSlugs: ["curation-pen-a", "curation-pen-b"],
      workSlugs: ["curation-work-b"],
    });
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.snapshot.version).toBe(2);
    expect(second.snapshot.works.filter((work) => work.shown).map((work) => work.slug)).toEqual([
      "curation-work-b",
    ]);

    const cleared = await updateOwnerShowcase(db.client, userId, {
      expectedVersion: 2,
      penSlugs: [],
      workSlugs: [],
    });
    expect(cleared.ok).toBe(true);
    if (!cleared.ok) return;
    expect(cleared.snapshot.pens.some((pen) => pen.shown)).toBe(false);
    expect(cleared.snapshot.works.some((work) => work.shown)).toBe(false);
    expect(await readWorkIdsJson(userId)).toBe("[]");
    expect(await readVersion(userId)).toBe(3);
  });

  it("rejects a stale version instead of overwriting the newer choice", async () => {
    const { userId } = await seedOwner();
    await publishProfile(userId, "curation-conflict");

    const applied = await updateOwnerShowcase(db.client, userId, {
      expectedVersion: 0,
      penSlugs: ["curation-pen-a"],
      workSlugs: ["curation-work-a"],
    });
    expect(applied.ok).toBe(true);

    const stale = await updateOwnerShowcase(db.client, userId, {
      expectedVersion: 0,
      penSlugs: ["curation-pen-b"],
      workSlugs: ["curation-work-b"],
    });
    expect(stale).toMatchObject({ ok: false, code: "version_conflict", status: 409 });

    const reread = await getOwnerShowcase(db.client, userId);
    if (reread === null) throw new Error("snapshot missing");
    expect(reread.version).toBe(1);
    expect(reread.pens.filter((pen) => pen.shown).map((pen) => pen.slug)).toEqual([
      "curation-pen-a",
    ]);
    expect(reread.works.filter((work) => work.shown).map((work) => work.slug)).toEqual([
      "curation-work-a",
    ]);
  });

  it("refuses a pen or work the account does not own", async () => {
    const { userId } = await seedOwner();
    await publishProfile(userId, "curation-owned");
    const other = await seedUser(db.client, { username: "curation-other" });
    await seedAuthor(db.client, {
      slug: "curation-other-pen",
      displayName: "外人",
      claimedByUserId: other,
    });
    const hiddenDraft = await seedWork(db.client, {
      slug: "curation-other-draft",
      visibility: "draft",
    });

    const badPen = await updateOwnerShowcase(db.client, userId, {
      expectedVersion: 0,
      penSlugs: ["curation-other-pen"],
      workSlugs: [],
    });
    expect(badPen).toMatchObject({ ok: false, code: "invalid_selection", status: 400 });

    const badWork = await updateOwnerShowcase(db.client, userId, {
      expectedVersion: 0,
      penSlugs: [],
      workSlugs: [hiddenDraft],
    });
    expect(badWork).toMatchObject({ ok: false, code: "invalid_selection", status: 400 });

    // A rejected write must not move the version.
    expect(await readVersion(userId)).toBe(0);
  });

  it("refuses an inactive account", async () => {
    const { userId } = await seedOwner();
    await publishProfile(userId, "curation-deactivated");
    await db.client.execute({ sql: `UPDATE users SET is_active = 0 WHERE id = ?`, args: [userId] });
    const result = await updateOwnerShowcase(db.client, userId, {
      expectedVersion: 0,
      penSlugs: [],
      workSlugs: [],
    });
    expect(result).toMatchObject({ ok: false, code: "inactive", status: 403 });
  });
});

describe("strict body validation", () => {
  it("accepts only the two lists plus the expected version", () => {
    expect(
      parseShowcaseInput({ expectedVersion: 3, penSlugs: ["a"], workSlugs: ["b", "b"] }),
    ).toEqual({ expectedVersion: 3, penSlugs: ["a"], workSlugs: ["b"] });
    expect(
      parseShowcaseInput({ expectedVersion: 3, penSlugs: [], workSlugs: [], extra: 1 }),
    ).toBeNull();
    expect(parseShowcaseInput({ expectedVersion: -1, penSlugs: [], workSlugs: [] })).toBeNull();
    expect(parseShowcaseInput({ expectedVersion: 1.5, penSlugs: [], workSlugs: [] })).toBeNull();
    expect(parseShowcaseInput({ expectedVersion: "1", penSlugs: [], workSlugs: [] })).toBeNull();
    expect(parseShowcaseInput({ expectedVersion: 1, penSlugs: "a", workSlugs: [] })).toBeNull();
    expect(parseShowcaseInput({ expectedVersion: 1, penSlugs: [1], workSlugs: [] })).toBeNull();
    expect(parseShowcaseInput(null)).toBeNull();
    expect(parseShowcaseInput([])).toBeNull();
    expect(
      parseShowcaseInput({
        expectedVersion: 1,
        penSlugs: Array.from({ length: SHOWCASE_PEN_MAX + 1 }, (_, index) => `pen-${index}`),
        workSlugs: [],
      }),
    ).toBeNull();
  });

  it("treats a corrupt stored selection as empty, never as the public set", () => {
    expect(parseStoredWorkSelection(null)).toEqual({ kind: "legacy" });
    expect(parseStoredWorkSelection(undefined)).toEqual({ kind: "legacy" });
    expect(parseStoredWorkSelection("[]")).toEqual({ kind: "curated", workIds: [] });
    expect(parseStoredWorkSelection('["w1","w1"]')).toEqual({ kind: "curated", workIds: ["w1"] });
    for (const corrupt of ["{oops", "{}", '"w1"', "[1]", '[""]', '[["w1"]]', 42]) {
      expect(parseStoredWorkSelection(corrupt)).toEqual({ kind: "invalid" });
    }
  });
});

describe("displayable works predicate", () => {
  it("needs a revealed credit of a claimed pen and no unrevealed credit", async () => {
    const { userId, workA, draft } = await seedOwner();
    const sealed = await seedWork(db.client, {
      slug: "curation-work-sealed",
      visibility: "submitted_sealed",
    });
    const membersOnly = await seedWork(db.client, {
      slug: "curation-work-members",
      visibility: "members_only",
    });
    const shared = await seedWork(db.client, { slug: "curation-work-shared", title: "半匿" });
    const pens = await db.client.execute({
      sql: `SELECT id FROM authors WHERE claimed_by_user_id = ? ORDER BY slug ASC`,
      args: [userId],
    });
    const penA = String(cell(pens.rows[0], "id"));
    await seedWorkAuthor(db.client, { workId: sealed, authorId: penA });
    await seedWorkAuthor(db.client, { workId: membersOnly, authorId: penA });
    await seedWorkAuthor(db.client, { workId: shared, authorId: penA, sortOrder: 0 });
    // A blind co-author keeps the whole work off the owner's homepage.
    const outsider = await seedAuthor(db.client, { slug: "curation-blind", displayName: "匿" });
    await seedWorkAuthor(db.client, {
      workId: shared,
      authorId: outsider,
      role: "coauthor",
      sortOrder: 1,
      isRevealed: 0,
      stageAliasCode: "未揭名",
    });

    const rows = await loadDisplayableAccountWorks(db.client, userId);
    const slugs = rows.map((work) => work.slug).sort();
    expect(slugs).toEqual(["curation-work-a", "curation-work-b", "curation-work-joint"]);
    expect(slugs).not.toContain("curation-work-draft");
    expect(slugs).not.toContain("curation-work-sealed");
    expect(slugs).not.toContain("curation-work-members");
    expect(slugs).not.toContain("curation-work-shared");
    expect(draft).toBeTypeOf("string");
    expect(workA).toBeTypeOf("string");
  });
});
