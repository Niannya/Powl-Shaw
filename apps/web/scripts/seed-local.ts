#!/usr/bin/env node
/**
 * seed-local — deterministic local-development fixture for PowlShaw V6 P2.
 *
 * Usage (from the repository root):
 *   node --import ./scripts/ts-run.mjs apps/web/scripts/seed-local.ts [--reset] [--db <url>] [--json]
 *   pnpm --filter @powlshaw/web exec node --import ../../scripts/ts-run.mjs scripts/seed-local.ts [options]
 *
 * The fixture covers identity, works, events, reviews, reading and salon so the
 * P2 UI and query layers can be exercised without touching production data.
 * `--reset` is deliberately limited to local `file:` / `:memory:` databases.
 */
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  createDatabase,
  localDatabaseUrl,
  type LibsqlClient,
} from "../../../packages/db/src/client.ts";
import { migrate } from "../../../packages/db/src/migrate.ts";
import { hashPassword } from "../src/server/auth/password.ts";
import { scopeWorkskinCss } from "../src/lib/server/workskin-sandbox.ts";
import { DEFAULT_EPIGRAPH_POOL } from "../src/config/site-copy.ts";

export const SEED_DEMO_PASSWORD = "powlshaw-demo-2026";

const DAY_MS = 24 * 60 * 60 * 1000;

type SeedArg = string | number | bigint | null;
type SeedRow = Readonly<Record<string, SeedArg>>;

/** Tables cleared by `--reset`, ordered children-before-parents for FK safety. */
export const RESET_TABLE_ORDER = [
  "search_documents_fts",
  "search_documents",
  "margin_bubble_reactions",
  "margin_bubble_replies",
  "margin_bubbles",
  "reading_bookmarks",
  "reading_essays",
  "reading_enrollments",
  "reading_chapters",
  "reading_books",
  "review_seconds",
  "review_postscripts",
  "review_citations",
  "askbox_mutes",
  "askbox_items",
  "reviews",
  "comments",
  "work_marks",
  "work_drafts",
  "work_revisions",
  "work_relations",
  "work_authors",
  "work_chapters",
  "event_match_votes",
  "event_participations",
  "event_submissions",
  "event_match_groups",
  "rule_snapshots",
  "event_judges",
  "event_tracks",
  "events",
  "works",
  "salon_replies",
  "salon_posts",
  "notifications",
  "pen_name_claims",
  "invite_codes",
  "sessions",
  "user_grants",
  "admin_audit_logs",
  "authors",
  "users",
  "media_assets",
  "upload_jobs",
  "bulletins",
  "site_settings",
  "legacy_redirects",
  "auth_rate_limits",
  "action_rate_limits",
  "work_lore_links",
  "lore_revisions",
  "lore_entries",
  "lore_universes",
] as const;

/** Tables reported by the summary. Only tables this fixture writes are listed. */
const SEEDED_TABLES = [
  "users",
  "invite_codes",
  "authors",
  "works",
  "work_chapters",
  "work_authors",
  "work_revisions",
  "work_marks",
  "comments",
  "work_drafts",
  "events",
  "event_tracks",
  "event_judges",
  "event_submissions",
  "reviews",
  "askbox_items",
  "reading_books",
  "reading_chapters",
  "reading_enrollments",
  "reading_essays",
  "salon_posts",
  "salon_replies",
  "site_settings",
] as const;

export interface SeedLocalOptions {
  readonly reset?: boolean;
  readonly now?: Date | string;
}

export interface SeedLocalSummary {
  readonly reset: boolean;
  readonly seededAt: string;
  readonly counts: Readonly<Record<string, number>>;
  readonly totalRows: number;
}

export interface SeedCliOptions {
  readonly reset: boolean;
  readonly json: boolean;
  readonly allowRemote: boolean;
  readonly help: boolean;
  readonly db?: string;
}

export interface SeedGuardOptions {
  readonly reset: boolean;
  readonly allowRemote: boolean;
  readonly nodeEnv?: string;
}

// ---------------------------------------------------------------------------
// Deterministic fixture identities
// ---------------------------------------------------------------------------

const ID = {
  users: {
    admin: "11111111-1111-4111-8111-000000000001",
    curator: "11111111-1111-4111-8111-000000000002",
    lin: "11111111-1111-4111-8111-000000000003",
    shen: "11111111-1111-4111-8111-000000000004",
    muted: "11111111-1111-4111-8111-000000000005",
  },
  authors: {
    lin: "22222222-2222-4222-8222-000000000001",
    linAlias: "22222222-2222-4222-8222-000000000002",
    shen: "22222222-2222-4222-8222-000000000003",
    guestPen: "22222222-2222-4222-8222-000000000004",
    oldPen: "22222222-2222-4222-8222-000000000005",
  },
  invites: {
    exhausted: "33333333-3333-4333-8333-000000000001",
    usable: "33333333-3333-4333-8333-000000000002",
  },
  events: {
    spring: "44444444-4444-4444-8444-000000000001",
    winter: "44444444-4444-4444-8444-000000000002",
  },
  tracks: {
    springLiterary: "55555555-5555-4555-8555-000000000001",
    winterSpecial: "55555555-5555-4555-8555-000000000002",
  },
  judges: {
    qingwu: "66666666-6666-4666-8666-000000000001",
    yehang: "66666666-6666-4666-8666-000000000002",
  },
  works: {
    lanterns: "77777777-7777-4777-8777-000000000001",
    tide: "77777777-7777-4777-8777-000000000002",
    ferry: "77777777-7777-4777-8777-000000000003",
    sealed: "77777777-7777-4777-8777-000000000004",
    map: "77777777-7777-4777-8777-000000000005",
    keepsake: "77777777-7777-4777-8777-000000000006",
  },
  chapters: {
    firstTide: "88888888-8888-4888-8888-000000000001",
    secondTide: "88888888-8888-4888-8888-000000000002",
    thirdTide: "88888888-8888-4888-8888-000000000003",
  },
  workAuthors: {
    lanternsLin: "99999999-9999-4999-8999-000000000001",
    lanternsShen: "99999999-9999-4999-8999-000000000002",
    tideShen: "99999999-9999-4999-8999-000000000003",
    ferryLin: "99999999-9999-4999-8999-000000000004",
    sealedLin: "99999999-9999-4999-8999-000000000005",
    sealedShen: "99999999-9999-4999-8999-000000000006",
    sealedOldPen: "99999999-9999-4999-8999-000000000007",
    mapLin: "99999999-9999-4999-8999-000000000008",
    keepsakeShen: "99999999-9999-4999-8999-000000000009",
  },
  revisions: {
    lanternsFirst: "aaaaaaaa-aaaa-4aaa-8aaa-000000000001",
    lanternsSecond: "aaaaaaaa-aaaa-4aaa-8aaa-000000000002",
    tideFirst: "aaaaaaaa-aaaa-4aaa-8aaa-000000000003",
  },
  marks: {
    linLanterns: "bbbbbbbb-bbbb-4bbb-8bbb-000000000001",
    shenLanterns: "bbbbbbbb-bbbb-4bbb-8bbb-000000000002",
    linSealed: "bbbbbbbb-bbbb-4bbb-8bbb-000000000003",
    linSharedMorning: "bbbbbbbb-bbbb-4bbb-8bbb-000000000004",
  },
  comments: {
    top: "cccccccc-cccc-4ccc-8ccc-000000000001",
    reply: "cccccccc-cccc-4ccc-8ccc-000000000002",
    deleted: "cccccccc-cccc-4ccc-8ccc-000000000003",
  },
  drafts: {
    map: "dddddddd-dddd-4ddd-8ddd-000000000001",
  },
  submissions: {
    springSealed: "eeeeeeee-eeee-4eee-8eee-000000000001",
    winterKeepsake: "eeeeeeee-eeee-4eee-8eee-000000000002",
  },
  reviews: {
    bound: "ffffffff-ffff-4fff-8fff-000000000001",
    free: "ffffffff-ffff-4fff-8fff-000000000002",
  },
  askbox: {
    public: "a1a1a1a1-a1a1-4a1a-8a1a-000000000001",
    held: "a1a1a1a1-a1a1-4a1a-8a1a-000000000002",
  },
  books: {
    sharedMorning: "b1b1b1b1-b1b1-4b1b-8b1b-000000000001",
    withdrawn: "b1b1b1b1-b1b1-4b1b-8b1b-000000000002",
  },
  bookChapters: {
    shore: "b2b2b2b2-b2b2-4b2b-8b2b-000000000001",
    tideVoice: "b2b2b2b2-b2b2-4b2b-8b2b-000000000002",
    withdrawnOnly: "b2b2b2b2-b2b2-4b2b-8b2b-000000000003",
  },
  enrollments: {
    linSharedMorning: "b3b3b3b3-b3b3-4b3b-8b3b-000000000001",
  },
  essays: {
    public: "b4b4b4b4-b4b4-4b4b-8b4b-000000000001",
    members: "b4b4b4b4-b4b4-4b4b-8b4b-000000000002",
  },
  salon: {
    publicPost: "c1c1c1c1-c1c1-4c1c-8c1c-000000000001",
    membersPost: "c1c1c1c1-c1c1-4c1c-8c1c-000000000002",
    reply: "c2c2c2c2-c2c2-4c2c-8c2c-000000000001",
  },
} as const;

/**
 * Every fixed id this fixture writes. The launch gate (`db-bootstrap.ts`) uses
 * the exact list to prove a database holds no demo rows; keep it derived from
 * `ID` so the two can never drift.
 */
export const DEMO_ROW_IDS: readonly string[] = Object.freeze([
  ...(Object.values(ID) as readonly Record<string, string>[]).flatMap((group) =>
    Object.values(group),
  ),
  // Legacy fixture ids written by packages/db/src/scripts/seed-local.ts
  "seed-admin",
  "seed-author",
  "seed-work",
]);

const LANTERN_RAW_CSS = `/* 作者手记：灯影偏左，请勿居中。 */
.lantern {
  position: fixed;
  inset-inline-start: 1rem;
  transform: rotate(-1.2deg);
  z-index: 99;
}
.lantern-note::after {
  content: "灯";
}
`;

const LANTERN_TYPOGRAPHY = JSON.stringify({
  displayFont: "genryumin",
  bodyFont: "source_han_serif",
  measureWidth: "standard_40",
  indentMode: "cjk_indent",
  fleuronStyle: "ivy",
  shareCustomCssSource: true,
});

// ---------------------------------------------------------------------------
// Guards and CLI parsing
// ---------------------------------------------------------------------------

export function isLocalDatabaseUrl(url: string): boolean {
  const value = url.trim();
  return value.startsWith("file:") || value === ":memory:";
}

/** `--reset` may only ever wipe a local development database. */
export function assertResetAllowed(url: string, reset: boolean): void {
  if (reset && !isLocalDatabaseUrl(url)) {
    throw new Error(
      "seed-local: --reset is only allowed for a local file: or :memory: database; refusing to reset a remote database.",
    );
  }
}

export function assertSeedAllowed(url: string, options: SeedGuardOptions): void {
  if (options.nodeEnv === "production") {
    throw new Error("seed-local: refusing to run with NODE_ENV=production.");
  }
  if (!isLocalDatabaseUrl(url) && !options.allowRemote) {
    throw new Error(
      "seed-local: target is not a local file: database; pass --allow-remote only for an intentional development database.",
    );
  }
  assertResetAllowed(url, options.reset);
}

export function parseSeedArgs(argv: readonly string[]): SeedCliOptions {
  let reset = false;
  let json = false;
  let allowRemote = false;
  let help = false;
  let db: string | undefined;

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === undefined) continue;
    if (arg === "--reset") {
      reset = true;
    } else if (arg === "--json") {
      json = true;
    } else if (arg === "--allow-remote") {
      allowRemote = true;
    } else if (arg === "--help" || arg === "-h") {
      help = true;
    } else if (arg === "--db") {
      const value = argv[index + 1];
      if (value === undefined || value.trim() === "") {
        throw new Error("seed-local: --db requires a libSQL URL.");
      }
      db = value;
      index += 1;
    } else if (arg.startsWith("--db=")) {
      const value = arg.slice("--db=".length);
      if (value.trim() === "") throw new Error("seed-local: --db requires a libSQL URL.");
      db = value;
    } else {
      throw new Error(`seed-local: unknown argument ${JSON.stringify(arg)} (try --help).`);
    }
  }

  return { reset, json, allowRemote, help, ...(db === undefined ? {} : { db }) };
}

function resolveSeedUrl(db: string | undefined, env: NodeJS.ProcessEnv): string {
  const fromArgs = db?.trim();
  if (fromArgs) return fromArgs;
  const fromEnv = env["POWLSHAW_DB_URL"] ?? env["TURSO_DATABASE_URL"];
  if (fromEnv && fromEnv.trim() !== "") return fromEnv;
  return localDatabaseUrl();
}

/** Hide embedded credentials when a remote URL is echoed in the summary. */
function redactDatabaseUrl(url: string): string {
  const redacted = url.replace(/([?&](?:authToken|auth_token|token)=)[^&]*/gi, "$1***");
  try {
    const parsed = new URL(redacted);
    if (parsed.password) parsed.password = "***";
    return parsed.toString();
  } catch {
    return redacted;
  }
}

// ---------------------------------------------------------------------------
// SQL helpers (every value is bound; identifiers come from this module only)
// ---------------------------------------------------------------------------

function buildUpsert(
  table: string,
  row: SeedRow,
  conflictColumns: readonly string[],
): { sql: string; args: SeedArg[] } {
  const entries = Object.entries(row);
  if (entries.length === 0) throw new Error(`seed-local: empty row for ${table}.`);
  const columns = entries.map(([column]) => column);
  const args = entries.map(([, value]) => value);
  const placeholders = columns.map(() => "?").join(", ");
  const updates = entries
    .filter(([column]) => column !== "id" && !conflictColumns.includes(column))
    .map(([column]) => `${column} = excluded.${column}`)
    .join(", ");
  if (updates === "") {
    throw new Error(`seed-local: ${table} upsert has no mutable columns.`);
  }
  return {
    sql: `INSERT INTO ${table} (${columns.join(", ")}) VALUES (${placeholders}) ON CONFLICT (${conflictColumns.join(", ")}) DO UPDATE SET ${updates}`,
    args,
  };
}

async function upsertRow(
  client: SeedExecutor,
  table: string,
  row: SeedRow,
  conflictColumns: readonly string[] = ["id"],
): Promise<void> {
  const statement = buildUpsert(table, row, conflictColumns);
  await client.execute(statement);
}

async function countRows(client: LibsqlClient, table: string): Promise<number> {
  const result = await client.execute({ sql: `SELECT COUNT(*) AS count FROM ${table}`, args: [] });
  const value = result.rows[0]?.["count"];
  if (value === undefined || value === null) {
    throw new Error(`seed-local: could not count ${table}.`);
  }
  return Number(value);
}

type SeedResultSet = Awaited<ReturnType<LibsqlClient["execute"]>>;

/** Minimal executor shared by a libSQL client and an open write transaction. */
type SeedExecutor = {
  execute(statement: { sql: string; args: SeedArg[] }): Promise<SeedResultSet>;
};

// ---------------------------------------------------------------------------
// Reset
// ---------------------------------------------------------------------------

/** Deletes every application row inside the caller-owned write transaction. */
async function clearAllTables(client: SeedExecutor): Promise<void> {
  for (const table of RESET_TABLE_ORDER) {
    await client.execute({ sql: `DELETE FROM ${table}`, args: [] });
  }
}

// ---------------------------------------------------------------------------
// Core seeding
// ---------------------------------------------------------------------------

function resolveNow(now: Date | string | undefined): Date {
  if (now === undefined) return new Date();
  const parsed = now instanceof Date ? new Date(now.getTime()) : new Date(now);
  if (Number.isNaN(parsed.getTime())) throw new Error("seed-local: invalid `now` value.");
  return parsed;
}

export async function seedLocalDatabase(
  database: LibsqlClient,
  options: SeedLocalOptions = {},
): Promise<SeedLocalSummary> {
  const reset = options.reset === true;
  const now = resolveNow(options.now);
  const nowMs = now.getTime();
  const nowIso = now.toISOString();
  const at = (daysAgo: number): string => new Date(nowMs - daysAgo * DAY_MS).toISOString();
  const passwordHash = await hashPassword(SEED_DEMO_PASSWORD);

  // A single transaction covers both `--reset` and the seed, so a failure can
  // never leave a half-empty local database behind.
  const transaction = await database.transaction("write");
  const client: SeedExecutor = {
    execute: (statement) => transaction.execute(statement),
  };
  try {
    if (reset) await clearAllTables(client);

    const users = [
      {
        id: ID.users.admin,
        username: "admin",
        role: "admin",
        status: "active",
        isActive: 1,
        createdDaysAgo: 400,
      },
      {
        id: ID.users.curator,
        username: "curator",
        role: "curator",
        status: "active",
        isActive: 1,
        createdDaysAgo: 390,
      },
      {
        id: ID.users.lin,
        username: "lin",
        role: "member",
        status: "active",
        isActive: 1,
        createdDaysAgo: 360,
      },
      {
        id: ID.users.shen,
        username: "shen",
        role: "member",
        status: "active",
        isActive: 1,
        createdDaysAgo: 340,
      },
      {
        id: ID.users.muted,
        username: "muted",
        role: "member",
        status: "deactivated",
        isActive: 0,
        createdDaysAgo: 300,
      },
    ] as const;

    for (const user of users) {
      await upsertRow(client, "users", {
        id: user.id,
        username: user.username,
        password_hash: passwordHash,
        role: user.role,
        status: user.status,
        require_pre_review: 0,
        is_active: user.isActive,
        created_at: at(user.createdDaysAgo),
      });
    }

    const authors = [
      {
        id: ID.authors.lin,
        slug: "lin",
        displayName: "林照",
        bio: "写字的人。喜欢灯、潮汐与未寄出的信；在破晓社负责把长夜写成可以翻阅的东西。",
        claimedByUserId: ID.users.lin,
        isClaimable: 0,
        linkVisibility: "public_grouped",
        allowRobotsIndex: 1,
        createdDaysAgo: 360,
      },
      {
        id: ID.authors.linAlias,
        slug: "lin-alias",
        displayName: "林照·别署",
        bio: "别署。只用于不想被并排陈列的那一部分作品。",
        claimedByUserId: ID.users.lin,
        isClaimable: 0,
        linkVisibility: "strictly_isolated",
        allowRobotsIndex: 0,
        createdDaysAgo: 300,
      },
      {
        id: ID.authors.shen,
        slug: "shen",
        displayName: "沈砚",
        bio: "写海、写盐、写退潮后留在岸上的东西。偶尔替人看稿。",
        claimedByUserId: ID.users.shen,
        isClaimable: 0,
        linkVisibility: "public_grouped",
        allowRobotsIndex: 1,
        createdDaysAgo: 340,
      },
      {
        id: ID.authors.guestPen,
        slug: "guest-pen",
        displayName: "无名客",
        bio: "尚未认领的客座笔名，留作投稿与匿名展示测试。",
        claimedByUserId: null,
        isClaimable: 1,
        linkVisibility: "public_grouped",
        allowRobotsIndex: 0,
        createdDaysAgo: 200,
      },
      {
        id: ID.authors.oldPen,
        slug: "old-pen",
        displayName: "旧笔",
        bio: "旧年留下的笔名，仍可被认领。",
        claimedByUserId: null,
        isClaimable: 1,
        linkVisibility: "public_grouped",
        allowRobotsIndex: 0,
        createdDaysAgo: 500,
      },
    ] as const;

    for (const author of authors) {
      await upsertRow(client, "authors", {
        id: author.id,
        slug: author.slug,
        display_name: author.displayName,
        bio_markdown: author.bio,
        claimed_by_user_id: author.claimedByUserId,
        is_claimable: author.isClaimable,
        link_visibility: author.linkVisibility,
        allow_robots_index: author.allowRobotsIndex,
        askbox_enabled: 1,
        askbox_allow_anonymous: 1,
        created_at: at(author.createdDaysAgo),
      });
    }

    await upsertRow(client, "invite_codes", {
      id: ID.invites.exhausted,
      code: "PS-SPRING-2026-EXHAUSTED",
      created_by_id: ID.users.admin,
      batch_label: "2026 春·第一批",
      max_uses: 1,
      used_count: 1,
      expires_at: new Date(nowMs + 180 * DAY_MS).toISOString(),
      created_at: at(120),
    });
    await upsertRow(client, "invite_codes", {
      id: ID.invites.usable,
      code: "PS-SPRING-2026-OPEN",
      created_by_id: ID.users.curator,
      batch_label: "2026 春·第二批",
      max_uses: 5,
      used_count: 1,
      expires_at: new Date(nowMs + 180 * DAY_MS).toISOString(),
      created_at: at(90),
    });

    const lanternScopedCss = scopeWorkskinCss(LANTERN_RAW_CSS, {
      workId: ID.works.lanterns,
      workSlug: "lanterns-at-dawn",
      colorSchemePolicy: "follow_site",
    }).css;

    const tideToc = JSON.stringify([
      {
        id: ID.chapters.firstTide,
        chapterSlug: "first-tide",
        title: "第一潮：退潮之后",
        level: 1,
        wordCount: 1200,
      },
      {
        id: ID.chapters.secondTide,
        chapterSlug: "second-tide",
        title: "第二潮：盐与信",
        level: 1,
        wordCount: 1300,
      },
      {
        id: ID.chapters.thirdTide,
        chapterSlug: "third-tide",
        title: "第三潮：未寄出",
        level: 1,
        wordCount: 1100,
      },
    ]);

    const works = [
      {
        id: ID.works.lanterns,
        slug: "lanterns-at-dawn",
        title: "灯下长夜",
        subtitleHook: "母亲说，灯芯爆响的时候，远方会有人回来。",
        structureMode: "single",
        tocJson: "[]",
        contentHtml:
          "<p>灯芯在子时爆了一次，母亲说那是有人从很远的地方回来了。</p><p>我把窗推开一条缝，雪声比人声更先涌进来。灯影偏左，像一封没有落款的信。</p>",
        wordCount: 1240,
        layoutPreset: "classic_book",
        typographyConfigJson: LANTERN_TYPOGRAPHY,
        rawCustomCss: LANTERN_RAW_CSS,
        compiledScopedCss: lanternScopedCss,
        colorSchemePolicy: "follow_site",
        motifTag: "灯下",
        visibility: "published",
        allowRobotsIndex: 1,
        needsSearchReindex: 1,
        version: 2,
        initialPublishedAt: at(40),
        contentUpdatedAt: at(20),
        createdDaysAgo: 55,
      },
      {
        id: ID.works.tide,
        slug: "tide-ledger",
        title: "潮汐簿",
        subtitleHook: "退潮之后，岸上会留下不属于任何人的名字。",
        structureMode: "multi_chapter",
        tocJson: tideToc,
        contentHtml: "",
        wordCount: 3600,
        layoutPreset: "classic_book",
        typographyConfigJson: "{}",
        rawCustomCss: "",
        compiledScopedCss: "",
        colorSchemePolicy: "follow_site",
        motifTag: "潮汐",
        visibility: "published",
        allowRobotsIndex: 1,
        needsSearchReindex: 1,
        version: 3,
        initialPublishedAt: at(25),
        contentUpdatedAt: at(5),
        createdDaysAgo: 40,
      },
      {
        id: ID.works.ferry,
        slug: "night-ferry",
        title: "夜航渡口",
        subtitleHook: "最后一班渡船不载人，只载没有说完的话。",
        structureMode: "single",
        tocJson: "[]",
        contentHtml:
          "<p>渡口的灯是橘色的。船夫说，夜里过河的人不必买票，只要留下一个故事。</p><p>我把故事留在船上，天亮时它已经跟着雾一起散了。</p>",
        wordCount: 980,
        layoutPreset: "quiet_poetry",
        typographyConfigJson: "{}",
        rawCustomCss: "",
        compiledScopedCss: "",
        colorSchemePolicy: "follow_site",
        motifTag: "渡口",
        visibility: "members_only",
        allowRobotsIndex: 0,
        needsSearchReindex: 0,
        version: 1,
        initialPublishedAt: at(12),
        contentUpdatedAt: at(12),
        createdDaysAgo: 18,
      },
      {
        id: ID.works.sealed,
        slug: "sealed-letter-07",
        title: "封存第七号",
        subtitleHook: "第七号信封在交稿日之前，不应该有名字。",
        structureMode: "single",
        tocJson: "[]",
        contentHtml:
          "<p>我把名字折进信纸的第三层，封口处压了一枚没有图案的火漆。</p><p>评审结束之前，它只是第七号。</p>",
        wordCount: 2100,
        layoutPreset: "red_hash_manuscript",
        typographyConfigJson: "{}",
        rawCustomCss: "",
        compiledScopedCss: "",
        colorSchemePolicy: "follow_site",
        motifTag: "封缄",
        visibility: "submitted_sealed",
        allowRobotsIndex: 0,
        needsSearchReindex: 0,
        version: 1,
        initialPublishedAt: at(2),
        contentUpdatedAt: at(2),
        createdDaysAgo: 9,
      },
      {
        id: ID.works.map,
        slug: "unfinished-map",
        title: "未竟舆图",
        subtitleHook: "地图画到一半，绘图的人先离开了。",
        structureMode: "single",
        tocJson: "[]",
        contentHtml: "<p>尚未完成的段落停在这里。等一个愿意继续画的人。</p>",
        wordCount: 300,
        layoutPreset: "dossier_archive",
        typographyConfigJson: "{}",
        rawCustomCss: "",
        compiledScopedCss: "",
        colorSchemePolicy: "follow_site",
        motifTag: "舆图",
        visibility: "draft",
        allowRobotsIndex: 0,
        needsSearchReindex: 0,
        version: 1,
        initialPublishedAt: null,
        contentUpdatedAt: at(1),
        createdDaysAgo: 3,
      },
      {
        id: ID.works.keepsake,
        slug: "winter-keepsake",
        title: "雪的信笺",
        subtitleHook: "冬令特辑入选作品，写给一场没有落地的雪。",
        structureMode: "single",
        tocJson: "[]",
        contentHtml:
          "<p>雪落在旧信封上，把地址洇成一小片湖。</p><p>我没有拆开它。有些回信，读到信封就足够了。</p>",
        wordCount: 860,
        layoutPreset: "quiet_poetry",
        typographyConfigJson: "{}",
        rawCustomCss: "",
        compiledScopedCss: "",
        colorSchemePolicy: "follow_site",
        motifTag: "雪",
        visibility: "published",
        allowRobotsIndex: 1,
        needsSearchReindex: 1,
        version: 2,
        initialPublishedAt: at(90),
        contentUpdatedAt: at(90),
        createdDaysAgo: 110,
      },
    ] as const;

    for (const work of works) {
      await upsertRow(client, "works", {
        id: work.id,
        slug: work.slug,
        title: work.title,
        subtitle_hook: work.subtitleHook,
        structure_mode: work.structureMode,
        toc_json: work.tocJson,
        content_html: work.contentHtml,
        content_doc_json: null,
        sidenotes_json: "[]",
        word_count: work.wordCount,
        layout_preset: work.layoutPreset,
        typography_config_json: work.typographyConfigJson,
        raw_custom_css: work.rawCustomCss,
        compiled_scoped_css: work.compiledScopedCss,
        color_scheme_policy: work.colorSchemePolicy,
        bgm_meta_json: null,
        attachment_keys_json: "[]",
        motif_tag: work.motifTag,
        lore_universe_id: null,
        visibility: work.visibility,
        allow_robots_index: work.allowRobotsIndex,
        needs_search_reindex: work.needsSearchReindex,
        version: work.version,
        initial_published_at: work.initialPublishedAt,
        content_updated_at: work.contentUpdatedAt,
        created_at: at(work.createdDaysAgo),
      });
    }

    const chapters = [
      {
        id: ID.chapters.firstTide,
        slug: "first-tide",
        title: "第一潮：退潮之后",
        sortOrder: 0,
        html: "<p>退潮之后，滩涂上露出一排旧木桩，像被海遗忘的标点。</p>",
        wordCount: 1200,
        visibility: "published",
        createdDaysAgo: 25,
        updatedDaysAgo: 5,
      },
      {
        id: ID.chapters.secondTide,
        slug: "second-tide",
        title: "第二潮：盐与信",
        sortOrder: 1,
        html: "<p>盐在信纸上结出细小的白花。她说，这是海在替人回信。</p>",
        wordCount: 1300,
        visibility: "members_only",
        createdDaysAgo: 22,
        updatedDaysAgo: 5,
      },
      {
        id: ID.chapters.thirdTide,
        slug: "third-tide",
        title: "第三潮：未寄出",
        sortOrder: 2,
        html: "<p>最后一封信没有寄出。它被夹进潮汐簿，等下一次涨潮。</p>",
        wordCount: 1100,
        visibility: "draft",
        createdDaysAgo: 10,
        updatedDaysAgo: 2,
      },
    ] as const;

    for (const chapter of chapters) {
      await upsertRow(client, "work_chapters", {
        id: chapter.id,
        work_id: ID.works.tide,
        slug: chapter.slug,
        title: chapter.title,
        sort_order: chapter.sortOrder,
        content_html: chapter.html,
        content_doc_json: null,
        sidenotes_json: "[]",
        word_count: chapter.wordCount,
        version: chapter.visibility === "published" ? 2 : 1,
        visibility: chapter.visibility,
        created_at: at(chapter.createdDaysAgo),
        updated_at: at(chapter.updatedDaysAgo),
      });
    }

    const workAuthorRows = [
      {
        id: ID.workAuthors.lanternsLin,
        workId: ID.works.lanterns,
        authorId: ID.authors.lin,
        sortOrder: 0,
        role: "owner",
        postscript: "",
        alias: null,
        revealed: 1,
      },
      {
        id: ID.workAuthors.lanternsShen,
        workId: ID.works.lanterns,
        authorId: ID.authors.shen,
        sortOrder: 1,
        role: "coauthor",
        postscript: "灯影那一段由我补写，雪声归林照。",
        alias: null,
        revealed: 1,
      },
      {
        id: ID.workAuthors.tideShen,
        workId: ID.works.tide,
        authorId: ID.authors.shen,
        sortOrder: 0,
        role: "owner",
        postscript: "",
        alias: null,
        revealed: 1,
      },
      {
        id: ID.workAuthors.ferryLin,
        workId: ID.works.ferry,
        authorId: ID.authors.lin,
        sortOrder: 0,
        role: "owner",
        postscript: "",
        alias: null,
        revealed: 1,
      },
      {
        id: ID.workAuthors.sealedLin,
        workId: ID.works.sealed,
        authorId: ID.authors.lin,
        sortOrder: 0,
        role: "owner",
        postscript: "",
        alias: "STAGE-11",
        revealed: 0,
      },
      {
        id: ID.workAuthors.sealedShen,
        workId: ID.works.sealed,
        authorId: ID.authors.shen,
        sortOrder: 1,
        role: "coauthor",
        postscript: "封存期内不公开署名。",
        alias: "STAGE-12",
        revealed: 0,
      },
      {
        id: ID.workAuthors.sealedOldPen,
        workId: ID.works.sealed,
        authorId: ID.authors.oldPen,
        sortOrder: 2,
        role: "coauthor",
        postscript: "",
        alias: "STAGE-13",
        revealed: 0,
      },
      {
        id: ID.workAuthors.mapLin,
        workId: ID.works.map,
        authorId: ID.authors.lin,
        sortOrder: 0,
        role: "owner",
        postscript: "",
        alias: null,
        revealed: 1,
      },
      {
        id: ID.workAuthors.keepsakeShen,
        workId: ID.works.keepsake,
        authorId: ID.authors.shen,
        sortOrder: 0,
        role: "owner",
        postscript: "",
        alias: null,
        revealed: 1,
      },
    ] as const;

    for (const link of workAuthorRows) {
      await upsertRow(client, "work_authors", {
        id: link.id,
        work_id: link.workId,
        author_id: link.authorId,
        sort_order: link.sortOrder,
        role: link.role,
        coauthor_postscript_md: link.postscript,
        stage_alias_code: link.alias,
        is_revealed: link.revealed,
      });
    }

    await upsertRow(client, "work_revisions", {
      id: ID.revisions.lanternsFirst,
      work_id: ID.works.lanterns,
      chapter_id: null,
      editor_user_id: ID.users.lin,
      snapshot_title: "灯下长夜",
      snapshot_html: "<p>灯芯在子时爆了一次，母亲说那是有人从很远的地方回来了。</p>",
      snapshot_raw_custom_css: LANTERN_RAW_CSS,
      snapshot_scoped_css: lanternScopedCss,
      snapshot_sidenotes_json: "[]",
      snapshot_typography_config_json: LANTERN_TYPOGRAPHY,
      snapshot_doc_json: null,
      is_milestone: 1,
      change_note: "首次发布：灯下长夜",
      created_at: at(40),
    });
    await upsertRow(client, "work_revisions", {
      id: ID.revisions.lanternsSecond,
      work_id: ID.works.lanterns,
      chapter_id: null,
      editor_user_id: ID.users.lin,
      snapshot_title: "灯下长夜",
      snapshot_html:
        "<p>灯芯在子时爆了一次，母亲说那是有人从很远的地方回来了。</p><p>我把窗推开一条缝，雪声比人声更先涌进来。灯影偏左，像一封没有落款的信。</p>",
      snapshot_raw_custom_css: LANTERN_RAW_CSS,
      snapshot_scoped_css: lanternScopedCss,
      snapshot_sidenotes_json: "[]",
      snapshot_typography_config_json: LANTERN_TYPOGRAPHY,
      snapshot_doc_json: null,
      is_milestone: 0,
      change_note: "补写窗与雪声一段",
      created_at: at(20),
    });
    await upsertRow(client, "work_revisions", {
      id: ID.revisions.tideFirst,
      work_id: ID.works.tide,
      chapter_id: ID.chapters.firstTide,
      editor_user_id: ID.users.shen,
      snapshot_title: "第一潮：退潮之后",
      snapshot_html: "<p>退潮之后，滩涂上露出一排旧木桩，像被海遗忘的标点。</p>",
      snapshot_raw_custom_css: "",
      snapshot_scoped_css: "",
      snapshot_sidenotes_json: "[]",
      snapshot_typography_config_json: "{}",
      snapshot_doc_json: null,
      is_milestone: 1,
      change_note: "第一潮定稿",
      created_at: at(25),
    });

    await upsertRow(client, "work_marks", {
      id: ID.marks.linLanterns,
      user_id: ID.users.lin,
      author_id: ID.authors.shen,
      target_type: "work",
      target_id: ID.works.lanterns,
      liked: 1,
      read_status: "done",
      tags_json: JSON.stringify(["灯下", "重读"]),
      short_memo: "灯影偏左，很好。",
      is_public: 1,
      updated_at: at(9),
    });
    await upsertRow(client, "work_marks", {
      id: ID.marks.shenLanterns,
      user_id: ID.users.shen,
      author_id: ID.authors.lin,
      target_type: "work",
      target_id: ID.works.lanterns,
      liked: 1,
      read_status: "reading",
      tags_json: JSON.stringify(["合写"]),
      short_memo: "第二段还可以再慢一点。",
      is_public: 0,
      updated_at: at(8),
    });
    await upsertRow(client, "work_marks", {
      id: ID.marks.linSealed,
      user_id: ID.users.lin,
      author_id: null,
      target_type: "work",
      target_id: ID.works.sealed,
      liked: 0,
      read_status: "reading",
      tags_json: "[]",
      short_memo: "封存期内仅自己可见的阅读状态。",
      is_public: 0,
      updated_at: at(2),
    });
    await upsertRow(client, "work_marks", {
      id: ID.marks.linSharedMorning,
      user_id: ID.users.lin,
      author_id: null,
      target_type: "reading_book",
      target_id: ID.books.sharedMorning,
      liked: 0,
      read_status: "wish",
      tags_json: JSON.stringify(["共读"]),
      short_memo: "",
      is_public: 1,
      updated_at: at(15),
    });

    await upsertRow(client, "comments", {
      id: ID.comments.top,
      work_id: ID.works.lanterns,
      user_id: ID.users.shen,
      author_id: ID.authors.shen,
      display_name: "沈砚",
      is_work_author_anon: 0,
      parent_comment_id: null,
      content_html: "<p>灯影那一段让我想起旧屋的窗台。谢谢林照。</p>",
      has_heimu_spoiler: 0,
      deleted_at: null,
      created_at: at(10),
    });
    await upsertRow(client, "comments", {
      id: ID.comments.reply,
      work_id: ID.works.lanterns,
      user_id: ID.users.lin,
      author_id: ID.authors.lin,
      display_name: "林照",
      is_work_author_anon: 0,
      parent_comment_id: ID.comments.top,
      content_html:
        '<p>谢谢你读到灯芯。那句其实来自 <span class="heimu" title="剧透">母亲留下的旧信</span>。</p>',
      has_heimu_spoiler: 1,
      deleted_at: null,
      created_at: at(9),
    });
    await upsertRow(client, "comments", {
      id: ID.comments.deleted,
      work_id: ID.works.tide,
      user_id: ID.users.muted,
      author_id: null,
      display_name: "已注销读者",
      is_work_author_anon: 0,
      parent_comment_id: null,
      content_html: "<p>这条评论已被删除。</p>",
      has_heimu_spoiler: 0,
      deleted_at: at(8),
      created_at: at(8),
    });

    await upsertRow(client, "work_drafts", {
      id: ID.drafts.map,
      work_id: ID.works.map,
      chapter_id: null,
      editor_user_id: ID.users.lin,
      draft_title: "未竟舆图（草稿）",
      draft_doc_json: JSON.stringify({ type: "doc", content: [] }),
      draft_raw_css: "",
      draft_sidenotes_json: "[]",
      base_version: 1,
      updated_at: at(1),
    });

    await upsertRow(client, "events", {
      id: ID.events.spring,
      parent_event_id: null,
      slug: "spring-2026",
      title: "破晓·第十届春季征文",
      category: "powlshaw_main",
      edition_number: 10,
      round_code: "R1",
      status: "writing",
      version: 3,
      cron_notified_flags: 0,
      blind_release_mode: "immediate",
      intake_open: 1,
      require_submission_audit: 1,
      enable_pass_ticket: 0,
      capabilities_config_json: "{}",
      active_rule_snapshot_id: null,
      manifesto_markdown:
        "本届以「灯与潮」为题，写长夜将尽时仍然亮着的东西。欢迎在收稿期间投稿，活动截止时间仅作提醒。",
      errata_log_json: "[]",
      writing_deadline_at: new Date(nowMs + 30 * DAY_MS).toISOString(),
      review_deadline_at: new Date(nowMs + 60 * DAY_MS).toISOString(),
      emblem_asset_key: "vermilion",
      accent_key: "shiqing",
      cover_numeral: "X",
      sort_order: 0,
      created_at: at(150),
    });
    await upsertRow(client, "events", {
      id: ID.events.winter,
      parent_event_id: null,
      slug: "winter-2025",
      title: "破晓·二〇二五冬令特辑",
      category: "special_event",
      edition_number: 3,
      round_code: "W",
      status: "archived",
      version: 2,
      cron_notified_flags: 0,
      blind_release_mode: "immediate",
      require_submission_audit: 0,
      enable_pass_ticket: 0,
      capabilities_config_json: "{}",
      active_rule_snapshot_id: null,
      manifesto_markdown: "冬令特辑：以雪、信笺与归途为题，已完结归档。",
      errata_log_json: "[]",
      writing_deadline_at: at(120),
      review_deadline_at: at(100),
      emblem_asset_key: "mist",
      accent_key: "canglv",
      cover_numeral: "冬",
      sort_order: 1,
      created_at: at(220),
    });

    await upsertRow(client, "event_tracks", {
      id: ID.tracks.springLiterary,
      event_id: ID.events.spring,
      slug: "literary",
      name: "文学组",
      track_variant: "literary",
      is_out_of_comp_bucket: 0,
      is_tea_room: 0,
      sort_order: 0,
    });
    await upsertRow(client, "event_tracks", {
      id: ID.tracks.winterSpecial,
      event_id: ID.events.winter,
      slug: "special",
      name: "特别单元",
      track_variant: "special",
      is_out_of_comp_bucket: 0,
      is_tea_room: 0,
      sort_order: 1,
    });

    await upsertRow(client, "event_judges", {
      id: ID.judges.qingwu,
      event_id: ID.events.spring,
      user_id: ID.users.curator,
      author_id: ID.authors.lin,
      judge_persona_alias: "青梧",
      sort_order: 0,
      created_at: at(60),
    });
    await upsertRow(client, "event_judges", {
      id: ID.judges.yehang,
      event_id: ID.events.spring,
      user_id: ID.users.admin,
      author_id: ID.authors.shen,
      judge_persona_alias: "夜航",
      sort_order: 1,
      created_at: at(60),
    });

    await upsertRow(client, "event_submissions", {
      id: ID.submissions.springSealed,
      event_id: ID.events.spring,
      track_id: ID.tracks.springLiterary,
      match_group_id: null,
      work_id: ID.works.sealed,
      initial_submitted_at: at(2),
      advancement_status: "none",
      faction_key: null,
      is_coach_ambush: 0,
      awarded_points: null,
      decided_by_id: null,
      decided_at: null,
      manual_result_label: null,
      selected_keywords_json: JSON.stringify(["灯", "封缄"]),
      pinned_rule_snapshot_id: null,
      chosen_traits_result_json: null,
      map_or_sandbox_meta_json: null,
      sort_order: 0,
    });
    await upsertRow(client, "event_submissions", {
      id: ID.submissions.winterKeepsake,
      event_id: ID.events.winter,
      track_id: ID.tracks.winterSpecial,
      match_group_id: null,
      work_id: ID.works.keepsake,
      initial_submitted_at: at(90),
      advancement_status: "finalist",
      faction_key: null,
      is_coach_ambush: 0,
      awarded_points: 88.5,
      decided_by_id: ID.users.curator,
      decided_at: at(80),
      manual_result_label: "冬令入选",
      selected_keywords_json: JSON.stringify(["雪", "信"]),
      pinned_rule_snapshot_id: null,
      chosen_traits_result_json: null,
      map_or_sandbox_meta_json: null,
      sort_order: 1,
    });

    await upsertRow(client, "reviews", {
      id: ID.reviews.bound,
      event_id: ID.events.spring,
      track_id: ID.tracks.springLiterary,
      submission_id: ID.submissions.springSealed,
      judge_id: ID.judges.qingwu,
      judge_display_name: "青梧",
      reviewer_user_id: ID.users.curator,
      body_markdown:
        "评审意见：结构完整，灯的意象贯通全篇。建议第二段收紧节奏，让封缄的动作更早出现。",
      body_html:
        "<p>评审意见：结构完整，灯的意象贯通全篇。建议第二段收紧节奏，让封缄的动作更早出现。</p>",
      pass_vote: "pass",
      import_dedup_hash: null,
      version: 1,
      deleted_at: null,
      updated_at: at(7),
      created_at: at(7),
    });
    await upsertRow(client, "reviews", {
      id: ID.reviews.free,
      event_id: ID.events.spring,
      track_id: ID.tracks.springLiterary,
      submission_id: ID.submissions.springSealed,
      judge_id: null,
      judge_display_name: "白露",
      reviewer_user_id: ID.users.lin,
      body_markdown: "自由署名：我读到的是一封没有寄出的信。它不需要被拆开。",
      body_html: "<p>自由署名：我读到的是一封没有寄出的信。它不需要被拆开。</p>",
      pass_vote: null,
      import_dedup_hash: null,
      version: 1,
      deleted_at: null,
      updated_at: at(6),
      created_at: at(6),
    });

    await upsertRow(client, "askbox_items", {
      id: ID.askbox.public,
      scope_type: "author_room",
      target_event_id: null,
      target_author_id: ID.authors.lin,
      target_work_id: ID.works.lanterns,
      sender_user_id: ID.users.shen,
      sender_display_name: "沈砚",
      is_anonymous: 0,
      question_text: "《灯下长夜》的结尾为什么留白？",
      answer_markdown: "因为那封信还没有寄到。留白不是省略，是给收信人留一个位置。",
      answer_html: "<p>因为那封信还没有寄到。留白不是省略，是给收信人留一个位置。</p>",
      answered_by_id: ID.users.lin,
      version: 1,
      status: "answered_public",
      answered_at: at(5),
      created_at: at(6),
    });
    await upsertRow(client, "askbox_items", {
      id: ID.askbox.held,
      scope_type: "event_talk",
      target_event_id: ID.events.spring,
      target_author_id: null,
      target_work_id: null,
      sender_user_id: ID.users.shen,
      sender_display_name: null,
      is_anonymous: 1,
      question_text: "封存作品在评审结束之后会如何揭面？",
      answer_markdown: "按赛制在截稿后统一揭面；此答仅对提问者可见，等待策展复核。",
      answer_html: "<p>按赛制在截稿后统一揭面；此答仅对提问者可见，等待策展复核。</p>",
      answered_by_id: ID.users.curator,
      version: 1,
      status: "answered_held",
      answered_at: at(4),
      created_at: at(5),
    });

    await upsertRow(client, "reading_books", {
      id: ID.books.sharedMorning,
      slug: "shared-morning",
      title: "共读：清晨的岸",
      book_author: "佚名",
      intro_markdown: "一部关于潮汐、岸线与慢读的公共领域小书，用于共读流程测试。",
      schedule_weeks_json: JSON.stringify([
        { week: 1, title: "第一章 岸" },
        { week: 2, title: "第二章 潮声" },
      ]),
      status: "active",
      access_mode: "enrolled_only",
      copyright_basis: "public_domain",
      copyright_note: "公共领域文本，仅供社内共读。",
      taken_down_at: null,
      total_chapters: 2,
      uploaded_by_id: ID.users.curator,
      created_at: at(30),
    });
    await upsertRow(client, "reading_books", {
      id: ID.books.withdrawn,
      slug: "withdrawn-reader",
      title: "下架：被撤回的读者",
      book_author: "旧版",
      intro_markdown: "因版权方要求下架的共读本，用于 taken_down 过滤器测试。",
      schedule_weeks_json: "[]",
      status: "taken_down",
      access_mode: "concluded_members_readonly",
      copyright_basis: "licensed",
      copyright_note: "版权方要求下架，保留审计记录。",
      taken_down_at: at(10),
      total_chapters: 1,
      uploaded_by_id: ID.users.admin,
      created_at: at(200),
    });

    await upsertRow(client, "reading_chapters", {
      id: ID.bookChapters.shore,
      book_id: ID.books.sharedMorning,
      chapter_index: 1,
      title: "第一章 岸",
      sanitized_html: "<p>潮水退去以后，岸才显出自己的形状。</p>",
      word_count: 640,
    });
    await upsertRow(client, "reading_chapters", {
      id: ID.bookChapters.tideVoice,
      book_id: ID.books.sharedMorning,
      chapter_index: 2,
      title: "第二章 潮声",
      sanitized_html: "<p>夜里听潮，像是在听很多人同时低声翻页。</p>",
      word_count: 720,
    });
    await upsertRow(client, "reading_chapters", {
      id: ID.bookChapters.withdrawnOnly,
      book_id: ID.books.withdrawn,
      chapter_index: 1,
      title: "唯一一章",
      sanitized_html: "<p>这一章随书一起下架。</p>",
      word_count: 300,
    });

    await upsertRow(client, "reading_enrollments", {
      id: ID.enrollments.linSharedMorning,
      book_id: ID.books.sharedMorning,
      user_id: ID.users.lin,
      author_id: ID.authors.lin,
      last_chapter_index: 2,
      last_scroll_paragraph: 3,
      completed_chapters_json: JSON.stringify([1]),
      spoiler_lock_enabled: 1,
      enrolled_at: at(20),
      updated_at: at(3),
    });

    await upsertRow(client, "reading_essays", {
      id: ID.essays.public,
      book_id: ID.books.sharedMorning,
      author_id: ID.authors.lin,
      title: "在岸上读潮",
      content_html: "<p>慢读不是把书读慢，而是允许潮水在句子之间进退。</p>",
      content_doc_json: "{}",
      has_spoiler_warning: 0,
      max_spoiler_chapter_index: null,
      likes_count: 7,
      visibility: "public",
      created_at: at(16),
      updated_at: at(16),
    });
    await upsertRow(client, "reading_essays", {
      id: ID.essays.members,
      book_id: ID.books.sharedMorning,
      author_id: ID.authors.shen,
      title: "慢读者的页边",
      content_html: "<p>页边写满了潮声。这一篇涉及第二章，仅社内可见。</p>",
      content_doc_json: "{}",
      has_spoiler_warning: 1,
      max_spoiler_chapter_index: 2,
      likes_count: 3,
      visibility: "members_only",
      created_at: at(14),
      updated_at: at(14),
    });

    await upsertRow(client, "salon_posts", {
      id: ID.salon.publicPost,
      user_id: ID.users.lin,
      author_id: ID.authors.lin,
      display_name: "林照",
      prefix_tag: "漫谈",
      channel: "threads",
      referenced_work_ids_json: JSON.stringify([ID.works.lanterns]),
      proposal_status: null,
      title: "灯下长夜的留白",
      body_markdown: "写完《灯下长夜》之后，我一直在想：留白是不是另一种回信？",
      body_html: "<p>写完《灯下长夜》之后，我一直在想：留白是不是另一种回信？</p>",
      source_work_id: ID.works.lanterns,
      source_ref_json: null,
      visibility: "public",
      is_pinned: 1,
      is_collapsed: 0,
      collapsed_reason: null,
      replies_count: 1,
      deleted_at: null,
      updated_at: at(7),
      last_activity_at: at(6),
      created_at: at(7),
    });
    await upsertRow(client, "salon_posts", {
      id: ID.salon.membersPost,
      user_id: ID.users.shen,
      author_id: ID.authors.shen,
      display_name: "沈砚",
      prefix_tag: "摘句",
      channel: "notes",
      referenced_work_ids_json: JSON.stringify([ID.works.tide]),
      proposal_status: null,
      title: "潮汐簿：第二潮的盐",
      body_markdown: "摘《潮汐簿》第二潮：盐在信纸上结出细小的白花。这一帖仅社内可见。",
      body_html: "<p>摘《潮汐簿》第二潮：盐在信纸上结出细小的白花。这一帖仅社内可见。</p>",
      source_work_id: ID.works.tide,
      source_ref_json: null,
      visibility: "members_only",
      is_pinned: 0,
      is_collapsed: 0,
      collapsed_reason: null,
      replies_count: 0,
      deleted_at: null,
      updated_at: at(6),
      last_activity_at: at(6),
      created_at: at(6),
    });
    await upsertRow(client, "salon_replies", {
      id: ID.salon.reply,
      post_id: ID.salon.publicPost,
      user_id: ID.users.shen,
      author_id: ID.authors.shen,
      display_name: "沈砚",
      content_html: "<p>也许留白就是收信人还没有到场的那段时间。</p>",
      created_at: at(6),
    });

    const settings: ReadonlyArray<readonly [string, string]> = [
      ["home.featured_event_id", JSON.stringify(ID.events.spring)],
      ["clock.excluded_work_ids", "[]"],
      ["cache.pending_tags", "[]"],
      ["prologue.epigraph_pool", JSON.stringify(DEFAULT_EPIGRAPH_POOL)],
      ["prologue.audio_asset_key", "null"],
    ];
    for (const [key, valueJson] of settings) {
      await upsertRow(
        client,
        "site_settings",
        {
          key,
          value_json: valueJson,
          updated_by_id: ID.users.admin,
          updated_at: nowIso,
        },
        ["key"],
      );
    }

    await transaction.commit();
  } catch (error) {
    try {
      await transaction.rollback();
    } catch {
      // The transaction may already have been closed by SQLite.
    }
    throw error;
  }

  const counts: Record<string, number> = {};
  for (const table of SEEDED_TABLES) {
    counts[table] = await countRows(database, table);
  }
  const totalRows = Object.values(counts).reduce((sum, count) => sum + count, 0);
  return { reset, seededAt: nowIso, counts, totalRows };
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

function printUsage(): void {
  console.log(
    [
      "seed-local — 本地开发种子数据",
      "",
      "用法:",
      "  node --import ./scripts/ts-run.mjs apps/web/scripts/seed-local.ts [options]",
      "",
      "选项:",
      "  --reset         先清空本地数据库（仅 file:/:memory:）再写入种子",
      "  --db <url>      指定 libSQL URL（默认 POWLSHAW_DB_URL / TURSO_DATABASE_URL / 本地 local.db）",
      "  --json          输出机器可读的 JSON 摘要",
      "  --allow-remote  显式允许写入非本地开发数据库（--reset 对远端仍然拒绝）",
      "  --help          显示本帮助",
    ].join("\n"),
  );
}

function printHumanSummary(summary: SeedLocalSummary, url: string): void {
  console.log("seed-local — ok");
  console.log(`  database   ${redactDatabaseUrl(url)}`);
  console.log(`  reset      ${summary.reset ? "true" : "false"}`);
  console.log(`  seeded at  ${summary.seededAt}`);
  for (const [table, count] of Object.entries(summary.counts)) {
    console.log(`  ${table.padEnd(24, " ")}${String(count).padStart(6, " ")}`);
  }
  console.log(`  ${"total".padEnd(24, " ")}${String(summary.totalRows).padStart(6, " ")}`);
}

async function main(argv: readonly string[]): Promise<void> {
  const options = parseSeedArgs(argv);
  if (options.help) {
    printUsage();
    return;
  }

  const url = resolveSeedUrl(options.db, process.env);
  assertSeedAllowed(url, {
    reset: options.reset,
    allowRemote: options.allowRemote,
    ...(process.env["NODE_ENV"] === undefined ? {} : { nodeEnv: process.env["NODE_ENV"] }),
  });

  const authToken = process.env["TURSO_AUTH_TOKEN"];
  const handle = await createDatabase(
    authToken === undefined || authToken === "" ? { url } : { url, authToken },
  );
  try {
    // A fresh local database has no tables yet; remote development databases
    // are expected to be provisioned before seeding.
    if (isLocalDatabaseUrl(url)) await migrate(handle.client);
    const summary = await seedLocalDatabase(handle.client, { reset: options.reset });
    if (options.json) {
      console.log(
        JSON.stringify({ status: "ok", database: redactDatabaseUrl(url), ...summary }, null, 2),
      );
    } else {
      printHumanSummary(summary, url);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes("UNIQUE constraint failed")) {
      throw new Error(
        `${message}\n提示：目标库可能包含与本固定种子冲突的旧数据；请使用 --reset（本地库）或改用新的 --db。`,
      );
    }
    throw error;
  } finally {
    handle.client.close();
  }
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
  await main(process.argv.slice(2)).catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`seed-local — failed: ${message}`);
    process.exitCode = 1;
  });
}
