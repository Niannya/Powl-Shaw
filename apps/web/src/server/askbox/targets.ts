import type { BoxPerson, BoxQuery, BoxWork } from "@powlshaw/contracts";
import { PROFILE_SLUG, publicAvatarUrl } from "../auth/profile-shared";
import { ACTIVE, REVEALED, type Reader } from "./policy";

export const PER_PAGE = 10;
export function offset(n?: number) {
  return (Math.max(1, Math.min(100000, Math.trunc(n || 1))) - 1) * PER_PAGE;
}
type Row = Record<string, unknown>;
const ACCOUNT = `u.id AS account_id,u.public_profile_slug,u.profile_nickname,u.profile_avatar_key,u.askbox_enabled,u.askbox_anonymous,u.askbox_intro,u.profile_version`;
function person(row: Row, actor: string | null, bylines: string[]): BoxPerson | null {
  const slug = String(row["public_profile_slug"] ?? ""),
    nickname = String(row["profile_nickname"] ?? "").trim();
  if (!PROFILE_SLUG.test(slug) || !nickname) return null;
  return {
    slug,
    nickname,
    avatarUrl: publicAvatarUrl(slug, String(row["profile_avatar_key"] ?? "")),
    enabled: row["askbox_enabled"] === 1,
    allowAnonymous: row["askbox_anonymous"] === 1,
    intro: String(row["askbox_intro"]),
    self: row["account_id"] === actor,
    bylines,
  };
}
export async function account(db: Reader, actor: string | null, profile?: string) {
  const row = (
    await db.execute({
      sql: `SELECT ${ACCOUNT} FROM users u WHERE ${ACTIVE} AND ${profile !== undefined ? "u.public_profile_slug" : "u.id"}=?`,
      args: [profile ?? actor],
    })
  ).rows[0];
  if (!row) return null;
  const badge = person(row, actor, []);
  return badge
    ? { id: String(row["account_id"]), person: badge, version: Number(row["profile_version"]) }
    : null;
}
export async function eventTarget(db: Reader, slug: string) {
  const row = (
    await db.execute({
      sql: "SELECT id,slug,title FROM events WHERE slug=? AND taken_down_at IS NULL",
      args: [slug],
    })
  ).rows[0];
  return row ? { id: String(row["id"]), slug, title: String(row["title"]) } : null;
}
export async function pens(db: Reader, id: string, workId?: string) {
  const rows = (
    await db.execute({
      sql: `SELECT a.id,a.slug,a.display_name FROM authors a
 ${workId ? "JOIN work_authors wa ON wa.author_id=a.id AND wa.work_id=? AND wa.is_revealed=1" : ""}
 WHERE a.claimed_by_user_id=? ORDER BY ${workId ? "wa.sort_order," : ""}a.created_at,a.id`,
      args: workId ? [workId, id] : [id],
    })
  ).rows;
  return rows.map((r) => ({
    id: String(r["id"]),
    slug: String(r["slug"]),
    name: String(r["display_name"]),
  }));
}
export async function searchPeople(db: Reader, actor: string | null, q: string, page?: number) {
  if (!q.trim()) return [];
  const rows = (
    await db.execute({
      sql: `WITH visible AS (
 SELECT a.claimed_by_user_id AS owner,a.display_name FROM authors a JOIN users u ON u.id=a.claimed_by_user_id
 WHERE a.link_visibility='public_grouped' AND NOT EXISTS (SELECT 1 FROM json_each(CASE WHEN json_valid(u.profile_hidden_author_ids_json) THEN u.profile_hidden_author_ids_json ELSE json_array(a.id) END) h WHERE h.value=a.id)
 AND (NOT EXISTS(SELECT 1 FROM work_authors wa WHERE wa.author_id=a.id)
 OR EXISTS(SELECT 1 FROM work_authors wa JOIN works w ON w.id=wa.work_id WHERE wa.author_id=a.id AND ${REVEALED} AND w.visibility IN (${actor ? "'published','members_only'" : "'published'"}))))
 SELECT ${ACCOUNT},(SELECT json_group_array(display_name) FROM visible WHERE owner=u.id) AS names FROM users u WHERE ${ACTIVE} AND
 (instr(lower(u.profile_nickname),lower(?))>0 OR instr(lower(u.public_profile_slug),lower(?))>0 OR EXISTS(SELECT 1 FROM visible WHERE owner=u.id AND instr(lower(display_name),lower(?))>0))
 ORDER BY (u.public_profile_slug=?) DESC,u.profile_nickname,u.id LIMIT ? OFFSET ?`,
      args: [q, q, q, q, PER_PAGE + 1, offset(page)],
    })
  ).rows;
  return rows.flatMap(
    (row) => person(row, actor, JSON.parse(String(row["names"])) as string[]) ?? [],
  );
}

export interface Address {
  id: string;
  author: string | null;
  person: BoxPerson;
}
export interface WorkTarget {
  id: string;
  work: BoxWork;
  addresses: Address[];
}
function workLink(q: string) {
  const part = /^(?:https?:\/\/[^/]+)?\/works\/([^/?#]+)/iu.exec(q)?.[1];
  try {
    return part ? decodeURIComponent(part) : null;
  } catch {
    return null;
  }
}
export async function works(
  db: Reader,
  actor: string | null,
  input: Pick<BoxQuery, "q" | "work" | "searchPage">,
  eventId?: string,
): Promise<WorkTarget[]> {
  const q = input.q?.trim() ?? "",
    slug = input.work ?? workLink(q);
  const predicate =
    slug !== null
      ? "w.slug=?"
      : `(instr(lower(w.title),lower(?))>0 OR (${REVEALED} AND EXISTS(
 SELECT 1 FROM work_authors s JOIN authors pen ON pen.id=s.author_id WHERE s.work_id=w.id AND instr(lower(pen.display_name),lower(?))>0)))`;
  const result = await db.execute({
    sql: `WITH selected AS (
 SELECT w.id,w.slug,w.title,w.created_at,w.visibility,${REVEALED} AS revealed,
 (SELECT ev.title FROM event_submissions es JOIN events ev ON ev.id=es.event_id WHERE es.work_id=w.id AND es.advancement_status<>'withdrawn' AND ev.taken_down_at IS NULL
 ${eventId ? "AND ev.id=?" : ""} ORDER BY es.initial_submitted_at DESC,es.id LIMIT 1) AS event_title
 FROM works w WHERE w.visibility IN (${actor ? "'published','members_only'" : "'published'"}) AND ${predicate}
 ${eventId ? "AND event_title IS NOT NULL" : ""} ORDER BY w.created_at DESC,w.id LIMIT ? OFFSET ?)
 SELECT w.*,a.id AS pen_id,a.display_name,${ACCOUNT}
 FROM selected w LEFT JOIN work_authors wa ON wa.work_id=w.id AND w.revealed=1
 LEFT JOIN authors a ON a.id=wa.author_id LEFT JOIN users u ON u.id=a.claimed_by_user_id AND ${ACTIVE}
 ORDER BY w.created_at DESC,w.id,wa.sort_order,wa.id`,
    args: [
      ...(eventId ? [eventId] : []),
      ...(slug !== null ? [slug] : [q, q]),
      PER_PAGE + 1,
      offset(input.searchPage),
    ],
  });
  const found = new Map<string, WorkTarget>();
  for (const row of result.rows) {
    const id = String(row["id"]);
    let entry = found.get(id);
    if (!entry) {
      entry = {
        id,
        addresses: [],
        work: {
          slug: String(row["slug"]),
          title: String(row["title"]),
          eventTitle: row["event_title"] ? String(row["event_title"]) : null,
          membersOnly: row["visibility"] === "members_only",
          bylines: [],
          recipients: [],
          unavailable: row["revealed"] === 1 ? "unclaimed" : "unrevealed",
        },
      };
      found.set(id, entry);
    }
    if (!row["pen_id"]) continue;
    const name = String(row["display_name"]);
    entry.work.bylines.push(name);
    const owner = person(row, actor, [name]);
    if (!owner) continue;
    const existing = entry.addresses.find((a) => a.id === row["account_id"]);
    if (existing) {
      existing.person.bylines.push(name);
      continue;
    }
    entry.addresses.push({
      id: String(row["account_id"]),
      author: String(row["pen_id"]),
      person: owner,
    });
    entry.work.recipients.push(owner);
    const others = entry.work.recipients.filter((p) => !p.self);
    entry.work.unavailable =
      others.length === 0 ? "self" : others.some((p) => p.enabled) ? null : "disabled";
  }
  return [...found.values()];
}
