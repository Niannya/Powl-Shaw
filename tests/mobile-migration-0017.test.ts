import { expect, it } from "vitest";
import { createLibsqlClient, migrate } from "../packages/db/src";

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
      "SELECT seq FROM mobile_circle_feed WHERE kind='list' ORDER BY seq DESC",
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
