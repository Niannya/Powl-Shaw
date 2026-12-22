import { expect, it } from "vitest";
import { createP2Database, seedWork, seedUser, seedWorkAuthor, seedAuthor } from "./helpers/p2-db";
import {
  collectionOptions,
  collectionDraft,
  folioCollections,
} from "../apps/web/src/server/salon/collections";
import { createSalonPost, updateSalonPost } from "../apps/web/src/server/salon/write";
it("publishes ordered collections with ownership, membership and visibility checked in the transaction", async () => {
  const { client } = await createP2Database();
  try {
    const actor = {
      id: await seedUser(client),
      username: "writer",
      role: "member",
      status: "active",
    } as const;
    const authorId = await seedAuthor(client, { claimedByUserId: actor.id });
    for (const slug of ["first", "second", "private", "hidden", "unpublished", "another"]) {
      const workId = await seedWork(client, {
        slug,
        visibility:
          slug === "private" ? "members_only" : slug === "unpublished" ? "draft" : "published",
      });
      if (slug !== "another")
        await seedWorkAuthor(client, { workId, authorId, isRevealed: slug === "hidden" ? 0 : 1 });
    }
    expect((await collectionOptions(client, actor.id, true)).map((x) => x.slug).sort()).toEqual([
      "first",
      "hidden",
      "private",
      "second",
    ]);
    const rawInput = {
      channel: "threads",
      title: "合刊",
      bodyMarkdown: "序言",
      authorSlug: null,
      visibility: "public",
    };
    const selection = { kind: "个人合集", slugs: ["second", "first"] } as const;
    const result = await createSalonPost(client, {
      actor,
      rawInput,
      selection: { ...selection, slugs: [...selection.slugs] },
    });
    if (!result.ok) throw Error(result.code);
    expect((await collectionDraft(client, result.postId, actor.id, true))?.slugs).toEqual([
      "second",
      "first",
    ]);
    expect(await folioCollections(client, false)).toHaveLength(1);
    for (const slug of ["private", "another", "unpublished"]) {
      expect(
        await updateSalonPost(client, {
          actor,
          postId: result.postId,
          rawInput,
          selection: { kind: "个人合集", slugs: [slug] },
        }),
      ).toMatchObject({ ok: false, code: "forbidden" });
    }
    expect(
      await createSalonPost(client, {
        actor,
        rawInput,
        selection: { kind: "文章单", slugs: ["another", "first"] },
      }),
    ).toMatchObject({ ok: true });
  } finally {
    client.close();
  }
});

it.each(["个人合集", "书单", "文章单"] as const)(
  "preserves long %s beyond the ordinary editing window",
  async (kind) => {
    const { client } = await createP2Database();
    try {
      const actor = {
        id: await seedUser(client),
        username: "writer",
        role: "member",
        status: "active",
      } as const;
      const authorId = await seedAuthor(client, { claimedByUserId: actor.id });
      const slugs = Array.from({ length: 42 }, (_, i) => "story-" + i);
      for (const slug of slugs)
        await seedWorkAuthor(client, {
          workId: await seedWork(client, { slug, visibility: "published" }),
          authorId,
          isRevealed: 1,
        });
      const rawInput = {
        channel: "threads",
        title: "合集",
        bodyMarkdown: "前言",
        authorSlug: null,
        visibility: "public",
      };
      const created = await createSalonPost(client, {
        actor,
        rawInput,
        selection: { kind, slugs },
      });
      if (!created.ok) throw Error(created.code);
      const postId = created.postId;
      const now = new Date(Date.now() + 86400000);
      const reordered = slugs.slice(1).reverse();
      expect(
        await updateSalonPost(client, {
          actor,
          rawInput,
          postId,
          now,
          selection: { kind, slugs: reordered },
        }),
      ).toMatchObject({ ok: true });
      expect((await collectionDraft(client, postId, actor.id, kind === "个人合集"))?.slugs).toEqual(
        reordered,
      );
      expect(
        await updateSalonPost(client, {
          actor: { ...actor, id: "foreign" },
          rawInput,
          postId,
          now,
          selection: { kind, slugs },
        }),
      ).toMatchObject({ ok: false, code: "forbidden" });
    } finally {
      client.close();
    }
  },
);
