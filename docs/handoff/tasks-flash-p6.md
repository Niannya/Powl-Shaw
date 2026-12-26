# tasks-flash-p6 — P6 · 08 讨论室（/salon 5+7 门廊 · notes · threads）与 /lab 静态编目核验

> 执行者：`ds4.1flash` 第一棒（AgentTeams 并行）；第二棒 `GPT-6.2 Sol` 破防红队。
> 真相源：`docs/superpowers/specs/v6/08-salon-lore.md`、`09-home-archive-discovery.md §R2`、`DS41FLASH-EXECUTION-SPEC.md`【P6】。
> 冻结：`packages/contracts/**`、`packages/db/src/schema/**`、`apps/web/next.config.ts` 只读；出现“必须改契约/ Schema”的结论一律 BLOCKED 上报，禁止自行修改。

## 0. 基线与环境

- 工作树 `E:\Tzimtzum\powlshaw-core`，分支 `feat/core`。
- 基线测试：`node scripts/run-tests.mjs`（即 `pnpm test`）。
- 单成员只跑聚焦测试：`pnpm exec vitest run tests/flash-p6-<name>.test.ts`；**不要**在实现期间跑 `pnpm verify` / `pnpm build`（由 `gate-verifier` 统一执行）。
- 测试统一用 `tests/helpers/p2-db.ts` 的 `createP2Database()` + `migrate`（文件内已有用法），每个测试文件独立 `:memory:` 库。
- 提交由 captain 负责；子代理**禁止** `git add/commit/push`。

## 1. 共享工程约定（所有模块必须一致）

### 1.1 行/枚举

- `salon_posts.visibility ∈ {public, members_only}`；`channel ∈ {notes, threads}`；`prefix_tag ∈ {漫谈,手账,摘句,提案} | null`。
- `salon_replies` 物理单层：**不存在** `parent_id / reply_to / floor` 列；楼层号由查询窗口函数 `ROW_NUMBER() OVER (PARTITION BY post_id ORDER BY created_at, id)` 派生。
- 8 张 D73 休眠表（`lore_universes`, `lore_entries`, `lore_revisions`, `work_lore_links`, `event_participations`, `rule_snapshots`, `event_match_groups`, `event_match_votes`）**禁止任何读写**；`/lab` 无 DB 查询。

### 1.2 安全与身份

- 正文一律 `sanitizeCommentHtml(markdown)`（`apps/web/src/server/works/comment-html.ts`），只存 `body_html`；`%%黑幕%%` 保留。
- 身份优先级复用 comments.ts：`authorSlug`（必须是 actor 认领且被该帖引用的作者，否则 403）→ 账号 `username`。客户端永不提供 displayName。
- 所有写入口先 `enforceNamedAction` 限流；失败返回 `{ok:false,status:429,code:"rate_limited",retryAfterSeconds}`，不抛异常。
- `members_only` 仅要求 actor 为 `status='active'` 的登录用户；游客永远拿不到 `members_only` 行（SQL 层过滤，不是 DTO 层过滤）。
- 失败返回结构化对象，禁止 `throw` 作为业务分支。

### 1.3 引用与摘句 JSON 形状

- `referenced_work_ids_json`：JSON 字符串数组，按正文首次出现顺序去重，上限 30。
- `source_ref_json`（单引文，仅一帖一引文）：
  - 作品：`{"targetType":"work","workId":"<id>","slug":"<slug>","chapterIndex":null,"quoteText":"…"}`
  - 章节：`{"targetType":"work_chapter","workId":"<id>","slug":"<slug>","chapterIndex":<n>,"quoteText":"…"}`
  - 共读书章节：`{"targetType":"book_chapter","bookId":"<id>","bookSlug":"<slug>","chapterIndex":<n>,"quoteText":"…"}`
- `source_work_id`：仅 `work` / `work_chapter` 时写入对应 works.id；`book_chapter` 恒 `null`。

### 1.4 引文可见性门禁（D48/D53/D75）

| 目标 | public 帖 | members_only 帖 |
| --- | --- | --- |
| `work` / `work_chapter`，`works.visibility='published'` 且全部 credit 已揭面 | 允许，署名取揭面作者 | 允许 |
| 同上但存在 `is_revealed=0` credit | **403 `blind_work_public_quote_blocked`** | 允许；署名 = actor 在该作品未揭面 credit 的 `stage_alias_code`，否则 `匿名` |
| `works.visibility='members_only'` | 403 同上（未公开） | 允许 |
| `work_chapters.visibility='members_only'` | 403 同上 | 允许 |
| `book_chapter` 任意情况 | **403 `reading_book_public_quote_blocked`**（契约 schema 已先手拦 400） | 需登录 + `reading_enrollments` 报名行 + 未 `taken_down` + `spoiler_lock_enabled=1` 时 `chapterIndex <= last_chapter_index`；否则 403 `spoiler_locked` / `book_chapter_not_enrolled` |
| 任意 `reading_books.status='taken_down'` | 404 `quote_source_not_found` | 404 `quote_source_not_found` |

### 1.5 缓存与响应

- 游客可缓存视图：`"use cache"` + `cacheTag(cacheTag.salon())`（门廊再加 `salon:notes` / `salon:threads`）；`/lab` 用 `cacheTag(cacheTag.lab())`。
- 登录用户视图不得进 `'use cache'`；页面层用 `withPrivateNoStore`（`server/http/private-response.ts`）。
- salon/lab 不产生 sitemap/noindex 条目（不在 P6 服务端新增 sitemap 源）。

## 2. 模块与文件写权（互斥，禁止跨界）

| 微任务 | 负责人 | 新建/可改文件 |
| --- | --- | --- |
| MT-P6-01 引用解析 + 微匣 | salon-refs | `apps/web/src/server/salon/references.ts`、`salon/microcards.ts`、`tests/flash-p6-salon-references.test.ts`、`tests/flash-p6-salon-microcards.test.ts` |
| MT-P6-02 引文门禁 | salon-quotes | `apps/web/src/server/salon/quotes.ts`、`tests/flash-p6-salon-quotes.test.ts` |
| MT-P6-03 通知 + D22 + 休眠断言 | salon-notify | `apps/web/src/server/salon/notify.ts`、`tests/flash-p6-salon-notify.test.ts`、`tests/flash-p6-salon-takedown.test.ts` |
| MT-P6-04 /lab + 合订本过滤 | salon-lab | `apps/web/src/server/queries/lab.ts`、`apps/web/src/server/salon/anthology.ts`、`tests/flash-p6-lab.test.ts`、`tests/flash-p6-anthology-filter.test.ts` |
| MT-P6-05 发帖/编辑/删除/回复 | salon-write | `apps/web/src/server/salon/write.ts`、`apps/web/src/server/auth/rate-limit.ts`（仅新增 4 条 policy）、`tests/flash-p6-salon-write.test.ts` |
| MT-P6-06 门廊/notes/threads/详情查询 | salon-queries | `apps/web/src/server/queries/salon.ts`、`tests/flash-p6-salon-queries.test.ts` |
| MT-P6-07 集成 barrel + 端到端 | salon-integration | `apps/web/src/server/salon/index.ts`、`tests/flash-p6-salon-integration.test.ts` |
| MT-P6-08 独立红队/硬化 | salon-redteam | `tests/flash-p6-salon-redteam.test.ts` |
| MT-P6-09 门禁与修复 | gate-verifier | 仅修 P6 文件 + `docs/handoff/state-core.md` |
| MT-P6-10 规格审查 | code-reviewer | 只读，输出 findings |
| MT-P6-11 契约/红线审计 | contracts-auditor | 只读，输出 findings |

## 3. 微任务详单

### MT-P6-01 引用解析 + 微匣（salon-refs）

导出（精确签名，后续模块按此导入）：

```ts
export const SALON_REFERENCE_MAX = 30;
export interface SalonReferenceMention {
  readonly kind: "mention" | "wiki_title" | "slug";
  readonly raw: string;   // 正文中的原始片段
  readonly value: string; // slug 或标题
}
export function extractSalonReferenceMentions(markdown: string): SalonReferenceMention[];

export interface ResolvedSalonReference {
  readonly workId: string;
  readonly slug: string;
  readonly title: string;
  readonly visibility: "published" | "members_only";
  readonly creditsRevealed: boolean;
}
export interface SalonReferenceResolveOptions {
  readonly allowMembersOnly: boolean; // members_only 帖 = true
}
export async function resolveSalonReferences(
  client: LibsqlClient,
  mentions: readonly SalonReferenceMention[],
  options: SalonReferenceResolveOptions,
): Promise<ResolvedSalonReference[]>;
export async function extractAndResolveSalonReferences(
  client: LibsqlClient,
  markdown: string,
  options: SalonReferenceResolveOptions,
): Promise<ResolvedSalonReference[]>;
export function serializeSalonReferenceIds(refs: readonly ResolvedSalonReference[]): string;
export function parseSalonReferenceIds(raw: string | null): string[];

export async function loadSalonWorkMicroCards(
  client: LibsqlClient,
  workIds: readonly string[],
  options: SalonReferenceResolveOptions,
): Promise<SalonWorkMicroCardDto[]>;
```

规则：

1. 语法：`/works/([a-z0-9][a-z0-9-]*)`、`@([a-z0-9][a-z0-9-]*)`（slug 必须 `isPublicWorkSlug`）、`\[\[([^\[\]]{1,160})\]\]`（标题精确匹配 `works.title`，冲突取 `initial_published_at DESC, id ASC` 第一条）。
2. 忽略代码块/行内代码内的 token（``` 与 `` ` `` 包裹）；去重按 workId；上限 30。
3. `resolveSalonReferences` 单次 `IN (...)` 查询 works，按首次出现顺序返回；`draft/pending_review/submitted_sealed` 一律丢弃；`members_only` 仅在 `allowMembersOnly` 时保留。
4. 微匣：输入顺序保序去重；仅返回可见作品（规则同上）；`title` 取 `works.title`。
   - `bylineText`：作者名以 ` · ` 连接；存在 `is_revealed=0` 的 credit 时整个署名降级为 `匿名`（禁止部分泄露别名）。
   - `doneCount` / `wishCount` / `memoCount`：`work_marks.is_public=1` 且 `read_status='done'` / `'wish'` /（`short_memo` 非空），只统计公开标记。
5. 不得新增 DB 表/索引；查询参数化。

验收测试（≥12 条）：三种语法、去重、保序、上限、代码块忽略、未公开作品丢弃、members_only 作品在 public 选项下丢弃、模糊标题取最新、微匣计数只算 is_public=1、未揭面署名 = 匿名、空输入、超长标题。

### MT-P6-02 引文门禁（salon-quotes）

```ts
export type SalonQuoteErrorCode =
  | "quote_source_not_found"
  | "blind_work_public_quote_blocked"
  | "reading_book_public_quote_blocked"
  | "book_chapter_not_enrolled"
  | "spoiler_locked"
  | "chapter_not_found";
export interface ResolvedSalonQuote {
  readonly source: PublicSalonQuoteSource | null; // book_chapter 恒 null
  readonly sourceWorkId: string | null;
  readonly sourceRefJson: string;
  readonly displayNameOverride: string | null;
  readonly quoteText: string;
}
export type SalonQuoteResolution =
  | { readonly ok: true; readonly value: ResolvedSalonQuote }
  | { readonly ok: false; readonly status: 400 | 403 | 404; readonly code: SalonQuoteErrorCode };
export async function resolveSalonQuoteSource(
  client: LibsqlClient,
  actor: SessionActor,
  quoteSource: NonNullable<CreateSalonPostInput["quoteSource"]>,
  visibility: "public" | "members_only",
): Promise<SalonQuoteResolution>;

// 查询批量投影：仅返回“当前仍可公开展示”的源（published + 全揭面 + slug 安全）
export async function loadSalonQuoteSourcesByWorkIds(
  client: LibsqlClient,
  workIds: readonly string[],
): Promise<Map<string, PublicSalonQuoteSource>>;
```

规则：严格实现 §1.4 表格。`PublicSalonQuoteDto` 的 `authorDisplayName` 用于 ≥2 作者时取揭面作者 `display_name` 以 ` · ` 连接（与微匣一致）。`work_chapter` 必须校验 `chapter_index` 存在且该章节可见性可读；`book_chapter` 必须校验 `reading_books.status <> 'taken_down'`、报名行、防剧透进度（`spoiler_lock_enabled=1` 时 `chapterIndex <= last_chapter_index`）。

验收（≥14 条）：public×published 全揭面通过、public×未揭面 403、members_only×未揭面 允许且匿名称谓、public×members_only 作品 403、章节不存在 404、章节 members_only 在 public 帖 403、book_chapter public 403（即使 schema 已拦，直接调函数也要 403）、未报名 403、超进度 403、taken_down 404、全揭面署名连接、单作者署名、quoteText 原样保留、source_work_id 映射。

### MT-P6-03 通知 + D22 级联 + 休眠表（salon-notify）

```ts
export const SALON_NOTIFICATION_EXCERPT_MAX = 100;
export async function insertSalonReplyNotification(
  client: LibsqlClient, // 事务内 tx 亦可
  input: {
    readonly postId: string;
    readonly replyUserId: string;
    readonly replyDisplayName: string;
    readonly replyHtml: string;
    readonly now?: Date;
  },
): Promise<boolean>; // true = 已插入
```

规则：`INSERT … SELECT` 从 `salon_posts p JOIN users u ON u.id=p.user_id` 取收件人，`WHERE p.id=? AND p.user_id <> ? AND u.status='active' AND u.is_active=1`；`type='salon_replied'`、`target_type='salon_post'`、`target_id=postId`、`target_url='/salon/threads/'||postId`、`excerpt=plainText(replyHtml)` 截 100、`id=randomUUID()`、`created_at=now`。自回不插、收件人停用不插。

D22 测试（`tests/flash-p6-salon-takedown.test.ts`）：seed 已发布作品 + 其 chapter + 一条 public 帖（`source_work_id` 指向作品且 `referenced_work_ids_json` 含 id）+ 另一条仅引用帖；调用 `takeDownWork`；断言：
1. 事务后两帖 `visibility='members_only'`；
2. `affected.salonPosts === 2`，`cacheTags` 含 `salon`；
3. 游客可读列表/详情排除这两帖；成员仍可读（引文可降级为空）；
4. 04 回链 `loadSalonEchoes` 游客为空；
5. 再调一次幂等（404/version 语义按 takedown 现有契约）。

休眠断言（同文件）：跑完 seed+写帖+查询+下架后，`countRows` 8 张表全为 0；并 `PRAGMA table_info(salon_replies)` 断言无 `parent_id/reply_to/floor/parent_reply_id`。

### MT-P6-04 /lab 静态 + 合订本过滤（salon-lab）

```ts
export function buildLabHallView(): LabHallViewDto; // 纯函数，无 DB
export async function getLabHallViewCached(): Promise<LabHallViewDto>; // "use cache" + cacheTag(cacheTag.lab())

export const SALON_ANTHOLOGY_MIN_WORKS = 3;
export function shouldOfferSalonAnthology(
  cards: readonly SalonWorkMicroCardDto[],
): boolean;
export async function loadSalonThreadAnthologyBundle(
  client: LibsqlClient,
  post: Pick<SalonPostRow, "id" | "referenced_work_ids_json">,
): Promise<{ threadPostId: string; works: AnthologyWorkDto[]; skippedSlugs: string[] }>;
```

规则：`buildLabHallView` 只读 `SITE_COPY.lab`（`apps/web/src/config/site-copy.ts`）与 contracts 的 `LAB_CATALOG_IDS` / `LAB_CATALOG_STATUS_BY_ID`；7 项固定 id 必须精确为 `lore_cocreation | crisis_contract | exchange_writing | relay_writing | literary_map | bp_duel | pawlkmon_go`，状态取 `LAB_CATALOG_STATUS_BY_ID`（6 项 `coming_soon` + `pawlkmon_go` `planning`），标题/导语取 `itemLoreTitle/itemLoreLead` 等既有键（不要自造键名）；不得 import DB/`next/headers`。`loadSalonThreadAnthologyBundle` 用 `parseSalonReferenceIds` 重读当前 slugs → 复用 `server/queries/anthology.ts` 的 `loadAnthologyBundle`（`visibility='published'`、≤50、`skippedSlugs`）→ 返回；被删除/转 members_only 的作品必须进 `skippedSlugs` 而非 `works`。

`/lab` 核验测试：`vi.mock("../apps/web/src/server/db/index.ts")` 后调用 `buildLabHallView`，断言 `getDatabase` 零调用；`buildLabHallView().items` 长度 7、状态与文案来自 SITE_COPY、无 href 字段；proxy 纯函数测试（复用 `tests/flash-p1-proxy.test.ts` 的导入方式）断言 `/lab/x` → `not_found`、`/lore` 与 `/lore/x` → 308 `/lab`、`/archive` 既有 308 不回归。

合订本测试（≥6 条）：1/2 篇不触发（`shouldOfferSalonAnthology=false`）、3 篇触发、4 入口共享过滤（同一 `loadAnthologyBundle` 对 taken_down/members_only/draft 全 drop）、上限 50、重复 slug 去重、`skippedSlugs` 内容正确。

### MT-P6-05 写入口（salon-write）

```ts
export const SALON_EDIT_WINDOW_MS = 30 * 60 * 1000;
export const SALON_REPLY_MAX_LENGTH = 4000;

export type SalonWriteErrorCode =
  | "invalid_input" | "forbidden" | "not_found" | "edit_window_expired"
  | "rate_limited" | "author_not_owned" | "post_not_found"
  | SalonQuoteErrorCode;
export interface SalonWriteFailure {
  readonly ok: false;
  readonly status: 400 | 403 | 404 | 409 | 429;
  readonly code: SalonWriteErrorCode;
  readonly retryAfterSeconds: number | null;
}

export type CreateSalonPostResult =
  | { readonly ok: true; readonly postId: string; readonly postRef: string }
  | SalonWriteFailure;
export async function createSalonPost(
  client: LibsqlClient,
  params: { actor: SessionActor; rawInput: unknown; now?: Date },
): Promise<CreateSalonPostResult>;

export async function updateSalonPost(
  client: LibsqlClient,
  params: { actor: SessionActor; postId: string; rawInput: unknown; now?: Date },
): Promise<{ ok: true; postId: string } | SalonWriteFailure>;

export async function deleteSalonPost(
  client: LibsqlClient,
  params: { actor: SessionActor; postId: string; now?: Date },
): Promise<{ ok: true; mode: "soft" | "hard" } | SalonWriteFailure>;

export async function createSalonReply(
  client: LibsqlClient,
  params: {
    actor: SessionActor;
    postId: string;
    rawInput: unknown; // { contentMarkdown: string } 本地 zod：1..4000
    now?: Date;
  },
): Promise<{ ok: true; replyId: string } | SalonWriteFailure>;

export async function deleteSalonReply(
  client: LibsqlClient,
  params: { actor: SessionActor; postId: string; replyId: string; now?: Date },
): Promise<{ ok: true } | SalonWriteFailure>;
```

规则：

1. `createSalonPost`：`createSalonPostInputSchema.safeParse` → 403/400 按表；`enforceNamedAction("salon_post", actor.id)`；`authorSlug` 需 actor 认领（`loadAuthorBySlug` + `claimed_by_user_id`），否则 403 `author_not_owned`；权限 `members_only` 需 `actor.status==='active'`；正文 `sanitizeCommentHtml`；引用 `extractAndResolveSalonReferences(..., {allowMembersOnly: visibility==='members_only'})`；引文 `resolveSalonQuoteSource`；`source_work_id` / `source_ref_json` 落库；`replies_count=0`、`last_activity_at=created_at`、`id=randomUUID()`；返回 `postRef=id`。整体 `withWriteTransaction`。
2. `updateSalonPost`：仅作者本人；`deleted_at IS NULL`；`now - created_at <= 30min`（恰好 30:00 允许，30:00.001 拒绝 → 403 `edit_window_expired`）；channel 不可变；重新解析引用与引文；若改为 public 且原 `source_ref_json.targetType='book_chapter'` → 403 `reading_book_public_quote_blocked`；更新 `updated_at`。
3. `deleteSalonPost`：作者或 admin；`replies_count>0` 或实际回复数>0 → 软删（`deleted_at=now`、`is_collapsed=1`、`collapsed_reason='deleted'`、清空 `title/body_markdown/body_html/source_*`、`referenced_work_ids_json='[]'`，保留 `replies_count`），否则硬删。重复删除幂等返回 `mode:"soft"`。
4. `createSalonReply`：post 必须存在、未删除、可读（public 或 members_only 且登录）；`sanitizeCommentHtml` 后写入；事务内 `replies_count=replies_count+1`、`last_activity_at=now`、`insertSalonReplyNotification(...)`；返回 replyId。
5. `deleteSalonReply`：作者或 admin；`DELETE` 后 `replies_count=MAX(replies_count-1,0)`，`last_activity_at=MAX(post.created_at, 剩余回复 MAX(created_at))`。
6. `apps/web/src/server/auth/rate-limit.ts` 的 `ACTION_POLICIES` 新增四条（只增不改）：`salon_post {10/10m}`、`salon_post_update {30/10m}`、`salon_reply {30/10m}`、`salon_delete {20/10m}`。
7. 所有失败返回 §1.3 结构，不 throw；`429` 带 `retryAfterSeconds`。

验收（≥18 条）：THREADS 缺标题 400、NOTES 无标题通过、public 帖引用未揭面作品引文 403、members_only 帖同引文成功且匿名称谓、`@`/`[[ ]]`/`/works/` 三种引用写库、单引文写 source_work_id、双引文只留 referenced、非本人作者署名 403、11 次发帖第 11 次 429、29 分钟可编辑、31 分钟 403、他人不可编辑、admin 不可编辑但可删、软删占位、无回复硬删、回复楼层计数 +1、自回复不产生通知、他回复通知 target_url 正确、回复超 4000 拒绝、删除回复计数回退、XSS 被清洗。

### MT-P6-06 查询/投影（salon-queries）

```ts
export async function loadSalonPortalView(
  client: LibsqlClient, viewer: SessionActor | null, now?: Date,
): Promise<SalonPortalViewDto>;
export async function loadSalonNotesView(
  client: LibsqlClient, viewer: SessionActor | null,
  options: { month?: string | null; cursor?: string | null; limit?: number },
  now?: Date,
): Promise<SalonNotesViewDto>;
export async function loadSalonThreadsView(
  client: LibsqlClient, viewer: SessionActor | null,
  options: {
    smartFilter: SalonThreadsSmartFilter;
    sort: "activity" | "created";
    cursor?: string | null;
    limit?: number;
  },
  now?: Date,
): Promise<SalonThreadsViewDto>;
export async function loadSalonThreadDetailView(
  client: LibsqlClient, viewer: SessionActor | null, threadId: string,
  options?: { onlyOp?: boolean },
): Promise<SalonThreadDetailViewDto | null>;

// 游客缓存壳（不测试 Next 运行时，只保证导出存在且参数可序列化）
export async function getSalonPortalView(viewer: SessionActor | null): Promise<SalonPortalViewDto>;
export async function getSalonNotesView(month: string | null): Promise<SalonNotesViewDto>;
export async function getSalonThreadsView(
  smartFilter: SalonThreadsSmartFilter, sort: "activity" | "created",
): Promise<SalonThreadsViewDto>;
```

规则：

1. 游客 SQL 层 `visibility='public'`；登录用户 `IN('public','members_only')`；列表/门廊一律 `deleted_at IS NULL`，详情保留软删占位。
2. 门廊：`latestNotes` 取 notes 5 条、`latestThreads` 取 threads 7 条（按 pinned DESC, last_activity DESC, id ASC）；`SalonPostListItemDto` 投影：
   - `post = toPublicSalonPostDto(row, source, cards)`；members_only 行以 `{...row, visibility:"public"}` 强制投影给成员；
   - `source` 来自 `loadSalonQuoteSourcesByWorkIds`（批量一次查全部帖子）；源不可读（下架/未揭面）时把副本的 `source_work_id/source_ref_json` 置 null 再投影（成员降级不消失）；
   - `referencedWorks = await loadSalonWorkMicroCards(ids, {allowMembersOnly: viewer!=null})`；
   - `hasAnthologyBundle = parseSalonReferenceIds(...).length >= 3`；
   - `canEdit = viewer?.id === row.user_id && !deleted && now-created_at <= 30min`；`canDelete = !deleted && (owner || admin)`；
   - replies 预览取前 20 条（窗口函数楼层号），`isOriginalPoster`、`canDelete` 同理；`toPublicSalonReplyDto` 对 members_only 帖用强制 public 副本。
3. notes：`monthlyCounts` 全部月份 `YYYY-MM` 降序计数（同可见性/未删条件）；`activeMonth = 显式 month ?? 最新月份 ?? null`；items 仅该月，created_at DESC, id ASC，`limit` 默认 20 上限 50；`nextCursor` 用 base64url(`created_at|id`)，null 结束。
4. threads：`sort='activity'` 用 pinned DESC, last_activity DESC, id ASC；`'created'` 用 created_at DESC, id ASC（pinned 不参与）；`smartFilter`：`all` / `single_work`（json 数组长度 = 1）/ `anthology`（>=3）/ `free`（= 0）；cursor 为 keyset base64url，非法 cursor 当首页。
5. detail：按 id 查，游客遇 members_only → null；软删帖仍返回占位（`post.isDeleted`）；`singleWorkCard = cards.length===1 ? cards[0] : null`；`anthologyWorks = cards.length>=3 ? cards : []`；replies 全量（上限 500，窗口函数楼层），`onlyOp` 过滤 `user_id = post.user_id`。
6. 缓存壳：`getSalonPortalView(null)` 走 `"use cache"` + `cacheTag(cacheTag.salon())`、`salon:notes`、`salon:threads`；viewer 非空时直接调 loader（不进缓存）。`getSalonNotesView/getSalonThreadsView` 仅接受可序列化原始类型。
7. 禁止 N+1：列表页引文源、微匣、replies 各一次批量查询。

验收（≥20 条）：游客/成员可见性、门廊 5+7、软删占位、members_only 不泄漏标题正文、notes 月份计数/筛选/cursor 翻页、threads 四筛选/两种排序/cursor/置顶优先、详情楼层号与 OP、onlyOp、单篇微匣、>=3 合订本、下架引文降级不消失、canEdit 30 分钟边界、canDelete admin、空结果、limit 上限。

### MT-P6-07 集成（salon-integration）

- `apps/web/src/server/salon/index.ts`：显式导出上述模块公共 API（避免 `export *` 重名；名称冲突时用具名 alias 并注明）。
- `tests/flash-p6-salon-integration.test.ts` 端到端：seed 作者/作品/章节 → `createSalonPost`（引用 2 作品 + 1 引文）→ 门廊/notes/threads/详情查询 → 断言 5+7、微匣计数、>=>3 时 `shouldOfferSalonAnthology` → `createSalonReply` 产生通知 → `takeDownWork` 后游客全表面消失、成员降级 → 8 休眠表仍 0 行。
- 修复跨模块类型/导出不一致（仅限 `salon/index.ts` 与自己的测试；其他文件问题上报 captain）。

### MT-P6-08 独立红队（salon-redteam）

只写 `tests/flash-p6-salon-redteam.test.ts`（≥20 条），覆盖：未登录读 members_only 各入口 0 泄漏（列表/详情/backlinks/搜索辅助不动）；未揭面组合穷举；book_chapter 五道闸（public/未报名/超进度/taken_down/合法）；`/lab` 无 DB；D73 8 表零写入；`salon_replies` 无第二层列；30 分钟边界；限流第 11 次；XSS（script/iframe/onerror/javascript:）清洗；`%%黑幕%%` 保留；软删占位不泄标题；回复并发计数与楼层唯一；分页 cursor 伪造；空/超长输入；`referenced_work_ids_json` 上限 30；缓存 tag 集合断言（源码静态断言 cacheTag 调用存在）。

### MT-P6-09 门禁（gate-verifier）

按顺序 `pnpm format:check` → `pnpm lint` → `pnpm typecheck` → `pnpm test` → `pnpm db:fk-check` → `pnpm build`；失败只修 P6 文件与必要格式，禁止改契约/Schema/规格。最终把证据写入 `docs/handoff/state-core.md`（新增 P6 小节：新增测试数、休眠断言、build 结果）。测试总数必须 ≥ 基线 + 80。

### MT-P6-10 审查（code-reviewer，只读）

对照 08 规格与 `DS41FLASH-EXECUTION-SPEC` §【P6】逐条核验：5+7 门廊、月度刻度、智能筛选、楼层、30 分钟、软删、单层、D22、未揭面/共读门禁、/lab 静态、合订本四入口、缓存 tag、限流、no-store；输出 findings（file:line、severity、requiredFix）；不得改文件。

### MT-P6-11 契约审计（contracts-auditor，只读）

`git status` 证明冻结路径零改动；DTO 构造仅用 contracts 导出；无 `as any`/`@ts-ignore`；无 `lucide-react`、`768px`、`md:`；无 `/lab/*`、`/api/media/lore` 路由；无 `lore.*` 注册；`sourceWorkId`/`referencedWorkIdsJson` 语义与 DTO 一致；cacheTag 注册表对齐。输出 findings。

## 4. 完成定义（Definition of Done）

- 新增测试 ≥80 条，全部通过；8 张休眠表零写入断言存在且通过。
- `pnpm verify` 与 `pnpm build` 全绿（gate-verifier 证据）。
- code-reviewer / contracts-auditor 两方独立结论为 PASS 或 findings 已修复。
- captain 覆写 `docs/handoff/relay-flash-to-sol.md` 并提交（子代理不提交）。

---

## 附：基线与并发写入提示（队长 01:50 记录）

- 基线快照已提交：`a44e3ce chore(core): checkpoint verified P5 tail before P6`（提交时 format/lint/typecheck 干净，`flash-p3-*` + `flash-csp-nonce` 55 条重跑全过）。P6 的 diff 应只含 `apps/web/src/server/salon/**`、`apps/web/src/server/queries/salon.ts`、`apps/web/src/server/lab.ts`（或同层等价路径）、`tests/flash-p6-*`，以及对 `rate-limit` / `notifications` 等共享文件的必要增量。
- 观察到工作区存在**外部并发写入**：`tools/legacy-migration/**` 与 `tests/flash-p3-*` 在 01:38–01:48 之间被未知进程/会话多次改写（含语义回退，如移除 `buildBundle({ overridesPath })`）。队长已把可复现的绿色状态钉进 `a44e3ce`。
- 因此 §MT-P6-09 门禁守则：若最终 `pnpm verify` 仅因上述 legacy 路径失败，先用 `git checkout a44e3ce -- tools/legacy-migration tests/flash-p3-*.test.ts tests/next-phase0-csp.test.ts docs/handoff/state-core.md` 恢复钉死基线再重跑；**严禁**为 legacy 失败去改 P6 salon 代码或删除 P6 测试。若 P6 自身失败，正常修复。
- 新文件生产后立刻落盘测试，避免外部会话/工具与我们的未跟踪文件发生“同名不同内容”冲突；提交时只 `git add` 本任务清单内的路径。

## 修订：门禁守则已被替代（队长 03:05）

- 上述 `git checkout a44e3ce -- tools/legacy-migration ...` 门禁守则**作废**：它曾把并发会话（`session-cdd4df4e`，同 cwd 的数据库/迁移整理会话）的在写文件恢复到旧快照，制造了来回覆盖。
- 现行口径：**共享工作树里禁止用 `git checkout <rev> -- <他人路径>` 做“恢复”**。外部路径正在被他人撰写时，只等待其 checkpoint 提交（本次为 `92468b2` merge main → feat/core、`ca61809 fix(migration): preserve short reviews and filter vote noise`），不修改、不还原、不纳入我方提交。
- 我方提交只 `git add` 本任务清单内的路径；提交前以 `git status` 白名单核对，外部脏文件（`(editorial)/home|wander`、`(prologue)/page.tsx` 的 `export const instant = false;`，`server/seo/feed.ts` + `tests/flash-p3-feed.test.ts` 的 notes 锚点修复）一律不碰。

## 执行记录（队长 03:05 收束）

- 状态：MT-P6-01…09 全部完成并上交；P6 套件 **17 文件 / 417 用例全绿**。
- t8 终审（code-reviewer，attempt `32ceb3df…`）：`needs_revision`，findings 处置：
  - **F1 high（不可在 core 修）**：`/salon`、`/salon/notes`、`/salon/threads`、`/salon/threads/[id]`、`/lab` 页面在 core 与 ui HEAD `5df29b1` 均不存在 → 08 §3.1–3.4 页面级验收无落点。**移交 UI worktree**：只消费 `apps/web/src/server/salon/index.ts` 桶导出；viewer 分支接 `withPrivateNoStore`；`/lab` 纯静态 no-store。UI 落地后重跑双门禁并重开 t8。
  - **F2 medium（已修）**：`write.ts` 原只校验“认领”，现为 `requireReferencedOwnedAuthor`——`authorSlug` 必须被本帖引用（`referenced_work_ids` 任一）或摘句源（`source_work_id`）署名，否则 403 `author_not_owned`；新增回归「认领的笔名未被本帖引用任何作品 → 403 且不落库」。
  - **F3 low（已修）**：`salon/anthology.ts` 读路径复用 `SALON_REFERENCE_MAX = 30`（删除本地 200 cap）；历史超长 JSON 只取前 30，`skippedSlugs` 不掺入被截断项（新增对应用例）。
  - **F4 low（已修）**：`queries/salon.ts` `getSalonNotesView` 在进 `'use cache'` 键前用 `MONTH_PATTERN` 归一化（非法 month → null），杜绝无限缓存键。
- 双门禁证据：`pnpm verify` exit 0（format/lint/typecheck 全过；Vitest **87 文件，1936 passed / 23 skipped**；`db:fk-check` 50 表 / FTS5 ok / 0 FK 违规）；`pnpm build` 见下。
- 已知非 P6 噪声：`tests/p1-v6-rework.test.ts` 在并行满载下偶发 5s 超时（单跑 9/9 稳定，判定为 load flake）；`tests/flash-p3-migration-bundle.test.ts:276 TS2379` 为外部会话遗留既有问题，已随其 checkpoint 消退。
- 提交与 relay 见 `docs/handoff/relay-flash-to-sol.md`（本轮覆写）。
