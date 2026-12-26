import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import {
  circleExcerptReplyInput,
  circleExcerptSaveInput,
  hasVisibleText,
  isCacheTag,
  isValidDisplayName,
  powlshawLibraryWorkOutput,
  powlshawSalonListOutput,
  toAskboxItemDto,
  toEventSubmissionDto,
  toReviewDto,
  toReviewPostscriptDto,
  type AskboxItemRow,
  type EventSubmissionRow,
  type ReviewPostscriptRow,
  type ReviewRow,
} from "@powlshaw/contracts";
import {
  buildCanonicalParagraph,
  createTextAnchorV3,
  relocateTextAnchorV3,
  solveSelectionDockPosition,
} from "@powlshaw/reader-core";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import {
  BACKUP_FORMAT_VERSION,
  sanitizeSovereignDump,
  type DatabaseDump,
} from "../apps/web/src/server/backup/bundle";
import { withPrivateNoStore } from "../apps/web/src/server/http/private-response";

const now = "2026-12-25T00:00:00.000Z";

describe("sovereign cultural archive", () => {
  const live = { id: "live", status: "active", deleted_at: null, taken_down_at: null };
  const books = [
    live,
    { ...live, id: "deleted", deleted_at: now },
    { ...live, id: "down", status: "taken_down" },
    { ...live, id: "legacy-down", taken_down_at: now },
  ];
  const asset = (ownerId: string) => ({
    owner_type: "reading_book",
    owner_id: ownerId,
    storage_key: "books/" + ownerId + "/cover.png",
    scope: "published",
    status: "active",
  });
  const archive = (tables: DatabaseDump["tables"]) =>
    sanitizeSovereignDump(
      { formatVersion: BACKUP_FORMAT_VERSION, capturedAt: now, tables },
      "2026-12-25",
    );

  it("drops private and unknown settings and keeps only eligible books and their assets", () => {
    const settings = [
      {
        key: "mobile.essay-draft.scope.live.pen",
        value: { bookId: "live", title: "private draft" },
      },
      { key: "mobile.primary-pen.scope", value: "private pen" },
      { key: "mobile.circle.list.61.reply." + now + ".id", value: { body: "private reply" } },
      { key: "future.setting", value: "private value" },
    ].map(({ key, value }) => ({
      key,
      value_json: JSON.stringify(value),
      updated_by_id: "private-owner",
      updated_at: now,
    }));
    const result = archive([
      { name: "site_settings", rows: settings },
      { name: "reading_books", rows: books },
      { name: "media_assets", rows: [...books.map((book) => asset(book.id)), asset("missing")] },
    ]);

    expect(result.tables).toEqual([
      { name: "site_settings", rows: [] },
      { name: "reading_books", rows: [live] },
      { name: "media_assets", rows: [asset("live")] },
    ]);
    expect(JSON.stringify(result)).not.toContain("private-owner");
    expect(settings).toHaveLength(4);
  });

  it("applies the public book gate to every dependent record, including historical takedowns", () => {
    const concluded = { ...live, id: "closed", status: "concluded" };
    const candidates = [
      concluded,
      { ...live, id: "history", deleted_from_status: "taken_down" },
      { ...live, id: "unknown", status: "unknown" },
    ];
    const tables: DatabaseDump["tables"] = [
      { name: "reading_books", rows: candidates },
      {
        name: "reading_chapters",
        rows: candidates.map(({ id }) => ({ id: "ch-" + id, book_id: id })),
      },
      {
        name: "margin_bubbles",
        rows: candidates.map(({ id }) => ({
          id: "note-" + id,
          target_type: "book_chapter",
          target_id: "ch-" + id,
          visibility: "co_reading_shared",
        })),
      },
      {
        name: "reading_essays",
        rows: candidates.map(({ id }) => ({ book_id: id, visibility: "public" })),
      },
      {
        name: "work_marks",
        rows: candidates.map(({ id }) => ({
          target_type: "reading_book",
          target_id: id,
          is_public: 1,
        })),
      },
      { name: "media_assets", rows: candidates.map(({ id }) => asset(id)) },
    ];
    expect(archive(tables).tables).toEqual(
      tables.map(({ name, rows }) => ({ name, rows: rows.slice(0, 1) })),
    );
  });

  it("excludes book assets when the parent table is missing", () => {
    const result = archive([{ name: "media_assets", rows: [asset("orphan")] }]);
    expect(result.tables).toEqual([{ name: "media_assets", rows: [] }]);
  });
});

it("accepts full joint bylines without relaxing Salon or library identifiers", () => {
  const names = Array.from({ length: 12 }, (_, i) => String(i).padStart(24, "名"));
  const byline = names.join(" / ");
  const work = { slug: "work", title: "Title", penName: byline };
  const post = {
    postRef: "post",
    kind: "folio",
    title: "Title",
    author: byline,
    visibility: "public",
    isPublic: true,
    createdAt: now,
    revision: 1,
    bodyMarkdown: "",
    sanitizedHtml: "",
    likeCount: 0,
    viewerLiked: false,
    sourceWork: { ...work, visibility: "published", isPublic: true },
    linkedWorks: [work],
  };
  const page = { items: [post], nextCursor: null };
  expect(powlshawSalonListOutput.parse(page)).toEqual(page);
  const adjacent = powlshawLibraryWorkOutput.shape.adjacent;
  const item = { ...work, penName: names.join("、") };
  expect(adjacent.parse({ prev: item, next: item }).prev).toEqual(item);
  expect(adjacent.safeParse({ prev: { ...item, slug: byline }, next: null }).success).toBe(false);
  expect(adjacent.safeParse({ prev: { ...item, penName: "" }, next: null }).success).toBe(false);
});

describe("web response and cache contracts", () => {
  it("serves book bytes with private no-store headers without redirecting to storage", () => {
    const route = readFileSync(
      "apps/web/src/app/api/private/media/books/[bookId]/[file]/route.ts",
      "utf8",
    );
    expect(route).not.toMatch(/\bmediaRedirect\b|\bredirect\s*\(|\b307\b|["']location["']/i);
    expect(route).toMatch(/cache:\s*["']no-store["']/);
    expect(route).toMatch(/await fetchPrivateBytes\([\s\S]*?await resolveBookMedia\(/);
    expect(route).toContain("latest.mimeType !== mime");
    expect(route.split("await resolveBookMedia(").at(-1)).not.toMatch(/\bawait\b/);
    expect(route).toMatch(
      /const headers = withPrivateNoStore\([\s\S]*?new Response\(body, \{ headers \}\)/,
    );
    const directives = withPrivateNoStore().get("cache-control")?.split(/,\s*/);
    expect(directives).toEqual(expect.arrayContaining(["private", "no-store"]));
  });

  it("registers every string literal passed directly to cacheTag across the web server", () => {
    const root = "apps/web/src/server";
    const invalid: string[] = [];
    let checked = 0;
    for (const file of readdirSync(root, { recursive: true, encoding: "utf8" })) {
      if (!file.endsWith(".ts")) continue;
      const source = readFileSync(join(root, file), "utf8");
      if (!source.includes("cacheTag")) continue;
      const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest);
      function visit(node: ts.Node) {
        if (
          ts.isCallExpression(node) &&
          ts.isIdentifier(node.expression) &&
          node.expression.text === "cacheTag"
        ) {
          for (const arg of node.arguments) {
            if (!ts.isStringLiteralLike(arg)) continue;
            checked++;
            if (!isCacheTag(arg.text)) {
              const { line } = tree.getLineAndCharacterOfPosition(arg.getStart(tree));
              invalid.push(file + ":" + (line + 1) + " " + arg.text);
            }
          }
        }
        ts.forEachChild(node, visit);
      }
      visit(tree);
    }
    expect(checked).toBeGreaterThan(0);
    expect(invalid).toEqual([]);
  });
});

describe("visible text in names and circle content", () => {
  it.each([
    ["Mongolian free variation selector", "\u180B", false],
    ["emoji variation selector", "\uFE0F", false],
    ["zero-width space", "\u200B", false],
    ["CJK ideograph with variation selector", "葛\u{E0100}", true],
    ["ZWJ emoji", "\u{1F469}\u200D\u{1F4BB}", true],
  ] as const)("validates %s", (_, text, visible) => {
    expect(hasVisibleText(text)).toBe(visible);
    expect(isValidDisplayName(text, 24)).toBe(visible);
    const excerpt = {
      operationId: "op",
      expectedRevision: 0,
      shareId: "book",
      visibility: "private_self",
    };
    for (const fields of [
      { quoteText: text, noteText: "" },
      { quoteText: "", noteText: text },
    ]) {
      expect(circleExcerptSaveInput.safeParse({ ...excerpt, ...fields }).success).toBe(visible);
    }
    const reply = { operationId: "op", excerptRef: "excerpt", body: text };
    expect(circleExcerptReplyInput.safeParse(reply).success).toBe(visible);
  });
});

describe("public DTOs with legacy reveal flags", () => {
  const scope = { kind: "work", visibility: "published", isRevealed: false } as const;
  const restricted = { ...scope, visibility: "members_only" } as const;

  it("shows a public review and vote without exposing the reviewer account or judge ID", () => {
    const review: ReviewRow = {
      id: "review",
      event_id: "event",
      track_id: "track",
      submission_id: "submission",
      judge_id: null,
      judge_display_name: "Free alias",
      reviewer_user_id: "private-reviewer",
      body_markdown: "Review",
      body_html: "<p>Review</p>",
      pass_vote: "pass",
      import_dedup_hash: null,
      version: 1,
      deleted_at: null,
      updated_at: now,
      created_at: now,
    };
    expect(toReviewDto(review, scope, "guest", true)).toStrictEqual({
      kind: "review",
      judgeDisplayName: "Free alias",
      isBoundJudge: false,
      bodyHtml: "<p>Review</p>",
      passVote: "pass",
    });
    expect(toReviewDto(review, restricted, "guest", true)).toBeNull();
  });

  it("keeps author attribution on public postscripts and respects work visibility", () => {
    const postscript: ReviewPostscriptRow = {
      id: "postscript",
      review_id: "review",
      user_id: "owner",
      author_id: "author",
      display_alias: "Author",
      is_work_author: 1,
      content_text: "Follow-up",
      created_at: now,
    };
    expect(toReviewPostscriptDto(postscript, scope, "guest")).toStrictEqual({
      displayAlias: "Author",
      isWorkAuthor: true,
      contentText: "Follow-up",
    });
    expect(toReviewPostscriptDto(postscript, restricted, "guest")).toBeNull();
  });

  it("returns public answers for linked published works only to eligible readers", () => {
    const item: AskboxItemRow = {
      id: "question",
      scope_type: "author_room",
      target_event_id: null,
      target_author_id: "author",
      target_work_id: "work",
      sender_user_id: "sender",
      sender_display_name: "Reader",
      is_anonymous: 0,
      question_text: "Question",
      answer_markdown: "Answer",
      answer_html: "<p>Answer</p>",
      answered_by_id: "owner",
      version: 1,
      status: "answered_public",
      answered_at: now,
      created_at: now,
    };
    expect(toAskboxItemDto(item, scope, "guest")).toStrictEqual({
      senderDisplayName: "Reader",
      questionText: "Question",
      answerHtml: "<p>Answer</p>",
    });
    expect(toAskboxItemDto(item, restricted, "guest")).toBeNull();
    expect(toAskboxItemDto(item, null, "guest")).toBeNull();
  });

  it("preserves published event results while hiding drafts and withdrawn submissions", () => {
    const submission: EventSubmissionRow = {
      id: "submission",
      event_id: "event",
      track_id: "track",
      match_group_id: null,
      work_id: "work",
      initial_submitted_at: now,
      advancement_status: "finalist",
      faction_key: null,
      is_coach_ambush: 0,
      awarded_points: null,
      decided_by_id: null,
      decided_at: now,
      manual_result_label: "Final round",
      selected_keywords_json: "[]",
      pinned_rule_snapshot_id: null,
      chosen_traits_result_json: null,
      map_or_sandbox_meta_json: null,
      sort_order: 0,
    };
    const work = { ...scope, slug: "public-work", title: "Public work" };
    expect(toEventSubmissionDto(submission, work, "guest")).toStrictEqual({
      kind: "work",
      workSlug: work.slug,
      title: work.title,
      advancementStatus: "finalist",
      resultLabel: "Final round",
    });
    expect(toEventSubmissionDto(submission, { ...work, visibility: "draft" }, "guest")).toBeNull();
    expect(
      toEventSubmissionDto({ ...submission, advancement_status: "withdrawn" }, work, "guest"),
    ).toBeNull();
  });
});

describe("reader anchors and selection dock", () => {
  it("rejects the sole surviving occurrence when the marked passage was deleted", () => {
    const paragraph = (text: string) =>
      buildCanonicalParagraph([{ type: "text", nodeId: "n", text }]);
    const anchor = createTextAnchorV3(paragraph("甲同乙，丙同丁"), {
      bookId: "book",
      spineId: "spine",
      paragraphId: "paragraph",
      contentRevision: 1,
      startUtf16: 1,
      endUtf16: 2,
    });
    expect(relocateTextAnchorV3(anchor, paragraph("丙同丁"), 2)).toEqual({
      status: "needs_relocation",
    });
    expect(relocateTextAnchorV3(anchor, paragraph("序甲同乙，丙同丁"), 2)).toMatchObject({
      status: "relocated",
      anchor: { startUtf16: 2, endUtf16: 3 },
    });
  });

  const focusRect = { x: 250, y: 54, width: 15, height: 18 };
  const dock = {
    rects: [focusRect],
    focusRect,
    insets: { top: 40, bottom: 24, imeBottom: 150, left: 4, right: 4 },
    width: 268,
    height: 84,
  } as const;

  it.each([
    { width: 320, height: 240 },
    { width: 280, height: 480 },
  ])("uses a bottom bar when the dock cannot fit in $width × $height", (viewport) => {
    const result = solveSelectionDockPosition({ ...dock, viewport });
    expect(result).toMatchObject({ fallbackBar: true, placement: "bottom", arrowOffsetX: 0 });
    expect(result.x).toBeGreaterThanOrEqual(dock.insets.left);
    expect(result.y).toBeGreaterThanOrEqual(dock.insets.top);
    expect(result.y).toBeLessThan(viewport.height - dock.insets.imeBottom);
  });

  it("keeps the entire floating dock in bounds when the safe area fits exactly", () => {
    const viewport = { width: 300, height: 274 };
    const result = solveSelectionDockPosition({ ...dock, viewport });
    expect(result.fallbackBar).toBeFalsy();
    expect(result.x).toBe(dock.insets.left + 12);
    expect(result.x + dock.width).toBe(viewport.width - dock.insets.right - 12);
    expect(result.y).toBe(dock.insets.top);
    expect(result.y + dock.height).toBe(viewport.height - dock.insets.imeBottom);
  });
});
