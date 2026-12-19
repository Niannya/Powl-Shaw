import type { StudioChapterRecord } from "@/components/studio/draft-document";
import "server-only";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import {
  WORK_SELF_WITHDRAW_WINDOW_MINUTES,
  workTypographyConfigSchema,
  type PublicWorkBgmDto,
  type PublicWorkSidenoteDto,
  type WorkLayout,
  type WorkTypographyConfigDto,
  type WorkVisibility,
} from "@powlshaw/contracts";
import { eventAllowsIntake } from "@/server/events/lifecycle";
import { getDatabase } from "@/server/db";
import { getSessionActor, SESSION_COOKIE, type SessionActor } from "@/server/auth/session";
import { listInviteCodes, type InviteCodeRecord } from "@/server/auth/admin";
import { listOwnClaims, type OwnPenNameClaim } from "@/server/auth/claims";
import { parseClaimProofMeta } from "@/server/auth/claims";
import { manuscriptAccess } from "@/server/works/manuscript-access";
import { canSelfWithdrawWork } from "@/server/works/withdraw";

type Row = Record<string, unknown>;

function str(row: Row, key: string): string {
  const v = row[key];
  return typeof v === "string" ? v : "";
}

function nullableStr(row: Row, key: string): string | null {
  const v = row[key];
  return typeof v === "string" && v.length > 0 ? v : null;
}

function num(row: Row, key: string): number {
  const v = row[key];
  return typeof v === "number" ? v : Number(v ?? 0) || 0;
}

function acceptsSubmissions(row: Row) {
  return eventAllowsIntake({
    status: str(row, "status"),
    intake_open: row["intake_open"] === null ? null : num(row, "intake_open"),
  });
}

export async function getOptionalServerActor(): Promise<SessionActor | null> {
  await connection();
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE)?.value ?? null;
  if (!token) return null;
  const handle = await getDatabase();
  return getSessionActor(handle.client, token);
}

export async function requireDeskActor(nextPath = "/desk"): Promise<SessionActor> {
  const actor = await getOptionalServerActor();
  if (!actor) {
    redirect(`/login?next=${encodeURIComponent(nextPath)}`);
  }
  return actor;
}

function projectProfileSlug(row: Row): { readonly profileSlug?: string } {
  const slug = str(row, "profile_slug").trim();
  return /^[a-z0-9_-]{2,32}$/u.test(slug) ? { profileSlug: slug } : {};
}

export interface DeskAuthorSummary {
  readonly id: string;
  readonly slug: string;
  readonly displayName: string;
  readonly linkVisibility: "public_grouped" | "strictly_isolated";
  readonly profileSlug?: string;
}

export interface DeskWorkSummary {
  readonly id: string;
  readonly slug: string;
  readonly title: string;
  readonly motifTag: string;
  readonly visibility: WorkVisibility;
  readonly structureMode: "single" | "multi_chapter";
  readonly layoutPreset: WorkLayout;
  readonly wordCount: number;
  readonly version: number;
  readonly updatedAt: string;
  readonly initialPublishedAt: string | null;
  readonly canSelfWithdraw: boolean;
  readonly isOwner: boolean;
  readonly authorNames: readonly string[];
  readonly canReleaseBody: boolean;
  readonly canRevealBylines: boolean;
}

export interface DeskOverviewData {
  readonly actor: SessionActor;
  readonly authors: readonly DeskAuthorSummary[];
  readonly works: readonly DeskWorkSummary[];
  readonly claims: readonly OwnPenNameClaim[];
}

export async function loadDeskOverviewData(
  actor: SessionActor,
  includeWorks = true,
): Promise<DeskOverviewData> {
  const handle = await getDatabase();
  const client = handle.client;

  const [authorsRes, worksRes, claims] = await Promise.all([
    client.execute({
      sql: `SELECT a.id, a.slug, a.display_name, a.link_visibility,
                   u.public_profile_slug AS profile_slug
              FROM authors a
              LEFT JOIN users u ON u.id = a.claimed_by_user_id
                              AND u.status = 'active' AND u.is_active = 1
             WHERE a.claimed_by_user_id = ?
             ORDER BY a.created_at ASC, a.id ASC`,
      args: [actor.id],
    }),
    !includeWorks
      ? { rows: [] }
      : client.execute({
          sql: `SELECT DISTINCT w.id, w.slug, w.title, w.motif_tag, w.visibility,
                            w.structure_mode, w.layout_preset, w.word_count,
                            w.version, COALESCE(w.content_updated_at, w.created_at) AS updated_at,
                            w.initial_published_at, w.draft_owner_user_id
              FROM works w
              LEFT JOIN work_authors wa ON wa.work_id = w.id
              LEFT JOIN authors a ON a.id = wa.author_id
             WHERE a.claimed_by_user_id = ? OR (w.visibility='draft' AND w.draft_owner_user_id = ?)
             ORDER BY COALESCE(w.content_updated_at, w.created_at) DESC, w.id DESC`,
          args: [actor.id, actor.id],
        }),
    listOwnClaims(client, actor.id),
  ]);

  const authors: DeskAuthorSummary[] = authorsRes.rows.map((row) => ({
    id: str(row, "id"),
    slug: str(row, "slug"),
    displayName: str(row, "display_name"),
    linkVisibility:
      str(row, "link_visibility") === "strictly_isolated" ? "strictly_isolated" : "public_grouped",
    ...projectProfileSlug(row),
  }));

  const workIds = worksRes.rows.map((row) => str(row, "id"));
  const authorNamesByWork = new Map<string, string[]>();
  const ownerClaimedByWork = new Map<string, string | null>();
  const foreignCredits = new Set<string>();
  const creditCountByWork = new Map<string, number>();
  const revealedCountByWork = new Map<string, number>();
  if (workIds.length > 0) {
    const creditsRes = await client.execute({
      sql: `SELECT wa.work_id, a.display_name, wa.role, a.claimed_by_user_id, wa.is_revealed
              FROM work_authors wa
              JOIN authors a ON a.id = wa.author_id
             WHERE wa.work_id IN (SELECT value FROM json_each(?))
             ORDER BY wa.sort_order ASC, wa.id ASC`,
      args: [JSON.stringify(workIds)],
    });
    for (const row of creditsRes.rows) {
      const workId = str(row, "work_id");
      const list = authorNamesByWork.get(workId) ?? [];
      const ownCredit = nullableStr(row, "claimed_by_user_id") === actor.id;
      if (!ownCredit) foreignCredits.add(workId);
      if (ownCredit || num(row, "is_revealed") === 1) list.push(str(row, "display_name"));
      authorNamesByWork.set(workId, list);
      if (str(row, "role") === "owner") {
        ownerClaimedByWork.set(workId, nullableStr(row, "claimed_by_user_id"));
      }
      if (num(row, "is_revealed") === 1) {
        const current = revealedCountByWork.get(workId) ?? 0;
        revealedCountByWork.set(workId, current + 1);
      }
      const total = creditCountByWork.get(workId) ?? 0;
      creditCountByWork.set(workId, total + 1);
    }
  }

  const cutoff = Date.now() - WORK_SELF_WITHDRAW_WINDOW_MINUTES * 60_000;
  const recent = worksRes.rows
    .filter(
      (row) =>
        (row["visibility"] === "published" || row["visibility"] === "members_only") &&
        Date.parse(str(row, "initial_published_at")) >= cutoff &&
        ownerClaimedByWork.get(str(row, "id")) === actor.id,
    )
    .map((row) => str(row, "id"));
  // Every review of this manuscript already implies a submission, including withdrawn entries.
  const withdrawable = new Set(
    recent.length
      ? (
          await client.execute({
            sql: `SELECT value AS id FROM json_each(?) AS candidate
 WHERE NOT EXISTS (SELECT 1 FROM event_submissions WHERE work_id=candidate.value)
 AND NOT EXISTS (SELECT 1 FROM comments WHERE work_id=candidate.value AND deleted_at IS NULL)
 AND NOT EXISTS (SELECT 1 FROM work_marks WHERE target_type='work' AND target_id=candidate.value)`,
            args: [JSON.stringify(recent)],
          })
        ).rows.map((row) => str(row, "id"))
      : [],
  );
  const works: DeskWorkSummary[] = worksRes.rows.map((row) => {
    const id = str(row, "id");
    const canSelfWithdraw = withdrawable.has(id);
    const owner =
      ownerClaimedByWork.get(id) === actor.id ||
      (row["visibility"] === "draft" && row["draft_owner_user_id"] === actor.id);
    const visibility = str(row, "visibility") as WorkVisibility;
    const totalCredits = creditCountByWork.get(id) ?? 0;
    const revealedCredits = revealedCountByWork.get(id) ?? 0;
    return {
      id,
      slug: str(row, "slug"),
      title: str(row, "title"),
      motifTag: str(row, "motif_tag"),
      visibility: str(row, "visibility") as WorkVisibility,
      structureMode: str(row, "structure_mode") === "multi_chapter" ? "multi_chapter" : "single",
      layoutPreset: (str(row, "layout_preset") || "classic_book") as WorkLayout,
      wordCount: num(row, "word_count"),
      version: num(row, "version") || 1,
      updatedAt: str(row, "updated_at"),
      initialPublishedAt: nullableStr(row, "initial_published_at"),
      canSelfWithdraw,
      isOwner: owner,
      authorNames: authorNamesByWork.get(id) ?? [],
      canReleaseBody: visibility === "submitted_sealed" && owner,
      canRevealBylines:
        visibility === "published" &&
        totalCredits > revealedCredits &&
        owner &&
        !foreignCredits.has(id),
    };
  });

  return { actor, authors, works, claims };
}

export interface StudioEventOption {
  readonly slug: string;
  readonly title: string;
  readonly status: string;
  readonly tracks: readonly { readonly slug: string; readonly name: string }[];
}

export interface StudioRevisionRecord {
  readonly id: string;
  readonly chapterId: string | null;
  readonly version: number;
  readonly isMilestone: boolean;
  readonly changeNote: string;
  readonly snapshotHtml: string;
  readonly snapshotRawCss: string;
  readonly createdAt: string;
}

export interface StudioDraftRecord {
  readonly chapterId: string | null;
  readonly baseVersion: number;
  readonly draftTitle: string;
  readonly draftDocJson: string | null;
  readonly draftRawCss: string;
  readonly draftSidenotesJson: string;
  readonly updatedAt: string;
}

export interface StudioInitialData {
  readonly actor: SessionActor;
  readonly ownAuthors: readonly DeskAuthorSummary[];
  readonly events: readonly StudioEventOption[];
  readonly existingWork: {
    readonly id: string;
    readonly slug: string;
    readonly slugLocked: boolean;
    readonly title: string;
    readonly subtitleHook: string;
    readonly motifTag: string;
    readonly structureMode: "single" | "multi_chapter";
    readonly contentHtml: string;
    readonly contentDocJson: string | null;
    readonly rawCustomCss: string;
    readonly layoutPreset: WorkLayout;
    readonly typographyConfig: WorkTypographyConfigDto;
    readonly colorSchemePolicy: "follow_site" | "light_only" | "custom_only";
    readonly visibility: WorkVisibility;
    readonly allowRobotsIndex: boolean;
    readonly version: number;
    readonly authorSlugs: readonly string[];
    readonly sidenotes: readonly PublicWorkSidenoteDto[];
    readonly bgm: PublicWorkBgmDto | null;
    readonly submissions: readonly {
      eventSlug: string;
      eventTitle: string;
      trackSlug: string;
      trackName: string;
      canWithdraw: boolean;
    }[];
    readonly hiddenCredits: boolean;
    readonly otherCredits: number;
    readonly isOwner: boolean;
    readonly folioListed: boolean;
    readonly folioStatus: "completed" | "serializing" | "wip";
    readonly canSelfWithdraw: boolean;
    readonly chapters: readonly StudioChapterRecord[];
    readonly drafts: readonly StudioDraftRecord[];
    readonly revisions: readonly StudioRevisionRecord[];
  } | null;
}

function parseSidenotes(raw: string): PublicWorkSidenoteDto[] {
  try {
    const parsed: unknown = JSON.parse(raw || "[]");
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is PublicWorkSidenoteDto =>
        typeof item === "object" &&
        item !== null &&
        typeof (item as Record<string, unknown>)["id"] === "string" &&
        typeof (item as Record<string, unknown>)["contentHtml"] === "string",
    );
  } catch {
    return [];
  }
}

function parseBgm(raw: string | null): PublicWorkBgmDto | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      typeof (parsed as Record<string, unknown>)["title"] === "string"
    ) {
      const rec = parsed as Record<string, unknown>;
      return {
        title: String(rec["title"] ?? ""),
        artist: String(rec["artist"] ?? ""),
        lyricQuote: String(rec["lyricQuote"] ?? ""),
      };
    }
    return null;
  } catch {
    return null;
  }
}

export async function loadStudioInitialData(
  actor: SessionActor,
  workId: string | null,
): Promise<StudioInitialData | null> {
  const handle = await getDatabase();
  const client = handle.client;

  const [authorsRes, eventsRes, tracksRes] = await Promise.all([
    client.execute({
      sql: `SELECT a.id, a.slug, a.display_name, a.link_visibility,
                   u.public_profile_slug AS profile_slug
              FROM authors a
              LEFT JOIN users u ON u.id = a.claimed_by_user_id
                              AND u.status = 'active' AND u.is_active = 1
             WHERE a.claimed_by_user_id = ?
             ORDER BY a.created_at ASC, a.id ASC`,
      args: [actor.id],
    }),
    client.execute({
      sql: `SELECT id, slug,
                   CASE
                     WHEN round_code IS NOT NULL AND trim(round_code) <> '' AND instr(title, round_code) = 0
                     THEN title || '·' || round_code
                     ELSE title
                   END AS title,
                   status, intake_open
              FROM events WHERE taken_down_at IS NULL ORDER BY created_at DESC`,
      args: [],
    }),
    client.execute({
      sql: `SELECT event_id, slug, name FROM event_tracks WHERE is_tea_room=0
             ORDER BY is_out_of_comp_bucket ASC,sort_order ASC, id ASC`,
      args: [],
    }),
  ]);

  const ownAuthors: DeskAuthorSummary[] = authorsRes.rows.map((row) => ({
    id: str(row, "id"),
    slug: str(row, "slug"),
    displayName: str(row, "display_name"),
    linkVisibility:
      str(row, "link_visibility") === "strictly_isolated" ? "strictly_isolated" : "public_grouped",
    ...projectProfileSlug(row),
  }));

  const rawTracksByEvent = new Map<string, Row[]>();
  for (const row of tracksRes.rows) {
    const eventId = str(row, "event_id");
    const raw = rawTracksByEvent.get(eventId) ?? [];
    raw.push(row);
    rawTracksByEvent.set(eventId, raw);
  }

  const events: StudioEventOption[] = eventsRes.rows
    .filter((row) => acceptsSubmissions(row) && rawTracksByEvent.has(str(row, "id")))
    .map((row) => ({
      slug: str(row, "slug"),
      title: str(row, "title"),
      status: str(row, "status"),
      tracks: (rawTracksByEvent.get(str(row, "id")) ?? []).map((track) => ({
        slug: str(track, "slug"),
        name: str(track, "name"),
      })),
    }));

  if (!workId) {
    return { actor, ownAuthors, events, existingWork: null };
  }

  const access = await manuscriptAccess(client, workId, actor.id);
  if (!access) return null;
  const owned = access === "owner";

  const workRes = await client.execute({
    sql: `SELECT * FROM works WHERE id = ? LIMIT 1`,
    args: [workId],
  });
  const workRow = workRes.rows[0];
  if (!workRow) return null;

  const [creditsRes, chaptersRes, draftsRes, revisionsRes, subRes, canSelfWithdraw] =
    await Promise.all([
      client.execute({
        sql: `SELECT a.slug,a.claimed_by_user_id,wa.is_revealed
                FROM work_authors wa
                JOIN authors a ON a.id = wa.author_id
               WHERE wa.work_id = ?
               ORDER BY wa.sort_order ASC, wa.id ASC`,
        args: [workId],
      }),
      client.execute({
        sql: `SELECT id, slug, title, sort_order, content_html, content_doc_json, sidenotes_json, visibility
                FROM work_chapters
               WHERE work_id = ? AND (?=1 OR (visibility IN ('published','members_only') AND ?='multi_chapter'))
               ORDER BY sort_order ASC, id ASC`,
        args: [workId, owned ? 1 : 0, str(workRow, "structure_mode")],
      }),
      client.execute({
        sql: `SELECT chapter_id, base_version, draft_title, draft_doc_json, draft_raw_css, draft_sidenotes_json, updated_at
                FROM work_drafts
               WHERE work_id = ? AND editor_user_id = ?
               ORDER BY updated_at DESC`,
        args: [workId, actor.id],
      }),
      client.execute({
        sql: `SELECT id, chapter_id, is_milestone, change_note, snapshot_html, snapshot_raw_custom_css, created_at
                FROM work_revisions
               WHERE work_id = ? AND (?=1 OR editor_user_id=?)
               ORDER BY created_at DESC, id DESC
               LIMIT 30`,
        args: [workId, owned ? 1 : 0, actor.id],
      }),
      client.execute({
        sql: `SELECT e.status,e.intake_open,e.slug AS event_slug, CASE WHEN e.category='powlshaw_main' AND e.round_code IS NOT NULL THEN e.title || '·' || e.round_code ELSE e.title END AS event_title, t.slug AS track_slug, t.name AS track_name
                FROM event_submissions es
                JOIN events e ON e.id = es.event_id
                LEFT JOIN event_tracks t ON t.id = es.track_id
               WHERE es.work_id = ? AND es.advancement_status <> 'withdrawn' AND e.taken_down_at IS NULL
               ORDER BY e.created_at DESC,e.id`,
        args: [workId],
      }),
      canSelfWithdrawWork(client, workId, actor.id),
    ]);

  let typographyConfig: WorkTypographyConfigDto;
  try {
    typographyConfig = workTypographyConfigSchema.parse(
      JSON.parse(str(workRow, "typography_config_json") || "{}"),
    );
  } catch {
    typographyConfig = workTypographyConfigSchema.parse({});
  }

  const hiddenCredits = creditsRes.rows.some((row) => num(row, "is_revealed") === 0);
  const privateRoot = !owned && workRow["structure_mode"] === "multi_chapter";
  const cssVisible = owned || (!hiddenCredits && typographyConfig.shareCustomCssSource);
  const visibility = (str(workRow, "visibility") || "draft") as WorkVisibility;
  const slugLocked =
    nullableStr(workRow, "initial_published_at") !== null ||
    visibility === "published" ||
    visibility === "submitted_sealed";

  return {
    actor,
    ownAuthors,
    events,
    existingWork: {
      id: str(workRow, "id"),
      slug: str(workRow, "slug"),
      slugLocked,
      title: str(workRow, "title"),
      subtitleHook: str(workRow, "subtitle_hook"),
      motifTag: str(workRow, "motif_tag"),
      structureMode:
        str(workRow, "structure_mode") === "multi_chapter" ? "multi_chapter" : "single",
      contentHtml: privateRoot ? "" : str(workRow, "content_html"),
      contentDocJson: privateRoot ? null : nullableStr(workRow, "content_doc_json"),
      rawCustomCss: cssVisible ? str(workRow, "raw_custom_css") : "",
      layoutPreset: (str(workRow, "layout_preset") || "classic_book") as WorkLayout,
      typographyConfig,
      colorSchemePolicy:
        (str(workRow, "color_scheme_policy") as "follow_site" | "light_only" | "custom_only") ||
        "follow_site",
      visibility,
      allowRobotsIndex: num(workRow, "allow_robots_index") === 1,
      version: num(workRow, "version") || 1,
      authorSlugs: creditsRes.rows
        .filter((row) => !owned || row["claimed_by_user_id"] === actor.id)
        .map((row) => str(row, "slug")),
      hiddenCredits,
      otherCredits: creditsRes.rows.filter((row) => row["claimed_by_user_id"] !== actor.id).length,
      sidenotes: privateRoot ? [] : parseSidenotes(str(workRow, "sidenotes_json")),
      bgm: parseBgm(nullableStr(workRow, "bgm_meta_json")),
      submissions: subRes.rows.map((row) => ({
        eventSlug: str(row, "event_slug"),
        eventTitle: str(row, "event_title"),
        trackSlug: str(row, "track_slug"),
        trackName: str(row, "track_name"),
        canWithdraw: owned && !hiddenCredits && acceptsSubmissions(row),
      })),
      isOwner: owned,
      folioListed: num(workRow, "folio_listed") === 1,
      folioStatus:
        (str(workRow, "folio_status") as "completed" | "serializing" | "wip") || "completed",
      canSelfWithdraw,
      chapters: chaptersRes.rows.map((row) => ({
        id: str(row, "id"),
        slug: str(row, "slug"),
        title: str(row, "title"),
        sortOrder: num(row, "sort_order"),
        contentHtml: str(row, "content_html"),
        contentDocJson: nullableStr(row, "content_doc_json"),
        sidenotes: parseSidenotes(str(row, "sidenotes_json")),
        visibility: str(row, "visibility"),
      })),
      drafts: draftsRes.rows.map((row) => ({
        chapterId: nullableStr(row, "chapter_id"),
        baseVersion: num(row, "base_version") || 1,
        draftTitle: str(row, "draft_title"),
        draftDocJson: nullableStr(row, "draft_doc_json"),
        draftRawCss: cssVisible ? str(row, "draft_raw_css") : "",
        draftSidenotesJson: str(row, "draft_sidenotes_json"),
        updatedAt: str(row, "updated_at"),
      })),
      revisions: revisionsRes.rows.map((row, idx, all) => ({
        id: str(row, "id"),
        chapterId: nullableStr(row, "chapter_id"),
        version: all.length - idx,
        isMilestone: num(row, "is_milestone") === 1,
        changeNote: str(row, "change_note"),
        snapshotHtml: str(row, "snapshot_html"),
        snapshotRawCss: owned ? str(row, "snapshot_raw_custom_css") : "",
        createdAt: str(row, "created_at"),
      })),
    },
  };
}

export interface AdminClaimRecord {
  readonly id: string;
  readonly workTitles: readonly string[];
  readonly own: boolean;
  readonly applicantUsername: string;
  readonly authorSlug: string;
  readonly authorDisplayName: string;
  readonly preferredPenName: string | null;
  readonly requestedLinkVisibility: "public_grouped" | "strictly_isolated";
  readonly proofNote: string;
  readonly status: "pending" | "approved" | "rejected";
  readonly createdAt: string;
}

export interface AdminUserRecord {
  readonly id: string;
  readonly grants: readonly import("@powlshaw/contracts").GrantKey[];
  readonly username: string;
  readonly role: "member" | "curator" | "admin";
  readonly status: "active" | "suspended" | "deactivated";
  readonly requirePreReview: boolean;
  readonly createdAt: string;
}

export interface AdminWorkCreditRecord {
  readonly creditId: string;
  readonly authorId: string;
  readonly authorSlug: string;
  readonly displayName: string;
  readonly role: "owner" | "coauthor";
  readonly isRevealed: boolean;
  readonly claimedByUserId: string | null;
  readonly claimedUsername: string | null;
  readonly isClaimable: boolean;
}

export interface AdminWorkRecord {
  readonly id: string;
  readonly slug: string;
  readonly title: string;
  readonly visibility: WorkVisibility;
  readonly updatedAt: string;
  readonly canEdit: boolean;
  readonly credits: readonly AdminWorkCreditRecord[];
}

export interface AdminAssignableUser {
  readonly id: string;
  readonly username: string;
  readonly nickname: string;
  readonly penNames: readonly { readonly slug: string; readonly displayName: string }[];
}

export interface AdminPageInfo {
  readonly page: number;
  readonly pages: number;
  readonly matched: number;
  readonly total: number;
  readonly query: string;
}

const ADMIN_PAGE_SIZE = 30;
function adminPage(page: number, total: number, matched = total, query = ""): AdminPageInfo {
  const pages = Math.max(1, Math.ceil(matched / ADMIN_PAGE_SIZE));
  return {
    page: Number.isSafeInteger(page) && page > 0 ? Math.min(page, pages) : 1,
    pages,
    matched,
    total,
    query,
  };
}

export interface AdminConsoleData {
  readonly tab: "invites" | "takedown" | "claims" | "users";
  readonly claimPage: AdminPageInfo;
  readonly pendingClaims: number;
  readonly workPage: AdminPageInfo;
  readonly members: boolean;
  readonly moderation: boolean;
  readonly actor: SessionActor;
  readonly invites: readonly InviteCodeRecord[];
  readonly claims: readonly AdminClaimRecord[];
  readonly users: readonly AdminUserRecord[];
  readonly works: readonly AdminWorkRecord[];
  readonly assignableUsers: readonly AdminAssignableUser[];
}

export async function loadAdminConsoleData(
  actor: SessionActor,
  params: {
    tab?: string | string[];
    q?: string | string[];
    page?: string | string[];
  } = {},
): Promise<AdminConsoleData | null> {
  const { hasGrant } = await import("@/server/auth/management");
  const handle = await getDatabase();
  const client = handle.client;

  const [members, moderation] = await Promise.all([
    hasGrant(client, actor.id, "members"),
    hasGrant(client, actor.id, "moderation"),
  ]);
  if (!members && !moderation) return null;
  const tab =
    !members || (moderation && params.tab === "takedown")
      ? "takedown"
      : params.tab === "claims" || params.tab === "users"
        ? params.tab
        : "invites";
  const page = typeof params.page === "string" ? Number(params.page) : 1;
  const query =
    tab === "takedown" && typeof params.q === "string" ? params.q.trim().slice(0, 200) : "";
  // Literal substring search across title, slug, credited display name, or linked username.
  const workScope = "w.visibility IN ('published', 'members_only')";
  const matches = `(instr(lower(w.title),lower(?)) > 0
    OR instr(lower(w.slug),lower(?)) > 0
    OR EXISTS (
      SELECT 1 FROM work_authors wa
      JOIN authors a ON a.id = wa.author_id
      LEFT JOIN users u ON u.id = a.claimed_by_user_id
      WHERE wa.work_id = w.id AND wa.is_revealed = 1
        AND (instr(lower(a.display_name),lower(?)) > 0 OR instr(lower(COALESCE(u.username,'')),lower(?)) > 0)
    ))`;
  const [claimCount, workCount] = await Promise.all([
    members
      ? client.execute(
          "SELECT COUNT(*) AS total,COUNT(*) FILTER (WHERE status='pending') AS pending FROM pen_name_claims",
        )
      : null,
    moderation
      ? client.execute({
          sql:
            "SELECT COUNT(*) AS total, COUNT(*) FILTER (WHERE " +
            matches +
            ") AS matched FROM works w WHERE " +
            workScope,
          args: [query, query, query, query],
        })
      : null,
  ]);
  const claimPage = adminPage(tab === "claims" ? page : 1, num(claimCount?.rows[0] ?? {}, "total"));
  const workPage = adminPage(
    tab === "takedown" ? page : 1,
    num(workCount?.rows[0] ?? {}, "total"),
    num(workCount?.rows[0] ?? {}, "matched"),
    query,
  );
  const [invites, claimsRes, usersRes, worksRes, assignableUsersRes, assignablePensRes] =
    await Promise.all([
      members ? listInviteCodes(client, 40) : [],
      !members
        ? { rows: [] }
        : client.execute({
            sql: `SELECT c.id,c.user_id,CASE WHEN json_valid(c.target_work_ids_json) = 1 AND json_type(c.target_work_ids_json) = 'array' THEN (SELECT json_group_array(w.title) FROM works w JOIN json_each(c.target_work_ids_json) j ON w.id=j.value WHERE w.visibility IN ('published','members_only')) ELSE '[]' END AS titles, u.username AS applicant_username, a.slug AS author_slug,
                   a.display_name AS author_display_name, c.requested_link_visibility,
                   c.proof_note, c.status, c.created_at
              FROM pen_name_claims c
              JOIN users u ON u.id = c.user_id
              JOIN authors a ON a.id = c.author_id
             ORDER BY CASE WHEN c.status = 'pending' THEN 0 ELSE 1 END ASC,
                      c.created_at DESC,c.id DESC
             LIMIT ? OFFSET ?`,
            args: [ADMIN_PAGE_SIZE, (claimPage.page - 1) * ADMIN_PAGE_SIZE],
          }),
      !members
        ? { rows: [] }
        : client.execute({
            sql: `SELECT (SELECT json_group_array(grant_key) FROM user_grants WHERE user_id=users.id) AS grants,id, username, role, status, require_pre_review, created_at
              FROM users WHERE (?=1 OR (role='member' AND NOT EXISTS(SELECT 1 FROM user_grants g WHERE g.user_id=users.id)))
             ORDER BY created_at DESC, id ASC
             `,
            args: [actor.role === "admin" ? 1 : 0],
          }),
      !moderation
        ? { rows: [] }
        : client.execute({
            sql: `SELECT w.id, w.slug, w.title, w.visibility,
                         COALESCE(w.content_updated_at, w.created_at) AS updated_at,
                         CASE WHEN EXISTS (
                           SELECT 1 FROM work_authors wa WHERE wa.work_id = w.id AND wa.is_revealed = 0
                         ) THEN 0 ELSE 1 END AS all_revealed
              FROM works w
             WHERE ${workScope} AND ${matches}
             ORDER BY COALESCE(w.content_updated_at, w.created_at) DESC, w.id DESC
             LIMIT ? OFFSET ?`,
            args: [
              query,
              query,
              query,
              query,
              ADMIN_PAGE_SIZE,
              (workPage.page - 1) * ADMIN_PAGE_SIZE,
            ],
          }),
      !(moderation && members)
        ? { rows: [] }
        : client.execute({
            sql: `SELECT id, username, profile_nickname FROM users
                   WHERE status = 'active' AND is_active = 1
                   ORDER BY username ASC, id ASC`,
            args: [],
          }),
      !(moderation && members)
        ? { rows: [] }
        : client.execute({
            sql: `SELECT claimed_by_user_id, slug, display_name FROM authors
                   WHERE claimed_by_user_id IS NOT NULL
                     AND link_visibility = 'public_grouped'
                   ORDER BY created_at ASC, id ASC`,
            args: [],
          }),
    ]);

  const workIds = worksRes.rows.map((row) => str(row, "id")).filter(Boolean);
  const creditsByWork = new Map<string, AdminWorkCreditRecord[]>();
  if (workIds.length > 0) {
    const placeholders = workIds.map(() => "?").join(", ");
    const creditsRes = await client.execute({
      sql: `SELECT wa.id AS credit_id, wa.work_id AS work_id, wa.role AS role, wa.is_revealed AS is_revealed,
                   a.id AS author_id, a.slug AS author_slug, a.display_name AS display_name,
                   a.claimed_by_user_id AS claimed_by_user_id, a.is_claimable AS is_claimable,
                   u.username AS claimed_username
              FROM work_authors wa
              JOIN authors a ON a.id = wa.author_id
              LEFT JOIN users u ON u.id = a.claimed_by_user_id
             WHERE wa.work_id IN (${placeholders})
             ORDER BY wa.sort_order ASC, wa.id ASC`,
      args: workIds,
    });
    for (const row of creditsRes.rows) {
      const workId = str(row, "work_id");
      const list = creditsByWork.get(workId) ?? [];
      const revealed = num(row, "is_revealed") === 1;
      // D48/D54: never leak real pen name, author slug, or claimed username on unrevealed blind works.
      list.push({
        creditId: str(row, "credit_id"),
        authorId: revealed ? str(row, "author_id") : "",
        authorSlug: revealed ? str(row, "author_slug") : "",
        displayName: revealed ? str(row, "display_name") : "盲审未揭名",
        role: str(row, "role") === "coauthor" ? "coauthor" : "owner",
        isRevealed: revealed,
        claimedByUserId: revealed ? nullableStr(row, "claimed_by_user_id") : null,
        claimedUsername: revealed ? nullableStr(row, "claimed_username") : null,
        isClaimable: revealed && num(row, "is_claimable") === 1,
      });
      creditsByWork.set(workId, list);
    }
  }

  const pensByUser = new Map<string, { slug: string; displayName: string }[]>();
  for (const row of assignablePensRes.rows) {
    const uid = str(row, "claimed_by_user_id");
    if (!uid) continue;
    const list = pensByUser.get(uid) ?? [];
    list.push({ slug: str(row, "slug"), displayName: str(row, "display_name") });
    pensByUser.set(uid, list);
  }

  const assignableUsers: AdminAssignableUser[] = assignableUsersRes.rows.map((row) => {
    const id = str(row, "id");
    return {
      id,
      username: str(row, "username"),
      nickname: str(row, "profile_nickname"),
      penNames: pensByUser.get(id) ?? [],
    };
  });

  return {
    actor,
    members,
    moderation,
    tab,
    claimPage,
    pendingClaims: num(claimCount?.rows[0] ?? {}, "pending"),
    workPage,
    invites,
    claims: claimsRes.rows.map((row) => {
      const status = str(row, "status");
      const proof = parseClaimProofMeta(str(row, "proof_note"));
      return {
        id: str(row, "id"),
        workTitles: JSON.parse(str(row, "titles") || "[]") as string[],
        own: str(row, "user_id") === actor.id,
        applicantUsername: str(row, "applicant_username"),
        authorSlug: str(row, "author_slug"),
        authorDisplayName: str(row, "author_display_name"),
        preferredPenName: proof.penName,
        requestedLinkVisibility:
          str(row, "requested_link_visibility") === "strictly_isolated"
            ? "strictly_isolated"
            : "public_grouped",
        proofNote: proof.note,
        status: status === "approved" ? "approved" : status === "rejected" ? "rejected" : "pending",
        createdAt: str(row, "created_at"),
      };
    }),
    users: usersRes.rows.map((row) => ({
      id: str(row, "id"),
      grants: JSON.parse(str(row, "grants") || "[]") as import("@powlshaw/contracts").GrantKey[],
      username: str(row, "username"),
      role:
        str(row, "role") === "admin"
          ? "admin"
          : str(row, "role") === "curator"
            ? "curator"
            : "member",
      status:
        str(row, "status") === "suspended"
          ? "suspended"
          : str(row, "status") === "deactivated"
            ? "deactivated"
            : "active",
      requirePreReview: num(row, "require_pre_review") === 1,
      createdAt: str(row, "created_at"),
    })),
    works: worksRes.rows.map((row) => {
      const id = str(row, "id");
      const allRevealed = num(row, "all_revealed") === 1;
      return {
        id,
        slug: str(row, "slug"),
        title: str(row, "title"),
        visibility: str(row, "visibility") as WorkVisibility,
        updatedAt: str(row, "updated_at"),
        canEdit: allRevealed,
        credits: creditsByWork.get(id) ?? [],
      };
    }),
    assignableUsers,
  };
}
