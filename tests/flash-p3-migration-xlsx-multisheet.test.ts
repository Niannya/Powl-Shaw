import { existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { describe, expect, it } from "vitest";
import ExcelJS from "../tools/legacy-migration/node_modules/exceljs";
import type { FixtureCell } from "../tools/legacy-migration/src/fixtures.js";
import { convertXlsx } from "../tools/legacy-migration/src/convert/xlsx.js";

type FixtureRows = readonly (readonly FixtureCell[])[];

const longRuleDescription =
  "这是一段足够长的活动规则说明，用于描述条目效果与触发条件，但不是作品评议正文。";

async function buildMultiSheetFixture(
  sheets: Readonly<Record<string, FixtureRows>>,
): Promise<Uint8Array> {
  const workbook = new ExcelJS.Workbook();
  for (const [sheetName, rows] of Object.entries(sheets)) {
    const sheet = workbook.addWorksheet(sheetName);
    for (const row of rows) sheet.addRow([...row]);
  }
  return new Uint8Array(await workbook.xlsx.writeBuffer());
}

function reviewRows(count: number, prefix: string): FixtureRows {
  return [
    ["作品", "评论人①", "评论人②"],
    ...Array.from({ length: count }, (_, index) => [
      `${prefix}${index + 1}`,
      `第${index + 1}条评议：结构完整，语言克制，结尾留有余味，值得继续修改。`,
      `第${index + 1}条评议：人物动机清晰，叙述视角自然，整体完成度很高。`,
    ]),
  ];
}

function singleReviewRows(count: number, prefix: string): FixtureRows {
  return [
    ["作品", "评论人①"],
    ...Array.from({ length: count }, (_, index) => [
      `${prefix}${index + 1}`,
      `第${index + 1}条评议：结构完整，语言克制，结尾留有余味，值得继续修改。`,
    ]),
  ];
}

async function convertFixture(buffer: Uint8Array, fileName: string) {
  return convertXlsx(buffer, {
    sourceId: `fixture/${fileName}`,
    fileName,
    fallbackTitle: fileName.replace(/\.xlsx$/u, ""),
  });
}

describe("xlsx multi-sheet review detection", () => {
  it("extracts 194 entries from the later 评议表 in a 2024-style mixed workbook", async () => {
    const buffer = await buildMultiSheetFixture({
      收集表: [
        ["编号", "QQ号", "作品"],
        ["1", "123456789", "收集稿"],
      ],
      猜作者: [
        ["编号", "改写文章", "猜作者区"],
        ["1", "改写稿正文", "作者答案"],
      ],
      评议表: reviewRows(97, "北方"),
    });

    const sheet = await convertFixture(buffer, "2024写作组冬日活动表.xlsx");

    expect(sheet.kind).toBe("review");
    expect(sheet.reviewEntries).toHaveLength(194);
    expect(sheet.reviewEntries.every((entry) => entry.sheetName === "评议表")).toBe(true);
    expect(sheet.reviewEntries.some((entry) => entry.text.includes("收集稿"))).toBe(false);
    expect(sheet.reviewEntries.some((entry) => entry.text.includes("作者答案"))).toBe(false);
    expect(sheet.reviewEntries.some((entry) => entry.text.includes("[object Object]"))).toBe(false);
  });

  it("lets the 2022 原作者评议 sheet override a rule-like filename and yields 19 valid entries", async () => {
    const buffer = await buildMultiSheetFixture({
      收集表: [
        ["编号", "QQ号", "作品"],
        ["1", "123456789", "收集稿"],
      ],
      原作者评议: singleReviewRows(19, "改写"),
      猜作者: [
        ["编号", "改写文章", "猜作者区"],
        ["1", "改写稿正文", "作者答案"],
      ],
    });

    const sheet = await convertFixture(buffer, "2022冬活猜作者暨颁奖表.xlsx");

    expect(sheet.kind).toBe("review");
    expect(sheet.reviewEntries).toHaveLength(19);
    expect(sheet.reviewEntries.every((entry) => entry.sheetName === "原作者评议")).toBe(true);
    expect(sheet.reviewEntries.some((entry) => entry.text.includes("收集稿"))).toBe(false);
    expect(sheet.reviewEntries.some((entry) => entry.text.includes("作者答案"))).toBe(false);
    expect(sheet.reviewEntries.some((entry) => entry.text.includes("[object Object]"))).toBe(false);
  });

  it("extracts 32 entries from the later 评议表 in a 2026-style mixed workbook", async () => {
    const buffer = await buildMultiSheetFixture({
      收集表: [
        ["编号", "QQ号", "作品"],
        ["1", "123456789", "收集稿"],
      ],
      猜原作: [
        ["编号", "原作", "猜原作区"],
        ["1", "原作标题", "原作答案"],
      ],
      评议表: reviewRows(16, "南方"),
    });

    const sheet = await convertFixture(buffer, "2026夏日活动表.xlsx");

    expect(sheet.kind).toBe("review");
    expect(sheet.reviewEntries).toHaveLength(32);
    expect(sheet.reviewEntries.every((entry) => entry.sheetName === "评议表")).toBe(true);
    expect(sheet.reviewEntries.some((entry) => entry.text.includes("收集稿"))).toBe(false);
    expect(sheet.reviewEntries.some((entry) => entry.text.includes("原作答案"))).toBe(false);
  });

  it("finds a later review sheet by its headers when sheet names are generic", async () => {
    const buffer = await buildMultiSheetFixture({
      收集表: [
        ["编号", "QQ号", "作品"],
        ["1", "123456789", "收集稿"],
      ],
      Sheet2: reviewRows(2, "西方"),
    });

    const sheet = await convertFixture(buffer, "活动汇总.xlsx");

    expect(sheet.kind).toBe("review");
    expect(sheet.reviewEntries).toHaveLength(4);
    expect(sheet.reviewEntries.every((entry) => entry.sheetName === "Sheet2")).toBe(true);
  });

  it("combines multiple explicit review sheets without importing data sheets", async () => {
    const buffer = await buildMultiSheetFixture({
      收集表: [
        ["编号", "QQ号", "作品"],
        ["1", "123456789", "收集稿"],
      ],
      评议表: reviewRows(2, "甲方"),
      原作者评议: reviewRows(3, "乙方"),
    });

    const sheet = await convertFixture(buffer, "混合评议表.xlsx");

    expect(sheet.kind).toBe("review");
    expect(sheet.reviewEntries).toHaveLength(10);
    expect(sheet.reviewEntries.filter((entry) => entry.sheetName === "评议表")).toHaveLength(4);
    expect(sheet.reviewEntries.filter((entry) => entry.sheetName === "原作者评议")).toHaveLength(6);
    expect(sheet.reviewEntries.some((entry) => entry.text.includes("收集稿"))).toBe(false);
  });

  it("skips title and original-work metadata columns in horizontal review sheets", async () => {
    const buffer = await buildMultiSheetFixture({
      评议表: [
        ["编号", "改写后文章", "原文章", "原作者评议", "其余评议→→→", "评论人①"],
        [
          "1",
          "改写标题一",
          "原稿标题一",
          "原作者评议：结构完整，语言克制，结尾留有余味，值得继续修改。",
          "其余评议：人物动机清晰，叙述视角自然，整体完成度很高。",
          "评论人评议：意象准确，节奏稳健，修改后层次更加清楚。",
        ],
      ],
    });

    const sheet = await convertFixture(buffer, "带元数据列评议表.xlsx");

    expect(sheet.kind).toBe("review");
    expect(sheet.reviewEntries).toHaveLength(3);
    expect(sheet.reviewEntries.map((entry) => entry.workTitle)).toEqual([
      "改写标题一",
      "改写标题一",
      "改写标题一",
    ]);
    expect(sheet.reviewEntries.map((entry) => entry.reviewerLabel)).toEqual([
      "原作者评议",
      "其余评议→→→",
      "评论人①",
    ]);
    expect(sheet.reviewEntries.some((entry) => entry.text.includes("原稿标题"))).toBe(false);
  });

  it("imports only the review row from a transposed 原作者评议 sheet", async () => {
    const buffer = await buildMultiSheetFixture({
      原作者评议: [
        ["作品", "改写标题一", "改写标题二", "改写标题三"],
        ["原稿", "原稿标题一", "原稿标题二", "原稿标题三"],
        [
          "原作者评议",
          "原作者评议一：结构完整，语言克制，结尾留有余味，值得继续修改。",
          "",
          "原作者评议三：人物动机清晰，叙述视角自然，整体完成度很高。",
        ],
        ["奖项", "一等奖", "", "三等奖"],
      ],
    });

    const sheet = await convertFixture(buffer, "2022冬活猜作者暨颁奖表.xlsx");

    expect(sheet.kind).toBe("review");
    expect(sheet.reviewEntries).toHaveLength(2);
    expect(sheet.reviewEntries.map((entry) => entry.workTitle)).toEqual([
      "改写标题一",
      "改写标题三",
    ]);
    expect(sheet.reviewEntries.every((entry) => entry.reviewerLabel === "原作者评议")).toBe(true);
    expect(sheet.reviewEntries.some((entry) => /原稿标题|一等奖|三等奖/u.test(entry.text))).toBe(
      false,
    );
  });

  it("does not treat a single-sheet idea collection table as reviews", async () => {
    const buffer = await buildMultiSheetFixture({
      工作表1: [
        ["点子提供者", "点子标题一", "点子标题二"],
        [
          "提供者甲",
          "这是一个足够长的活动点子描述，但不属于任何作品评议内容。",
          "另一个足够长的活动点子描述，也不属于评议。",
        ],
      ],
    });

    const sheet = await convertFixture(buffer, "夏活：二段渐进作战（异世界版）.xlsx");

    expect(sheet.kind).toBe("data");
    expect(sheet.reviewEntries).toHaveLength(0);
  });

  it("excludes collection-named sheets even when their headers look review-like", async () => {
    const buffer = await buildMultiSheetFixture({
      收集表: reviewRows(2, "收集"),
      Sheet2: reviewRows(1, "有效"),
    });

    const sheet = await convertFixture(buffer, "活动汇总.xlsx");

    expect(sheet.kind).toBe("review");
    expect(sheet.reviewEntries).toHaveLength(2);
    expect(sheet.reviewEntries.every((entry) => entry.sheetName === "Sheet2")).toBe(true);
  });

  it("does not turn empty guest-review slots or score placeholders into reviews", async () => {
    const buffer = await buildMultiSheetFixture({
      科幻组评分评语: [
        ["本表为科幻组评分评语表", "评分评语填写区", "评分评语填写区"],
        ["本表为科幻组评分评语表", "评分评语填写区", "评分评语填写区"],
        ["文章题目", "特邀编辑评委A", "特邀编辑评委B"],
        ["《机械失语症》", "评分：", "评分："],
        ["《机械失语症》", "", ""],
        ["《机械失语症》", "", ""],
      ],
      奇幻组评分评语: [
        ["本表为奇幻组评分评语表", "评分评语填写区", "评分评语填写区"],
        ["本表为奇幻组评分评语表", "评分评语填写区", "评分评语填写区"],
        ["文章题目", "特邀编辑评委A", "特邀编辑评委B"],
        ["《逃亡者》", "评分：", "评分："],
        ["《逃亡者》", "", ""],
      ],
    });

    const sheet = await convertFixture(buffer, "第五届“破晓”决赛评议表·嘉宾篇.xlsx");

    expect(sheet.kind).toBe("review");
    expect(sheet.reviewEntries).toHaveLength(0);
    expect(sheet.comments).toHaveLength(0);
  });
  it("drops numeral-only score cells that leak into review columns", async () => {
    const buffer = await buildMultiSheetFixture({
      Sheet1: [
        ["作品", "匿名校阅员305360", "匿名校阅员691777"],
        ["《弦歌》", "五", "胜出"],
        ["《坟》", "一", "胜负"],
        ["《时停魔法》", "33和36", "喝"],
      ],
    });

    const sheet = await convertFixture(buffer, "第四届破晓-预赛评议表.xlsx");

    expect(sheet.kind).toBe("review");
    const entries = sheet.kind === "review" ? sheet.reviewEntries : [];
    expect(entries.map((entry) => entry.text).sort()).toEqual(["33和36", "喝", "胜出", "胜负"]);
  });

  it("reads the real transposed header below a merged review-area title", async () => {
    const buffer = await buildMultiSheetFixture({
      科幻组: [
        ["", "随意游玩的评议区", "随意游玩的评议区"],
        ["评委名及篇名", "《甲》", "《乙》"],
        [
          "评委甲",
          "这是一条针对作品甲的完整评议正文，应该被正确识别。",
          "这是一条针对作品乙的完整评议正文，应该被正确识别。",
        ],
        [
          "评委乙",
          "这是第二位评委对作品甲的完整评议正文，应该被正确识别。",
          "这是第二位评委对作品乙的完整评议正文，应该被正确识别。",
        ],
      ],
    });

    const sheet = await convertFixture(buffer, "第六届破晓第一轮评议表.xlsx");

    expect(sheet.reviewEntries.map((entry) => entry.workTitle)).toEqual(["甲", "乙", "甲", "乙"]);
    expect(sheet.reviewEntries.map((entry) => entry.reviewerLabel)).toEqual([
      "评委甲",
      "评委甲",
      "评委乙",
      "评委乙",
    ]);
    expect(sheet.reviewEntries.some((entry) => entry.workTitle.includes("评议区"))).toBe(false);
  });

  it("finds a delayed horizontal header with a numbered title column", async () => {
    const buffer = await buildMultiSheetFixture({
      Sheet1: [
        ["评语"],
        ["编号", "题目", "评论人甲", "评论人乙"],
        [
          "1",
          "《甲》",
          "这是一条针对作品甲的完整评议正文，应该被正确识别。",
          "这是另一位评委对作品甲的完整评议正文，应该被正确识别。",
        ],
        [
          "2",
          "《乙》",
          "这是一条针对作品乙的完整评议正文，应该被正确识别。",
          "这是另一位评委对作品乙的完整评议正文，应该被正确识别。",
        ],
      ],
    });

    const sheet = await convertFixture(buffer, "第四届破晓预赛评议表.xlsx");

    expect(sheet.reviewEntries.map((entry) => entry.workTitle)).toEqual(["甲", "甲", "乙", "乙"]);
    expect(sheet.reviewEntries.map((entry) => entry.reviewerLabel)).toEqual([
      "评论人甲",
      "评论人乙",
      "评论人甲",
      "评论人乙",
    ]);
  });

  it("uses adaptation titles and the second reviewer-header row in winter tables", async () => {
    const buffer = await buildMultiSheetFixture({
      工作表1: [
        ["原文", "改编作", "冬季限定版评议区", "", ""],
        ["", "", "评委甲", "评委乙", "评委丙"],
        [
          "原文甲",
          "《改编甲》",
          "这是一条针对改编甲的评议正文，应该被正确识别。",
          "这是另一条针对改编甲的评议正文，应该被正确识别。",
          "",
        ],
        [
          "原文乙",
          "《改编乙》",
          "这是一条针对改编乙的评议正文，应该被正确识别。",
          "这是另一条针对改编乙的评议正文，应该被正确识别。",
          "",
        ],
      ],
    });

    const sheet = await convertFixture(buffer, "2023冬活评议表.xlsx");

    expect(sheet.reviewEntries.map((entry) => entry.workTitle)).toEqual([
      "改编甲",
      "改编甲",
      "改编乙",
      "改编乙",
    ]);
  });

  it("recognizes group-member reviewer headers under a dash title marker", async () => {
    const buffer = await buildMultiSheetFixture({
      工作表1: [
        ["--", "组员1", "组员2", "其他"],
        [
          "《甲》",
          "这是一条针对作品甲的评议正文，应该被正确识别。",
          "这是另一条针对作品甲的评议正文，应该被正确识别。",
          "",
        ],
      ],
    });

    const sheet = await convertFixture(buffer, "中秋活动评议表.xlsx");

    expect(sheet.reviewEntries.map((entry) => entry.workTitle)).toEqual(["甲", "甲"]);
    expect(sheet.reviewEntries.map((entry) => entry.reviewerLabel)).toEqual(["组员1", "组员2"]);
  });

  it("switches a transposed sheet to horizontal rows at the external-work section", async () => {
    const buffer = await buildMultiSheetFixture({
      工作表1: [
        ["作品/评委", "《内场甲》", "《内场乙》"],
        [
          "评委甲",
          "这是内场甲的评议正文，应该被正确识别。",
          "这是内场乙的评议正文，应该被正确识别。",
        ],
        ["以下为外场：", "", ""],
        [
          "《场外甲》",
          "这是场外甲的评议正文，应该被正确识别。",
          "这是场外甲的另一条评议正文，应该被正确识别。",
        ],
      ],
    });

    const sheet = await convertFixture(buffer, "2023夏活评议表.xlsx");

    expect(sheet.reviewEntries.map((entry) => [entry.workTitle, entry.reviewerLabel])).toEqual([
      ["内场甲", "评委甲"],
      ["内场乙", "评委甲"],
      ["场外甲", "内场甲"],
      ["场外甲", "内场乙"],
    ]);
  });

  it("marks original-author replies separately from judge reviews", async () => {
    const buffer = await buildMultiSheetFixture({
      评议表: [
        ["编号", "改写后文章", "原文章", "原作者回复", "评委甲"],
        [
          "1",
          "《改编甲》",
          "《原作甲》",
          "这是原作者对改编作品的回复正文，应该落为作者附言。",
          "这是评委对改编作品的真实评议正文，应该保持为评议。",
        ],
      ],
    });

    const sheet = await convertFixture(buffer, "2024写作组冬日活动表.xlsx");
    const authorReply = sheet.reviewEntries.find((entry) => entry.isWorkAuthorReply);
    const judgeReview = sheet.reviewEntries.find((entry) => !entry.isWorkAuthorReply);

    expect(authorReply).toEqual(
      expect.objectContaining({
        workTitle: "改编甲",
        originalWorkTitle: "原作甲",
        reviewerLabel: "原作者回复",
        isWorkAuthorReply: true,
      }),
    );
    expect(judgeReview).toEqual(
      expect.objectContaining({ workTitle: "改编甲", reviewerLabel: "评委甲" }),
    );
    expect(judgeReview?.isWorkAuthorReply).not.toBe(true);
  });

  it("drops unnamed works, metadata rows and metadata-only review cells", async () => {
    const longText = "这是一段足够长的说明文字，但并不是针对具体作品的评议正文内容。";
    const buffer = await buildMultiSheetFixture({
      评议表: [
        ["作品", "评委甲", "评委乙"],
        ["未命名稿件", longText, longText],
        ["组别", longText, longText],
        ["说明", longText, longText],
        ["规则", longText, longText],
        ["评分", longText, longText],
        ["投票", longText, longText],
        ["晋级名单", longText, longText],
        ["备注", longText, longText],
        ["《合法作品》", `说明：${longText}`, `评分：9`],
        ["《合法作品》", `规则：${longText}`, "投票：晋级"],
        [
          "《合法作品》",
          "这是一条真实合法的评议正文，应该被保留下来用于导入。",
          "这是另一条真实合法的评议正文，也应该被保留下来用于导入。",
        ],
      ],
    });

    const sheet = await convertFixture(buffer, "评议表.xlsx");

    expect(sheet.reviewEntries).toHaveLength(2);
    expect(sheet.reviewEntries.every((entry) => entry.workTitle === "合法作品")).toBe(true);
  });

  it.each([
    {
      fileName: "活动数据.xlsx",
      rows: [
        ["条目名称", "说明", "赋分值", "类型", "限制"],
        ["危机合约", longRuleDescription, "20", "主线", "一次"],
        ["交换写作", longRuleDescription, "10", "支线", "两次"],
      ],
    },
    {
      fileName: "晋级名单.xlsx",
      rows: [
        ["名次", "作品", "票数", "是否晋级"],
        ["1", "《甲》", "99", "是"],
        ["2", "《乙》", "88", "否"],
        ["3", "《丙》", "77", "否"],
      ],
    },
    {
      fileName: "危机合约二期条目表.xlsx",
      rows: [
        ["条目名称", "说明", "赋分值", "类型", "限制"],
        ["危机合约", longRuleDescription, "20", "主线", "一次"],
        ["交换写作", longRuleDescription, "10", "支线", "两次"],
      ],
    },
    {
      fileName: "奇幻组第一轮总分及晋级名单汇总.xlsx",
      rows: [
        ["奇幻组第一轮", "大众票数", "评审团票数", "弃权", "总分"],
        ["第一组", "5", "10", "1", "14"],
      ],
    },
    {
      fileName: "科幻组决赛结果表.xlsx",
      rows: [
        ["", "篇目", "现场投票（40%）", "评审组+作家投票（50%）", "大众票数（10%）", "总票数"],
        ["科幻组", "红楼梦", "8", "6", "12", "9.4"],
      ],
    },
  ])("does not import $fileName as a review matrix", async ({ fileName, rows }) => {
    const buffer = await buildMultiSheetFixture({ Sheet1: rows });

    const sheet = await convertFixture(buffer, fileName);

    expect(["data", "rule_sheet"]).toContain(sheet.kind);
    expect(sheet.reviewEntries).toHaveLength(0);
  });

  it("keeps side-by-side track blocks aligned to their own work columns", async () => {
    const buffer = await buildMultiSheetFixture({
      Sheet1: [
        ["初赛说明", "", "", "", "奇幻说明", "", "", ""],
        [
          "作品/科幻组",
          "观众/热度",
          "评委观点1",
          "评委观点2",
          "作品/奇幻组",
          "观众/热度",
          "评委观点1",
          "评委观点2",
        ],
        [
          "《科幻甲》",
          "2",
          "科幻甲的第一条真实评议正文。",
          "科幻甲的第二条真实评议正文。",
          "《奇幻乙》",
          "3",
          "奇幻乙的第一条真实评议正文。",
          "奇幻乙的第二条真实评议正文。",
        ],
      ],
    });

    const sheet = await convertFixture(buffer, "预赛评议表.xlsx");

    expect(
      sheet.reviewEntries.map((entry) => [entry.workTitle, entry.reviewerLabel, entry.text]),
    ).toEqual([
      ["科幻甲", "评委观点1", "科幻甲的第一条真实评议正文。"],
      ["科幻甲", "评委观点2", "科幻甲的第二条真实评议正文。"],
      ["奇幻乙", "评委观点1", "奇幻乙的第一条真实评议正文。"],
      ["奇幻乙", "评委观点2", "奇幻乙的第二条真实评议正文。"],
    ]);
  });

  it("preserves short reviews while filtering bracket and vote noise", async () => {
    const buffer = await buildMultiSheetFixture({
      Sheet1: [
        ["作品", "评议人1", "评议人2", "评议人3", "评议人4", "评议人5"],
        ["《甲》", "呃", "B1 B2 晋级", "胜者组三进二，总票数 3，弃权 1", "很有意思", "同上。"],
      ],
    });

    const sheet = await convertFixture(buffer, "评议表.xlsx");

    expect(sheet.reviewEntries.map((entry) => entry.text)).toEqual(["呃", "很有意思", "同上。"]);
  });
});

const legacySourceRoot = process.env.LEGACY_SOURCE_ROOT ?? "";
const describeRealFixtures = legacySourceRoot ? describe : describe.skip;

describeRealFixtures("real legacy XLSX review sheets", () => {
  it.each([
    {
      relativePath: "5.第五届破晓/2022冬活-交换写作/2022冬活猜作者暨颁奖表.xlsx",
      expectedCount: 12,
      expectedSheet: "原作者评议",
    },
    {
      relativePath: "7.第七届破晓/2024冬活-交换写作/2024写作组冬日活动表.xlsx",
      expectedCount: 202,
      expectedSheet: "评议表",
    },
    {
      relativePath: "9.第九届破晓/2026夏活-融合召唤/2026夏日活动表.xlsx",
      expectedCount: 40,
      expectedSheet: "评议表",
    },
  ])("$relativePath", async ({ relativePath, expectedCount, expectedSheet }) => {
    const filePath = join(legacySourceRoot, relativePath);
    expect(existsSync(filePath)).toBe(true);

    const sheet = await convertFixture(new Uint8Array(readFileSync(filePath)), basename(filePath));

    expect(sheet.kind).toBe("review");
    expect(sheet.reviewEntries).toHaveLength(expectedCount);
    expect([...new Set(sheet.reviewEntries.map((entry) => entry.sheetName))]).toEqual([
      expectedSheet,
    ]);
    expect(sheet.reviewEntries.some((entry) => entry.text.includes("[object Object]"))).toBe(false);
  });
});
