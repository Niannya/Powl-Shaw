import { z } from "@powlshaw/contracts";
import type { LibsqlClient } from "../db/index.ts";
import { ALL_WORK_CREDITS_REVEALED_SQL } from "../works/credits.ts";
import { isPublicWorkSlug } from "../works/ids.ts";
import { parseSalonReferenceIds } from "./references.ts";

type Reader = Pick<LibsqlClient, "execute">;
const categories = ["个人合集", "书单", "文章单"] as const;
export const collectionSchema = z.object({
  kind: z.enum(categories),
  slugs: z
    .array(z.string().min(1).max(200))
    .min(1)
    .refine((items) => new Set(items).size === items.length),
});
export type Selection = z.infer<typeof collectionSchema>;
export function isCollection(value: unknown) {
  return categories.some((kind) => kind === value);
}

const eligible =
  `w.visibility IN ('published','members_only')
 AND (?=0 OR (` +
  ALL_WORK_CREDITS_REVEALED_SQL +
  ` AND EXISTS(
 SELECT 1 FROM work_authors c JOIN authors a ON a.id=c.author_id
 WHERE c.work_id=w.id AND c.is_revealed=1 AND a.claimed_by_user_id=?)))`;

// No private IDs, drafts, sealed credits or unpublished bylines enter the picker.
export async function collectionOptions(client: Reader, userId: string, personal: boolean) {
  const { rows } = await client.execute({
    sql:
      `SELECT w.slug,w.title,w.visibility,
 CASE WHEN ` +
      ALL_WORK_CREDITS_REVEALED_SQL +
      ` THEN
 (SELECT group_concat(a.display_name,'、') FROM work_authors c JOIN authors a ON a.id=c.author_id WHERE c.work_id=w.id AND c.is_revealed=1) END AS byline
 FROM works w WHERE ` +
      eligible +
      ` ORDER BY w.initial_published_at DESC,w.id`,
    args: [Number(personal), userId],
  });
  return rows
    .filter((row) => isPublicWorkSlug(String(row["slug"])))
    .map((row) => ({
      slug: String(row["slug"]),
      title: String(row["title"]),
      byline: String(row["byline"] ?? ""),
      members: row["visibility"] === "members_only",
    }));
}

export async function resolveSelection(
  client: Reader,
  userId: string,
  selection: Selection,
  publicPost: boolean,
) {
  const { rows } = await client.execute({
    sql:
      `SELECT w.id,w.slug FROM json_each(?) j JOIN works w ON w.slug=j.value
 WHERE ` +
      eligible +
      ` AND (?=0 OR w.visibility='published') ORDER BY j.key`,
    args: [
      JSON.stringify(selection.slugs),
      Number(selection.kind === "个人合集"),
      userId,
      Number(publicPost),
    ],
  });
  return rows.length === selection.slugs.length &&
    rows.every((row) => isPublicWorkSlug(String(row["slug"])))
    ? JSON.stringify(rows.map((row) => row["id"]))
    : null;
}

export interface FolioCollectionItem {
  readonly id: string;
  readonly title: string;
  readonly name: string;
  readonly members: boolean;
  readonly workCount: number;
  readonly excerpt: string;
  readonly createdAt: string;
}

function escapeLikePattern(term: string): string {
  return term.replace(/[\\%_]/gu, (m) => `\\${m}`);
}

function summarizeIntro(markdown: string, limit = 72): string {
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
    sql: `SELECT p.id, p.title, p.body_markdown, p.referenced_work_ids_json, p.created_at,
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
           ORDER BY p.created_at DESC, p.id
           ${limit !== null ? "LIMIT ? OFFSET ?" : ""}`,
    args,
  });
  return rows.map((row) => {
    const refs = parseSalonReferenceIds(String(row["referenced_work_ids_json"] ?? "[]"), true);
    return {
      id: String(row["id"]),
      title: String(row["title"]),
      name: String(row["name"]),
      members: row["visibility"] === "members_only",
      workCount: refs.length,
      excerpt: summarizeIntro(String(row["body_markdown"] ?? "")),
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
      sql: `SELECT title,body_markdown,prefix_tag,referenced_work_ids_json FROM salon_posts
 WHERE id=? AND user_id=? AND channel='threads' AND deleted_at IS NULL`,
      args: [id, userId],
    })
  ).rows[0];
  if (!row || !isCollection(row["prefix_tag"]) || personal !== (row["prefix_tag"] === "个人合集"))
    return null;
  const refs = parseSalonReferenceIds(String(row["referenced_work_ids_json"]), true);
  const items = await client.execute({
    sql:
      `SELECT w.slug FROM json_each(?) j JOIN works w ON w.id=j.value WHERE ` +
      eligible +
      ` ORDER BY j.key`,
    args: [JSON.stringify(refs), Number(personal), userId],
  });
  return {
    id,
    title: String(row["title"]),
    intro: String(row["body_markdown"]),
    kind: String(row["prefix_tag"]),
    slugs: items.rows.map((r) => String(r["slug"])),
  };
}
