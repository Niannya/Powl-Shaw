import {
  formatVisibleDisplayName,
  type BoxEventDirectoryItem,
  type BoxPenOption,
  type BoxPerson,
  type BoxQuery,
  type BoxWork,
  type BoxWorkDirectoryItem,
} from "@powlshaw/contracts";
import { PROFILE_SLUG, publicAvatarUrl } from "../auth/profile-shared";
import { isPublicWorkSlug } from "../works/ids";
import { ACTIVE, REVEALED, type Reader } from "./policy";

export const PER_PAGE = 10;
export function offset(n?: number) {
  return (Math.max(1, Math.min(100000, Math.trunc(n || 1))) - 1) * PER_PAGE;
}
type Row = Record<string, unknown>;
const ACCOUNT = `u.id AS account_id,u.public_profile_slug,u.profile_nickname,u.profile_avatar_key,u.askbox_enabled,u.askbox_anonymous,u.askbox_intro,u.profile_version`;
function person(row: Row, actor: string | null, bylines: string[]): BoxPerson | null {
  const slug = String(row["public_profile_slug"] ?? ""),
    nickname = formatVisibleDisplayName(String(row["profile_nickname"] ?? ""), "");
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
const VISIBLE_PENS_CTE = (actor: string | null) => `WITH visible AS (
 SELECT a.claimed_by_user_id AS owner,a.display_name FROM authors a JOIN users u ON u.id=a.claimed_by_user_id
 WHERE a.link_visibility='public_grouped' AND NOT EXISTS (SELECT 1 FROM json_each(CASE WHEN json_valid(u.profile_hidden_author_ids_json) THEN u.profile_hidden_author_ids_json ELSE json_array(a.id) END) h WHERE h.value=a.id)
 AND (NOT EXISTS(SELECT 1 FROM work_authors wa WHERE wa.author_id=a.id)
 OR EXISTS(SELECT 1 FROM work_authors wa JOIN works w ON w.id=wa.work_id WHERE wa.author_id=a.id AND ${REVEALED} AND w.visibility IN (${actor ? "'published','members_only'" : "'published'"}))))`;

function parseVisibleBylines(raw: unknown): string[] {
  try {
    const parsed = JSON.parse(String(raw ?? "[]"));
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((entry): entry is string => typeof entry === "string")
      .map((entry) => formatVisibleDisplayName(entry, ""))
      .filter((entry) => entry.length > 0);
  } catch {
    return [];
  }
}

export async function listAskboxPeople(
  db: Reader,
  actor: string | null,
  limit = 200,
): Promise<BoxPerson[]> {
  const safeLimit = Math.max(1, Math.min(limit, 300));
  const rows = (
    await db.execute({
      sql: `${VISIBLE_PENS_CTE(actor)}
 SELECT ${ACCOUNT},(SELECT json_group_array(display_name) FROM visible WHERE owner=u.id) AS names
 FROM users u
 WHERE ${ACTIVE}
   AND u.public_profile_slug IS NOT NULL
   AND trim(u.public_profile_slug) <> ''
   AND trim(u.profile_nickname) <> ''
 ORDER BY (u.askbox_enabled = 1) DESC, u.profile_nickname COLLATE NOCASE ASC, u.id ASC
 LIMIT ?`,
      args: [safeLimit],
    })
  ).rows;
  return rows.flatMap((row) => person(row, actor, parseVisibleBylines(row["names"])) ?? []);
}

/**
 * Lists publicly-linked pen names separately from account nicknames for `/askbox?mode=person`.
 * Enforces the exact same `public_grouped` + hidden-pen + revealed-work gate as `VISIBLE_PENS_CTE`.
 */
export async function listAskboxPens(
  db: Reader,
  actor: string | null,
  limit = 400,
): Promise<BoxPenOption[]> {
  const safeLimit = Math.max(1, Math.min(limit, 600));
  const rows = (
    await db.execute({
      sql: `SELECT a.slug AS pen_slug, a.display_name AS pen_name,
                   u.id AS account_id, u.public_profile_slug, u.profile_nickname, u.askbox_enabled
              FROM authors a
              JOIN users u ON u.id = a.claimed_by_user_id
             WHERE ${ACTIVE}
               AND u.public_profile_slug IS NOT NULL
               AND trim(u.public_profile_slug) <> ''
               AND trim(u.profile_nickname) <> ''
               AND a.link_visibility = 'public_grouped'
               AND NOT EXISTS (
                 SELECT 1 FROM json_each(
                   CASE WHEN json_valid(u.profile_hidden_author_ids_json)
                        THEN u.profile_hidden_author_ids_json
                        ELSE json_array(a.id) END
                 ) h WHERE h.value = a.id
               )
               AND (
                 NOT EXISTS (SELECT 1 FROM work_authors wa WHERE wa.author_id = a.id)
                 OR EXISTS (
                   SELECT 1 FROM work_authors wa
                   JOIN works w ON w.id = wa.work_id
                  WHERE wa.author_id = a.id
                    AND ${REVEALED}
                    AND w.visibility IN (${actor ? "'published','members_only'" : "'published'"})
                 )
               )
             ORDER BY a.display_name COLLATE NOCASE ASC, a.slug ASC
             LIMIT ?`,
      args: [safeLimit],
    })
  ).rows;
  const out: BoxPenOption[] = [];
  for (const row of rows) {
    const profileSlug = String(row["public_profile_slug"] ?? "");
    const ownerNickname = formatVisibleDisplayName(String(row["profile_nickname"] ?? ""), "");
    const penSlug = String(row["pen_slug"] ?? "");
    const penName = formatVisibleDisplayName(String(row["pen_name"] ?? ""), "");
    if (!PROFILE_SLUG.test(profileSlug) || !ownerNickname || !penSlug || !penName) continue;
    out.push({
      penSlug,
      penName,
      profileSlug,
      ownerNickname,
      enabled: row["askbox_enabled"] === 1,
      self: row["account_id"] === actor,
    });
  }
  return out;
}

export async function listAskboxWorkCatalog(
  db: Reader,
  actor: string | null,
): Promise<{ readonly events: BoxEventDirectoryItem[]; readonly standaloneCount: number }> {
  const visList = actor ? "'published','members_only'" : "'published'";
  const [eventRes, standaloneRes] = await Promise.all([
    db.execute({
      sql: `SELECT e.slug, e.title, e.category, e.edition_number, e.round_code,
                   p.title AS parent_title,
                   (SELECT COUNT(DISTINCT es.work_id)
                      FROM event_submissions es
                      JOIN works w ON w.id = es.work_id
                     WHERE es.event_id = e.id
                       AND es.advancement_status <> 'withdrawn'
                       AND w.visibility IN (${visList})) AS work_count
              FROM events e
              LEFT JOIN events p ON p.id = e.parent_event_id AND p.taken_down_at IS NULL
             WHERE e.taken_down_at IS NULL
             ORDER BY
               CASE WHEN e.category = 'powlshaw_main' THEN 0 ELSE 1 END ASC,
               COALESCE(e.edition_number, 0) DESC,
               e.created_at DESC,
               e.sort_order ASC,
               e.id ASC`,
      args: [],
    }),
    db.execute({
      sql: `SELECT COUNT(*) AS total
              FROM works w
             WHERE w.visibility IN (${visList})
               AND NOT EXISTS (
                 SELECT 1 FROM event_submissions es
                 JOIN events e ON e.id = es.event_id
                WHERE es.work_id = w.id
                  AND es.advancement_status <> 'withdrawn'
                  AND e.taken_down_at IS NULL
               )`,
      args: [],
    }),
  ]);

  const events: BoxEventDirectoryItem[] = eventRes.rows.map((row) => ({
    slug: String(row["slug"] ?? ""),
    title: String(row["title"] ?? ""),
    category: row["category"] === "powlshaw_main" ? "powlshaw_main" : "special_event",
    editionNumber:
      row["edition_number"] === null || row["edition_number"] === undefined
        ? null
        : Number(row["edition_number"]),
    roundCode:
      typeof row["round_code"] === "string" && row["round_code"] ? row["round_code"] : null,
    parentTitle:
      typeof row["parent_title"] === "string" && row["parent_title"] ? row["parent_title"] : null,
    workCount: Number(row["work_count"] ?? 0),
  }));
  const standaloneCount = Number(standaloneRes.rows[0]?.["total"] ?? 0);
  return {
    events: events.filter((e) => e.slug.length > 0 && e.title.length > 0),
    standaloneCount: Number.isFinite(standaloneCount) && standaloneCount > 0 ? standaloneCount : 0,
  };
}

/**
 * Lists works within one live event (`scope='event'`) or standalone works (`scope='standalone'`)
 * for the cascading picker in `/askbox`. Strictly honors visibility & blind-review gates.
 */
export async function listAskboxWorksByScope(
  db: Reader,
  actor: string | null,
  scope: { readonly kind: "event"; readonly eventSlug: string } | { readonly kind: "standalone" },
  limit = 400,
): Promise<BoxWorkDirectoryItem[]> {
  const safeLimit = Math.max(1, Math.min(limit, 500));
  const visList = actor ? "'published','members_only'" : "'published'";

  let eventInfo: { id: string; slug: string; title: string } | null = null;
  if (scope.kind === "event") {
    eventInfo = await eventTarget(db, scope.eventSlug);
    if (!eventInfo) return [];
  }

  const result = await db.execute({
    sql: `WITH selected AS (
      SELECT w.id, w.slug, w.title, w.visibility, ${REVEALED} AS revealed,
             COALESCE(w.initial_published_at, w.created_at) AS pub_at
        FROM works w
       WHERE w.visibility IN (${visList})
         ${
           eventInfo
             ? `AND EXISTS (
                  SELECT 1 FROM event_submissions es
                   WHERE es.work_id = w.id
                     AND es.event_id = ?
                     AND es.advancement_status <> 'withdrawn'
                )`
             : `AND NOT EXISTS (
                  SELECT 1 FROM event_submissions es
                  JOIN events e ON e.id = es.event_id
                 WHERE es.work_id = w.id
                   AND es.advancement_status <> 'withdrawn'
                   AND e.taken_down_at IS NULL
                )`
         }
       ORDER BY ${eventInfo ? "w.title COLLATE NOCASE ASC, w.slug ASC" : "pub_at DESC, w.id ASC"}
       LIMIT ?
    )
    SELECT w.id, w.slug, w.title, w.visibility, w.revealed, w.pub_at,
           a.id AS pen_id, a.display_name, ${ACCOUNT}
      FROM selected w
      LEFT JOIN work_authors wa ON wa.work_id = w.id AND w.revealed = 1
      LEFT JOIN authors a ON a.id = wa.author_id
      LEFT JOIN users u ON u.id = a.claimed_by_user_id AND ${ACTIVE}
     ORDER BY ${eventInfo ? "w.title COLLATE NOCASE ASC, w.slug ASC" : "w.pub_at DESC, w.id ASC"},
              wa.sort_order ASC, wa.id ASC`,
    args: eventInfo ? [eventInfo.id, safeLimit] : [safeLimit],
  });

  const found = new Map<
    string,
    {
      slug: string;
      title: string;
      bylines: string[];
      membersOnly: boolean;
      recipients: BoxPerson[];
      unavailable: BoxWork["unavailable"];
    }
  >();

  for (const row of result.rows) {
    const id = String(row["id"] ?? "");
    const slug = String(row["slug"] ?? "");
    if (!id || !isPublicWorkSlug(slug)) continue;
    let entry = found.get(id);
    if (!entry) {
      entry = {
        slug,
        title: String(row["title"] ?? ""),
        bylines: [],
        membersOnly: row["visibility"] === "members_only",
        recipients: [],
        unavailable: row["revealed"] === 1 ? "unclaimed" : "unrevealed",
      };
      found.set(id, entry);
    }
    if (!row["pen_id"]) continue;
    const name = formatVisibleDisplayName(String(row["display_name"] ?? ""), "");
    if (name) entry.bylines.push(name);
    const owner = person(row, actor, name ? [name] : []);
    if (!owner) continue;
    if (entry.recipients.some((r) => r.slug === owner.slug)) continue;
    entry.recipients.push(owner);
    const others = entry.recipients.filter((p) => !p.self);
    entry.unavailable =
      others.length === 0 ? "self" : others.some((p) => p.enabled) ? null : "disabled";
  }

  return [...found.values()].map((item) => ({
    slug: item.slug,
    title: item.title,
    bylines: item.bylines,
    eventSlug: eventInfo?.slug ?? null,
    eventTitle: eventInfo?.title ?? null,
    membersOnly: item.membersOnly,
    unavailable: item.unavailable,
  }));
}

export async function searchPeople(db: Reader, actor: string | null, q: string, page?: number) {
  const rawTrimmed = q.replace(/\s+/gu, " ").trim();
  if (!rawTrimmed) return [];
  const normalized = rawTrimmed.normalize("NFKC");
  const rows = (
    await db.execute({
      sql: `${VISIBLE_PENS_CTE(actor)}
 SELECT ${ACCOUNT},(SELECT json_group_array(display_name) FROM visible WHERE owner=u.id) AS names FROM users u WHERE ${ACTIVE} AND
 (
   instr(lower(u.profile_nickname),lower(?))>0
   OR instr(lower(u.profile_nickname),lower(?))>0
   OR instr(lower(u.public_profile_slug),lower(?))>0
   OR EXISTS(
     SELECT 1 FROM visible
      WHERE owner=u.id AND (instr(lower(display_name),lower(?))>0 OR instr(lower(display_name),lower(?))>0)
   )
 )
 ORDER BY (lower(u.profile_nickname)=lower(?) OR lower(u.profile_nickname)=lower(?) OR lower(u.public_profile_slug)=lower(?)) DESC,(u.askbox_enabled = 1) DESC,u.profile_nickname COLLATE NOCASE ASC,u.id LIMIT ? OFFSET ?`,
      args: [
        rawTrimmed,
        normalized,
        normalized,
        rawTrimmed,
        normalized,
        rawTrimmed,
        normalized,
        normalized,
        PER_PAGE + 1,
        offset(page),
      ],
    })
  ).rows;
  return rows.flatMap((row) => person(row, actor, parseVisibleBylines(row["names"])) ?? []);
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
  const rawQ = (input.q ?? "").replace(/\s+/gu, " ").trim();
  const nfkcQ = rawQ.normalize("NFKC");
  const slug = input.work ?? workLink(rawQ);
  const predicate =
    slug !== null
      ? "w.slug=?"
      : `(instr(lower(w.title),lower(?))>0 OR instr(lower(w.title),lower(?))>0 OR (${REVEALED} AND EXISTS(
 SELECT 1 FROM work_authors s JOIN authors pen ON pen.id=s.author_id WHERE s.work_id=w.id AND (instr(lower(pen.display_name),lower(?))>0 OR instr(lower(pen.display_name),lower(?))>0))))`;
  const rankExpr =
    slug !== null
      ? "0"
      : `CASE
           WHEN lower(w.title) = lower(?) OR lower(w.title) = lower(?) THEN 0
           WHEN instr(lower(w.title), lower(?)) = 1 OR instr(lower(w.title), lower(?)) = 1 THEN 1
           WHEN instr(lower(w.title), lower(?)) > 0 OR instr(lower(w.title), lower(?)) > 0 THEN 2
           ELSE 3
         END`;
  const result = await db.execute({
    sql: `WITH selected AS (
 SELECT w.id,w.slug,w.title,w.created_at,w.visibility,${REVEALED} AS revealed,${rankExpr} AS match_rank,
 (SELECT ev.title FROM event_submissions es JOIN events ev ON ev.id=es.event_id WHERE es.work_id=w.id AND es.advancement_status<>'withdrawn' AND ev.taken_down_at IS NULL
 ${eventId ? "AND ev.id=?" : ""} ORDER BY es.initial_submitted_at DESC,es.id LIMIT 1) AS event_title
 FROM works w WHERE w.visibility IN (${actor ? "'published','members_only'" : "'published'"}) AND ${predicate}
 ${eventId ? "AND event_title IS NOT NULL" : ""} ORDER BY match_rank ASC,w.created_at DESC,w.id LIMIT ? OFFSET ?)
 SELECT w.*,a.id AS pen_id,a.display_name,${ACCOUNT}
 FROM selected w LEFT JOIN work_authors wa ON wa.work_id=w.id AND w.revealed=1
 LEFT JOIN authors a ON a.id=wa.author_id LEFT JOIN users u ON u.id=a.claimed_by_user_id AND ${ACTIVE}
 ORDER BY w.match_rank ASC,w.created_at DESC,w.id,wa.sort_order,wa.id`,
    args: [
      ...(slug !== null ? [] : [rawQ, nfkcQ, rawQ, nfkcQ, rawQ, nfkcQ]),
      ...(eventId ? [eventId] : []),
      ...(slug !== null ? [slug] : [rawQ, nfkcQ, rawQ, nfkcQ]),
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
    const name = formatVisibleDisplayName(String(row["display_name"]));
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
