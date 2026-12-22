import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createMemoryDatabase, migrate } from "../packages/db/src/index.js";
import type { DatabaseHandle } from "../packages/db/src/client.js";
import {
  buildLiteralSearchStatements,
  escapeLikePattern,
  isShortLiteralQuery,
  runLiteralSearch,
} from "../apps/web/src/lib/server/search-literal";

const NOW = "2026-12-03T00:00:00.000Z";

interface FixtureRow {
  sql: string;
  args: (string | number | null)[];
}

const FIXTURES: FixtureRow[] = [
  {
    sql: "INSERT INTO users (id, username, password_hash, role, created_at) VALUES (?, ?, 'hash', 'member', ?)",
    args: ["u-member", "member", NOW],
  },
  {
    sql: "INSERT INTO users (id, username, password_hash, role, created_at) VALUES (?, ?, 'hash', 'curator', ?)",
    args: ["u-curator", "curator", NOW],
  },
  {
    sql: "INSERT INTO authors (id, slug, display_name, claimed_by_user_id, created_at) VALUES (?, ?, ?, ?, ?)",
    args: ["a-revealed", "shining", "曜", "u-curator", NOW],
  },
  {
    sql: "INSERT INTO authors (id, slug, display_name, created_at) VALUES (?, ?, ?, ?)",
    args: ["a-hidden", "veiled", "隐", NOW],
  },
  {
    sql: "INSERT INTO works (id, slug, title, visibility, initial_published_at, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    args: ["w-single", "work-single", "甲夜行", "published", NOW, NOW],
  },
  {
    sql: "INSERT INTO works (id, slug, title, visibility, initial_published_at, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    args: ["w-percent", "work-percent", "折扣 100% 达成", "published", NOW, NOW],
  },
  {
    sql: "INSERT INTO works (id, slug, title, visibility, initial_published_at, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    args: ["w-underscore", "work-underscore", "文件 A_B 归档", "published", NOW, NOW],
  },
  {
    sql: "INSERT INTO works (id, slug, title, visibility, initial_published_at, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    args: ["w-unrelated", "work-unrelated", "无关作品", "published", NOW, NOW],
  },
  {
    sql: "INSERT INTO works (id, slug, title, visibility, initial_published_at, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    args: ["w-veiled", "work-veiled", "隐名作者的秘密", "published", NOW, NOW],
  },
  {
    sql: "INSERT INTO works (id, slug, title, visibility, initial_published_at, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    args: ["w-members", "work-members", "秘藏会员篇", "members_only", NOW, NOW],
  },
  {
    sql: "INSERT INTO works (id, slug, title, visibility, initial_published_at, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    args: ["w-draft", "work-draft", "草稿 甲", "draft", null, NOW],
  },
  {
    sql: "INSERT INTO work_authors (id, work_id, author_id, sort_order, role, is_revealed) VALUES (?, ?, ?, 0, 'owner', ?)",
    args: ["wa-single", "w-single", "a-revealed", 1],
  },
  {
    sql: "INSERT INTO work_authors (id, work_id, author_id, sort_order, role, is_revealed) VALUES (?, ?, ?, 0, 'owner', ?)",
    args: ["wa-percent", "w-percent", "a-revealed", 1],
  },
  {
    sql: "INSERT INTO work_authors (id, work_id, author_id, sort_order, role, is_revealed) VALUES (?, ?, ?, 0, 'owner', ?)",
    args: ["wa-underscore", "w-underscore", "a-revealed", 1],
  },
  {
    sql: "INSERT INTO work_authors (id, work_id, author_id, sort_order, role, is_revealed) VALUES (?, ?, ?, 0, 'owner', ?)",
    args: ["wa-veiled", "w-veiled", "a-hidden", 0],
  },
  {
    sql: "INSERT INTO work_authors (id, work_id, author_id, sort_order, role, is_revealed) VALUES (?, ?, ?, 0, 'owner', ?)",
    args: ["wa-members", "w-members", "a-revealed", 1],
  },
  {
    sql: "INSERT INTO work_authors (id, work_id, author_id, sort_order, role, is_revealed) VALUES (?, ?, ?, 0, 'owner', ?)",
    args: ["wa-unrelated", "w-unrelated", "a-revealed", 1],
  },
  {
    sql: "INSERT INTO work_authors (id, work_id, author_id, sort_order, role, is_revealed) VALUES (?, ?, ?, 0, 'owner', ?)",
    args: ["wa-draft", "w-draft", "a-revealed", 1],
  },
];

async function seed(handle: DatabaseHandle): Promise<void> {
  for (const fixture of FIXTURES) {
    await handle.client.execute({ sql: fixture.sql, args: fixture.args });
  }
}

function resultIds(
  results: Awaited<ReturnType<typeof runLiteralSearch>>["results"],
  type: string,
): string[] {
  return results.filter((result) => result.type === type).map((result) => result.id);
}

describe("literal LIKE search fallback", () => {
  let handle: DatabaseHandle;

  beforeEach(async () => {
    handle = await createMemoryDatabase();
    await migrate(handle.client);
    await seed(handle);
  });

  afterEach(() => {
    handle.client.close();
  });

  it("classifies single-character and pure-symbol queries", () => {
    expect(isShortLiteralQuery("甲")).toBe(true);
    expect(isShortLiteralQuery(" 甲 ")).toBe(true);
    expect(isShortLiteralQuery("!")).toBe(true);
    expect(isShortLiteralQuery("%%")).toBe(true);
    expect(isShortLiteralQuery("甲夜")).toBe(false);
    expect(isShortLiteralQuery("a1")).toBe(false);
    expect(isShortLiteralQuery("   ")).toBe(false);
  });

  it("escapes LIKE wildcards and the escape character", () => {
    expect(escapeLikePattern("100%_")).toBe("100\\%\\_");
    expect(Array.from(escapeLikePattern("\\"))).toEqual(["\\", "\\"]);
  });

  it("matches a single-character work title while hiding non-published works", async () => {
    const outcome = await runLiteralSearch(handle.client, "甲", null);

    expect(outcome.applied).toBe(true);
    expect(outcome.results).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: "work", id: "w-single", title: "甲夜行" }),
      ]),
    );
    expect(resultIds(outcome.results, "work")).not.toContain("w-draft");
  });

  it("treats % and _ as literal characters", async () => {
    const percent = await runLiteralSearch(handle.client, "%", null);
    const percentWorkIds = resultIds(percent.results, "work");
    expect(percentWorkIds).toContain("w-percent");
    expect(percentWorkIds).not.toContain("w-unrelated");
    expect(percentWorkIds).not.toContain("w-underscore");

    const underscore = await runLiteralSearch(handle.client, "_", null);
    const underscoreWorkIds = resultIds(underscore.results, "work");
    expect(underscoreWorkIds).toContain("w-underscore");
    expect(underscoreWorkIds).not.toContain("w-percent");
    expect(underscoreWorkIds).not.toContain("w-unrelated");
  });

  it("returns only claimed authors whose work is visible (independent of legacy is_revealed)", async () => {
    const revealed = await runLiteralSearch(handle.client, "曜", null);
    expect(resultIds(revealed.results, "author")).toEqual(["a-revealed"]);

    const hidden = await runLiteralSearch(handle.client, "隐", null);
    expect(resultIds(hidden.results, "author")).toEqual([]);
    expect(resultIds(hidden.results, "work")).toContain("w-veiled");
  });

  it("hides members_only works from guests and shows them to members", async () => {
    const guest = await runLiteralSearch(handle.client, "秘", null);
    expect(resultIds(guest.results, "work")).not.toContain("w-members");

    const member = await runLiteralSearch(handle.client, "秘", { id: "u-member", role: "member" });
    expect(resultIds(member.results, "work")).toContain("w-members");
  });

  it("keeps user text out of SQL and binds escaped patterns", () => {
    const statements = buildLiteralSearchStatements("!%_", { limit: 5 });

    expect(statements.map((statement) => statement.kind)).toEqual(["work", "author"]);
    for (const statement of statements) {
      expect(statement.sql).not.toContain("!%_");
      expect(statement.sql).toContain("LIKE ? ESCAPE '\\'");
      expect(statement.args).toContain("%!\\%\\_%");
      expect(statement.args).toContain(5);
    }
    expect(buildLiteralSearchStatements("甲夜")).toEqual([]);
  });
});
