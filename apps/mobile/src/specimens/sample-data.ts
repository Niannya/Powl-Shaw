import type { BunkoBookItem } from "@/components/BunkoCover";
import type { FrontispieceData } from "@/components/RitualPlates";
import type { ComicPageMeta } from "@/lib/mobile-tokens";

// Pure inline SVG data URIs (offline zero-network) representing standard 2:3 and wide 16:9 covers
const SVG_COVER_2_3 =
  "data:image/svg+xml;utf8," +
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 360"><rect width="240" height="360" fill="#23303d"/><rect x="20" y="24" width="200" height="312" fill="none" stroke="#d8cfc0" stroke-opacity="0.35" stroke-width="1"/><circle cx="120" cy="148" r="54" fill="#b2342c" fill-opacity="0.72"/><path d="M24 268 L216 268" stroke="#ebe6de" stroke-opacity="0.5" stroke-width="1"/><text x="120" y="298" text-anchor="middle" fill="#ebe6de" font-family="Georgia,serif" font-size="14" letter-spacing="4">NOCTURNE</text></svg>`,
  );

const SVG_WIDE_PLATE =
  "data:image/svg+xml;utf8," +
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 480 270"><rect width="480" height="270" fill="#dce3df"/><path d="M0 190 Q120 130 240 170 T480 150 L480 270 L0 270 Z" fill="#2b665b" fill-opacity="0.55"/><circle cx="340" cy="86" r="34" fill="#b2342c" fill-opacity="0.8"/><path d="M40 220 L440 220" stroke="#1b1a18" stroke-opacity="0.35" stroke-width="1"/></svg>`,
  );

export const SAMPLE_BOOKS: readonly BunkoBookItem[] = [
  {
    id: "book-co-01",
    stableIdentity: "reading:cat-case-2026",
    title: "关于三花猫娘发疯病例之真相",
    author: "林晚",
    sourceKind: "reading_book",
    format: "共读",
    progressPct: 42,
    progressLabel: "第 5 章 · 42%",
    chapterTitle: "第三章 玻璃塔的回声",
  },
  {
    id: "book-anth-01",
    stableIdentity: "event:powlshaw-10",
    title: "第十届破晓杯入围全集",
    author: "破晓编委会",
    sourceKind: "site_anthology",
    format: "合订卷",
    progressPct: 68,
    progressLabel: "共 32 篇",
    chapterTitle: "文学赛道 · 记录员的阴影",
    zoneAccent: "core",
  },
  {
    id: "book-local-01",
    stableIdentity: "sha256:le-clezio-proces-verbal",
    title: "诉讼笔录",
    author: "J.-M. G. Le Clézio",
    sourceKind: "local",
    format: "EPUB",
    progressPct: 15,
    progressLabel: "第 2 章 · 15%",
    chapterTitle: "第五章 港口与白昼",
  },
  {
    id: "book-short-01",
    stableIdentity: "sha256:short-2char-title",
    title: "雪国",
    author: "川端康成",
    sourceKind: "local",
    format: "EPUB",
    progressPct: 100,
    progressLabel: "已读完",
    chapterTitle: "终章 天河",
  },
  {
    id: "book-work-01",
    stableIdentity: "work:winter-station-offprint",
    title: "冬夜车站的慢船与两封未寄回信",
    author: "白昼",
    sourceKind: "site_work",
    format: "单篇",
    progressPct: 0,
    progressLabel: "未读",
    chapterTitle: "正文",
  },
  {
    id: "book-salon-anth",
    stableIdentity: "collection:salon-night-notes",
    title: "城市边注与夜行录个人合集",
    author: "苏青",
    sourceKind: "site_anthology",
    format: "合订卷",
    progressPct: 24,
    progressLabel: "共 14 篇",
    chapterTitle: "夜行第一篇",
    zoneAccent: "salon",
  },
  {
    id: "book-photo-23",
    stableIdentity: "sha256:nocturne-cover-23",
    title: "夜曲五章",
    author: "石黑一雄",
    sourceKind: "local",
    format: "EPUB",
    progressPct: 55,
    progressLabel: "第 3 章 · 55%",
    chapterTitle: "大提琴手",
    coverImage: { src: SVG_COVER_2_3, width: 240, height: 360 },
  },
  {
    id: "book-wide-tipped",
    stableIdentity: "sha256:tipped-plate-hardcover",
    title: "远山与港口的测绘手账",
    author: "陈默",
    sourceKind: "local",
    format: "TXT",
    progressPct: 31,
    progressLabel: "31%",
    chapterTitle: "卷二 东堤",
    coverImage: { src: SVG_WIDE_PLATE, width: 480, height: 270 },
  },
  {
    id: "book-comic-01",
    stableIdentity: "sha256:comic-dawn-01",
    title: "破晓铁道画集 Vol.3",
    author: "周屿",
    sourceKind: "local",
    format: "CBZ",
    progressPct: 74,
    progressLabel: "第 18 / 24 页",
    chapterTitle: "P.18 跨页车窗",
  },
];

export const SAMPLE_FRONTISPIECES: readonly FrontispieceData[] = [
  {
    variant: "contest-current",
    stableIdentity: "event:powlshaw-10",
    editionNumber: "10",
    periodLabel: "2026 年度正赛",
    title: "第十届破晓杯入围作品合订卷",
    keywords: "文学 / 幻想 / 科幻 / 非竞赛单元",
    editorNote: "收录本届全部公开发表篇目，保留原作分章与评议入口。",
    tracks: [
      { name: "文学赛道", count: 14 },
      { name: "幻想赛道", count: 10 },
      { name: "科幻赛道", count: 8 },
    ],
    collectedDate: "2026.12.24",
  },
  {
    variant: "event-archive",
    stableIdentity: "event:winter-relay-2025",
    periodLabel: "2025 冬季常规活动 · 归档卷",
    title: "冬至接力与无名信件集",
    keywords: "第一轮 / 第二轮合并归档",
    tracks: [
      { name: "第一轮 · 来信", count: 9 },
      { name: "第二轮 · 回音", count: 9 },
    ],
    collectedDate: "2025.12.28",
  },
  {
    variant: "salon-collection",
    stableIdentity: "collection:salon-night-notes",
    periodLabel: "展厅个人合集 · 编者：苏青",
    title: "城市边注与夜行录个人合集",
    editorNote: "十四篇关于车站、夜班渡轮与旧地图的短篇结集。",
    tracks: [
      { name: "卷上 · 站台", count: 7 },
      { name: "卷下 · 渡口", count: 7 },
    ],
    collectedDate: "2026.11.18",
  },
];

export const SAMPLE_COMIC_PAGES: readonly ComicPageMeta[] = [
  { ordinal: 0, width: 900, height: 1280, label: "封面 P.01" },
  { ordinal: 1, width: 900, height: 1280, label: "P.02" },
  { ordinal: 2, width: 900, height: 1280, label: "P.03" },
  { ordinal: 3, width: 1920, height: 1280, label: "跨页宽图 P.04 (20w>23h)" },
  { ordinal: 4, width: 900, height: 1280, label: "P.05" },
  { ordinal: 5, width: 900, height: 1280, label: "P.06" },
];
