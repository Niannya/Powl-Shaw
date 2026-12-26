#!/usr/bin/env node
/**
 * import-bundle — staged, idempotent import of the P3 legacy bundle (10 §R3).
 *
 * Usage (repository root):
 *   node --import ./scripts/ts-run.mjs apps/web/scripts/import-bundle.ts --phase=works|reviews [--bundle <dir>] [--json]
 *
 * Phases are FK-staged: `works` imports historical event skeletons, authors,
 * works, work authorships, submissions, flattened comments, orphan
 * announcements (salon THREADS), legacy redirects and media registrations.
 * The `reviews` phase attaches historical review sheets to the imported works.
 *
 * Safety rails:
 * - `site_settings['migration.frozen_phases']` may hold `["works","reviews"]`;
 *   a frozen phase is refused before any write.
 * - Duplicate ids are skipped, never overwritten: post-launch operator edits
 *   (claimed pen names, re-published works, version > 1) always win.
 * - Source files are never mutated; only the bundle is read.
 */
import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { readFile, stat } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";
import sanitizeHtml from "sanitize-html";

import { getDatabase, type LibsqlClient } from "../../../packages/db/src/client.ts";
import { getStorageProvider, type StorageProvider } from "../src/server/storage/index.ts";
import { sanitizeWorkHtml } from "../src/lib/server/workskin-sandbox.ts";
import { buildSearchExcerpt, searchBodyText } from "../src/lib/server/search-text.ts";
import { SENTENCE_SENTINEL, buildSegmentedColumns } from "../src/lib/server/search-segmenter.ts";
import { rebuildReviewSearchDocument } from "../src/server/search/documents.ts";
import { renderReviewBodyHtml } from "../src/lib/server/review-body-html.ts";
import type {
  BundleManifest,
  ImportPhaseResult,
} from "../../../tools/legacy-migration/src/types.ts";

export const DEFAULT_BUNDLE_DIR = ".local-data/migration-bundle";
export const SYSTEM_ARCHIVE_USER_ID = "legacy_site_archive_user";
export const SYSTEM_ARCHIVE_USERNAME = "legacy-archive";

type SqlArg = string | number | bigint | null;

interface ImportDeps {
  readonly client: LibsqlClient;
  readonly storage: StorageProvider;
  readonly bundleDir: string;
  /** Deterministic timestamp fallback for rows without one. */
  readonly nowIso: string;
}

interface InsertCounter {
  inserted: number;
  skipped: number;
  existing: number;
}

function emptyCounter(): InsertCounter {
  return { inserted: 0, skipped: 0, existing: 0 };
}

const LEGACY_SALON_ALLOWED_TAGS = [
  "article",
  "p",
  "br",
  "blockquote",
  "strong",
  "em",
  "del",
  "ins",
  "a",
  "span",
] as const;

/** Archived WXR HTML is untrusted: enforce the public bulletin allowlist. */
function sanitizeLegacySalonHtml(html: string): string {
  return sanitizeHtml(html, {
    allowedTags: [...LEGACY_SALON_ALLOWED_TAGS],
    allowedAttributes: { a: ["href", "rel"], span: ["class"], article: ["class"] },
    allowedSchemes: ["http", "https", "mailto"],
    allowedSchemesAppliedToAttributes: ["href"],
    allowProtocolRelative: false,
    enforceHtmlBoundary: true,
    disallowedTagsMode: "discard",
    transformTags: {
      a: (tagName, attribs) => {
        const href = typeof attribs["href"] === "string" ? attribs["href"].trim() : "";
        const safeHref =
          /^https?:\/\//i.test(href) || /^mailto:/i.test(href) || href.startsWith("#");
        const out: sanitizeHtml.Attributes = {};
        if (safeHref) out["href"] = href;
        out["rel"] = "noopener noreferrer nofollow";
        return { tagName, attribs: out };
      },
    },
  }).trim();
}

function assertSafeRelative(root: string, relPath: string): string {
  if (isAbsolute(relPath)) throw new Error(`bundle_path_absolute:${relPath}`);
  const absolute = resolve(root, relPath);
  const rel = relative(root, absolute);
  if (rel.startsWith("..") || isAbsolute(rel)) {
    throw new Error(`bundle_path_escape:${relPath}`);
  }
  return absolute;
}

export async function readBundleManifest(bundleDir: string): Promise<BundleManifest> {
  const raw = await readFile(join(bundleDir, "manifest.json"), "utf8");
  const parsed = JSON.parse(raw) as unknown;
  if (typeof parsed !== "object" || parsed === null) throw new Error("bundle_manifest_invalid");
  const manifest = parsed as BundleManifest;
  if (manifest.version !== 1) throw new Error("bundle_manifest_version_unsupported");
  if (manifest.reviews !== undefined && !Array.isArray(manifest.reviews)) {
    throw new Error("bundle_manifest_missing:reviews");
  }
  for (const key of [
    "inventory",
    "events",
    "authors",
    "works",
    "workAuthors",
    "submissions",
    "comments",
    "salonPosts",
    "redirects",
    "media",
    "literaryClock",
    "skipped",
  ] as const) {
    if (!Array.isArray(manifest[key])) throw new Error(`bundle_manifest_missing:${key}`);
  }
  return manifest;
}

async function insertOrSkip(
  client: LibsqlClient,
  counter: InsertCounter,
  sql: string,
  args: readonly SqlArg[],
): Promise<boolean> {
  const result = await client.execute({ sql, args: [...args] });
  if (result.rowsAffected === 1) {
    counter.inserted += 1;
    return true;
  }
  counter.skipped += 1;
  return false;
}

function publishedTimestamp(publishedYearMonth: string | null, fallback: string): string {
  if (publishedYearMonth === null) return fallback;
  if (!/^\d{4}-\d{2}$/.test(publishedYearMonth)) return fallback;
  return `${publishedYearMonth}-01T00:00:00.000Z`;
}

async function assertPhaseNotFrozen(
  client: LibsqlClient,
  phase: "works" | "reviews",
): Promise<void> {
  const row = await client.execute({
    sql: "SELECT value_json FROM site_settings WHERE key = ?",
    args: ["migration.frozen_phases"],
  });
  const raw = row.rows[0]?.value_json;
  if (typeof raw !== "string" || raw.length === 0) return;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    // IR-04: a corrupt gate must not fail open — refuse the import instead.
    throw new Error("migration_frozen_phases_invalid");
  }
  if (!Array.isArray(parsed)) throw new Error("migration_frozen_phases_invalid");
  if (parsed.includes(phase)) {
    throw new Error(`migration_phase_frozen:${phase}`);
  }
}

async function ensureSystemUser(client: LibsqlClient, nowIso: string): Promise<void> {
  await client.execute({
    sql: `INSERT OR IGNORE INTO users (id, username, password_hash, role, status, is_active, created_at)
          VALUES (?, ?, '!login-disabled!', 'member', 'active', 1, ?)`,
    args: [SYSTEM_ARCHIVE_USER_ID, SYSTEM_ARCHIVE_USERNAME, nowIso],
  });
}

async function importEvents(
  deps: ImportDeps,
  manifest: BundleManifest,
  counters: Record<string, InsertCounter>,
): Promise<void> {
  const orderedEvents = [
    ...manifest.events.filter((event) => (event.parentEventId ?? null) === null),
    ...manifest.events.filter((event) => (event.parentEventId ?? null) !== null),
  ];
  for (const event of orderedEvents) {
    await insertOrSkip(
      deps.client,
      (counters["events"] ??= emptyCounter()),
      `INSERT OR IGNORE INTO events
         (id, slug, title, category, edition_number, round_code, parent_event_id,
          status, sort_order, manifesto_markdown, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'archived', ?, ?, ?)`,
      [
        event.id,
        event.slug,
        event.title,
        event.category,
        event.editionNumber,
        null,
        event.parentEventId ?? null,
        event.sortOrder,
        event.manifestoMarkdown,
        deps.nowIso,
      ],
    );
    for (const track of event.tracks) {
      await insertOrSkip(
        deps.client,
        (counters["event_tracks"] ??= emptyCounter()),
        `INSERT OR IGNORE INTO event_tracks
           (id, event_id, slug, name, track_variant, is_out_of_comp_bucket, is_tea_room, sort_order)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          track.id,
          event.id,
          track.slug,
          track.name,
          track.trackVariant,
          track.isOutOfCompBucket ? 1 : 0,
          track.isTeaRoom ? 1 : 0,
          track.sortOrder,
        ],
      );
    }
  }
}

async function importAuthors(
  deps: ImportDeps,
  manifest: BundleManifest,
  counters: Record<string, InsertCounter>,
): Promise<void> {
  for (const author of manifest.authors) {
    const isOfficialOrAnonymous = /^(?:破晓)?(?:编辑室|编辑部|官方|佚名|无名)$/u.test(
      author.displayName.trim(),
    );
    const isClaimable = isOfficialOrAnonymous ? 0 : 1;
    await insertOrSkip(
      deps.client,
      (counters["authors"] ??= emptyCounter()),
      `INSERT OR IGNORE INTO authors
         (id, slug, display_name, is_claimable, link_visibility, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [author.id, author.slug, author.displayName, isClaimable, author.linkVisibility, deps.nowIso],
    );
  }
}

function attachmentKeysForWork(manifest: BundleManifest, workId: string): string[] {
  const keys: string[] = [];
  const seen = new Set<string>();
  for (const media of manifest.media) {
    if (media.ownerType !== "work" || media.ownerId !== workId) continue;
    const fileName = media.fileName.trim();
    if (
      fileName.length === 0 ||
      fileName.length > 160 ||
      fileName.includes("..") ||
      seen.has(fileName)
    ) {
      continue;
    }
    seen.add(fileName);
    keys.push(fileName);
    if (keys.length >= 8) break;
  }
  return keys;
}

async function backfillWorkAttachmentKeys(
  client: LibsqlClient,
  workId: string,
  keys: readonly string[],
): Promise<void> {
  if (keys.length === 0) return;
  // A non-empty value belongs to the operator. Historical imports created `[]` even for
  // PDF/gallery works, so only converge the known-empty shape and leave later edits intact.
  await client.execute({
    sql: `UPDATE works
             SET attachment_keys_json = ?
           WHERE id = ?
             AND COALESCE(attachment_keys_json, '') IN ('', '[]')`,
    args: [JSON.stringify(keys), workId],
  });
}

function normalizeCompareTitle(value: string): string {
  return value
    .replace(/<[^>]+>/gu, "")
    .replace(/[《》〈〉「」『』“”"'`·—\-_\s　:：.。,，!！?？]/gu, "")
    .toLowerCase();
}

/**
 * Extracts only the inner `<body>...</body>` fragment from a bundled full HTML
 * document (preventing `<title>` text from leaking as bare unwrapped text above
 * the prose), cleans broken Word field hyperlink attributes (`&quot; \t &quot;_blank`),
 * and strips a redundant leading title block when it duplicates `work.title`.
 */
function extractCleanWorkBodyHtml(rawHtml: string, workTitle: string): string {
  const bodyMatch = /<body\b[^>]*>([\s\S]*?)<\/body>/iu.exec(rawHtml);
  let fragment = bodyMatch?.[1] ?? rawHtml;
  fragment = fragment.replace(/<head\b[^>]*>[\s\S]*?<\/head>/giu, "");
  fragment = fragment.replace(/<title\b[^>]*>[\s\S]*?<\/title>/giu, "");
  // Clean Word HYPERLINK field leaks like `href="https://...&quot; \t &quot;_blank"`
  fragment = fragment.replace(
    /href="([^"&]+?)(?:&quot;|")[\s\\t]+(?:&quot;|")_blank"/giu,
    'href="$1"',
  );
  fragment = fragment.trim();

  const targetNorm = normalizeCompareTitle(workTitle);
  if (targetNorm.length > 0) {
    const leadMatch = /^<(p|h1|h2|h3)\b[^>]*>([\s\S]*?)<\/\1>\s*/iu.exec(fragment);
    if (leadMatch?.[2] !== undefined) {
      const leadNorm = normalizeCompareTitle(leadMatch[2]);
      if (leadNorm === targetNorm) {
        fragment = fragment.slice(leadMatch[0].length).trimStart();
      }
    }
  }
  return fragment;
}

async function importWorks(
  deps: ImportDeps,
  manifest: BundleManifest,
  counters: Record<string, InsertCounter>,
): Promise<void> {
  // An FTS row can outlive its document when a document was deleted or an earlier import
  // aborted. A later insert can reuse the freed rowid and silently inherit foreign tokens,
  // so purge dangling rows before backfilling (the importer may repair; verify never does).
  await deps.client.execute({
    sql: `DELETE FROM search_documents_fts
           WHERE rowid NOT IN (SELECT rowid FROM search_documents)`,
  });
  for (const work of manifest.works) {
    const htmlPath = assertSafeRelative(deps.bundleDir, work.contentHtmlPath);
    const rawHtml = await readFile(htmlPath, "utf8");
    const cleanedBody = extractCleanWorkBodyHtml(rawHtml, work.title);
    const contentHtml = sanitizeWorkHtml(cleanedBody, work.slug).html;
    const publishedAt = publishedTimestamp(work.publishedYearMonth, deps.nowIso);
    const inserted = await insertOrSkip(
      deps.client,
      (counters["works"] ??= emptyCounter()),
      `INSERT OR IGNORE INTO works
         (id, slug, title, subtitle_hook, structure_mode, content_html, word_count,
          layout_preset, visibility, allow_robots_index, motif_tag,
          initial_published_at, content_updated_at, created_at)
       VALUES (?, ?, ?, ?, 'single', ?, ?, ?, 'published', 0, '', ?, ?, ?)`,
      [
        work.id,
        work.slug,
        work.title,
        work.subtitleHook,
        contentHtml,
        work.wordCount,
        work.layoutPreset,
        publishedAt,
        publishedAt,
        deps.nowIso,
      ],
    );
    await backfillWorkAttachmentKeys(
      deps.client,
      work.id,
      attachmentKeysForWork(manifest, work.id),
    );
    // A work already present in the target database may predate indexing (or have lost
    // its FTS row), so every manifest work — inserted or skipped — converges on one
    // canonical document plus its rowid-aligned FTS row. The database row is the indexing
    // truth: an operator rename or visibility change wins over the bundle's stale
    // snapshot. The sanitized bundle HTML stands in only when the stored content is empty
    // (e.g. the row this run just created), and the bundled `plainText` fallback is used
    // only when no stored HTML is indexed.
    const stored = await readStoredWorkIndexRow(deps.client, work.id);
    // A manifest slug already owned by an operator row makes `INSERT OR IGNORE` skip this
    // work, so reading the manifest id back yields no row. That is a per-work skip, not a
    // fatal one: the remaining manifest works must still import (the works counter already
    // records the skip above). Aborting would silently drop every later work.
    if (stored === null) continue;
    const storedContentIsTruth = !inserted && stored.contentHtml.length > 0;
    await ensureImportedWorkSearchIndex(deps, {
      workId: work.id,
      title: stored.title,
      subtitleHook: stored.subtitleHook,
      visibility: stored.visibility,
      contentHtml: storedContentIsTruth ? stored.contentHtml : contentHtml,
      bundledPlainText:
        !storedContentIsTruth && typeof work.plainText === "string" ? work.plainText : "",
    });
  }
}

interface StoredWorkIndexRow {
  readonly title: string;
  readonly subtitleHook: string;
  readonly visibility: string;
  readonly contentHtml: string;
}

async function readStoredWorkIndexRow(
  client: LibsqlClient,
  workId: string,
): Promise<StoredWorkIndexRow | null> {
  const result = await client.execute({
    sql: "SELECT title, subtitle_hook, visibility, content_html FROM works WHERE id = ? LIMIT 1",
    args: [workId],
  });
  const row = result.rows[0];
  if (row === undefined) return null;
  const title = row["title"];
  const subtitleHook = row["subtitle_hook"];
  const visibility = row["visibility"];
  const contentHtml = row["content_html"];
  return {
    title: typeof title === "string" ? title : "",
    subtitleHook: typeof subtitleHook === "string" ? subtitleHook : "",
    visibility: typeof visibility === "string" ? visibility : "",
    contentHtml: typeof contentHtml === "string" ? contentHtml : "",
  };
}

type ImportedWorkSearchPayload = {
  readonly excerpt: string;
  readonly titleSegTokens: string;
  readonly titleBigramTokens: string;
  readonly titleWithHookSegTokens: string;
  readonly titleWithHookBigramTokens: string;
  readonly bodySegTokens: string;
  readonly bodyBigramTokens: string;
};

/**
 * Archived works must be searchable from day one (10 §R1 "抽纯文本建 FTS5").
 * `plainText` is the PDF/scan fallback; HTML works derive text from content.
 *
 * The title always comes from the database's current `works.title` — never the bundle
 * snapshot — so an operator rename cannot leave the index stuck on a legacy title.
 * Columns follow the canonical shape used by the reveal reindex path
 * (`apps/web/src/server/events/cron.ts`), which tokenizes `title + subtitle_hook`; the
 * payload therefore carries both the title-only shape and the hook-inclusive shape so a
 * healthy row written by either path is recognized and left byte-identical.
 */
function buildImportedWorkSearchPayload(
  title: string,
  subtitleHook: string,
  contentHtml: string,
  bundledPlainText: string,
): ImportedWorkSearchPayload | null {
  // Canonical visible text (`extractVisibleText` "count") is derived from the stored
  // HTML first; the bundle's precomputed `plainText` is only the PDF/scan fallback.
  // Import, cron and the reveal drain therefore write byte-identical body columns.
  const fromHtml = searchBodyText(contentHtml);
  const body = fromHtml.length > 0 ? fromHtml : searchBodyText(bundledPlainText);
  if (body.length === 0 && title.length === 0) return null;
  const titleColumns = buildSegmentedColumns(title);
  const titleWithHookColumns = buildSegmentedColumns(`${title} ${subtitleHook}`.trim());
  const bodyColumns = buildSegmentedColumns(body);
  return {
    excerpt: buildSearchExcerpt(body),
    titleSegTokens: titleColumns.segTokens,
    titleBigramTokens: titleColumns.bigramTokens,
    titleWithHookSegTokens: titleWithHookColumns.segTokens,
    titleWithHookBigramTokens: titleWithHookColumns.bigramTokens,
    bodySegTokens: bodyColumns.segTokens,
    bodyBigramTokens: bodyColumns.bigramTokens,
  };
}

interface SegmentedTitleShape {
  readonly segTokens: string;
  readonly bigramTokens: string;
}

/**
 * True when the stored FTS title columns already index exactly the work's current title.
 *
 * Two canonical shapes must stay byte-identical on a healthy row: the import writes the
 * title alone, while the reveal reindex (`cron.ts`) writes `title + subtitle_hook`. The
 * original P3 importer instead stored the combined `title + body` document in BOTH column
 * pairs; that legacy row is healthy only when a non-empty current title prefixes the column
 * followed by the sentence separator. A tokenless current title cannot validate a legacy
 * combined row, because its old title tokens are indistinguishable from body tokens.
 *
 * A token-subset check is not enough: `verifysurplusx verifieranchorx` contains
 * `verifieranchorx`, yet search would still surface the pre-rename title. Exact shape
 * equality keeps healthy rows untouched without accepting a stale one.
 */
function storedTitleIsCurrent(
  storedSeg: unknown,
  storedBigram: unknown,
  storedBodySeg: unknown,
  storedBodyBigram: unknown,
  title: SegmentedTitleShape,
  titleWithHook: SegmentedTitleShape,
): boolean {
  if (typeof storedSeg !== "string" || typeof storedBigram !== "string") return false;
  if (storedSeg === title.segTokens && storedBigram === title.bigramTokens) return true;
  if (storedSeg === titleWithHook.segTokens && storedBigram === titleWithHook.bigramTokens) {
    return true;
  }
  if (storedSeg !== storedBodySeg || storedBigram !== storedBodyBigram) return false;
  const separator = ` ${SENTENCE_SENTINEL} `;
  return [title, titleWithHook].some(
    (shape) =>
      shape.segTokens.length > 0 &&
      storedSeg.startsWith(`${shape.segTokens}${separator}`) &&
      storedBigram.startsWith(`${shape.bigramTokens}${separator}`),
  );
}

/**
 * Query-side visibility (`apps/web/src/server/queries/search.ts`) matches only `'public'`
 * for guests and `'public' | 'members_only'` for signed-in readers, while the works join
 * additionally gates on `works.visibility`. Map the work's current visibility onto that
 * same vocabulary; every non-readable state (`draft`, `pending_review`,
 * `submitted_sealed`) has no search document at all — exactly the state the withdraw /
 * reveal reindex path converges to.
 */
function searchScopeForWorkVisibility(visibility: string): "public" | "members_only" | null {
  if (visibility === "published") return "public";
  if (visibility === "members_only") return "members_only";
  return null;
}

interface ImportedWorkIndexInput {
  readonly workId: string;
  readonly title: string;
  readonly subtitleHook: string;
  readonly visibility: string;
  readonly contentHtml: string;
  readonly bundledPlainText: string;
}

/**
 * Converges one work onto the canonical index shape without rebuilding healthy rows.
 *
 * The document row is created only for a searchable work and always carries the work's
 * real scope (`published` -> `public`, `members_only` -> `members_only`). A work an
 * operator moved to `draft` / `pending_review` / `submitted_sealed` is not (re)indexed:
 * the query side cannot surface it, and the withdraw path already removes its document.
 *
 * An existing document is repaired only where converging cannot destroy operator intent:
 * the invalid legacy `'published'` scope becomes the real scope, and a `'public'`
 * document behind a `members_only` work is narrowed. A `'members_only'` document is never
 * widened back to `'public'` — that narrowing is an operator decision.
 *
 * A present, tokenful FTS row is left byte-identical when its title columns already equal
 * one of the current title shapes (see `storedTitleIsCurrent`); only a missing/tokenless
 * row or a row carrying a stale title is rebuilt. A document inserted by this call always rebuilds its FTS row, even if a row
 * with that rowid happened to exist: rowids are reused after deletes, and trusting the
 * old payload would index another work's tokens under this work.
 */
async function ensureImportedWorkSearchIndex(
  deps: ImportDeps,
  input: ImportedWorkIndexInput,
): Promise<void> {
  const scope = searchScopeForWorkVisibility(input.visibility);
  // Non-readable works are outside the searchable vocabulary: never create or resurrect
  // a document for them, and leave any operator-managed row alone.
  if (scope === null) return;
  const payload = buildImportedWorkSearchPayload(
    input.title,
    input.subtitleHook,
    input.contentHtml,
    input.bundledPlainText,
  );
  if (payload === null) return;

  const existing = await deps.client.execute({
    sql: "SELECT rowid, visibility_scope, plain_excerpt_text FROM search_documents WHERE doc_type = 'work' AND entity_id = ? LIMIT 1",
    args: [input.workId],
  });
  let rowid = Number(existing.rows[0]?.["rowid"] ?? 0);
  let documentInserted = false;
  if (rowid === 0) {
    await deps.client.execute({
      sql: `INSERT OR IGNORE INTO search_documents
             (doc_type, entity_id, related_work_id, visibility_scope, is_spoiler_zone,
              plain_excerpt_text, updated_at)
           VALUES ('work', ?, NULL, ?, 0, ?, ?)`,
      args: [input.workId, scope, payload.excerpt, deps.nowIso],
    });
    const insertedRow = await deps.client.execute({
      sql: "SELECT rowid FROM search_documents WHERE doc_type = 'work' AND entity_id = ? LIMIT 1",
      args: [input.workId],
    });
    rowid = Number(insertedRow.rows[0]?.["rowid"] ?? 0);
    if (rowid === 0) return;
    documentInserted = true;
  } else {
    const existingScope = existing.rows[0]?.["visibility_scope"];
    const shouldConverge =
      existingScope === "published" || (existingScope === "public" && scope === "members_only");
    if (shouldConverge) {
      await deps.client.execute({
        sql: `UPDATE search_documents
                 SET visibility_scope = ?, updated_at = ?
               WHERE rowid = ?`,
        args: [scope, deps.nowIso, rowid],
      });
    }
  }

  const ftsRow = await deps.client.execute({
    sql: `SELECT title_seg_tokens, title_bigram_tokens, body_seg_tokens, body_bigram_tokens
            FROM search_documents_fts WHERE rowid = ? LIMIT 1`,
    args: [rowid],
  });
  const existingFts = ftsRow.rows[0];
  const hasTokens =
    existingFts !== undefined &&
    (String(existingFts["title_seg_tokens"] ?? "").length > 0 ||
      String(existingFts["body_seg_tokens"] ?? "").length > 0);
  const titleCurrent =
    existingFts !== undefined &&
    storedTitleIsCurrent(
      existingFts["title_seg_tokens"],
      existingFts["title_bigram_tokens"],
      existingFts["body_seg_tokens"],
      existingFts["body_bigram_tokens"],
      { segTokens: payload.titleSegTokens, bigramTokens: payload.titleBigramTokens },
      {
        segTokens: payload.titleWithHookSegTokens,
        bigramTokens: payload.titleWithHookBigramTokens,
      },
    );
  // The excerpt is part of the same projection as the FTS tokens: an operator rename or
  // a content edit can change it while the tokens still look current, so converge it too.
  const excerptStale =
    !documentInserted && String(existing.rows[0]?.["plain_excerpt_text"] ?? "") !== payload.excerpt;
  if (excerptStale) {
    await deps.client.execute({
      sql: `UPDATE search_documents
               SET plain_excerpt_text = ?, updated_at = ?
             WHERE rowid = ?`,
      args: [payload.excerpt, deps.nowIso, rowid],
    });
  }
  if (hasTokens && titleCurrent && !excerptStale && !documentInserted) return;
  // Missing, tokenless or stale-title rows are rebuilt; a healthy row was returned above.
  await deps.client.execute({
    sql: `INSERT OR REPLACE INTO search_documents_fts
            (rowid, title_seg_tokens, title_bigram_tokens, body_seg_tokens, body_bigram_tokens)
          VALUES (?, ?, ?, ?, ?)`,
    args: [
      rowid,
      payload.titleSegTokens,
      payload.titleBigramTokens,
      payload.bodySegTokens,
      payload.bodyBigramTokens,
    ],
  });
}

async function importWorkAuthors(
  deps: ImportDeps,
  manifest: BundleManifest,
  counters: Record<string, InsertCounter>,
): Promise<void> {
  for (const link of manifest.workAuthors) {
    await insertOrSkip(
      deps.client,
      (counters["work_authors"] ??= emptyCounter()),
      `INSERT OR IGNORE INTO work_authors
         (id, work_id, author_id, sort_order, role, is_revealed)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [link.id, link.workId, link.authorId, link.sortOrder, link.role, link.isRevealed ? 1 : 0],
    );
  }
}

async function importSubmissions(
  deps: ImportDeps,
  manifest: BundleManifest,
  counters: Record<string, InsertCounter>,
): Promise<void> {
  // Historical sheets key the track by its legacy slug; resolve either spelling
  // to the deterministic track id written by `importEvents`.
  const trackIds = new Map<string, string>();
  for (const event of manifest.events) {
    for (const track of event.tracks) {
      trackIds.set(`${event.id}:${track.id}`, track.id);
      trackIds.set(`${event.id}:${track.slug}`, track.id);
    }
  }
  for (const submission of manifest.submissions) {
    const trackId =
      trackIds.get(`${submission.eventId}:${submission.trackId}`) ?? submission.trackId;
    await insertOrSkip(
      deps.client,
      (counters["event_submissions"] ??= emptyCounter()),
      `INSERT OR IGNORE INTO event_submissions
         (id, event_id, track_id, work_id, initial_submitted_at, advancement_status, sort_order)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        submission.id,
        submission.eventId,
        trackId,
        submission.workId,
        submission.initialSubmittedAt,
        submission.advancementStatus,
        submission.sortOrder,
      ],
    );
  }
}

async function importComments(
  deps: ImportDeps,
  manifest: BundleManifest,
  counters: Record<string, InsertCounter>,
): Promise<void> {
  for (const comment of manifest.comments) {
    await insertOrSkip(
      deps.client,
      (counters["comments"] ??= emptyCounter()),
      `INSERT OR IGNORE INTO comments
         (id, work_id, display_name, content_html, created_at)
       VALUES (?, ?, ?, ?, ?)`,
      [comment.id, comment.workId, comment.displayName, comment.contentHtml, comment.createdAt],
    );
  }
}

async function importSalonPosts(
  deps: ImportDeps,
  manifest: BundleManifest,
  counters: Record<string, InsertCounter>,
): Promise<void> {
  for (const post of manifest.salonPosts) {
    await insertOrSkip(
      deps.client,
      (counters["salon_posts"] ??= emptyCounter()),
      `INSERT OR IGNORE INTO salon_posts
         (id, user_id, display_name, channel, referenced_work_ids_json, title,
          body_markdown, body_html, visibility, created_at, last_activity_at)
       VALUES (?, ?, ?, 'threads', '[]', ?, ?, ?, 'public', ?, ?)`,
      [
        post.id,
        SYSTEM_ARCHIVE_USER_ID,
        post.displayName,
        post.title,
        post.bodyMarkdown,
        sanitizeLegacySalonHtml(post.bodyHtml),
        post.createdAt,
        post.publishedAt ?? post.createdAt,
      ],
    );
  }
}

async function importRedirects(
  deps: ImportDeps,
  manifest: BundleManifest,
  counters: Record<string, InsertCounter>,
): Promise<void> {
  for (const redirect of manifest.redirects) {
    await insertOrSkip(
      deps.client,
      (counters["legacy_redirects"] ??= emptyCounter()),
      `INSERT OR IGNORE INTO legacy_redirects (old_path, new_path, status_code, created_at)
       VALUES (?, ?, ?, ?)`,
      [redirect.oldPath, redirect.newPath, redirect.statusCode, deps.nowIso],
    );
  }
}

async function uploadMedia(
  deps: ImportDeps,
  manifest: BundleManifest,
  counters: Record<string, InsertCounter>,
): Promise<void> {
  for (const media of manifest.media) {
    const bundlePath = assertSafeRelative(deps.bundleDir, media.bundlePath);
    const head = await deps.storage.headObject("media", media.storageKey);
    if (head === null) {
      const bytes = await readFile(bundlePath);
      const digest = createHash("sha256").update(bytes).digest("hex");
      if (digest !== media.sha256) {
        throw new Error(`bundle_media_digest_mismatch:${media.legacySourceId}`);
      }
      await deps.storage.putObject("media", media.storageKey, bytes, {
        contentType: media.mimeType,
        contentLength: bytes.byteLength,
      });
    }
    await insertOrSkip(
      deps.client,
      (counters["media_assets"] ??= emptyCounter()),
      `INSERT OR IGNORE INTO media_assets
         (id, owner_type, owner_id, file_name, storage_key, mime_type, byte_size, sha256,
          scope, chapter_index, is_bright, status, uploaded_by_user_id, created_at, updated_at)
       VALUES (?, 'work', ?, ?, ?, ?, ?, ?, 'published', NULL, ?, 'active', NULL, ?, ?)`,
      [
        media.id,
        media.ownerId,
        media.fileName,
        media.storageKey,
        media.mimeType,
        media.byteSize,
        media.sha256,
        media.isBright ? 1 : 0,
        deps.nowIso,
        deps.nowIso,
      ],
    );
  }
}

/**
 * Runs the `works` import phase. Exported for the exhaustive test suite; the
 * CLI below is a thin wrapper that resolves the real database and storage.
 */
export async function runImportWorks(deps: ImportDeps): Promise<ImportPhaseResult> {
  await assertPhaseNotFrozen(deps.client, "works");
  const manifest = await readBundleManifest(deps.bundleDir);
  const bundleStat = await stat(deps.bundleDir);
  if (!bundleStat.isDirectory()) throw new Error("bundle_missing");
  const counters: Record<string, InsertCounter> = {};
  const nowIso = deps.nowIso.length > 0 ? deps.nowIso : manifest.generatedAt;

  await ensureSystemUser(deps.client, nowIso);
  await importEvents(deps, manifest, counters);
  await importAuthors(deps, manifest, counters);
  await importWorks(deps, manifest, counters);
  await importWorkAuthors(deps, manifest, counters);
  await importSubmissions(deps, manifest, counters);
  await importComments(deps, manifest, counters);
  await importSalonPosts(deps, manifest, counters);
  await importRedirects(deps, manifest, counters);
  await uploadMedia(deps, manifest, counters);

  const inserted: Record<string, number> = {};
  const skipped: Record<string, number> = {};
  for (const [table, counter] of Object.entries(counters)) {
    inserted[table] = counter.inserted;
    skipped[table] = counter.skipped + counter.existing;
  }
  return { phase: "works", inserted, skipped };
}

/**
 * Runs the `reviews` import phase (10 §R1, 06 §R2). Legacy reviews attach to the
 * already-imported works phase: events, tracks, works and submissions must exist.
 * `reviewer_user_id` stays NULL for every historical row. Fixed historical judges
 * are imported into `event_judges` and linked through nullable `judge_id`; anonymous
 * slots use deterministic event-scoped ids. Re-running the phase is a no-op because
 * ids, dedup hashes and partial unique indexes all collide.
 */
export async function runImportReviews(deps: ImportDeps): Promise<ImportPhaseResult> {
  await assertPhaseNotFrozen(deps.client, "reviews");
  const manifest = await readBundleManifest(deps.bundleDir);
  const counters: Record<string, InsertCounter> = {};
  const nowIso = deps.nowIso.length > 0 ? deps.nowIso : manifest.generatedAt;

  const eventRows = await deps.client.execute("SELECT id FROM events");
  const eventIds = new Set(eventRows.rows.map((row) => String(row.id)));
  const trackRows = await deps.client.execute("SELECT id, event_id, slug FROM event_tracks");
  const trackEventById = new Map(
    trackRows.rows.map((row) => [String(row.id), String(row.event_id)]),
  );
  const trackIdByEventSlug = new Map(
    trackRows.rows.map((row) => [`${String(row.event_id)}:${String(row.slug)}`, String(row.id)]),
  );
  const submissionRows = await deps.client.execute(
    "SELECT id, event_id, track_id FROM event_submissions",
  );
  const submissionMetaById = new Map(
    submissionRows.rows.map((row) => [
      String(row.id),
      { eventId: String(row.event_id), trackId: String(row.track_id) },
    ]),
  );

  for (const judge of manifest.eventJudges ?? []) {
    if (!eventIds.has(judge.eventId)) {
      counters["event_judges"] ??= emptyCounter();
      counters["event_judges"].skipped += 1;
      continue;
    }
    await insertOrSkip(
      deps.client,
      (counters["event_judges"] ??= emptyCounter()),
      `INSERT OR IGNORE INTO event_judges
         (id, event_id, user_id, author_id, judge_persona_alias, sort_order, created_at)
       VALUES (?, ?, NULL, NULL, ?, ?, ?)`,
      [judge.id, judge.eventId, judge.judgePersonaAlias, judge.sortOrder, nowIso],
    );
  }
  const judgeRows = await deps.client.execute("SELECT id FROM event_judges");
  const judgeIds = new Set(judgeRows.rows.map((row) => String(row.id)));
  const insertedReviewIds = new Set<string>();

  for (const review of manifest.reviews ?? []) {
    const resolvedTrackId =
      trackEventById.get(review.trackId) === review.eventId
        ? review.trackId
        : trackIdByEventSlug.get(`${review.eventId}:${review.trackId}`);
    if (!eventIds.has(review.eventId) || resolvedTrackId === undefined) {
      throw new Error(
        `Refusing review ${review.id}: track ${review.trackId} does not belong to event ${review.eventId}`,
      );
    }
    let submissionId: string | null = null;
    if (review.submissionId !== null) {
      const subMeta = submissionMetaById.get(review.submissionId);
      if (
        subMeta === undefined ||
        subMeta.eventId !== review.eventId ||
        subMeta.trackId !== resolvedTrackId
      ) {
        throw new Error(
          `Refusing review ${review.id}: submission ${review.submissionId} does not match (${review.eventId}, ${resolvedTrackId})`,
        );
      }
      submissionId = review.submissionId;
    }
    const judgeId = review.judgeId !== null && judgeIds.has(review.judgeId) ? review.judgeId : null;
    const createdAt =
      review.publishedDateLabel !== null && /^\d{4}-\d{2}-\d{2}$/u.test(review.publishedDateLabel)
        ? `${review.publishedDateLabel}T00:00:00.000Z`
        : nowIso;
    const insertedReview = await insertOrSkip(
      deps.client,
      (counters["reviews"] ??= emptyCounter()),
      `INSERT OR IGNORE INTO reviews
         (id, event_id, track_id, submission_id, judge_id, judge_display_name,
          reviewer_user_id, body_markdown, body_html, pass_vote,
          import_dedup_hash, version, updated_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, 1, ?, ?)`,
      [
        review.id,
        review.eventId,
        resolvedTrackId,
        submissionId,
        judgeId,
        review.judgeDisplayName,
        review.bodyMarkdown,
        renderReviewBodyHtml(review.bodyMarkdown),
        review.passVote,
        review.importDedupHash,
        createdAt,
        createdAt,
      ],
    );
    if (insertedReview) insertedReviewIds.add(review.id);
  }

  const reviewRows = await deps.client.execute("SELECT id FROM reviews");
  const reviewIds = new Set(reviewRows.rows.map((row) => String(row.id)));
  // R7: every imported review owns a `review` search document. Only rows that are new
  // in this run or still missing a document are rewritten, so a re-run (IR-03) never
  // bumps `updated_at` on unrelated, already-indexed reviews.
  const unindexed = await deps.client.execute(
    `SELECT r.id FROM reviews r
      WHERE NOT EXISTS (
        SELECT 1 FROM search_documents d WHERE d.doc_type = 'review' AND d.entity_id = r.id
      )`,
  );
  const pendingSearch = new Set(unindexed.rows.map((row) => String(row.id)));
  for (const reviewId of insertedReviewIds) pendingSearch.add(reviewId);
  for (const reviewId of pendingSearch) {
    if (!reviewIds.has(reviewId)) continue;
    await rebuildReviewSearchDocument(deps.client, reviewId, deps.nowIso);
  }
  for (const postscript of manifest.reviewPostscripts ?? []) {
    if (!reviewIds.has(postscript.reviewId)) {
      counters["review_postscripts"] ??= emptyCounter();
      counters["review_postscripts"].skipped += 1;
      continue;
    }
    await insertOrSkip(
      deps.client,
      (counters["review_postscripts"] ??= emptyCounter()),
      `INSERT OR IGNORE INTO review_postscripts
         (id, review_id, user_id, author_id, display_alias, is_work_author, content_text, created_at)
       VALUES (?, ?, NULL, NULL, ?, ?, ?, ?)`,
      [
        postscript.id,
        postscript.reviewId,
        postscript.displayAlias,
        postscript.isWorkAuthor ? 1 : 0,
        postscript.contentText,
        postscript.createdAt,
      ],
    );
  }

  const inserted: Record<string, number> = {};
  const skipped: Record<string, number> = {};
  for (const [table, counter] of Object.entries(counters)) {
    inserted[table] = counter.inserted;
    skipped[table] = counter.skipped + counter.existing;
  }
  return { phase: "reviews", inserted, skipped };
}

function readArg(name: string): string | undefined {
  const prefix = "--" + name + "=";
  const inline = process.argv.find((arg) => arg.startsWith(prefix));
  if (inline !== undefined) return inline.slice(prefix.length);
  const index = process.argv.indexOf("--" + name);
  if (index < 0) return undefined;
  return process.argv[index + 1];
}

async function main(): Promise<void> {
  const phase = readArg("phase");
  if (phase === undefined) throw new Error("missing --phase=works|reviews");
  if (phase !== "works" && phase !== "reviews") throw new Error(`unsupported_phase:${phase}`);
  const bundleDir = readArg("bundle") ?? DEFAULT_BUNDLE_DIR;
  const { client, url } = await getDatabase();
  const manifest = await readBundleManifest(bundleDir);
  const deps = {
    client,
    storage: getStorageProvider(),
    bundleDir,
    nowIso: new Date().toISOString(),
  };
  const result = phase === "works" ? await runImportWorks(deps) : await runImportReviews(deps);
  const output = {
    phase: result.phase,
    database: url,
    bundleDir,
    manifestGeneratedAt: manifest.generatedAt,
    inserted: result.inserted,
    skipped: result.skipped,
  };
  console.log(JSON.stringify(output, null, 2));
  if (process.argv.includes("--json")) process.exitCode = 0;
}

function isMainEntryPoint(): boolean {
  const entry = process.argv[1];
  if (entry === undefined) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMainEntryPoint()) {
  await main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
