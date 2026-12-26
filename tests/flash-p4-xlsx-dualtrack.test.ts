/**
 * 06 §R2 — the two `.xlsx` tracks must round-trip without loss.
 *
 * Reader export carries no `_ps_meta`; editorial export carries the meta sheet.
 * Both directions are text-only, escape dangerous leading characters symmetrically,
 * and never serialise `reviewer_user_id`.
 */
import { describe, expect, it } from "vitest";

import {
  EDITORIAL_SHEET_NAME,
  META_SHEET_NAME,
  REVIEW_SHEET_NAME,
  buildReviewWorkbook,
  parseReviewWorkbook,
  unescapeSpreadsheetCell,
  type ReviewWorkbookRecord,
} from "../apps/web/src/lib/server/xlsx-bridge";

const FORMULA_LIKE = ["=SUM(A1:A2)", "+49", "-3", "@user", "\t赋值", " 前导空格"];

function record(overrides: Partial<ReviewWorkbookRecord> = {}): ReviewWorkbookRecord {
  return {
    reviewRef: "review-1",
    eventSlug: "event-a",
    eventTitle: "第一届",
    trackSlug: "main",
    trackName: "正赛",
    workSlug: "work-a",
    workTitle: "海边",
    judgeDisplayName: "评审甲",
    publishedDateLabel: "2026-01-01",
    passVote: "pass",
    version: 3,
    bodyMarkdown: "正文第一段。",
    citations: [{ judgeDisplayName: "评审乙", workTitle: "海边", fragment: "引述片段" }],
    postscripts: [{ displayAlias: "评审甲", contentText: "附言" }],
    secondsCount: 120,
    ...overrides,
  };
}

describe("reader track", () => {
  it("round-trips body, citations, postscripts and judge without a meta sheet", async () => {
    const bytes = await buildReviewWorkbook([record()], {
      mode: "reader",
      eventTitle: "第一届",
    });
    const text = new TextDecoder().decode(bytes);
    expect(text).not.toContain(META_SHEET_NAME);

    const parsed = await parseReviewWorkbook(bytes);
    expect(parsed.errors).toEqual([]);
    expect(parsed.records).toHaveLength(1);
    expect(parsed.records[0]).toMatchObject({
      reviewRef: "review-1",
      workTitle: "海边",
      judgeDisplayName: "评审甲",
      passVote: "pass",
      secondsCount: 120,
      bodyMarkdown: "正文第一段。",
    });
    expect(parsed.records[0]?.citations[0]?.fragment).toBe("引述片段");
    expect(parsed.records[0]?.postscripts[0]?.contentText).toBe("附言");
  });

  it("escapes and restores formula-leading cells losslessly", async () => {
    for (const value of FORMULA_LIKE) {
      const bytes = await buildReviewWorkbook([record({ workTitle: value, bodyMarkdown: value })], {
        mode: "reader",
        eventTitle: "第一届",
      });
      const parsed = await parseReviewWorkbook(bytes);
      expect(parsed.records[0]?.workTitle).toBe(value);
      expect(parsed.records[0]?.bodyMarkdown).toBe(value);
      expect(unescapeSpreadsheetCell(`'${value}`)).toBe(value);
    }
  });
});

describe("editorial track", () => {
  it("exports _ps_meta and restores the event/track/work/version mapping", async () => {
    const bytes = await buildReviewWorkbook(
      [record(), record({ reviewRef: "review-2", version: 7 })],
      {
        mode: "editorial",
        eventTitle: "第一届",
      },
    );
    const parsed = await parseReviewWorkbook(bytes);
    expect(parsed.errors).toEqual([]);
    expect(parsed.records[1]).toMatchObject({
      reviewRef: "review-2",
      eventSlug: "event-a",
      trackSlug: "main",
      workSlug: "work-a",
      version: 7,
    });
  });

  it("never writes a reviewer user id into any cell", async () => {
    const bytes = await buildReviewWorkbook(
      [{ ...record(), reviewerUserId: "user-secret" } as ReviewWorkbookRecord],
      { mode: "editorial", eventTitle: "第一届" },
    );
    const text = new TextDecoder().decode(bytes);
    expect(text).not.toContain("user-secret");
    expect(text).not.toContain("reviewerUserId");
  });

  it("three export→import rounds stay byte-equivalent semantically", async () => {
    const original = record({
      workTitle: FORMULA_LIKE[0] ?? "=x",
      bodyMarkdown: FORMULA_LIKE[1] ?? "+1",
    });
    let current = [original];
    for (let round = 0; round < 3; round += 1) {
      const bytes = await buildReviewWorkbook(current, { mode: "editorial", eventTitle: "第一届" });
      const parsed = await parseReviewWorkbook(bytes);
      expect(parsed.records).toHaveLength(1);
      current = parsed.records as ReviewWorkbookRecord[];
    }
    expect(current[0]).toMatchObject({
      reviewRef: original.reviewRef,
      workTitle: original.workTitle,
      bodyMarkdown: original.bodyMarkdown,
      citations: original.citations,
      postscripts: original.postscripts,
    });
  });

  it("uses the documented sheet names", () => {
    expect(REVIEW_SHEET_NAME).toBe("评议");
    expect(EDITORIAL_SHEET_NAME).toBe("编辑台");
    expect(META_SHEET_NAME).toBe("_ps_meta");
  });
});
