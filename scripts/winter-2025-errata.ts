/**
 * Hardened, transactional, idempotent errata script for 第8届破晓 · 交换写作 (`legacy-8-winter-2025`):
 * - Splits single `活动文集` track into `原文` (17) and `交换稿` (17)
 * - Imports the 4 missing exchange drafts (`列车到站`, `南方`, `爆炸吧学园！绝望高中生的触底反击！`, `旧日重现`)
 * - Moves ONLY the verified misattached exchange reviews (matching Excel exchange batch & `reviewer_user_id IS NULL`)
 *   from their originals back to the matching exchange drafts (never touching live user-submitted reviews!)
 * - Inserts any missing reviews from `2025 冬活！.xlsx` (incl. row 10 《墙》 × 4 reviews) with per-work dedup + `redactPii`
 * - Keeps all existing claimed `work_authors` untouched (including already-claimed works like `新城`)
 * - Binds `列车到站` specifically to user `fact1647293065`'s `达拉然` pen name when unclaimed
 * - Appends schema-compliant `{ key, at, reason, changesSummary }` entry to `errata_log_json` and bumps `events.version`
 * - Rebuilds FTS5 search documents for BOTH newly created/flagged works AND all moved/inserted reviews
 *
 * Usage:
 *   node --import ./scripts/ts-run.mjs scripts/winter-2025-errata.ts --db file:.local-data/local.db
 *   node --import ./scripts/ts-run.mjs scripts/winter-2025-errata.ts --db file:.local-data/local.db --apply
 */
import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { createRequire } from "node:module";
import { convertDocx } from "../tools/legacy-migration/src/convert/docx.ts";
import { redactPii } from "../tools/legacy-migration/src/pii.ts";
import {
  rebuildReviewSearchDocument,
  rebuildWorkSearchDocument,
} from "../apps/web/src/server/search/documents.ts";

const reqWeb = createRequire(path.resolve("apps/web/package.json"));
const reqDb = createRequire(path.resolve("packages/db/package.json"));
const ExcelJS = reqWeb("exceljs") as {
  Workbook: new () => {
    xlsx: { readFile: (p: string) => Promise<void> };
    getWorksheet: (name: string) =>
      | {
          columnCount: number;
          rowCount: number;
          getRow: (r: number) => { getCell: (c: number) => { value: unknown } };
        }
      | undefined;
  };
};
const { createClient } = reqDb("@libsql/client") as typeof import("@libsql/client");

const EVENT_SLUG = "legacy-8-winter-2025";
const TRACK_ORIGINALS_SLUG = "legacy-8-winter-2025-originals";
const TRACK_EXCHANGE_SLUG = "legacy-8-winter-2025-exchange";
const BASE_DIR = "E:/Tzimtzum/通向无地/破晓相关/8.第八届破晓/2025冬活-交换写作";
const EXCHANGE_DIR = path.join(BASE_DIR, "2025冬活交换稿");
const XLSX_PATH = path.join(BASE_DIR, "2025 冬活！.xlsx");

const ORIGINALS_TITLES = new Set([
  "一个点子",
  "上海双年展",
  "似乎这一次能够更接近于成熟的文字罢，但目前看来有些过于平淡了",
  "咖啡与siri",
  "墙",
  "女巫与机械花束",
  "救赎冰雪",
  "时与白洞的少女",
  "正解",
  "死灵之歌",
  "殴斗高校！绝望魔女与希望高中生的万圣惊魂夜",
  "沉溺灰烬之梦",
  "流浪的爱丽丝",
  "离昼",
  "红墙",
  "蓬莱玉枝的传说",
  "骑士",
]);

const EXCHANGE_TITLES = new Set([
  "B面也在唱歌",
  "just write",
  "列车到站",
  "南方",
  "去太阳系过新年",
  "哈瓦那之殇",
  "圆",
  "夹缝",
  "想见你想见你想见你",
  "我的少女百合骑士物语果然有问题",
  "新城",
  "旧日重现",
  "梅香一点自在墨",
  "梦境计算者",
  "爆炸吧学园！绝望高中生的触底反击！",
  "玻璃纸",
  "诡秘爱丽丝",
]);

const MISSING_DRAFTS = [
  {
    file: "列车到站(1).docx",
    title: "列车到站",
    slug: "legacy-8-winter-2025-train-arrives",
    bindUsername: "fact1647293065",
    bindAuthorDisplay: "达拉然",
    sortOrder: 631,
  },
  {
    file: "南方.docx",
    title: "南方",
    slug: "legacy-8-winter-2025-nanfang",
    bindUsername: null,
    bindAuthorDisplay: null,
    sortOrder: 632,
  },
  {
    file: "爆炸吧学园！绝望高中生的触底反击！.docx",
    title: "爆炸吧学园！绝望高中生的触底反击！",
    slug: "legacy-8-winter-2025-explode-academy",
    bindUsername: null,
    bindAuthorDisplay: null,
    sortOrder: 633,
  },
  {
    file: "旧日重现.docx",
    title: "旧日重现",
    slug: "legacy-8-winter-2025-old-days",
    bindUsername: null,
    bindAuthorDisplay: null,
    sortOrder: 634,
  },
] as const;

const MISATTACHED_MOVES = [
  {
    fromTitle: "似乎这一次能够更接近于成熟的文字罢，但目前看来有些过于平淡了",
    toTitle: "列车到站",
  },
  { fromTitle: "救赎冰雪", toTitle: "南方" },
  {
    fromTitle: "殴斗高校！绝望魔女与希望高中生的万圣惊魂夜",
    toTitle: "爆炸吧学园！绝望高中生的触底反击！",
  },
] as const;

const ERRATA_KEY = "winter-2025-errata-2026-12-19";
const ERRATA_REASON = "第 8 届破晓 · 交换写作补遗";
const ERRATA_SUMMARY =
  "拆分「原文（17 篇）/ 交换稿（17 篇）」双赛道；补入《列车到站》《南方》《爆炸吧学园！绝望高中生的触底反击！》《旧日重现》4 篇交换稿；将 19 条错挂于原文下的交换稿评议迁回对应交换稿，并补齐《墙》遗漏的 4 条原文评议；《列车到站》归属至达拉然，其余作品保留既有认领与历史占位。";

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function markdownToSimpleHtml(md: string): string {
  const normalized = md.replace(/\r\n?/g, "\n").trim();
  if (!normalized) return "";
  return normalized
    .split(/\n{2,}/)
    .map((block) => `<p>${escapeHtml(block).replaceAll("\n", "<br />")}</p>`)
    .join("");
}

function cellText(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "object") {
    const obj = v as { richText?: Array<{ text?: string }>; text?: unknown; result?: unknown };
    if (Array.isArray(obj.richText)) return obj.richText.map((x) => x.text ?? "").join("");
    return String(obj.text ?? obj.result ?? "");
  }
  return String(v);
}

function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function normBody(value: string): string {
  return value.replace(/\s+/g, "");
}

function normalizeTitleAlias(title: string): string {
  return title === "我的少女百合骑士物语果然有问题！" ? "我的少女百合骑士物语果然有问题" : title;
}

function parseArg(flag: string): string | null {
  const idx = process.argv.indexOf(flag);
  return idx >= 0 && idx + 1 < process.argv.length ? (process.argv[idx + 1] ?? null) : null;
}

interface ParsedExcelReview {
  readonly rowIndex: number;
  readonly targetTitle: string;
  readonly judge: string;
  readonly rawBody: string;
  readonly sanitizedBody: string;
  readonly normRaw: string;
  readonly normSanitized: string;
}

async function preloadSources(): Promise<{
  readonly docxBySlug: ReadonlyMap<
    string,
    { html: string; wordCount: number; inlineCount: number }
  >;
  readonly excelReviews: readonly ParsedExcelReview[];
}> {
  const docxBySlug = new Map<string, { html: string; wordCount: number; inlineCount: number }>();
  for (const draft of MISSING_DRAFTS) {
    const filePath = path.join(EXCHANGE_DIR, draft.file);
    const buf = await readFile(filePath);
    const converted = await convertDocx(buf, {
      sourceId: draft.slug,
      fallbackTitle: draft.title,
    });
    docxBySlug.set(draft.slug, {
      html: converted.html,
      wordCount: converted.wordCount,
      inlineCount: (converted.inlineImages ?? []).length,
    });
  }

  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(XLSX_PATH);
  const ws = wb.getWorksheet("冬日活动评议表");
  if (!ws) {
    throw new Error(`Worksheet "冬日活动评议表" not found in ${XLSX_PATH}`);
  }
  const excelReviews: ParsedExcelReview[] = [];
  for (let r = 2; r <= ws.rowCount; r += 1) {
    const workTitle = cellText(ws.getRow(r).getCell(1).value).trim();
    const origTitle = cellText(ws.getRow(r).getCell(2).value).trim();
    const targetTitle = normalizeTitleAlias(workTitle || origTitle);
    if (!targetTitle) continue;
    for (let c = 3; c <= ws.columnCount; c += 1) {
      const judge = cellText(ws.getRow(1).getCell(c).value).trim();
      const rawBody = cellText(ws.getRow(r).getCell(c).value).trim();
      if (!judge || !rawBody) continue;
      const redacted = redactPii(rawBody, `winter-2025:r${r}:c${c}`).text.trim();
      excelReviews.push({
        rowIndex: r,
        targetTitle,
        judge,
        rawBody,
        sanitizedBody: redacted || rawBody,
        normRaw: normBody(rawBody),
        normSanitized: normBody(redacted || rawBody),
      });
    }
  }
  return { docxBySlug, excelReviews };
}

async function main() {
  const apply = process.argv.includes("--apply");
  const dbUrl = parseArg("--db") ?? process.env["DATABASE_URL"];
  const authToken = parseArg("--token") ?? process.env["DATABASE_AUTH_TOKEN"];
  if (!dbUrl) {
    throw new Error("Missing --db <url> or DATABASE_URL");
  }

  // Pre-read & parse all local files before opening any DB write transaction.
  const { docxBySlug, excelReviews } = await preloadSources();
  const excelNormsByTitle = new Map<string, Set<string>>();
  for (const rev of excelReviews) {
    let set = excelNormsByTitle.get(rev.targetTitle);
    if (!set) {
      set = new Set<string>();
      excelNormsByTitle.set(rev.targetTitle, set);
    }
    set.add(rev.normRaw);
    set.add(rev.normSanitized);
  }

  const client = authToken ? createClient({ url: dbUrl, authToken }) : createClient({ url: dbUrl });
  const nowIso = new Date().toISOString();
  const worksToReindex = new Set<string>();
  const reviewsToReindex = new Set<string>();

  try {
    const runPlan = async (
      exec: Pick<typeof client, "execute">,
      doWrite: boolean,
    ): Promise<void> => {
      const evRow = (
        await exec.execute({
          sql: "SELECT id, title, status, version, errata_log_json FROM events WHERE slug = ? LIMIT 1",
          args: [EVENT_SLUG],
        })
      ).rows[0];
      if (!evRow) throw new Error(`Event ${EVENT_SLUG} not found`);
      const eventId = String(evRow["id"]);
      console.log(
        `[errata] Mode=${doWrite ? "APPLY" : "DRY-RUN"} Event=${EVENT_SLUG} (${eventId}) Status=${String(evRow["status"])}`,
      );

      // 1. Ensure 原文 / 交换稿 tracks
      const existingTracks = (
        await exec.execute({
          sql: "SELECT id, slug, name, track_variant, sort_order FROM event_tracks WHERE event_id = ? ORDER BY sort_order",
          args: [eventId],
        })
      ).rows;
      let origTrackId = existingTracks.find((t) => t["slug"] === TRACK_ORIGINALS_SLUG)?.["id"] as
        string | undefined;
      let exchTrackId = existingTracks.find((t) => t["slug"] === TRACK_EXCHANGE_SLUG)?.["id"] as
        string | undefined;

      if (!origTrackId) {
        origTrackId = `trk-${sha256Hex(`${eventId}:originals`).slice(0, 22)}`;
        console.log(`[track] Create 原文 (${TRACK_ORIGINALS_SLUG}) -> ${origTrackId}`);
        if (doWrite) {
          await exec.execute({
            sql: `INSERT INTO event_tracks (id, event_id, slug, name, track_variant, is_out_of_comp_bucket, is_tea_room, sort_order)
                  VALUES (?, ?, ?, '原文', 'special', 0, 0, 1)`,
            args: [origTrackId, eventId, TRACK_ORIGINALS_SLUG],
          });
        }
      }
      if (!exchTrackId) {
        exchTrackId = `trk-${sha256Hex(`${eventId}:exchange`).slice(0, 22)}`;
        console.log(`[track] Create 交换稿 (${TRACK_EXCHANGE_SLUG}) -> ${exchTrackId}`);
        if (doWrite) {
          await exec.execute({
            sql: `INSERT INTO event_tracks (id, event_id, slug, name, track_variant, is_out_of_comp_bucket, is_tea_room, sort_order)
                  VALUES (?, ?, ?, '交换稿', 'special', 0, 0, 2)`,
            args: [exchTrackId, eventId, TRACK_EXCHANGE_SLUG],
          });
        }
      }

      // 2. Load current submissions & works
      const currentSubs = (
        await exec.execute({
          sql: `SELECT s.id AS sub_id, s.track_id, s.work_id, w.slug, w.title, w.initial_published_at, w.needs_search_reindex
                  FROM event_submissions s JOIN works w ON w.id = s.work_id
                 WHERE s.event_id = ?`,
          args: [eventId],
        })
      ).rows.map((r) => ({
        subId: String(r["sub_id"]),
        trackId: String(r["track_id"]),
        workId: String(r["work_id"]),
        slug: String(r["slug"]),
        title: String(r["title"]),
        publishedAt: String(r["initial_published_at"] ?? "2024-01-01T00:00:00.000Z"),
        needsReindex: Number(r["needs_search_reindex"] ?? 0) === 1,
      }));
      for (const s of currentSubs) {
        if (s.needsReindex) worksToReindex.add(s.workId);
      }

      const byTitle = new Map(currentSubs.map((s) => [s.title, s]));
      const basePublishedAt = currentSubs[0]?.publishedAt ?? "2024-01-01T00:00:00.000Z";

      // 3. Import missing exchange drafts (and safely bind 列车到站 -> fact1647293065 达拉然 if still unclaimed)
      for (const draft of MISSING_DRAFTS) {
        let sub = byTitle.get(draft.title);
        if (!sub) {
          const parsedDoc = docxBySlug.get(draft.slug)!;
          const workId = `w8w-${sha256Hex(draft.slug).slice(0, 22)}`;
          const subId = `s8w-${sha256Hex(`${eventId}:${draft.slug}`).slice(0, 22)}`;

          let authorId: string | null = null;
          let authorDesc = "佚名 (可认领)";
          if (draft.bindUsername) {
            const uRes = await exec.execute({
              sql: `SELECT a.id, a.slug, a.display_name
                      FROM users u JOIN authors a ON a.claimed_by_user_id = u.id
                     WHERE u.username = ?
                     ORDER BY CASE WHEN a.display_name = ? THEN 0 ELSE 1 END, a.created_at ASC
                     LIMIT 1`,
              args: [draft.bindUsername, draft.bindAuthorDisplay ?? ""],
            });
            const aRow = uRes.rows[0];
            if (aRow) {
              const matchedName = String(aRow["display_name"]);
              if (draft.bindAuthorDisplay && matchedName !== draft.bindAuthorDisplay) {
                console.log(
                  `[warn] User ${draft.bindUsername} has no pen "${draft.bindAuthorDisplay}"; falling back to "${matchedName}"`,
                );
              }
              authorId = String(aRow["id"]);
              authorDesc = `${matchedName} (${String(aRow["slug"])}) [user=${draft.bindUsername}]`;
            } else {
              console.log(
                `[warn] User ${draft.bindUsername} not found in this DB; ${draft.title} will temporarily use 佚名 placeholder`,
              );
            }
          }

          console.log(
            `[work] Import ${draft.title} | slug=${draft.slug} | words=${parsedDoc.wordCount} | html=${parsedDoc.html.length} | author=${authorDesc}`,
          );
          if (parsedDoc.inlineCount > 0) {
            console.log(`  [info] ${draft.file} contains ${parsedDoc.inlineCount} inline image(s)`);
          }

          if (doWrite) {
            if (!authorId) {
              authorId = `a8w-${sha256Hex(draft.slug).slice(0, 22)}`;
              await exec.execute({
                sql: `INSERT OR IGNORE INTO authors
                        (id, slug, display_name, bio_markdown, claimed_by_user_id, is_claimable,
                         link_visibility, allow_robots_index, askbox_enabled, askbox_allow_anonymous,
                         inbox_rss_token_hash, created_at)
                      VALUES (?, ?, '佚名', '', NULL, 1, 'public_grouped', 0, 0, 0, NULL, ?)`,
                args: [authorId, `legacy-a-${sha256Hex(draft.slug).slice(0, 8)}`, nowIso],
              });
            }
            const existingWork = await exec.execute({
              sql: "SELECT id FROM works WHERE slug = ? LIMIT 1",
              args: [draft.slug],
            });
            const resolvedWorkId = existingWork.rows[0]
              ? String(existingWork.rows[0]["id"])
              : workId;
            if (existingWork.rows.length === 0) {
              await exec.execute({
                sql: `INSERT INTO works
                        (id, slug, title, subtitle_hook, structure_mode, toc_json, content_html, content_doc_json,
                         sidenotes_json, word_count, layout_preset, typography_config_json, raw_custom_css,
                         compiled_scoped_css, color_scheme_policy, bgm_meta_json, attachment_keys_json,
                         lore_universe_id, visibility, allow_robots_index, needs_search_reindex, version,
                         initial_published_at, content_updated_at, created_at, motif_tag, folio_listed, folio_status)
                      VALUES (?, ?, ?, '', 'single', '[]', ?, NULL, '[]', ?, 'classic_book', '{}', '', '',
                              'follow_site', NULL, '[]', NULL, 'published', 0, 1, 1, ?, ?, ?, '', 0, 'completed')`,
                args: [
                  resolvedWorkId,
                  draft.slug,
                  draft.title,
                  parsedDoc.html,
                  parsedDoc.wordCount,
                  basePublishedAt,
                  basePublishedAt,
                  nowIso,
                ],
              });
            }
            await exec.execute({
              sql: `INSERT OR IGNORE INTO work_authors
                      (id, work_id, author_id, sort_order, role, coauthor_postscript_md, stage_alias_code, is_revealed)
                    VALUES (?, ?, ?, 0, 'owner', '', NULL, 1)`,
              args: [
                `wa8-${sha256Hex(`${resolvedWorkId}:${authorId}`).slice(0, 22)}`,
                resolvedWorkId,
                authorId,
              ],
            });
            await exec.execute({
              sql: `INSERT OR IGNORE INTO event_submissions
                      (id, event_id, track_id, match_group_id, work_id, initial_submitted_at,
                       advancement_status, selected_keywords_json, sort_order, status_history_json)
                    VALUES (?, ?, ?, NULL, ?, ?, 'none', '[]', ?, '[]')`,
              args: [subId, eventId, exchTrackId, resolvedWorkId, basePublishedAt, draft.sortOrder],
            });
            worksToReindex.add(resolvedWorkId);
          }

          sub = {
            subId,
            trackId: exchTrackId,
            workId,
            slug: draft.slug,
            title: draft.title,
            publishedAt: basePublishedAt,
            needsReindex: true,
          };
          byTitle.set(draft.title, sub);
        } else if (draft.bindUsername) {
          // Only rebind when current owner is STILL unclaimed placeholder (`claimed_by_user_id IS NULL AND is_claimable = 1`).
          const uRes = await exec.execute({
            sql: `SELECT a.id, a.slug, a.display_name
                    FROM users u JOIN authors a ON a.claimed_by_user_id = u.id
                   WHERE u.username = ?
                   ORDER BY CASE WHEN a.display_name = ? THEN 0 ELSE 1 END, a.created_at ASC
                   LIMIT 1`,
            args: [draft.bindUsername, draft.bindAuthorDisplay ?? ""],
          });
          const aRow = uRes.rows[0];
          if (aRow) {
            const targetAuthorId = String(aRow["id"]);
            const curOwner = (
              await exec.execute({
                sql: `SELECT wa.id AS credit_id, a.id AS author_id, a.display_name, a.claimed_by_user_id, a.is_claimable
                        FROM work_authors wa JOIN authors a ON a.id = wa.author_id
                       WHERE wa.work_id = ? AND wa.role = 'owner'
                       LIMIT 1`,
                args: [sub.workId],
              })
            ).rows[0];
            const alreadyCredited = (
              await exec.execute({
                sql: "SELECT 1 FROM work_authors WHERE work_id = ? AND author_id = ? LIMIT 1",
                args: [sub.workId, targetAuthorId],
              })
            ).rows.length;
            if (
              curOwner &&
              curOwner["claimed_by_user_id"] === null &&
              Number(curOwner["is_claimable"] ?? 0) === 1 &&
              alreadyCredited === 0
            ) {
              console.log(
                `[author] Rebind unclaimed ${draft.title}: ${String(curOwner["display_name"])} -> ${String(aRow["display_name"])}`,
              );
              if (doWrite) {
                await exec.execute({
                  sql: "UPDATE work_authors SET author_id = ?, is_revealed = 1 WHERE id = ?",
                  args: [targetAuthorId, String(curOwner["credit_id"])],
                });
                await exec.execute({
                  sql: "UPDATE works SET needs_search_reindex = 1 WHERE id = ?",
                  args: [sub.workId],
                });
                worksToReindex.add(sub.workId);
              }
            }
          }
        }
      }

      // 4. Move ONLY verified misattached exchange reviews (matching Excel exchange batch & `reviewer_user_id IS NULL`)
      for (const move of MISATTACHED_MOVES) {
        const fromSub = byTitle.get(move.fromTitle);
        const toSub = byTitle.get(move.toTitle);
        if (!fromSub || !toSub) {
          console.log(
            `[warn] Cannot move reviews ${move.fromTitle} -> ${move.toTitle} (missing sub)`,
          );
          continue;
        }
        const expectedNorms = excelNormsByTitle.get(move.toTitle) ?? new Set<string>();
        const existingOnDest = new Set(
          (
            await exec.execute({
              sql: "SELECT body_markdown FROM reviews WHERE submission_id = ? AND deleted_at IS NULL",
              args: [toSub.subId],
            })
          ).rows.map((r) => normBody(String(r["body_markdown"] ?? ""))),
        );
        const candidateRows = (
          await exec.execute({
            sql: `SELECT id, body_markdown, reviewer_user_id
                    FROM reviews
                   WHERE submission_id = ? AND deleted_at IS NULL AND reviewer_user_id IS NULL`,
            args: [fromSub.subId],
          })
        ).rows;
        const matchedIds: string[] = [];
        for (const rev of candidateRows) {
          const nb = normBody(String(rev["body_markdown"] ?? ""));
          if (expectedNorms.has(nb) && !existingOnDest.has(nb)) {
            matchedIds.push(String(rev["id"]));
          }
        }
        if (matchedIds.length > 0) {
          console.log(
            `[reviews] Move ${matchedIds.length} verified misattached review(s): 《${move.fromTitle}》 -> 《${move.toTitle}》`,
          );
          if (doWrite) {
            for (const revId of matchedIds) {
              await exec.execute({
                sql: "UPDATE reviews SET submission_id = ?, track_id = ? WHERE id = ?",
                args: [toSub.subId, exchTrackId, revId],
              });
              reviewsToReindex.add(revId);
            }
          }
        }
      }

      // 5. Reassign all 34 submissions & their reviews to 原文 / 交换稿 tracks
      let movedOrig = 0;
      let movedExch = 0;
      for (const sub of byTitle.values()) {
        const targetTrackId = ORIGINALS_TITLES.has(sub.title)
          ? origTrackId
          : EXCHANGE_TITLES.has(sub.title)
            ? exchTrackId
            : null;
        if (!targetTrackId) {
          console.log(`[warn] Unclassified submission: ${sub.title} (${sub.slug})`);
          continue;
        }
        if (sub.trackId !== targetTrackId) {
          if (targetTrackId === origTrackId) movedOrig += 1;
          else movedExch += 1;
          if (doWrite) {
            await exec.execute({
              sql: "UPDATE event_submissions SET track_id = ? WHERE id = ?",
              args: [targetTrackId, sub.subId],
            });
            await exec.execute({
              sql: "UPDATE reviews SET track_id = ? WHERE submission_id = ?",
              args: [targetTrackId, sub.subId],
            });
          }
        }
      }
      console.log(`[tracks] Reassign submissions -> 原文:+${movedOrig}, 交换稿:+${movedExch}`);

      // 6. Insert missing reviews from Excel (per-submission normBody + import_dedup_hash dedup, with redactPii)
      const existingRevKeys = new Set<string>();
      const existingDedupHashes = new Set<string>();
      const allRevs = (
        await exec.execute({
          sql: "SELECT submission_id, body_markdown, import_dedup_hash FROM reviews WHERE event_id = ? AND deleted_at IS NULL",
          args: [eventId],
        })
      ).rows;
      for (const r of allRevs) {
        const sid = String(r["submission_id"] ?? "");
        const nb = normBody(String(r["body_markdown"] ?? ""));
        existingRevKeys.add(`${sid}::${nb}`);
        if (typeof r["import_dedup_hash"] === "string" && r["import_dedup_hash"]) {
          existingDedupHashes.add(r["import_dedup_hash"]);
        }
      }

      let addedRevs = 0;
      for (const rev of excelReviews) {
        const sub = byTitle.get(rev.targetTitle);
        if (!sub) continue;
        const targetTrackId = ORIGINALS_TITLES.has(sub.title) ? origTrackId : exchTrackId;
        const dedupHash = sha256Hex(`${eventId}:${sub.subId}:${rev.judge}:${rev.normSanitized}`);
        if (
          existingRevKeys.has(`${sub.subId}::${rev.normRaw}`) ||
          existingRevKeys.has(`${sub.subId}::${rev.normSanitized}`) ||
          existingDedupHashes.has(dedupHash)
        ) {
          continue;
        }
        console.log(
          `[reviews] Add missing R${rev.rowIndex} -> 《${sub.title}》 by ${rev.judge.slice(0, 12)} (${rev.sanitizedBody.length}c)`,
        );
        addedRevs += 1;
        existingRevKeys.add(`${sub.subId}::${rev.normSanitized}`);
        existingDedupHashes.add(dedupHash);
        if (doWrite) {
          const newRevId = `rv8-${randomUUID().replaceAll("-", "").slice(0, 22)}`;
          await exec.execute({
            sql: `INSERT INTO reviews
                    (id, event_id, track_id, submission_id, judge_id, judge_display_name,
                     reviewer_user_id, body_markdown, body_html, pass_vote, import_dedup_hash,
                     version, deleted_at, updated_at, created_at, as_self, last_editor_id, edit_history_json)
                  VALUES (?, ?, ?, ?, NULL, ?, NULL, ?, ?, NULL, ?, 1, NULL, ?, ?, 0, NULL, '[]')`,
            args: [
              newRevId,
              eventId,
              targetTrackId,
              sub.subId,
              rev.judge,
              rev.sanitizedBody,
              markdownToSimpleHtml(rev.sanitizedBody),
              dedupHash,
              basePublishedAt,
              basePublishedAt,
            ],
          });
          reviewsToReindex.add(newRevId);
        }
      }
      console.log(`[reviews] Missing reviews to add: ${addedRevs}`);

      // 7. Delete empty legacy `活动文集` track if nothing references it
      for (const oldTrk of existingTracks) {
        const oldId = String(oldTrk["id"]);
        if (oldId === origTrackId || oldId === exchTrackId) continue;
        if (oldTrk["slug"] === "legacy-8-winter-2025-special") {
          if (doWrite) {
            const subLeft = Number(
              (
                await exec.execute({
                  sql: "SELECT COUNT(*) AS cnt FROM event_submissions WHERE track_id = ?",
                  args: [oldId],
                })
              ).rows[0]?.["cnt"] ?? 0,
            );
            const revLeft = Number(
              (
                await exec.execute({
                  sql: "SELECT COUNT(*) AS cnt FROM reviews WHERE track_id = ?",
                  args: [oldId],
                })
              ).rows[0]?.["cnt"] ?? 0,
            );
            if (subLeft === 0 && revLeft === 0) {
              await exec.execute({ sql: "DELETE FROM event_tracks WHERE id = ?", args: [oldId] });
              console.log(`[track] Deleted empty legacy track ${String(oldTrk["slug"])}`);
            }
          } else {
            console.log(`[track] Would delete empty legacy track ${String(oldTrk["slug"])}`);
          }
        }
      }

      // 8. Append / upgrade schema-compliant errata_log_json entry (`{ reason, changesSummary }`)
      let errataArr: Array<Record<string, unknown>> = [];
      try {
        const parsed = JSON.parse(String(evRow["errata_log_json"] ?? "[]"));
        if (Array.isArray(parsed)) errataArr = parsed as Array<Record<string, unknown>>;
      } catch {
        errataArr = [];
      }
      const existingIdx = errataArr.findIndex(
        (item) => item["key"] === ERRATA_KEY || item["reason"] === ERRATA_REASON,
      );
      const needsErrataWrite =
        existingIdx < 0 ||
        typeof errataArr[existingIdx]?.["reason"] !== "string" ||
        typeof errataArr[existingIdx]?.["changesSummary"] !== "string";
      if (needsErrataWrite) {
        const entry = {
          key: ERRATA_KEY,
          at: nowIso,
          reason: ERRATA_REASON,
          changesSummary: ERRATA_SUMMARY,
        };
        if (existingIdx >= 0) errataArr[existingIdx] = entry;
        else errataArr.push(entry);
        if (doWrite) {
          await exec.execute({
            sql: "UPDATE events SET errata_log_json = ?, version = version + 1 WHERE id = ?",
            args: [JSON.stringify(errataArr), eventId],
          });
        }
        console.log("[errata] Recorded schema-compliant errata_log_json entry");
      }
    };

    if (apply) {
      const tx = await client.transaction("write");
      try {
        await runPlan(tx, true);
        await tx.commit();
      } catch (error) {
        await tx.rollback();
        throw error;
      }

      // 9. Rebuild FTS5 search documents after commit (also catch any stale/unindexed reviews on this event)
      for (const workId of worksToReindex) {
        await rebuildWorkSearchDocument(client, workId, nowIso);
        await client.execute({
          sql: "UPDATE works SET needs_search_reindex = 0 WHERE id = ?",
          args: [workId],
        });
        console.log(`[search] Indexed work ${workId}`);
      }
      // Also find any reviews in this event missing from search_documents or with stale work link
      const evIdRow = (
        await client.execute({
          sql: "SELECT id FROM events WHERE slug = ? LIMIT 1",
          args: [EVENT_SLUG],
        })
      ).rows[0];
      if (evIdRow) {
        const missingOrStaleRevs = await client.execute({
          sql: `SELECT r.id
                  FROM reviews r
                  LEFT JOIN search_documents sd ON sd.doc_type = 'review' AND sd.entity_id = r.id
                  LEFT JOIN event_submissions es ON es.id = r.submission_id
                 WHERE r.event_id = ? AND r.deleted_at IS NULL
                   AND (sd.rowid IS NULL OR COALESCE(sd.related_work_id, '') <> COALESCE(es.work_id, ''))`,
          args: [String(evIdRow["id"])],
        });
        for (const r of missingOrStaleRevs.rows) {
          reviewsToReindex.add(String(r["id"]));
        }
      }
      for (const reviewId of reviewsToReindex) {
        await rebuildReviewSearchDocument(client, reviewId, nowIso);
      }
      if (reviewsToReindex.size > 0) {
        console.log(`[search] Indexed ${reviewsToReindex.size} review document(s)`);
      }
    } else {
      await runPlan(client, false);
    }

    console.log("[errata] Done.");
  } finally {
    client.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
