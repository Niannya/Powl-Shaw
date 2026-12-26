import { strFromU8, unzipSync } from "../apps/web/node_modules/fflate/esm/index.mjs";
import { describe, expect, it } from "vitest";

import {
  APPENDIX_SEPARATOR,
  META_SHEET_NAME,
  REVIEW_SHEET_NAME,
  buildReviewWorkbook,
  citationLine,
  composeBodyCell,
  escapeSpreadsheetCell,
  parseReviewWorkbook,
  reviewExcerptCell,
  splitAppendices,
  unescapeSpreadsheetCell,
  type ReviewWorkbookRecord,
} from "../apps/web/src/lib/server/xlsx-bridge.js";

function record(overrides: Partial<ReviewWorkbookRecord> = {}): ReviewWorkbookRecord {
  return {
    reviewRef: "review-p4-1",
    eventSlug: "p4-event",
    eventTitle: "P4 评议",
    trackSlug: "literary",
    trackName: "文学",
    workSlug: "w-p4",
    workTitle: "被评作品",
    judgeDisplayName: "自由署名人",
    publishedDateLabel: "2026-12-01",
    passVote: "pass",
    version: 3,
    bodyMarkdown: "第一段评议。\n\n第二段评议。",
    citations: [
      {
        judgeDisplayName: "同行评议者",
        workTitle: "另一部作品",
        fragment: "被引用的段落。",
      },
    ],
    postscripts: [{ displayAlias: "作者甲", contentText: "感谢评议。" }],
    secondsCount: 4,
    ...overrides,
  };
}

function entries(bytes: Uint8Array): Record<string, Uint8Array> {
  return unzipSync(bytes);
}

function workbookXml(bytes: Uint8Array): string {
  return strFromU8(entries(bytes)["xl/workbook.xml"] ?? new Uint8Array());
}

function sheetNames(bytes: Uint8Array): string[] {
  return [...workbookXml(bytes).matchAll(/<sheet[^>]*name="([^"]*)"/gu)].map((match) =>
    match[1]!.replaceAll("&amp;", "&"),
  );
}

function sharedStrings(bytes: Uint8Array): string[] {
  const xml = strFromU8(entries(bytes)["xl/sharedStrings.xml"] ?? new Uint8Array());
  return [...xml.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/gu)].map((match) =>
    match[1]!
      .replaceAll("&amp;", "&")
      .replaceAll("&lt;", "<")
      .replaceAll("&gt;", ">")
      .replaceAll("&quot;", '"')
      .replaceAll("&apos;", "'"),
  );
}

describe("spreadsheet escaping", () => {
  it.each(["=1+1", "+SUM(A1)", "-1", "@user", "\tleading", "\rleading", "  padded"])(
    "escapes %j and round-trips",
    (value) => {
      const escaped = escapeSpreadsheetCell(value);
      expect(escaped.startsWith("'")).toBe(true);
      expect(unescapeSpreadsheetCell(escaped)).toBe(value);
    },
  );

  it("leaves ordinary text untouched", () => {
    expect(escapeSpreadsheetCell("普通评语")).toBe("普通评语");
    expect(unescapeSpreadsheetCell("普通评语")).toBe("普通评语");
    expect(unescapeSpreadsheetCell("'普通评语")).toBe("'普通评语");
  });
});

describe("citation and appendix serialization", () => {
  it("renders the exact citation line", () => {
    expect(citationLine({ judgeDisplayName: "甲", workTitle: "书", fragment: "句子。" })).toBe(
      "> 引自 @甲《书》：句子。",
    );
    expect(citationLine({ judgeDisplayName: "甲", workTitle: "", fragment: "句子。" })).toBe(
      "> 引自 @甲：句子。",
    );
  });

  it("splits a body with citations and a postscript", () => {
    const cell = `正文内容。\n\n${APPENDIX_SEPARATOR}\n\n> 引自 @甲《书》：句子。\n〔附言〕作者乙：谢谢。`;
    const parsed = splitAppendices(cell);
    expect(parsed.body).toBe("正文内容。");
    expect(parsed.citations).toEqual([
      { judgeDisplayName: "甲", workTitle: "书", fragment: "句子。" },
    ]);
    expect(parsed.postscripts).toEqual([{ displayAlias: "作者乙", contentText: "谢谢。" }]);
  });

  it("returns the raw body when no appendix separator exists", () => {
    const parsed = splitAppendices("只有正文。");
    expect(parsed.body).toBe("只有正文。");
    expect(parsed.citations).toHaveLength(0);
    expect(parsed.postscripts).toHaveLength(0);
  });

  it("composes a separator only when appendix data exists", () => {
    const plain = composeBodyCell(record({ citations: [], postscripts: [] }));
    expect(plain).not.toContain(APPENDIX_SEPARATOR);
    const full = composeBodyCell(record());
    expect(full).toContain(APPENDIX_SEPARATOR);
    expect(full).toContain("〔附言〕作者甲：感谢评议。");
  });
});

describe("reviewExcerptCell", () => {
  it("caps at 85 characters and normalizes whitespace", () => {
    const excerpt = reviewExcerptCell(record({ bodyMarkdown: `${"字 ".repeat(200)}结尾。` }));
    expect(Array.from(excerpt).length).toBeLessThanOrEqual(85);
    expect(excerpt).not.toContain("  ");
  });
});

describe("buildReviewWorkbook — reader track", () => {
  it("writes only the public sheet with no meta", async () => {
    const bytes = await buildReviewWorkbook([record()], {
      mode: "reader",
      eventTitle: "P4 评议",
      exportedAt: "2026-12-01T00:00:00.000Z",
    });
    expect(sheetNames(bytes)).toEqual([REVIEW_SHEET_NAME]);
    expect(sheetNames(bytes)).not.toContain(META_SHEET_NAME);
    const strings = sharedStrings(bytes);
    expect(strings).not.toContain("长评");
    expect(strings).toContain("评议编号");
    expect(strings).toContain("正文");
    expect(strings.some((value) => value.includes("第一段评议。"))).toBe(true);
    expect(strings.some((value) => value.includes(APPENDIX_SEPARATOR))).toBe(true);
    expect(strings.join("\n")).not.toContain("reviewer_user_id");
    expect(strings.join("\n")).not.toContain("actor-id");
  });

  it("escapes dangerous cell prefixes in the saved workbook", async () => {
    const bytes = await buildReviewWorkbook([record({ judgeDisplayName: "=HYPERLINK(1)" })], {
      mode: "reader",
      eventTitle: "P4",
    });
    const strings = sharedStrings(bytes);
    expect(strings).not.toContain("长评");
    expect(strings).toContain("'=HYPERLINK(1)");
    expect(strings).not.toContain("=HYPERLINK(1)");
  });
});

describe("buildReviewWorkbook — editorial track", () => {
  it("adds _ps_meta with refs and versions but never user ids", async () => {
    const bytes = await buildReviewWorkbook([record()], {
      mode: "editorial",
      eventTitle: "P4 评议",
      exportedAt: "2026-12-01T00:00:00.000Z",
    });
    expect(sheetNames(bytes)).toEqual(["编辑台", META_SHEET_NAME]);
    const strings = sharedStrings(bytes);
    expect(strings).not.toContain("长评");
    expect(strings).toContain("review_ref");
    expect(strings).toContain("version");
    expect(strings).toContain("review-p4-1");
    expect(strings).toContain("3");
    expect(strings.join("\n")).not.toContain("reviewer_user_id");
    expect(strings.join("\n")).not.toContain("user_id");
  });
});

describe("parseReviewWorkbook", () => {
  it("round-trips a reader export including citations and postscripts", async () => {
    const bytes = await buildReviewWorkbook([record()], { mode: "reader", eventTitle: "P4" });
    const parsed = await parseReviewWorkbook(bytes);
    expect(parsed.errors).toEqual([]);
    expect(parsed.records).toHaveLength(1);
    const first = parsed.records[0]!;
    expect(first.reviewRef).toBe("review-p4-1");
    expect(first.workTitle).toBe("被评作品");
    expect(first.judgeDisplayName).toBe("自由署名人");
    expect(first.passVote).toBe("pass");
    expect(first.bodyMarkdown).toBe("第一段评议。\n\n第二段评议。");
    expect(first.citations[0]?.fragment).toBe("被引用的段落。");
    expect(first.postscripts[0]?.displayAlias).toBe("作者甲");
  });

  it("restores CAS refs from _ps_meta on editorial import", async () => {
    const bytes = await buildReviewWorkbook([record()], { mode: "editorial", eventTitle: "P4" });
    const parsed = await parseReviewWorkbook(bytes);
    expect(parsed.errors).toEqual([]);
    const first = parsed.records[0]!;
    expect(first.eventSlug).toBe("p4-event");
    expect(first.trackSlug).toBe("literary");
    expect(first.workSlug).toBe("w-p4");
    expect(first.version).toBe(3);
  });

  it("skips empty bodies and flags rows without a review ref", async () => {
    const bytes = await buildReviewWorkbook(
      [
        record({ reviewRef: "", bodyMarkdown: "无编号正文。", citations: [], postscripts: [] }),
        record({ bodyMarkdown: "  ", citations: [], postscripts: [] }),
      ],
      { mode: "reader", eventTitle: "P4" },
    );
    const parsed = await parseReviewWorkbook(bytes);
    expect(parsed.records).toHaveLength(0);
    expect(parsed.errors.some((item) => item.includes("missing_review_ref"))).toBe(true);
  });

  it("handles multiple records in stable order", async () => {
    const bytes = await buildReviewWorkbook(
      [
        record({ reviewRef: "a", bodyMarkdown: "甲评议。" }),
        record({ reviewRef: "b", bodyMarkdown: "乙评议。" }),
      ],
      { mode: "reader", eventTitle: "P4" },
    );
    const parsed = await parseReviewWorkbook(bytes);
    expect(parsed.records.map((item) => item.reviewRef)).toEqual(["a", "b"]);
  });
});
