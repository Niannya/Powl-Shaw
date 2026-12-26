#!/usr/bin/env node
/**
 * verify-migration — acceptance gate for the P3 legacy import (10 §R3).
 *
 * Usage (repository root):
 *   node --import ./scripts/ts-run.mjs apps/web/scripts/verify-migration.ts [--bundle <dir>] [--json]
 *
 * Run against a fresh, isolated P3 works import and its media store. This checks
 * import-time invariants, so later edits, publication changes or extra rows may
 * invalidate the report. The script never repairs or deletes rows and exits
 * non-zero when a check fails.
 */
import { createHash } from "node:crypto";
import { readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { getDatabase, type LibsqlClient } from "../../../packages/db/src/client.ts";
import { getStorageProvider, type StorageProvider } from "../src/server/storage/index.ts";
import { buildSearchExcerpt, searchBodyText } from "../src/lib/server/search-text.ts";
import { buildSegmentedColumns } from "../src/lib/server/search-segmenter.ts";
import { readBundleManifest, DEFAULT_BUNDLE_DIR } from "./import-bundle.ts";
import type {
  BundleManifest,
  VerifyMigrationResult,
} from "../../../tools/legacy-migration/src/types.ts";
import { normalizeTitle } from "../../../tools/legacy-migration/src/catalog.ts";
import {
  auditPii,
  htmlToPlainText,
  type PiiAuditSource,
} from "../../../tools/legacy-migration/src/pii.ts";

/**
 * Spec 01 §R7 — the only blind identity text a sealed work/review may index.
 * Declared before every check so the projection and coverage gates share it.
 */
const STAGE_ALIAS_SQL = `COALESCE((SELECT wa.stage_alias_code FROM work_authors wa
                                   WHERE wa.work_id = w.id AND wa.stage_alias_code IS NOT NULL
                                     AND wa.stage_alias_code <> ''
                                   ORDER BY wa.sort_order ASC, wa.id ASC LIMIT 1), '')`;

export interface VerifyDeps {
  readonly client: LibsqlClient;
  readonly storage: StorageProvider;
  readonly bundleDir: string;
}

interface Check {
  readonly name: string;
  readonly ok: boolean;
  readonly detail: string;
}

async function countWhere(
  client: LibsqlClient,
  sql: string,
  args: readonly (string | number)[] = [],
): Promise<number> {
  const result = await client.execute({ sql, args: [...args] });
  const raw = result.rows[0]?.count;
  return typeof raw === "number" ? raw : Number(raw ?? 0);
}

async function checkManifestRows(client: LibsqlClient, manifest: BundleManifest): Promise<Check> {
  const specs: readonly {
    name: string;
    table: string;
    ids: readonly string[];
    includeStatus?: "active";
  }[] = [
    { name: "events", table: "events", ids: manifest.events.map((row) => row.id) },
    { name: "authors", table: "authors", ids: manifest.authors.map((row) => row.id) },
    { name: "works", table: "works", ids: manifest.works.map((row) => row.id) },
    {
      name: "work_authors",
      table: "work_authors",
      ids: manifest.workAuthors.map((row) => row.id),
    },
    {
      name: "event_submissions",
      table: "event_submissions",
      ids: manifest.submissions.map((row) => row.id),
    },
    { name: "comments", table: "comments", ids: manifest.comments.map((row) => row.id) },
    {
      name: "salon_posts",
      table: "salon_posts",
      ids: manifest.salonPosts.map((row) => row.id),
    },
    {
      name: "media_assets",
      table: "media_assets",
      ids: manifest.media.map((row) => row.id),
      includeStatus: "active",
    },
    {
      name: "reviews",
      table: "reviews",
      ids: (manifest.reviews ?? []).map((row) => row.id),
    },
    {
      name: "event_judges",
      table: "event_judges",
      ids: (manifest.eventJudges ?? []).map((row) => row.id),
    },
    {
      name: "review_postscripts",
      table: "review_postscripts",
      ids: (manifest.reviewPostscripts ?? []).map((row) => row.id),
    },
  ];
  const missing: string[] = [];
  for (const spec of specs) {
    if (spec.ids.length === 0) continue;
    const statusClause = spec.includeStatus ? " AND status = 'active'" : "";
    const chunk = 400;
    let found = 0;
    for (let index = 0; index < spec.ids.length; index += chunk) {
      const slice = spec.ids.slice(index, index + chunk);
      const placeholders = slice.map(() => "?").join(", ");
      found += await countWhere(
        client,
        `SELECT COUNT(*) AS count FROM ${spec.table} WHERE id IN (${placeholders})${statusClause}`,
        slice,
      );
    }
    if (found !== spec.ids.length) {
      missing.push(`${spec.name}:${spec.ids.length - found}/${spec.ids.length}`);
    }
  }
  const redirects = await countWhere(client, "SELECT COUNT(*) AS count FROM legacy_redirects");
  if (manifest.redirects.length > 0) {
    const expected = manifest.redirects.length;
    const present = await countWhere(
      client,
      `SELECT COUNT(*) AS count FROM legacy_redirects WHERE old_path IN (${manifest.redirects
        .map(() => "?")
        .join(", ")})`,
      manifest.redirects.map((row) => row.oldPath),
    );
    if (present !== expected) missing.push(`legacy_redirects:${expected - present}/${expected}`);
  }
  return {
    name: "manifest_rows_present",
    ok: missing.length === 0,
    detail:
      missing.length === 0
        ? `all manifest rows landed (redirects:${redirects})`
        : `missing ${missing.join(" | ")}`,
  };
}

async function checkForeignKeys(client: LibsqlClient): Promise<Check> {
  const result = await client.execute("PRAGMA foreign_key_check");
  return {
    name: "foreign_key_check",
    ok: result.rows.length === 0,
    detail:
      result.rows.length === 0
        ? "PRAGMA foreign_key_check returned no rows"
        : `${result.rows.length} FK violations`,
  };
}

async function checkWorksInvariants(
  client: LibsqlClient,
  manifest: BundleManifest,
): Promise<Check> {
  const violations: string[] = [];
  for (const work of manifest.works) {
    const row = await client.execute({
      sql: `SELECT visibility, allow_robots_index, motif_tag, word_count
              FROM works WHERE id = ?`,
      args: [work.id],
    });
    const record = row.rows[0];
    if (!record) {
      violations.push(`${work.id}:missing`);
      continue;
    }
    if (record.visibility !== "published") violations.push(`${work.id}:visibility`);
    if (Number(record.allow_robots_index) !== 0) violations.push(`${work.id}:robots`);
    if (record.motif_tag !== "") violations.push(`${work.id}:motif_tag`);
  }
  return {
    name: "works_published_invariants",
    ok: violations.length === 0,
    detail:
      violations.length === 0
        ? `${manifest.works.length} works published / noindex / motif_tag=''`
        : violations.slice(0, 8).join(", "),
  };
}

const INTENTIONAL_ARTISTIC_GLITCH_SLUGS = new Set([
  "legacy-8-0cc80a6b", // 《圆》：作家刻意创作的「裩綦语」外星字符效果
  "legacy-8-2365bfb3", // 《勇者的第三十九次屠龙》：作家刻意创作的系统损坏效果
]);

async function checkWorkContentQuality(
  client: LibsqlClient,
  manifest: BundleManifest,
): Promise<Check> {
  const violations: string[] = [];
  const rows = await client.execute(
    `SELECT id, slug, title, layout_preset, content_html, attachment_keys_json
       FROM works`,
  );
  const normalizedTitles = new Map<string, string>();
  const eventByWork = new Map(manifest.works.map((work) => [work.id, work.eventId]));
  const mediaByWork = new Map<string, number>();
  for (const media of manifest.media) {
    if (media.ownerType === "work") {
      mediaByWork.set(media.ownerId, (mediaByWork.get(media.ownerId) ?? 0) + 1);
    }
  }
  let checked = 0;
  for (const row of rows.rows) {
    checked += 1;
    const id = String(row.id);
    const slug = String(row.slug ?? "");
    const rawTitle = String(row.title ?? "");
    const normalizedTitle = normalizeTitle(rawTitle);
    const titleKey = `${eventByWork.get(id) ?? "unknown"}:${normalizedTitle}`;
    const contentHtml = String(row.content_html ?? "");
    if (normalizedTitle.length === 0) violations.push(`${id}:empty_title`);
    else if (normalizedTitles.has(titleKey)) {
      violations.push(`${id}:duplicate_title:${normalizedTitles.get(titleKey)}`);
    } else normalizedTitles.set(titleKey, id);

    if (
      !INTENTIONAL_ARTISTIC_GLITCH_SLUGS.has(slug) &&
      (normalizedTitle.includes("\uFFFD") || contentHtml.includes("\uFFFD"))
    ) {
      violations.push(`${id}:replacement_character`);
    }
    if (normalizedTitle.includes("[object object]") || contentHtml.includes("[object Object]")) {
      violations.push(`${id}:object_object_residue`);
    }
    if (/data:image\//iu.test(contentHtml)) violations.push(`${id}:inline_data_image`);
    if (/\bw:[a-z]/iu.test(contentHtml) || /\bmso-/iu.test(contentHtml)) {
      violations.push(`${id}:word_ml_residue`);
    }
    if (contentHtml.trim().length > 0 && !contentHtml.trimStart().startsWith("<")) {
      violations.push(`${id}:unwrapped_leading_text`);
    }
    if (/href="[^"]*(?:&quot;|\\t)[^"]*_blank"/iu.test(contentHtml)) {
      violations.push(`${id}:malformed_word_hyperlink`);
    }

    if (
      String(row.layout_preset) !== "pdf_spread" &&
      String(row.content_html ?? "").trim() === ""
    ) {
      violations.push(`${id}:empty_content_html`);
    }
    if (["pdf_spread", "long_gallery"].includes(String(row.layout_preset))) {
      let keys: unknown = [];
      try {
        keys = JSON.parse(String(row.attachment_keys_json ?? "[]")) as unknown;
      } catch {
        violations.push(`${id}:invalid_attachment_keys_json`);
      }
      // Minimal fixtures predate media expectations. Enforce the attachment contract
      // only when this bundle actually declares media for the work.
      if ((mediaByWork.get(id) ?? 0) > 0 && (!Array.isArray(keys) || keys.length === 0)) {
        violations.push(`${id}:missing_attachments`);
      }
    }
  }
  return {
    name: "works_content_quality",
    ok: violations.length === 0,
    detail:
      violations.length === 0
        ? `${checked} works: normalized per-event titles unique, readable bodies, no conversion residue, expected attachments present`
        : violations.slice(0, 16).join(", "),
  };
}

async function checkAuthorshipInvariants(
  client: LibsqlClient,
  manifest: BundleManifest,
): Promise<Check> {
  const violations: string[] = [];
  if (manifest.authors.length > 0) {
    const rows = await client.execute(
      "SELECT id, display_name, is_claimable, claimed_by_user_id FROM authors",
    );
    for (const row of rows.rows) {
      const id = String(row.id);
      const displayName = String(row.display_name ?? "").trim();
      const official = /^(?:破晓)?(?:编辑室|编辑部|官方|佚名|无名)$/u.test(displayName);
      if (official && Number(row.is_claimable) !== 0) {
        violations.push(`${id}:official_author_claimable`);
      } else if (!official && Number(row.is_claimable) !== 1) {
        violations.push(`${id}:named_author_not_claimable`);
      }
      if (row.claimed_by_user_id !== null) {
        violations.push(`${id}:historical_author_prebound`);
      }
    }
  }
  const unrevealed = await countWhere(
    client,
    `SELECT COUNT(*) AS count FROM work_authors WHERE is_revealed <> 1`,
  );
  if (unrevealed > 0) violations.push(`unrevealed_work_authors:${unrevealed}`);
  return {
    name: "historical_authorship_claim_direction",
    ok: violations.length === 0,
    detail:
      violations.length === 0
        ? "official/anonymous legacy authors unclaimable; named legacy authors claimable and unbound; every work_author revealed"
        : violations.join(", "),
  };
}

async function checkTenthEditionTrack(
  client: LibsqlClient,
  manifest: BundleManifest,
): Promise<Check> {
  const tenth = manifest.events.find((event) => event.editionNumber === 10);
  if (tenth === undefined) {
    return {
      name: "tenth_edition_literary_track",
      ok: true,
      detail: "no 10th edition in bundle (skipped)",
    };
  }
  const row = await client.execute({
    sql: `SELECT COUNT(*) AS count FROM event_tracks
           WHERE event_id = ? AND track_variant = 'literary'`,
    args: [tenth.id],
  });
  const count = Number(row.rows[0]?.count ?? 0);
  return {
    name: "tenth_edition_literary_track",
    ok: count >= 1,
    detail: count >= 1 ? "10th edition exposes literary track" : "missing literary track",
  };
}

async function checkEventRoundMapping(
  client: LibsqlClient,
  manifest: BundleManifest,
): Promise<Check> {
  // 方案 A 防回归：每届只允许一个事件；DB 与 manifest 均不得再有轮次子事件。
  // 兼容旧 bundle：历史 manifest 的 roundCode 可能写成中性值 \"main\"，视同 NULL。
  const rows = await client.execute("SELECT id, round_code, parent_event_id FROM events");
  const violations: string[] = [];
  for (const event of manifest.events) {
    if (event.parentEventId != null) violations.push(`${event.id}:manifest_parent_event_not_null`);
  }
  for (const row of rows.rows) {
    const id = String(row.id);
    if (row.round_code !== null && row.round_code !== undefined)
      violations.push(`${id}:round_code_not_null`);
    if (row.parent_event_id !== null && row.parent_event_id !== undefined)
      violations.push(`${id}:parent_event_id_not_null`);
  }
  if (rows.rows.length !== manifest.events.length)
    violations.push(`event_count=${rows.rows.length}:expected=${manifest.events.length}`);
  const dbIds = new Set(rows.rows.map((row) => String(row.id)));
  for (const event of manifest.events)
    if (!dbIds.has(event.id)) violations.push(`${event.id}:event_missing`);
  return {
    name: "event_round_mapping",
    ok: violations.length === 0,
    detail:
      violations.length === 0
        ? `${manifest.events.length} single-layer edition events (round_code / parent_event_id all NULL)`
        : violations.join(", "),
  };
}

async function checkWordFrequencySkipped(
  client: LibsqlClient,
  manifest: BundleManifest,
): Promise<Check> {
  const skipped = manifest.skipped.filter((row) => row.reason === "word_frequency_sheet");
  if (skipped.length === 0) {
    return {
      name: "word_frequency_sheets_skipped",
      ok: true,
      detail: "bundle reports no word-frequency sheets (empty source)",
    };
  }
  // The 9th edition keeps both `X.docx` (a real work) and `X.xlsx` (a word-frequency
  // analysis of it), so title matching would flag legitimate works. Instead prove the
  // bundle never turned a skipped sheet path into a work and the DB row count matches.
  const skippedSources = new Set(skipped.map((entry) => entry.sourceId));
  const leaked = manifest.works
    .filter((work) => skippedSources.has(work.legacySourceId))
    .map((work) => work.legacySourceId);
  const rows = await client.execute("SELECT COUNT(*) AS count FROM works");
  const dbWorks = Number(rows.rows[0]?.["count"] ?? 0);
  const countsMatch = dbWorks >= manifest.works.length;
  // Real 9th-edition archive carries exactly 8 word-frequency workbooks.
  const ninthEditionFiles = manifest.inventory.filter(
    (entry) => entry.edition === 9 && entry.extension === "xlsx",
  ).length;
  const expectedSheets = ninthEditionFiles > 0 ? 8 : skipped.length;
  const exactSheetCount = skipped.length === expectedSheets;
  return {
    name: "word_frequency_sheets_skipped",
    ok: leaked.length === 0 && exactSheetCount && countsMatch,
    detail:
      leaked.length === 0 && exactSheetCount && countsMatch
        ? `${skipped.length} word-frequency workbooks excluded; ${dbWorks} works imported`
        : `leaked: ${leaked.join(", ") || "none"}; sheets=${skipped.length}/${expectedSheets}; dbWorks=${dbWorks}/${manifest.works.length}`,
  };
}

async function checkMedia(deps: VerifyDeps, manifest: BundleManifest): Promise<Check> {
  const problems: string[] = [];
  for (const media of manifest.media) {
    const row = await deps.client.execute({
      sql: `SELECT status, is_bright, sha256, byte_size FROM media_assets WHERE id = ?`,
      args: [media.id],
    });
    const record = row.rows[0];
    if (!record) {
      problems.push(`${media.id}:missing`);
      continue;
    }
    if (record.status !== "active") problems.push(`${media.id}:status`);
    if (Number(record.is_bright) !== 0 && Number(record.is_bright) !== 1) {
      problems.push(`${media.id}:is_bright`);
    }
    if (record.sha256 !== media.sha256) problems.push(`${media.id}:sha256`);
    const head = await deps.storage.headObject("media", media.storageKey);
    if (head === null || head.byteSize !== media.byteSize) {
      problems.push(`${media.id}:storage`);
    } else {
      const stored = await deps.storage.getObject("media", media.storageKey);
      const digest = stored === null ? null : createHash("sha256").update(stored).digest("hex");
      if (digest !== media.sha256) problems.push(`${media.id}:digest`);
    }
  }
  return {
    name: "media_registered_and_stored",
    ok: problems.length === 0,
    detail:
      problems.length === 0
        ? `${manifest.media.length} media assets active and present in storage`
        : problems.slice(0, 8).join(", "),
  };
}

async function checkMediaExpectedSet(
  client: LibsqlClient,
  manifest: BundleManifest,
): Promise<Check> {
  const violations: string[] = [];
  const expected = new Map(manifest.media.map((media) => [media.id, media]));
  const aliases = new Map<string, string>();
  for (const media of manifest.media) {
    aliases.set(media.id, media.id);
    aliases.set(media.legacySourceId, media.id);
  }
  const rows = await client.execute(
    `SELECT id, owner_type, owner_id, file_name, storage_key, mime_type,
            byte_size, sha256, scope, is_bright, status
       FROM media_assets`,
  );
  const present = new Set<string>();
  for (const row of rows.rows) {
    const id = String(row.id);
    present.add(id);
    const media = expected.get(id);
    if (!media) {
      violations.push(`${id}:unexpected_media`);
      continue;
    }
    if (String(row.owner_type) !== media.ownerType || String(row.owner_id) !== media.ownerId) {
      violations.push(`${id}:owner`);
    }
    if (
      String(row.file_name) !== media.fileName ||
      String(row.storage_key) !== media.storageKey ||
      String(row.mime_type) !== media.mimeType ||
      Number(row.byte_size) !== media.byteSize ||
      String(row.sha256) !== media.sha256 ||
      String(row.scope) !== media.scope ||
      Number(row.is_bright) !== (media.isBright ? 1 : 0) ||
      String(row.status) !== "active"
    ) {
      violations.push(`${id}:metadata`);
    }
  }
  for (const id of expected.keys()) {
    if (!present.has(id)) violations.push(`${id}:missing_media`);
  }

  for (const work of manifest.works) {
    for (const sourceId of work.mediaSourceIds) {
      const mediaId = aliases.get(sourceId);
      if (mediaId === undefined) {
        violations.push(`${work.id}:unknown_media_source:${sourceId}`);
      } else if (expected.get(mediaId)?.ownerId !== work.id) {
        violations.push(`${work.id}:media_owner:${mediaId}`);
      }
    }
  }
  return {
    name: "media_expected_set_consistent",
    ok: violations.length === 0,
    detail:
      violations.length === 0
        ? `${expected.size} expected media rows and work ownership links match the manifest`
        : violations.slice(0, 16).join(", "),
  };
}

async function checkMediaHtmlReferences(
  client: LibsqlClient,
  manifest: BundleManifest,
): Promise<Check> {
  const expected = new Set(manifest.media.map((media) => media.id));
  const works = await client.execute("SELECT id, content_html FROM works");
  const violations: string[] = [];
  for (const row of works.rows) {
    const workId = String(row.id);
    const html = String(row.content_html ?? "");
    for (const match of html.matchAll(/data-media-id\s*=\s*["']([^"']+)["']/giu)) {
      const mediaId = match[1];
      if (mediaId !== undefined && !expected.has(mediaId)) {
        violations.push(`${workId}:unknown_media_reference:${mediaId}`);
      }
    }
    if (/(?:src|href)\s*=\s*["'](?:data:image\/|\/api\/media\/)/iu.test(html)) {
      violations.push(`${workId}:inline_or_proxy_media_reference`);
    }
  }
  return {
    name: "media_html_references_consistent",
    ok: violations.length === 0,
    detail:
      violations.length === 0
        ? "work HTML references registered media ids without inline data or proxy media URLs"
        : violations.slice(0, 16).join(", "),
  };
}

async function scanPiiInDatabase(client: LibsqlClient): Promise<Check> {
  const sources: PiiAuditSource[] = [];
  const works = await client.execute("SELECT id, title, subtitle_hook, content_html FROM works");
  for (const row of works.rows) {
    sources.push({
      id: String(row.id),
      kind: "work",
      text: `${String(row.title ?? "")} ${String(row.subtitle_hook ?? "")} ${htmlToPlainText(
        String(row.content_html ?? ""),
      )}`,
    });
  }
  const authors = await client.execute("SELECT id, display_name FROM authors");
  for (const row of authors.rows) {
    sources.push({ id: String(row.id), kind: "author", text: String(row.display_name ?? "") });
  }
  const comments = await client.execute("SELECT id, display_name, content_html FROM comments");
  for (const row of comments.rows) {
    sources.push({
      id: String(row.id),
      kind: "comment",
      text: `${String(row.display_name ?? "")} ${htmlToPlainText(String(row.content_html ?? ""))}`,
    });
  }
  const salonPosts = await client.execute(
    "SELECT id, display_name, title, body_markdown, body_html FROM salon_posts",
  );
  for (const row of salonPosts.rows) {
    const body =
      String(row.body_markdown ?? "").trim() !== ""
        ? String(row.body_markdown)
        : htmlToPlainText(String(row.body_html ?? ""));
    sources.push({
      id: String(row.id),
      kind: "salon_post",
      text: `${String(row.display_name ?? "")} ${String(row.title ?? "")} ${body}`,
    });
  }
  const events = await client.execute("SELECT id, title, manifesto_markdown FROM events");
  for (const row of events.rows) {
    sources.push({
      id: String(row.id),
      kind: "event",
      text: `${String(row.title ?? "")} ${String(row.manifesto_markdown ?? "")}`,
    });
  }
  const reviews = await client.execute(
    "SELECT id, judge_display_name, body_markdown, body_html FROM reviews",
  );
  for (const row of reviews.rows) {
    const body =
      String(row.body_markdown ?? "").trim() !== ""
        ? String(row.body_markdown)
        : htmlToPlainText(String(row.body_html ?? ""));
    sources.push({
      id: String(row.id),
      kind: "review",
      text: `${String(row.judge_display_name ?? "")} ${body}`,
    });
  }
  const postscripts = await client.execute(
    "SELECT id, display_alias, content_text FROM review_postscripts",
  );
  for (const row of postscripts.rows) {
    sources.push({
      id: String(row.id),
      kind: "review_postscript",
      text: `${String(row.display_alias ?? "")} ${String(row.content_text ?? "")}`,
    });
  }
  const judges = await client.execute("SELECT id, judge_persona_alias FROM event_judges");
  for (const row of judges.rows) {
    sources.push({
      id: String(row.id),
      kind: "other",
      text: String(row.judge_persona_alias ?? ""),
    });
  }

  const report = auditPii(sources);
  return {
    name: "high_risk_pii_zero",
    ok: report.highRiskFindings === 0,
    detail:
      report.highRiskFindings === 0
        ? `0 high-risk findings across ${report.sources.length} imported sources; numeric audit noise=${report.lowRiskNumericContextFindings}, informational=${report.informationalAuditFindings}`
        : `${report.highRiskFindings} high-risk findings remain; numeric audit noise=${report.lowRiskNumericContextFindings}, informational=${report.informationalAuditFindings}`,
  };
}

async function checkLiteraryClock(client: LibsqlClient, manifest: BundleManifest): Promise<Check> {
  const clockPath = fileURLToPath(
    new URL("../src/lib/server/literary-clock.json", import.meta.url),
  );
  let shipped: readonly { readonly workId?: unknown }[] = [];
  try {
    const parsed: unknown = JSON.parse(readFileSync(clockPath, "utf8"));
    if (Array.isArray(parsed)) {
      shipped = parsed as { readonly workId?: unknown }[];
    } else if (
      parsed !== null &&
      typeof parsed === "object" &&
      Array.isArray((parsed as { entries?: unknown }).entries)
    ) {
      shipped = (parsed as { entries: { readonly workId?: unknown }[] }).entries;
    }
  } catch {
    return {
      name: "literary_clock_workids_valid",
      ok: false,
      detail: "apps/web/src/lib/server/literary-clock.json missing or invalid",
    };
  }
  const missing: string[] = [];
  for (const entry of manifest.literaryClock) {
    const row = await client.execute({
      sql: "SELECT visibility FROM works WHERE id = ?",
      args: [entry.workId],
    });
    if (!row.rows[0] || row.rows[0].visibility !== "published") missing.push(entry.workId);
  }
  const requiresShippedCorpus = manifest.literaryClock.length >= 100;
  if (requiresShippedCorpus && shipped.length !== manifest.literaryClock.length) {
    return {
      name: "literary_clock_workids_valid",
      ok: false,
      detail: `shipped=${shipped.length} manifest=${manifest.literaryClock.length}`,
    };
  }
  if (requiresShippedCorpus) {
    const shippedIds = new Set(
      shipped.map((entry) => (typeof entry.workId === "string" ? entry.workId : "")),
    );
    const drifted = manifest.literaryClock.filter((entry) => !shippedIds.has(entry.workId));
    if (drifted.length > 0) {
      return {
        name: "literary_clock_workids_valid",
        ok: false,
        detail: `shipped corpus does not match bundle: ${drifted.length} workIds absent from apps/web/src/lib/server/literary-clock.json`,
      };
    }
  }
  for (const entry of shipped) {
    if (typeof entry.workId !== "string" || entry.workId.length !== 26) {
      missing.push(String(entry.workId));
    }
  }
  return {
    name: "literary_clock_workids_valid",
    ok: missing.length === 0,
    detail:
      missing.length === 0
        ? `${manifest.literaryClock.length} clock entries point at published works (shipped=${
            !requiresShippedCorpus ? "fixture-fallback" : shipped.length
          })`
        : `invalid: ${missing.slice(0, 5).join(", ")}`,
  };
}

async function checkReviewInvariants(
  client: LibsqlClient,
  manifest: BundleManifest,
): Promise<Check> {
  const reviews = manifest.reviews ?? [];
  if (reviews.length === 0) {
    return {
      name: "reviews_free_alias_invariants",
      ok: true,
      detail: "bundle has no review rows (works-only phase; skipped)",
    };
  }
  const violations: string[] = [];
  const identityViolations = await countWhere(
    client,
    `SELECT COUNT(*) AS count
       FROM reviews r
       LEFT JOIN event_judges j ON j.id = r.judge_id
      WHERE r.import_dedup_hash IS NOT NULL
         AND (r.reviewer_user_id IS NOT NULL
           OR (r.judge_id IS NOT NULL
             AND (j.id IS NULL OR j.event_id <> r.event_id)))`,
  );
  if (identityViolations > 0) violations.push(`bound_identity:${identityViolations}`);
  const emptyNames = await countWhere(
    client,
    "SELECT COUNT(*) AS count FROM reviews WHERE import_dedup_hash IS NOT NULL AND TRIM(judge_display_name) = ''",
  );
  if (emptyNames > 0) violations.push(`empty_judge_display_name:${emptyNames}`);
  const emptyBodies = await countWhere(
    client,
    "SELECT COUNT(*) AS count FROM reviews WHERE import_dedup_hash IS NOT NULL AND TRIM(body_html) = ''",
  );
  if (emptyBodies > 0) violations.push(`empty_body_html:${emptyBodies}`);
  const dedupDuplicates = await countWhere(
    client,
    `SELECT COUNT(*) AS count FROM (
       SELECT import_dedup_hash FROM reviews
        WHERE import_dedup_hash IS NOT NULL
        GROUP BY import_dedup_hash HAVING COUNT(*) > 1
     )`,
  );
  if (dedupDuplicates > 0) violations.push(`duplicate_dedup_hash:${dedupDuplicates}`);

  const imported = await countWhere(
    client,
    "SELECT COUNT(*) AS count FROM reviews WHERE import_dedup_hash IS NOT NULL",
  );
  if (imported !== reviews.length) violations.push(`imported:${imported}/${reviews.length}`);
  return {
    name: "reviews_free_alias_invariants",
    ok: violations.length === 0,
    detail:
      violations.length === 0
        ? `${imported} legacy reviews imported; reviewer_user_id NULL; judge links valid`
        : violations.join(", "),
  };
}

async function checkReviewSubmissionMapping(
  client: LibsqlClient,
  manifest: BundleManifest,
): Promise<Check> {
  const reviews = manifest.reviews ?? [];
  if (reviews.length === 0) {
    return {
      name: "review_submission_event_mapping_consistent",
      ok: true,
      detail: "bundle has no review rows (works-only phase; skipped)",
    };
  }
  const expectedById = new Map(reviews.map((review) => [review.id, review]));
  const canonicalTrackIdByEventKey = new Map<string, string>();
  for (const event of manifest.events) {
    for (const track of event.tracks) {
      canonicalTrackIdByEventKey.set(`${event.id}:${track.id}`, track.id);
      canonicalTrackIdByEventKey.set(`${event.id}:${track.slug}`, track.id);
    }
  }
  const resolveManifestTrackId = (eventId: string, trackRef: string): string =>
    canonicalTrackIdByEventKey.get(`${eventId}:${trackRef}`) ?? trackRef;
  const submissions = await client.execute(
    "SELECT id, event_id, track_id, work_id FROM event_submissions",
  );
  const submissionById = new Map(
    submissions.rows.map((row) => [
      String(row.id),
      {
        eventId: String(row.event_id),
        trackId: String(row.track_id),
        workId: row.work_id === null ? null : String(row.work_id),
      },
    ]),
  );
  const violations: string[] = [];
  for (const submission of manifest.submissions) {
    const row = submissionById.get(submission.id);
    if (row === undefined) {
      violations.push(`${submission.id}:manifest_submission_missing`);
      continue;
    }
    const expectedTrackId = resolveManifestTrackId(submission.eventId, submission.trackId);
    if (
      row.eventId !== submission.eventId ||
      row.trackId !== expectedTrackId ||
      row.workId !== submission.workId
    ) {
      violations.push(`${submission.id}:manifest_submission_mapping`);
    }
  }
  const rows = await client.execute(
    `SELECT id, event_id, track_id, submission_id
       FROM reviews
      WHERE import_dedup_hash IS NOT NULL`,
  );
  for (const row of rows.rows) {
    const id = String(row.id);
    const expected = expectedById.get(id);
    if (expected !== undefined) {
      const expectedTrackId = resolveManifestTrackId(expected.eventId, expected.trackId);
      if (
        String(row.event_id) !== expected.eventId ||
        String(row.track_id) !== expectedTrackId ||
        String(row.submission_id ?? "") !== (expected.submissionId ?? "")
      ) {
        violations.push(`${id}:manifest_mapping`);
      }
    }
    if (row.submission_id === null) continue;
    const submission = submissionById.get(String(row.submission_id));
    if (submission === undefined) {
      violations.push(`${id}:missing_submission`);
      continue;
    }
    if (submission.workId === null) violations.push(`${id}:submission_without_work`);
    if (
      String(row.event_id) !== submission.eventId ||
      String(row.track_id) !== submission.trackId
    ) {
      violations.push(`${id}:submission_event_track_mismatch`);
    }
  }
  for (const review of reviews) {
    if (review.submissionId !== null && !submissionById.has(review.submissionId)) {
      violations.push(`${review.id}:manifest_submission_missing`);
    }
  }
  return {
    name: "review_submission_event_mapping_consistent",
    ok: violations.length === 0,
    detail:
      violations.length === 0
        ? `${reviews.length} review rows map to the same event/track/submission as their manifest rows`
        : violations.slice(0, 16).join(", "),
  };
}

async function checkReviewIdentityLinks(
  client: LibsqlClient,
  manifest: BundleManifest,
): Promise<Check> {
  const reviews = manifest.reviews ?? [];
  const judges = manifest.eventJudges ?? [];
  const postscripts = manifest.reviewPostscripts ?? [];
  if (reviews.length === 0 && judges.length === 0 && postscripts.length === 0) {
    return {
      name: "review_identity_links_consistent",
      ok: true,
      detail: "bundle has no review identity rows (works-only phase; skipped)",
    };
  }
  const violations: string[] = [];
  const judgeRows = await client.execute(
    `SELECT id, event_id, judge_persona_alias, sort_order, user_id, author_id
       FROM event_judges`,
  );
  if (judgeRows.rows.length !== judges.length) {
    violations.push(`event_judges_count:${judgeRows.rows.length}/${judges.length}`);
  }
  const judgeById = new Map(judgeRows.rows.map((row) => [String(row.id), row]));
  for (const judge of judges) {
    const row = judgeById.get(judge.id);
    if (row === undefined) {
      violations.push(`${judge.id}:missing_judge`);
      continue;
    }
    if (
      String(row.event_id) !== judge.eventId ||
      String(row.judge_persona_alias) !== judge.judgePersonaAlias ||
      Number(row.sort_order) !== judge.sortOrder ||
      row.user_id !== null ||
      row.author_id !== null
    ) {
      violations.push(`${judge.id}:judge_identity`);
    }
  }

  const reviewRows = await client.execute(
    `SELECT id, judge_id, judge_display_name, reviewer_user_id, import_dedup_hash
       FROM reviews`,
  );
  const reviewById = new Map(reviewRows.rows.map((row) => [String(row.id), row]));
  for (const review of reviews) {
    const row = reviewById.get(review.id);
    if (row === undefined) {
      violations.push(`${review.id}:missing_review`);
      continue;
    }
    if (
      String(row.judge_id ?? "") !== (review.judgeId ?? "") ||
      String(row.judge_display_name) !== review.judgeDisplayName ||
      row.reviewer_user_id !== null ||
      String(row.import_dedup_hash ?? "") !== review.importDedupHash
    ) {
      violations.push(`${review.id}:review_identity`);
    }
  }

  const postscriptRows = await client.execute(
    `SELECT id, review_id, display_alias, content_text, user_id, author_id, is_work_author
       FROM review_postscripts`,
  );
  if (postscriptRows.rows.length !== postscripts.length) {
    violations.push(`review_postscripts_count:${postscriptRows.rows.length}/${postscripts.length}`);
  }
  const postscriptById = new Map(postscriptRows.rows.map((row) => [String(row.id), row]));
  for (const postscript of postscripts) {
    const row = postscriptById.get(postscript.id);
    if (row === undefined) {
      violations.push(`${postscript.id}:missing_postscript`);
      continue;
    }
    if (
      String(row.review_id) !== postscript.reviewId ||
      String(row.display_alias) !== postscript.displayAlias ||
      String(row.content_text) !== postscript.contentText ||
      row.user_id !== null ||
      row.author_id !== null ||
      Number(row.is_work_author) !== (postscript.isWorkAuthor ? 1 : 0)
    ) {
      violations.push(`${postscript.id}:postscript_identity`);
    }
  }
  return {
    name: "review_identity_links_consistent",
    ok: violations.length === 0,
    detail:
      violations.length === 0
        ? `${judges.length} judges / ${reviews.length} reviews / ${postscripts.length} postscripts preserve anonymous identity links`
        : violations.slice(0, 16).join(", "),
  };
}

async function checkBundlePiiReport(manifest: BundleManifest): Promise<Check> {
  return {
    name: "bundle_pii_report_zero",
    ok: manifest.pii.highRiskFindings === 0,
    detail:
      manifest.pii.highRiskFindings === 0
        ? `0 high-risk findings (${manifest.pii.lowRiskMasked} low-risk items masked)`
        : `${manifest.pii.highRiskFindings} high-risk findings remain`,
  };
}

async function checkSlugUniqueness(client: LibsqlClient): Promise<Check> {
  const duplicates = await client.execute(
    `SELECT slug, COUNT(*) AS count FROM works GROUP BY slug HAVING COUNT(*) > 1`,
  );
  return {
    name: "work_slug_uniqueness",
    ok: duplicates.rows.length === 0,
    detail:
      duplicates.rows.length === 0
        ? "works.slug unique"
        : duplicates.rows.map((row) => String(row.slug)).join(", "),
  };
}

async function checkSearchIndex(client: LibsqlClient, manifest: BundleManifest): Promise<Check> {
  const documents = await countWhere(client, "SELECT COUNT(*) AS count FROM search_documents");
  const fts = await countWhere(client, "SELECT COUNT(*) AS count FROM search_documents_fts");
  const works = await countWhere(client, "SELECT COUNT(*) AS count FROM works");
  // t4 (`searchScopeForWorkVisibility`) indexes only readable works: `published` -> public,
  // `members_only` -> operator-restricted. `draft` / `pending_review` / `submitted_sealed`
  // deliberately own no document (the reindex transaction deletes one when a work is
  // narrowed), so the coverage gate counts indexable works — an operator drafting an
  // imported work must not turn this check red. Both counts JOIN works so an orphan
  // document cannot mask a missing work document.
  const indexableWorks = await countWhere(
    client,
    "SELECT COUNT(*) AS count FROM works WHERE visibility IN ('published', 'members_only')",
  );
  const canonical = await countWhere(
    client,
    `SELECT COUNT(*) AS count
       FROM search_documents sd
       JOIN works w ON w.id = sd.entity_id
      WHERE sd.doc_type = 'work' AND sd.visibility_scope = 'public'
        AND sd.related_work_id IS NULL AND sd.is_spoiler_zone = 0`,
  );
  const operatorRestricted = await countWhere(
    client,
    `SELECT COUNT(*) AS count
       FROM search_documents sd
       JOIN works w ON w.id = sd.entity_id
      WHERE sd.doc_type = 'work' AND sd.visibility_scope = 'members_only'
        AND sd.related_work_id IS NULL AND sd.is_spoiler_zone = 0`,
  );
  const alignedFts = await countWhere(
    client,
    `SELECT COUNT(*) AS count
       FROM search_documents sd
       JOIN works w ON w.id = sd.entity_id
       JOIN search_documents_fts f ON f.rowid = sd.rowid
      WHERE sd.doc_type = 'work' AND sd.visibility_scope IN ('public', 'members_only')
        AND sd.related_work_id IS NULL AND sd.is_spoiler_zone = 0
        AND (length(f.title_seg_tokens) > 0 OR length(f.body_seg_tokens) > 0)`,
  );
  const orphanWorkDocs = await countWhere(
    client,
    `SELECT COUNT(*) AS count
       FROM search_documents sd
       LEFT JOIN works w ON w.id = sd.entity_id
      WHERE sd.doc_type = 'work' AND w.id IS NULL`,
  );
  const invalidScope = await countWhere(
    client,
    "SELECT COUNT(*) AS count FROM search_documents WHERE doc_type = 'work' AND visibility_scope = 'published'",
  );
  // Aggregate counts alone can hide a scope swap: a published work mislabelled
  // `members_only` plus a members-only work mislabelled `public` keeps the totals equal
  // while guests lose the published work. Pin coverage to each work instead: every
  // indexable work must own a work document whose scope matches its visibility, and a
  // narrowed work must not keep a residual document that could mask a missing one.
  const validWorkDoc =
    "sd.doc_type = 'work' AND sd.is_spoiler_zone = 0 AND COALESCE(sd.related_work_id, '') = ''";
  const missingScope = await countWhere(
    client,
    `SELECT COUNT(*) AS count
       FROM works w
      WHERE w.visibility IN ('published', 'members_only')
        AND NOT EXISTS (
          SELECT 1 FROM search_documents sd
           WHERE sd.entity_id = w.id AND ${validWorkDoc}
        )`,
  );
  const misScope = await countWhere(
    client,
    `SELECT COUNT(*) AS count
       FROM works w
       JOIN search_documents sd ON sd.entity_id = w.id AND ${validWorkDoc}
      WHERE w.visibility IN ('published', 'members_only')
        AND sd.visibility_scope <> CASE w.visibility
                                     WHEN 'published' THEN 'public'
                                     ELSE 'members_only'
                                   END`,
  );
  const residualScope = await countWhere(
    client,
    `SELECT COUNT(*) AS count
       FROM search_documents sd
       JOIN works w ON w.id = sd.entity_id
      WHERE sd.doc_type = 'work'
        AND w.visibility NOT IN ('published', 'members_only', 'submitted_sealed')`,
  );
  // Spec 01 §R7 — a sealed work stays indexed with only its stage alias, so it
  // owns exactly one alias-shaped document (empty body) instead of none. Legacy
  // works without an alias have nothing indexable and legitimately own none.
  const sealedAliasSql = `w.visibility = 'submitted_sealed' AND COALESCE((${STAGE_ALIAS_SQL}), '') <> ''`;
  const indexableSealedWorks = await countWhere(
    client,
    `SELECT COUNT(*) AS count FROM works w WHERE ${sealedAliasSql}`,
  );
  const missingSealedDocs = await countWhere(
    client,
    `SELECT COUNT(*) AS count
       FROM works w
      WHERE ${sealedAliasSql}
        AND NOT EXISTS (
          SELECT 1 FROM search_documents sd
           WHERE sd.entity_id = w.id AND ${validWorkDoc}
        )`,
  );
  const misSealedDocs = await countWhere(
    client,
    `SELECT COUNT(*) AS count
       FROM works w
       JOIN search_documents sd ON sd.entity_id = w.id AND ${validWorkDoc}
       LEFT JOIN search_documents_fts f ON f.rowid = sd.rowid
      WHERE ${sealedAliasSql}
        AND (sd.visibility_scope <> 'public'
             OR COALESCE(f.body_seg_tokens, '') <> ''
             OR COALESCE(f.body_bigram_tokens, '') <> '')`,
  );
  // Chapter documents must not survive a draft parent or a draft chapter; a
  // deleted chapter row leaves an orphan that no projection JOIN can see.
  const residualChapterDocs = await countWhere(
    client,
    `SELECT COUNT(*) AS count
       FROM search_documents sd
       LEFT JOIN work_chapters c ON c.id = sd.entity_id
       LEFT JOIN works w ON w.id = c.work_id
      WHERE sd.doc_type = 'work_chapter'
        AND (c.id IS NULL
             OR c.visibility = 'draft'
             OR w.visibility IS NULL
             OR w.visibility NOT IN ('published', 'members_only', 'submitted_sealed'))`,
  );
  const duplicateIndexableDocs = await countWhere(
    client,
    `SELECT COUNT(*) AS count
       FROM (
         SELECT w.id
           FROM works w
           JOIN search_documents sd ON sd.entity_id = w.id AND ${validWorkDoc}
          WHERE w.visibility IN ('published', 'members_only')
          GROUP BY w.id
         HAVING COUNT(sd.rowid) > 1
       )`,
  );
  // R7: every imported review must own a `review` document linked to its submission's
  // work. Reviews with no submission (historical free-standing sheets) stay public.
  // Spec 01 §R7 — sealed works index only the stage alias, so their reviews are
  // indexable too (projection enforces the alias title and real review body).
  const reviewIndexableWorkSql = `(w.visibility IN ('published', 'members_only')
        OR (w.visibility = 'submitted_sealed' AND ${STAGE_ALIAS_SQL} <> ''))`;
  const indexableReviews = await countWhere(
    client,
    `SELECT COUNT(*) AS count
       FROM reviews r
      WHERE r.deleted_at IS NULL
        AND (r.submission_id IS NULL OR EXISTS (
          SELECT 1 FROM event_submissions s JOIN works w ON w.id = s.work_id
           WHERE s.id = r.submission_id AND ${reviewIndexableWorkSql}
        ))`,
  );
  const alignedReviewDocs = await countWhere(
    client,
    `SELECT COUNT(*) AS count
       FROM reviews r
       JOIN search_documents sd ON sd.doc_type = 'review' AND sd.entity_id = r.id
       JOIN search_documents_fts f ON f.rowid = sd.rowid
      WHERE r.deleted_at IS NULL
        AND length(f.body_seg_tokens) > 0
        AND COALESCE(sd.related_work_id, '') = COALESCE(
          (SELECT s.work_id FROM event_submissions s WHERE s.id = r.submission_id), '')
        AND sd.visibility_scope IN ('public', 'members_only')`,
  );
  const residualReviewDocs = await countWhere(
    client,
    `SELECT COUNT(*) AS count
       FROM search_documents sd
       JOIN reviews r ON r.id = sd.entity_id
      WHERE sd.doc_type = 'review'
        AND (r.deleted_at IS NOT NULL
             OR (r.submission_id IS NOT NULL AND NOT EXISTS (
               SELECT 1 FROM event_submissions s JOIN works w ON w.id = s.work_id
                WHERE s.id = r.submission_id AND ${reviewIndexableWorkSql}
             )))`,
  );
  const inactiveAtLeast = indexableReviews - Math.min(indexableReviews, alignedReviewDocs);
  const indexed = canonical + operatorRestricted;
  const ok =
    missingScope === 0 &&
    misScope === 0 &&
    residualScope === 0 &&
    duplicateIndexableDocs === 0 &&
    indexed === indexableWorks &&
    alignedFts === indexed &&
    documents >= indexed &&
    fts >= indexed &&
    works >= manifest.works.length &&
    orphanWorkDocs === 0 &&
    invalidScope === 0 &&
    inactiveAtLeast === 0 &&
    residualReviewDocs === 0 &&
    missingSealedDocs === 0 &&
    misSealedDocs === 0 &&
    residualChapterDocs === 0;
  return {
    name: "search_index_complete",
    ok,
    detail: ok
      ? `${indexed}/${indexableWorks} indexable work documents (${canonical} public / ${operatorRestricted} operator-restricted, ${indexableSealedWorks} sealed alias) / ${alignedFts} aligned fts rows for ${works} works`
      : `documents=${documents} canonical=${canonical} operator_restricted=${operatorRestricted} aligned_fts=${alignedFts} fts=${fts} works=${works} indexable_works=${indexableWorks} missing_scope=${missingScope} mis_scope=${misScope} residual_scope=${residualScope} duplicate=${duplicateIndexableDocs} orphan_work_docs=${orphanWorkDocs} expected>=${manifest.works.length} invalid_scope=${invalidScope} indexable_reviews=${indexableReviews} aligned_review_docs=${alignedReviewDocs} missing_review_docs=${inactiveAtLeast} residual_review_docs=${residualReviewDocs} indexable_sealed=${indexableSealedWorks} missing_sealed_docs=${missingSealedDocs} mis_sealed_docs=${misSealedDocs} residual_chapter_docs=${residualChapterDocs}`,
  };
}

async function checkSearchEncoding(client: LibsqlClient, manifest: BundleManifest): Promise<Check> {
  const manifestById = new Map(manifest.works.map((work) => [work.id, work]));
  const works = await client.execute(
    `SELECT id, title, subtitle_hook, content_html
       FROM works
      WHERE visibility IN ('published', 'members_only')`,
  );
  const violations: string[] = [];
  for (const work of works.rows) {
    const id = String(work.id);
    const title = String(work.title ?? "");
    const hook = String(work.subtitle_hook ?? "");
    const storedBody = searchBodyText(String(work.content_html ?? ""));
    const bundled = manifestById.get(id)?.plainText ?? "";
    const bodyCandidates = new Set(
      [storedBody, searchBodyText(bundled)].filter((candidate) => candidate.length > 0),
    );
    if (bodyCandidates.size === 0) bodyCandidates.add("");
    const titleOnly = buildSegmentedColumns(title);
    const titleWithHook = buildSegmentedColumns(`${title} ${hook}`);
    const documents = await client.execute({
      sql: `SELECT rowid
              FROM search_documents
             WHERE entity_id = ? AND doc_type = 'work'
               AND is_spoiler_zone = 0 AND COALESCE(related_work_id, '') = ''`,
      args: [id],
    });
    if (documents.rows.length !== 1) {
      violations.push(`${id}:document_count:${documents.rows.length}`);
      continue;
    }
    const document = documents.rows[0];
    if (document === undefined) continue;
    const fts = await client.execute({
      sql: `SELECT title_seg_tokens, title_bigram_tokens,
                   body_seg_tokens, body_bigram_tokens
              FROM search_documents_fts
             WHERE rowid = ?`,
      args: [Number(document.rowid)],
    });
    const row = fts.rows[0];
    if (row === undefined) {
      violations.push(`${id}:missing_fts`);
      continue;
    }
    const titleMatches =
      (String(row.title_seg_tokens) === titleOnly.segTokens &&
        String(row.title_bigram_tokens) === titleOnly.bigramTokens) ||
      (String(row.title_seg_tokens) === titleWithHook.segTokens &&
        String(row.title_bigram_tokens) === titleWithHook.bigramTokens);
    if (!titleMatches) violations.push(`${id}:title_encoding`);
    const bodyMatches = [...bodyCandidates].some((body) => {
      const expected = buildSegmentedColumns(body);
      return (
        String(row.body_seg_tokens) === expected.segTokens &&
        String(row.body_bigram_tokens) === expected.bigramTokens
      );
    });
    if (!bodyMatches) violations.push(`${id}:body_encoding`);
  }
  return {
    name: "search_encoding_canonical",
    ok: violations.length === 0,
    detail:
      violations.length === 0
        ? `${works.rows.length} works use canonical title/body segmentation and sentence sentinels`
        : violations.slice(0, 16).join(", "),
  };
}

interface ProjectionRow {
  readonly rowid: number;
  readonly entity_id: string;
  readonly related_work_id: string | null;
  readonly visibility_scope: string;
  readonly is_spoiler_zone: number;
  readonly plain_excerpt_text: string;
  readonly body: string | null;
  readonly title: string;
  readonly title_alt: string | null;
  readonly related_expected: string | null;
  readonly visibility: string | null;
  readonly has_spoiler_warning: number | null;
  readonly deleted_at: string | null;
  readonly book_status: string | null;
}

const PROJECTION_QUERIES: readonly string[] = [
  `SELECT sd.rowid, sd.entity_id, sd.related_work_id, sd.visibility_scope, sd.is_spoiler_zone,
          sd.plain_excerpt_text,
          CASE WHEN w.visibility = 'submitted_sealed' THEN '' ELSE w.content_html END AS body,
          CASE WHEN w.visibility = 'submitted_sealed'
               THEN ${STAGE_ALIAS_SQL}
               ELSE (w.title || ' ' || COALESCE(w.subtitle_hook, '')) END AS title,
          CASE WHEN w.visibility = 'submitted_sealed' THEN NULL ELSE w.title END AS title_alt,
          NULL AS related_expected,
          CASE WHEN w.visibility = 'submitted_sealed' THEN 'public' ELSE w.visibility END AS visibility,
          NULL AS has_spoiler_warning, NULL AS deleted_at, NULL AS book_status
     FROM search_documents sd JOIN works w ON w.id = sd.entity_id
    WHERE sd.doc_type = 'work'`,
  `SELECT sd.rowid, sd.entity_id, sd.related_work_id, sd.visibility_scope, sd.is_spoiler_zone,
          sd.plain_excerpt_text, r.body_markdown AS body,
          CASE WHEN w.visibility = 'submitted_sealed'
               THEN ${STAGE_ALIAS_SQL}
               ELSE (COALESCE(w.title, '') || ' ' || COALESCE(r.judge_display_name, '')) END AS title,
          NULL AS title_alt,
          w.id AS related_expected,
          CASE WHEN w.visibility = 'submitted_sealed' THEN 'public' ELSE w.visibility END AS visibility,
          NULL AS has_spoiler_warning, r.deleted_at, NULL AS book_status
     FROM search_documents sd
     JOIN reviews r ON r.id = sd.entity_id
     LEFT JOIN event_submissions s ON s.id = r.submission_id
     LEFT JOIN works w ON w.id = s.work_id
    WHERE sd.doc_type = 'review'`,
  `SELECT sd.rowid, sd.entity_id, sd.related_work_id, sd.visibility_scope, sd.is_spoiler_zone,
          sd.plain_excerpt_text,
          CASE WHEN w.visibility = 'submitted_sealed' THEN '' ELSE c.content_html END AS body,
          CASE WHEN w.visibility = 'submitted_sealed'
               THEN ${STAGE_ALIAS_SQL}
               ELSE (w.title || ' ' || c.title) END AS title,
          NULL AS title_alt,
          w.id AS related_expected,
          CASE WHEN w.visibility = 'submitted_sealed' THEN 'public' ELSE c.visibility END AS visibility,
          NULL AS has_spoiler_warning, NULL AS deleted_at, NULL AS book_status
     FROM search_documents sd
     JOIN work_chapters c ON c.id = sd.entity_id
     JOIN works w ON w.id = c.work_id
    WHERE sd.doc_type = 'work_chapter'`,
  `SELECT sd.rowid, sd.entity_id, sd.related_work_id, sd.visibility_scope, sd.is_spoiler_zone,
          sd.plain_excerpt_text, e.content_html AS body,
          (COALESCE(b.title, '') || ' ' || COALESCE(e.title, '')) AS title,
          NULL AS title_alt,
          NULL AS related_expected, e.visibility, e.has_spoiler_warning,
          NULL AS deleted_at, b.status AS book_status
     FROM search_documents sd
     JOIN reading_essays e ON e.id = sd.entity_id
     LEFT JOIN reading_books b ON b.id = e.book_id
    WHERE sd.doc_type = 'essay'`,
  `SELECT sd.rowid, sd.entity_id, sd.related_work_id, sd.visibility_scope, sd.is_spoiler_zone,
          sd.plain_excerpt_text, c.sanitized_html AS body,
          (COALESCE(b.title, '') || ' ' || COALESCE(c.title, '')) AS title,
          NULL AS title_alt,
          NULL AS related_expected, 'members_only' AS visibility, NULL AS has_spoiler_warning,
          NULL AS deleted_at, b.status AS book_status
     FROM search_documents sd
     JOIN reading_chapters c ON c.id = sd.entity_id
     LEFT JOIN reading_books b ON b.id = c.book_id
    WHERE sd.doc_type = 'book_chapter'`,
  `SELECT sd.rowid, sd.entity_id, sd.related_work_id, sd.visibility_scope, sd.is_spoiler_zone,
          sd.plain_excerpt_text, p.body_markdown AS body,
          COALESCE(p.title, '') AS title, NULL AS title_alt, NULL AS related_expected, p.visibility,
          NULL AS has_spoiler_warning, p.deleted_at, NULL AS book_status
     FROM search_documents sd
     JOIN salon_posts p ON p.id = sd.entity_id
    WHERE sd.doc_type = 'salon'`,
];

/**
 * R7 — the projection must be exactly the canonical shape for every doc type, not
 * just works: same excerpt policy, same scope vocabulary, same `_s_`-segmented body.
 * A type with no documents is not a failure here (the importer writes works and
 * reviews; essays/chapters/salon arrive at runtime), but any document that does
 * exist is verified, and residual documents for deleted/taken-down entities fail.
 */
async function checkSearchProjection(
  client: LibsqlClient,
  manifest: BundleManifest,
): Promise<Check> {
  const manifestWorkPlainText = new Map(
    manifest.works.map((work) => [work.id, work.plainText ?? ""]),
  );
  const violations: string[] = [];
  let docs = 0;
  for (const [queryIndex, sql] of PROJECTION_QUERIES.entries()) {
    const result = await client.execute(sql);
    docs += result.rows.length;
    for (const raw of result.rows) {
      const row = raw as unknown as ProjectionRow;
      const label = `${String(row.entity_id).slice(0, 12)}:${String(row.rowid)}`;
      if ((row.deleted_at ?? null) !== null && row.deleted_at !== "") {
        violations.push(`${label}:residual_deleted`);
        continue;
      }
      if (row.book_status === "taken_down") {
        violations.push(`${label}:residual_taken_down`);
        continue;
      }
      if (row.visibility_scope !== "public" && row.visibility_scope !== "members_only") {
        violations.push(`${label}:scope_${row.visibility_scope}`);
      }
      const expectedScope =
        row.visibility === "published" || row.visibility === "public"
          ? "public"
          : row.visibility === "members_only"
            ? "members_only"
            : null;
      if (expectedScope !== null && row.visibility_scope !== expectedScope) {
        violations.push(`${label}:scope_mismatch`);
      }
      if (String(row.related_work_id ?? "") !== String(row.related_expected ?? "")) {
        violations.push(`${label}:related_mismatch`);
      }
      const fts = await client.execute({
        sql: `SELECT title_seg_tokens, title_bigram_tokens, body_seg_tokens, body_bigram_tokens
                FROM search_documents_fts WHERE rowid = ?`,
        args: [row.rowid],
      });
      const ftsRow = fts.rows[0];
      if (ftsRow === undefined) {
        violations.push(`${label}:missing_fts`);
        continue;
      }
      // Legacy works may carry the title-only shape; the combined title + hook shape is
      // the canonical one. Both are accepted, exactly like `search_encoding_canonical`.
      const titleCandidates = [String(row.title ?? "").trim()];
      if (row.title_alt !== null && row.title_alt !== undefined) {
        titleCandidates.push(String(row.title_alt).trim());
      }
      const titleMatches = titleCandidates.some((candidate) => {
        const columns = buildSegmentedColumns(candidate);
        return (
          String(ftsRow["title_seg_tokens"]) === columns.segTokens &&
          String(ftsRow["title_bigram_tokens"]) === columns.bigramTokens
        );
      });
      if (!titleMatches) violations.push(`${label}:title_encoding`);
      const rawBodyText = searchBodyText(String(row.body ?? ""));
      const bundledFallback =
        queryIndex === 0 && rawBodyText.length === 0 && row.visibility !== "submitted_sealed"
          ? searchBodyText(manifestWorkPlainText.get(String(row.entity_id)) ?? "")
          : "";
      const expectedBody = rawBodyText.length > 0 ? rawBodyText : bundledFallback;
      // An empty expected body is a real assertion for sealed works and reviews
      // without markdown: their FTS body columns and excerpt must be empty too.
      const bodyColumns = buildSegmentedColumns(expectedBody);
      if (
        String(ftsRow["body_seg_tokens"]) !== bodyColumns.segTokens ||
        String(ftsRow["body_bigram_tokens"]) !== bodyColumns.bigramTokens
      ) {
        violations.push(`${label}:body_encoding`);
      }
      const expectedExcerpt = buildSearchExcerpt(expectedBody);
      if (String(row.plain_excerpt_text) !== expectedExcerpt) {
        violations.push(`${label}:excerpt`);
      }
      const expectedSpoiler = row.has_spoiler_warning === 1 ? 1 : 0;
      if (Number(row.is_spoiler_zone) !== expectedSpoiler) {
        violations.push(`${label}:spoiler_zone`);
      }
    }
  }
  const ftsOrphans = await countWhere(
    client,
    `SELECT COUNT(*) AS count FROM search_documents_fts f
      LEFT JOIN search_documents sd ON sd.rowid = f.rowid WHERE sd.rowid IS NULL`,
  );
  const docsWithoutFts = await countWhere(
    client,
    `SELECT COUNT(*) AS count FROM search_documents sd
      LEFT JOIN search_documents_fts f ON f.rowid = sd.rowid WHERE f.rowid IS NULL`,
  );
  const loreDocs = await countWhere(
    client,
    "SELECT COUNT(*) AS count FROM search_documents WHERE doc_type = 'lore'",
  );
  const ok = violations.length === 0 && ftsOrphans === 0 && docsWithoutFts === 0 && loreDocs === 0;
  return {
    name: "search_projection_canonical",
    ok,
    detail: ok
      ? `${docs} documents across all doc types use the canonical excerpt/scope/segmentation; 0 fts orphans`
      : `docs=${docs} violations=${violations.slice(0, 16).join(",")} fts_orphans=${ftsOrphans} docs_without_fts=${docsWithoutFts} lore_docs=${loreDocs}`,
  };
}

async function checkDormantTables(client: LibsqlClient): Promise<Check> {
  const tables = [
    "lore_universes",
    "lore_entries",
    "lore_revisions",
    "work_lore_links",
    "event_participations",
    "rule_snapshots",
    "event_match_groups",
    "event_match_votes",
  ] as const;
  const counts: string[] = [];
  let ok = true;
  for (const table of tables) {
    const exists = await countWhere(
      client,
      "SELECT COUNT(*) AS count FROM sqlite_master WHERE type = 'table' AND name = ?",
      [table],
    );
    if (exists === 0) {
      ok = false;
      counts.push(`${table}=missing`);
      continue;
    }
    const count = await countWhere(client, `SELECT COUNT(*) AS count FROM ${table}`);
    if (count !== 0) ok = false;
    counts.push(`${table}=${count}`);
  }
  return { name: "dormant_tables_untouched", ok, detail: counts.join(", ") };
}

export async function runVerifyMigration(deps: VerifyDeps): Promise<VerifyMigrationResult> {
  const manifest = await readBundleManifest(deps.bundleDir);
  const checks: Check[] = [];
  checks.push(await checkBundlePiiReport(manifest));
  checks.push(await checkManifestRows(deps.client, manifest));
  checks.push(await checkForeignKeys(deps.client));
  checks.push(await checkWorksInvariants(deps.client, manifest));
  checks.push(await checkWorkContentQuality(deps.client, manifest));
  checks.push(await checkAuthorshipInvariants(deps.client, manifest));
  checks.push(await checkTenthEditionTrack(deps.client, manifest));
  checks.push(await checkEventRoundMapping(deps.client, manifest));
  checks.push(await checkWordFrequencySkipped(deps.client, manifest));
  checks.push(await checkReviewInvariants(deps.client, manifest));
  checks.push(await checkReviewSubmissionMapping(deps.client, manifest));
  checks.push(await checkReviewIdentityLinks(deps.client, manifest));
  checks.push(await checkMedia(deps, manifest));
  checks.push(await checkMediaExpectedSet(deps.client, manifest));
  checks.push(await checkMediaHtmlReferences(deps.client, manifest));
  checks.push(await scanPiiInDatabase(deps.client));
  checks.push(await checkLiteraryClock(deps.client, manifest));
  checks.push(await checkSlugUniqueness(deps.client));
  checks.push(await checkSearchIndex(deps.client, manifest));
  checks.push(await checkSearchEncoding(deps.client, manifest));
  checks.push(await checkSearchProjection(deps.client, manifest));
  checks.push(await checkDormantTables(deps.client));
  return { ok: checks.every((check) => check.ok), checks };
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
  const bundleDir = readArg("bundle") ?? DEFAULT_BUNDLE_DIR;
  // Fail fast with a readable error before opening the database.
  await readBundleManifest(bundleDir);
  const { client } = await getDatabase();
  const result = await runVerifyMigration({
    client,
    storage: getStorageProvider(),
    bundleDir,
  });
  console.log(JSON.stringify(result, null, 2));
  if (!result.ok) process.exitCode = 1;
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
