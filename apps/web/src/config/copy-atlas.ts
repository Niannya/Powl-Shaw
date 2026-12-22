/**
 * Authoritative Full-Site Copy Atlas (`D67` + Visual Copy Manager):
 * - Unifies 100% of `SITE_COPY` (`site.copy_overrides`) AND every supplementary copy dictionary
 *   (`site.extended_copy_overrides`) into one 3-tier site page hierarchy.
 * - Maps every copy key 1:1 to a concrete page + visual on-page region (`wireframe`) so editors
 *   can locate, preview, edit, and flag pending revisions visually without hunting through dot-paths.
 */
import {
  COPY_OVERRIDE_KEYS,
  MAX_COPY_OVERRIDE_LENGTH,
  type CopyOverrideKey,
} from "@powlshaw/contracts";
import {
  ACCOUNT_PROFILE_COPY,
  ADMIN_DESK_COPY,
  APPEARANCE_COPY,
  BULLETINS_PAGE_COPY,
  DESK_RENEWAL_COPY,
  getSiteCopyByKey,
  INACTIVE_COPY_KEYS,
  MOBILE_APP_COPY,
  P2_UI_COPY,
  P3_UI_COPY,
  P4_UI_COPY,
  P5_UI_COPY,
  P6_UI_COPY,
  READING_PAPER_COPY,
  REVIEW_RENEWAL_COPY,
  REVIEW_WORKSPACE_COPY,
  SALON_FOLIOS_COPY,
  SITE_COPY,
  WORK_DISCLOSURE_COPY,
} from "./site-copy";
import { askboxCopy } from "./askbox-copy";
import { collectionCopy } from "./collection-copy";
import { EVENT_COPY } from "./event-copy";
import { FORM_COPY } from "./form-copy";
import { PROFILE_COPY } from "./profile-copy";
import { STUDIO_COPY } from "./studio-copy";
import { TIME_MACHINE_COPY } from "./time-machine-copy";
import { WANDER_LAYOUT_COPY } from "./wander-copy";

export type CopyTierId = "chrome" | "public" | "desk" | "archived";

export interface CopyTierMeta {
  readonly id: CopyTierId;
  readonly label: string;
  readonly description: string;
}

export const COPY_TIERS: readonly CopyTierMeta[] = [
  { id: "chrome", label: "全局框架", description: "顶栏、页脚、快捷搜索、阅读眉栏与通用提示" },
  {
    id: "public",
    label: "公开主站页面",
    description: "门廊、首页、正赛、活动、评议、共读、展厅、作品页等",
  },
  {
    id: "desk",
    label: "个人与后台工作台",
    description: "创作台、书架、认领、消息、编务与管理后台",
  },
  { id: "archived", label: "历史归档", description: "旧版已停用键位，仅保留用于核查与重置" },
] as const;

export interface CopyRegionSpec {
  readonly id: string;
  readonly label: string;
  readonly hint: string;
  /** Visual width span within a 12-column blueprint row (default 12). */
  readonly span?: 4 | 6 | 8 | 12;
}

export interface CopyPageSpec {
  readonly id: string;
  readonly tier: CopyTierId;
  readonly title: string;
  readonly route: string;
  readonly liveHref: string | null;
  readonly zone: "core" | "prologue" | "salon" | "wander" | "works";
  readonly summary: string;
  /** Visual wireframe rows representing the actual spatial layout of this page. */
  readonly wireframe: readonly (readonly CopyRegionSpec[])[];
}

export const COPY_PAGE_SPECS: readonly CopyPageSpec[] = [
  // ── Tier 1: 全局框架 ──
  {
    id: "chrome-nav",
    tier: "chrome",
    title: "全站顶栏与导航",
    route: "全局顶栏",
    liveHref: "/home",
    zone: "core",
    summary: "站点标题、主导航栏、账号下拉菜单与移动端抽屉菜单。",
    wireframe: [
      [
        { id: "meta", label: "站点元标题与简介", hint: "浏览器标签与 SEO 默认描述", span: 6 },
        { id: "topbar", label: "顶栏外观与账号菜单", hint: "素纸/昼夜切换与个人下拉菜单", span: 6 },
      ],
      [
        {
          id: "nav",
          label: "主导航栏目与抽屉",
          hint: "正赛 / 活动 / 共读 / 评议 / 展厅 / 空房间 / 检索",
          span: 12,
        },
      ],
    ],
  },
  {
    id: "chrome-colophon",
    tier: "chrome",
    title: "全站页脚与联系方式",
    route: "全局页脚",
    liveHref: "/home",
    zone: "core",
    summary: "页面底部创社印记、版权说明、邮箱与 QQ 群等联系入口。",
    wireframe: [
      [
        {
          id: "colophon",
          label: "奥付与版权说明",
          hint: "EST. 2017、版权声明与 RSS/关于链接",
          span: 6,
        },
        { id: "contact", label: "联系方式与图标提示", hint: "邮箱、QQ 群号与无障碍提示", span: 6 },
      ],
    ],
  },
  {
    id: "chrome-search-modal",
    tier: "chrome",
    title: "快捷检索弹窗 (⌘K)",
    route: "全局弹窗",
    liveHref: "/home",
    zone: "core",
    summary: "顶栏点击搜索图标或按 ⌘K/Ctrl+K 弹出的全站实时检索面板。",
    wireframe: [
      [{ id: "modal-head", label: "弹窗标题与搜索框", hint: "输入框占位词与快捷键提示", span: 12 }],
      [
        { id: "modal-quick", label: "常用快捷入口", hint: "空查询时的常用页面跳转", span: 6 },
        {
          id: "modal-groups",
          label: "结果分组名称",
          hint: "作品 / 作者 / 评议 / 书评 / 讨论 / 共读",
          span: 6,
        },
      ],
    ],
  },
  {
    id: "chrome-reader-bar",
    tier: "chrome",
    title: "阅读页眉栏与标志",
    route: "/works/* · /reading/*",
    liveHref: "/powlshaw",
    zone: "works",
    summary: "阅读页顶部控制栏、阅读纸色与排版预览设置，以及赛道/印章标签。",
    wireframe: [
      [
        {
          id: "reader-bar",
          label: "阅读顶部控制栏",
          hint: "返回、标准/原版、字号 A-/A+、移动端抽屉",
          span: 12,
        },
      ],
      [
        {
          id: "reading-paper",
          label: "阅读纸色、字号与排版预览",
          hint: "字体预览样句、10 种浅色/深色阅读纸色名称与说明、行距标签",
          span: 12,
        },
      ],
      [
        {
          id: "glyphs",
          label: "赛道名与印章标签",
          hint: "正赛 / 奇幻 / 科幻 / 外场 / 入围印章",
          span: 12,
        },
      ],
    ],
  },
  {
    id: "chrome-mobile-offline",
    tier: "chrome",
    title: "移动端导览、离线书架与更新",
    route: "/offline · APP 壳",
    liveHref: "/offline",
    zone: "core",
    summary: "移动端底部导览、下拉刷新、断网提示、离线书架与客户端更新弹窗文案。",
    wireframe: [
      [
        {
          id: "bottom-nav",
          label: "底部导览与网络状态",
          hint: "底部标签、双击退出、下拉刷新与断网横幅",
          span: 6,
        },
        {
          id: "app-update",
          label: "客户端更新与错误恢复",
          hint: "检查更新、新版下载弹窗与报错刷新按钮",
          span: 6,
        },
      ],
      [
        {
          id: "offline-shelf",
          label: "离线书架页面",
          hint: "离线保存、手动保存、自动缓存与清空操作",
          span: 12,
        },
      ],
    ],
  },
  {
    id: "chrome-errors",
    tier: "chrome",
    title: "通用状态、表单与错误页",
    route: "404 · 403 · 表单校验",
    liveHref: null,
    zone: "core",
    summary: "全局加载/离线提示、404/403 异常页、表单必填与长度校验、接口报错文案。",
    wireframe: [
      [
        { id: "status", label: "全局状态与网络横幅", hint: "加载中、断网暂存与恢复提示", span: 6 },
        { id: "forms", label: "通用表单校验提示", hint: "必填、空格、字数限制与格式提示", span: 6 },
      ],
      [
        {
          id: "error-pages",
          label: "404 / 403 / 崩溃异常页",
          hint: "未找到、无权访问与重试按钮",
          span: 6,
        },
        {
          id: "api-errors",
          label: "业务与权限拦截报错",
          hint: "登录过期、限流、版本冲突与违规拦截",
          span: 6,
        },
      ],
    ],
  },

  // ── Tier 2: 公开主站页面 ──
  {
    id: "page-prologue",
    tier: "public",
    title: "门廊扉页",
    route: "/",
    liveHref: "/",
    zone: "prologue",
    summary: "全站入口扉页：品牌题字、双门按钮、右上素纸与昼夜切换、羽毛音轨开关。",
    wireframe: [
      [
        { id: "brand", label: "品牌题字与落款", hint: "「破晓」、POWLSHAW 与创社印记", span: 8 },
        {
          id: "appearance",
          label: "素纸与昼夜切换",
          hint: "四案素纸名称、昼夜与音轨按钮提示",
          span: 4,
        },
      ],
      [{ id: "gates", label: "双门主副入口按钮", hint: "Fly Me To The Dawn / 共读室", span: 12 }],
    ],
  },
  {
    id: "page-home",
    tier: "public",
    title: "首页",
    route: "/home",
    liveHref: "/home",
    zone: "core",
    summary: "当期封面主视觉、近期新作列表、历年正赛与活动编年史、公告手风琴。",
    wireframe: [
      [
        {
          id: "hero",
          label: "封面主视觉区",
          hint: "眉题、期号、主标题、关键词与三枚入口按钮",
          span: 12,
        },
      ],
      [{ id: "recent", label: "近期新作区", hint: "栏目标题、查看全部链接与空态提示", span: 12 }],
      [
        {
          id: "chronicle",
          label: "历年破晓与活动编年",
          hint: "正赛编年、特别活动与全部链接",
          span: 6,
        },
        { id: "bulletins", label: "公告手风琴区", hint: "公告标题、置顶标签与空态提示", span: 6 },
      ],
    ],
  },
  {
    id: "page-bulletins",
    tier: "public",
    title: "全部公告页",
    route: "/bulletins",
    liveHref: "/bulletins",
    zone: "core",
    summary: "独立全部公告与更新日志页：页面标题、分类标签、置顶/最新印签与展开文案。",
    wireframe: [
      [
        {
          id: "header",
          label: "页面标题与分类标签",
          hint: "标题、简介、返回首页与分类切换",
          span: 12,
        },
      ],
      [
        {
          id: "list",
          label: "公告列表与更新日志",
          hint: "置顶公告、版本展开、复制链接与空态",
          span: 12,
        },
      ],
    ],
  },
  {
    id: "page-powlshaw",
    tier: "public",
    title: "破晓正赛",
    route: "/powlshaw",
    liveHref: "/powlshaw",
    zone: "core",
    summary: "当期与历届正赛目录、轮次转轮、赛制规则注记与整卷加入订书机。",
    wireframe: [
      [
        {
          id: "header",
          label: "正赛页眉与当期切换",
          hint: "页面标题、简介、当期/往期标签与转轮提示",
          span: 12,
        },
      ],
      [
        { id: "rules", label: "各届赛制说明", hint: "1–3 届、4 届、5–9 届规则注记", span: 6 },
        {
          id: "actions",
          label: "文集操作与空态",
          hint: "当期评议、提问箱、创作谈、整卷装订与空态",
          span: 6,
        },
      ],
    ],
  },
  {
    id: "page-events",
    tier: "public",
    title: "历年活动",
    route: "/events",
    liveHref: "/events",
    zone: "core",
    summary: "冬夏活与主题写作活动目录、五态标签、截稿提示与结项勘误。",
    wireframe: [
      [
        {
          id: "header",
          label: "活动页眉与状态标签",
          hint: "页眉简介、按届查找、筹备/写作/评议/创作谈/归档",
          span: 12,
        },
      ],
      [
        {
          id: "volume",
          label: "活动文集、截稿与勘误",
          hint: "篇目统计、截稿时间、隐名提示、勘误与空态",
          span: 12,
        },
      ],
    ],
  },
  {
    id: "page-reviews",
    tier: "public",
    title: "评议区",
    route: "/reviews",
    liveHref: "/reviews",
    zone: "core",
    summary: "评议总览、风羽丝线图画布、纯白评议读本、交叉点阵与自由署名写评。",
    wireframe: [
      [
        {
          id: "overview",
          label: "评议总览与选场",
          hint: "当期/往期分组、快速选场与场次统计",
          span: 12,
        },
      ],
      [
        {
          id: "silk",
          label: "丝线图与交互控制",
          hint: "缩放/复位、拖拽整理、选中丝线与展读提示",
          span: 6,
        },
        {
          id: "reader",
          label: "评议读本与点阵",
          hint: "读本栏、票型、附议、附言、导出与点阵图例",
          span: 6,
        },
      ],
      [
        {
          id: "composer",
          label: "写评与修订表单",
          hint: "自由署名、本人身份勾选、投票与原文对照",
          span: 12,
        },
      ],
    ],
  },
  {
    id: "page-askbox",
    tier: "public",
    title: "提问箱",
    route: "/askbox",
    liveHref: "/askbox",
    zone: "core",
    summary: "全站公开问答、向作品作者/创作谈提问、收件与回信管理。",
    wireframe: [
      [
        {
          id: "browse",
          label: "公开问答与检索",
          hint: "页眉、公开/收到/问过标签、找文章/找人搜索",
          span: 12,
        },
      ],
      [
        {
          id: "compose",
          label: "投递提问表单",
          hint: "选择收件人、匿名/署名身份、字数与寄出",
          span: 6,
        },
        {
          id: "manage",
          label: "回答、公开与收信设置",
          hint: "回答表单、申请/同意公开、归档、屏蔽与报错",
          span: 6,
        },
      ],
    ],
  },
  {
    id: "page-reading",
    tier: "public",
    title: "共读室",
    route: "/reading",
    liveHref: "/reading",
    zone: "core",
    summary: "共读书目总厅、报名与防剧透锁、分章进度表、章节阅读气泡与长篇书评。",
    wireframe: [
      [
        {
          id: "hall",
          label: "共读总厅与报名弹窗",
          hint: "招募/共读/结营状态、报名笔名与防剧透锁",
          span: 12,
        },
      ],
      [
        {
          id: "matrix",
          label: "日程与分章进度表",
          hint: "周度日程、进度格、向前顺推确认",
          span: 6,
        },
        {
          id: "bubbles",
          label: "阅读室目录与批注气泡",
          hint: "目录抽屉、划线批注、整章批注与回应",
          span: 6,
        },
      ],
      [
        {
          id: "essays",
          label: "共读长篇书评",
          hint: "剧透折叠提示、撰写书评与引用字数限制",
          span: 12,
        },
      ],
    ],
  },
  {
    id: "page-salon",
    tier: "public",
    title: "展厅总览",
    route: "/salon",
    liveHref: "/salon",
    zone: "salon",
    summary: "展厅入口页：总标题、导语及 FOLIOS / NOTES / THREADS 三个板块预览。",
    wireframe: [
      [
        {
          id: "portal",
          label: "展厅页眉与三栏入口",
          hint: "GALLERY / 展厅标题导语与查看全部链接",
          span: 12,
        },
      ],
    ],
  },
  {
    id: "page-salon-folios",
    tier: "public",
    title: "展厅 FOLIOS 与个人合集",
    route: "/salon/folios",
    liveHref: "/salon/folios",
    zone: "salon",
    summary: "个人作品陈列、个人合集栏目与编排页、排序筛选与侧边标签/评论。",
    wireframe: [
      [
        {
          id: "collections",
          label: "个人合集栏目与编排",
          hint: "个人合集卡片、所有合集入口与编排表单",
          span: 12,
        },
      ],
      [
        {
          id: "filters",
          label: "查找、排序与筛选栏",
          hint: "显示视图、来源、状态与五种排序文案",
          span: 12,
        },
      ],
      [
        {
          id: "entries",
          label: "作品流条目与分页",
          hint: "发布/更新日期、连载进度、已读/想读与翻页",
          span: 8,
        },
        { id: "sidebar", label: "右侧标签与近期评论", hint: "标签索引与近期读者评论", span: 4 },
      ],
    ],
  },
  {
    id: "page-salon-threads",
    tier: "public",
    title: "展厅 NOTES 与 THREADS",
    route: "/salon/threads",
    liveHref: "/salon/threads",
    zone: "salon",
    summary: "短动态墙 NOTES、长讨论区 THREADS、作品微卡片、引用与回复操作。",
    wireframe: [
      [
        {
          id: "notes",
          label: "NOTES 短动态与月度归档",
          hint: "发布框、字数提示、黑幕与作品联想",
          span: 6,
        },
        {
          id: "threads",
          label: "THREADS 讨论与回帖",
          hint: "发起讨论、只看楼主、作品书目与提案徽标",
          span: 6,
        },
      ],
      [
        {
          id: "actions",
          label: "编辑窗口、删除与错误提示",
          hint: "30 分钟修订窗、确认删除与状态反馈",
          span: 12,
        },
      ],
    ],
  },
  {
    id: "page-wander",
    tier: "public",
    title: "空房间",
    route: "/wander",
    liveHref: "/wander",
    zone: "wander",
    summary: "自由拼贴白布、碎纸袋抽句、便条对话框、纸片排版调节与明信片导出。",
    wireframe: [
      [
        {
          id: "canvas",
          label: "页眉、画布与空态",
          hint: "空房间标题导语、打乱/布置/清空与画布空态",
          span: 12,
        },
      ],
      [
        {
          id: "tray",
          label: "碎纸袋抽句与便条",
          hint: "作品/评议抽句池、拼贴、溯源与新建便条",
          span: 6,
        },
        {
          id: "inspector",
          label: "纸片排版、导出与分享",
          hint: "底材/字阶/横竖排、坐标与 PNG/.canvas/短链",
          span: 6,
        },
      ],
    ],
  },
  {
    id: "page-search",
    tier: "public",
    title: "全站检索与订书机",
    route: "/search",
    liveHref: "/search",
    zone: "core",
    summary: "高级筛选检索页、目录/编年视图、合订本订书机与 A5/骑马钉印刷。",
    wireframe: [
      [
        {
          id: "filters",
          label: "检索栏与包含/排除筛选",
          hint: "排序、届次、赛道、作者、标签与字数区间",
          span: 12,
        },
      ],
      [
        {
          id: "results",
          label: "检索结果与分页空态",
          hint: "目录/编年视图、页码汇总与无结果提示",
          span: 6,
        },
        {
          id: "bindery",
          label: "订书机与印刷装订",
          hint: "EPUB 3.0 导出、A5 印刷预览与 A4 骑马钉",
          span: 6,
        },
      ],
    ],
  },
  {
    id: "page-lab",
    tier: "public",
    title: "实验室",
    route: "/lab",
    liveHref: "/lab",
    zone: "core",
    summary: "实验室编目总厅：标题导语、状态标签与各项策划项目简介。",
    wireframe: [
      [
        {
          id: "lab-head",
          label: "实验室页眉与状态标签",
          hint: "COLLAGE / 实验室导语、待上线/策划中",
          span: 12,
        },
      ],
      [
        {
          id: "lab-items",
          label: "各实验项目标题与引言",
          hint: "世界观共创、危机合约、交换/接龙、地图、PawlkMon",
          span: 12,
        },
      ],
    ],
  },
  {
    id: "page-about",
    tier: "public",
    title: "关于破晓",
    route: "/about",
    liveHref: "/about",
    zone: "core",
    summary: "关于破晓页面标题、简介与后台编辑入口提示。",
    wireframe: [
      [
        {
          id: "about",
          label: "关于页标题与入口",
          hint: "页眉标题、社团简介与管理台编辑链接",
          span: 12,
        },
      ],
    ],
  },
  {
    id: "page-work",
    tier: "public",
    title: "作品阅读页",
    route: "/works/[slug]",
    liveHref: "/search",
    zone: "works",
    summary: "作品正文页：标准纸本提示、多章导航、原注与装帧源码、点赞标记、邻篇与评论区。",
    wireframe: [
      [
        {
          id: "reading",
          label: "正文页眉、章节与多模态",
          hint: "标准纸本提示、字数、伴读曲目、PDF/图集与原注",
          span: 12,
        },
      ],
      [
        {
          id: "backlinks",
          label: "页底互动、标记与订书机",
          hint: "点赞、想读/在读/已读、展厅提及、随机串门与订书机",
          span: 12,
        },
      ],
      [
        {
          id: "comments",
          label: "文末评论区与批注",
          hint: "评论发布、回复、黑幕提示、盲审回应与删评确认",
          span: 12,
        },
      ],
    ],
  },
  {
    id: "page-author",
    tier: "public",
    title: "个人主页与账号资料",
    route: "/authors/[slug]",
    liveHref: "/authors/me",
    zone: "core",
    summary: "作者公开主页五签（总览/作品/评议/点格子/展台/提问箱）与资料编辑页。",
    wireframe: [
      [
        {
          id: "profile-head",
          label: "主页头栏与标签页",
          hint: "公开主页页眉、作品/评议/阅读墙/展台/提问箱标签",
          span: 12,
        },
      ],
      [
        {
          id: "reading-wall",
          label: "点格子阅读墙与短评",
          hint: "方格墙/文字表、短评编辑与空态提示",
          span: 6,
        },
        {
          id: "profile-edit",
          label: "个人资料与主页展示设置",
          hint: "昵称、签名、头像上传与勾选展示作品/署名",
          span: 6,
        },
      ],
    ],
  },
  {
    id: "page-auth",
    tier: "public",
    title: "登录、注册与重设密码",
    route: "/login · /register · /reset-password",
    liveHref: "/login",
    zone: "core",
    summary: "受邀成员登录、凭邀请码注册与 15 分钟一次性口令重置密码页面。",
    wireframe: [
      [
        {
          id: "login",
          label: "登录页与通用表单提示",
          hint: "账号密码字段说明、登录成功与报错提示",
          span: 6,
        },
        {
          id: "register-reset",
          label: "邀请码注册与密码重置",
          hint: "邀请码、初始笔名与一次性口令表单",
          span: 6,
        },
      ],
    ],
  },

  // ── Tier 3: 个人与后台工作台 ──
  {
    id: "desk-overview",
    tier: "desk",
    title: "工作台总览与我的书架",
    route: "/desk · /desk/bookshelf",
    liveHref: "/desk",
    zone: "core",
    summary: "工作台侧栏导航、我的作品状态、修改密码与个人书架筛选。",
    wireframe: [
      [
        {
          id: "nav",
          label: "工作台导航与角色标签",
          hint: "侧栏栏目名、角色名称与可见性标签",
          span: 6,
        },
        { id: "bookshelf", label: "我的书架", hint: "想读/在读/已读/喜欢筛选与空态", span: 6 },
      ],
      [
        {
          id: "account",
          label: "作品操作与修改密码",
          hint: "编辑/撤回确认、修改密码与管理入口说明",
          span: 12,
        },
      ],
    ],
  },
  {
    id: "desk-editor",
    tier: "desk",
    title: "创作台编辑器与代收稿",
    route: "/desk/editor",
    liveHref: "/desk/editor",
    zone: "works",
    summary: "写作工具栏、署名与投稿设置、版式预设与自定义 CSS、历史版本对照、批量代收稿。",
    wireframe: [
      [
        {
          id: "toolbar",
          label: "顶栏与排印工具栏",
          hint: "单栏/分屏、保存草稿、发布按钮与格式化工具",
          span: 12,
        },
      ],
      [
        {
          id: "meta",
          label: "标题、笔名与投稿设置",
          hint: "标签、链接短名、笔名、活动投稿与撤回",
          span: 6,
        },
        {
          id: "skins",
          label: "装帧预设、字体与自定义 CSS",
          hint: "版式分组、10 套预设、字距尾花、原注与历史快照",
          span: 6,
        },
      ],
      [
        {
          id: "intake",
          label: "批量代收稿与发布报错",
          hint: "批量导入稿件向导与发布校验报错",
          span: 12,
        },
      ],
    ],
  },
  {
    id: "desk-claims",
    tier: "desk",
    title: "笔名管理与历史作品认领",
    route: "/desk/claims · /desk/pen-names",
    liveHref: "/desk/claims",
    zone: "core",
    summary: "管理名下笔名（新建/改名/合并/删除）与查找认领历史未署名作品。",
    wireframe: [
      [
        { id: "pens", label: "笔名管理", hint: "新建/改名/合并/删除笔名与主页展示开关", span: 6 },
        {
          id: "claims",
          label: "历史作品认领",
          hint: "搜索历史作品、填写核验说明、状态与报错",
          span: 6,
        },
      ],
    ],
  },
  {
    id: "desk-drawer-inbox",
    tier: "desk",
    title: "私密抽屉与站内消息",
    route: "/desk/drawer · /inbox",
    liveHref: "/inbox",
    zone: "core",
    summary: "个人未发布草稿、私人划线笔记、提问待答队列与站内通知 / RSS 订阅。",
    wireframe: [
      [
        { id: "drawer", label: "私密抽屉", hint: "草稿、个人划线与待答队列筛选及空态", span: 6 },
        {
          id: "inbox",
          label: "站内消息与通知 RSS",
          hint: "全部/未读筛选、通知类型名与 RSS 密钥管理",
          span: 6,
        },
      ],
    ],
  },
  {
    id: "desk-curator",
    tier: "desk",
    title: "活动编务台",
    route: "/desk/curator",
    liveHref: "/desk/curator",
    zone: "core",
    summary: "新建与配置正赛/活动、轮次与阶段控制、投稿晋级确认、逐篇公开与 .xlsx 互导。",
    wireframe: [
      [
        {
          id: "event-form",
          label: "新建与编辑活动表单",
          hint: "届次、轮次、赛道、评委、收稿与评议开关",
          span: 12,
        },
      ],
      [
        {
          id: "advancement",
          label: "投稿晋级与逐篇公开",
          hint: "人工确认结果、撤回投稿、发布正文/公开署名",
          span: 6,
        },
        {
          id: "workbook",
          label: "编务 .xlsx 工作簿与报错",
          hint: "导入差异预览、归档勘误与编务报错",
          span: 6,
        },
      ],
    ],
  },
  {
    id: "desk-admin",
    tier: "desk",
    title: "社团与作品管理",
    route: "/desk/admin",
    liveHref: "/desk/admin",
    zone: "core",
    summary: "招新邀请码、认领审批、成员权限与重置口令、作品管理与下架。",
    wireframe: [
      [
        { id: "invites", label: "邀请码签发与列表", hint: "批次、次数、有效期与复制提示", span: 6 },
        {
          id: "claims-users",
          label: "认领审批与成员权限",
          hint: "核准/驳回、权限勾选、账号状态与重置口令",
          span: 6,
        },
      ],
      [
        {
          id: "works",
          label: "作品管理与下架",
          hint: "作品检索、作者关联管理、分页与下架确认",
          span: 12,
        },
      ],
    ],
  },
  {
    id: "desk-admin-reading",
    tier: "desk",
    title: "共读书目管理",
    route: "/desk/admin/reading",
    liveHref: "/desk/admin/reading",
    zone: "core",
    summary: "登记共读书目、上传 EPUB/TXT 拆章、停办恢复与下架治理。",
    wireframe: [
      [
        {
          id: "book-form",
          label: "书目信息与周度日程",
          hint: "书名、版权依据、状态与周度领读日程",
          span: 6,
        },
        {
          id: "upload-ops",
          label: "上传拆章与停办/下架",
          hint: "EPUB 上传进度、停办/恢复与下架确认",
          span: 6,
        },
      ],
    ],
  },
  {
    id: "desk-admin-content",
    tier: "desk",
    title: "文案、门廊与公告管理",
    route: "/desk/admin/copy · /desk/admin/bulletins",
    liveHref: "/desk/admin/copy",
    zone: "core",
    summary: "全站文案管理台、门廊 12 句短句与音轨配置、首页公告与《关于破晓》编辑。",
    wireframe: [
      [
        {
          id: "copy-admin",
          label: "文案与门廊管理台",
          hint: "检索、状态标签、短句库与音轨设置提示",
          span: 6,
        },
        {
          id: "bulletins",
          label: "公告与《关于破晓》编辑",
          hint: "公告摘要/详情/置顶与章程模板按钮",
          span: 6,
        },
      ],
    ],
  },

  {
    id: "page-past",
    tier: "public",
    title: "旧站档案（时光机）",
    route: "/past",
    liveHref: "/past",
    zone: "core",
    summary: "旧版破晓静态归档浏览页、返回当前站点入口与分页提示。",
    wireframe: [
      [
        {
          id: "past-chrome",
          label: "旧站页眉与切换开关",
          hint: "时空入口标签、旧站标题、导航与返回现代站点",
          span: 6,
        },
        {
          id: "past-archive",
          label: "旧站文章与评论归档",
          hint: "分类、正文、评论与检索空态提示",
          span: 6,
        },
      ],
    ],
  },

  // ── Tier 4: 历史归档 ──
  {
    id: "archived-legacy",
    tier: "archived",
    title: "历史已下线文案",
    route: "仅保留存档",
    liveHref: null,
    zone: "core",
    summary: "早期版本保留的兼容键位，当前前台已不再渲染；可查阅或清空旧自定义值。",
    wireframe: [
      [{ id: "legacy", label: "已停用历史键位", hint: "只读归档，不建议新增覆写", span: 12 }],
    ],
  },
];

export const EXTENDED_COPY_SOURCES = {
  appearance: APPEARANCE_COPY,
  readingPaper: READING_PAPER_COPY,
  bulletins: BULLETINS_PAGE_COPY,
  mobileApp: MOBILE_APP_COPY,
  timeMachine: TIME_MACHINE_COPY,
  folios: SALON_FOLIOS_COPY,
  collections: collectionCopy,
  askbox: askboxCopy,
  eventsExtra: EVENT_COPY,
  profile: PROFILE_COPY,
  accountProfile: ACCOUNT_PROFILE_COPY,
  studio: STUDIO_COPY,
  wanderExtra: WANDER_LAYOUT_COPY,
  forms: FORM_COPY,
  reviewsWorkspace: REVIEW_WORKSPACE_COPY,
  reviewsRenewal: REVIEW_RENEWAL_COPY,
  workDisclosure: WORK_DISCLOSURE_COPY,
  deskRenewal: DESK_RENEWAL_COPY,
  adminDesk: ADMIN_DESK_COPY,
  p2: P2_UI_COPY,
  p3: P3_UI_COPY,
  p4: P4_UI_COPY,
  p5: P5_UI_COPY,
  p6: P6_UI_COPY,
} as const;

export type ExtendedCopyNamespace = keyof typeof EXTENDED_COPY_SOURCES;
export type ExtendedCopyOverridesMap = Readonly<Record<string, string>>;

const SKIP_EXTENDED_PREFIXES: readonly string[] = [
  "p3.adminP3.copyFieldLabels.",
  "p3.home.coverKeywordAliases.",
  "p4.events.firstEditionRoundNotes.",
];

function collectStringLeaves(
  obj: unknown,
  prefix: string,
  out: Array<{ key: string; defaultText: string }>,
): void {
  if (typeof obj === "string") {
    if (obj.trim().length > 0 && !SKIP_EXTENDED_PREFIXES.some((p) => prefix.startsWith(p))) {
      out.push({ key: prefix, defaultText: obj });
    }
    return;
  }
  if (obj === null || typeof obj !== "object" || Array.isArray(obj)) return;
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    const nextKey = prefix ? `${prefix}.${k}` : k;
    if (SKIP_EXTENDED_PREFIXES.some((p) => nextKey === p.slice(0, -1) || nextKey.startsWith(p))) {
      continue;
    }
    collectStringLeaves(v, nextKey, out);
  }
}

const rawExtendedLeaves: Array<{ key: string; defaultText: string }> = [];
for (const [ns, source] of Object.entries(EXTENDED_COPY_SOURCES)) {
  collectStringLeaves(source, ns, rawExtendedLeaves);
}

export const EXTENDED_COPY_KEYS: readonly string[] = Object.freeze(
  rawExtendedLeaves.map((item) => item.key),
);
const extendedCopyKeySet = new Set<string>(EXTENDED_COPY_KEYS);

export function isExtendedCopyKey(key: unknown): key is string {
  return typeof key === "string" && extendedCopyKeySet.has(key);
}

export function sanitizeExtendedCopyOverrides(raw: unknown): Record<string, string> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return {};
  const clean: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!extendedCopyKeySet.has(key)) continue;
    if (
      typeof value !== "string" ||
      value.length === 0 ||
      value.length > MAX_COPY_OVERRIDE_LENGTH
    ) {
      continue;
    }
    clean[key] = value;
  }
  return clean;
}

/**
 * Resolves a runtime-overridable copy slice for any extended dictionary namespace.
 * Preserves function/array members while overriding matching string leaves cleanly.
 */
export function resolveExtraCopy<NS extends ExtendedCopyNamespace>(
  overrides: ExtendedCopyOverridesMap | null | undefined,
  namespace: NS,
  defaults: (typeof EXTENDED_COPY_SOURCES)[NS] = EXTENDED_COPY_SOURCES[namespace],
): (typeof EXTENDED_COPY_SOURCES)[NS] {
  if (!overrides) return defaults;
  const prefix = `${namespace}.`;
  let touched = false;
  for (const key of Object.keys(overrides)) {
    if (key.startsWith(prefix)) {
      touched = true;
      break;
    }
  }
  if (!touched) return defaults;

  const mergeNode = (node: unknown, path: string): unknown => {
    if (typeof node === "string") {
      const ov = overrides[path];
      return typeof ov === "string" && ov.length > 0 && ov.length <= MAX_COPY_OVERRIDE_LENGTH
        ? ov
        : node;
    }
    if (node === null || typeof node !== "object" || Array.isArray(node)) return node;
    const result: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
      result[k] = mergeNode(v, `${path}.${k}`);
    }
    return result;
  };

  return mergeNode(defaults, namespace) as (typeof EXTENDED_COPY_SOURCES)[NS];
}

export interface CopyAtlasEntry {
  readonly key: string;
  readonly source: "core" | "extended";
  readonly pageId: string;
  readonly sectionId: string;
  readonly label: string;
  readonly defaultText: string;
  readonly inactive: boolean;
  readonly placeholders: readonly string[];
}

function extractPlaceholders(text: string): readonly string[] {
  const found = new Set<string>();
  const re = /\{([a-zA-Z0-9_]+)\}/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (m[1]) found.add(m[1]);
  }
  return [...found];
}

const TOKEN_CN: Readonly<Record<string, string>> = {
  title: "标题",
  heading: "栏目标题",
  eyebrow: "眉题",
  lead: "简介导语",
  label: "标签",
  hint: "辅助说明",
  help: "帮助说明",
  placeholder: "输入占位词",
  action: "操作按钮",
  button: "按钮",
  submit: "提交按钮",
  save: "保存",
  saving: "保存中",
  saved: "已保存提示",
  cancel: "取消",
  close: "关闭",
  back: "返回链接",
  link: "链接",
  empty: "空态提示",
  notice: "提示信息",
  error: "错误提示",
  errors: "报错",
  confirm: "二次确认",
  desc: "说明",
  description: "描述",
  badge: "徽标",
  status: "状态",
  tab: "标签页",
  filter: "筛选",
  filters: "筛选",
  sort: "排序",
  search: "搜索",
  query: "查询词",
  page: "页码",
  pages: "分页",
  previous: "上一页",
  prev: "上一项",
  next: "下一页",
  all: "全部",
  more: "加载更多",
  edit: "编辑",
  delete: "删除",
  remove: "移除",
  add: "新增",
  create: "新建",
  new: "新建",
  copy: "复制",
  copied: "已复制",
  export: "导出",
  import: "导入",
  upload: "上传",
  preview: "预览",
  reset: "重置",
  clear: "清除",
  open: "打开",
  expand: "展开",
  collapse: "收起",
  count: "计数",
  total: "总数",
  template: "模板",
  aria: "无障碍标签",
  warning: "警告",
  danger: "高危操作",
  success: "成功提示",
  login: "登录",
  logout: "退出",
  register: "注册",
  password: "密码",
  username: "账号名",
  invite: "邀请码",
  author: "作者",
  authors: "作者",
  pen: "笔名",
  pens: "笔名",
  work: "作品",
  works: "作品",
  chapter: "章节",
  chapters: "章节",
  event: "活动",
  events: "活动",
  track: "赛道",
  tracks: "赛道",
  judge: "评委",
  judges: "评委",
  review: "评议",
  reviews: "评议",
  comment: "评论",
  comments: "评论",
  reply: "回复",
  quote: "引用",
  bubble: "批注",
  bubbles: "批注",
  essay: "书评",
  essays: "书评",
  book: "共读书",
  books: "共读书",
  reading: "共读",
  salon: "展厅",
  folios: "FOLIOS",
  notes: "NOTES",
  threads: "THREADS",
  wander: "空房间",
  askbox: "提问箱",
  inbox: "站内消息",
  drawer: "私密抽屉",
  bookshelf: "我的书架",
  profile: "个人资料",
  avatar: "头像",
  nickname: "昵称",
  signature: "签名",
  bio: "简介",
  claim: "认领",
  claims: "认领",
  takedown: "下架",
  bulletin: "公告",
  bulletins: "公告",
  epigraph: "门廊短句",
  audio: "音轨",
  basket: "订书机",
  bindery: "合订本",
  silk: "丝线图",
  matrix: "交叉点阵",
  spoiler: "防剧透",
  heimu: "黑幕",
  sidenote: "原注",
  sidenotes: "原注",
  fleuron: "尾花",
  css: "样式 CSS",
  draft: "草稿",
  publish: "发布",
  withdraw: "撤回",
  archived: "归档",
  visibility: "可见性",
  members: "仅成员",
  public: "公开",
  private: "私密",
  anonymous: "匿名",
  date: "日期",
  time: "时间",
  deadline: "截止时间",
  word: "字数",
  words: "字数",
  tag: "标签",
  tags: "标签",
  motif: "主题词",
  toolbar: "工具栏",
  modal: "弹窗",
  dialog: "对话框",
  menu: "菜单",
  nav: "导航",
  topbar: "顶栏",
  colophon: "页脚",
  paper: "底色",
  theme: "深浅",
  light: "浅色",
  dark: "深色",
  day: "浅色",
  night: "深色",
  sample: "样句",
  leading: "行距",
  font: "字号",
  offline: "离线",
  update: "更新",
  compact: "紧凑",
  normal: "标准",
  relaxed: "宽松",
  warm: "暖色",
  sage: "浅绿",
  mist: "浅灰",
  sepia: "暖黄",
  indigo: "深蓝",
  obsidian: "纯黑",
  mark: "阅读标记",
  wish: "想读",
  done: "已读",
  liked: "喜欢",
  like: "点赞",
  memo: "短评",
  schedule: "日程",
  intake: "代收稿",
  xlsx: "工作簿",
  errata: "勘误",
  advancement: "入围确认",
  postscript: "附言",
  second: "附议",
  vote: "投票",
  pass: "通过",
  fail: "不通过",
  abstain: "弃权",
  rss: "RSS",
  grant: "权限",
  grants: "权限",
  role: "角色",
  user: "用户",
  users: "成员",
  slug: "地址标识",
  mode: "模式",
  scope: "来源",
  view: "视图",
  stream: "摘要视图",
  catalog: "目录视图",
  standalone: "独立发布",
  completed: "完结",
  serializing: "连载中",
  wip: "习作",
  echo: "近期评论",
  echoes: "近期评论",
  personal: "个人合集",
  list: "清单",
  selected: "已选",
  up: "上移",
  down: "下移",
  restore: "恢复",
  suspend: "停办",
  pin: "固定",
  unpin: "取消固定",
  align: "对齐",
  size: "字号",
  tracking: "字距",
  rotation: "旋转",
  coord: "坐标",
};

function humanizeCopyKey(key: string): string {
  const existingLabel = (P3_UI_COPY.adminP3.copyFieldLabels as Record<string, string>)[key];
  if (existingLabel) return existingLabel;

  const segments = key.split(".");
  const tail = segments.slice(-2);
  const words: string[] = [];
  for (const seg of tail) {
    const split = seg
      .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
      .replace(/[_-]+/g, " ")
      .toLowerCase()
      .split(/\s+/u)
      .filter(Boolean);
    for (const w of split) {
      const mapped = TOKEN_CN[w];
      if (mapped && words[words.length - 1] !== mapped) {
        words.push(mapped);
      }
    }
  }
  if (words.length > 0) {
    return words.slice(0, 4).join(" · ");
  }
  return segments[segments.length - 1] ?? key;
}

function locateCoreKey(key: CopyOverrideKey): { pageId: string; sectionId: string } {
  if (INACTIVE_COPY_KEYS.has(key)) return { pageId: "archived-legacy", sectionId: "legacy" };

  if (key.startsWith("prologue.")) {
    if (key.includes("Action")) return { pageId: "page-prologue", sectionId: "gates" };
    if (key.includes("theme") || key.includes("paper") || key.includes("audio")) {
      return { pageId: "page-prologue", sectionId: "appearance" };
    }
    return { pageId: "page-prologue", sectionId: "brand" };
  }
  if (key.startsWith("chrome.site")) return { pageId: "chrome-nav", sectionId: "meta" };
  if (key.startsWith("chrome.topbar.")) return { pageId: "chrome-nav", sectionId: "topbar" };
  if (key.startsWith("chrome.nav.")) return { pageId: "chrome-nav", sectionId: "nav" };
  if (key.startsWith("chrome.colophon."))
    return { pageId: "chrome-colophon", sectionId: "colophon" };
  if (key.startsWith("chrome.searchModal.")) {
    if (key.includes("group") || key.includes("spoiler")) {
      return { pageId: "chrome-search-modal", sectionId: "modal-groups" };
    }
    if (key.includes("quickLinks"))
      return { pageId: "chrome-search-modal", sectionId: "modal-quick" };
    return { pageId: "chrome-search-modal", sectionId: "modal-head" };
  }
  if (key.startsWith("chrome.readerBar."))
    return { pageId: "chrome-reader-bar", sectionId: "reader-bar" };
  if (key.startsWith("chrome.glyphs.")) return { pageId: "chrome-reader-bar", sectionId: "glyphs" };
  if (key.startsWith("chrome.status.")) return { pageId: "chrome-errors", sectionId: "status" };

  if (key.startsWith("pages.home.")) {
    if (key.includes("recentWorks") || key.includes("viewAllWorks")) {
      return { pageId: "page-home", sectionId: "recent" };
    }
    if (key.includes("chronicle")) return { pageId: "page-home", sectionId: "chronicle" };
    if (key.includes("bulletin")) return { pageId: "page-home", sectionId: "bulletins" };
    return { pageId: "page-home", sectionId: "hero" };
  }
  if (key.startsWith("pages.powlshaw.")) {
    if (key.includes("ruleGen")) return { pageId: "page-powlshaw", sectionId: "rules" };
    if (key.includes("enter") || key.includes("Basket"))
      return { pageId: "page-powlshaw", sectionId: "actions" };
    return { pageId: "page-powlshaw", sectionId: "header" };
  }
  if (key.startsWith("pages.events.")) {
    if (
      key.includes("errata") ||
      key.includes("Talk") ||
      key.includes("blind") ||
      key.includes("Basket")
    ) {
      return { pageId: "page-events", sectionId: "volume" };
    }
    return { pageId: "page-events", sectionId: "header" };
  }
  if (key.startsWith("pages.reviews.")) {
    if (key.includes("askbox")) return { pageId: "page-askbox", sectionId: "compose" };
    if (
      key.includes("overview") ||
      key.includes("group") ||
      key.includes("eyebrow") ||
      key.includes("Suffix")
    ) {
      return { pageId: "page-reviews", sectionId: "overview" };
    }
    if (key.includes("Silk") || key.includes("Trails") || key.includes("Vertical")) {
      return { pageId: "page-reviews", sectionId: "silk" };
    }
    if (
      key.includes("write") ||
      key.includes("Alias") ||
      key.includes("submit") ||
      key.includes("compare")
    ) {
      return { pageId: "page-reviews", sectionId: "composer" };
    }
    return { pageId: "page-reviews", sectionId: "reader" };
  }
  if (key.startsWith("pages.reading.")) {
    if (key.includes("essay")) return { pageId: "page-reading", sectionId: "essays" };
    if (key.includes("schedule") || key.includes("Matrix") || key.includes("forwardMark")) {
      return { pageId: "page-reading", sectionId: "matrix" };
    }
    if (
      key.includes("bubble") ||
      key.includes("chapter") ||
      key.includes("toc") ||
      key.includes("notes") ||
      key.includes("reaction") ||
      key.includes("filter") ||
      key.includes("spoilerLocked") ||
      key.includes("finishBook")
    ) {
      return { pageId: "page-reading", sectionId: "bubbles" };
    }
    return { pageId: "page-reading", sectionId: "hall" };
  }
  if (key.startsWith("pages.salon.")) {
    if (
      key.includes("folio") ||
      key.includes("Folio") ||
      key === "pages.salon.readAction" ||
      key === "pages.salon.clearFilters"
    ) {
      return { pageId: "page-salon-folios", sectionId: "entries" };
    }
    if (
      key === "pages.salon.eyebrow" ||
      key === "pages.salon.title" ||
      key === "pages.salon.lead" ||
      key.startsWith("pages.salon.enter") ||
      key.endsWith("Heading")
    ) {
      return { pageId: "page-salon", sectionId: "portal" };
    }
    if (key.includes("Note") || key.includes("note") || key.includes("Highlight")) {
      return { pageId: "page-salon-threads", sectionId: "notes" };
    }
    if (key.includes("delete") || key.includes("edited") || key.includes("collapsed")) {
      return { pageId: "page-salon-threads", sectionId: "actions" };
    }
    return { pageId: "page-salon-threads", sectionId: "threads" };
  }
  if (key.startsWith("pages.wander.")) {
    if (
      key.includes("draw") ||
      key.includes("tray") ||
      key.includes("Note") ||
      key.includes("sendToRoom") ||
      key.includes("Original")
    ) {
      return { pageId: "page-wander", sectionId: "tray" };
    }
    if (
      key.includes("axis") ||
      key.includes("export") ||
      key.includes("Share") ||
      key.includes("hash") ||
      key.includes("grid") ||
      key.includes("maxBlocks")
    ) {
      return { pageId: "page-wander", sectionId: "inspector" };
    }
    return { pageId: "page-wander", sectionId: "canvas" };
  }
  if (key.startsWith("pages.search.")) {
    if (
      key.includes("Basket") ||
      key.includes("basket") ||
      key.includes("export") ||
      key.includes("print") ||
      key.includes("saddle") ||
      key.includes("PageLimit")
    ) {
      return { pageId: "page-search", sectionId: "bindery" };
    }
    if (key.includes("tab") || key.includes("loadMore")) {
      return { pageId: "page-search", sectionId: "results" };
    }
    return { pageId: "page-search", sectionId: "filters" };
  }
  if (key.startsWith("pages.lab.")) {
    if (key.includes("item")) return { pageId: "page-lab", sectionId: "lab-items" };
    return { pageId: "page-lab", sectionId: "lab-head" };
  }
  if (key.startsWith("pages.about.")) return { pageId: "page-about", sectionId: "about" };
  if (key.startsWith("pages.auth.")) {
    if (
      key.includes("register") ||
      key.includes("invite") ||
      key.includes("reset") ||
      key.includes("PenName") ||
      key.includes("newPassword")
    ) {
      return { pageId: "page-auth", sectionId: "register-reset" };
    }
    return { pageId: "page-auth", sectionId: "login" };
  }
  if (key.startsWith("pages.authorProfile.")) {
    if (key.includes("view") || key.includes("expand"))
      return { pageId: "page-author", sectionId: "reading-wall" };
    return { pageId: "page-author", sectionId: "profile-head" };
  }
  if (key.startsWith("pages.work.")) {
    if (
      key.includes("comment") ||
      key.includes("Comment") ||
      key.includes("reply") ||
      key.includes("authorBadge") ||
      key.includes("blindAuthor")
    ) {
      return { pageId: "page-work", sectionId: "comments" };
    }
    if (
      key.includes("like") ||
      key.includes("mark") ||
      key.includes("backlink") ||
      key.includes("WorkInVolume") ||
      key.includes("randomWalk") ||
      key.includes("Basket")
    ) {
      return { pageId: "page-work", sectionId: "backlinks" };
    }
    return { pageId: "page-work", sectionId: "reading" };
  }
  if (key.startsWith("pages.inbox.")) return { pageId: "desk-drawer-inbox", sectionId: "inbox" };

  if (key.startsWith("desk.editor.")) {
    if (
      key.includes("pane") ||
      key.includes("color") ||
      key.includes("indent") ||
      key.includes("fleuron") ||
      key.includes("css") ||
      key.includes("Css") ||
      key.includes("image")
    ) {
      return { pageId: "desk-editor", sectionId: "skins" };
    }
    if (
      key.includes("mode") ||
      key.includes("autosave") ||
      key.includes("import") ||
      key.includes("markEnglish") ||
      key.includes("save") ||
      key.includes("publish")
    ) {
      return { pageId: "desk-editor", sectionId: "toolbar" };
    }
    return { pageId: "desk-editor", sectionId: "meta" };
  }
  if (key.startsWith("desk.drawer.")) return { pageId: "desk-drawer-inbox", sectionId: "drawer" };
  if (key.startsWith("desk.claims.")) return { pageId: "desk-claims", sectionId: "claims" };
  if (key.startsWith("desk.curator.")) {
    if (key.includes("Workbook")) return { pageId: "desk-curator", sectionId: "workbook" };
    return { pageId: "desk-curator", sectionId: "advancement" };
  }
  if (key.startsWith("desk.admin.")) {
    if (key.includes("reading")) return { pageId: "desk-admin-reading", sectionId: "book-form" };
    if (
      key.includes("copy") ||
      key.includes("epigraph") ||
      key.includes("prologueAudio") ||
      key.includes("bulletins")
    ) {
      return { pageId: "desk-admin-content", sectionId: "copy-admin" };
    }
    if (key.includes("workTakedown")) return { pageId: "desk-admin", sectionId: "works" };
    if (key.includes("invites")) return { pageId: "desk-admin", sectionId: "invites" };
    return { pageId: "desk-admin", sectionId: "claims-users" };
  }
  if (key.startsWith("desk.")) return { pageId: "desk-overview", sectionId: "nav" };

  if (key.startsWith("empty.")) {
    if (key === "empty.homeRecentWorks") return { pageId: "page-home", sectionId: "recent" };
    if (key === "empty.homeBulletins") return { pageId: "page-home", sectionId: "bulletins" };
    if (key === "empty.wanderEmptyRoom") return { pageId: "page-wander", sectionId: "canvas" };
    if (key.startsWith("empty.search") || key === "empty.binderyNoEligible")
      return { pageId: "page-search", sectionId: "results" };
    if (key === "empty.workComments") return { pageId: "page-work", sectionId: "comments" };
    if (key === "empty.mainEvents" || key === "empty.currentPeriod")
      return { pageId: "page-powlshaw", sectionId: "actions" };
    if (key === "empty.specialEvents" || key === "empty.eventTrackSubmissions")
      return { pageId: "page-events", sectionId: "volume" };
    if (key.startsWith("empty.reviews") || key === "empty.silkSelection")
      return { pageId: "page-reviews", sectionId: "overview" };
    if (key.startsWith("empty.askbox") || key.startsWith("empty.manageEmpty"))
      return { pageId: "page-askbox", sectionId: "browse" };
    if (key.startsWith("empty.reading") || key === "empty.essayHighlightsEmpty")
      return { pageId: "page-reading", sectionId: "hall" };
    if (key.startsWith("empty.salonFolios"))
      return { pageId: "page-salon-folios", sectionId: "entries" };
    if (key.startsWith("empty.salon") || key === "empty.notesCountEmpty")
      return { pageId: "page-salon-threads", sectionId: "notes" };
    if (key.startsWith("empty.author")) return { pageId: "page-author", sectionId: "profile-head" };
    if (key.startsWith("empty.bookshelf"))
      return { pageId: "desk-overview", sectionId: "bookshelf" };
    if (key.startsWith("empty.drawer")) return { pageId: "desk-drawer-inbox", sectionId: "drawer" };
    if (key === "empty.inboxNotifications")
      return { pageId: "desk-drawer-inbox", sectionId: "inbox" };
    if (key === "empty.claimsHistoryEmpty" || key === "empty.penNamesEmpty")
      return { pageId: "desk-claims", sectionId: "claims" };
    if (key === "empty.sidenotesEmpty" || key === "empty.revisionsEmpty")
      return { pageId: "desk-editor", sectionId: "skins" };
    if (key === "empty.curatorEvents") return { pageId: "desk-curator", sectionId: "event-form" };
    if (key === "empty.inviteListEmpty" || key === "empty.usersEmpty")
      return { pageId: "desk-admin", sectionId: "claims-users" };
    return { pageId: "desk-admin", sectionId: "works" };
  }

  if (key.startsWith("errors.")) {
    if (
      key.includes("notFound") ||
      key.includes("forbidden") ||
      key.includes("unexpected") ||
      key.includes("serviceUnavailable") ||
      key.includes("retry") ||
      key.includes("readingTakenDown")
    ) {
      return { pageId: "chrome-errors", sectionId: "error-pages" };
    }
    return { pageId: "chrome-errors", sectionId: "api-errors" };
  }
  return { pageId: "chrome-errors", sectionId: "status" };
}

function locateExtendedKey(key: string): { pageId: string; sectionId: string } {
  if (key.startsWith("appearance.")) return { pageId: "chrome-nav", sectionId: "topbar" };
  if (key.startsWith("readingPaper.")) {
    return { pageId: "chrome-reader-bar", sectionId: "reading-paper" };
  }
  if (key.startsWith("mobileApp.")) {
    if (key.includes("offline")) {
      return { pageId: "chrome-mobile-offline", sectionId: "offline-shelf" };
    }
    if (key.includes("update") || key.includes("error") || key.includes("github")) {
      return { pageId: "chrome-mobile-offline", sectionId: "app-update" };
    }
    return { pageId: "chrome-mobile-offline", sectionId: "bottom-nav" };
  }
  if (key.startsWith("timeMachine.")) {
    if (
      key.startsWith("timeMachine.trigger.") ||
      key.startsWith("timeMachine.site.") ||
      key.startsWith("timeMachine.nav.") ||
      key.startsWith("timeMachine.return.")
    ) {
      return { pageId: "page-past", sectionId: "past-chrome" };
    }
    return { pageId: "page-past", sectionId: "past-archive" };
  }
  if (key.startsWith("forms.")) return { pageId: "chrome-errors", sectionId: "forms" };
  if (key.startsWith("folios.")) {
    if (
      key.includes("filter") ||
      key.includes("search") ||
      key.includes("sort") ||
      key.includes("view") ||
      key.includes("scope") ||
      key.includes("mode")
    ) {
      return { pageId: "page-salon-folios", sectionId: "filters" };
    }
    if (key.includes("motif") || key.includes("echo")) {
      return { pageId: "page-salon-folios", sectionId: "sidebar" };
    }
    return { pageId: "page-salon-folios", sectionId: "entries" };
  }
  if (key.startsWith("collections."))
    return { pageId: "page-salon-folios", sectionId: "collections" };
  if (key.startsWith("askbox.")) {
    if (
      key.includes("tabs") ||
      key.includes("filters") ||
      key.includes("empty") ||
      key.includes("search") ||
      key.includes("byWork") ||
      key.includes("byPerson") ||
      key.includes("pickPerson") ||
      key.includes("find") ||
      key.includes("results")
    ) {
      return { pageId: "page-askbox", sectionId: "browse" };
    }
    if (
      key.includes("send") ||
      key.includes("ask") ||
      key.includes("identity") ||
      key.includes("recipient") ||
      key.includes("anonymous") ||
      key.includes("unavailable") ||
      key.includes("question") ||
      key.includes("draft")
    ) {
      return { pageId: "page-askbox", sectionId: "compose" };
    }
    return { pageId: "page-askbox", sectionId: "manage" };
  }
  if (key.startsWith("eventsExtra.")) {
    if (key.startsWith("eventsExtra.errors.") || key.includes("workbook")) {
      return { pageId: "desk-curator", sectionId: "workbook" };
    }
    if (
      key.includes("withdraw") ||
      key.includes("submit") ||
      key.includes("editor") ||
      key.includes("commentary")
    ) {
      return { pageId: "desk-curator", sectionId: "advancement" };
    }
    if (
      key.includes("roundWheel") ||
      key.includes("currentActivityWheel") ||
      key.includes("empty") ||
      key.includes("latestArchive")
    ) {
      return { pageId: "page-events", sectionId: "header" };
    }
    return { pageId: "desk-curator", sectionId: "event-form" };
  }
  if (key.startsWith("profile.")) {
    if (
      key.includes("pen") ||
      key.includes("Pen") ||
      key.includes("merge") ||
      key.includes("rename") ||
      key.includes("claim") ||
      key.includes("replace")
    ) {
      return { pageId: "desk-claims", sectionId: "pens" };
    }
    return { pageId: "page-author", sectionId: "profile-edit" };
  }
  if (key.startsWith("accountProfile.")) {
    if (key.includes("sections")) return { pageId: "page-author", sectionId: "profile-head" };
    return { pageId: "page-author", sectionId: "profile-edit" };
  }
  if (key.startsWith("studio.")) {
    if (key.startsWith("studio.claims.")) return { pageId: "desk-claims", sectionId: "claims" };
    if (key.startsWith("studio.intake.") || key.startsWith("studio.errors.")) {
      return { pageId: "desk-editor", sectionId: "intake" };
    }
    return { pageId: "desk-editor", sectionId: "meta" };
  }
  if (key.startsWith("wanderExtra.")) return { pageId: "page-wander", sectionId: "inspector" };
  if (key.startsWith("reviewsWorkspace.")) {
    if (key.includes(".silk.")) return { pageId: "page-reviews", sectionId: "silk" };
    return { pageId: "page-reviews", sectionId: "reader" };
  }
  if (key.startsWith("reviewsRenewal.")) return { pageId: "page-reviews", sectionId: "composer" };
  if (key.startsWith("workDisclosure."))
    return { pageId: "desk-curator", sectionId: "advancement" };
  if (key.startsWith("deskRenewal.")) return { pageId: "desk-overview", sectionId: "nav" };
  if (key.startsWith("adminDesk.")) {
    if (
      key.includes("epigraph") ||
      key.includes("audio") ||
      key.includes("copied") ||
      key.includes("editing") ||
      key.includes("filter")
    ) {
      return { pageId: "desk-admin-content", sectionId: "copy-admin" };
    }
    return { pageId: "desk-admin", sectionId: "works" };
  }

  // P2–P6 subtrees
  if (key.startsWith("p2.auth.")) return { pageId: "page-auth", sectionId: "login" };
  if (key.startsWith("p2.desk.bookshelf."))
    return { pageId: "desk-overview", sectionId: "bookshelf" };
  if (key.startsWith("p2.desk.claim") || key.startsWith("p2.desk.penNames")) {
    return { pageId: "desk-claims", sectionId: "claims" };
  }
  if (key.startsWith("p2.desk.")) return { pageId: "desk-overview", sectionId: "account" };
  if (key.startsWith("p2.admin.")) {
    if (key.includes("invite")) return { pageId: "desk-admin", sectionId: "invites" };
    if (key.includes("takedown")) return { pageId: "desk-admin", sectionId: "works" };
    return { pageId: "desk-admin", sectionId: "claims-users" };
  }
  if (key.startsWith("p2.studio.")) {
    if (
      key.includes("toolbar") ||
      key.includes("backToDesk") ||
      key.includes("newWork") ||
      key.includes("draft") ||
      key.includes("publish")
    ) {
      return { pageId: "desk-editor", sectionId: "toolbar" };
    }
    if (
      key.includes("skin") ||
      key.includes("preset") ||
      key.includes("css") ||
      key.includes("typography") ||
      key.includes("font") ||
      key.includes("measure") ||
      key.includes("fleuron") ||
      key.includes("sidenote") ||
      key.includes("bgm") ||
      key.includes("attachment") ||
      key.includes("revision")
    ) {
      return { pageId: "desk-editor", sectionId: "skins" };
    }
    return { pageId: "desk-editor", sectionId: "meta" };
  }
  if (key.startsWith("p2.work.")) {
    if (key.includes("comment")) return { pageId: "page-work", sectionId: "comments" };
    if (
      key.includes("mark") ||
      key.includes("basket") ||
      key.includes("backlink") ||
      key.includes("askAuthor") ||
      key.includes("random")
    ) {
      return { pageId: "page-work", sectionId: "backlinks" };
    }
    return { pageId: "page-work", sectionId: "reading" };
  }
  if (key.startsWith("p2.authorProfile."))
    return { pageId: "page-author", sectionId: "reading-wall" };

  if (key.startsWith("bulletins.")) {
    if (
      key.includes("eyebrow") ||
      key.includes("title") ||
      key.includes("lead") ||
      key.includes("backHome") ||
      key.includes("tab")
    ) {
      return { pageId: "page-bulletins", sectionId: "header" };
    }
    return { pageId: "page-bulletins", sectionId: "list" };
  }
  if (key.startsWith("p3.colophon.")) return { pageId: "chrome-colophon", sectionId: "contact" };
  if (key.startsWith("p3.home.")) {
    if (key.includes("bulletin")) return { pageId: "page-home", sectionId: "bulletins" };
    return { pageId: "page-home", sectionId: "chronicle" };
  }
  if (key.startsWith("p3.wander.")) return { pageId: "page-wander", sectionId: "inspector" };
  if (key.startsWith("p3.search.")) {
    if (key.includes("modal")) return { pageId: "chrome-search-modal", sectionId: "modal-quick" };
    if (key.includes("bindery") || key.includes("stapler") || key.includes("saddle")) {
      return { pageId: "page-search", sectionId: "bindery" };
    }
    return { pageId: "page-search", sectionId: "filters" };
  }
  if (key.startsWith("p3.about.")) return { pageId: "page-about", sectionId: "about" };
  if (key.startsWith("p3.adminP3.")) {
    if (key.includes("bulletin") || key.includes("about")) {
      return { pageId: "desk-admin-content", sectionId: "bulletins" };
    }
    return { pageId: "desk-admin-content", sectionId: "copy-admin" };
  }

  if (key.startsWith("p4.events.")) return { pageId: "page-events", sectionId: "volume" };
  if (key.startsWith("p4.askbox.")) return { pageId: "page-askbox", sectionId: "browse" };
  if (key.startsWith("p4.reviews.")) {
    if (key.includes(".silk.")) return { pageId: "page-reviews", sectionId: "silk" };
    if (key.includes("composer")) return { pageId: "page-reviews", sectionId: "composer" };
    if (
      key.includes("overview") ||
      key.includes("currentReviews") ||
      key.includes("pastReviews") ||
      key.includes("jump") ||
      key.includes("enter")
    ) {
      return { pageId: "page-reviews", sectionId: "overview" };
    }
    return { pageId: "page-reviews", sectionId: "reader" };
  }
  if (key.startsWith("p4.curator.")) {
    if (key.includes("xlsx") || key.includes("errata"))
      return { pageId: "desk-curator", sectionId: "workbook" };
    if (
      key.includes("advancement") ||
      key.includes("short") ||
      key.includes("votes") ||
      key.includes("actions")
    ) {
      return { pageId: "desk-curator", sectionId: "advancement" };
    }
    return { pageId: "desk-curator", sectionId: "event-form" };
  }

  if (key.startsWith("p5.reading.")) {
    if (key.includes("essay")) return { pageId: "page-reading", sectionId: "essays" };
    if (key.includes("matrix")) return { pageId: "page-reading", sectionId: "matrix" };
    if (
      key.includes("toc") ||
      key.includes("notes") ||
      key.includes("bubble") ||
      key.includes("quote") ||
      key.includes("reply") ||
      key.includes("composer") ||
      key.includes("selection") ||
      key.includes("Chapter") ||
      key.includes("spoiler") ||
      key.includes("progress") ||
      key.includes("finish")
    ) {
      return { pageId: "page-reading", sectionId: "bubbles" };
    }
    return { pageId: "page-reading", sectionId: "hall" };
  }
  if (key.startsWith("p5.inbox.")) return { pageId: "desk-drawer-inbox", sectionId: "inbox" };
  if (key.startsWith("p5.drawer.")) return { pageId: "desk-drawer-inbox", sectionId: "drawer" };
  if (key.startsWith("p5.adminReading.")) {
    if (
      key.includes("upload") ||
      key.includes("takedown") ||
      key.includes("suspend") ||
      key.includes("restore") ||
      key.includes("delete")
    ) {
      return { pageId: "desk-admin-reading", sectionId: "upload-ops" };
    }
    return { pageId: "desk-admin-reading", sectionId: "book-form" };
  }

  if (key.startsWith("p6.salon.")) {
    if (key.includes("bindery")) return { pageId: "page-search", sectionId: "bindery" };
    if (
      key.includes("error") ||
      key.includes("confirm") ||
      key.includes("edit") ||
      key.includes("delete") ||
      key.includes("collapsed")
    ) {
      return { pageId: "page-salon-threads", sectionId: "actions" };
    }
    if (
      key.includes("note") ||
      key.includes("Note") ||
      key.includes("monthly") ||
      key.includes("mention") ||
      key.includes("Heimu")
    ) {
      return { pageId: "page-salon-threads", sectionId: "notes" };
    }
    return { pageId: "page-salon-threads", sectionId: "threads" };
  }
  if (key.startsWith("p6.work.")) return { pageId: "page-work", sectionId: "reading" };

  return { pageId: "chrome-errors", sectionId: "status" };
}

const allEntries: CopyAtlasEntry[] = [];

for (const key of COPY_OVERRIDE_KEYS) {
  const defaultText = getSiteCopyByKey(SITE_COPY, key);
  const { pageId, sectionId } = locateCoreKey(key);
  allEntries.push({
    key,
    source: "core",
    pageId,
    sectionId,
    label: humanizeCopyKey(key),
    defaultText,
    inactive: INACTIVE_COPY_KEYS.has(key),
    placeholders: extractPlaceholders(defaultText),
  });
}

const INACTIVE_EXTENDED_COPY_KEYS = new Set<string>(["p5.reading.shareCardStyleVertical"]);

for (const item of rawExtendedLeaves) {
  const inactive = INACTIVE_EXTENDED_COPY_KEYS.has(item.key);
  const { pageId, sectionId } = inactive
    ? { pageId: "archived-legacy", sectionId: "legacy" }
    : locateExtendedKey(item.key);
  allEntries.push({
    key: item.key,
    source: "extended",
    pageId,
    sectionId,
    label: humanizeCopyKey(item.key),
    defaultText: item.defaultText,
    inactive,
    placeholders: extractPlaceholders(item.defaultText),
  });
}

export const ALL_COPY_ATLAS_ENTRIES: readonly CopyAtlasEntry[] = Object.freeze(allEntries);
const allAtlasKeySet = new Set<string>(allEntries.map((e) => e.key));

export function isAnyCopyAtlasKey(key: unknown): key is string {
  return typeof key === "string" && allAtlasKeySet.has(key);
}
