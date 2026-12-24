import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  fragmentMatchKey,
  matchLegacyFragment,
  quoteParameters,
} from "../apps/web/src/components/wander/quote-identity";
import { readingChanges } from "../apps/web/src/server/mobile/sync";
import { enrollReadingBook } from "../apps/web/src/server/reading/enroll";
import { LocalStorageProvider } from "../apps/web/src/server/storage/local-storage";
import { createUploadJob } from "../apps/web/src/server/uploads/jobs";
import { processUploadJob } from "../apps/web/src/server/uploads/pipeline";
import { createP2Database, seedReadingBook, seedUser } from "./helpers/p2-db";

it("distinguishes every quote coordinate and sends the requested text version", () => {
  const ref = {
    workSlug: "story",
    chapterSlug: "chapter",
    paragraphIndex: 1,
    offsetStart: 2,
    offsetEnd: 4,
    contentRevision: 8,
    textVersion: 3,
  };
  for (const [key, value] of Object.entries(ref)) {
    expect(
      fragmentMatchKey({ ...ref, [key]: typeof value === "string" ? value + "x" : value + 1 }),
    ).not.toBe(fragmentMatchKey(ref));
  }
  expect(Object.fromEntries(quoteParameters(ref))).toEqual({
    ch: "chapter",
    p: "1",
    s: "2",
    e: "4",
    rev: "8",
    tv: "3",
  });
});

it("keeps a versioned or chapter quote unresolved even if the cached pool has a match", () => {
  const legacy = { workSlug: "story", paragraphIndex: 0, offsetStart: 0, offsetEnd: 4 };
  const pool = new Map([[fragmentMatchKey(legacy), "legacy"]]);
  expect(matchLegacyFragment(legacy, pool)).toBe("legacy");
  for (const version of [{ chapterSlug: "two" }, { contentRevision: 2 }, { textVersion: 2 }]) {
    const ref = { ...legacy, ...version };
    pool.set(fragmentMatchKey(ref), "stale");
    expect(matchLegacyFragment(ref, pool)).toBeUndefined();
  }
});

it("commits a replacement EPUB and a single reset together and rolls both back on failure", async () => {
  const webRequire = createRequire(new URL("../apps/web/package.json", import.meta.url));
  const { zipSync } = webRequire("fflate") as {
    zipSync(entries: Record<string, Uint8Array>): Uint8Array;
  };
  const { client } = await createP2Database();
  const root = await mkdtemp(join(tmpdir(), "reading-revision-"));
  try {
    const storage = new LocalStorageProvider(root, "test-secret");
    const user = await seedUser(client, { role: "admin" });
    const bookId = await seedReadingBook(client, {
      uploadedById: user,
      slug: "book",
      accessMode: "enrolled_only",
    });
    const upload = async (text: string) => {
      const epub = zipSync({
        mimetype: Buffer.from("application/epub+zip"),
        "META-INF/container.xml": Buffer.from(
          '<container><rootfiles><rootfile full-path="content.opf"/></rootfiles></container>',
        ),
        "content.opf": Buffer.from(
          '<package><manifest><item id="ch" href="ch.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="ch"/></spine></package>',
        ),
        "ch.xhtml": Buffer.from(`<html><body><h1>Chapter</h1><p>${text}</p></body></html>`),
      });
      const contentType = "application/epub+zip";
      const job = await createUploadJob(client, {
        uploaderUserId: user,
        purpose: "reading_book",
        targetEntityId: bookId,
        expectedMime: contentType,
        declaredBytes: epub.byteLength,
      });
      await storage.putObject("staging", job.stagingKey, epub, { contentType });
      return processUploadJob(job.jobId, { client, storage });
    };
    expect(await upload("original")).toMatchObject({ status: "committed" });
    await enrollReadingBook(client, user, { bookSlug: "book", authorSlug: null });
    const read = () => readingChanges(client, user, { bookSlug: "book", epoch: 1, cursor: 0 });
    expect(await read()).toMatchObject({ epoch: 1, contentRevision: 1, reset: false });
    const html = async () =>
      String(
        (await client.execute("SELECT sanitized_html FROM reading_chapters")).rows[0]
          ?.sanitized_html,
      );
    await client.execute(
      "CREATE TRIGGER reject_reset BEFORE INSERT ON mobile_changes WHEN NEW.op='reset' BEGIN SELECT RAISE(ABORT,'reset failed'); END",
    );
    expect(await upload("rejected")).toMatchObject({ status: "failed" });
    expect(await html()).toContain("original");
    expect(await read()).toMatchObject({ epoch: 1, contentRevision: 1, reset: false, cursor: 0 });
    await client.execute("DROP TRIGGER reject_reset");
    expect(await upload("replacement")).toMatchObject({ status: "committed" });
    expect(await html()).toContain("replacement");
    expect(await read()).toMatchObject({
      epoch: 2,
      contentRevision: 2,
      reset: true,
      cursor: 1,
      changes: [],
    });
  } finally {
    client.close();
    await rm(root, { recursive: true, force: true });
  }
});
