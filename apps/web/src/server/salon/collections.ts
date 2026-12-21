import { z } from "@powlshaw/contracts";
import type { LibsqlClient } from "../db/index.ts";
import { ALL_WORK_CREDITS_REVEALED_SQL } from "../works/credits.ts";
import { isPublicWorkSlug } from "../works/ids.ts";
import { parseSalonReferenceIds } from "./references.ts";

type Reader = Pick<LibsqlClient, "execute">;

export const PERSONAL_COLLECTION_TAG = "个人合集" as const;
export const CURATED_LIST_TAG = "清单" as const;
export const LEGACY_CURATED_LIST_TAGS = ["书单", "文章单"] as const;
export const ALL_CURATED_LIST_TAGS = [CURATED_LIST_TAG, ...LEGACY_CURATED_LIST_TAGS] as const;
const categories = [PERSONAL_COLLECTION_TAG, ...ALL_CURATED_LIST_TAGS] as const;

export const COLLECTION_NOTE_MAX_LENGTH = 200;

export const collectionSchema = z.object({
  kind: z.enum(categories),
  slugs: z
    .array(z.string().min(1).max(200))
    .min(1)
    .refine((items) => new Set(items).size === items.length),
  notes: z
    .record(z.string().min(1).max(200), z.string().max(COLLECTION_NOTE_MAX_LENGTH))
    .optional(),
});

export type Selection = z.infer<typeof collectionSchema>;

export function isPersonalCollection(value: unknown): boolean {
  return value === PERSONAL_COLLECTION_TAG;
}

export function isCuratedList(value: unknown): boolean {
  return (
    value === CURATED_LIST_TAG ||
    value === LEGACY_CURATED_LIST_TAGS[0] ||
    value === LEGACY_CURATED_LIST_TAGS[1]
  );
}

export function isCollection(value: unknown): boolean {
  return isPersonalCollection(value) || isCuratedList(value);
}

/** Normalizes legacy 「书单 / 文章单」 to unified 「清单」 for display. */
export function collectionKindLabel(value: unknown): string | null {
  if (isPersonalCollection(value)) return PERSONAL_COLLECTION_TAG;
  if (isCuratedList(value)) return CURATED_LIST_TAG;
  return null;
}

/** Recognizes empty or legacy placeholder intros (`body_markdown === prefix_tag`). */
export function isPlaceholderCollectionIntro(
  bodyMarkdown: string | null | undefined,
  prefixTag: unknown,
): boolean {
  if (!isCollection(prefixTag)) return false;
  const trimmed = (bodyMarkdown ?? "").trim();
  if (trimmed.length === 0) return true;
  if (trimmed === String(prefixTag)) return true;
  if (isCuratedList(prefixTag) && isCuratedList(trimmed)) return true;
  return false;
}

export function sanitizeCollectionNote(raw: unknown): string {
  if (typeof raw !== "string") return "";
  return raw
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/gu, "")
    .replace(/\r\n?/gu, "\n")
    .trim()
    .slice(0, COLLECTION_NOTE_MAX_LENGTH);
}

export function parseCollectionNotesJson(raw: string | null | undefined): Record<string, string> {
  if (typeof raw !== "string" || raw.trim().length === 0) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
    const out: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (!key || typeof value !== "string") continue;
      const cleaned = sanitizeCollectionNote(value);
      if (cleaned.length > 0) out[key] = cleaned;
    }
    return out;
  } catch {
    return {};
  }
}

const eligible =
  `w.visibility IN ('published','members_only')
 AND (?=0 OR (` +
  ALL_WORK_CREDITS_REVEALED_SQL +
  ` AND EXISTS(
 SELECT 1 FROM work_authors c JOIN authors a ON a.id=c.author_id
 WHERE c.work_id=w.id AND c.is_revealed=1 AND a.claimed_by_user_id=?)))`;

export interface CollectionOptionItem {
  readonly slug: string;
  readonly title: string;
  readonly byline: string;
  readonly members: boolean;
  readonly eventSlug: string | null;
  readonly eventTitle: string | null;
  readonly eventCategory: "powlshaw_main" | "special_event" | null;
}

// No private IDs, drafts, sealed credits or unpublished bylines enter the picker.
export async function collectionOptions(
  client: Reader,
  userId: string,
  personal: boolean,
): Promise<CollectionOptionItem[]> {
  const { rows } = await client.execute({
    sql:
      `SELECT w.slug, w.title, w.visibility,
 CASE WHEN ` +
      ALL_WORK_CREDITS_REVEALED_SQL +
      ` THEN
 (SELECT group_concat(a.display_name,'、') FROM work_authors c JOIN authors a ON a.id=c.author_id WHERE c.work_id=w.id AND c.is_revealed=1) END AS byline,
 (SELECT e.slug FROM event_submissions es JOIN events e ON e.id = es.event_id
   WHERE es.work_id = w.id AND es.advancement_status <> 'withdrawn' AND e.taken_down_at IS NULL
   ORDER BY e.edition_number DESC, e.created_at DESC, e.id DESC LIMIT 1) AS event_slug,
 (SELECT e.title FROM event_submissions es JOIN events e ON e.id = es.event_id
   WHERE es.work_id = w.id AND es.advancement_status <> 'withdrawn' AND e.taken_down_at IS NULL
   ORDER BY e.edition_number DESC, e.created_at DESC, e.id DESC LIMIT 1) AS event_title,
 (SELECT e.category FROM event_submissions es JOIN events e ON e.id = es.event_id
   WHERE es.work_id = w.id AND es.advancement_status <> 'withdrawn' AND e.taken_down_at IS NULL
   ORDER BY e.edition_number DESC, e.created_at DESC, e.id DESC LIMIT 1) AS event_category
 FROM works w WHERE ` +
      eligible +
      ` ORDER BY COALESCE(w.initial_published_at, w.created_at) DESC, w.id`,
    args: [Number(personal), userId],
  });
  return rows
    .filter((row) => isPublicWorkSlug(String(row["slug"])))
    .map((row) => {
      const rawCat = row["event_category"];
      const eventCategory =
        rawCat === "powlshaw_main" || rawCat === "special_event" ? rawCat : null;
      return {
        slug: String(row["slug"]),
        title: String(row["title"]),
        byline: String(row["byline"] ?? ""),
        members: row["visibility"] === "members_only",
        eventSlug:
          typeof row["event_slug"] === "string" && row["event_slug"] ? row["event_slug"] : null,
        eventTitle:
          typeof row["event_title"] === "string" && row["event_title"] ? row["event_title"] : null,
        eventCategory,
      };
    });
}

export interface ResolvedCollectionPayload {
  readonly referenceIdsJson: string;
  readonly collectionNotesJson: string;
}

export async function resolveSelectionWithNotes(
  client: Reader,
  userId: string,
  selection: Selection,
  publicPost: boolean,
): Promise<ResolvedCollectionPayload | null> {
  const { rows } = await client.execute({
    sql:
      `SELECT w.id, w.slug FROM json_each(?) j JOIN works w ON w.slug=j.value
 WHERE ` +
      eligible +
      ` AND (?=0 OR w.visibility='published') ORDER BY j.key`,
    args: [
      JSON.stringify(selection.slugs),
      Number(selection.kind === PERSONAL_COLLECTION_TAG),
      userId,
      Number(publicPost),
    ],
  });
  if (
    rows.length !== selection.slugs.length ||
    !rows.every((row) => isPublicWorkSlug(String(row["slug"])))
  ) {
    return null;
  }
  const workIds: string[] = [];
  const notesByWorkId: Record<string, string> = {};
  const rawNotes = selection.notes ?? {};
  for (const row of rows) {
    const id = String(row["id"]);
    const slug = String(row["slug"]);
    workIds.push(id);
    const note = sanitizeCollectionNote(rawNotes[slug]);
    if (note.length > 0) notesByWorkId[id] = note;
  }
  return {
    referenceIdsJson: JSON.stringify(workIds),
    collectionNotesJson: JSON.stringify(notesByWorkId),
  };
}

export async function resolveSelection(
  client: Reader,
  userId: string,
  selection: Selection,
  publicPost: boolean,
): Promise<string | null> {
  const resolved = await resolveSelectionWithNotes(client, userId, selection, publicPost);
  return resolved ? resolved.referenceIdsJson : null;
}

export interface FolioCollectionItem {
  readonly id: string;
  readonly title: string;
  readonly name: string;
  readonly members: boolean;
  readonly isPinned: boolean;
  readonly workCount: number;
  readonly excerpt: string;
  readonly previewTitles: readonly string[];
  readonly createdAt: string;
}

function escapeLikePattern(term: string): string {
  return term.replace(/[\\%_]/gu, (m) => `\\${m}`);
}

function summarizeIntro(markdown: string, prefixTag: unknown, limit = 72): string {
  if (isPlaceholderCollectionIntro(markdown, prefixTag)) return "";
  const plain = markdown
    .replace(/```[\s\S]*?```/gu, " ")
    .replace(/\[([^\]]+)\]\([^)]+\)/gu, "$1")
    .replace(/[#>*_`~]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
  if (plain.length <= limit) return plain;
  return `${plain.slice(0, limit).trimEnd()}…`;
}

export async function countFolioCollections(
  client: Reader,
  member: boolean,
  query = "",
): Promise<number> {
  const trimmed = query.trim().slice(0, 80);
  const hasQuery = trimmed.length > 0;
  const pattern = `%${escapeLikePattern(trimmed)}%`;
  const { rows } = await client.execute({
    sql: `SELECT COUNT(*) AS total
            FROM salon_posts p
            LEFT JOIN users u ON p.user_id = u.id AND u.status = 'active' AND u.is_active = 1
           WHERE p.prefix_tag = '个人合集'
             AND p.channel = 'threads'
             AND p.deleted_at IS NULL
             AND p.is_collapsed = 0
             AND (p.visibility = 'public' OR (? = 1 AND p.visibility = 'members_only'))
             ${
               hasQuery
                 ? "AND (p.title LIKE ? ESCAPE '\\' OR p.body_markdown LIKE ? ESCAPE '\\' OR coalesce(u.profile_nickname, p.display_name) LIKE ? ESCAPE '\\')"
                 : ""
             }`,
    args: hasQuery ? [Number(member), pattern, pattern, pattern] : [Number(member)],
  });
  const total = Number(rows[0]?.["total"] ?? 0);
  return Number.isFinite(total) && total > 0 ? Math.trunc(total) : 0;
}

async function loadWorkTitleMap(
  client: Reader,
  workIds: readonly string[],
  member: boolean,
): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  const unique = [...new Set(workIds)];
  if (unique.length === 0) return map;
  const placeholders = unique.map(() => "?").join(",");
  const { rows } = await client.execute({
    sql: `SELECT w.id, w.slug, w.title
            FROM works w
           WHERE w.id IN (${placeholders})
             AND w.visibility IN (${member ? "'published','members_only'" : "'published'"})`,
    args: unique,
  });
  for (const row of rows) {
    const slug = String(row["slug"] ?? "");
    const title = String(row["title"] ?? "").trim();
    if (!isPublicWorkSlug(slug) || !title) continue;
    map.set(String(row["id"]), title);
  }
  return map;
}

export async function folioCollections(
  client: Reader,
  member: boolean,
  options?: { readonly limit?: number; readonly offset?: number; readonly query?: string },
): Promise<FolioCollectionItem[]> {
  const trimmed = options?.query?.trim().slice(0, 80) ?? "";
  const hasQuery = trimmed.length > 0;
  const pattern = `%${escapeLikePattern(trimmed)}%`;
  const hasLimit = typeof options?.limit === "number" && options.limit > 0;
  const limit = hasLimit ? Math.min(100, Math.trunc(options.limit!)) : null;
  const offset =
    hasLimit && typeof options?.offset === "number" && options.offset > 0
      ? Math.trunc(options.offset)
      : 0;

  const args: (string | number)[] = [Number(member)];
  if (hasQuery) args.push(pattern, pattern, pattern);
  if (limit !== null) args.push(limit, offset);

  const { rows } = await client.execute({
    sql: `SELECT p.id, p.title, p.body_markdown, p.prefix_tag, p.referenced_work_ids_json,
                 p.is_pinned, p.created_at,
                 coalesce(u.profile_nickname, p.display_name) AS name, p.visibility
            FROM salon_posts p
            LEFT JOIN users u ON p.user_id = u.id AND u.status = 'active' AND u.is_active = 1
           WHERE p.prefix_tag = '个人合集'
             AND p.channel = 'threads'
             AND p.deleted_at IS NULL
             AND p.is_collapsed = 0
             AND (p.visibility = 'public' OR (? = 1 AND p.visibility = 'members_only'))
             ${
               hasQuery
                 ? "AND (p.title LIKE ? ESCAPE '\\' OR p.body_markdown LIKE ? ESCAPE '\\' OR coalesce(u.profile_nickname, p.display_name) LIKE ? ESCAPE '\\')"
                 : ""
             }
           ORDER BY p.is_pinned DESC, p.created_at DESC, p.id
           ${limit !== null ? "LIMIT ? OFFSET ?" : ""}`,
    args,
  });

  const parsedRefs = rows.map((row) =>
    parseSalonReferenceIds(String(row["referenced_work_ids_json"] ?? "[]"), true),
  );
  const sampleIds = parsedRefs.flatMap((refs) => refs.slice(0, 3));
  const titleMap = await loadWorkTitleMap(client, sampleIds, member);

  return rows.map((row, idx) => {
    const refs = parsedRefs[idx] ?? [];
    const previewTitles = refs
      .slice(0, 3)
      .map((id) => titleMap.get(id))
      .filter((title): title is string => Boolean(title));
    return {
      id: String(row["id"]),
      title: String(row["title"]),
      name: String(row["name"]),
      members: row["visibility"] === "members_only",
      isPinned: Number(row["is_pinned"] ?? 0) === 1,
      workCount: refs.length,
      excerpt: summarizeIntro(String(row["body_markdown"] ?? ""), row["prefix_tag"]),
      previewTitles,
      createdAt: String(row["created_at"] ?? ""),
    };
  });
}

export async function collectionDraft(
  client: Reader,
  id: string,
  userId: string,
  personal: boolean,
) {
  const row = (
    await client.execute({
      sql: `SELECT title, body_markdown, prefix_tag, referenced_work_ids_json, collection_notes_json
              FROM salon_posts
             WHERE id=? AND user_id=? AND channel='threads' AND deleted_at IS NULL`,
      args: [id, userId],
    })
  ).rows[0];
  if (
    !row ||
    !isCollection(row["prefix_tag"]) ||
    personal !== isPersonalCollection(row["prefix_tag"])
  ) {
    return null;
  }
  const refs = parseSalonReferenceIds(String(row["referenced_work_ids_json"]), true);
  const rawNotesByWorkId = parseCollectionNotesJson(
    typeof row["collection_notes_json"] === "string" ? row["collection_notes_json"] : null,
  );
  const items = await client.execute({
    sql:
      `SELECT w.id, w.slug FROM json_each(?) j JOIN works w ON w.id=j.value WHERE ` +
      eligible +
      ` ORDER BY j.key`,
    args: [JSON.stringify(refs), Number(personal), userId],
  });
  const slugs: string[] = [];
  const notes: Record<string, string> = {};
  for (const r of items.rows) {
    const workId = String(r["id"]);
    const slug = String(r["slug"]);
    slugs.push(slug);
    const note = rawNotesByWorkId[workId];
    if (note) notes[slug] = note;
  }
  const rawIntro = String(row["body_markdown"] ?? "");
  return {
    id,
    title: String(row["title"]),
    intro: isPlaceholderCollectionIntro(rawIntro, row["prefix_tag"]) ? "" : rawIntro,
    kind: personal ? PERSONAL_COLLECTION_TAG : CURATED_LIST_TAG,
    slugs,
    notes,
  };
}
