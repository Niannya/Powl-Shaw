import { createHash, randomUUID } from "node:crypto";
import { cacheTag, extractQuoteParagraphs, isGraphemeRange, z } from "@powlshaw/contracts";
import { enforceNamedAction } from "../auth/rate-limit";
import { schedulePendingTagDrain } from "../cache/drain";
import { mergePendingTagsInTransaction } from "../cache/pending-tags";
import type { LibsqlClient } from "../db";
import { readingInteractionSql } from "../reading/permissions";
import { sanitizeNoteHtml } from "../salon/note-html";
import { extractAndResolveSalonReferences, SALON_REFERENCE_MAX } from "../salon/references";
import { rebuildSalonPostSearchDocument } from "../search/documents";
import { isPublicWorkSlug } from "../works/ids";
import { deviceRequest, failure, mobileJson } from "./anthology";

const positive = z.number().int().positive();
const key = z.string().min(1).max(160);
const quoteSchema = z
  .object({
    targetType: z.enum(["work", "work_chapter", "book_chapter"]),
    slug: key,
    chapterSlug: key.nullish(),
    chapterIndex: positive.nullish(),
    contentRevision: positive,
    textVersion: z.literal(1),
    paragraphIndex: z.number().int().nonnegative(),
    offsetStart: z.number().int().nonnegative(),
    offsetEnd: positive,
    quoteText: z
      .string()
      .min(1)
      .max(2000)
      .refine((s) => Array.from(s).length <= 1000),
  })
  .strict();
const noteSchema = z
  .object({
    operationId: key,
    kind: z.enum(["note", "thread"]).default("note"),
    authorSlug: key.nullish(),
    title: z.string().trim().max(160).nullish(),
    bodyMarkdown: z.string(),
    visibility: z.enum(["public", "members_only"]),
    localExcerpt: z.boolean().default(false),
    quoteSource: quoteSchema.nullish(),
  })
  .strict();

async function resolveSource(
  tx: LibsqlClient,
  userId: string,
  quote: z.infer<typeof quoteSchema>,
  publicPost: boolean,
) {
  let workId: string | null = null;
  let bookId: string | null = null;
  let chapterId: string | null = null;
  let chapterIndex: number | null = null;
  let html: string;
  let revision: number;
  if (quote.targetType === "book_chapter") {
    if (publicPost || !quote.chapterIndex || quote.chapterSlug)
      return failure(403, "book_quote_forbidden");
    const { rows } = await tx.execute({
      sql: `SELECT b.id,b.content_revision,c.id AS chapter_id,c.sanitized_html FROM reading_books b
 JOIN users viewer ON viewer.id=?
 JOIN reading_enrollments enr ON enr.book_id=b.id AND enr.user_id=viewer.id
 JOIN reading_chapters c ON c.book_id=b.id AND c.chapter_index=?
 WHERE b.slug=? AND ${readingInteractionSql()}`,
      args: [userId, quote.chapterIndex, quote.slug],
    });
    const book = rows[0];
    if (!book) return failure(403, "book_unavailable");
    bookId = String(book["id"]);
    chapterId = String(book["chapter_id"]);
    chapterIndex = quote.chapterIndex;
    html = String(book["sanitized_html"]);
    revision = Number(book["content_revision"]);
  } else {
    const chapter = quote.targetType === "work_chapter";
    if (!isPublicWorkSlug(quote.slug) || chapter !== !!quote.chapterSlug)
      return failure(400, "invalid_reference");
    const { rows } = await tx.execute({
      sql: `SELECT id,visibility,version,CASE WHEN ?=1 THEN content_html END AS html FROM works
 WHERE slug=? AND visibility IN ('published','members_only')`,
      args: [Number(!chapter), quote.slug],
    });
    const work = rows[0];
    if (!work || (publicPost && work["visibility"] !== "published"))
      return failure(403, "work_unavailable");
    workId = String(work["id"]);
    if (chapter) {
      // Filter the slug only after ranking the entire readable TOC.
      const chapters = await tx.execute({
        sql: `WITH toc AS (SELECT id,slug,ROW_NUMBER() OVER (ORDER BY sort_order ASC,slug ASC,id ASC) AS position
 FROM work_chapters WHERE work_id=? AND visibility IN ('published','members_only'))
 SELECT toc.position,c.content_html,c.visibility,c.version FROM toc JOIN work_chapters c ON c.id=toc.id WHERE toc.slug=?`,
        args: [workId, quote.chapterSlug!],
      });
      const row = chapters.rows[0];
      if (!row || (publicPost && row["visibility"] !== "published"))
        return failure(403, "chapter_unavailable");
      chapterIndex = Number(row["position"]);
      html = String(row["content_html"]);
      revision = Number(row["version"]);
    } else {
      html = String(work["html"]);
      revision = Number(work["version"]);
    }
  }
  const paragraph = extractQuoteParagraphs(html)[quote.paragraphIndex];
  if (
    revision !== quote.contentRevision ||
    !paragraph ||
    !isGraphemeRange(paragraph, quote.offsetStart, quote.offsetEnd) ||
    paragraph.slice(quote.offsetStart, quote.offsetEnd) !== quote.quoteText
  )
    return failure(409, "quote_mismatch");
  return {
    workId,
    json: JSON.stringify({
      ...quote,
      chapterSlug: quote.chapterSlug ?? null,
      chapterIndex,
      ...(bookId ? { bookId, chapterId, bookSlug: quote.slug } : { workId }),
    }),
  };
}

export async function postSalonNote(request: Request) {
  const response = await deviceRequest(request, "write", async (tx, userId, input) => {
    const parsed = noteSchema.safeParse(input);
    if (!parsed.success) return failure(400, "invalid_input");
    const note = parsed.data;
    const digest = createHash("sha256")
      .update("salon.notes:" + JSON.stringify(note))
      .digest("hex");
    const existing = await tx.execute({
      sql: "SELECT digest,response_json FROM mobile_mutation_receipts WHERE user_id=? AND operation_id=?",
      args: [userId, note.operationId],
    });
    const receipt = existing.rows[0];
    if (receipt)
      return receipt["digest"] === digest
        ? mobileJson(JSON.parse(String(receipt["response_json"])))
        : failure(409, "operation_conflict");

    const body = sanitizeNoteHtml(note.bodyMarkdown, note.localExcerpt);
    if (!body || (note.localExcerpt && note.quoteSource)) return failure(400, "invalid_body");
    const now = new Date();
    const rate = await enforceNamedAction(tx, "salon_post", userId, now);
    if (!rate.allowed) return failure(429, "rate_limited");
    if (note.localExcerpt && note.authorSlug) return failure(403, "author_not_owned");
    const publicPost = note.visibility === "public";
    const source = note.quoteSource
      ? await resolveSource(tx, userId, note.quoteSource, publicPost)
      : null;
    if (source instanceof Response) return source;
    const refs = note.localExcerpt
      ? []
      : await extractAndResolveSalonReferences(tx, body.text, { allowMembersOnly: !publicPost });
    const ids = Array.from(
      new Set([...(source?.workId ? [source.workId] : []), ...refs.map((ref) => ref.workId)]),
    ).slice(0, SALON_REFERENCE_MAX);
    const references = JSON.stringify(ids);
    let authorId: string | null = null;
    let displayName: string;
    if (note.authorSlug) {
      const { rows } = await tx.execute({
        sql: `SELECT a.id,a.display_name FROM authors a JOIN work_authors credit ON credit.author_id=a.id
 WHERE a.claimed_by_user_id=? AND a.slug=? AND credit.work_id IN (SELECT value FROM json_each(?)) LIMIT 1`,
        args: [userId, note.authorSlug, references],
      });
      if (!rows[0]) return failure(403, "author_not_owned");
      authorId = String(rows[0]["id"]);
      displayName = String(rows[0]["display_name"]);
    } else {
      const { rows } = await tx.execute({
        sql: "SELECT profile_nickname FROM users WHERE id=?",
        args: [userId],
      });
      displayName = String(rows[0]?.["profile_nickname"] ?? "").trim() || "成员";
    }
    const postId = randomUUID();
    const stamp = now.toISOString();
    const channel = note.kind === "thread" ? "threads" : "notes";
    await tx.execute({
      sql: `INSERT INTO salon_posts(id,user_id,author_id,display_name,channel,referenced_work_ids_json,
 title,body_markdown,body_html,source_work_id,source_ref_json,visibility,last_activity_at,created_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      args: [
        postId,
        userId,
        authorId,
        displayName,
        channel,
        references,
        note.title || null,
        note.bodyMarkdown,
        body.html,
        source?.workId ?? null,
        source?.json ?? null,
        note.visibility,
        stamp,
        stamp,
      ],
    });
    await rebuildSalonPostSearchDocument(tx, postId, stamp);
    const result = { ok: true, postId, postRef: postId };
    await tx.execute({
      sql: "INSERT INTO mobile_mutation_receipts(user_id,operation_id,digest,response_json,created_at) VALUES (?,?,?,?,?)",
      args: [userId, note.operationId, digest, JSON.stringify(result), stamp],
    });
    await mergePendingTagsInTransaction(
      tx,
      [cacheTag.salon(), cacheTag.salon(channel), ...(publicPost ? [cacheTag.feed()] : [])],
      now,
    );
    return mobileJson(result);
  });
  // Both mobile routes reach this point after the post and its tags have committed.
  if (response.ok) schedulePendingTagDrain();
  return response;
}
