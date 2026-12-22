import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { ensureFtsTable } from "../packages/db/src/fts";
import { clearAuthFailures, recordAuthFailure } from "../apps/web/src/server/auth/rate-limit";
import { searchPublicGroups } from "../apps/web/src/server/queries/search";
import { rebuildWorkSearchDocument } from "../apps/web/src/server/search/documents";
import {
  createP2Database,
  P2_NOW,
  seedUser,
  seedWork,
  seedAuthor,
  seedWorkAuthor,
} from "./helpers/p2-db";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({}));
vi.mock("next/navigation", () => ({}));
vi.mock("@/server/db", () => ({ getDatabase: async () => db }));
vi.mock("@/server/auth/management", () => import("../apps/web/src/server/auth/management"));
vi.mock("@/server/events/lifecycle", () => import("../apps/web/src/server/events/lifecycle"));
vi.mock("@/server/auth/session", () => import("../apps/web/src/server/auth/session"));
vi.mock("@/server/auth/admin", () => import("../apps/web/src/server/auth/admin"));
vi.mock("@/server/auth/claims", () => import("../apps/web/src/server/auth/claims"));
vi.mock(
  "@/server/works/manuscript-access",
  () => import("../apps/web/src/server/works/manuscript-access"),
);
vi.mock("@/server/works/withdraw", () => import("../apps/web/src/server/works/withdraw"));

const { loadAdminConsoleData } = await vi.importActual<{
  loadAdminConsoleData(
    actor: import("../apps/web/src/server/auth/session").SessionActor,
    params: { tab: string; q: string },
  ): Promise<{
    tab: string;
    claims: unknown[];
    works: { id: string; credits: unknown[] }[];
  } | null>;
}>("../apps/web/src/app/(editorial)/desk/_data");

function stripSqlLiterals(sql: string) {
  return sql.replace(
    /'(?:''|[^'])*'|"(?:""|[^"])*"|`(?:``|[^`])*`|\[[^\]]*\]|--[^\r\n]*|\/\*[\s\S]*?\*\//g,
    " ",
  );
}

function orderedAggregate(source: string) {
  for (const match of source.matchAll(/\b(?:json_group_array|group_concat)\s*\(/gi)) {
    const args = stripSqlLiterals(source.slice(match.index + match[0].length));
    let depth = 1;
    for (const [token] of args.matchAll(/[()]|\border\s+by\b/gi)) {
      if (token === "(") depth++;
      else if (token === ")") depth--;
      else if (depth === 1) return true;
      if (!depth) break;
    }
  }
  return false;
}

function* sources(dir: string): Generator<string> {
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, ent.name);
    if (ent.isDirectory() && ent.name !== "node_modules") yield* sources(path);
    else if (ent.isFile() && /\.tsx?$/.test(path)) yield path;
  }
}

it("keeps ordering in SELECTs outside aggregate arguments", () => {
  expect(orderedAggregate("group_concat(coalesce(x, ')'), ',' ORDER /*gap*/ BY y)")).toBe(true);
  expect(orderedAggregate("json_group_array(json_object('k', v)\norder by k)")).toBe(true);
  expect(orderedAggregate("json_group_array('order by') FROM (SELECT x ORDER BY k)")).toBe(false);
  const invalid = [...sources("apps/web/src"), ...sources("packages")].filter((file) =>
    orderedAggregate(readFileSync(file, "utf8")),
  );
  expect(invalid).toEqual([]);
});

let db: Awaited<ReturnType<typeof createP2Database>>;
afterEach(() => {
  vi.restoreAllMocks();
  db?.client.close();
});

it("binds every admin tab, both works search paths and both auth counters exactly", async () => {
  db = await createP2Database();
  const { client } = db;
  await ensureFtsTable(db.db);
  const actor = {
    id: await seedUser(client, { role: "admin", username: "staff" }),
    username: "staff",
    role: "admin" as const,
    status: "active" as const,
  };
  const first = await seedWork(client, { title: "Lantern!", visibility: "published" });
  const second = await seedWork(client, { title: "Second", visibility: "members_only" });
  for (const [id, sortOrder] of [
    ["z", 1],
    ["b", 0],
    ["a", 0],
  ] as const) {
    const authorId = await seedAuthor(client, {
      id,
      displayName: "Pen" + id,
      claimedByUserId: actor.id,
    });
    await seedWorkAuthor(client, {
      workId: first,
      authorId,
      sortOrder,
      role: id === "a" ? "owner" : "coauthor",
      isRevealed: id === "b" ? 0 : 1,
    });
  }
  await rebuildWorkSearchDocument(client, first, P2_NOW);
  for (const [id, targets] of [
    ["ordered", JSON.stringify([second, first])],
    ["broken", "{"],
    ["object", JSON.stringify({ first })],
  ] as const) {
    await client.execute({
      sql: `INSERT INTO pen_name_claims
      (id,user_id,author_id,requested_link_visibility,proof_note,status,created_at,target_work_ids_json)
      VALUES (?,?,?,'public_grouped','','pending',?,?)`,
      args: [id, actor.id, await seedAuthor(client), P2_NOW, targets],
    });
  }

  expect(stripSqlLiterals("SELECT '?''?', ? /* ? */ -- ?\n, \"?\"").match(/\?/g)).toHaveLength(1);
  const execute = client.execute.bind(client);
  const queries: string[] = [];
  let rejectMatch = false;
  type Statement = string | { sql: string; args?: NonNullable<Parameters<typeof execute>[1]> };
  vi.spyOn(client, "execute").mockImplementation(async (stmt: Statement, args?) => {
    const sql = typeof stmt === "string" ? stmt : stmt.sql;
    const values = typeof stmt === "string" ? args : stmt.args;
    queries.push(sql);
    if (values !== undefined && !Array.isArray(values))
      throw new Error("Expected positional arguments");
    expect(stripSqlLiterals(sql).match(/\?/g)?.length ?? 0, sql).toBe(values?.length ?? 0);
    if (rejectMatch && sql.includes("search_documents_fts MATCH"))
      throw new Error("MATCH unavailable");
    return typeof stmt === "string" ? execute(stmt, args) : execute(stmt);
  });
  for (const tab of ["invites", "claims", "users", "takedown"]) {
    const data = await loadAdminConsoleData(actor, { tab, q: "Lantern" });
    expect(data?.tab).toBe(tab);
    expect(data?.claims).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "ordered", workTitles: ["Second", "Lantern!"] }),
        expect.objectContaining({ id: "broken", workTitles: [] }),
        expect.objectContaining({ id: "object", workTitles: [] }),
      ]),
    );
    expect(data?.works.find((w) => w.id === first)?.credits).toContainEqual(
      expect.objectContaining({ authorId: "b", isRevealed: false }),
    );
  }
  for (const query of ["Lantern", "!"]) {
    queries.length = 0;
    const hits = await searchPublicGroups(client, null, query, 5, "works");
    expect(hits.works).toMatchObject([{ title: "Lantern!", subtitleMeta: "Pena、Penb、Penz" }]);
    expect(queries.some((sql) => sql.includes("search_documents_fts MATCH"))).toBe(
      query === "Lantern",
    );
    expect(queries.some((sql) => sql.includes("title_seg_tokens LIKE"))).toBe(query === "!");
  }
  // Also exercise the retry after a real MATCH call is rejected.
  queries.length = 0;
  rejectMatch = true;
  const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
  const fallback = await searchPublicGroups(client, null, "Lantern", 5, "works");
  expect(warning).toHaveBeenCalledWith(
    expect.stringContaining("FTS MATCH failed"),
    expect.objectContaining({ error: "MATCH unavailable" }),
  );
  expect(queries.some((sql) => sql.includes("title_seg_tokens LIKE"))).toBe(true);
  expect(fallback.works).toMatchObject([{ title: "Lantern!", subtitleMeta: "Pena、Penb、Penz" }]);
  const ctx = { username: actor.username, ipHash: "test-ip" };
  await recordAuthFailure(client, ctx);
  await recordAuthFailure(client, ctx);
  expect((await client.execute("SELECT failure_count FROM auth_rate_limits")).rows).toEqual([
    { failure_count: 2 },
    { failure_count: 2 },
  ]);
  await clearAuthFailures(client, ctx);
  expect((await client.execute("SELECT failure_count FROM auth_rate_limits")).rows).toEqual([
    { failure_count: 2 },
  ]);
});
