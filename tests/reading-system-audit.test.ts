import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { DatabaseHandle } from "../packages/db/src/client";
import { cacheTag } from "@powlshaw/contracts";
import { hashSessionToken } from "../apps/web/src/server/auth/session";
import { randomUrlSafeToken } from "../apps/web/src/server/auth/tokens";
import { getDatabase } from "../apps/web/src/server/db";
import { getStorageProvider } from "../apps/web/src/server/storage";
import { LocalStorageProvider } from "../apps/web/src/server/storage/local-storage";
import { sanitizeEpubHtml, splitEpub } from "../apps/web/src/lib/server/epub-splitter";
import { loadReadingEssayDetail } from "../apps/web/src/server/reading/essays";
import { enrollReadingBook, syncReadingProgress } from "../apps/web/src/server/reading/enroll";
import { findEnrollment } from "../apps/web/src/server/reading/permissions";
import { createUploadJob } from "../apps/web/src/server/uploads/jobs";
import { processUploadJob } from "../apps/web/src/server/uploads/pipeline";
import { POST as presignRoute } from "../apps/web/src/app/api/desk/uploads/presign/route";
import {
  createP2Database,
  jsonRequest,
  P2_NOW,
  seedAuthor,
  seedReadingBook,
  seedReadingEssay,
  seedSession,
  seedUser,
} from "./helpers/p2-db";

vi.mock("../apps/web/src/server/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../apps/web/src/server/db")>()),
  getDatabase: vi.fn(),
}));

vi.mock("../apps/web/src/server/storage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../apps/web/src/server/storage")>()),
  getStorageProvider: vi.fn(),
}));

const webRequire = createRequire(new URL("../apps/web/package.json", import.meta.url));
const { zipSync } = webRequire("fflate") as {
  zipSync(entries: Record<string, Uint8Array>, options: { level: 0 }): Uint8Array;
};

const PNG_1X1_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

function makeEpub(options: {
  chapters: Array<{ id: string; href: string; body: string }>;
  ncx?: string;
  images?: Array<{ href: string; data: Uint8Array; mediaType?: string }>;
}): Uint8Array {
  const enc = (value: string) => new TextEncoder().encode(value);
  const manifest: string[] = [];
  const spine: string[] = [];
  const entries: Record<string, Uint8Array> = {
    mimetype: enc("application/epub+zip"),
    "META-INF/container.xml": enc(
      '<?xml version="1.0"?><container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>',
    ),
  };
  for (const ch of options.chapters) {
    manifest.push(`<item id="${ch.id}" href="${ch.href}" media-type="application/xhtml+xml"/>`);
    spine.push(`<itemref idref="${ch.id}"/>`);
    entries[`OEBPS/${ch.href}`] = enc(`<html><body>${ch.body}</body></html>`);
  }
  if (options.ncx) {
    manifest.push(`<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>`);
    entries["OEBPS/toc.ncx"] = enc(options.ncx);
  }
  for (const [idx, img] of (options.images ?? []).entries()) {
    manifest.push(
      `<item id="img${idx}" href="${img.href}" media-type="${img.mediaType ?? "image/png"}"/>`,
    );
    entries[`OEBPS/${img.href}`] = img.data;
  }
  entries["OEBPS/content.opf"] = enc(
    `<?xml version="1.0"?><package><manifest>${manifest.join("")}</manifest><spine${options.ncx ? ' toc="ncx"' : ""}>${spine.join("")}</spine></package>`,
  );
  return zipSync(entries, { level: 0 });
}

describe("reading system bug regressions", () => {
  let handle: DatabaseHandle;
  let root: string;
  let storage: LocalStorageProvider;
  let adminId: string;
  let adminHeaders: Record<string, string>;

  beforeEach(async () => {
    handle = await createP2Database();
    root = await mkdtemp(join(tmpdir(), "powlshaw-reading-audit-"));
    storage = new LocalStorageProvider(root, "test-secret");
    vi.mocked(getDatabase).mockResolvedValue(handle);
    vi.mocked(getStorageProvider).mockReturnValue(storage);
    adminId = await seedUser(handle.client, { username: "audit-admin", role: "admin" });
    const token = randomUrlSafeToken(32);
    await seedSession(handle.client, {
      userId: adminId,
      tokenHash: hashSessionToken(token),
      createdAt: P2_NOW,
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    });
    adminHeaders = { cookie: `ps_session=${token}` };
  });

  afterEach(async () => {
    handle.client.close();
    await rm(root, { recursive: true, force: true });
    vi.clearAllMocks();
  });

  it("blocks presign when expectedBookSlug mismatches targetEntityId or allowOverwrite is false on populated book", async () => {
    const flenderId = await seedReadingBook(handle.client, {
      id: "rb-flender",
      slug: "flender",
      title: "佛兰德镜子",
      uploadedById: adminId,
      status: "recruiting",
    });
    const epub = makeEpub({
      chapters: [
        { id: "c1", href: "c1.xhtml", body: "<h1>第一章</h1><p>佛兰德原文</p>" },
        { id: "c2", href: "c2.xhtml", body: "<h1>第二章</h1><p>继续阅读</p>" },
      ],
    });

    // Wrong slug bound to flender's id must be rejected with 409 target_mismatch
    const mismatchRes = await presignRoute(
      jsonRequest(
        "http://localhost/api/desk/uploads/presign",
        {
          purpose: "reading_book",
          targetEntityId: flenderId,
          expectedBookSlug: "other-book",
          allowOverwrite: false,
          mimeType: "application/epub+zip",
          byteLength: epub.byteLength,
        },
        { headers: adminHeaders },
      ),
    );
    expect(mismatchRes.status).toBe(409);
    expect(await mismatchRes.json()).toMatchObject({ error: "target_mismatch" });

    // First upload on empty book with allowOverwrite: false succeeds
    const firstPresign = await presignRoute(
      jsonRequest(
        "http://localhost/api/desk/uploads/presign",
        {
          purpose: "reading_book",
          targetEntityId: flenderId,
          expectedBookSlug: "flender",
          allowOverwrite: false,
          mimeType: "application/epub+zip",
          byteLength: epub.byteLength,
        },
        { headers: adminHeaders },
      ),
    );
    expect(firstPresign.status).toBe(201);
    const firstJob = (await firstPresign.json()) as { jobId: string };

    // Simulate a second concurrent presign while book still had 0 chapters
    const racingPresign = await presignRoute(
      jsonRequest(
        "http://localhost/api/desk/uploads/presign",
        {
          purpose: "reading_book",
          targetEntityId: flenderId,
          expectedBookSlug: "flender",
          allowOverwrite: false,
          mimeType: "application/epub+zip",
          byteLength: epub.byteLength,
        },
        { headers: adminHeaders },
      ),
    );
    expect(racingPresign.status).toBe(201);
    const racingJob = (await racingPresign.json()) as { jobId: string };

    await storage.putObject("staging", `uploads/${adminId}/${firstJob.jobId}`, epub, {
      contentType: "application/epub+zip",
    });
    const firstCommit = await processUploadJob(firstJob.jobId, { client: handle.client, storage });
    expect(firstCommit.status).toBe("committed");

    // Subsequent presign with allowOverwrite: false on populated book must be rejected with 409
    const blockedPresign = await presignRoute(
      jsonRequest(
        "http://localhost/api/desk/uploads/presign",
        {
          purpose: "reading_book",
          targetEntityId: flenderId,
          expectedBookSlug: "flender",
          allowOverwrite: false,
          mimeType: "application/epub+zip",
          byteLength: epub.byteLength,
        },
        { headers: adminHeaders },
      ),
    );
    expect(blockedPresign.status).toBe(409);
    expect(await blockedPresign.json()).toMatchObject({ error: "book_already_has_chapters" });

    // Racing commit with allowOverwrite: false must also fail closed without overwriting chapters
    const otherEpub = makeEpub({
      chapters: [{ id: "o1", href: "o1.xhtml", body: "<h1>诉讼笔录</h1><p>误传内容</p>" }],
    });
    await storage.putObject("staging", `uploads/${adminId}/${racingJob.jobId}`, epub, {
      contentType: "application/epub+zip",
    });
    const racingCommit = await processUploadJob(racingJob.jobId, {
      client: handle.client,
      storage,
    });
    expect(racingCommit.status).toBe("failed");
    if (racingCommit.status === "failed") {
      expect(racingCommit.error).toContain("book_already_has_chapters");
    }

    // Explicit allowOverwrite: true with matching slug succeeds
    const overwritePresign = await presignRoute(
      jsonRequest(
        "http://localhost/api/desk/uploads/presign",
        {
          purpose: "reading_book",
          targetEntityId: flenderId,
          expectedBookSlug: "flender",
          allowOverwrite: true,
          mimeType: "application/epub+zip",
          byteLength: otherEpub.byteLength,
        },
        { headers: adminHeaders },
      ),
    );
    expect(overwritePresign.status).toBe(201);
  });

  it("queues reading cache tag invalidation and clamps enrollments when a re-upload shortens chapter count", async () => {
    const bookId = await seedReadingBook(handle.client, {
      id: "rb-shorten",
      slug: "shorten-book",
      title: "短章测试",
      uploadedById: adminId,
      status: "active",
    });
    const memberId = await seedUser(handle.client, { username: "reader-shorten" });

    const fiveChapters = makeEpub({
      chapters: [1, 2, 3, 4, 5].map((i) => ({
        id: `c${i}`,
        href: `c${i}.xhtml`,
        body: `<h1>第${i}章</h1><p>第${i}章内容</p>`,
      })),
    });
    const job1 = await createUploadJob(handle.client, {
      uploaderUserId: adminId,
      purpose: "reading_book",
      targetEntityId: bookId,
      expectedMime: "application/epub+zip",
      declaredBytes: fiveChapters.byteLength,
    });
    await storage.putObject("staging", job1.stagingKey, fiveChapters, {
      contentType: "application/epub+zip",
    });
    expect((await processUploadJob(job1.jobId, { client: handle.client, storage })).status).toBe(
      "committed",
    );

    // Pending cache tags should contain reading:shorten-book after commit
    const pending = await handle.client.execute({
      sql: "SELECT value_json FROM site_settings WHERE key = 'cache.pending_tags'",
    });
    const tags = JSON.parse(String(pending.rows[0]?.["value_json"] ?? "[]")) as string[];
    expect(tags).toContain(cacheTag.reading("shorten-book"));

    // Reader advances to chapter 5
    await enrollReadingBook(handle.client, memberId, {
      bookSlug: "shorten-book",
      authorSlug: null,
      spoilerLockEnabled: true,
    });
    await syncReadingProgress(handle.client, memberId, {
      bookSlug: "shorten-book",
      lastChapterIndex: 5,
      lastScrollParagraph: 1,
      completedChapterIndices: [1, 2, 3, 4, 5],
    });
    expect((await findEnrollment(handle.client, bookId, memberId))?.last_chapter_index).toBe(5);

    // Re-upload shorter 2-chapter edition
    const twoChapters = makeEpub({
      chapters: [1, 2].map((i) => ({
        id: `s${i}`,
        href: `s${i}.xhtml`,
        body: `<h1>新第${i}章</h1><p>新版正文${i}</p>`,
      })),
    });
    const job2 = await createUploadJob(handle.client, {
      uploaderUserId: adminId,
      purpose: "reading_book",
      targetEntityId: bookId,
      expectedMime: "application/epub+zip",
      declaredBytes: twoChapters.byteLength,
    });
    await storage.putObject("staging", job2.stagingKey, twoChapters, {
      contentType: "application/epub+zip",
    });
    expect((await processUploadJob(job2.jobId, { client: handle.client, storage })).status).toBe(
      "committed",
    );

    // Enrollment frontier must be clamped to 2 so progress sync never breaks with 400
    const clamped = await findEnrollment(handle.client, bookId, memberId);
    expect(clamped?.last_chapter_index).toBe(2);
    const syncAfter = await syncReadingProgress(handle.client, memberId, {
      bookSlug: "shorten-book",
      lastChapterIndex: clamped?.last_chapter_index ?? 1,
      lastScrollParagraph: 2,
      completedChapterIndices: [1, 2],
      spoilerLockEnabled: false,
    });
    expect(syncAfter.ok).toBe(true);
  });

  it("splits mixed fragmentless + fragment NCX TOC entries cleanly without mislabeling chapters", async () => {
    const epub = makeEpub({
      chapters: [
        {
          id: "ch-no",
          href: "index_split_019.html",
          body: '<p>N</p><p>太阳高照的正文。</p><div id="filepos999"><p>O</p><p>下一章的正文。</p></div>',
        },
      ],
      ncx:
        '<?xml version="1.0"?><ncx><navMap>' +
        '<navPoint id="n1"><navLabel><text>N</text></navLabel><content src="index_split_019.html"/></navPoint>' +
        '<navPoint id="n2"><navLabel><text>O</text></navLabel><content src="index_split_019.html#filepos999"/></navPoint>' +
        "</navMap></ncx>",
    });
    const chapters = await splitEpub(epub);
    expect(chapters.map((c) => c.title)).toEqual(["N", "O"]);
    expect(chapters[0]?.html).toContain("太阳高照");
    expect(chapters[0]?.html).not.toContain("下一章的正文");
    expect(chapters[1]?.html).toContain("下一章的正文");
  });

  it("strips broken relative EPUB links while keeping external http(s) links and preserves SVG raster covers", async () => {
    const sanitized = sanitizeEpubHtml(
      '<p><a href="index_split_001.html#filepos1843">封面</a> <a href="https://example.com/ok">外链</a></p>',
    );
    expect(sanitized).not.toContain("index_split_001.html");
    expect(sanitized).toContain("封面");
    expect(sanitized).toContain('href="https://example.com/ok"');

    const epub = makeEpub({
      chapters: [
        {
          id: "cover",
          href: "titlepage.xhtml",
          body: '<div><svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><image width="1" height="1" xlink:href="cover.png"/></svg></div>',
        },
      ],
      images: [{ href: "cover.png", data: new Uint8Array(Buffer.from(PNG_1X1_BASE64, "base64")) }],
    });
    const chapters = await splitEpub(epub);
    expect(chapters[0]?.html).not.toContain("<svg");
    expect(chapters[0]?.html).toContain('<img src="cover.png"');
    expect(chapters[0]?.images).toHaveLength(1);
  });

  it("loads reading essay detail for public and members-only visibility while blocking taken-down books", async () => {
    const bookId = await seedReadingBook(handle.client, {
      id: "rb-essay-detail",
      slug: "essay-detail-book",
      title: "书评详情测试",
      uploadedById: adminId,
      status: "active",
    });
    const memberId = await seedUser(handle.client, { username: "essay-reader" });
    const authorId = await seedAuthor(handle.client, {
      slug: "essay-detail-pen",
      displayName: "评者",
      claimedByUserId: adminId,
    });
    const publicId = await seedReadingEssay(handle.client, {
      bookId,
      authorId,
      title: "公开长评",
      contentHtml: "<p>公开内容</p>",
      visibility: "public",
    });
    const membersId = await seedReadingEssay(handle.client, {
      bookId,
      authorId,
      title: "社团长评",
      contentHtml: "<p>仅成员内容</p>",
      visibility: "members_only",
    });

    const pubForGuest = await loadReadingEssayDetail(
      handle.client,
      null,
      "essay-detail-book",
      publicId,
    );
    expect(pubForGuest).toMatchObject({ kind: "ok", essay: { title: "公开长评" } });

    const membersForGuest = await loadReadingEssayDetail(
      handle.client,
      null,
      "essay-detail-book",
      membersId,
    );
    expect(membersForGuest).toMatchObject({
      kind: "login_required",
      bookSlug: "essay-detail-book",
    });

    const membersForMember = await loadReadingEssayDetail(
      handle.client,
      memberId,
      "essay-detail-book",
      membersId,
    );
    expect(membersForMember).toMatchObject({ kind: "ok", essay: { title: "社团长评" } });

    await handle.client.execute({
      sql: "UPDATE reading_books SET status = 'taken_down', taken_down_at = ? WHERE id = ?",
      args: [P2_NOW, bookId],
    });
    expect(
      await loadReadingEssayDetail(handle.client, memberId, "essay-detail-book", publicId),
    ).toEqual({ kind: "not_found" });
  });
});
