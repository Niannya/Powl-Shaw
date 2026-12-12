/**
 * Renewal preview fixture — file-backed, disposable acceptance database.
 *
 * Every call creates a brand-new directory under the OS temp dir, opens
 * `file:<absolute temp path>` explicitly, runs the real migrations, and seeds
 * fake renewal content. It never resolves the default local/Turso database,
 * never reads real data, and never starts an HTTP server.
 *
 * Usage:
 *   node --import ./scripts/ts-run.mjs tests/helpers/renewal-preview.ts
 *
 * The command prints the temporary database URL and the checkable slugs. The
 * directory is deliberately left on disk for browser acceptance; remove it
 * with `rm -rf <directory>` when done.
 */
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { hashPassword } from "../../apps/web/src/server/auth/password";
import { createDatabase, type DatabaseHandle } from "../../packages/db/src/client";
import { migrate } from "../../packages/db/src/migrate";
import {
  P2_NOW,
  isoAt,
  seedAuthor,
  seedChapter,
  seedEvent,
  seedJudge,
  seedReview,
  seedSubmission,
  seedTrack,
  seedUser,
  seedWork,
  seedWorkAuthor,
} from "./p2-db";

/** All preview accounts share this password and sign in through POST /api/auth/login. */
export const RENEWAL_PREVIEW_PASSWORD = "RenewalPreview!2026";

/**
 * Pen names seeded in one run would otherwise share P2_NOW, so the reading
 * page's `ORDER BY created_at, id` could hand back a different first option on
 * every run. Explicit pen names are staggered so both the journey and its
 * assertions stay deterministic.
 */
let penCreatedAtOffset = 0;
function nextPenCreatedAt(): string {
  penCreatedAtOffset += 1;
  return isoAt(Date.parse(P2_NOW) + penCreatedAtOffset * 1_000);
}

/**
 * Extra identities for acceptance runs that need states the reading page could
 * not previously produce: a normal member with no pen name at all, one account
 * holding two selectable pen names, and two accounts whose pen names share a
 * display name but stay separate identities.
 */
export const PLAIN_MEMBER_USERNAME = "renewal-plain-member";
export const DUAL_PEN_USERNAME = "renewal-dual-pen";
export const DUAL_PEN_NAMES = [
  {
    slug: "renewal-dual-pen-alpha",
    displayName: "双笔名·甲",
    workSlug: "renewal-dual-pen-work-a",
  },
  {
    slug: "renewal-dual-pen-beta",
    displayName: "双笔名·乙",
    workSlug: "renewal-dual-pen-work-b",
  },
] as const;
export const SAME_NAME_PENS = [
  {
    username: "renewal-same-name-a",
    penSlug: "renewal-same-name-a-pen",
    displayName: "同名笔名·青",
    workSlug: "renewal-same-name-work-a",
  },
  {
    username: "renewal-same-name-b",
    penSlug: "renewal-same-name-b-pen",
    displayName: "同名笔名·青",
    workSlug: "renewal-same-name-work-b",
  },
] as const;

export interface RenewalPreviewAccount {
  readonly username: string;
  readonly password: string;
  readonly role: "member" | "admin";
  readonly purpose: string;
}

export interface RenewalPreviewFixture {
  readonly directory: string;
  readonly databasePath: string;
  readonly databaseUrl: string;
  readonly handle: DatabaseHandle;
  /**
   * Random suffix for this run. Only the probe work and its title carry it, so
   * a browser check can prove it is looking at this fixture and not a reused
   * server, stale tab, or the default database.
   */
  readonly marker: string;
  readonly accounts: readonly RenewalPreviewAccount[];
  readonly eventSlugs: {
    /** Same edition as `sameEditionSide`; main competitive round. */
    readonly sameEditionMain: string;
    /** Same edition, “外场” companion; works merge into the same review volume. */
    readonly sameEditionSide: string;
    /** Standalone special event A. */
    readonly independentA: string;
    /** Standalone special event B. */
    readonly independentB: string;
    /** `prep` with zero submissions/works. */
    readonly zeroSubmissionPrep: string;
    /** Archived previous edition. */
    readonly pastEdition: string;
  };
  readonly workSlugs: {
    /** Published, indexed, revealed, and explicitly `folio_listed = 1`. */
    readonly readable: string;
    /** Published but not opted into FOLIOS (`folio_listed = 0`); search opt-in is separate. */
    readonly notOptedIn: string;
    /** `members_only` work opted into FOLIOS (`folio_listed = 1`); needs normal member login. */
    readonly membersOnly: string;
    /** Published work submitted to the same-edition companion event. */
    readonly sameEditionSide: string;
    /** Carries `marker` in slug and title; proves which fixture a page came from. */
    readonly probe: string;
    /** Credited to the first pen name of `identities.dualPen`. */
    readonly dualPenA: string;
    /** Credited to the second pen name of `identities.dualPen`. */
    readonly dualPenB: string;
    /** Credited to the first `identities.sameName` identity. */
    readonly sameNameA: string;
    /** Credited to the second `identities.sameName` identity. */
    readonly sameNameB: string;
  };
  readonly identities: {
    /** Normal member with no pen name; comments fall back to the username. */
    readonly plainMember: { readonly username: string };
    /** One account, two pen names, each credited on its own work. */
    readonly dualPen: {
      readonly username: string;
      readonly penNames: readonly {
        readonly slug: string;
        readonly displayName: string;
        readonly workSlug: string;
      }[];
    };
    /** Two accounts whose pen names share a display name but are separate rows. */
    readonly sameName: readonly {
      readonly username: string;
      readonly penSlug: string;
      readonly displayName: string;
      readonly workSlug: string;
    }[];
  };
  readonly adminAccount: RenewalPreviewAccount;
  readonly routes: {
    readonly sameEditionReviews: string;
    readonly sameEditionSideEvent: string;
    readonly independentA: string;
    readonly independentB: string;
    readonly zeroSubmissionPrep: string;
    readonly pastEdition: string;
    readonly readableWork: string;
    readonly notOptedInWork: string;
    readonly membersOnlyWork: string;
    readonly sameEditionSideWork: string;
    readonly fixtureProbe: string;
    readonly dualPenWorkA: string;
    readonly dualPenWorkB: string;
    readonly sameNameWorkA: string;
    readonly sameNameWorkB: string;
  };
  /** Closes the client and removes the temp directory. Idempotent. */
  readonly cleanup: () => Promise<void>;
}

function fileUrlFor(path: string): string {
  return `file:${path.replaceAll("\\", "/")}`;
}

/**
 * Creates one fresh preview database. The caller owns the returned handle and
 * must eventually call `cleanup()` (the CLI path intentionally leaves it open
 * for the browser run so the server can read it).
 */
export async function createRenewalPreviewFixture(): Promise<RenewalPreviewFixture> {
  const directory = await mkdtemp(join(tmpdir(), "powlshaw-renewal-preview-"));
  const databasePath = join(directory, "preview.db");
  const databaseUrl = fileUrlFor(databasePath);
  let handle: DatabaseHandle | null = null;

  try {
    handle = await createDatabase({ url: databaseUrl });
    await migrate(handle.client);
    const client = handle.client;

    const marker = randomUUID().replaceAll("-", "").slice(0, 8);
    const probeSlug = `renewal-probe-${marker}`;
    const passwordHash = await hashPassword(RENEWAL_PREVIEW_PASSWORD);
    const accounts: RenewalPreviewAccount[] = [];

    const seedAccount = async (
      username: string,
      purpose: string,
      pen?: { readonly slug: string; readonly displayName: string },
    ): Promise<{ readonly userId: string; readonly authorId: string }> => {
      const userId = await seedUser(client, {
        username,
        passwordHash,
        role: "member",
        status: "active",
      });
      const authorId = await seedAuthor(client, {
        slug: pen?.slug ?? `${username}-pen`,
        displayName: pen?.displayName ?? `${username} 笔名`,
        claimedByUserId: userId,
        isClaimable: 0,
        linkVisibility: "public_grouped",
        allowRobotsIndex: 1,
        ...(pen === undefined ? {} : { createdAt: nextPenCreatedAt() }),
      });
      accounts.push({ username, password: RENEWAL_PREVIEW_PASSWORD, role: "member", purpose });
      return { userId, authorId };
    };

    /**
     * A normal member with no pen name at all: comments must fall back to the
     * account username and the composer must not offer a pen-name selector.
     */
    const seedPenlessAccount = async (username: string, purpose: string): Promise<string> => {
      const userId = await seedUser(client, {
        username,
        passwordHash,
        role: "member",
        status: "active",
      });
      accounts.push({ username, password: RENEWAL_PREVIEW_PASSWORD, role: "member", purpose });
      return userId;
    };

    await seedAccount("renewal-reader", "普通读者；用于会员门槛与评论入口");
    const adminUserId = await seedUser(client, {
      username: "renewal-admin",
      passwordHash,
      role: "admin",
      status: "active",
    });
    if (adminUserId.length === 0) throw new Error("renewal-preview: admin account not seeded");
    const adminAccount: RenewalPreviewAccount = {
      username: "renewal-admin",
      password: RENEWAL_PREVIEW_PASSWORD,
      role: "admin",
      purpose: "合成全局管理员（仅此临时库）；归档入口与控制台写入验收",
    };
    accounts.push(adminAccount);
    const authorA = await seedAccount("renewal-author-a", "主稿作者，已绑定公开笔名");
    const authorB = await seedAccount("renewal-author-b", "未 opt-in 稿作者");
    const authorC = await seedAccount("renewal-author-c", "会员稿作者");
    const judgeA = await seedAccount("renewal-judge-a", "绑定评委甲；评议组 1");
    const judgeB = await seedAccount("renewal-judge-b", "绑定评委乙；评议组 2");
    const plainMemberId = await seedPenlessAccount(
      PLAIN_MEMBER_USERNAME,
      "无笔名的普通会员；评论必须回落到账号名且不出现笔名选择器",
    );
    void plainMemberId;
    const dualPenId = await seedPenlessAccount(
      DUAL_PEN_USERNAME,
      "一个账号持有两个笔名；阅读页发言身份需同时可选两笔名",
    );
    const dualPenAuthorIds: string[] = [];
    for (const pen of DUAL_PEN_NAMES) {
      dualPenAuthorIds.push(
        await seedAuthor(client, {
          slug: pen.slug,
          displayName: pen.displayName,
          claimedByUserId: dualPenId,
          isClaimable: 0,
          linkVisibility: "public_grouped",
          allowRobotsIndex: 1,
          createdAt: nextPenCreatedAt(),
        }),
      );
    }
    const sameNameAuthorIds: string[] = [];
    for (const entry of SAME_NAME_PENS) {
      const seeded = await seedAccount(
        entry.username,
        "与另一账号共用同名笔名；验证按账号隔离的署名与标记",
        { slug: entry.penSlug, displayName: entry.displayName },
      );
      sameNameAuthorIds.push(seeded.authorId);
    }

    // ── Events ────────────────────────────────────────────────────────────
    // Same edition: one main round plus a companion whose title marks it as
    // “外场”, so the review volume resolves both events into one edition.
    const sameEditionMain = await seedEvent(client, {
      slug: "renewal-2026-main",
      title: "破晓第七届·主赛",
      category: "powlshaw_main",
      status: "review",
      reviewDeadlineAt: isoAt(-24 * 60 * 60 * 1000),
      createdAt: P2_NOW,
    });
    await client.execute({
      sql: "UPDATE events SET edition_number = 7, sort_order = 0 WHERE id = ?",
      args: [sameEditionMain],
    });

    const sameEditionSide = await seedEvent(client, {
      slug: "renewal-2026-sideline",
      title: "破晓第七届·外场",
      category: "special_event",
      status: "review",
      reviewDeadlineAt: isoAt(-24 * 60 * 60 * 1000),
      createdAt: P2_NOW,
    });
    await client.execute({
      sql: "UPDATE events SET edition_number = 7, sort_order = 1 WHERE id = ?",
      args: [sameEditionSide],
    });

    const independentA = await seedEvent(client, {
      slug: "renewal-standalone-a",
      title: "独立场·夏夜",
      category: "special_event",
      status: "review",
      reviewDeadlineAt: isoAt(-24 * 60 * 60 * 1000),
      createdAt: P2_NOW,
    });
    await client.execute({
      sql: "UPDATE events SET edition_number = 3, sort_order = 0 WHERE id = ?",
      args: [independentA],
    });

    const independentB = await seedEvent(client, {
      slug: "renewal-standalone-b",
      title: "独立场·冬雪",
      category: "special_event",
      status: "writing",
      reviewDeadlineAt: isoAt(30 * 24 * 60 * 60 * 1000),
      createdAt: P2_NOW,
    });
    await client.execute({
      sql: "UPDATE events SET edition_number = 5, sort_order = 0 WHERE id = ?",
      args: [independentB],
    });

    const zeroSubmissionPrep = await seedEvent(client, {
      slug: "renewal-prep-2027",
      title: "破晓第八届·筹备中",
      category: "powlshaw_main",
      status: "prep",
      reviewDeadlineAt: null,
      createdAt: P2_NOW,
    });
    await client.execute({
      sql: "UPDATE events SET edition_number = 8, sort_order = 0 WHERE id = ?",
      args: [zeroSubmissionPrep],
    });

    const pastEdition = await seedEvent(client, {
      slug: "renewal-2025-past",
      title: "破晓第六届·归档",
      category: "powlshaw_main",
      status: "archived",
      reviewDeadlineAt: isoAt(-365 * 24 * 60 * 60 * 1000),
      createdAt: P2_NOW,
    });
    await client.execute({
      sql: "UPDATE events SET edition_number = 6, sort_order = 0 WHERE id = ?",
      args: [pastEdition],
    });

    // The same-edition companion shares track slug `main` with the main round.
    const mainTrack = await seedTrack(client, {
      eventId: sameEditionMain,
      slug: "main",
      name: "主赛道",
      trackVariant: "literary",
    });
    const sideTrack = await seedTrack(client, {
      eventId: sameEditionSide,
      slug: "main",
      name: "外场赛道",
      trackVariant: "literary",
    });
    await seedTrack(client, {
      eventId: independentA,
      slug: "main",
      name: "独立赛道",
      trackVariant: "special",
    });
    await seedTrack(client, {
      eventId: independentB,
      slug: "main",
      name: "独立赛道",
      trackVariant: "special",
    });
    await seedTrack(client, {
      eventId: zeroSubmissionPrep,
      slug: "main",
      name: "筹备赛道",
      trackVariant: "literary",
    });
    await seedTrack(client, {
      eventId: pastEdition,
      slug: "main",
      name: "归档赛道",
      trackVariant: "literary",
    });

    // ── Works ─────────────────────────────────────────────────────────────
    // FOLIOS consent is `works.folio_listed`, not `allow_robots_index`.
    const readable = await seedWork(client, {
      slug: "renewal-readable-work",
      title: "可读样稿：灯下",
      subtitleHook: "一封写给夜航者的信",
      visibility: "published",
      allowRobotsIndex: 1,
      wordCount: 1200,
      contentHtml: "<p>灯下的第一段。</p><p>灯下的第二段。</p>",
      initialPublishedAt: P2_NOW,
      contentUpdatedAt: P2_NOW,
    });
    await seedWorkAuthor(client, {
      workId: readable,
      authorId: authorA.authorId,
      isRevealed: 1,
    });
    await seedChapter(client, {
      workId: readable,
      slug: "one",
      title: "第一章",
      contentHtml: "<p>灯下的第一段。</p>",
      wordCount: 600,
    });
    await client.execute({
      sql: "UPDATE works SET folio_listed = 1 WHERE id = ?",
      args: [readable],
    });

    const notOptedIn = await seedWork(client, {
      slug: "renewal-not-opted-in-work",
      title: "未 opt-in 样稿：潮汐",
      subtitleHook: "不进入公开索引的正文",
      visibility: "published",
      // Published and readable, but the author has not opted into public indexing.
      allowRobotsIndex: 0,
      wordCount: 900,
      contentHtml: "<p>潮汐的一段。</p>",
      initialPublishedAt: P2_NOW,
      contentUpdatedAt: P2_NOW,
    });
    await seedWorkAuthor(client, {
      workId: notOptedIn,
      authorId: authorB.authorId,
      isRevealed: 1,
    });
    await seedChapter(client, {
      workId: notOptedIn,
      slug: "one",
      title: "第一章",
      contentHtml: "<p>潮汐的一段。</p>",
      wordCount: 450,
    });
    // Publicly readable, but explicitly not opted into FOLIOS.
    await client.execute({
      sql: "UPDATE works SET folio_listed = 0 WHERE id = ?",
      args: [notOptedIn],
    });

    const membersOnly = await seedWork(client, {
      slug: "renewal-members-only-work",
      title: "会员样稿：雪线",
      subtitleHook: "仅登录会员可读",
      visibility: "members_only",
      allowRobotsIndex: 0,
      wordCount: 800,
      contentHtml: "<p>雪线的一段。</p>",
      initialPublishedAt: P2_NOW,
      contentUpdatedAt: P2_NOW,
    });
    await seedWorkAuthor(client, {
      workId: membersOnly,
      authorId: authorC.authorId,
      isRevealed: 1,
    });
    await seedChapter(client, {
      workId: membersOnly,
      slug: "one",
      title: "第一章",
      contentHtml: "<p>雪线的一段。</p>",
      wordCount: 400,
      visibility: "members_only",
    });
    // Members-only work is opted into FOLIOS for signed-in members.
    await client.execute({
      sql: "UPDATE works SET folio_listed = 1 WHERE id = ?",
      args: [membersOnly],
    });

    const sameEditionSideWork = await seedWork(client, {
      slug: "renewal-sideline-work",
      title: "外场样稿：回声",
      subtitleHook: "同届外场作品",
      visibility: "published",
      allowRobotsIndex: 1,
      wordCount: 700,
      contentHtml: "<p>外场的一段。</p>",
      initialPublishedAt: P2_NOW,
      contentUpdatedAt: P2_NOW,
    });
    await seedWorkAuthor(client, {
      workId: sameEditionSideWork,
      authorId: authorA.authorId,
      isRevealed: 1,
    });
    await seedChapter(client, {
      workId: sameEditionSideWork,
      slug: "one",
      title: "第一章",
      contentHtml: "<p>外场的一段。</p>",
      wordCount: 350,
    });
    await client.execute({
      sql: "UPDATE works SET folio_listed = 1 WHERE id = ?",
      args: [sameEditionSideWork],
    });

    // ── Identity-state works ──────────────────────────────────────────────
    // Kept out of FOLIOS (`folio_listed = 0`) so browsing them never disturbs
    // the shelf counts the acceptance run checks.
    const seedPenWork = async (params: {
      readonly slug: string;
      readonly title: string;
      readonly subtitleHook: string;
      readonly authorId: string;
    }): Promise<string> => {
      const workId = await seedWork(client, {
        slug: params.slug,
        title: params.title,
        subtitleHook: params.subtitleHook,
        visibility: "published",
        allowRobotsIndex: 0,
        wordCount: 500,
        contentHtml: `<p>${params.title}的一段。</p>`,
        initialPublishedAt: P2_NOW,
        contentUpdatedAt: P2_NOW,
      });
      await seedWorkAuthor(client, { workId, authorId: params.authorId, isRevealed: 1 });
      await seedChapter(client, {
        workId,
        slug: "one",
        title: "第一章",
        contentHtml: `<p>${params.title}的一段。</p>`,
        wordCount: 250,
      });
      await client.execute({
        sql: "UPDATE works SET folio_listed = 0 WHERE id = ?",
        args: [workId],
      });
      return workId;
    };

    // The probe's slug and title both carry `marker`: a page showing it can only
    // have come from this freshly created database.
    const probeWork = await seedPenWork({
      slug: probeSlug,
      title: `夹具探针 ${marker}`,
      subtitleHook: "识别本次运行的临时夹具",
      authorId: authorA.authorId,
    });

    const dualPenWorkA = await seedPenWork({
      slug: DUAL_PEN_NAMES[0].workSlug,
      title: "双笔名样稿：其一",
      subtitleHook: "由甲笔名署名",
      authorId: dualPenAuthorIds[0]!,
    });
    const dualPenWorkB = await seedPenWork({
      slug: DUAL_PEN_NAMES[1].workSlug,
      title: "双笔名样稿：其二",
      subtitleHook: "由乙笔名署名",
      authorId: dualPenAuthorIds[1]!,
    });
    const sameNameWorkA = await seedPenWork({
      slug: SAME_NAME_PENS[0].workSlug,
      title: "同名笔名样稿：东",
      subtitleHook: "与另一账号的笔名同名",
      authorId: sameNameAuthorIds[0]!,
    });
    const sameNameWorkB = await seedPenWork({
      slug: SAME_NAME_PENS[1].workSlug,
      title: "同名笔名样稿：西",
      subtitleHook: "与另一账号的笔名同名",
      authorId: sameNameAuthorIds[1]!,
    });

    void probeWork;
    void dualPenWorkA;
    void dualPenWorkB;
    void sameNameWorkA;
    void sameNameWorkB;

    // ── Submissions, judges, and visible review groups ─────────────────────
    const readableSubmission = await seedSubmission(client, {
      eventId: sameEditionMain,
      trackId: mainTrack,
      workId: readable,
      sortOrder: 0,
    });
    const notOptedInSubmission = await seedSubmission(client, {
      eventId: sameEditionMain,
      trackId: mainTrack,
      workId: notOptedIn,
      sortOrder: 1,
    });
    const membersOnlySubmission = await seedSubmission(client, {
      eventId: sameEditionMain,
      trackId: mainTrack,
      workId: membersOnly,
      sortOrder: 2,
    });
    const sideSubmission = await seedSubmission(client, {
      eventId: sameEditionSide,
      trackId: sideTrack,
      workId: sameEditionSideWork,
      sortOrder: 0,
    });

    const judgeARow = await seedJudge(client, {
      eventId: sameEditionMain,
      userId: judgeA.userId,
      alias: "评委甲",
    });
    const judgeBRow = await seedJudge(client, {
      eventId: sameEditionMain,
      userId: judgeB.userId,
      alias: "评委乙",
    });
    const sideJudgeARow = await seedJudge(client, {
      eventId: sameEditionSide,
      userId: judgeA.userId,
      alias: "评委甲",
    });

    await seedReview(client, {
      eventId: sameEditionMain,
      trackId: mainTrack,
      submissionId: readableSubmission,
      judgeId: judgeARow,
      judgeDisplayName: "评委甲",
      reviewerUserId: judgeA.userId,
      bodyMarkdown: "可读样稿的第一组评议：叙述克制，结尾留白。",
      bodyHtml: "<p>可读样稿的第一组评议：叙述克制，结尾留白。</p>",
      passVote: "pass",
      isLongReview: 1,
    });
    await seedReview(client, {
      eventId: sameEditionMain,
      trackId: mainTrack,
      submissionId: readableSubmission,
      judgeId: judgeBRow,
      judgeDisplayName: "评委乙",
      reviewerUserId: judgeB.userId,
      bodyMarkdown: "可读样稿的第二组评议：意象清楚，但中段略慢。",
      bodyHtml: "<p>可读样稿的第二组评议：意象清楚，但中段略慢。</p>",
      passVote: "revise",
    });
    await seedReview(client, {
      eventId: sameEditionMain,
      trackId: mainTrack,
      submissionId: notOptedInSubmission,
      judgeId: judgeBRow,
      judgeDisplayName: "评委乙",
      reviewerUserId: judgeB.userId,
      bodyMarkdown: "未 opt-in 样稿的评议：仍应在评议页呈现正文与评议。",
      bodyHtml: "<p>未 opt-in 样稿的评议：仍应在评议页呈现正文与评议。</p>",
      passVote: "pass",
    });
    await seedReview(client, {
      eventId: sameEditionMain,
      trackId: mainTrack,
      submissionId: membersOnlySubmission,
      judgeId: judgeARow,
      judgeDisplayName: "评委甲",
      reviewerUserId: judgeA.userId,
      bodyMarkdown: "会员稿的评议：供已登录会员阅读。",
      bodyHtml: "<p>会员稿的评议：供已登录会员阅读。</p>",
      passVote: null,
    });
    await seedReview(client, {
      eventId: sameEditionSide,
      trackId: sideTrack,
      submissionId: sideSubmission,
      judgeId: sideJudgeARow,
      judgeDisplayName: "评委甲",
      reviewerUserId: judgeA.userId,
      bodyMarkdown: "外场样稿的评议：与主赛同届合卷。",
      bodyHtml: "<p>外场样稿的评议：与主赛同届合卷。</p>",
      passVote: "pass",
    });

    // Sanity checks: fail loudly if a requested surface is not actually seeded.
    const groupCount = await client.execute({
      sql: `SELECT COUNT(DISTINCT es.work_id) AS count
              FROM reviews r
              JOIN event_submissions es ON es.id = r.submission_id
             WHERE r.event_id = ? AND r.deleted_at IS NULL`,
      args: [sameEditionMain],
    });
    if (Number(groupCount.rows[0]?.["count"] ?? 0) < 2) {
      throw new Error("renewal-preview: expected at least two visible review work groups");
    }
    const prepSubmissionCount = await client.execute({
      sql: "SELECT COUNT(*) AS count FROM event_submissions WHERE event_id = ?",
      args: [zeroSubmissionPrep],
    });
    if (Number(prepSubmissionCount.rows[0]?.["count"] ?? 0) !== 0) {
      throw new Error("renewal-preview: prep event must have zero submissions");
    }

    let cleaned = false;
    const cleanup = async (): Promise<void> => {
      if (cleaned) return;
      cleaned = true;
      try {
        handle?.client.close();
      } catch {
        // Closing an already-closed client is not a cleanup failure.
      }
      // Windows keeps the libSQL WAL handle for a moment after close, so a
      // single unlink can fail with EBUSY. Retry briefly instead of throwing
      // from a cleanup path that callers only use on their way out.
      for (let attempt = 0; attempt < 6; attempt += 1) {
        try {
          await rm(directory, { recursive: true, force: true });
          return;
        } catch {
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
      }
      // Leaving one directory in the OS temp dir is not worth failing a run.
    };

    return {
      directory,
      databasePath,
      databaseUrl,
      handle,
      accounts,
      eventSlugs: {
        sameEditionMain: "renewal-2026-main",
        sameEditionSide: "renewal-2026-sideline",
        independentA: "renewal-standalone-a",
        independentB: "renewal-standalone-b",
        zeroSubmissionPrep: "renewal-prep-2027",
        pastEdition: "renewal-2025-past",
      },
      marker,
      workSlugs: {
        readable: "renewal-readable-work",
        notOptedIn: "renewal-not-opted-in-work",
        membersOnly: "renewal-members-only-work",
        sameEditionSide: "renewal-sideline-work",
        probe: probeSlug,
        dualPenA: DUAL_PEN_NAMES[0].workSlug,
        dualPenB: DUAL_PEN_NAMES[1].workSlug,
        sameNameA: SAME_NAME_PENS[0].workSlug,
        sameNameB: SAME_NAME_PENS[1].workSlug,
      },
      identities: {
        plainMember: { username: PLAIN_MEMBER_USERNAME },
        dualPen: { username: DUAL_PEN_USERNAME, penNames: DUAL_PEN_NAMES },
        sameName: SAME_NAME_PENS,
      },
      adminAccount,
      routes: {
        sameEditionReviews: "/reviews/renewal-2026-main",
        sameEditionSideEvent: "/events/renewal-2026-sideline",
        independentA: "/events/renewal-standalone-a",
        independentB: "/events/renewal-standalone-b",
        zeroSubmissionPrep: "/events/renewal-prep-2027",
        pastEdition: "/events/renewal-2025-past",
        readableWork: "/works/renewal-readable-work",
        notOptedInWork: "/works/renewal-not-opted-in-work",
        membersOnlyWork: "/works/renewal-members-only-work",
        sameEditionSideWork: "/works/renewal-sideline-work",
        fixtureProbe: `/works/${probeSlug}`,
        dualPenWorkA: `/works/${DUAL_PEN_NAMES[0].workSlug}`,
        dualPenWorkB: `/works/${DUAL_PEN_NAMES[1].workSlug}`,
        sameNameWorkA: `/works/${SAME_NAME_PENS[0].workSlug}`,
        sameNameWorkB: `/works/${SAME_NAME_PENS[1].workSlug}`,
      },
      cleanup,
    };
  } catch (error) {
    if (handle !== null) {
      try {
        handle.client.close();
      } catch {
        // Best-effort cleanup after a seeding failure.
      }
    }
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
}

async function main(): Promise<void> {
  const fixture = await createRenewalPreviewFixture();
  console.log(
    JSON.stringify(
      {
        directory: fixture.directory,
        databasePath: fixture.databasePath,
        databaseUrl: fixture.databaseUrl,
        marker: fixture.marker,
        password: RENEWAL_PREVIEW_PASSWORD,
        accounts: fixture.accounts,
        adminAccount: fixture.adminAccount,
        eventSlugs: fixture.eventSlugs,
        workSlugs: fixture.workSlugs,
        identities: fixture.identities,
        routes: fixture.routes,
        note: "Left open for browser acceptance. Sign in with POST /api/auth/login using any account above, then open the routes. Remove the directory when done.",
      },
      null,
      2,
    ),
  );
}

const isDirectRun =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectRun) {
  await main();
}
