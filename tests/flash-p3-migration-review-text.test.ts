import { describe, expect, it } from "vitest";
import { extractDocxTextReviewEntries } from "../tools/legacy-migration/src/convert/review-text.js";

describe("DOCX text review extraction", () => {
  it("extracts named reviewers while skipping biographies, ratings and vote results", () => {
    const entries = extractDocxTextReviewEntries([
      "破晓决赛特邀评委评审结果",
      "第一位特邀评委：",
      "阿缺，科幻作者，代表作《星际拒绝》。",
      "评语：",
      "《工作》：对重复劳动的描写非常具体。",
      "主角形象 四星",
      "第二位特邀评委：",
      "李雷，编辑。",
      "评语：",
      "《工作》：结构完整，但结尾略仓促。",
      "《猫》：设定有趣。",
      "投票结果：",
      "《工作》：第一名",
    ]);

    expect(entries).toHaveLength(3);
    expect(entries.map((entry) => entry.workTitle)).toEqual(["工作", "工作", "猫"]);
    expect(entries.map((entry) => entry.reviewerLabel)).toEqual(["阿缺", "李雷", "李雷"]);
    expect(entries[0]?.text).toBe("对重复劳动的描写非常具体。");
    expect(entries[1]?.text).toBe("结构完整，但结尾略仓促。");
    expect(entries.join("\n")).not.toContain("代表作");
    expect(entries.join("\n")).not.toContain("四星");
    expect(entries.join("\n")).not.toContain("投票结果");
  });

  it("keeps numbered comments under each plain 《作品》 heading", () => {
    const entries = extractDocxTextReviewEntries([
      "第一届“破晓”决赛评议表",
      "《红楼梦》：",
      "1. 对人物关系的梳理很细。",
      "2.. 建议压缩中段重复说明。",
      "3. 语言有辨识度。",
      "4. 总体完成度高。",
      "《猫》：",
      "1. 设定鲜活。",
      "2. 结尾可以更有力。",
      "《陨星骑士》：",
      "1. 世界观完整。",
      "《推荐死法》：",
      "1. 创意强。",
    ]);

    expect(entries).toHaveLength(4);
    expect(entries.map((entry) => entry.workTitle)).toEqual([
      "红楼梦",
      "猫",
      "陨星骑士",
      "推荐死法",
    ]);
    expect(entries[0]?.text).toContain("1. 对人物关系的梳理很细。");
    expect(entries[0]?.text).toContain("4. 总体完成度高。");
    expect(entries[0]?.text).not.toContain("设定鲜活");
    expect(entries[1]?.text).toBe("1. 设定鲜活。\n2. 结尾可以更有力。");
  });

  it("extracts A/B lettered works with numbered evaluation markers", () => {
    const entries = extractDocxTextReviewEntries([
      "A《开裂》",
      "评审：2大众：5",
      "评价1",
      "语言成熟，意象统一。",
      "评价2",
      "人物动机略弱。",
      "评价3",
      "结尾有效。",
      "B《世界上最后一场雨》",
      "评审：1大众：4",
      "评价1",
      "氛围出色。",
      "评价2",
      "叙事节奏稳定。",
    ]);

    expect(entries).toHaveLength(5);
    expect(entries.map((entry) => entry.workTitle)).toEqual([
      "开裂",
      "开裂",
      "开裂",
      "世界上最后一场雨",
      "世界上最后一场雨",
    ]);
    expect(entries.map((entry) => entry.reviewerLabel)).toEqual([
      "评价1",
      "评价2",
      "评价3",
      "评价1",
      "评价2",
    ]);
    expect(entries.join("\n")).not.toContain("评审：");
  });

  it("supports legacy DOC lettered works without book-title marks and ignores empty evaluations", () => {
    const entries = extractDocxTextReviewEntries([
      "A金星古菌（晋级）",
      "大众：2 评审：2 总分：2.1",
      "评价1：设定扎实。",
      "展开充分。",
      "评价2：结构完整。",
      "b宇宙最后的餐馆（晋级）",
      "大众：2 评审：2 总分：2.1",
      "评价1：人物鲜明。",
      "评价2：完成度高。",
      "C镜中见（晋级）",
      "大众：2 评审：2 总分：2.1",
      "评价1：意象漂亮。",
      "评价2：语言流畅。",
      "d1弗纳的瘢痕（晋级）",
      "大众：2 评审：2 总分：2.1",
      "评价1：人物真实。",
      "评价2：",
      "d2月",
      "大众：2 评审：2 总分：2.1",
      "评价1：余韵悠长。",
      "评价2：节奏准确。",
    ]);

    expect(entries).toHaveLength(9);
    expect(entries.map((entry) => entry.workTitle)).toEqual([
      "金星古菌",
      "金星古菌",
      "宇宙最后的餐馆",
      "宇宙最后的餐馆",
      "镜中见",
      "镜中见",
      "弗纳的瘢痕",
      "月",
      "月",
    ]);
    expect(entries.find((entry) => entry.workTitle === "弗纳的瘢痕")?.reviewerLabel).toBe("评价1");
    expect(entries.join("\n")).not.toContain("总分：");
    expect(entries.join("\n")).not.toContain("评价2：\n");
  });

  it("extracts four-work A/B/C/D rounds with multi-paragraph evaluations", () => {
    const entries = extractDocxTextReviewEntries([
      "A《罪人》",
      "大众：2 评审：4 总分：3.4",
      "评价1",
      "人物成立。",
      "评价2",
      "结构有问题。",
      "B《普通的勇者故事》（晋级）",
      "大众：3 评审：4 总分：3.7",
      "评价1",
      "优点：完成度高。",
      "缺点：转折略快。",
      "评价2",
      "叙事可靠。",
      "评价3",
      "语言自然。",
      "C《预言家》",
      "大众：3 评审：4 总分：3.7",
      "评价1",
      "设定清晰。",
      "评价2",
      "人物可信。",
      "D《巨大的沉默》（晋级）",
      "大众：3 评审：4 总分：3.7",
      "评价1",
      "意象统一。",
      "评价2",
      "节奏稳定。",
      "评价3",
      "余韵充分。",
    ]);

    expect(entries).toHaveLength(10);
    expect(entries.filter((entry) => entry.workTitle === "普通的勇者故事")).toHaveLength(3);
    expect(
      entries.find(
        (entry) => entry.reviewerLabel === "评价1" && entry.workTitle === "普通的勇者故事",
      )?.text,
    ).toBe("优点：完成度高。\n缺点：转折略快。");
    expect(entries.join("\n")).not.toContain("总分：");
  });

  it("extracts bracketed editor comments and joins multi-line text until 】", () => {
    const entries = extractDocxTextReviewEntries([
      "[科幻组决赛]《伞下的马基雅维利》",
      "阿吾：【结构成熟。",
      "但人物动机可以更清楚。】",
      "迟卉：【语言有辨识度。】",
      "[科幻组决赛]《冬日的蝉》",
      "阿吾：【完成度高。】",
      "迟卉：【设定有趣。】",
      "[奇幻组决赛]《玻璃迷宫》",
      "阿吾：【意象统一。】",
      "迟卉：【结尾有力。】",
      "[奇幻组决赛]《候鸟》",
      "阿吾：【叙事流畅。】",
      "迟卉：【余韵悠长。】",
    ]);

    expect(entries).toHaveLength(8);
    expect(entries.map((entry) => entry.workTitle)).toEqual([
      "伞下的马基雅维利",
      "伞下的马基雅维利",
      "冬日的蝉",
      "冬日的蝉",
      "玻璃迷宫",
      "玻璃迷宫",
      "候鸟",
      "候鸟",
    ]);
    expect(entries.map((entry) => entry.reviewerLabel)).toEqual([
      "阿吾",
      "迟卉",
      "阿吾",
      "迟卉",
      "阿吾",
      "迟卉",
      "阿吾",
      "迟卉",
    ]);
    expect(entries[0]?.text).toBe("结构成熟。\n但人物动机可以更清楚。");
  });

  it("drops empty editor comments instead of emitting empty reviews", () => {
    const entries = extractDocxTextReviewEntries([
      "[科幻组决赛]《空评价》",
      "阿吾：【】",
      "迟卉：【有效评议。】",
    ]);

    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      workTitle: "空评价",
      reviewerLabel: "迟卉",
      text: "有效评议。",
    });
  });
});
