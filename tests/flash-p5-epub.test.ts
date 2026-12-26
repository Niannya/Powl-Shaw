import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateRawSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { cacheTag } from "@powlshaw/contracts";
import type { DatabaseHandle } from "../packages/db/src/index.js";
import type { SessionActor } from "../apps/web/src/server/auth/session";
import {
  epubWordCount,
  extractEpubCoverImage,
  sanitizeEpubHtml,
  splitEpub,
} from "../apps/web/src/lib/server/epub-splitter";
import { LocalStorageProvider } from "../apps/web/src/server/storage/local-storage";
import {
  clearReadingBookCover,
  resolveReadingBookCover,
  saveReadingBookCover,
} from "../apps/web/src/server/reading/covers";
import { authorizeUploadTarget } from "../apps/web/src/server/uploads/authorize";
import { createUploadJob } from "../apps/web/src/server/uploads/jobs";
import { processUploadJob } from "../apps/web/src/server/uploads/pipeline";
import { detectMime } from "../apps/web/src/server/uploads/validation";
import {
  createP2Database,
  P2_NOW,
  readSiteSetting,
  seedReadingBook,
  seedUser,
} from "./helpers/p2-db";

const ADMIN_ID = "u-admin";
const ACTOR: SessionActor = {
  id: ADMIN_ID,
  username: ADMIN_ID,
  role: "admin",
  status: "active",
};

const PNG_1X1_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const pngBytes = (): Uint8Array => new Uint8Array(Buffer.from(PNG_1X1_BASE64, "base64"));

interface ZipEntry {
  name: string;
  data: Uint8Array;
  /** Per-entry override; EPUB requires `mimetype` to stay uncompressed. */
  compression?: "stored" | "deflate";
}

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * Builds a real ZIP archive. `deflate` exercises fflate's `UnzipInflate`;
 * `stored` exercises the pass-through decoder. Both must stream identically.
 */
function buildZip(entries: ZipEntry[], compression: "stored" | "deflate" = "stored"): Uint8Array {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const entryCompression = entry.compression ?? compression;
    const method = entryCompression === "deflate" ? 8 : 0;
    const raw = Buffer.from(entry.data);
    const payload = entryCompression === "deflate" ? deflateRawSync(raw) : raw;
    const name = Buffer.from(entry.name, "utf8");
    const crc = crc32(entry.data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(payload.byteLength, 18);
    local.writeUInt32LE(entry.data.byteLength, 22);
    local.writeUInt16LE(name.length, 26);
    locals.push(local, name, payload);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(payload.byteLength, 20);
    central.writeUInt32LE(entry.data.byteLength, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);
    offset += 30 + name.length + payload.byteLength;
  }
  const centralBuffer = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuffer.byteLength, 12);
  eocd.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...locals, centralBuffer, eocd]));
}

/** Deterministic incompressible bytes so a deflated entry still spans slices. */
function pseudoRandomBytes(length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  let state = 0x9e3779b9;
  for (let index = 0; index < length; index += 1) {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    bytes[index] = (value ^ (value >>> 14)) >>> 24;
  }
  return bytes;
}

function buildEpub(input: {
  chapters: Array<{ id: string; href: string; body: string }>;
  images?: Array<{ id?: string; href: string; data: Uint8Array; properties?: string }>;
  metaCoverId?: string;
  guideCoverHref?: string;
  nav?: { href: string; body: string };
  extras?: ZipEntry[];
  compression?: "stored" | "deflate";
}): Uint8Array {
  const enc = (value: string) => new TextEncoder().encode(value);
  const manifest: string[] = [];
  const spine: string[] = [];
  const entries: ZipEntry[] = [
    // EPUB OCF requires the mimetype record to be first and uncompressed.
    { name: "mimetype", data: enc("application/epub+zip"), compression: "stored" },
    {
      name: "META-INF/container.xml",
      data: enc(
        '<?xml version="1.0"?><container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>',
      ),
    },
  ];
  for (const chapter of input.chapters) {
    manifest.push(
      `<item id="${chapter.id}" href="${chapter.href}" media-type="application/xhtml+xml"/>`,
    );
    spine.push(`<itemref idref="${chapter.id}"/>`);
    entries.push({
      name: `OEBPS/${chapter.href}`,
      data: enc(
        `<html><head><title>${chapter.id}</title></head><body>${chapter.body}</body></html>`,
      ),
    });
  }
  if (input.nav) {
    manifest.push(
      `<item id="nav" href="${input.nav.href}" media-type="application/xhtml+xml" properties="nav"/>`,
    );
    entries.push({ name: `OEBPS/${input.nav.href}`, data: enc(input.nav.body) });
  }
  for (const [index, image] of (input.images ?? []).entries()) {
    manifest.push(
      `<item id="${image.id ?? `img${index}`}" href="${image.href}" media-type="image/png" properties="${image.properties ?? ""}"/>`,
    );
    entries.push({ name: `OEBPS/${image.href}`, data: image.data });
  }
  const metadata = input.metaCoverId
    ? `<metadata><meta name="cover" content="${input.metaCoverId}"/></metadata>`
    : "";
  const guide = input.guideCoverHref
    ? `<guide><reference type="cover" href="${input.guideCoverHref}"/></guide>`
    : "";
  entries.push({
    name: "OEBPS/content.opf",
    data: enc(
      `<?xml version="1.0"?><package>${metadata}<manifest>` +
        manifest.join("") +
        "</manifest><spine>" +
        spine.join("") +
        `</spine>${guide}</package>`,
    ),
  });
  entries.push(...(input.extras ?? []));
  return buildZip(entries, input.compression ?? "stored");
}

const QUOTE = "这一段是旧版第二章里独特而完整的长句，重新切分后仍然原样出现在新的章节之中。";

function twoChapterEpub(compression: "stored" | "deflate" = "stored"): Uint8Array {
  return buildEpub({
    compression,
    chapters: [
      {
        id: "ch1",
        href: "ch1.xhtml",
        body: '<h1>第一章</h1><p>开头段落</p><img src="pic.png" alt="图"/>',
      },
      { id: "ch2", href: "ch2.xhtml", body: `<h2>第二章</h2><p>${QUOTE}</p>` },
    ],
    images: [{ href: "pic.png", data: pngBytes() }],
  });
}

describe("EPUB cover extraction", () => {
  it("does not expose an illustration or an unlisted raster as a cover", async () => {
    expect(await extractEpubCoverImage(twoChapterEpub())).toBeNull();
    const epub = buildEpub({
      chapters: [],
      images: [
        { href: "discovery.jpg", data: pngBytes() },
        { href: "cover/ch01.jpg", data: pngBytes() },
      ],
      extras: [{ name: "OEBPS/unlisted.jpg", data: pngBytes() }],
    });
    expect(await extractEpubCoverImage(epub)).toBeNull();
  });

  it.each([
    { href: "chapter-12-cover-art.png" },
    { href: "Cover.jpg" },
    { href: "art.png", id: "cover" },
  ])("keeps a filename or manifest ID private without a declaration ($href)", async (image) => {
    const epub = buildEpub({
      chapters: [{ id: "chapter", href: "chapter.xhtml", body: `<img src="${image.href}"/>` }],
      images: [{ ...image, data: pngBytes() }],
    });
    expect(await extractEpubCoverImage(epub)).toBeNull();
  });

  it("accepts a single guide image but rejects multiple candidates before resolving paths", async () => {
    const fromGuide = (body: string) =>
      extractEpubCoverImage(
        buildEpub({
          chapters: [{ id: "front", href: "front.xhtml", body }],
          guideCoverHref: "front.xhtml",
          images: [
            { href: "art.png", data: pngBytes() },
            { href: "second.png", data: pngBytes() },
          ],
        }),
      );
    const single = '<img src="art.png"/>';
    expect(await fromGuide(single)).toEqual(pngBytes());
    expect(await fromGuide('<svg><image xlink:href="art.png"/></svg>')).toEqual(pngBytes());
    expect(await fromGuide("<p>Chapter twelve</p>" + single)).toBeNull();
    expect(await fromGuide('<source src="art.png"/>')).toBeNull();
    expect(await fromGuide(single + '<img src="second.png"/>')).toBeNull();
    expect(await fromGuide(single + '<svg:image xlink:href="missing.png"/>')).toBeNull();
  });

  it("requires a declaration and honors property, meta and extensionless guide priority", async () => {
    const input = {
      chapters: [{ id: "cover", href: "cover.xhtml", body: "<p>Title</p>" }],
      images: [
        { href: "illustration.png", data: Uint8Array.of(0) },
        { href: "images/Cover.jpg", data: Uint8Array.of(1) },
        { href: "images/front", data: Uint8Array.of(2) },
        { href: "meta.png", data: Uint8Array.of(3) },
      ],
    };
    const guide = { ...input, guideCoverHref: "images/front" };
    const meta = { ...guide, metaCoverId: "img3" };
    const property = {
      ...meta,
      images: [
        ...meta.images,
        { href: "main.png", properties: "cover-image", data: Uint8Array.of(4) },
      ],
    };
    expect(await extractEpubCoverImage(buildEpub(input))).toBeNull();
    for (const [index, fixture] of [guide, meta, property].entries()) {
      expect(await extractEpubCoverImage(buildEpub(fixture))).toEqual(Uint8Array.of(index + 2));
    }
  });
});

describe("P5.1 streamed EPUB splitting", () => {
  it("streams a multi-chunk >64 KiB archive and keeps every entry", async () => {
    const paragraph = "滚滚长江东逝水，浪花淘尽英雄。";
    const hugeChapter = `<h1>第一章</h1><p>${paragraph.repeat(8000)}</p><img src="noise.png" alt="插图"/>`;
    const noise = pseudoRandomBytes(220 * 1024);
    const epub = buildEpub({
      compression: "deflate",
      chapters: [
        { id: "ch1", href: "ch1.xhtml", body: hugeChapter },
        { id: "ch2", href: "ch2.xhtml", body: "<h2>第二章</h2><p>短</p>" },
      ],
      images: [{ href: "noise.png", data: noise }],
    });
    // The archive must cross the 64 KiB slice boundary several times.
    expect(epub.byteLength).toBeGreaterThan(64 * 1024 * 2);

    const chapters = await splitEpub(epub);
    expect(chapters.length).toBe(2);
    expect(chapters[0]?.html.length).toBeGreaterThan(100 * 1024);
    expect(epubWordCount(chapters[0]?.html ?? "")).toBeGreaterThan(10_000);
    expect(chapters[0]?.images.length).toBe(1);
    expect(chapters[0]?.images[0]?.bytes.byteLength).toBe(noise.byteLength);
    expect(chapters[0]?.images[0]?.bytes).toEqual(noise);
    expect(chapters[1]?.title).toBe("第二章");
  });

  it("rejects a DRM-encrypted package", async () => {
    const enc = (value: string) => new TextEncoder().encode(value);
    const drm = buildEpub({
      chapters: [{ id: "ch1", href: "ch1.xhtml", body: "<p>正文</p>" }],
      extras: [
        {
          name: "META-INF/encryption.xml",
          data: enc('<?xml version="1.0"?><encryption><EncryptedData/></encryption>'),
        },
      ],
    });
    await expect(splitEpub(drm)).rejects.toThrow(/DRM-protected/);
  });

  it("rejects a payload that is not a ZIP archive", async () => {
    await expect(splitEpub(new TextEncoder().encode("plain text payload"))).rejects.toThrow(
      /not a readable ZIP archive/,
    );
  });

  it("rejects a ZIP archive with more entries than the cap", () => {
    const entries: ZipEntry[] = Array.from({ length: 2_005 }, (_unused, index) => ({
      name: `pad-${index}.txt`,
      data: new Uint8Array([0x41]),
    }));
    const archive = buildZip(entries);
    return expect(splitEpub(archive)).rejects.toThrow(/more than 2000 entries/);
  });

  it("splits a spine item at nav fragments into separate chapters", async () => {
    const epub = buildEpub({
      chapters: [
        {
          id: "ch1",
          href: "ch1.xhtml",
          body: "<h1>开篇</h1><p>a</p><h2 id='s2'>二</h2><p>b</p><h2 id='s3'>三</h2><p>c</p>",
        },
      ],
      nav: {
        href: "nav.xhtml",
        body:
          '<html><body><nav epub:type="toc"><ol>' +
          '<li><a href="ch1.xhtml#s2">二</a></li><li><a href="ch1.xhtml#s3">三</a></li>' +
          "</ol></nav></body></html>",
      },
    });
    const chapters = await splitEpub(epub);
    expect(chapters.length).toBe(2);
    expect(chapters[0]?.title).toBe("二");
    expect(chapters[1]?.title).toBe("三");
    expect(chapters[0]?.html).toContain("b");
    expect(chapters[0]?.html).not.toContain("c");
    expect(chapters[1]?.html).toContain("c");
  });

  it("strips scripts and external images but keeps local illustrations", async () => {
    const epub = buildEpub({
      chapters: [
        {
          id: "ch1",
          href: "ch1.xhtml",
          body:
            "<h1>章</h1><script>alert(1)</script><style>body{}</style>" +
            '<a href="&#106;avascript:alert(1)">x</a>' +
            '<img src="https://evil.example/x.png" alt="x"/>' +
            '<img src="pic.png" alt="图"/>',
        },
      ],
      images: [{ href: "pic.png", data: pngBytes() }],
    });
    const chapters = await splitEpub(epub);
    const html = chapters[0]?.html ?? "";
    expect(html).not.toContain("<script");
    expect(html).not.toContain("<style");
    expect(html).not.toMatch(/javascript/i);
    expect(html).not.toContain("evil.example");
    expect(html).toContain('src="pic.png"');
    expect(chapters[0]?.images.length).toBe(1);
    expect(sanitizeEpubHtml('<img src="https://evil.example/x.png"/>')).not.toContain(
      "evil.example",
    );
  });
});

describe("P5.1 reading book re-upload identity", () => {
  let handle: DatabaseHandle;
  let storage: LocalStorageProvider;
  let root: string;

  beforeAll(async () => {
    handle = await createP2Database();
    await seedUser(handle.client, { id: ADMIN_ID, username: ADMIN_ID, role: "admin" });
    root = await mkdtemp(join(tmpdir(), "powlshaw-p5-epub-"));
    storage = new LocalStorageProvider(root, "test-secret");
  });
  afterAll(async () => {
    handle.client.close();
    await rm(root, { recursive: true, force: true });
  });

  async function upload(bookId: string, bytes: Uint8Array) {
    const job = await createUploadJob(handle.client, {
      uploaderUserId: ADMIN_ID,
      purpose: "reading_book",
      targetEntityId: bookId,
      expectedMime: "application/epub+zip",
      declaredBytes: bytes.byteLength,
    });
    await storage.putObject("staging", job.stagingKey, bytes, {
      contentType: "application/epub+zip",
    });
    return processUploadJob(job.jobId, { client: handle.client, storage });
  }

  it("stores a declared cover privately and queues book and index invalidation", async () => {
    const bookId = await seedReadingBook(handle.client, {
      id: "rb-p5-cover",
      slug: "p5-cover",
      uploadedById: ADMIN_ID,
      status: "active",
    });
    const epub = buildEpub({
      chapters: [{ id: "ch1", href: "ch1.xhtml", body: "<p>Chapter one</p>" }],
      images: [{ href: "front.png", data: pngBytes(), properties: "cover-image" }],
    });
    const put = vi.spyOn(storage, "putObject");
    try {
      expect((await upload(bookId, epub)).status).toBe("committed");
      expect(put).toHaveBeenCalledWith(
        "media",
        expect.stringMatching(/^reading-covers\/rb-p5-cover\/.+\.webp$/),
        expect.any(Uint8Array),
        expect.objectContaining({ cacheControl: "private, no-store" }),
      );
    } finally {
      put.mockRestore();
    }
    expect(await readSiteSetting(handle.client, "cache.pending_tags")).toEqual(
      expect.arrayContaining([cacheTag.reading("p5-cover"), cacheTag.readingIndex()]),
    );
  });

  it("versions auto replacements and protects manual covers and removals during re-import", async () => {
    const client = handle.client;
    const bookId = await seedReadingBook(client, {
      id: "rb-p5-guard",
      slug: "p5-guard",
      uploadedById: ADMIN_ID,
      status: "active",
    });
    const epub = buildEpub({
      chapters: [{ id: "c1", href: "c1.xhtml", body: "<p>One</p>" }],
      images: [{ href: "jacket.png", data: pngBytes(), properties: "cover-image" }],
    });
    const setting = () => readSiteSetting(client, `reading.cover.${bookId}`);
    const run = async () => expect((await upload(bookId, epub)).status).toBe("committed");
    const discarded = vi.spyOn(storage, "deleteObject");
    const originalPut = storage.putObject.bind(storage);
    const put = vi.spyOn(storage, "putObject");
    try {
      await run();
      const first = await resolveReadingBookCover(client, bookId);
      expect(await setting()).toMatchObject({ source: "auto", version: 1 });
      await run();
      expect(await setting()).toMatchObject({ source: "auto", version: 2 });
      expect(discarded).toHaveBeenCalledWith("media", first?.storageKey);
      const manual = await saveReadingBookCover(client, storage, ADMIN_ID, bookId, pngBytes());
      await run();
      expect(await setting()).toMatchObject({
        source: "manual",
        version: 3,
        storageKey: manual.storageKey,
      });
      expect(discarded).not.toHaveBeenCalledWith("media", manual.storageKey);
      // Simulate a removal after R2 accepts the candidate but before the book write locks.
      let rejected = "";
      put.mockImplementation(async (...args) => {
        const result = await originalPut(...args);
        if (args[1].startsWith("reading-covers/")) {
          rejected = args[1];
          await clearReadingBookCover(client, storage, bookId);
        }
        return result;
      });
      await run();
      put.mockRestore();
      expect(rejected).not.toBe("");
      expect(discarded).toHaveBeenCalledWith("media", rejected);
      expect(discarded).toHaveBeenCalledWith("media", manual.storageKey);
      await run();
      expect(await setting()).toMatchObject({ source: "removed", version: 4 });
      expect(await resolveReadingBookCover(client, bookId)).toBeNull();
    } finally {
      put.mockRestore();
      discarded.mockRestore();
    }
  });

  it("keeps chapter ids and an anchored bubble across a re-upload", async () => {
    const bookId = await seedReadingBook(handle.client, {
      id: "rb-p5-reup",
      slug: "p5-reup",
      uploadedById: ADMIN_ID,
      status: "active",
    });
    const first = await upload(bookId, twoChapterEpub());
    expect(first.status).toBe("committed");
    expect(await readSiteSetting(handle.client, `reading.cover.${bookId}`)).toBeNull();

    const before = await handle.client.execute({
      sql: "SELECT id, chapter_index FROM reading_chapters WHERE book_id = ? ORDER BY chapter_index",
      args: [bookId],
    });
    expect(before.rows.length).toBe(2);
    const chapterIds = before.rows.map((row) => String(row["id"]));
    const secondChapterId = chapterIds[1]!;
    await handle.client.execute({
      sql: `INSERT INTO margin_bubbles
              (id, target_type, target_id, user_id, display_name, quote_exact, note_text, created_at, updated_at)
            VALUES ('b-p5','book_chapter',?,'u-admin','admin',?,'note',?,?)`,
      args: [secondChapterId, QUOTE, P2_NOW, P2_NOW],
    });
    const oldAssets = await handle.client.execute({
      sql: "SELECT storage_key FROM media_assets WHERE owner_type = 'reading_book' AND owner_id = ?",
      args: [bookId],
    });
    const oldKey = String(oldAssets.rows[0]?.["storage_key"]);

    const second = await upload(bookId, twoChapterEpub());
    expect(second.status).toBe("committed");

    const after = await handle.client.execute({
      sql: "SELECT id, chapter_index FROM reading_chapters WHERE book_id = ? ORDER BY chapter_index",
      args: [bookId],
    });
    expect(after.rows.map((row) => String(row["id"]))).toEqual(chapterIds);
    expect(Number(after.rows.length)).toBe(2);

    const bubble = await handle.client.execute({
      sql: "SELECT target_id FROM margin_bubbles WHERE id = 'b-p5'",
      args: [],
    });
    expect(String(bubble.rows[0]?.["target_id"])).toBe(secondChapterId);

    const assets = await handle.client.execute({
      sql: "SELECT storage_key FROM media_assets WHERE owner_type = 'reading_book' AND owner_id = ?",
      args: [bookId],
    });
    expect(assets.rows.length).toBe(1);
    expect(String(assets.rows[0]?.["storage_key"])).not.toBe(oldKey);
    expect(await storage.getObject("media", oldKey)).toBeNull();
  });

  it("writes canonical members-only book_chapter search documents on import", async () => {
    const bookId = await seedReadingBook(handle.client, {
      id: "rb-p5-search",
      slug: "p5-search",
      uploadedById: ADMIN_ID,
      status: "active",
    });
    const first = await upload(bookId, twoChapterEpub());
    expect(first.status).toBe("committed");

    const chapters = await handle.client.execute({
      sql: "SELECT id, chapter_index, title FROM reading_chapters WHERE book_id = ? ORDER BY chapter_index",
      args: [bookId],
    });
    const docs = await handle.client.execute({
      sql: `SELECT sd.entity_id, sd.visibility_scope, sd.plain_excerpt_text
              FROM search_documents sd
              JOIN reading_chapters c ON c.id = sd.entity_id
             WHERE sd.doc_type = 'book_chapter' AND c.book_id = ?
             ORDER BY c.chapter_index`,
      args: [bookId],
    });
    expect(docs.rows.length).toBe(2);
    for (const [index, row] of docs.rows.entries()) {
      expect(String(row["entity_id"])).toBe(String(chapters.rows[index]?.["id"]));
      expect(row["visibility_scope"]).toBe("members_only");
      expect(String(row["plain_excerpt_text"]).length).toBeGreaterThan(0);
    }
    const second = await upload(bookId, twoChapterEpub());
    expect(second.status).toBe("committed");
    const afterSecond = await handle.client.execute({
      sql: `SELECT COUNT(*) AS count FROM search_documents sd
              JOIN reading_chapters c ON c.id = sd.entity_id
             WHERE sd.doc_type = 'book_chapter' AND c.book_id = ?`,
      args: [bookId],
    });
    expect(Number(afterSecond.rows[0]?.["count"])).toBe(2);
  });

  it("rejects a taken-down book and leaves chapters and media untouched", async () => {
    const bookId = await seedReadingBook(handle.client, {
      id: "rb-p5-taken-down",
      slug: "p5-taken-down",
      uploadedById: ADMIN_ID,
      status: "active",
    });
    const first = await upload(bookId, twoChapterEpub());
    expect(first.status).toBe("committed");

    const chaptersBefore = await handle.client.execute({
      sql: "SELECT id, chapter_index, title, sanitized_html, word_count FROM reading_chapters WHERE book_id = ? ORDER BY chapter_index",
      args: [bookId],
    });
    const assetsBefore = await handle.client.execute({
      sql: "SELECT id, storage_key, file_name, byte_size FROM media_assets WHERE owner_type = 'reading_book' AND owner_id = ?",
      args: [bookId],
    });
    await handle.client.execute({
      sql: "UPDATE reading_books SET status = 'taken_down', taken_down_at = ? WHERE id = ?",
      args: [P2_NOW, bookId],
    });

    const second = await upload(bookId, twoChapterEpub("deflate"));
    expect(second.status).toBe("failed");
    if (second.status === "failed") expect(second.error).toMatch(/taken down/i);

    const chaptersAfter = await handle.client.execute({
      sql: "SELECT id, chapter_index, title, sanitized_html, word_count FROM reading_chapters WHERE book_id = ? ORDER BY chapter_index",
      args: [bookId],
    });
    const assetsAfter = await handle.client.execute({
      sql: "SELECT id, storage_key, file_name, byte_size FROM media_assets WHERE owner_type = 'reading_book' AND owner_id = ?",
      args: [bookId],
    });
    expect(chaptersAfter.rows).toEqual(chaptersBefore.rows);
    expect(assetsAfter.rows).toEqual(assetsBefore.rows);
    for (const row of assetsAfter.rows) {
      expect(await storage.getObject("media", String(row["storage_key"]))).not.toBeNull();
    }
    const book = await handle.client.execute({
      sql: "SELECT total_chapters FROM reading_books WHERE id = ?",
      args: [bookId],
    });
    expect(Number(book.rows[0]?.["total_chapters"])).toBe(2);
  });

  it("rejects a book whose copyright_basis is not publishable", async () => {
    const bookId = await seedReadingBook(handle.client, {
      id: "rb-p5-basis",
      slug: "p5-basis",
      uploadedById: ADMIN_ID,
      status: "active",
    });
    await handle.client.execute({
      sql: "UPDATE reading_books SET copyright_basis = 'unlicensed_scan' WHERE id = ?",
      args: [bookId],
    });
    const outcome = await upload(bookId, twoChapterEpub());
    expect(outcome.status).toBe("failed");
    if (outcome.status === "failed") expect(outcome.error).toMatch(/copyright_basis/);
    const chapters = await handle.client.execute({
      sql: "SELECT id FROM reading_chapters WHERE book_id = ?",
      args: [bookId],
    });
    expect(chapters.rows.length).toBe(0);
  });

  it("denies presign authorization for a taken-down reading book", async () => {
    const bookId = await seedReadingBook(handle.client, {
      id: "rb-p5-presign",
      slug: "p5-presign",
      uploadedById: ADMIN_ID,
      status: "active",
    });
    expect(await authorizeUploadTarget(handle.client, ACTOR, "reading_book", bookId)).toEqual({
      ok: true,
    });
    await handle.client.execute({
      sql: "UPDATE reading_books SET status = 'taken_down', taken_down_at = ? WHERE id = ?",
      args: [P2_NOW, bookId],
    });
    expect(await authorizeUploadTarget(handle.client, ACTOR, "reading_book", bookId)).toEqual({
      ok: false,
      reason: "target_not_found",
    });
  });

  it("commits EPUBs whose mimetype is deflated, placed past 4 KiB, or omitted and handles backslash/namespaced OPF", async () => {
    const enc = (value: string) => new TextEncoder().encode(value);
    const pad = pseudoRandomBytes(8192);
    const repackedEpub = buildZip(
      [
        { name: "OEBPS\\cover.bin", data: pad, compression: "stored" },
        { name: "mimetype", data: enc("application/epub+zip"), compression: "deflate" },
        {
          name: "META-INF\\container.xml",
          data: enc(
            '<?xml version="1.0"?><ocf:container><ocf:rootfiles><ocf:rootfile full-path="/OEBPS/content.opf"/></ocf:rootfiles></ocf:container>',
          ),
        },
        {
          name: "OEBPS\\content.opf",
          data: enc(
            '<?xml version="1.0"?><opf:package><opf:manifest>' +
              '<opf:item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/>' +
              '</opf:manifest><opf:spine><opf:itemref idref="ch1"/></opf:spine></opf:package>',
          ),
        },
        {
          name: "OEBPS\\ch1.xhtml",
          data: enc("<html><body><h1>第一回</h1><p>佛兰德镜子正文</p></body></html>"),
        },
      ],
      "deflate",
    );

    expect(detectMime(repackedEpub)).toBe("application/epub+zip");

    const bookId = await seedReadingBook(handle.client, {
      id: "rb-p5-repacked",
      slug: "p5-repacked",
      uploadedById: ADMIN_ID,
      status: "recruiting",
    });
    const outcome = await upload(bookId, repackedEpub);
    expect(outcome.status).toBe("committed");

    const chapters = await handle.client.execute({
      sql: "SELECT chapter_index, title FROM reading_chapters WHERE book_id = ? ORDER BY chapter_index",
      args: [bookId],
    });
    expect(chapters.rows).toEqual([{ chapter_index: 1, title: "第一回" }]);

    // DOCX/XLSX past 4 KiB are also identified via the central directory, while bare ZIPs stay rejected.
    const lateDocx = buildZip([
      { name: "word/media/large.bin", data: pad, compression: "stored" },
      { name: "word/document.xml", data: enc("<w:document/>"), compression: "deflate" },
    ]);
    const lateXlsx = buildZip([
      { name: "xl/sharedStrings.xml", data: pad, compression: "stored" },
      { name: "xl/workbook.xml", data: enc("<workbook/>"), compression: "deflate" },
    ]);
    const plainZip = buildZip([{ name: "notes.txt", data: enc("plain zip") }]);

    expect(detectMime(lateDocx)).toBe(
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    );
    expect(detectMime(lateXlsx)).toBe(
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    );
    expect(detectMime(plainZip)).toBe("application/zip");
  });
});
