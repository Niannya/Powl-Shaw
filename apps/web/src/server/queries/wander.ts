/**
 * `/wander` Empty Room fragment pool (`09 §2.3`, `09 §3 R1`).
 *
 * Only fully revealed, published works are eligible: every `work_authors` row
 * must carry `is_revealed = 1` (a mixed byline collapses to the anonymous
 * placeholder in `toPublicWorkBylinesDto` and is therefore skipped). Quotes are
 * derived deterministically from sanitized `content_html`; the draw happens on
 * the client, so the cached pool itself must be random-free and stable.
 */
import { cacheLife, cacheTag } from "next/cache";
import { connection } from "next/server";

import {
  toPublicWorkBylinesDto,
  type PublicWorkBylinesDto,
  type WanderFragmentDto,
  type WanderPageViewDto,
  type WorkRow,
} from "@powlshaw/contracts";

import type { LibsqlClient } from "../../../../../packages/db/src/client";
import { getDatabase } from "../db/index.ts";
import { plainText, toWorkRow } from "../works/adjacent.ts";
import { loadWorkCreditsByWorkIds } from "../works/credits.ts";

type RowRecord = Record<string, unknown>;

const QUOTE_MIN_CHARS = 12;
const QUOTE_MAX_CHARS = 120;
const QUOTES_PER_WORK = 3;
const POOL_CAP = 200;
const WANDER_WORK_SLICE = 120;
const WANDER_BODY_PREVIEW_CHARS = 12000;
const BLOCK_BREAK = "\u0000";
const BLOCK_END_TAG =
  /<\/(?:p|div|section|article|blockquote|li|ul|ol|h[1-6]|pre|table|thead|tbody|tr|td|th)\s*>/giu;
const LINE_BREAK_TAG = /<br\s*\/?>/giu;
const SENTENCE = /[^。！？；…]+[。！？；…]+[」』”"』）)]?/gu;

interface WorkQuote {
  readonly text: string;
  readonly paragraphIndex: number;
  readonly offsetStart: number;
  readonly offsetEnd: number;
}

/**
 * Block-level HTML → plain paragraphs. The work body was sanitized on write, so
 * this only needs to split blocks and flatten remaining inline markup/entities.
 */
export function extractQuoteParagraphs(html: string): string[] {
  const marked = html.replace(BLOCK_END_TAG, BLOCK_BREAK).replace(LINE_BREAK_TAG, BLOCK_BREAK);
  return plainText(marked)
    .split(BLOCK_BREAK)
    .map((paragraph) => paragraph.trim())
    .filter((paragraph) => paragraph.length > 0);
}

/** Deterministic sentence slices with offsets inside one paragraph. */
export function extractQuoteSentences(paragraph: string): WorkQuote[] {
  const quotes: WorkQuote[] = [];
  let lastEnd = 0;
  for (const match of paragraph.matchAll(SENTENCE)) {
    const raw = match[0];
    const index = match.index ?? 0;
    lastEnd = index + raw.length;
    const text = raw.trim();
    if (text.length < QUOTE_MIN_CHARS || text.length > QUOTE_MAX_CHARS) continue;
    const leading = raw.length - raw.trimStart().length;
    const start = index + leading;
    quotes.push({
      text,
      paragraphIndex: 0,
      offsetStart: start,
      offsetEnd: start + text.length,
    });
  }
  // Trailing line without CJK terminal punctuation (poetry / stage lines).
  const tailRaw = paragraph.slice(lastEnd);
  const tail = tailRaw.trim();
  if (tail.length >= QUOTE_MIN_CHARS && tail.length <= QUOTE_MAX_CHARS) {
    const start = lastEnd + (tailRaw.length - tailRaw.trimStart().length);
    quotes.push({
      text: tail,
      paragraphIndex: 0,
      offsetStart: start,
      offsetEnd: start + tail.length,
    });
  }
  return quotes;
}

function authorLabelOf(bylines: PublicWorkBylinesDto): string | null {
  if (bylines.kind !== "signed") return null;
  if (bylines.authors.length === 0) return "";
  const label = bylines.authors
    .map((author) => author.displayName.trim())
    .filter((name) => name.length > 0)
    .join("、");
  return label.length > 0 ? label : null;
}

function fragmentsForWork(
  work: WorkRow,
  bylines: PublicWorkBylinesDto,
  seen: Set<string>,
): WanderFragmentDto[] {
  const authorLabel = authorLabelOf(bylines);
  if (authorLabel === null) return [];
  const fragments: WanderFragmentDto[] = [];
  const boundedHtml =
    work.content_html.length >= WANDER_BODY_PREVIEW_CHARS
      ? work.content_html.replace(/<[^>]*$/u, "")
      : work.content_html;
  const paragraphs = extractQuoteParagraphs(boundedHtml);
  for (let paragraphIndex = 0; paragraphIndex < paragraphs.length; paragraphIndex += 1) {
    const paragraph = paragraphs[paragraphIndex] ?? "";
    for (const quote of extractQuoteSentences(paragraph)) {
      if (fragments.length >= QUOTES_PER_WORK) return fragments;
      if (seen.has(quote.text)) continue;
      seen.add(quote.text);
      fragments.push({
        fragmentId: `w:${work.id}:${paragraphIndex}:${quote.offsetStart}-${quote.offsetEnd}`,
        kind: "work_quote",
        workSlug: work.slug,
        paragraphIndex,
        offsetStart: quote.offsetStart,
        offsetEnd: quote.offsetEnd,
        text: quote.text,
        sourceTitle: work.title,
        sourceAuthorLabel: authorLabel,
        sourceHref: `/works/${work.slug}`,
      });
    }
  }
  return fragments;
}

/** Pure loader — tests call this with a migrated `:memory:` client. */
export async function loadWanderFragments(client: LibsqlClient): Promise<WanderPageViewDto> {
  const seenText = new Set<string>();
  const fragments: WanderFragmentDto[] = [];
  let offset = 0;
  while (fragments.length < POOL_CAP) {
    const result = await client.execute({
      sql: `SELECT w.id, w.slug, w.title,
                   substr(w.content_html, 1, ?) AS content_html,
                   w.visibility, w.initial_published_at
              FROM works w
             WHERE w.visibility = 'published'
               AND EXISTS (
                 SELECT 1 FROM work_authors wa
                  WHERE wa.work_id = w.id AND wa.is_revealed = 1
               )
             ORDER BY (w.initial_published_at IS NULL) ASC,
                      w.initial_published_at DESC,
                      w.id ASC
             LIMIT ? OFFSET ?`,
      args: [WANDER_BODY_PREVIEW_CHARS, WANDER_WORK_SLICE, offset],
    });
    const works = result.rows.map((row) => toWorkRow(row as RowRecord));
    if (works.length === 0) break;
    const creditsByWork = await loadWorkCreditsByWorkIds(
      client,
      works.map((work) => work.id),
    );
    for (const work of works) {
      if (fragments.length >= POOL_CAP) break;
      const credits = creditsByWork.get(work.id) ?? [];
      if (credits.length === 0) continue;
      // Every credit must be public: a single unrevealed co-author drops the work
      // out of the Empty Room pool entirely (never expose a partial byline).
      if (!credits.every((credit) => credit.credit.is_revealed === 1)) continue;
      const bylines = toPublicWorkBylinesDto(work, credits);
      if (bylines === null || bylines.kind !== "signed") continue;
      for (const fragment of fragmentsForWork(work, bylines, seenText)) {
        if (fragments.length >= POOL_CAP) break;
        fragments.push(fragment);
      }
    }
    if (works.length < WANDER_WORK_SLICE) break;
    offset += WANDER_WORK_SLICE;
  }
  return { fragments };
}

/** `'wander'` is the registered tag for the Empty Room pool (`01 §4`). */
async function getWanderPoolDataCached(): Promise<WanderPageViewDto> {
  "use cache";
  cacheLife("hours");
  cacheTag("wander");
  const handle = await getDatabase();
  return loadWanderFragments(handle.client);
}

/**
 * `/wander` must render per request. Its static shell used to be authorized by
 * build-time script hashes, but ISR regeneration rewrites the inlined Flight
 * payload (prefetch-hint bits) and any changed fragment text, so no build-time
 * hash can cover the regenerated HTML (see `docs/handoff/state-core.md`). The
 * wrapper opts the page out of static generation; the proxy mints a per-request
 * nonce and the `'wander'` data cache still serves the fragments.
 */
export async function getWanderPoolData(): Promise<WanderPageViewDto> {
  await connection();
  return getWanderPoolDataCached();
}
