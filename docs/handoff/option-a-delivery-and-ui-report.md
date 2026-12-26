# 方案 A 落地后的 UI 工作面报告

> 生成时间：2026-12-09 19:36 ｜ 仓库：`E:/Tzimtzum/powlshaw-core` ｜ HEAD：`68647cf`（det 基线 `af74fb7`；分支 `feat/core`）
> 数据源：`E:/Tzimtzum/powlshaw/.shared-local-data/optiona2-final/powlshaw-final.db`（130,531,328 B）+ 同目录 `verify.json`（3,722 B）
> 本报告只记录事实与改法，不改动任何源码；UI 写权属于 `../powlshaw-ui` 工作树。

---

## 1. 方案 A 交付摘要

### 1.1 三个提交

| 提交 | 标题 | 变更面（`git show --stat` 实测） |
| --- | --- | --- |
| `61f705e` | `revert(migration): collapse round children into edition events (option A)` | `tools/legacy-migration/src/bundle.ts` 66 行变更、`apps/web/scripts/verify-migration.ts` 77 行变更（16+/61−）、`apps/web/scripts/import-bundle.ts` 2 行变更、`tests/flash-p3-migration-bundle.test.ts` 13 行变更（期望 11→10） |
| `23b7442` | `fix(migration): finish option A fold without silent data loss` | `bundle.ts` 69 行变更、`docs/handoff/migration-p3-final-report.md` 52 行变更 |
| `af74fb7` | `fix(migration): keep round submissions with most reviews` | `bundle.ts` 49 行变更 |

> 说明：`61f705e` 与 `af74fb7` 的 bundle 改动是同一规则的前后两版；最终生效规则见 §1.4。

### 1.2 真实链路与数据形状

链路目录（`E:/Tzimtzum/powlshaw/.shared-local-data/`）：

- `migration-bundle-optiona2`（19:08，`manifest.json` 26,054,462 B + `html/` + `media/`）——方案 A 导入源；
- `optiona2-final`（19:09，`powlshaw-final.db` 130,531,328 B、`verify.json` 19:21）——导入完成后的可查询库；
- `optiona-final`（18:44，113,225,728 B）——中间产物，不作为本轮结论依据。
- 未触碰 `final-v3` / `t33`。

入库计数（直接 SQL，库内实测）：

| 表 | 行数 | 说明 |
| --- | --- | --- |
| `events` | 36 | `parent_event_id` 全 NULL、`round_code` 全 NULL、子事件 0 |
| `event_submissions` | 690 | 注意：库内**没有** `submissions` 表，真实表名是 `event_submissions` |
| `works` | 682 | 与 `event_submissions` 的 690 差 8 行：同一届内 8 部作品各投了 2 个活动（ed4 6、ed5 1、ed7 1），**非跨届** |
| `reviews` | 3538 | `event_id` 全非空；其中 `submission_id` 为空 849 条（24.0%），有值 2689 条 |

`MANIFEST` 声明值：`{events: 36, submissions: 690, reviews: 3538, works: 682, roundChildren: 0}`——与库内实测一致。

### 1.3 验证

- `verify-migration --json`（`optiona2-final/verify.json`）：**`ok: true`，22/22 项为 true**。关键三项原文：
  - `event_round_mapping`：「36 single-layer edition events (round_code / parent_event_id all NULL)」；
  - `manifest_rows_present`：「all manifest rows landed (redirects:0)」；
  - `review_submission_event_mapping_consistent`：「3538 review rows map to the same event/track/submission as their manifest rows」。
  其余覆盖：`works_published_invariants`(682)、`reviews_free_alias_invariants`(3538)、`media_registered_and_stored`(77)、`search_index_complete`(682/682)、`search_projection_canonical`(4220)、`dormant_tables_untouched`(8 表全 0) 等。
- 全仓门禁（captain 于 HEAD=`af74fb7` 实测）：`pnpm verify`（`R3B_HTTP_E2E=1`）= 106 files / **2094 passed / 23 skipped**；`db:fk-check` = 50 tables / 0 FK / integrity ok；`pnpm build` 通过。

### 1.4 折叠机制的技术发现（本次最大风险点）

折叠不是「删子事件」这么简单：38 个子活动的投稿并回父事件后，会出现 **52 个 `(eventId, workId)` 重复组**——唯一索引 `uniq_event_submission(event_id, work_id)` 定义在 `packages/db/src/schema/events.ts:167`。若按 `sortOrder` 保首行，**49 组会保留错行（147 条 review 全部挂在另一行上）**，导致 reviews 导入在第一条就整批中止（实测出现过 `reviews 0/3538`、verify 18/22）。

最终规则（`bundle.ts` 现行实现）：**保留 review 数最多的 submission，平局取 sortOrder 最小者；不改 `review.submissionId`**。约束面已核验：`uniq_reviews_submission_judge` 重复对 0；`uniq_reviews_submission_vote` 因 `reviewer_user_id` / `pass_vote` 全 NULL 不生效；`trackId` 冲突仅 1 组且该组 0 review。

> 该规则解释了 §3.4 的现象：折叠后评议仍留在各自 `reviews.event_id` 上，按 event 取数会看到「主活动少、子活动多」的分布，只有按 `edition_number` 聚合才是稳定口径。

---

## 2. A 之后自动消失 / 仍存在的 UI 缺陷

> 逐条对照 `docs/handoff/ui-round-aggregation-plan.md` §1 的六条症状。判定为「数据结构层消失」的项，**仍需 UI worktree 用真实页面实测确认**，本报告不代替界面验证。

| # | 症状（t3 §1） | 根因 | A 之后状态 |
| --- | --- | --- | --- |
| 1 | `/powlshaw/1` 落到只有 1 篇作品的子活动 | 届次解析取 catalog 首行，而首行是 `sort_order DESC` 最大的子事件 | **部分消失**：第 1、10 届是单事件（ed1 56 篇、ed10 23 篇），自动恢复；第 2–9 届仍是多事件（ed2 4 条、ed4/ed5 各 6 条），当前规则会取到 `sort_order` 最大的子活动——`/powlshaw/2` 会落到 `legacy-2-writing-lab`（**0 作品**），**仍存在且更严重** |
| 2 | `/reviews/legacy-1` 为空 | `reviews.event_id` 指向子事件，按单 event 查不到 | **消失（待实测）**：`legacy-1` 单事件且 `reviews.event_id = legacy-1` 计 54 条；但 `/reviews/<子活动 slug>` 仍只显示该活动自身评议（设计上如此） |
| 3 | 届次计数只算直属投稿 | `countSubmissions` 按单 event 过滤 | **仍存在**：多事件届次需按 `edition_number` 聚合，见 `apps/web/src/server/events/state.ts:120`（调用点 `:257`） |
| 4 | 轮播出现重复编号 | wheel 条目逐 catalog 行生成，同届多行各占一项 | **仍存在**：`events-data.ts:246` 调用 `buildCategoryWheelItems(catalog, …)`，函数体 `:77-96` 逐行 `map` 并逐行取 `row.editionNumber`（`:81-82`） |
| 5 | 分区标题渲染字面量 `main` | `round_code` 参与分区 key 与标题拼接 | **数据层消失**：`round_code` 全 NULL，`queries.ts:130` 走空串分支；但 `queries.ts:277` 的 key 仍拼 `${trackSlug}:${roundCode ?? ""}`，会产生尾随冒号的 sectionKey；`EventVolumeClient.tsx:212/329` 仍有渲染分支——**代码未清理，需 UI 层收口（待实测）** |
| 6 | 检索 facet 归到子活动 | facet 按 `es.event_id` 过滤 | **部分消失**：单一事件届次自动正确；多事件届次仍会把同届拆成多个 facet——`apps/web/src/server/events/queries.ts:239` |

**一句话判据**：凡根本原因是「数据挂在子事件」的，A 之后自然消失；凡根本原因是「读取端按单 event 取数 / 按行编号」的，A 之后**依然存在，且多事件届次只剩 8 个**（ed2–ed9）。
---

## 3. 仍须 UI 侧独立解决的问题

### 3.0 先看数据形状（库内实测，按 `edition_number` 聚合）

| 届 | 事件数 | 作品数（DISTINCT） | 评议数（按 `event_id`） | 主活动 slug |
| --- | --- | --- | --- | --- |
| 1 | 1 | 56 | 54 | `legacy-1` |
| 2 | 4 | 64 | 102 | `legacy-2` |
| 3 | 3 | 65 | 280 | `legacy-3` |
| 4 | 6 | 128 | 1043 | `legacy-4` |
| 5 | 6 | 84 | 687 | `legacy-5` |
| 6 | 5 | 73 | 348 | `legacy-6` |
| 7 | 4 | 82 | 454 | `legacy-7` |
| 8 | 3 | 55 | 217 | `legacy-8` |
| 9 | 3 | 52 | 219 | `legacy-9` |
| 10 | 1 | 23 | 134 | `legacy-10` |
| 合计 | 36 | **682**（690 行投稿，含 8 行同届重复） | **3538** | — |

> 合计行两个数不同是 §3.4 的核心：690 行投稿里有 8 行是同一届内同一作品投了两个活动（ed4 6、ed5 1、ed7 1），按届 `count(DISTINCT work_id)` 相加恰好等于全站 682；子活动页不可把投稿行数当作品数。

### 3.1 主活动判定必须换稳定判据（最高优先级）

现状链：`apps/web/src/app/(editorial)/_lib/events-data.ts:121` 的

`ORDER BY edition_number DESC, sort_order DESC, created_at DESC`

配合 `:258` 的 `targetEntry = catalog.find((row) => row.editionNumber === edNum)`——catalog 首行就是同届 `sort_order` 最大的行。但实测 `sort_order` 构造是「主活动 = 届次整数，子活动 = 届次*100 + 序号」：`legacy-4`=4，而 `legacy-4-winter-2021`=405、`summer-2021`=404、`summer-2020`=403、`human-moon`=402、`friendship`=401。所以 DESC 排序必然把子活动推到最前。

- `/powlshaw/1`、`/powlshaw/10` 因为只有 1 个事件，碰巧正确（56 / 23 篇）；
- `/powlshaw/2` 会落到 `legacy-2-writing-lab`（sort_order 203，**0 作品 0 评议**）——这是 A 之后仍然存在、且比之前更明显的缺陷；
- `/powlshaw/4` 会落到 `legacy-4-winter-2021`（26 篇），而不是主活动 `legacy-4`（67 篇）。

**候选规则对比（实测）**：

| 规则 | 命中数 | 反例 |
| --- | --- | --- |
| A. `slug === 'legacy-' + editionNumber` | **10/10 全部命中**，作品数 21–67，均不低于同届任何子活动 | 若未来新建非 `legacy-<n>` 命名的届次则失效，需回退 |
| B. 同届 works 最多且 >0 | 9/10 正确 | **第 8 届会选错**：`legacy-8-winter-2025` 有 29 篇 > `legacy-8` 有 21 篇 |
| C. `sort_order` 最大（现状） | 0/10 正确 | `/powlshaw/2` 落到 0 作品实验室 |

**建议**：以 A 为主判据、B 为回退（A 未命中时），并在界面标注「本届主活动」；不要再用 `sort_order` 判定。

### 3.2 同届多活动与「视觉重名」——纠正一处事实

captain 简报里的「6 对标题完全相同」**在库内不成立**：`SELECT edition_number, title, count(*) FROM events GROUP BY edition_number, title HAVING count(*) > 1` 返回 **0 行**。

但存在 **6 对只差活动类型后缀**的标题，若 UI 把标题截断/归一到「第N届破晓 · YYYY年」，就会出现看起来一样的卡片：

- 第 4 届：`第4届破晓 · 2021年夏季活动` / `第4届破晓 · 2021年冬季活动`
- 第 5 届：`第5届破晓 · 2022年冬季活动` / `第5届破晓 · 2022年虚构写作活动`
- 第 6 届：`第6届破晓 · 2023年夏季活动` / `第6届破晓 · 2023年冬季活动`
- 第 7 届：`第7届破晓 · 2024年夏季活动` / `第7届破晓 · 2024年冬季活动`
- 第 8 届：`第8届破晓 · 2025年夏季活动` / `第8届破晓 · 2025年冬季活动`
- 第 9 届：`第9届破晓 · 2026年夏季活动` / `第9届破晓 · 2026年冬季活动`

这应就是「6 对重名」观察的来源。UI 侧不能靠标题去重，需用 slug / workCount 区分。

### 3.3 零作品与低活跃活动

严格 0 作品的只有 **1 个**：`legacy-2-writing-lab`（第2届破晓疯狂写作实验室，0 作品 / 0 评议）；
作品数 = 1 的有 3 个：`legacy-5-human-moon`（人月计划）、`legacy-6-friendship`、`legacy-7-friendship`（各 1 篇 0 评议）。

这些活动在届次目录/轮播里会渲染成空卡片，需隐藏、降级为「资料待补」，或收进“历史活动”折叠区。

### 3.4 计数口径：两个静默丢数点

1. **works**：`event_submissions` 690 行 ≠ 682 作品：8 行是同一届内同一作品在不同活动下的重复投稿行（ed4 6、ed5 1、ed7 1），不是跨届。按届 `count(DISTINCT work_id)` 相加 = 682，与全站一致；但子活动页/届次页必须按 DISTINCT 而不是投稿行数展示。
2. **reviews**：3538 条中 **849 条 `submission_id IS NULL`**（24%）。按 `reviews.event_id` 聚合 = 3538（自洽）；按 `event_submissions` JOIN 统计 = 2689，且会把 `legacy-6` 的 243 条评议全部丢掉（按 event_id 有 243，按 submission 为 0）。

结论：**评议计数一律走 `reviews.event_id`**；`/reviews/[eventSlug]` 已经是这个口径（`apps/web/src/app/(editorial)/reviews/_data.ts:242`、`apps/web/src/server/reviews/queries.ts:195/231/266/286` 均为 `WHERE r.event_id = ?`），不要改成 JOIN submission。

### 3.5 计数函数位置纠正

`countSubmissions` 在 **`apps/web/src/server/events/state.ts:120`**（调用点 `:257`），不是 `apps/web/src/server/queries/state.ts`（该文件不存在）。`EvidenceTable` 在 `apps/web/src` 零命中，本报告不引用。

### 3.6 `roundCode` 残留（代码层，非数据层）

A 之后 `round_code` 全 NULL，`apps/web/src/server/events/queries.ts:130` 的拼接走空串分支，`main` 字面量不再从数据来；但代码分支还在：

- `queries.ts:267/:277/:283/:304`：section key 仍拼 `${trackSlug}:${roundCode ?? ""}`，会得到 `奇幻组:` 这类尾随冒号的 key；
- `apps/web/src/components/events/EventVolumeClient.tsx:212-214`（页头）、`:329-331`（分区标题）仍保留 `roundCode` 渲染分支，目前输出 falsy 但留下空 `span` 与额外间距；
- 导入侧仍有 `event.roundCode ?? "main"` 哨兵（`apps/web/scripts/import-bundle.ts:213`；`verify-migration.ts:358/397/405`），若后续重跑导入会再造 `main`。

UI 侧应收口为「无轮次」：删掉渲染分支与 key 里的 round 维度，保留 `trackSlug`。

---

## 4. UI 侧待办清单（可勾销）

> 行号均为 HEAD `68647cf` 现场 grep/读文件所得；`(editorial)/_lib/events-data.ts` 共 320 行。

| # | 文件:行号 | 现状 | A 之后应改成什么 | 验收方式 |
| --- | --- | --- | --- | --- |
| 1 | `apps/web/src/app/(editorial)/_lib/events-data.ts:121`、`:258` | 取 catalog 首行（`sort_order DESC`），多事件届次落到子活动（ed2 → 0 作品实验室） | 主活动判定改 `slug = 'legacy-' + editionNumber`；未命中时回退「同届 works 最多且 >0」 | `/powlshaw/2` 显示 52 篇且标题为「第2届破晓」；`/powlshaw/4` 显示 67 篇 |
| 2 | `events-data.ts:246`（调用）与 `:77-96`（体）、`:313-314` | wheel 逐 catalog 行生成，同届多行 → 重复编号 | `buildCategoryWheelItems` 按 `editionNumber` 去重，一届一项；`activeWheelId` 用主活动 slug | wheel 条目数 = **10**；DOM 中不出现重复的「第 N 届」编号 |
| 3 | `events-data.ts:253-260` | 无档位目标时回退 `catalog[0]`；子活动 slug 可直达 | 保留子活动 slug 片段（`:260`），但标题加「本届分活动」并链接回届次 | `/powlshaw/legacy-4-winter-2021` 返 200 且不重复计入届计数 |
| 4 | `apps/web/src/server/events/queries.ts:130` | 标题拼 ` · ${round_code}` | 删除 round 后缀拼接（NULL 时不拼尾部 ` · `） | 页头/分区标题无 `main`，也无尾随 `·` |
| 5 | `server/events/queries.ts:267-304` | section key = `${trackSlug}:${roundCode ?? ""}` | key 改 `${trackSlug}`；`roundCode` 字段删或恒 null | sectionKey 无尾随冒号；每届 section 数 = track 数 |
| 6 | `apps/web/src/components/events/EventVolumeClient.tsx:212-214`、`:329-331` | 仍保留 `event.roundCode` / `section.roundCode` 渲染分支 | 删分支，保留 track 标题；页头只留届次名 | DOM 中无空 round `span`，无语义为 `main` 的节点 |
| 7 | `server/events/queries.ts:239` | 检索/列表 facet 按 `es.event_id = ?` 过滤，同届拆成多项 | 改为按届事件集合：`es.event_id IN (SELECT id FROM events WHERE edition_number = ?)` | 搜索 facet 每届 1 项；ed4 不再出现 6 个分面 |
| 8 | `apps/web/src/server/events/state.ts:120`（调用 `:257`） | `countSubmissions` 按单事件计数，只算直属 | 按 `edition_number` 聚合，works 用 `count(DISTINCT work_id)`，reviews 走 `reviews.event_id` | 届次页计数 = §3.0 表（ed1 = 56 作品 / 54 评议；ed4 = 128 作品 / 134 投稿行 / 1043 评议；全站 = 682 作品 / 3538 评议） |
| 9 | `apps/web/src/app/(editorial)/reviews/_data.ts:242`；`server/reviews/queries.ts:195/231/266/286` | `WHERE r.event_id = ?` 只取单事件 | 当 slug 为 `legacy-<n>` 时改为同届全部事件集合；子活动 slug 仍只取自身 | `/reviews/legacy-1` = **54**；`/reviews/legacy-4` = 1043；`/reviews/legacy-4-winter-2021` = 71 |
| 10 | 届次目录/轮播（`events-data.ts` 输出处） | 0 作品活动也渲染卡片（`legacy-2-writing-lab`） | `works = 0` 的不进轮播/主列表；`works < 2` 加「资料待补」降级 | 无空卡片；第 2 届轮播不出现写作实验室 |
| 11 | 同届多活动卡片标题 | 6 对仅差「夏季/冬季/虚构写作」后缀，截断后视觉重名 | 副标题展示活动类型（夏/冬/虚构/友谊赛）；禁用标题去重 | 第 4/6/7/8/9 届并排卡片可区分 |
| 12 | UI worktree e2e（新增） | 无聚合断言 | 新增 playwright：`/powlshaw/1`=56、`/powlshaw/2`=52、`/reviews/legacy-1`=54、wheel=10、DOM 无 `main` | CI 绿；回归时上述 5 个数值不变 |

> 实现顺序：先 1/7/8/9（聚合口径），再 4/5/6（roundCode 收口），最后 2/3/10/11/12（展示层）。先把 1 做完，否则后续验收全部打在错活动上。

---

## 5. 与 t3 底稿的关系

- `docs/handoff/ui-round-aggregation-plan.md`（提交 `7251eda`，204 行）仍是**施工底稿**：记录了轮次模型的数据层缺陷、六组改造面、core 契约与风险。
- 本报告是**A 落地后的增量结论**：
  - t3 §1 六条 → 本报告 §2 逐条判定「自动消失 / 仍存在」；
  - t3 §2 改造清单仍有效，但优先级按本报告 §4 重排（新增「主活动判定」为 P0）；
  - t3 §4 验收数值需按本报告 §3.0 更新（`/powlshaw/1`=56 篇、`/reviews/legacy-1`=54，而非轮次时代的数值）；
  - t3 §3 契约不变：core 仅承诺「父活动 `parent_event_id IS NULL`、子活动 `round_code` 非空且挂父」——A 之后已无子活动，但 UI 仍不得依赖 `round_code = 'main'` 哨兵值。

---

## 6. 风险

1. **跨两棵 worktree 必须同批合入**：聚合逻辑在 core 的 `apps/web/src/server/**`，渲染与均衡在 ui 的路由/组件。先上 core 会出现「数据对了但页面仍按单 event 取」；先上 ui 会出现「页面按届次查但 server 仍只返回单 event」。
2. **漏改任一读取点会静默丢内容**：已识别 8 个读取点（§4 第 1/4/5/7/8/9 条 + `EventVolumeClient` 渲染）。其中 `legacy-6` 按 submission 统计会直接丢 243 条评议，且页面不会报错——必须用 §4-12 的 e2e 断言。
3. **口径不可混用**：works 690 行 / 682 作品；reviews 3538（按 event）/ 2689（按 submission）/ 849 无 submission。任何「总数」必须标明口径。
4. **子活动详情页与届次页重复计数**：子活动页只展示自身数据，面包屑回届次，不重复计入届次卡片的总计。
5. **导入侧漏项**：`apps/web/scripts/import-bundle.ts:213` 与 `verify-migration.ts:358/397/405` 仍有 `?? "main"` 兜底；若重跑导入，新库可能再造 `main` 哨兵，读取端不可假设 NULL。
6. **数据源固定**：本轮一切结论只对 `optiona2-final/powlshaw-final.db` 成立；不得对 `final-v3` / `t33` 重跑验证。

7. **`/events/<slug>` 软 404（并行会话 smoke 实测，A 之后不会自愈）**：`/events/legacy-1` 返回 **200 但正文是 404 壳**（`__next_error__`、4×404、未 redirect 到 `/powlshaw/1`），`/events/nonexistent` 同为 200 软 404。归因在 `apps/web/src/app/(editorial)/events/[slug]` 的路由解析（含 `notFound()` 与 redirect 分支），属 B 的范围；验收方式：`curl -s -o /dev/null -w '%{http_code}' "${BASE:-http://localhost:3000}/events/legacy-1"` 得 **308**（改用 `permanentRedirect()`）或 **307**（保留现有 `redirect()`）——两者都算通过，但**不得是 200 + `__next_error__`**；`/events/nonexistent` 得 **404**（现状 200 软 404）。注：若响应已开始流式输出，`redirect()`/`permanentRedirect()` 会退化为 meta 刷新且 HTTP 仍 200，故该断言依赖渲染时序，B 阶段需按真实响应实测确认。`BASE` 默认 `http://localhost:3000`。（HTTP 状态数值来自并行会话 smoke，不是本报告作者本地复跑）

---

## 7. 证据复现

```bash
# 数据层（只读）
DATABASE_URL=file:E:/Tzimtzum/powlshaw/.shared-local-data/optiona2-final/powlshaw-final.db
# 事件与聚合，表名是 event_submissions，不是 submissions
# SELECT e.edition_number, e.slug, count(DISTINCT s.work_id) ...
# SELECT sum(submission_id IS NULL), sum(submission_id IS NOT NULL) FROM reviews;
# 单事件内 count(*) 与 count(DISTINCT work_id) 相等（同一 event 同一 work 仅允许一条投稿）：
# SELECT count(*) subs, count(DISTINCT work_id) works FROM event_submissions WHERE event_id='6q3nsg1w6pvhspz45r348tdd24'; -- 67 / 67

# 校验结果
cat E:/Tzimtzum/powlshaw/.shared-local-data/optiona2-final/verify.json

# 提交与行号
git show --stat 61f705e 23b7442 af74fb7
grep -n 'ORDER BY edition_number' 'apps/web/src/app/(editorial)/_lib/events-data.ts'
grep -n 'catalog.find' 'apps/web/src/app/(editorial)/_lib/events-data.ts'
grep -n 'round_code' apps/web/src/server/events/queries.ts
grep -n 'countSubmissions' apps/web/src/server/events/state.ts
grep -n 'roundCode' apps/web/src/components/events/EventVolumeClient.tsx
```

> 报告内所有数字均来自上述库文件与 `git`/`grep` 现场输出；标有「待实测」的条目仅表示数据层已具备条件，需在 UI worktree 用真实页面确认。
