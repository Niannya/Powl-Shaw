import { expect, it } from "vitest";

import { searchPublicGroups } from "../apps/web/src/server/queries/search";
import { loadAuthorFeed } from "../apps/web/src/server/seo/feed";
import {
  createP2Database,
  isoAt,
  seedAuthor,
  seedUser,
  seedWork,
  seedWorkAuthor,
} from "./helpers/p2-db";

it("matches only claimed pens in search and feeds regardless of legacy flags", async () => {
  const { client } = await createP2Database();
  try {
    const writerId = await seedUser(client, { id: "user-coauthor", username: "coauthor-account" });
    const lead = await seedAuthor(client, {
      slug: "reed-pen",
      displayName: "芦苇署名",
      claimedByUserId: null,
    });
    const coauthor = await seedAuthor(client, {
      slug: "lake-pen",
      displayName: "湖水署名",
      claimedByUserId: writerId,
    });
    const work = await seedWork(client, {
      slug: "tidal-page",
      title: "潮声",
      visibility: "published",
    });
    const stageAliasCode = "#W26-7K3M";
    await seedWorkAuthor(client, { workId: work, authorId: lead, stageAliasCode });
    await seedWorkAuthor(client, {
      workId: work,
      authorId: coauthor,
      role: "coauthor",
      sortOrder: 1,
      stageAliasCode,
      isRevealed: 0,
    });
    await client.execute({
      sql: `INSERT INTO search_documents (doc_type, entity_id, visibility_scope, plain_excerpt_text, updated_at)
            VALUES ('work', ?, 'public', '潮声', ?)`,
      args: [work, isoAt()],
    });
    const authorFeed = () => loadAuthorFeed(client, "https://example.test", "reed-pen");

    const before = await searchPublicGroups(client, null, "潮");
    expect(before.works).toHaveLength(1);
    expect(before.works[0]?.subtitleMeta ?? "").not.toContain("芦苇署名");
    expect(before.works[0]?.subtitleMeta ?? "").toContain("湖水署名");
    expect((await searchPublicGroups(client, null, "芦苇署名")).authors).toEqual([]);
    expect(await authorFeed()).toBeNull();

    await client.execute({
      sql: "UPDATE authors SET claimed_by_user_id = ? WHERE id = ?",
      args: [writerId, lead],
    });

    const after = await searchPublicGroups(client, null, "潮");
    expect(after.works).toHaveLength(1);
    expect(after.works[0]?.subtitleMeta).toContain("芦苇署名");
    expect(after.works[0]?.subtitleMeta).toContain("湖水署名");
    expect((await searchPublicGroups(client, null, "芦苇署名")).authors).toHaveLength(1);
    expect(await authorFeed()).toContain("/works/tidal-page");
  } finally {
    client.close();
  }
});
