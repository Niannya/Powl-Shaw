# Relay：`ds4.1flash` → `GPT-6.2 Sol`（P6 · 讨论室后端 / 静态 `/lab`）

> 交接时间：2026-12-09 03:06 ｜ 分支 `feat/core` ｜ 本轮提交 **`b4be17d`**
> 上一棒基线：`ca61809 fix(migration): preserve short reviews and filter vote noise`（外部并发会话提交）
> 规格真相源：`docs/superpowers/specs/v6/08-salon-lore.md`、`09-home-archive-discovery.md`、`docs/handoff/DS41FLASH-EXECUTION-SPEC.md` §P6、`docs/handoff/tasks-flash-p6.md`

---

## 0. TL;DR

- MT-P6-01…09 的后端/服务端读模型全部落地并提交；**17 个 P6 测试文件、417 条用例全绿**（要求 ≥80）。
- **双门禁全绿**：`pnpm verify` exit 0（87 文件 / 1936 passed / 23 skipped；`db:fk-check` 50 表、FTS5 ok、0 FK 违规），`pnpm build` exit 0（`cacheComponents` 静态壳预渲染、CSP 哈希白名单通过）。
- 唯一**不可在 core worktree 修**的缺口是页面层（t8 终审 F1）：`/salon`、`/salon/notes`、`/salon/threads`、`/salon/threads/[id]`、`/lab` 在 core 与 `powlshaw-ui` HEAD `5df29b1` 均不存在。服务端壳已就绪，等 UI worktree 接线后重开终审。
- t8 另外 3 条 findings（F2 byline 署名口径、F3 30 篇读路径上限、F4 cache key 归一化）**已修复并补测试**。

---

## 1. 本轮交付（提交 `b4be17d`，28 files / +16937）

| 路径 | 职责与关键语义 |
| --- | --- |
| `apps/web/src/server/salon/references.ts` | 三种引用语法：`/works/<slug>`、`@slug`、`[[标题]]`（标题冲突取 `initial_published_at` 最新、并列按 `id` 升序）；围栏/行内代码内片段忽略；首现保序；**resolve 后按 workId 去重截断 30**（`SALON_REFERENCE_MAX`）；`draft/pending_review/submitted_sealed` 丢弃，`members_only` 仅 `allowMembersOnly`；单条参数化 `IN (...)`，不拼正文 |
| `apps/web/src/server/salon/microcards.ts` | 引用卡：只计 `work_marks.is_public = 1` 的 done/wish/非空 memo；任一 credit 未揭面 → 整卡署名「匿名」；`normalizeMicroCardWorkIds` 去重保序 |
| `apps/web/src/server/salon/quotes.ts` | 摘句 `source_work_id` + `source_ref_json` 冻结：public 帖只允许 `published` + 全 credit 揭面 + 章节 `published`，否则 403 `blind_work_public_quote_blocked`（不泄露是否存在）；members_only 帖可盲引但 `source` 恒 `null`、快照仍写、署名降级 `stage_alias_code` → `匿名`；`book_chapter` 公共一律 403 + 共读门禁（报名/未下架/防剧透）；`taken_down` 一律 404；章节按非草稿 `sort_order ASC, slug ASC, id ASC` 的 1-based 序号 |
| `apps/web/src/server/salon/write.ts` | `SALON_EDIT_WINDOW_MS = 30 * 60 * 1000`；`SALON_REPLY_MAX_LENGTH = 4000`；发帖/编辑/删帖/回复；物理单层 `salon_replies`（回楼 + `replies_count` + 楼主 `salon_replied` 通知，自回复不通知）；软删占位（清空标题/正文/引文源/引用，`is_collapsed=1`, `collapsed_reason='deleted'`）；有回复软删、无回复硬删幂等；**byline 口径**：`authorSlug` 必须 actor 认领 **且被本帖引用作品或摘句源署名**，否则 403 `author_not_owned`（`requireReferencedOwnedAuthor`）；quote 署名降级优先于笔名 |
| `apps/web/src/server/salon/anthology.ts` | 合订本触发：`SALON_ANTHOLOGY_MIN_WORKS = 3`；复用 `loadAnthologyBundle`；draft/members_only/taken_down 落 `skippedSlugs`；去重保序；读路径复用 30 上限 |
| `apps/web/src/server/salon/notify.ts` | 回复通知写入（摘录上限 100），通知类型/去重受 `packages/contracts` 白名单约束 |
| `apps/web/src/server/salon/index.ts` | **页面唯一消费入口**：references / microcards / quotes / notify / write / 读模型 / anthology / lab 桶导出 |
| `apps/web/src/server/queries/salon.ts` | `loadSalonPortalView`（5+7 门廊）、`loadSalonNotesView`（`YYYY-MM` 月度刻度聚合 + 分页 + 成员口径）、`loadSalonThreadsView`（`single/anthology/free/all` × `latest/active` 智能筛选排序）、`loadSalonThreadDetailView`（楼层锚号 / 首层引用 `#01` / 只看楼主）；`'use cache'` 外壳 `getSalon*View` + `cacheTag`；viewer 私有分支直读 DB（页面侧以 `cookies()` / `connection()` 动态化，`withPrivateNoStore` 仅用于 Route Handler）；非法 `?month=` 归一化为 `null` 后才进缓存键 |
| `apps/web/src/server/queries/lab.ts` | `/lab` 纯静态总厅：只读 `SITE_COPY.pages.lab` + `LAB_CATALOG_IDS`/`LAB_CATALOG_STATUS`，**零 DB**；`getLabHallViewCached` 用 `'use cache'` + `cacheTag('lab')` |
| `apps/web/src/server/auth/rate-limit.ts` | `ACTION_POLICIES` 新增 `salon_post`(10/10m)、`salon_post_update`(30/10m)、`salon_reply`(30/10m)、`salon_delete`(20/10m)（注：spec 写的 `lib/rate-limit.ts` 已迁移到 `server/auth/rate-limit.ts`） |
| `tests/flash-p6-*.test.ts` ×17 | 见 §3 |

共享冻结契约零改动：`packages/contracts/**`、`packages/db/**`、`next.config.ts`、CSP 脚本、`package.json`、`pnpm-lock.yaml` 均未触碰；无 `as any` / `@ts-ignore` / `lucide-react` 裸引用 / `md:` 前缀 / `/lab/*` 子路由 / `/api/media/lore` / 8 张休眠表读写。

---

## 2. 双门禁证据（2026-12-09 03:03–03:05）

- `pnpm verify` → **exit 0**
  - `prettier --check .`：clean
  - `eslint .`：clean
  - `tsc --noEmit`：clean
  - Vitest：`Test Files 87 passed (87)` / `Tests 1936 passed | 23 skipped (1959)`
  - `db:fk-check`：`50 tables, FTS5 ok, 0 FK violation(s), integrity ok`
- `pnpm build` → **exit 0**（Turbopack + `cacheComponents: true`；`ƒ Proxy (Middleware)`，静态/Partial Prerender 清单正常输出）

### 2.1 干净树复跑（2026-12-09 03:44–03:50）

在 `git worktree`（`E:\Tzimtzum\powlshaw-p6-gate`，detached）里用 **只含 P6 血统** 的树复跑：基座 `71d6aae`（含 `b4be17d`/`8144e90`/`efd9bbc`）+ cherry-pick `7723451`（补 `search-text.ts` 依赖）；数据库用 `node --import ./scripts/ts-run.mjs apps/web/scripts/seed-local.ts --reset` 现场生成（69 行），并临时补 UI 三页 `export const instant = false;`（UI 棒归属，见 §4.2）。

- `pnpm verify` → **exit 0**：prettier / eslint / `tsc --noEmit` clean；`Test Files 88 passed (88)` / `Tests 1941 passed | 23 skipped (1964)`；`db:fk-check` 50 表 / FTS5 ok / 0 FK。
- `pnpm build` → **exit 0**（Turbopack + `cacheComponents: true` + `phase0-csp.mjs` 哈希白名单）。

结论：**P6 代码本身在干净树上双门禁可复现**；冷构建的两个外部前置（可迁移的数据库、UI 三页 `instant = false`）不属 P6 提交，见 §4.2。

复现：

```bash
pnpm exec vitest run tests/flash-p6-        # 17 files / 417 cases
pnpm verify
pnpm build
```

---

## 3. 堆量测试网（要求 ≥80，实际 417）

17 文件：`write` 52、`redteam` 44、`contract-conformance` 40、`salon-queries` 39、`crosscheck-write` 36、`crosscheck-quotes` 33、`salon-quotes` 32、`d73-static-audit` 19+10（spawn/清单双组）、`crosscheck-queries` 28、`references` 21、`integration` 19、`crosscheck-write-fixes` 14、`notify` 11、`anthology-filter` 10、`lab` 9、`microcards` 9、`takedown` 7。

覆盖矩阵（摘）：
- **08 §1.1–1.6 写路径**：三种引用语法/代码块遮蔽/去重保序/30 上限/标题冲突/可见性过滤；`referenced_work_ids_json` 与单篇 `source_work_id`；编辑按首现序重写、可清空；30:00 可编辑 / 30:00.001 `edit_window_expired`；非本人 403；`authorSlug` 认领但未被引用署名 → 403 且不落库。
- **§3.1–3.4 读模型**：5+7 门廊游客/成员同组条目；notes 月度刻度（2026-12 计数 6）、分页、成员可见性；threads 四筛选 × 两排序；楼层锚号 / 引用 `#01` / 只看楼主；朱砂微匣只计 `is_public=1`；合订本 ≥3 触发与 `skippedSlugs`。
- **安全与降级**：`D48/D53/D75` 盲引 public 三连 403、members_only 快照不泄源、署名匿名/阶段代称；`D22` `takeDownWork` 游客全表面消失/成员降级壳/微匣降级；软删/硬删/幂等；通知 `salon_replied` 与自回复不通知；限流四键配额与 429 `retryAfterSeconds`。
- **`D73` 硬边界**：静态总厅 7 项零 DB；全流程后 8 张休眠表 0 行；路由/代理边界（`/lab/*` 与 `/api/media/lore` 404、`/lore*` 308 → `/lab`）；`lore.mode` 未注册；`events.capabilities_config_json` 仅 3 活跃键 + 5 哨兵键。
- **契约对拍**：读模型 DTO 与 `@powlshaw/contracts` 逐字段一致；`cacheTag` 对齐注册表；`pnpm db:fk-check` 复用。

---

## 4. 已知缺口 / 风险（交给 Sol 与 UI 棒）

1. **F1（blocker，core 不可修）**：五个页面不存在。UI 接线契约（只从 `apps/web/src/server/salon/index.ts` 取公共 API，禁止跨目录直连 `queries/salon.ts` 之外的私有层）：

| 路由 | 数据入口 | 缓存 / 动态契约 | 页面必须落地 |
| --- | --- | --- | --- |
| `/salon` | `getSalonPortalView(viewer)`：`viewer === null` 走 `'use cache'`（`cacheTag('salon','salon:notes','salon:threads')`）；已登录 viewer 直读 DB | 页面先经 `cookies()` / `getSessionActor()` 解出 viewer，天然动态；guest 分支保留缓存 | 5 条 notes + 7 条 threads 门廊、月度刻度入口、筛选/排序、朱砂微匣、合订本按钮 |
| `/salon/notes` | `getSalonNotesView(month)`：`month` 仅接受 `YYYY-MM`，非法值归 `null` 后进缓存键 | `'use cache'`；`searchParams.month` 使页面动态 | 月度刻度、按日/月分组、`#note-<id>` 锚号 |
| `/salon/threads` | `getSalonThreadsView(smartFilter, sort)`：`all / single_work / anthology / free` × `activity / created` | `'use cache'`；`searchParams` 使页面动态 | 智能筛选条、置顶/活跃排序、1 篇 vs ≥3 篇徽标 |
| `/salon/threads/[id]` | `loadSalonThreadDetailView(handle.client, viewer, threadId, { onlyOp })`（viewer 决定未揭面/共读可见性；回复分页由 `DETAIL_REPLY_LIMIT` 内部收束） | 不进 `'use cache'`；页面按 viewer 直读 | 楼层 `#post-<id>` 锚号、引用微匣、合订本按钮、回复/编辑/删除入口 |
| `/lab` | `getLabHallViewCached()`：只读 `SITE_COPY.pages.lab` + `LAB_CATALOG_IDS/STATUS`，零 DB | `'use cache'` + `cacheTag('lab')`，**不要**加 no-store | 7 项不可点击编目（BP 对决 `待上线` / `pawlkmon go` `策划中`） |

   补充口径：
   - 页面动态化用 `cookies()` / `getSessionActor()` 或 `await connection()`（参照 `apps/web/src/app/(editorial)/desk/_data.ts:39`、`apps/web/src/app/(book)/works/_loader.ts:41`）；`withPrivateNoStore()` 是 **Route Handler 的 Headers helper**（`apps/web/src/server/http/private-response.ts:12`），RSC 页面不可用。
   - `/lab` 的缓存是正向收益（`apps/web/src/server/queries/lab.ts:80-84`），不要为了"no-store"把它动态化；`/salon` 的 guest 分支同理。
   - 写入口（`createSalonPost` / `updateSalonPost` / `deleteSalonPost` / `createSalonReply` / `deleteSalonReply`）只能经 Server Actions 或写 Route Handler 调用，且必须先 `getSession()` 验库（`AGENTS.md §3.1`），不要复用页面 viewer。
2. **提交树与门禁树的外部差异（已用干净树复核，仍有 3 个前置）**：`b4be17d` 之后为闭合干净检出又补了两个**依赖提交**：`7723451`（`apps/web/src/lib/server/search-text.ts`，`documents.ts:16` 的必需依赖，原先未跟踪）与 `8eca086`（`apps/web/src/server/http/origin.ts`，已提交的 r2 测试 `tests/flash-r2-auth-hardening.test.ts:18` 的必需依赖，原先未跟踪）。干净树复跑（§2.1）仍发现以下**外部前置**，Sol 合并前必须确认归属：
   - UI 三页 `apps/web/src/app/(editorial)/home/page.tsx`、`(editorial)/wander/page.tsx`、`(prologue)/page.tsx` 需要 `export const instant = false;` 才能冷构建（属 UI 棒，core worktree 按 `AGENTS.md §2.3` 不写 UI 路由）。
   - ~~`apps/web/src/server/seo/feed.ts` + `tests/flash-p3-feed.test.ts` 的 notes 锚点修复~~ 已由 P6 作者提交为 `19c43d9`（notes 项落 `/salon/notes#note-<id>`，threads 保留 `/salon/threads/<id>`；feed 19/19 绿）。
   - `tests/flash-r2-auth-hardening.test.ts`（提交 `b445d0d`）在**干净检出上仍有 2 例失败**：它期望的 `apps/web/src/proxy.ts` + `apps/web/src/server/auth/session-store.ts` 改动仍在共享工作树未提交；其中 `proxy.ts` 的未提交差异会**删除 `INTERNAL_USER_HEADER` / `signInternalUser` 签名注入**，属安全面变更，captain 未替其作者提交，需鉴权车道复核后自行落盘。

   Sol 在干净检出上跑门禁若出现差异，先确认上述文件归属，**不得用 `git checkout <rev> -- <他人路径>` 强行回退**（本轮已因此撞过车）。
3. **F2 语义已按 spec 收紧**：byline 需要“被本帖引用/摘句作品署名”。若 UI 提供笔名下拉，请按此口径过滤候选，避免 403 体验。若产品判断应放宽为“仅认领”，需先改 spec 再改测试，勿单边改码。
4. **未做**（不在 P6 后端范围）：`archive` 快照导出路由、`/salon` 页面的 server actions/Route Handlers 接线、页面级 no-store 验证。合订本只提供 `SalonThreadAnthologyBundle`（`works` + `skippedSlugs`），四入口（章节页/插图/气泡/全站检索）的 UI 复用仍需 UI 棒落地。
5. **既有 flake**：`tests/p1-v6-rework.test.ts:69` 在并行满载下偶发 5s 超时（单跑 9/9 稳定），与 P6 无关。
6. **外部联调顺手修（非 P6，已单独提交）**：`apps/web/src/server/search/documents.ts` 的 `rebuildReviewSearchDocument` 原 `LEFT JOIN submissions` 指向 V5 表名，V6 50 表只有 `event_submissions`（`reviews.submission_id` 即引用它），真实重建会抛 `no such table: submissions`。已改为 `LEFT JOIN event_submissions` 并新增 `tests/search-review-document.test.ts`（2 例：published 生成 review 文档 + FTS、draft 删除文档），聚焦 14 例全绿。该修复的正文依赖 `apps/web/src/lib/server/search-text.ts` 原先未跟踪，已随 `7723451` 入库（干净检出的 `tsc` 才不会 TS2307）。该问题由并发迁移会话发现，不属于 P6 规格范围。
8. **P5 检索车道托管（2026-12-09 04:15）**：`b2a4f68` 已把 eb4155c4 冻结的 8 个检索/FTS 文件整体入库（`apps/web/scripts/import-bundle.ts`、`apps/web/scripts/verify-migration.ts`、`apps/web/src/server/search/documents.ts`、`apps/web/src/server/queries/search{,-directory}.ts`、`apps/web/src/lib/server/search-segmenter.ts`、两个测试文件）。其中 `apps/web/scripts/import-bundle.ts` 与 `verify-migration.ts` 自 `b2a4f68` 起由**迁移会话 t19 托管**（`eb4155c4` 无 pending turn、运行时不可唤醒、03:29 后零写入）。t19 编辑前若 `git status --short --` 这两文件非空，说明存在第三方写入，先停手核对，不要覆盖。

7. **灾备观察**：`apps/web/src/server/backup/bundle.ts` 的 `dumpDatabase` 会遍历 `TABLE_NAMES`（含 8 张休眠表）做全库快照读取；静态审计判 PASS（非业务入口），relay 建议措辞保持“静态零入口；休眠表仅存在于 contracts 注册表与灾备全表快照”。

---

## 5. Sol 下一棒建议顺序

1. 先锁红队：把 `tests/flash-p6-salon-redteam.test.ts` 视为不可篡改基线，新增破防用例（越权编辑/删帖、通知伪造、缓存串号、`taken_down` 竞态、`?month=` 注入、30 篇边界、8 表零写入）。
2. 复核 F2/F3/F4 修复点：`write.ts` `requireReferencedOwnedAuthor`、`anthology.ts` 30 cap、`queries/salon.ts` month 归一化。
3. UI 棒落地五页面后，在**含 UI 的合并树**上重跑 `pnpm verify` + `pnpm build`，再重开 t8 终审（`kind=review`, `reviewedTaskId` 指向本棒实现任务）。
4. 更新 `docs/handoff/state-core.md` 与 `relay-flash-to-sol.md`（本轮已覆写）。

---

## 6. 协同日志

- `92468b2 Merge branch 'main' into feat/core`（外部会话）：P5 消费者桥接 13 文件合入。
- `ca61809 fix(migration): preserve short reviews and filter vote noise`（外部会话）：只含 4 个迁移文件，46 passed / 3 skipped。
- `b4be17d feat(core): P6 discussion salon backend, static /lab hall and stacked test net`（本棒）。
- 外部会话已确认停止改写 4 个 legacy 迁移文件；本棒提交不触碰 `tools/legacy-migration/**`。
