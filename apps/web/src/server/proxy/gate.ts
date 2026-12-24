import type { LibsqlClient } from "../../../../../packages/db/src/client";
import { hashSessionToken } from "../auth/session";
import { WORK_AUTHOR_SQL } from "../media/access";
import { hasGrant, canPlanEvents } from "../auth/management.ts";
import { readingBodySql, readingOverviewSql } from "../reading/permissions.ts";
import { FORBIDDEN_TARGET, LOGIN_FALLBACK } from "./internal-signature";

export interface ProxyActor {
  id: string;
  username: string;
  role: string;
  status: string;
  sessionId: string;
}

export type ProxyDecision =
  | {
      kind: "pass";
      actor: ProxyActor | null;
      privateNoStore: boolean;
      noindex: boolean;
      clearCookies: boolean;
      reason: string;
    }
  | {
      kind: "redirect";
      location: string;
      privateNoStore: boolean;
      clearCookies: boolean;
      reason: string;
    }
  | {
      kind: "rewrite";
      targetPath: typeof FORBIDDEN_TARGET;
      status: 403 | 200;
      privateNoStore: boolean;
      noindex: boolean;
      clearCookies: boolean;
      reason: string;
    }
  | {
      kind: "deny";
      status: 404 | 503;
      privateNoStore: boolean;
      noindex: boolean;
      clearCookies: boolean;
      reason: string;
    };

export interface GateInput {
  client: LibsqlClient;
  pathname: string;
  search?: string;
  sessionToken: string | null;
  nowSeconds: number;
}

const COLLECTION_EDITOR = /^\/salon\/(?:threads|folios)\/new\/?$/;

const FAIL_CLOSED_PREFIXES = [
  "/desk",
  "/inbox",
  "/reading",
  "/works",
  "/authors/me",
  "/api/profile",
  "/api/desk",
  "/api/media",
  "/api/private",
  "/api/internal",
] as const;

function matchesPrefix(pathname: string, prefix: string): boolean {
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

export function isFailClosedPath(pathname: string): boolean {
  return (
    COLLECTION_EDITOR.test(pathname) ||
    FAIL_CLOSED_PREFIXES.some((prefix) => matchesPrefix(pathname, prefix))
  );
}

function segmentsOf(pathname: string): string[] {
  return pathname.split("/").filter(Boolean);
}

function deny(
  status: 404 | 503,
  reason: string,
  extra: { clearCookies?: boolean; noindex?: boolean } = {},
): ProxyDecision {
  return {
    kind: "deny",
    status,
    privateNoStore: true,
    noindex: false,
    clearCookies: false,
    reason,
    ...extra,
  };
}

function pass(
  actor: ProxyActor | null,
  reason: string,
  options: { noindex?: boolean; clearCookies?: boolean } = {},
): ProxyDecision {
  return {
    kind: "pass",
    actor,
    privateNoStore: actor !== null,
    noindex: options.noindex ?? false,
    clearCookies: options.clearCookies ?? false,
    reason,
  };
}

function forbidden(reason: string, clearCookies = false, noindex = false): ProxyDecision {
  return {
    kind: "rewrite",
    targetPath: FORBIDDEN_TARGET,
    status: 403,
    privateNoStore: true,
    noindex,
    clearCookies,
    reason,
  };
}

function loginRedirect(pathname: string, search: string, clearCookies: boolean): ProxyDecision {
  const next = `${pathname}${search}`;
  const location = `/login?next=${encodeURIComponent(next.length > 0 ? next : LOGIN_FALLBACK)}`;
  return {
    kind: "redirect",
    location,
    privateNoStore: true,
    clearCookies,
    reason: "login_required",
  };
}

function publicRedirect(location: string, reason: string): ProxyDecision {
  return {
    kind: "redirect",
    location,
    privateNoStore: false,
    clearCookies: false,
    reason,
  };
}

export async function resolveProxyActor(
  client: LibsqlClient,
  sessionToken: string | null,
  nowSeconds: number,
): Promise<ProxyActor | null> {
  if (!sessionToken) return null;
  const nowIso = new Date(nowSeconds * 1000).toISOString();
  const result = await client.execute({
    sql: `SELECT s.id AS session_id, u.id AS user_id, u.username, u.role, u.status, u.is_active
            FROM sessions s JOIN users u ON u.id = s.user_id
           WHERE s.token_hash = ? AND s.session_kind = 'web' AND s.expires_at > ?
             AND u.status = 'active' AND u.is_active = 1
             AND (s.parent_session_id IS NULL OR EXISTS (
               SELECT 1 FROM sessions parent WHERE parent.id = s.parent_session_id
               AND parent.user_id = s.user_id AND parent.session_kind = 'device' AND parent.expires_at > ?
             ))`,
    args: [hashSessionToken(sessionToken, "web"), nowIso, nowIso],
  });
  const row = result.rows[0];
  if (!row) return null;
  if (row["status"] !== "active" || Number(row["is_active"]) !== 1) return null;
  return {
    id: String(row["user_id"]),
    username: String(row["username"]),
    role: String(row["role"]),
    status: String(row["status"]),
    sessionId: String(row["session_id"]),
  };
}

async function gateDesk(
  client: LibsqlClient,
  pathname: string,
  search: string,
  actor: ProxyActor | null,
): Promise<ProxyDecision | null> {
  if (COLLECTION_EDITOR.test(pathname)) {
    return actor ? pass(actor, "desk_member") : loginRedirect(pathname, search, false);
  }
  if (matchesPrefix(pathname, "/inbox") || matchesPrefix(pathname, "/authors/me")) {
    if (!actor) return loginRedirect(pathname, search, false);
    return pass(actor, "inbox_member");
  }
  if (!matchesPrefix(pathname, "/desk")) return null;
  if (!actor) return loginRedirect(pathname, search, false);
  if (matchesPrefix(pathname, "/desk/admin") && actor.role !== "admin") {
    const canOpen = matchesPrefix(pathname, "/desk/admin/reading")
      ? await hasGrant(client, actor.id, "reading")
      : ["/desk/admin/copy", "/desk/admin/bulletins"].some((prefix) =>
            matchesPrefix(pathname, prefix),
          )
        ? await hasGrant(client, actor.id, "content")
        : /^\/desk\/admin\/?$/.test(pathname) &&
          ((await hasGrant(client, actor.id, "members")) ||
            (await hasGrant(client, actor.id, "moderation")));
    return canOpen ? pass(actor, "desk_member") : forbidden("admin_role_required");
  }
  if (matchesPrefix(pathname, "/desk/curator") && actor.role !== "admin") {
    if (await canPlanEvents(client, actor.id)) return pass(actor, "desk_member");
    return forbidden("curator_role_required");
  }
  return pass(actor, "desk_member");
}

async function gateWorks(
  client: LibsqlClient,
  pathname: string,
  actor: ProxyActor | null,
): Promise<ProxyDecision | null> {
  if (!matchesPrefix(pathname, "/works")) return null;
  const segments = segmentsOf(pathname);
  const slug = segments[1] && decodePathSegment(segments[1]);
  if (!slug) return pass(actor, "works_index");
  const chapterSlug = segments[2] && decodePathSegment(segments[2]);
  const works = await client.execute({
    sql: `SELECT w.visibility, c.visibility AS chapter_visibility,
                 CASE WHEN w.visibility NOT IN ('published','members_only') OR c.visibility='draft'
                      THEN ${WORK_AUTHOR_SQL} END AS is_author
            FROM works w LEFT JOIN work_chapters c ON c.work_id=w.id AND c.slug=?
           WHERE w.slug=? LIMIT 1`,
    args: [actor?.id ?? null, actor?.id ?? null, chapterSlug || null, slug],
  });
  const work = works.rows[0];
  if (!work) return pass(actor, "work_not_found_passthrough");
  const visibility = work["visibility"];
  const chapter = work["chapter_visibility"];
  const isAuthor = actor && work["is_author"];
  if (visibility === "members_only" && !actor) return forbidden("work_members_only_guest");
  const restricted = visibility !== "published" && visibility !== "members_only";
  if (restricted && !isAuthor && (visibility === "draft" || actor?.role !== "admin")) {
    return forbidden("work_unpublished");
  }
  if (chapter === "members_only" && actor) return pass(actor, "chapter_members_only");
  if (chapter && chapter !== "published")
    return isAuthor ? pass(actor, "chapter_author") : forbidden("chapter_unpublished");
  if (restricted) return pass(actor, "work_unpublished_author");
  return pass(actor, visibility === "members_only" ? "work_members_only" : "work_public");
}

/**
 * Cache Components can commit a 200 static shell before a page-level
 * `notFound()`/`redirect()` runs. These routes therefore need a first-byte
 * decision in the proxy as well: unknown public slugs are real 404s, and main
 * event slugs move to the canonical edition route before any HTML is sent.
 */
async function gateContentRoutes(
  client: LibsqlClient,
  pathname: string,
  search: string,
  actor: ProxyActor | null,
): Promise<ProxyDecision | null> {
  const segments = segmentsOf(pathname);
  const root = segments[0];
  if (
    (root === "events" || root === "powlshaw") &&
    segments[1] === "current" &&
    segments.length === 2
  )
    return pass(actor, "current_volume");
  if (root === "events" && segments.length === 2) {
    const slug = decodePathSegment(segments[1]!);
    const result = await client.execute({
      sql: "SELECT category, slug, status, edition_number,(round_code IS NOT NULL AND EXISTS(SELECT 1 FROM events peer WHERE peer.category='powlshaw_main' AND peer.edition_number=events.edition_number AND peer.taken_down_at IS NULL AND peer.status<>'archived')) AS live_round FROM events WHERE slug = ? AND taken_down_at IS NULL LIMIT 1",
      args: [slug],
    });
    const event = result.rows[0];
    if (!event) return deny(404, "event_not_found", { noindex: true });
    if (event["category"] === "powlshaw_main") {
      if (event["status"] !== "archived" || event["live_round"]) {
        const params = new URLSearchParams(search);
        params.set("e", slug);
        return publicRedirect(`/powlshaw/current?${params}`, "main_event_redirect");
      }
      const target =
        event["edition_number"] === null || event["edition_number"] === undefined
          ? String(event["slug"])
          : String(event["edition_number"]);
      return publicRedirect(
        `/powlshaw/${encodeURIComponent(target)}${search}`,
        "main_event_redirect",
      );
    }
    return pass(actor, "event_public");
  }

  if (root === "powlshaw" && segments.length === 2) {
    const edition = segments[1]!;
    const numeric = /^\d+$/u.test(edition);
    const result = await client.execute({
      sql: `SELECT 1 FROM events
             WHERE category = 'powlshaw_main' AND taken_down_at IS NULL
               AND ${numeric ? "edition_number" : "slug"} = ? LIMIT 1`,
      args: [numeric ? Number.parseInt(edition, 10) : decodePathSegment(edition)],
    });
    return result.rows.length > 0
      ? pass(actor, "powlshaw_edition")
      : deny(404, "edition_not_found", { noindex: true });
  }

  if (root === "reviews" && segments.length === 2) {
    const result = await client.execute({
      sql: "SELECT 1 FROM events WHERE slug = ? AND taken_down_at IS NULL LIMIT 1",
      args: [decodePathSegment(segments[1]!)],
    });
    return result.rows.length > 0
      ? pass(actor, "reviews_event_public")
      : deny(404, "reviews_event_not_found", { noindex: true });
  }

  if (root === "salon" && segments[1] === "threads" && segments.length === 3) {
    const result = await client.execute({
      sql: "SELECT visibility FROM salon_posts WHERE id = ? AND deleted_at IS NULL LIMIT 1",
      args: [decodePathSegment(segments[2]!)],
    });
    const post = result.rows[0];
    if (!post || (post["visibility"] === "members_only" && actor === null)) {
      return deny(404, "salon_thread_not_found", { noindex: true });
    }
    return pass(actor, "salon_thread_public");
  }

  if (root === "past") {
    if (segments[1] === "post" && segments.length === 3) {
      const slug = decodePathSegment(segments[2]!);
      const result = await client.execute({
        sql: "SELECT 1 FROM works WHERE slug = ? AND visibility = 'published' LIMIT 1",
        args: [slug],
      });
      return result.rows.length > 0
        ? pass(actor, "past_post_public", { noindex: true })
        : deny(404, "past_post_not_found", { noindex: true });
    }
    return pass(actor, "past_public", { noindex: true });
  }

  return null;
}

function decodePathSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

async function gateReading(
  client: LibsqlClient,
  pathname: string,
  search: string,
  actor: ProxyActor | null,
): Promise<ProxyDecision | null> {
  if (!matchesPrefix(pathname, "/reading")) return null;
  const segments = segmentsOf(pathname);
  const slug = segments[1];
  // V6 `00-master §4.3`: `/reading` hall & `/reading/[slug]` overview (book metadata +
  // public essays) are public-readable; private progress matrix isolates inside Suspense.
  if (!slug) {
    return pass(actor, "reading_index");
  }

  const chapterSegment = segments[2];
  if (
    chapterSegment === undefined ||
    chapterSegment === "essays" ||
    chapterSegment === "annotations"
  ) {
    if (chapterSegment === "essays" && segments[3] === "new" && !actor) {
      return loginRedirect(pathname, search, false);
    }
    const overview = await client.execute({
      sql: `SELECT b.status, ${readingOverviewSql()} AS can_view FROM reading_books b
            LEFT JOIN users viewer ON viewer.id = ?
            LEFT JOIN reading_enrollments enr ON enr.book_id=b.id AND enr.user_id=viewer.id
            WHERE b.slug = ? LIMIT 1`,
      args: [actor?.id ?? null, slug],
    });
    const book = overview.rows[0];
    if (!book) return deny(404, "reading_book_not_found", { noindex: true });
    if (book["status"] === "taken_down") return forbidden("reading_book_taken_down");
    if (!Number(book["can_view"])) return deny(404, "reading_book_not_found", { noindex: true });
    return pass(actor, "reading_overview");
  }
  if (!actor) return forbidden("reading_guest");
  const chapterIndex =
    chapterSegment && /^\d+$/.test(chapterSegment) ? Number(chapterSegment) : null;
  if (chapterIndex !== null && !Number.isSafeInteger(chapterIndex)) {
    return deny(404, "reading_chapter_invalid", { noindex: true });
  }
  const result = await client.execute({
    sql: `SELECT b.status, enr.id AS enrollment_id,
                 ${readingBodySql()} AS can_read
            FROM reading_books b
            JOIN users viewer ON viewer.id = ?
            LEFT JOIN reading_enrollments enr ON enr.book_id = b.id AND enr.user_id = viewer.id
           WHERE b.slug = ? LIMIT 1`,
    args: [actor.id, slug],
  });
  const row = result.rows[0];
  if (!row) return deny(404, "reading_book_not_found", { noindex: true });
  if (row["status"] === "taken_down") return forbidden("reading_book_taken_down");
  const enrolled = row["enrollment_id"] !== null;
  if (Number(row["can_read"]) !== 1) {
    return forbidden("reading_not_enrolled");
  }
  return pass(actor, enrolled ? "reading_enrolled" : "reading_concluded_readonly");
}

/**
 * Evaluates the authoritative first-byte gate for a request path.
 * Writes must still call getSession() in their handlers; this only routes pages.
 */
export async function evaluateGate(input: GateInput): Promise<ProxyDecision> {
  const { client, pathname, sessionToken, nowSeconds } = input;
  const search = input.search ?? "";
  let actor: ProxyActor | null = null;
  let invalidSession = false;

  try {
    if (sessionToken) {
      actor = await resolveProxyActor(client, sessionToken, nowSeconds);
      invalidSession = actor === null;
    }
  } catch {
    if (isFailClosedPath(pathname)) return deny(503, "db_unavailable_fail_closed");
    return pass(null, "db_unavailable_public");
  }

  const clearCookies = invalidSession;
  try {
    const desk = await gateDesk(client, pathname, search, actor);
    if (desk) {
      if (desk.kind === "pass") desk.clearCookies = clearCookies;
      if (desk.kind === "redirect") desk.clearCookies = clearCookies;
      return desk;
    }

    const content = await gateContentRoutes(client, pathname, search, actor);
    if (content) return { ...content, clearCookies } as ProxyDecision;

    const reading = await gateReading(client, pathname, search, actor);
    if (reading) return { ...reading, clearCookies } as ProxyDecision;

    const works = await gateWorks(client, pathname, actor);
    if (works) return { ...works, clearCookies } as ProxyDecision;

    return pass(actor, "public", { clearCookies });
  } catch {
    if (isFailClosedPath(pathname)) return deny(503, "db_unavailable_fail_closed");
    return pass(actor, "db_unavailable_public", { clearCookies });
  }
}
