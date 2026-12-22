import { describe, expect, it } from "vitest";
import {
  extractCustomCssArtistNote,
  toEventDto,
  toPublicBulletinDto,
  toPublicCustomCssSource,
  toPublicSalonPostDto,
  toPublicWorkDto,
  toPublicWorkReadingDto,
  toReviewDto,
  toWorkHoverPreviewDto,
  TOWER_TONE_KEYS,
  upsertEventInputSchema,
  WORK_HOVER_PREVIEW_MAX_EXCERPT_CHARS,
  type BulletinRow,
  type EventRow,
  type ReviewRow,
  type SalonPostRow,
  type WorkRow,
} from "@powlshaw/contracts";

describe("V6 public DTO projectors & zero-leak guarantees", () => {
  it("projects motifTag on PublicWorkDto and strips non-whitelisted sidenote metadata", () => {
    const work = {
      slug: "winter-bell",
      title: "冬夜铜铃",
      subtitle_hook: "一段漫长回响。",
      motif_tag: "雪霜 · 铜铃",
      structure_mode: "single",
      word_count: 3200,
      layout_preset: "classic_book",
      allow_robots_index: 0,
      visibility: "published",
      content_html: '<p>正文<span data-ps-sidenote-id="sn-1">①</span></p>',
      sidenotes_json: JSON.stringify([
        { id: "sn-1", index: 1, label: "①", contentHtml: "<p>旁注</p>", editorUserId: "private" },
      ]),
      bgm_meta_json: null,
    } as WorkRow;

    expect(toPublicWorkDto(work)).toEqual({
      slug: "winter-bell",
      title: "冬夜铜铃",
      subtitleHook: "一段漫长回响。",
      motifTag: "雪霜 · 铜铃",
      structureMode: "single",
      wordCount: 3200,
      layoutPreset: "classic_book",
      allowRobotsIndex: false,
    });

    // Rejects ULID work slugs in public projection.
    expect(toPublicWorkDto({ ...work, slug: "01ARZ3NDEKTSV4RRFFQ69G5FAV" })).toBeNull();

    expect(toPublicWorkReadingDto(work)?.sidenotes).toEqual([
      { id: "sn-1", index: 1, label: "①", contentHtml: "<p>旁注</p>" },
    ]);
  });

  it("projects free-alias ReviewDto without ever exposing reviewer_user_id or judge_id", () => {
    const row: ReviewRow = {
      id: "01ARZ3NDEKTSV4RRFFQ69G5FAV",
      event_id: "01ARZ3NDEKTSV4RRFFQ69G5FAW",
      track_id: "01ARZ3NDEKTSV4RRFFQ69G5FAX",
      submission_id: "01ARZ3NDEKTSV4RRFFQ69G5FAY",
      judge_id: null,
      judge_display_name: "夜航船",
      reviewer_user_id: "secret-user-001",
      body_markdown: "很好的结构",
      body_html: "<p>很好的结构</p>",
      pass_vote: "pass",
      import_dedup_hash: null,
      version: 1,
      deleted_at: null,
      updated_at: "2026-12-05T00:00:00.000Z",
      created_at: "2026-12-05T00:00:00.000Z",
    };

    const dto = toReviewDto(
      row,
      { kind: "work", visibility: "published", isRevealed: true },
      "guest",
      true,
    );
    expect(dto).toEqual({
      kind: "review",
      judgeDisplayName: "夜航船",
      isBoundJudge: false,
      bodyHtml: "<p>很好的结构</p>",
      passVote: "pass",
    });
    expect(JSON.stringify(dto)).not.toContain("secret-user-001");
  });

  it("projects V6 Salon NOTES/THREADS posts with referencedWorks while gating private quotes", () => {
    const noteRow: SalonPostRow = {
      id: "p1",
      user_id: "secret-user",
      author_id: null,
      display_name: "纸舟",
      channel: "notes",
      prefix_tag: null,
      proposal_status: null,
      title: null,
      body_markdown: "夜读笔记",
      body_html: "<p>夜读笔记</p>",
      source_work_id: null,
      source_ref_json: null,
      referenced_work_ids_json: "[]",
      visibility: "public",
      is_pinned: 0,
      is_collapsed: 0,
      collapsed_reason: null,
      replies_count: 2,
      deleted_at: null,
      updated_at: null,
      last_activity_at: "2026-12-05T01:00:00.000Z",
      created_at: "2026-12-05T01:00:00.000Z",
    };

    const dto = toPublicSalonPostDto(noteRow, undefined, [
      {
        slug: "winter-bell",
        title: "冬夜铜铃",
        bylineText: "木墨",
        doneCount: 12,
        wishCount: 4,
        memoCount: 3,
      },
    ]);
    expect(dto).toMatchObject({
      channel: "notes",
      prefixTag: null,
      title: null,
      bodyHtml: "<p>夜读笔记</p>",
      referencedWorks: [{ slug: "winter-bell", title: "冬夜铜铃" }],
    });
    expect(JSON.stringify(dto)).not.toContain("secret-user");

    // Quote post pointing to a missing/non-public source work, copyrighted book_chapter source_ref_json,
    // or legacy prefix_tag="摘句" without a verified published+revealed source MUST be blocked.
    expect(toPublicSalonPostDto({ ...noteRow, source_work_id: "hidden-work-id" })).toBeNull();
    expect(
      toPublicSalonPostDto({
        ...noteRow,
        prefix_tag: "摘句",
        source_work_id: null,
        source_ref_json: '{"targetType":"book_chapter","slug":"copyrighted-book","chapterIndex":3}',
      }),
    ).toBeNull();
    // Legacy prefix_tag="摘句" with verified source still masks raw bodyHtml and rejects ULID slugs.
    const legacyQuoteDto = toPublicSalonPostDto(
      { ...noteRow, prefix_tag: "摘句", source_work_id: "w1" },
      {
        workId: "w1",
        slug: "winter-bell",
        title: "冬夜铜铃",
        quoteText: "公开摘句",
        authorDisplayName: "木墨",
        visibility: "published",
        isRevealed: true,
      },
      [
        {
          slug: "01ARZ3NDEKTSV4RRFFQ69G5FAV",
          title: "bad-ulid",
          bylineText: "x",
          doneCount: 0,
          wishCount: 0,
          memoCount: 0,
        },
      ],
    );
    expect(legacyQuoteDto?.bodyHtml).toBeNull();
    expect(legacyQuoteDto?.quote?.slug).toBe("winter-bell");
    expect(legacyQuoteDto?.referencedWorks).toEqual([]);
  });

  it("projects Bulletin accordion detailHtml", () => {
    const bulletin: BulletinRow = {
      id: "b1",
      body_md: "第十届破晓开启征稿",
      body_html: "<p>第十届破晓开启征稿</p>",
      detail_markdown: "## 详细说明",
      detail_html: "<h2>详细说明</h2>",
      author_user_id: "admin-1",
      is_pinned: 1,
      published_at: "2026-12-05T00:00:00.000Z",
      created_at: "2026-12-05T00:00:00.000Z",
    };

    expect(toPublicBulletinDto(bulletin)).toEqual({
      bodyHtml: "<p>第十届破晓开启征稿</p>",
      detailHtml: "<h2>详细说明</h2>",
      isPinned: true,
      publishedAt: "2026-12-05T00:00:00.000Z",
    });
  });

  it("projects single-layer WorkHoverPreviewDto with strict visibility and byline masking and explicit opt-in CSS source gate (D75)", () => {
    const rawCssWithNote =
      "/* 装帧手记：以潮汐行距模拟暗礁回声 */\n.poem { letter-spacing: 0.12em; }";
    const work = {
      slug: "winter-bell",
      title: "冬夜铜铃",
      subtitle_hook: "",
      motif_tag: "雪霜 · 铜铃",
      word_count: 3200,
      visibility: "published",
      content_html: `<p>${"晨雾漫过纸页。".repeat(25)}</p><sidenote>不入预览</sidenote>`,
      typography_config_json: JSON.stringify({ shareCustomCssSource: true }),
      raw_custom_css: rawCssWithNote,
    } as WorkRow;

    const revealedBylines = {
      kind: "signed" as const,
      authors: [{ slug: "wood-ink", displayName: "木墨", postscriptMarkdown: "" }],
    };
    const blindBylines = { kind: "anonymous" as const, stageAliasCode: "#W26-7K3M" };

    // Public revealed work exposes plain-text bounded excerpt + opted-in CSS source & artist note.
    const pubPreview = toWorkHoverPreviewDto(work, revealedBylines, "guest");
    expect(pubPreview).not.toBeNull();
    expect(pubPreview?.isRevealed).toBe(true);
    expect(pubPreview?.excerpt).not.toContain("<p>");
    expect(pubPreview?.excerpt).not.toContain("不入预览");
    expect(Array.from(pubPreview!.excerpt).length).toBeLessThanOrEqual(
      WORK_HOVER_PREVIEW_MAX_EXCERPT_CHARS,
    );
    expect(toPublicCustomCssSource(work, revealedBylines)).toBe(rawCssWithNote);
    expect(extractCustomCssArtistNote(rawCssWithNote)).toEqual({
      artistNote: "装帧手记：以潮汐行距模拟暗礁回声",
      cssBody: ".poem { letter-spacing: 0.12em; }",
    });

    // Default opt-out (`shareCustomCssSource` absent or false) strictly blocks raw CSS comments (protects isolated aliases).
    expect(
      toPublicCustomCssSource({ ...work, typography_config_json: "{}" }, revealedBylines),
    ).toBeNull();
    expect(
      toPublicCustomCssSource(
        { ...work, typography_config_json: JSON.stringify({ shareCustomCssSource: false }) },
        revealedBylines,
      ),
    ).toBeNull();

    // Blind unrevealed work keeps stageAliasCode in preview and strictly blocks CSS source even if opted in.
    const blindPreview = toWorkHoverPreviewDto(work, blindBylines, "guest");
    expect(blindPreview?.bylines).toEqual(blindBylines);
    expect(blindPreview?.isRevealed).toBe(false);
    expect(toPublicCustomCssSource(work, blindBylines)).toBeNull();

    // Member access does not make the work or its CSS public.
    const internalWork = { ...work, visibility: "members_only" as const };
    expect(toWorkHoverPreviewDto(internalWork, revealedBylines, "guest")).toBeNull();
    expect(toWorkHoverPreviewDto(internalWork, revealedBylines, "member")?.slug).toBe(
      "winter-bell",
    );
    expect(toPublicCustomCssSource(internalWork, revealedBylines)).toBeNull();
    for (const visibility of ["draft", "pending_review", "submitted_sealed"] as const) {
      const restricted = { ...work, visibility };
      expect(toWorkHoverPreviewDto(restricted, revealedBylines, "guest")).toBeNull();
      expect(toWorkHoverPreviewDto(restricted, revealedBylines, "member")).toBeNull();
      expect(toWorkHoverPreviewDto(restricted, blindBylines, "member")).toBeNull();
      expect(toPublicCustomCssSource(restricted, revealedBylines)).toBeNull();
    }
    expect(
      toWorkHoverPreviewDto({ ...work, slug: "01ARZ3NDEKTSV4RRFFQ69G5FAV" }, revealedBylines),
    ).toBeNull();
  });

  it("projects optional Creator Talk summary thread ID on EventDto from capabilities_config_json (05 §3.1, D75)", () => {
    const baseEvent: EventRow = {
      id: "01ARZ3NDEKTSV4RRFFQ69G5FAV",
      parent_event_id: null,
      slug: "powlshaw-10",
      title: "第十届破晓",
      category: "powlshaw_main",
      edition_number: 10,
      round_code: null,
      status: "talk",
      intake_open: 0,
      review_open: 0,
      taken_down_at: null,
      taken_down_reason: null,
      version: 1,
      cron_notified_flags: 0,
      blind_release_mode: "immediate",
      require_submission_audit: 0,
      enable_pass_ticket: 1,
      capabilities_config_json: JSON.stringify({
        visibilityMode: "public_signed",
        talkSummaryThreadId: "ps10-talk-summary",
      }),
      active_rule_snapshot_id: null,
      manifesto_markdown: "导语",
      errata_log_json: "[]",
      writing_deadline_at: null,
      review_deadline_at: null,
      emblem_asset_key: null,
      accent_key: null,
      cover_numeral: "10",
      sort_order: 10,
      created_at: "2026-12-05T00:00:00.000Z",
    };

    expect(toEventDto(baseEvent).talkSummaryThreadId).toBe("ps10-talk-summary");
    expect(
      toEventDto({
        ...baseEvent,
        capabilities_config_json: JSON.stringify({
          visibilityMode: "public_signed",
          talkSummaryThreadId: "../evil/path",
        }),
      }).talkSummaryThreadId,
    ).toBeNull();

    for (const tone of TOWER_TONE_KEYS) {
      expect(toEventDto({ ...baseEvent, emblem_asset_key: tone }).emblemAssetKey).toBe(tone);
      expect(
        upsertEventInputSchema.safeParse({
          parentEventSlug: null,
          slug: "winter-2026",
          title: "2026 冬活",
          category: "special_event",
          editionNumber: null,
          roundCode: null,
          capabilities: { visibilityMode: "public_signed" },
          writingDeadlineAt: null,
          reviewDeadlineAt: null,
          emblemAssetKey: tone,
          coverNumeral: null,
        }).success,
      ).toBe(true);
    }

    for (const retiredKey of ["armillary", "owl", "reserve-shiqing", "comet"]) {
      expect(
        upsertEventInputSchema.safeParse({
          parentEventSlug: null,
          slug: "winter-2026",
          title: "2026 冬活",
          category: "special_event",
          editionNumber: null,
          roundCode: null,
          capabilities: { visibilityMode: "public_signed" },
          writingDeadlineAt: null,
          reviewDeadlineAt: null,
          emblemAssetKey: retiredKey,
          coverNumeral: null,
        }).success,
      ).toBe(false);
    }
  });
});
