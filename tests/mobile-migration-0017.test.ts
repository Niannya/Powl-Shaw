import { expect, it, vi } from "vitest";
import { createLibsqlClient, migrate } from "../packages/db/src";
import { GET as feed } from "../apps/web/src/app/api/mobile/circle/feed/route";
import { hashSessionToken } from "../apps/web/src/server/auth/session";
import { createP2Database, seedSession, seedUser } from "./helpers/p2-db";

vi.mock("server-only", () => ({}));
vi.mock("../packages/db/src/client", async (original) => ({
  ...(await original<typeof import("../packages/db/src/client")>()),
  getDatabase: async () => ({ client: feedDb }),
}));
type InStatement = { sql: string; args: (string | number | null)[] };
let feedDb: Awaited<ReturnType<typeof createP2Database>>["client"];

it("serves ordered mobile pages with the cursor tie-breaker already in index order", async () => {
  const db = createLibsqlClient({ url: ":memory:" });
  try {
    await migrate(db);
    const pages = [
      "SELECT slug,title FROM works WHERE visibility='published' ORDER BY COALESCE(initial_published_at,created_at) DESC,slug DESC",
      "SELECT slug,title FROM works WHERE folio_listed=1 AND visibility='published' ORDER BY folio_pinned DESC,COALESCE(initial_published_at,created_at) DESC,slug DESC",
      "SELECT id FROM salon_posts WHERE deleted_at IS NULL AND is_collapsed=0 AND channel='threads' AND visibility IN ('public','members_only') ORDER BY is_pinned DESC,last_activity_at DESC,id DESC",
      "SELECT id FROM reading_enrollments WHERE book_id='b' ORDER BY last_chapter_index DESC,id DESC",
      "SELECT id FROM margin_bubbles WHERE target_type='chapter' AND target_id='ch' AND (created_at,id)>('t','x') ORDER BY created_at,id",
    ];
    for (const sql of pages) {
      const plan = (await db.execute(`EXPLAIN QUERY PLAN ${sql} LIMIT 31`)).rows
        .map((row) => String(row.detail))
        .join("\n");
      expect(plan, sql).toContain("SEARCH");
      expect(plan, sql).not.toMatch(/TEMP B-TREE/i);
    }
    expect(await migrate(db)).toEqual([]);
    expect((await db.execute("PRAGMA foreign_key_check")).rows).toEqual([]);
  } finally {
    db.close();
  }
});

it.each([null, "bubble", "excerpt", "list"])(
  "reads the first circle feed page in key order when the kind is %s",
  async (kind) => {
    feedDb = (await createP2Database()).client;
    try {
      const userId = await seedUser(feedDb, { id: "reader" });
      const session = await seedSession(feedDb, {
        userId,
        tokenHash: hashSessionToken("token", "device"),
        expiresAt: "2099-01-01T00:00:00Z",
      });
      await feedDb.execute({
        sql: "UPDATE sessions SET session_kind='device' WHERE id=?",
        args: [session],
      });
      // Explain the statement the endpoint really sends. Its visibility rules decide the plan:
      // an index on kind turns them into a MULTI-INDEX OR that has to sort the whole feed.
      const execute = vi.spyOn(feedDb, "execute");
      const url = new URL("https://powlshaw.com/api/mobile/circle/feed?limit=100");
      if (kind) url.searchParams.set("kind", kind);
      const response = await feed(
        new Request(url, {
          headers: { "X-PowlShaw-Client-Api": "v3", authorization: "Bearer token" },
        }),
      );
      expect(response.status).toBe(200);
      const calls = execute.mock.calls as unknown as [string | InStatement][];
      const sent = calls.flatMap(([query]) =>
        typeof query === "object" && query.sql.includes("FROM mobile_circle_feed f") ? [query] : [],
      );
      execute.mockRestore();
      expect(sent).toHaveLength(1);
      const plan = (
        await feedDb.execute({ sql: `EXPLAIN QUERY PLAN ${sent[0]!.sql}`, args: sent[0]!.args })
      ).rows
        .map((row) => String(row.detail))
        .join("\n");
      expect(plan).toMatch(/^SCAN f$/m);
      expect(plan).not.toMatch(/MULTI-INDEX OR|TEMP B-TREE/i);
    } finally {
      feedDb.close();
    }
  },
);
