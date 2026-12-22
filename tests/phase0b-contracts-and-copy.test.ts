import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it, vi } from "vitest";
import type { DatabaseHandle } from "../packages/db/src/client.ts";
import { createP2Database } from "./helpers/p2-db.ts";
import {
  ACTIVE_FLEURON_STYLES,
  ALL_WORK_LAYOUTS,
  BINDERY_IMAGE_FETCH_CONCURRENCY,
  cacheLifeForTag,
  cacheTag,
  CHAPTER_NOTE_PARAGRAPH_INDEX,
  collectCopyLeafPaths,
  COPY_OVERRIDE_KEYS,
  copyOverridesSchema,
  createMarginBubbleInputSchema,
  createSalonPostInputSchema,
  DEFAULT_EPIGRAPH_COUNT,
  DEFAULT_EPIGRAPH_MAX_CHARS,
  DEFAULT_EPIGRAPH_MIN_CHARS,
  eventCapabilitiesConfigSchema,
  FLEURON_STYLES,
  FOUNDED_YEAR,
  isCopyOverrideKey,
  LAB_CATALOG_IDS,
  LEGACY_FLEURON_STYLES,
  maskSpoilerChapterDensity,
  MAX_COPY_OVERRIDE_LENGTH,
  normalizeFleuronStyle,
  normalizeSafeNextPath,
  PAPER_THEMES,
  PROLOGUE_EPIGRAPH_INIT_SCRIPT,
  PROLOGUE_EPIGRAPH_LEAD,
  publishWorkInputSchema,
  SEARCH_PUBLIC_GROUPS,
  SILK_LAYER_RESIZE_DEBOUNCE_MS,
  SITE_COPY_NAMESPACES,
  submitAskboxQuestionInputSchema,
  THEME_INIT_SCRIPT,
  toWorkIndexListEntryDto,
  TRACK_VARIANTS,
  upsertReadingEssayInputSchema,
  upsertReviewInputSchema,
  validateEventCapabilities,
  WORK_SKIN_GROUPS,
  workTypographyConfigSchema,
  ZONE_IDS,
  type WorkRow,
} from "@powlshaw/contracts";
import {
  DEFAULT_CHARTER_MD,
  DEFAULT_EPIGRAPH_POOL,
  DEFAULT_PROLOGUE_AUDIO_ASSET_KEY,
  formatSiteCopy,
  getSiteCopyByKey,
  INACTIVE_COPY_KEYS,
  resolveSiteCopy,
  SITE_COPY,
} from "../apps/web/src/config/site-copy.ts";
import robots, { AI_TRAINING_USER_AGENTS } from "../apps/web/src/app/robots.ts";
import { getSitemapEntries } from "../apps/web/src/server/seo/sitemap.ts";

const sitemapDb = vi.hoisted(() => ({ handle: undefined as DatabaseHandle | undefined }));
vi.mock("../apps/web/src/server/db/index.ts", () => ({
  getDatabase: async () => {
    sitemapDb.handle ??= await createP2Database();
    return sitemapDb.handle;
  },
}));

afterAll(() => {
  sitemapDb.handle?.client.close();
  sitemapDb.handle = undefined;
});

describe("Phase 0c · V6.0 site-copy.ts, CopyOverrideKey & Prologue 12-epigraph pool", () => {
  it("round-trips all live overrides together without changing archived or default copy", () => {
    const active = COPY_OVERRIDE_KEYS.filter((key) => !INACTIVE_COPY_KEYS.has(key));
    const defaults = COPY_OVERRIDE_KEYS.map((key) => getSiteCopyByKey(SITE_COPY, key));
    const overrides = Object.fromEntries(active.map((key) => [key, "测试 " + key]));
    const saved = resolveSiteCopy(copyOverridesSchema.parse(overrides));
    COPY_OVERRIDE_KEYS.forEach((key, index) => {
      expect(getSiteCopyByKey(saved, key), key).toBe(
        INACTIVE_COPY_KEYS.has(key) ? defaults[index] : overrides[key],
      );
      expect(getSiteCopyByKey(SITE_COPY, key), key).toBe(defaults[index]);
    });
  });

  it("resolves independent gallery states and edition labels without altering the defaults", () => {
    const overrides = {
      "empty.salonFolios": "散叶为空",
      "empty.salonFoliosFiltered": "换个条件",
      "empty.salonNotes": "没有随笔",
      "empty.salonThreads": "没有讨论",
      "pages.events.activitiesByEdition": "届次目录",
      "pages.salon.enterNotesAction": "看随笔",
      "pages.salon.enterThreadsAction": "看讨论",
    } as const;
    const saved = resolveSiteCopy(overrides);
    for (const key of Object.keys(overrides) as (keyof typeof overrides)[]) {
      expect(INACTIVE_COPY_KEYS.has(key)).toBe(false);
      expect(getSiteCopyByKey(saved, key)).toBe(overrides[key]);
    }
    const defaults = resolveSiteCopy({});
    expect(defaults.empty.salonFolios).toBe("暂无动态");
    expect(defaults.empty.salonThreads).toBe("暂无动态");
    expect(defaults.pages.events.activitiesByEdition).toBe("按届查找");
    expect(INACTIVE_COPY_KEYS.has("desk.curator.confirmRevealDanger")).toBe(true);
  });

  it("keeps SITE_COPY leaf paths 1:1 identical with COPY_OVERRIDE_KEYS and covers all 6 namespaces", () => {
    const actualKeys = collectCopyLeafPaths(SITE_COPY as unknown as Record<string, unknown>);
    expect(actualKeys).toEqual([...COPY_OVERRIDE_KEYS]);
    expect(COPY_OVERRIDE_KEYS.length).toBeGreaterThan(200);

    for (const ns of SITE_COPY_NAMESPACES) {
      expect(actualKeys.some((key) => key.startsWith(`${ns}.`))).toBe(true);
      expect(cacheLifeForTag(cacheTag.siteCopy(ns))).toBe("days");
    }

    for (const key of COPY_OVERRIDE_KEYS) {
      expect(isCopyOverrideKey(key)).toBe(true);
      const value = getSiteCopyByKey(SITE_COPY, key);
      expect(value.trim().length, `empty copy at ${key}`).toBeGreaterThan(0);
      expect(value).not.toMatch(/TODO|TBD|FIXME|占位符/i);
    }
  });

  it("validates copyOverridesSchema against whitelist and reflects V6 EST. 2017 & 实验室 copy", () => {
    expect(copyOverridesSchema.parse({})).toEqual({});
    const valid = {
      "prologue.primaryActionLabel": "推门入集",
      "errors.notFoundTitle": "卷宗未见",
    } as const;
    expect(copyOverridesSchema.parse(valid)).toEqual(valid);

    expect(copyOverridesSchema.safeParse({ "prologue.nonExistent": "值" }).success).toBe(false);
    expect(copyOverridesSchema.safeParse({ "prologue.primaryActionLabel": "" }).success).toBe(
      false,
    );
    expect(
      copyOverridesSchema.safeParse({
        "prologue.primaryActionLabel": "字".repeat(MAX_COPY_OVERRIDE_LENGTH + 1),
      }).success,
    ).toBe(false);

    const resolved = resolveSiteCopy(valid);
    expect(resolved.prologue.primaryActionLabel).toBe("推门入集");
    expect(resolved.errors.notFoundTitle).toBe("卷宗未见");
    expect(SITE_COPY.prologue.primaryActionLabel).toBe("Fly Me To The Dawn");
    expect(SITE_COPY.prologue.secondaryActionLabel).toBe("共读室");
    expect(SITE_COPY.errors.unexpectedErrorTitle).toBe("此门不能从这一侧打开");
    expect(SITE_COPY.errors.unexpectedErrorDescription).toBe("当前入口未加载，请重试或返回首页。");
    expect(SITE_COPY.prologue.colophonLabel).toBe("POWLSHAW · EST. 2017");
    expect(SITE_COPY.chrome.nav.lab).toBe("实验室");
    expect(SITE_COPY.pages.lab.title).toBe("实验室");
    expect(formatSiteCopy(SITE_COPY.chrome.nav.inboxUnreadTemplate, { count: 3 })).toBe("消息 3");
  });

  it("provides 12 dual-ink 「哦，对了，」 prologue epigraphs, null default audio key, and V6 charter", () => {
    expect(FOUNDED_YEAR).toBe(2017);
    expect(DEFAULT_PROLOGUE_AUDIO_ASSET_KEY).toBeNull();
    expect(DEFAULT_EPIGRAPH_POOL).toHaveLength(DEFAULT_EPIGRAPH_COUNT);
    expect(new Set(DEFAULT_EPIGRAPH_POOL).size).toBe(DEFAULT_EPIGRAPH_COUNT);
    for (const line of DEFAULT_EPIGRAPH_POOL) {
      expect(line.startsWith(PROLOGUE_EPIGRAPH_LEAD), line).toBe(true);
      const codePoints = [...line].length;
      expect(codePoints, line).toBeGreaterThanOrEqual(DEFAULT_EPIGRAPH_MIN_CHARS);
      expect(codePoints, line).toBeLessThanOrEqual(DEFAULT_EPIGRAPH_MAX_CHARS);
    }

    expect(DEFAULT_CHARTER_MD).toContain("破晓写作组（创社于 2017 年）");
    expect(DEFAULT_CHARTER_MD).toContain("第 10 届起取消硬二分分类");
    expect(DEFAULT_CHARTER_MD).toContain("实验室");
  });

  it("locks V6 4 paper themes, 5 zones, 4 skin groups covering 8+2 layouts, 6 lab items, and 6 search groups", () => {
    expect(PAPER_THEMES).toEqual(["washi", "porcelain", "dawn", "gallery"]);
    expect(ZONE_IDS).toEqual(["core", "prologue", "salon", "wander", "works"]);
    expect(TRACK_VARIANTS).toEqual(["literary", "fantasy", "scifi", "out_of_comp", "special"]);
    expect(LAB_CATALOG_IDS).toHaveLength(6);
    expect(LAB_CATALOG_IDS).not.toContain("bp_duel");
    expect(SEARCH_PUBLIC_GROUPS).toEqual([
      "works",
      "authors",
      "reviews",
      "essays",
      "salon",
      "book_chapters",
    ]);

    const groupedLayouts = WORK_SKIN_GROUPS.flatMap((group) => [...group.presets]);
    expect(groupedLayouts).toHaveLength(ALL_WORK_LAYOUTS.length);
    expect([...groupedLayouts].sort()).toEqual([...ALL_WORK_LAYOUTS].sort());
    expect(SILK_LAYER_RESIZE_DEBOUNCE_MS).toBe(120);
    expect(BINDERY_IMAGE_FETCH_CONCURRENCY).toBe(3);

    expect(ACTIVE_FLEURON_STYLES).toEqual([
      "cjk_rings",
      "feather",
      "twig",
      "eclipse_phases",
      "arch_portal",
    ]);
    expect(LEGACY_FLEURON_STYLES).toEqual(["ivy", "asterism", "triple_zero"]);
    expect(FLEURON_STYLES).toEqual([...ACTIVE_FLEURON_STYLES, ...LEGACY_FLEURON_STYLES]);

    const defaultTypography = workTypographyConfigSchema.parse({});
    expect(defaultTypography.shareCustomCssSource).toBe(false);
    expect(defaultTypography.fleuronStyle).toBe("cjk_rings");

    for (const style of FLEURON_STYLES) {
      expect(workTypographyConfigSchema.parse({ fleuronStyle: style }).fleuronStyle).toBe(style);
    }
    expect(workTypographyConfigSchema.safeParse({ fleuronStyle: "unknown" }).success).toBe(false);

    expect(normalizeFleuronStyle(undefined)).toBe("cjk_rings");
    expect(normalizeFleuronStyle(null)).toBe("cjk_rings");
    expect(normalizeFleuronStyle("triple_zero")).toBe("cjk_rings");
    expect(normalizeFleuronStyle("cjk-rings")).toBe("cjk_rings");
    expect(normalizeFleuronStyle("ivy")).toBe("twig");
    expect(normalizeFleuronStyle("floral")).toBe("twig");
    expect(normalizeFleuronStyle("asterism")).toBe("eclipse_phases");
    expect(normalizeFleuronStyle("eclipse-phases")).toBe("eclipse_phases");
    expect(normalizeFleuronStyle("arch-portal")).toBe("arch_portal");
    expect(normalizeFleuronStyle("feather")).toBe("feather");

    expect(SITE_COPY.desk.editor.fleuronLabel).toBe("章节尾花");
    expect(SITE_COPY.desk.editor.fleuronCjkRings).toBe("三连零 〇〇〇");
    expect(SITE_COPY.desk.editor.fleuronFeather).toBe("孤羽");
    expect(SITE_COPY.desk.editor.fleuronTwig).toBe("折枝");
    expect(SITE_COPY.desk.editor.fleuronEclipsePhases).toBe("日蚀");
    expect(SITE_COPY.desk.editor.fleuronArchPortal).toBe("拱门");
  });
});

describe("Phase 0c · V6 Composite DTO privacy, D73 capability gate & Action schemas", () => {
  const sampleWork: WorkRow = {
    id: "01ARZ3NDEKTSV4RRFFQ69G5FAV",
    slug: "w26-7k3m-rain",
    title: "雨夜钟表匠",
    subtitle_hook: "关于潮汐的旧钟。",
    motif_tag: "潮汐 · 钟摆",
    structure_mode: "single",
    toc_json: "[]",
    content_html: "<p>正文</p>",
    content_doc_json: null,
    sidenotes_json: "[]",
    word_count: 4200,
    layout_preset: "classic_book",
    typography_config_json: "{}",
    raw_custom_css: "",
    compiled_scoped_css: "",
    color_scheme_policy: "follow_site",
    bgm_meta_json: null,
    attachment_keys_json: "[]",
    lore_universe_id: null,
    visibility: "published",
    folio_listed: 0,
    folio_status: "completed",
    allow_robots_index: 0,
    needs_search_reindex: 0,
    version: 1,
    initial_published_at: "2026-12-01T12:00:00.000Z",
    content_updated_at: "2026-12-02T01:00:00.000Z",
    created_at: "2026-11-30T09:12:33.456Z",
  };

  it("strips dates, stamps, finalist badges, preserves motifTag, and rejects ULID slugs on anonymous works", () => {
    const projected = toWorkIndexListEntryDto({
      indexLabel: "01",
      work: sampleWork,
      bylines: { kind: "anonymous", stageAliasCode: "#W26-7K3M" },
      trackVariant: "literary",
      publishedDateLabel: "2026-12-01",
      stampBadge: "updated",
      isFinalist: true,
    });
    expect(projected).toEqual({
      indexLabel: "01",
      slug: "w26-7k3m-rain",
      title: "雨夜钟表匠",
      subtitleHook: "关于潮汐的旧钟。",
      motifTag: "潮汐 · 钟摆",
      trackVariant: "literary",
      trackName: null,
      bylines: { kind: "anonymous", stageAliasCode: "#W26-7K3M" },
      wordCount: 4200,
      publishedDateLabel: null,
      stampBadge: null,
      isFinalist: false,
      eventBadge: null,
      reviewsHref: null,
      tags: [],
    });

    expect(
      toWorkIndexListEntryDto({
        indexLabel: "01",
        work: { ...sampleWork, slug: "01ARZ3NDEKTSV4RRFFQ69G5FAV" },
        bylines: { kind: "anonymous", stageAliasCode: "#W26-7K3M" },
        trackVariant: "literary",
      }),
    ).toBeNull();

    expect(
      toWorkIndexListEntryDto({
        indexLabel: "01",
        work: { ...sampleWork, visibility: "submitted_sealed" },
        bylines: { kind: "anonymous", stageAliasCode: "#W26-7K3M" },
        trackVariant: "literary",
      }),
    ).toBeNull();
  });

  it("masks future chapter bubble density counts when spoiler lock is active (07 §3.3)", () => {
    const toc = maskSpoilerChapterDensity(
      [
        { chapterIndex: 1, title: "第一章", wordCount: 3000, bubbleCount: 5 },
        { chapterIndex: 2, title: "第二章", wordCount: 3200, bubbleCount: 18 },
      ],
      {
        isEnrolled: true,
        spoilerLockEnabled: true,
        lastChapterIndex: 1,
        completedChapterIndices: [1],
      },
    );
    expect(toc[0]?.bubbleDensityCount).toBe(5);
    expect(toc[1]?.isLockedBySpoiler).toBe(true);
    expect(toc[1]?.bubbleDensityCount).toBeNull();
  });

  it("enforces D73 capability restrictions, V6 free-alias reviews, salon NOTES/THREADS, motifTag, and askbox rules", () => {
    // Active V6 capabilities pass:
    expect(
      validateEventCapabilities({
        visibilityMode: "stage_anonymous",
        allowOfflineKeywordsDisplay: true,
      }).ok,
    ).toBe(true);
    expect(
      eventCapabilitiesConfigSchema.safeParse({
        visibilityMode: "public_signed",
        allowOfflineKeywordsDisplay: false,
        talkSummaryThreadId: "ps10-talk-recap",
      }).success,
    ).toBe(true);
    expect(
      eventCapabilitiesConfigSchema.safeParse({
        visibilityMode: "public_signed",
        talkSummaryThreadId: "../bad",
      }).success,
    ).toBe(false);

    // D73 deferred experimental capabilities, extra unknown keys, and non-objects are strictly rejected:
    for (const deferred of [
      null,
      [],
      "public_signed",
      { visibilityMode: "public_signed", bpTagPool: ["x"] },
      { visibilityMode: "public_signed", pairing_mode: "faction_bp_battle" },
      { visibilityMode: "stage_anonymous", pairingMode: "faction_bp_battle" },
      { visibilityMode: "public_signed", pairingMode: "keyword_pool" },
      { visibilityMode: "public_signed", credentialMode: "versioned_traits" },
      { visibilityMode: "public_signed", readingMode: "aquinas_parallel" },
      { visibilityMode: "stage_anonymous", interactionMode: "match_approval_vote" },
      { visibilityMode: "public_signed", ruleSnapshotKind: "crisis_traits" },
    ]) {
      expect(validateEventCapabilities(deferred).ok).toBe(false);
      expect(eventCapabilitiesConfigSchema.safeParse(deferred).success).toBe(false);
    }

    // V6 free-alias review input defaults bindPublicJudgeProfile=false, requires bindAuthorSlug when true, and rejects blank alias:
    const reviewParsed = upsertReviewInputSchema.parse({
      eventSlug: "ps-10-r1",
      trackSlug: "literary",
      workSlug: "w26-7k3m-rain",
      judgeDisplayName: "夜航船",
      bodyMarkdown: "读罢留香。",
      passVote: "pass",
    });
    expect(reviewParsed.bindPublicJudgeProfile).toBe(false);
    expect(
      upsertReviewInputSchema.safeParse({
        eventSlug: "ps-10-r1",
        trackSlug: "literary",
        workSlug: "w26-7k3m-rain",
        judgeDisplayName: "夜航船",
        bindPublicJudgeProfile: true,
        bodyMarkdown: "正文",
        passVote: null,
      }).success,
    ).toBe(false);
    expect(
      upsertReviewInputSchema.safeParse({
        eventSlug: "ps-10-r1",
        trackSlug: "literary",
        workSlug: "w26-7k3m-rain",
        judgeDisplayName: "夜航船",
        bindPublicJudgeProfile: true,
        bindAuthorSlug: "wood-ink",
        bodyMarkdown: "正文",
        passVote: null,
      }).success,
    ).toBe(true);
    expect(
      upsertReviewInputSchema.safeParse({
        eventSlug: "ps-10-r1",
        trackSlug: "literary",
        workSlug: "w26-7k3m-rain",
        judgeDisplayName: "   ",
        bodyMarkdown: "正文",
        passVote: null,
      }).success,
    ).toBe(false);

    // Rejects ULID work slug in publishWorkInputSchema & inverted offsets in createMarginBubbleInputSchema:
    expect(
      publishWorkInputSchema.safeParse({
        slug: "01arz3ndektsv4rrffq69g5fav",
        title: "冬夜钟声",
        contentDocJson: null,
        contentHtml: "<p>正文</p>",
        typographyConfig: {},
        visibility: "draft",
        authorSlugs: ["wood-ink"],
      }).success,
    ).toBe(false);
    expect(
      createMarginBubbleInputSchema.safeParse({
        targetType: "work",
        targetRef: "winter-bell",
        authorSlug: "wood-ink",
        quoteExact: "一句",
        quotePrefix: "",
        quoteSuffix: "",
        paragraphIndex: 0,
        charOffsetStart: 100,
        charOffsetEnd: 10,
        noteText: "笔记",
        visibility: "private_self",
      }).success,
    ).toBe(false);

    // D75 co-reading Chapter Notes (paragraphIndex = -1): accepts empty quote + zero offsets + non-empty noteText; rejects malformed combos.
    expect(
      createMarginBubbleInputSchema.safeParse({
        targetType: "book_chapter",
        targetRef: "invisible-cities:3",
        authorSlug: "wood-ink",
        quoteExact: "",
        quotePrefix: "",
        quoteSuffix: "",
        paragraphIndex: CHAPTER_NOTE_PARAGRAPH_INDEX,
        charOffsetStart: 0,
        charOffsetEnd: 0,
        noteText: "这一章的镜像城市结构读完令人恍惚。",
        visibility: "co_reading_shared",
      }).success,
    ).toBe(true);
    expect(
      createMarginBubbleInputSchema.safeParse({
        targetType: "book_chapter",
        targetRef: "invisible-cities:3",
        authorSlug: "wood-ink",
        quoteExact: "",
        quotePrefix: "",
        quoteSuffix: "",
        paragraphIndex: CHAPTER_NOTE_PARAGRAPH_INDEX,
        charOffsetStart: 0,
        charOffsetEnd: 0,
        noteText: "   ",
        visibility: "co_reading_shared",
      }).success,
    ).toBe(false);
    expect(
      createMarginBubbleInputSchema.safeParse({
        targetType: "book_chapter",
        targetRef: "invisible-cities:3",
        authorSlug: "wood-ink",
        quoteExact: "不应填引文",
        quotePrefix: "",
        quoteSuffix: "",
        paragraphIndex: CHAPTER_NOTE_PARAGRAPH_INDEX,
        charOffsetStart: 0,
        charOffsetEnd: 0,
        noteText: "总批",
        visibility: "co_reading_shared",
      }).success,
    ).toBe(false);

    // V6 publishWorkInputSchema supports motifTag <= 16 chars:
    expect(
      publishWorkInputSchema.safeParse({
        title: "冬夜钟声",
        motifTag: "雪霜 · 铜铃",
        contentDocJson: null,
        contentHtml: "<p>正文</p>",
        typographyConfig: {},
        visibility: "draft",
        authorSlugs: ["wood-ink"],
      }).success,
    ).toBe(true);
    expect(
      publishWorkInputSchema.safeParse({
        title: "冬夜钟声",
        motifTag: "字".repeat(17),
        contentDocJson: null,
        contentHtml: "<p>正文</p>",
        typographyConfig: {},
        visibility: "draft",
        authorSlugs: ["wood-ink"],
      }).success,
    ).toBe(false);

    // V6 Salon: NOTES allows null title, THREADS requires non-empty title, book_chapter public blocked:
    expect(
      createSalonPostInputSchema.safeParse({
        channel: "notes",
        authorSlug: "wood-ink",
        title: null,
        bodyMarkdown: "夜读随记",
        visibility: "public",
      }).success,
    ).toBe(true);
    expect(
      createSalonPostInputSchema.safeParse({
        channel: "threads",
        authorSlug: "wood-ink",
        title: null,
        bodyMarkdown: "长评正文",
        visibility: "public",
      }).success,
    ).toBe(false);
    expect(
      createSalonPostInputSchema.safeParse({
        channel: "notes",
        authorSlug: "wood-ink",
        title: null,
        bodyMarkdown: "摘句内容",
        visibility: "public",
        quoteSource: {
          targetType: "book_chapter",
          slug: "invisible-cities",
          chapterIndex: 2,
          quoteText: "受版权隔离保护的章节句子",
        },
      }).success,
    ).toBe(false);

    expect(
      submitAskboxQuestionInputSchema.safeParse({
        scopeType: "event_talk",
        targetEventSlug: "ps-10-r1",
        targetWorkSlug: "w26-7k3m-rain",
        targetAuthorSlug: "leaked-author",
        senderAuthorSlug: null,
        isAnonymous: true,
        questionText: "请问构思来源？",
      }).success,
    ).toBe(false);

    expect(
      upsertReadingEssayInputSchema.safeParse({
        bookSlug: "invisible-cities",
        authorSlug: "wood-ink",
        title: "读后长评",
        contentDocJson: "{}",
        contentHtml: "<p>正文</p>",
        quotedOriginalWordsCount: 1001,
        hasSpoilerWarning: false,
        maxSpoilerChapterIndex: null,
        visibility: "public",
      }).success,
    ).toBe(false);

    expect(normalizeSafeNextPath("//evil.example.com")).toBe("/home");
    expect(normalizeSafeNextPath("/\\evil.example.com")).toBe("/home");
    expect(normalizeSafeNextPath("/\t/evil.example.com")).toBe("/home");
    expect(normalizeSafeNextPath("/\n/evil.example.com")).toBe("/home");
    expect(normalizeSafeNextPath("/\r/evil.example.com")).toBe("/home");
    expect(normalizeSafeNextPath("/desk/editor")).toBe("/desk/editor");
  });
});

describe("Phase 0c · Root layout, CSP scripts, robots.ts, and sitemap.ts baselines", () => {
  it("locks RootLayout default robots to noindex/nofollow and syncs both pre-paint scripts with phase0-csp.mjs", async () => {
    const layoutSource = await readFile(
      fileURLToPath(new URL("../apps/web/src/app/layout.tsx", import.meta.url)),
      "utf8",
    );
    expect(layoutSource).toContain("robots: { index: false, follow: false }");
    expect(layoutSource).toContain("THEME_INIT_SCRIPT");
    expect(layoutSource).not.toContain('data-theme="light"');
    expect(THEME_INIT_SCRIPT).toContain("ps-theme");
    expect(THEME_INIT_SCRIPT).toContain("ps-paper");
    expect(PROLOGUE_EPIGRAPH_INIT_SCRIPT).toContain("ps-epigraph-pool");

    const cspModulePath = "../apps/web/scripts/phase0-csp.mjs";
    const cspScript = (await import(/* @vite-ignore */ cspModulePath)) as {
      THEME_INIT_SCRIPT: string;
      PROLOGUE_EPIGRAPH_INIT_SCRIPT: string;
    };
    expect(cspScript.THEME_INIT_SCRIPT).toBe(THEME_INIT_SCRIPT);
    expect(cspScript.PROLOGUE_EPIGRAPH_INIT_SCRIPT).toBe(PROLOGUE_EPIGRAPH_INIT_SCRIPT);
  });

  it("blocks all 7 AI crawlers, removes retired /_lore-teaser from robots.ts, and keeps 5 sitemap routes", async () => {
    const robotConfig = robots();
    expect(AI_TRAINING_USER_AGENTS).toEqual([
      "GPTBot",
      "CCBot",
      "ClaudeBot",
      "Google-Extended",
      "Bytespider",
      "Amazonbot",
      "Meta-ExternalAgent",
    ]);
    const rules = Array.isArray(robotConfig.rules) ? robotConfig.rules : [robotConfig.rules];
    const wildcardRule = rules.find((r) => r.userAgent === "*");
    expect(wildcardRule?.disallow).toEqual(["/api/", "/desk/", "/inbox", "/_forbidden"]);
    const aiRule = rules.find((r) => Array.isArray(r.userAgent) && r.userAgent.includes("GPTBot"));
    expect(aiRule?.disallow).toBe("/");

    const sitemapShell = await readFile(
      fileURLToPath(new URL("../apps/web/src/app/sitemap.ts", import.meta.url)),
      "utf8",
    );
    expect(sitemapShell).toContain("@/server/seo/sitemap");
    expect(sitemapShell.trim().split("\n").length).toBeLessThanOrEqual(10);

    const entries = await getSitemapEntries();
    const paths = entries.map((entry) => new URL(entry.url).pathname);
    // P3 appends opt-in public works (`/works/<slug>`) and authors
    // (`/authors/<slug>`) after the frozen static set (D05); everything else
    // stays out of the sitemap.
    expect(paths.slice(0, 5)).toEqual(["/", "/home", "/about", "/powlshaw", "/events"]);
    for (const path of paths.slice(5)) {
      expect(path).toMatch(/^\/(?:works|authors)\/[a-z0-9-]+$/);
    }
  });
});
