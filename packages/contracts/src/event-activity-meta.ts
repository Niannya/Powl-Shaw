/**
 * Explicit activity metadata for the migrated `special_event` rows.
 *
 * The legacy migration used to derive an activity's title and year from its
 * source folder name (`2022冬活-交换写作` → 「第5届破晓 · 2022年冬季活动」). That
 * guess is wrong for several activities: the folder year is the folder's
 * season, not the year the activity actually ran, and several activities were
 * renamed after the fact.
 *
 * This table is the single source of truth for those rows. `events.title` is
 * kept in step by `apps/web/scripts/apply-event-corrections.ts`, while the
 * wheel's glyph and superscript year are read from here directly, so neither
 * depends on re-parsing a slug.
 */
export interface EventActivityMeta {
  /** Canonical activity title written back to `events.title`. */
  readonly title: string;
  /** Calendar year the activity actually ran (two-digit superscript on the wheel). */
  readonly year: number;
  /** Wheel glyph: 冬 / 夏 / 秋 / 春. */
  readonly season: "冬" | "夏" | "秋" | "春";
  /**
   * Exchange-writing activities only: the works that are the handed-over
   * originals rather than the activity drafts. The volume lists them as a
   * separate 「原稿」 group ahead of the 「活动稿」 group.
   */
  readonly originalWorkSlugs?: readonly string[];
}

export const EVENT_ACTIVITY_META: Readonly<Record<string, EventActivityMeta>> = Object.freeze({
  "legacy-2-writing-group-summer": { title: "第2届破晓·夏季活动", year: 2019, season: "夏" },
  "legacy-2-writing-lab": { title: "第2届破晓·疯狂写作实验室", year: 2019, season: "夏" },

  "legacy-3-winter-2020": { title: "第3届破晓 · 交换写作", year: 2019, season: "冬" },

  "legacy-4-human-moon": { title: "第4届破晓·危机合约1期·人月计划", year: 2021, season: "夏" },
  "legacy-4-winter-2021": {
    title: "第4届破晓 · 交换写作",
    year: 2020,
    season: "冬",
    // 15 handed-over originals from `冬活原稿（交换稿）/`.
    originalWorkSlugs: Object.freeze([
      "legacy-4-9760d7ab", // 伞下的马基雅维利（2021冬活版）
      "legacy-4-1d6269e4", // 余烬年代
      "legacy-4-59dd71c4", // 关于我给本文取了一个轻小说一样的长标题这件事（2021冬活版）
      "legacy-4-e25106c3", // 卡西尼
      "legacy-4-1f6e5682", // 回车键
      "legacy-4-49cdb1f1", // 圣枪
      "legacy-4-b08fae06", // 弦歌
      "legacy-4-d4a8d2da", // 志愿活动
      "legacy-4-4cdb1297", // 星河滚烫
      "legacy-4-ec68ecfb", // 梦
      "legacy-4-5d9607c8", // 注定坠落
      "legacy-4-8ec74054", // 海
      "legacy-4-b71c6683", // 牙
      "legacy-4-b0b2ea3d", // 白蚁是一种雨季
      "legacy-4-76205b6e", // 逃逸
    ]),
  },
  "legacy-4-summer-2021": { title: "第4届破晓 · 二段渐进作战", year: 2021, season: "夏" },
  "legacy-4-summer-2020": { title: "第4届破晓 · 夏季活动", year: 2020, season: "夏" },

  "legacy-5-winter-2022": {
    title: "第5届破晓 · 交换写作",
    year: 2021,
    season: "冬",
    // 13 handed-over originals from `2022冬活-交换写作/冬活原稿/`; they used to sit
    // in the fifth edition's fantasy track by mistake.
    originalWorkSlugs: Object.freeze([
      "legacy-5-297a88d8", // 存在锁链
      "legacy-5-12e2d6c4", // 先知v1.1
      "legacy-5-2b24fa19", // 克雷勒岛的修钟少女—破晓
      "legacy-5-e7ebe8cb", // 创作者之死
      "legacy-5-8e780463", // 我大概是一条咸鱼了
      "legacy-5-137007cc", // 斩月
      "legacy-5-a6b206d1", // 星星，橘子，月亮，苹果（2022冬活版）
      "legacy-5-af2919e7", // 星河上的孩子（2022冬活版）
      "legacy-5-cfabc4db", // 梦幻如电
      "legacy-5-244a7841", // 血族生存指南序言
      "legacy-5-baed76e4", // 白夜侠客行（2022冬活版）
      "legacy-5-1b1202f6", // 麦洛梅斯蒂的诅咒
      "legacy-5-27b5895d", // ￡9.15
    ]),
  },
  "legacy-5-fiction-2022": { title: "第5届破晓 · 虚构写作", year: 2022, season: "夏" },
  "legacy-5-comfort-zone": {
    title: "第5届破晓·危机合约2期·舒适圈破壁机",
    year: 2022,
    season: "夏",
  },

  "legacy-6-winter-2023": {
    title: "第6届破晓 · 交换写作",
    year: 2022,
    season: "冬",
    // Nine handed-over originals. 《幻梦之吻痕》and《第二次死亡》exist in both the
    // draft folder and 冬活原稿 with identical names, so they stay with the drafts.
    originalWorkSlugs: Object.freeze([
      "legacy-5-c07ae039", // 猫咪帝国（原稿侧，slug 沿用旧前缀）
      "legacy-6-416b087b", // 贪鄂号上的一餐
      "legacy-6-edb07235", // 安蒂洛号嘉年华之旅
      "legacy-6-d19b3ba6", // 漂浮的城市之光
      "legacy-6-f7dbd9dc", // 贝加纳的命运
      "legacy-6-0969d182", // 逆流而上
      "legacy-6-bd8e0951", // 飞入深渊
      "legacy-6-0d83ad52", // 飱餮之笼
      "legacy-6-cd1622d7", // 鳄鱼的午夜
    ]),
  },
  "legacy-6-summer-2023": { title: "第6届破晓 · 夏季活动", year: 2023, season: "夏" },
  "legacy-6-mid-autumn": { title: "第6届破晓·中秋活动·合写", year: 2023, season: "秋" },

  "legacy-7-winter-2024": {
    title: "第7届破晓 · 交换写作",
    year: 2023,
    season: "冬",
    // 22 files in `2024冬活原稿/` map to 21 works: 《海米妮的生日礼物》and its（短篇）
    // variant are the same submission.
    originalWorkSlugs: Object.freeze([
      "legacy-7-9d532296", // 云端的城市
      "legacy-7-89085b9b", // 从星星说起
      "legacy-7-82b801e4", // 列文克洛丝号幽灵船
      "legacy-7-ab2bf3f6", // 思凡
      "legacy-7-b176cfa4", // 情人节记
      "legacy-7-2a12c206", // 手
      "legacy-7-fec292d8", // 文明蜕下的皮
      "legacy-7-605daa51", // 最强的野兽与最弱的少女
      "legacy-7-1d6d5341", // 梦螨（2024冬活版）
      "legacy-7-e04cafaf", // 海米妮的生日礼物
      "legacy-7-b26d6ec6", // 潘多丽塔（2024冬活版）
      "legacy-7-19dfeb4f", // 狗的愿望
      "legacy-7-c5153b69", // 琨玉秋霜
      "legacy-7-32a48c7d", // 病
      "legacy-7-821a66e2", // 神迹
      "legacy-7-f3d2a04b", // 绝赞省流！原稿阅读体验
      "legacy-7-e1bbcf20", // 罗马尼亚之殇
      "legacy-7-68597d13", // 花海
      "legacy-7-5937a8c7", // 蔚蓝色夜空
      "legacy-7-84feb128", // 跨越
      "legacy-7-75ec2e43", // 高砂
    ]),
  },
  "legacy-7-summer-2024": { title: "第7届破晓 · 沙盒写作", year: 2024, season: "夏" },

  "legacy-8-winter-2025": {
    title: "第8届破晓 · 交换写作",
    year: 2024,
    season: "冬",
    // 17 handed-over originals from `2025冬活原文/`; the 12 activity drafts stay
    // in the 「活动稿」 group. Two titles differ from their file names:
    // 《上海双年展——第一展厅》→「上海双年展」, 《蓬莱玉枝的传说-决定版》→「蓬莱玉枝的传说」.
    originalWorkSlugs: Object.freeze([
      "legacy-8-8791d896", // 一个点子
      "legacy-8-3a9905fe", // 上海双年展
      "legacy-8-9bf85c57", // 似乎这一次能够更接近于成熟的文字罢，但目前看来有些过于平淡了
      "legacy-8-b9657ef6", // 咖啡与siri
      "legacy-8-7652b98b", // 墙
      "legacy-8-4e352eb2", // 女巫与机械花束
      "legacy-8-a053d69e", // 救赎冰雪
      "legacy-8-cd9146fd", // 时与白洞的少女
      "legacy-8-41a48371", // 正解
      "legacy-8-d3035861", // 死灵之歌
      "legacy-8-4586ed29", // 殴斗高校！绝望魔女与希望高中生的万圣惊魂夜
      "legacy-8-96c8f0fb", // 沉溺灰烬之梦
      "legacy-8-224aac6b", // 流浪的爱丽丝
      "legacy-8-9bfd658a", // 离昼
      "legacy-8-eeb1696e", // 红墙
      "legacy-8-f6859b5a", // 蓬莱玉枝的传说
      "legacy-8-2d6208d5", // 骑士
    ]),
  },
  "legacy-8-summer-2025": { title: "第8届破晓 · 文学地图", year: 2025, season: "夏" },

  "legacy-9-winter-2026": {
    title: "第9届破晓 · 危机合约3期·异世界转生",
    year: 2025,
    season: "冬",
  },
  "legacy-9-summer-2026": { title: "第9届破晓 · 融合召唤", year: 2026, season: "夏" },
});

/** Activities whose runs are split into 原稿 / 活动稿 sections inside one track. */
export const EXCHANGE_WRITING_SLUGS: readonly string[] = Object.freeze([
  "legacy-8-winter-2025",
  "legacy-7-winter-2024",
  "legacy-6-winter-2023",
  "legacy-5-winter-2022",
  "legacy-4-winter-2021",
]);

/** Handed-over originals of an exchange-writing activity (empty for every other event). */
export function getOriginalWorkSlugs(eventSlug: string): readonly string[] {
  return EVENT_ACTIVITY_META[eventSlug]?.originalWorkSlugs ?? [];
}
