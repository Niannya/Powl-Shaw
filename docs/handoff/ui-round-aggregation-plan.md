# UI 侧轮次聚合改造方案（方案 B 施工底稿）

> 状态：待实施（依赖方案 A 完成数据回退后仍必须执行）
> 工作面：`../powlshaw-ui`（分支 `feat/ui`）为主，读取端改动需与 `../powlshaw-core`（`feat/core`）**同批合入**
> 取证基线：`feat/core@dd286c1（取证当日 HEAD）`、`feat/ui@d5ccd9f`；本地库 `E:/Tzimtzum/powlshaw/.shared-local-data/final-v2/powlshaw-final.db`（132,747,264 B，mtime 2026-12-09 17:11）
> 取证方式：`git grep -n` / `read` 现场核对行号；库内计数用 `@libsql/client` 只读查询。下文所有行号均为当日实测，不得沿用任务单里的旧行号。

## 0. 一句话结论

t24（`cfbf7eb fix(migration): replay event round hierarchy and long-review buckets`）把历史赛事拆成「父活动 + 38 个轮次子活动」后，**读取端仍把 `events` 一行当作一个届次**：所有以单个 `event_id` 为过滤键的查询、所有把 `events` 行直接渲染成届次条目的组件，全部失准。方案 B 就是在读取端引入「届次闭包（edition closure）」概念，让路由解析、聚合查询、计数、检索 facet、页面渲染、测试六组同批改造。

## 1. 现状与缺陷（逐条现场证据）

### 1.0 数据事实（只读查库，2026-12-09）

- `events` 共 74 行 = 父活动 36（`parent_event_id IS NULL`）+ 子活动 38（`parent_event_id` 非空），与迁移报告 `docs/handoff/migration-p3-final-report.md:41-42` 的 74 一致。
- `powlshaw_main` 分类为第 1–10 届，每届 = 1 个父活动（`round_code = 'main'`）+ N 个轮次子活动（`round_code` 取 `第1轮` / `第2轮` / `半决赛` / `决赛` / `预赛` / `终极对决` 等）。
- 第 1 届共 8 个事件：`legacy-1`（`main`，父）+ `legacy-1-bef3b274`（决赛）+ `legacy-1-8dcaedf4`（半决赛）+ `legacy-1-1`…`legacy-1-4` + `legacy-1-ce0ea215`（终极对决）。
- 第 1 届去重作品 **56** 篇 / `event_submissions` 60 行；评议 54 条**全部**挂在子活动，父活动 `legacy-1` 评议 0、投稿 0。
- 子活动复用父活动轨道 slug：`legacy-1` 与其 7 个子活动的 `event_tracks.slug` 均为 `legacy-1-fantasy` / `legacy-1-scifi`。

### 缺陷 1：`/powlshaw/1` 只落到单个子活动（或空白父活动）

- `apps/web/src/app/(editorial)/_lib/events-data.ts:258`：`targetEntry = catalog.find((row) => row.editionNumber === edNum);` —— 同届多行只取首个。
- 同文件 `:121`：`ORDER BY edition_number DESC, sort_order DESC, created_at DESC`，同届父/子混在一起排序。
- 同文件 `:117`：`SELECT id, slug, title, category, edition_number, round_code, status, cover_numeral, created_at, sort_order FROM events WHERE category = ?` —— **未取 `parent_event_id`**，目录条目类型（`:25` 只定义 `roundCode` 等字段）也无父子区分。
- 路由入口 `apps/web/src/app/(editorial)/powlshaw/[edition]/page.tsx:33` → `loadEventVolumePageBundle({ category: "powlshaw_main", targetParam: edition })`。

实测后果：第 1 届 8 行事件里，命中父活动得到 0 篇；命中子活动（如 `legacy-1-1`，15 行投稿）丢掉其余 7 个轮次。无论命中哪一个，页面都不可能显示该届 56 篇。

### 缺陷 2：`/reviews/legacy-1` 为空

- `apps/web/src/app/(editorial)/reviews/_data.ts:131-137`：`SELECT id, status, review_deadline_at, blind_release_mode, capabilities_config_json FROM events WHERE slug = ? LIMIT 1` → 得到单个 `eventId`。
- 同文件 `:143-148`：`SELECT id, slug, track_variant FROM event_tracks WHERE event_id = ? AND slug = ? LIMIT 1`；查不到直接 `return { groups: [], totalWorks: 0, hasMore: false }`。
- 同文件 `:152-162`：作品集 `WHERE es.event_id = ? AND es.track_id = ?`。
- 同文件 `:242`：评议 `WHERE r.event_id = ? AND r.track_id = ? AND r.deleted_at IS NULL`。
- 第二条同构读取路径：`apps/web/src/server/reviews/queries.ts:195`：`WHERE r.event_id = ? AND r.deleted_at IS NULL`。

实测后果：`legacy-1` 评议 0 条、投稿 0 行，而第 1 届 54 条评议分散在 7 个子活动 → 页面必空。

### 缺陷 3：届次计数只算直属投稿

- `apps/web/src/server/events/state.ts:120-125`：`countSubmissions` 的 SQL 为 `SELECT COUNT(*) AS n FROM event_submissions WHERE event_id = ? AND advancement_status <> 'withdrawn'`；调用点 `:257`。
- `apps/web/src/server/events/queries.ts:62-96`：`loadEventCountsById` 的 `scope` 是单事件集合（`:74` `JOIN scope s ON s.id = es.event_id`、`:84` 评议同理、`:94-96` 汇总输出）。

实测（同一届「父活动直挂」vs「仅子活动」行数）：ed1 60/60、ed2 82/34、ed3 61/61、ed4 70/68、ed5 55/35、ed6 36/36、ed7 41/33、ed8 21/21、ed9 31/30、ed10 23/23。

两个推论必须写进实现：① 只改 SQL 为「父子相加」会**重复计数**（同一作品同时挂在父与子两层，第 1 届 60 行只对应 56 篇）；② 正确口径是届次闭包内 `COUNT(DISTINCT es.work_id)`。

### 缺陷 4：届次轮播出现重复编号

- `apps/web/src/app/(editorial)/_lib/events-data.ts:70-91`：`buildCategoryWheelItems` 对 `powlshaw_main` 全量 `rows` 排序映射，**未过滤 `parent_event_id`**。
- 同文件 `:82`：`const editionNum = row.editionNumber ?? sorted.length - idx;`；`:87`：`href: \`/powlshaw/${editionNum}\``。

实测后果：main 分类 48 行（10 父 + 38 子）→ 编号 01–10 各重复 4–5 次，且多条 `href` 相同；`id` 用 slug 保持唯一，但可见 label 与跳转目标重复，用户看到的「届次」数量被放大近 5 倍。

### 缺陷 5：分区标题渲染出字面量 `main`

- `apps/web/src/server/events/queries.ts:267`：`const roundCode = eventRow.round_code;`
- 同文件 `:277`：`const key = \`${trackSlug}:${roundCode ?? ""}\`;`（分区键含轮次）
- 同文件 `:281-285`：`header: { sectionKey: key, roundCode, title: String(row["track_name"]), trackVariant }`
- `apps/web/src/components/events/EventVolumeClient.tsx:329-333`：`{section.roundCode ? (<span className="... font-mono ...">{section.roundCode}</span>) : null}` 直接输出。
- 同文件 `:212-216`：页头以同一手法渲染 `event.roundCode`。
- 同文件 `:315` 注释：`{/* Continuous Single-Page Anthology Stream (ZERO round tabs; Phase B icon-free pure typography) */}` —— 设计上不允许靠「轮次页签」遮掉问题，聚合必须在数据层完成。
- `apps/web/src/server/events/queries.ts:130`：`displayCode` 亦拼接 ` · ${row.round_code}`。

实测后果：父活动 `round_code = 'main'`（`legacy-1`），中文界面因此出现英文哨兵值 `main`；子活动则显示 `第1轮` 等。`CTO` 要求 UI 不得依赖 `round_code = 'main'` 作为判据（见 §3）。

### 缺陷 6（衍生）：检索 facet / 首页 / 作者页把作品归到轮次子活动

- `apps/web/src/server/queries/search-directory.ts:333-352`：`ROW_NUMBER() OVER (PARTITION BY es.work_id ORDER BY e.created_at DESC, e.id DESC)` + `WHERE row_number = 1` —— 子活动 `created_at` 更晚，必中子活动。
- 同文件 `:393` `roundCode: readNullableString(record, "round_code")`、`:395` `reviewsHref: /reviews/${event.eventSlug}` → 检索结果点进的是轮次评议页。
- 同构读取点：`apps/web/src/server/queries/home.ts:231-261`、`apps/web/src/server/auth/author-profile.ts:311-340`、`apps/web/src/server/works/adjacent.ts:161-166`。
- 检索主查询：`apps/web/src/server/queries/search.ts:505-506`（`JOIN events e ON e.id = r.event_id`）。
- 评议索引：`apps/web/src/server/events/queries.ts:138-158`，每个有评议的事件各出一行（`:140` 全表排序、`:147-148` 跳过 0 评议、`:158` `href: /reviews/${row.slug}`）→ 38 个子活动在 `/reviews` 索引里各自成一个「届次」。

## 2. 改造清单（六组）

每组格式：**位置（文件:行号）→ 现状 → 改法要点 → 影响面**。实现时逐行勾销，不得跳项。

### 2.1 路由解析

| 位置 | 现状 | 改法要点 | 影响面 |
| --- | --- | --- | --- |
| `apps/web/src/app/(editorial)/_lib/events-data.ts:117` + `:121` + `:25` | catalog SELECT 未取 `parent_event_id`，同届父/子混排 | SELECT 增列 `parent_event_id`；目录条目类型加 `parentEventId: string \| null`；排序时父优先 | `/powlshaw`、`/events`、轮播全部消费方 |
| `events-data.ts:256-262` | `catalog.find((row) => row.editionNumber === edNum)` 取排序首个 | 改为 `filter(r => r.editionNumber === edNum && r.parentEventId === null)`；未命中时回退该届首行并标记降级 | `/powlshaw/[edition]` 语义变为「届次」 |
| `events-data.ts:260` | slug 直配到单个事件 | 命中子活动时回溯父（`SELECT parent_event_id FROM events WHERE slug = ?`），页面仍可渲染但必须带父链接 | 子活动深链不 404、不进孤儿 |
| `apps/web/src/server/events/queries.ts:227`（`loadEventRowBySlug`） | slug → 单事件行 | 新增 `resolveEditionClosure(eventRow)`：父 → [父 + 全部子]；子 → [父 + 全部子] 并标 `focusRound` | 聚合查询的统一入参 |
| `apps/web/src/app/(editorial)/powlshaw/[edition]/page.tsx:33`、`reviews/[eventSlug]/page.tsx:8` | 直接把原始参数交给 loader | 页面不改业务判断，语义全部下沉到 loader；`generateMetadata` 也走同一解析（否则标题与正文不一致） | 两个页面的 SEO/标题 |

### 2.2 聚合查询

| 位置 | 现状 | 改法要点 | 影响面 |
| --- | --- | --- | --- |
| `apps/web/src/server/events/queries.ts:232-243` | `WHERE es.event_id = ?` 只查单事件 | 改为 `WHERE es.event_id IN (闭包)`，并按 `w.id` 去重（同一作品跨轮次只出现一次，取最早轮次为主归属、其余作轮次徽标） | 届次页作品条目数 |
| `queries.ts:267` / `:277` / `:281-285` | 分区 key 含 `roundCode`，每轮次独立成区 | 分区键只保留 `trackSlug`；`roundCode` 降为条目级元数据；分区排序按 `event_tracks.sort_order` | 分区个数与标题 |
| `queries.ts:300-305` | `eventBadge` 携带单事件字段 | 父 slug + 届次号；子活动页额外带 `focusRound` | 页面徽标与跳转 |
| `apps/web/src/app/(editorial)/reviews/_data.ts:131-137` | `WHERE slug = ?` 得单 eventId | 解析出闭包 `editionEventIds[]`，后续全部使用该数组 | `/reviews/[eventSlug]` 全链路 |
| `reviews/_data.ts:143-148` | track 查询限单事件，查不到直接返回空 | `WHERE event_id IN (闭包) AND slug = ?`（父子共用轨道 slug，实测 `legacy-1-fantasy` / `legacy-1-scifi`） | 轨道解析不再空 |
| `reviews/_data.ts:152-162` | 作品集 `WHERE es.event_id = ?` | 改为 `IN (闭包)` 并按 `work_id` 去重 | 评议页作品数 |
| `reviews/_data.ts:242` | 评议 `WHERE r.event_id = ?` | 改为 `IN (闭包)` | 评议卡片数量 |
| `apps/web/src/server/reviews/queries.ts:195` / `:231` / `:266` / `:286` / `:354` | 五处同构 `WHERE r.event_id = ?` | 统一改走闭包；抽公共 `buildEventClosureSql()`，禁止各处手写 | 评议详情/统计/审核台 |
| `apps/web/src/server/works/backlinks.ts:104` | `WHERE r.event_id = ?` | 闭包 | 作品页「相关评议」 |

### 2.3 计数统计

| 位置 | 现状 | 改法要点 | 影响面 |
| --- | --- | --- | --- |
| `apps/web/src/server/events/state.ts:120-125` | `SELECT COUNT(*) ... WHERE event_id = ?` | 改为闭包内 `COUNT(DISTINCT es.work_id)`；`advancement_status <> 'withdrawn'` 保留 | 活动状态与后台展示 |
| `state.ts:257` | 调用点传单 id | 传闭包判定结果（父 → 自身+子；子 → 父+全体） | 同上 |
| `apps/web/src/server/events/queries.ts:62-96` | `scope` 为单事件集合 | `scope` 改为届次闭包；works 与 reviews 均 `COUNT(DISTINCT ...)` | 轮播、索引、届次页计数 |
| 新增（建议 `queries.ts` 导出 `getEditionAggregateCounts`） | 不存在 | 单一口径：作品=闭包内去重 work_id，评议=闭包内 reviews 行，投稿=去重 event_submissions.work_id | 避免多处各算一套数 |

### 2.4 检索 facet

| 位置 | 现状 | 改法要点 | 影响面 |
| --- | --- | --- | --- |
| `apps/web/src/server/queries/search-directory.ts:333-352` | `ROW_NUMBER() ... ORDER BY e.created_at DESC, e.id DESC` + `WHERE row_number = 1` 必中子活动 | 改为优先父：`ORDER BY (e.parent_event_id IS NULL) DESC, e.created_at DESC`；或先聚合到父 | 检索结果的事件徽标 |
| `search-directory.ts:386-395` | `eventBadge` 用子 slug，`reviewsHref` 指向子评议页 | 改为父 slug；`roundCode` 作为次级标签保留在徽标内 | 检索结果点击落点 |
| `apps/web/src/server/queries/search.ts:505-506` | `JOIN events e ON e.id = r.event_id` | 闭包或父事件 | 检索评议命中 |
| `apps/web/src/server/queries/home.ts:231-261`、`apps/web/src/server/auth/author-profile.ts:311-340`、`apps/web/src/server/works/adjacent.ts:161-166` | 三处同构单事件 facet | 同改，复用 `getEditionAggregateCounts` 口径 | 首页、作者页、邻篇导航 |

### 2.5 页面渲染

| 位置 | 现状 | 改法要点 | 影响面 |
| --- | --- | --- | --- |
| `apps/web/src/components/events/EventVolumeClient.tsx:212-216` | 无条件渲染 `event.roundCode` | 父活动不渲染轮次；子活动渲染「第N届 · 第1轮」；`roundCode === 'main'` 一律不渲染 | 页头徽标 |
| `EventVolumeClient.tsx:329-333` | 无条件渲染 `section.roundCode` | 分区标题只显示 track 名（如「奇幻」）；轮次改为条目徽标或子活动归属标签 | 分区标题不再出 `main` |
| `EventVolumeClient.tsx:320-323` | `sections.map` 的 key 含 `sectionKey`（track+round） | key 改 `trackSlug` | React 复用与动画一致性 |
| `apps/web/src/server/events/queries.ts:128-131` | `displayCode` 拼接 ` · ${row.round_code}` | `main` 时跳过；子活动拼「· 第1轮」 | 评议索引、卡片标题 |
| `queries.ts:138-158` | 每个有评议的事件各出一行 | 只列父活动，子活动归并到父的计数 | `/reviews` 索引不再出现 38 个「届次」 |
| `events-data.ts:70-91` | 轮播对 main 分类全量映射 | 只取 `parentEventId === null` 的行 | 轮播编号唯一（10 条 01–10） |
| `EventVolumeClient.tsx`（新增区块） | 无轮次入口 | 届次页底部加「轮次目录」：子活动直达链接（`/powlshaw/legacy-1-1`），带各自作品数 | 子活动可直达（验收 6） |

### 2.6 测试

| 位置/新增 | 内容 |
| --- | --- |
| 新增 `tests/flash-p4-round-aggregation.test.ts`（core 侧） | 闭包解析纯函数：父 slug 与任一子 slug 返回同一集合；`COUNT(DISTINCT work_id)` 口径；`main` 不渲染 |
| 新增 `tests/flash-p4-round-aggregation-ui.test.ts`（ui 侧） | 轮播 label 唯一、section 标题不含 `main`、子活动直达链接数量 = 该届子活动数 |
| 改造现有 `/reviews` 相关测试 | 断言索引只列父活动 |
| 门禁 | `pnpm verify` 且 `pnpm build`（AGENTS.md §4），两棵 worktree 各自跑 |

## 3. 契约约定（core 承诺 / UI 禁止）

**core 只承诺三条**：

1. **父活动**：`events.parent_event_id IS NULL`（`packages/contracts/src/entities/events.ts:13`）；父活动的 `round_code` 可以为 `'main'`，但** `'main'` 不是契约的一部分**。
2. **子活动**：`round_code` 非空且 `parent_event_id` 指向父（`entities/events.ts:18`）。
3. **子活动复用父活动轨道 slug**：实测 `legacy-1` 与全部 7 个子活动的 `event_tracks.slug` 均为 `legacy-1-fantasy` / `legacy-1-scifi`。

**UI 禁止事项**：

- 禁止以 `round_code === 'main'` 判定父活动（父活动也可能被运维改成其他值）；只认 `parent_event_id IS NULL`。
- 禁止把 `events` 行数当届次数；禁止用 `created_at DESC` 取「最新事件」代表届次。
- 禁止从 slug 解析轮次（实测子 slug 混用 `legacy-1-1` 与 `legacy-1-bef3b274` 两种形态）。
- 禁止直接渲染 `round_code` 原文到中文界面（`main` 已现场出镜）。

**缓存**：`CACHE_TAGS.event(slug)` 以父 slug 为准（`reviews/[eventSlug]/page.tsx:22`）；闭包内任一子活动变更必须同时失效父 tag。

## 4. 验收场景（7 条，可观察）

| # | 场景 | 期望（实测基准） | 取证方式 |
| --- | --- | --- | --- |
| 1 | 访问 `/powlshaw/1` | 显示第 1 届全部 **56** 篇（按 `work_id` 去重，当前 60 行投稿） | 页面条目数 = DB `count(DISTINCT es.work_id)` |
| 2 | 访问 `/reviews/legacy-1` | 非空，含第 1 届全部 **54** 条评议（18/10/8/11/7 分属决赛与第1–4轮） | 卡片总数与 DB 聚合相等 |
| 3 | 届次轮播 | 只出现 10 个编号（01–10），无重复 | DOM 里 label 集合大小 = 10 |
| 4 | 分区标题 | 显示「奇幻」「科幻」或「第1轮/决赛」语义，**不出现 `main`** | 页面文本 grep `main` = 0 |
| 5 | 总计数 | 作品 695 / 投稿 746 / 评议 3538 / 事件 74，与 `docs/handoff/migration-p3-final-report.md:41-42` 一致 | 库内聚合对比 |
| 6 | 子活动直达 | `/powlshaw/legacy-1-1` 可访问，显示该轮次全部作品（当前 15 行投稿），且父页计数不重复 | 子页 + 父页计数不叠加 |
| 7 | 检索 facet | 搜到任意第 1 届作品，事件徽标指向 `legacy-1` 而非 `legacy-1-bef3b274`，评议链接落 `/reviews/legacy-1` | 检索结果 DOM |

> 验收前先确认方案 A 已执行：若数据回退为单层届次事件，场景 1–7 仍应全部成立（分回退后的 mock 数据跑）。本方案不得因回退而废弃。

## 5. 风险

| # | 风险 | 说明与处置 |
| --- | --- | --- |
| R1 | **跨两棵 worktree 必须同批合入（红线）** | 事件聚合 SQL 在 `../powlshaw-core`，读取/渲染在 `../powlshaw-ui`；任一侧单合均半残：core 先合而 UI 未改 → 仍丢内容；UI 先合而 core 未提供闭包/新字段 → 类型错误或构建失败。合并前两树各跑 `pnpm verify && pnpm build`。 |
| R2 | **漏改任一读取点会静默丢内容** | 已实测读取点 12 处（§2.2/§2.4/§6）。建议加 grep 门禁：`r.event_id = ?` 与 `es.event_id = ?` 的每次出现必须在白名单或已改闭包，否则 CI 失败。 |
| R3 | 去重口径不一致 | `COUNT(*)` 与 `COUNT(DISTINCT work_id)` 差 4（第 1 届 60 vs 56）。所有计数必须显式声明口径，禁止父子相加。 |
| R4 | 方案 A 回退后不等于本方案失效 | core 契约保留 `parent_event_id` / `round_code`（`entities/events.ts:13,18`），后续新赛事仍可开轮次；读取端必须已经能处理。 |
| R5 | 缓存与 `use cache` 陈旧 | 聚合结果需挂父 tag；子活动写入时同时失效父 tag，否则改动后页面仍是旧计数。 |
| R6 | 盲审防剧透 | 聚合不得让盲审期评委看到其他轮次未揭面作品；`reviews/_data.ts:166-175` 的 blind 排序必须保留。 |
| R7 | 性能 | 当前规模（单届 ≤ 8 事件、全库 746 投稿）无压力；`IN (子查询)` 需 `events(parent_event_id)` 索引。 |

## 6. 附：读取点清单（grep 实测，逐条勾销）

- [ ] `apps/web/src/server/events/queries.ts:74`、`:84`、`:94-96`（计数 scope）
- [ ] `apps/web/src/server/events/queries.ts:232-243`（届次页投稿）
- [ ] `apps/web/src/server/events/queries.ts:267`、`:277`、`:281-285`、`:300-305`（分区键/徽标）
- [ ] `apps/web/src/server/events/queries.ts:130`（displayCode）
- [ ] `apps/web/src/server/events/queries.ts:138-158`（评议索引）
- [ ] `apps/web/src/server/events/state.ts:125`、`:257`（countSubmissions）
- [ ] `apps/web/src/app/(editorial)/reviews/_data.ts:131-137`、`:143-148`、`:152-162`、`:242`
- [ ] `apps/web/src/server/reviews/queries.ts:195`、`:231`、`:266`、`:286`、`:354`
- [ ] `apps/web/src/server/works/backlinks.ts:104`
- [ ] `apps/web/src/server/queries/search-directory.ts:333-352`、`:386-395`
- [ ] `apps/web/src/server/queries/search.ts:505-506`
- [ ] `apps/web/src/server/queries/home.ts:231-261`
- [ ] `apps/web/src/server/auth/author-profile.ts:311-340`
- [ ] `apps/web/src/server/works/adjacent.ts:161-166`
- [ ] `apps/web/src/app/(editorial)/_lib/events-data.ts:70-91`、`:117-121`、`:256-262`
- [ ] `apps/web/src/components/events/EventVolumeClient.tsx:212-216`、`:320-323`、`:329-333`
