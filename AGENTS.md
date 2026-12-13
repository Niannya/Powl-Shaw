# PowlShaw（破晓）仓库工程契约与多代理协同规则（V6.0）

> 规格真相源：`docs/superpowers/specs/v6/00-master.md` 至 `10-legacy-migration.md`（**V6.0 终审定稿**，含 `D68–D75`）。
> 延后禁建备忘：`docs/superpowers/specs/v6/deferred/lab-deferred.md` 与 `docs/superpowers/specs/v6/deferred/v6.1-roadmap.md`（**禁止在 V6.0 实施**）。
> 历史基线归档：`docs/superpowers/specs/v5/`（V5.10.1，仅作只读历史对照）。任何实现不得违背 V6.0 总纲红线与模块规格。

---

## 2026-12-13 生效的优先修订
以下内容和总纲 D76–D85 覆盖本文件后文及各模块冲突的 V6.0 条文，旧版断言仅保留仍适用的不变量。新功能允许同一任务在各自物理树分别完成服务端与 UI 的对应文件。路由组内既有 actions.ts 与 _data.ts 的适配归 UI 树，授权和业务逻辑归 Core。主线只冻结规格、契约与协同计划。

- **D76** 活动与共读。活动五态任意切换，收稿独立于阶段和截止，删除只隐藏活动、评议、活动问答和出处，恢复保留原状态。保留作品自身可见性。共读下架可恢复，软删除另记。写作与评议截止只提醒编务及对应作者或评委、写评人。
- **D77** 新投稿不再盲审、迟交转外场或自动揭面，取消同僚评议折叠。存量盲稿保留 D48、D54 的隔离与利益冲突保护。作者、超管或策划者分别确认逐篇公开正文及揭名，合著成员不得单独替他人揭名。作品永久地址规则不变。
- **D78** 现有 admin 均为不可降级的超级管理员。仅超管授撤 events、reading、content、members、moderation 权限。curator 初始获 events、content。策划者管理全部活动，可跨阶段修订参赛稿正文、排版及写改删评议，保留作者、投票归属与修订记录。增 user_grants，51 表含 43 活跃及原 8 休眠。
- **D79** 本人自由笔名 1–24 字，每篇 1–12 个。撞名不认领他人署名。支持一稿多投和逐场撤回，草稿不产生投稿。
- **D80** 每账号一个 /authors/<主页名>。所有已认领笔名含原隔离笔名关联账号头像及主页，隐藏只改变主页陈列。本人发言实时昵称，笔名保留署名。月窗双环圆头像是圆形头像禁令的特许。匿名和私人内容仍隔离。
- **D81** 代收稿按批处理、逐篇排版，上传者不是作者。批内同名合并，空名每篇独立。按篇认领，不可自批。
- **D82** 当期使用 /powlshaw/current 和 /events/current，含筹备及零稿，按 ?e= 切换。归档归往期。五色东京塔仅当期展示。活动状态相关跳转使用临时重定向。
- **D83** 讨论室更名展厅，/salon/folios 为首栏，NOTES 和 THREADS 上下堆叠。新作默认勾选，历史及代收稿默认不收录。访客缓存 salon:folios，账号展示使用 public-profiles 及 user 标签。
- **D84** 评议采用风羽线轴、曙绛丝线、四态点阵、纯白读本和矢量风羽空态。动效尊重减弱设置。沿用四案素纸、ArictiaButton 和五色区。
- **D85** 勾选本人身份才按账号显示公开评议，历史主动绑定档案保留。临时署名无头像且不反查账号。reviewer_user_id 永不进入 DTO、页面、工作簿或主权归档。

## 1. 仓库状态与技术栈版本锁

- **旧仓废弃红线（`D03`）**：原 `v0.3.0`（Hono 代理、`@vercel/blob`、`next@16.3.4`）已于 Phase 0 清空重建，**不做旧代码或旧库迁移**；唯一历史数据来源是本地只读目录 `E:\Tzimtzum\通向无地\破晓相关`。
- **生产唯一架构（`D06`）**：`Vercel Functions`（Node 24 LTS / Fluid Compute）+ `Turso Cloud (libSQL)` 单主区 + `Cloudflare R2` 三私有桶（`staging` / `media` / `backups`）+ 成都只读冷备节点。
- **锁定版本与框架硬规**：
  - `node`: **24 LTS**（`D25`）
  - `next`: **`16.4.5+`**（启用 `cacheComponents: true` / `'use cache'`；**严禁使用已弃用的 `experimental.authInterrupts`**，**严禁在 Route Handler / Page 中声明与 `cacheComponents` 冲突的 `export const dynamic` / `export const runtime`**；无权拦截统一由 `src/proxy.ts` 首字节重写至 `/_forbidden`〔物理目录 `app/%5Fforbidden/`〕返真 `403`）
  - `react` / `react-dom`: **`19.3+`**（优先使用官方 `<ViewTransition>` 与 `<Link transitionTypes>`，降级桥接须用 `Promise + useLayoutEffect(pathname)` 且严禁隐藏 DOM 持有同名 `view-transition-name`）
  - `tailwindcss`: **v4**（必须使用 **`@theme inline`** + `--spacing-*` + 显式锁定 `640px / 1024px / 1280px` 三档断点并清除默认 `768px`；严禁普通 `@theme` 静态冻结暗色/多素纸变量）
  - `drizzle-orm` + `@libsql/client` + `zod` + `postcss` + `sharp` + `exceljs` + `fflate`
- **Next.js 16 内部文档校验**：继承 `apps/web/AGENTS.md` 规范，编写 App Router、`cacheComponents`、`proxy.ts` 或 `<ViewTransition>` 代码前必须查阅 `apps/web/node_modules/next/dist/docs/`（存在时）。

---

## 2. 双 `git worktree` 物理目录写权红线

严禁两个工作树跨界写入对方领地。主仓保持干净 `main` 分支，并行开发拆分为两棵独立 `git worktree`：

### 2.1 共享冻结契约（主控修改 · 双端只读）

| 路径 | 职责 | 修改规则 |
| --- | --- | --- |
| `packages/contracts/**` | 50 表行类型（含 8 张休眠表标注）、V6 DTO、Zod Schema、`cacheTag`、`site_settings`、V6 纯算法、`CopyOverrideKey` 白名单、预授权内联脚本常量 | **仅在契约冻结窗口（如 Phase 0c）于 `main` 修改并提交**；业务开发期双端 worktree 只读消费；`main` 更新后双端立即 `git rebase main` |
| `AGENTS.md`、`docs/superpowers/specs/**`、`docs/handoff/{OPERATOR-RUNBOOK,DS41FLASH-EXECUTION-SPEC,SOL62-EXECUTION-SPEC,CARBON-EXECUTION-SPEC}.md` | 架构规则、V6.0 规格、总控与三模型执行手册 | 由主控统一维护，禁止业务编码分支擅自修改规格条款 |
| `apps/web/next.config.ts`、`apps/web/scripts/phase0-csp.mjs`、根与子包 `package.json`、`pnpm-lock.yaml` | CSP 安全头与构建期脚本哈希白名单、依赖锁文件 | 仅在主线契约窗口维护，业务分支只读 |

### 2.2 Core Worktree（`../powlshaw-core` · DSH × `ds4.1flash` 第一棒 → `GPT-6.2 Sol` 第二棒独占）

仅可在 `../powlshaw-core` 写入以下路径，**禁止触碰 UI 路由组、组件、样式与词典**：

- `packages/db/**`（50 张表 Drizzle Schema〔42 活跃 + 8 张 D73 休眠表〕、Turso/`libSQL` 客户端、迁移与 FTS5 辅助）
- `apps/web/src/server/**`（`db/`、`storage/`、`auth/`、`queries/`、`actions/`、`cache/`、`media/`、`proxy/`、`uploads/`、`backup/`、`seo/`）
- `apps/web/src/lib/server/**`（`workskin-sandbox`、`html-sanitizer`、`search-segmenter`、`search-literal`、`xlsx-bridge`、`epub-splitter`、`docx-importer`、`anthology-normalizer` 等纯服务端逻辑）
- `apps/web/src/app/api/**`（全部 Route Handlers；**D73 禁止建立 `/api/media/lore/**`**）
- `apps/web/src/proxy.ts`
- `apps/web/scripts/{backup-disaster,backup-sovereign,restore-verify,cleanup-expired,import-bundle,verify-migration,db-fk-check,seed-local}.ts`
- `tools/legacy-migration/**`
- `tests/**`（Vitest 单测、Flash 堆量测试、Sol 破防红队测试、Schema/迁移验证）
- `deploy/**`、`.github/**`、`docs/handoff/{tasks-flash-*,relay-flash-to-sol,sol-rework-ticket,state-core}.md`

### 2.3 UI Worktree（`../powlshaw-ui` · Antigravity × `Gemini 4 Neon` / 高阶前端模型 + 内置 `flash` 子代理独占）

仅可在 `../powlshaw-ui` 写入以下路径，**禁止修改后端契约、Schema、`proxy.ts` 与服务端动作**：

- `apps/web/src/app/(prologue)/**`（`/` 门廊扉页）
- `apps/web/src/app/(editorial)/**`（`/home`、`/powlshaw/**`、`/events/**`、`/reviews/**`、`/reading`、`/reading/[slug]`、`/salon/**`、`/lab`、`/wander`、`/search`、`/authors/**`、`/desk/**`〔`/desk/editor*` 子布局隐藏全局顶栏〕、`/inbox`、`/about`、`/login`、`/register`、`/reset-password`）
- `apps/web/src/app/(book)/**`（**严格仅限 `/works/[slug]*` 与 `/reading/[slug]/[chapter]`**，D74）
- `apps/web/src/app/bindery/**`（`/bindery/print` 纯打印层）
- `apps/web/src/app/{layout.tsx,not-found.tsx,error.tsx,global-error.tsx,forbidden.tsx,robots.ts,sitemap.ts,%5Fforbidden/**}`（**禁止创建 `/_lore-teaser` / `%5Flore-teaser` 或 `/lab/*` 子路由**）
- `apps/web/src/components/**`
- `apps/web/src/styles/**`（`tokens.css` 四案素纸 + `@theme inline` + `640/1024/1280` 断点、`globals.css`、`presets/*.css`、`print-a5.css`）
- `apps/web/src/lib/ui/**`（`bookbuilder`、空房间导出与分享、`view-transition` 降级桥接、`custom-highlight` 等纯客户端逻辑）
- `apps/web/src/config/{site-copy.ts,zone-tokens.ts}`（D67 全站集中文案词典与 D68/D74 5 色区白名单注册表）
- `apps/web/assets/**`、`apps/web/public/**`
- `apps/web/scripts/{build-fonts.mjs,build-tower-plates.mjs,build-paper-grain.mjs,verify-tokens-contrast.mjs}`
- `docs/handoff/state-ui.md`

---

## 3. 绝对不可违背的工程与治理红线（V6.0）

1. **`proxy.ts`、`cacheComponents` 与路由重定向边界**：
   - `x-ps-internal-user` 仅允许在 `<Suspense>` 动态边界内的只读渲染路径复用（禁止在顶层 Layout 读取 `headers()` / `cookies()`）；**所有 Server Actions 与写 Route Handlers 必须直调 `getSession()` 验库**；写/清 `ps_session` 同步维护非 `HttpOnly` Cookie `ps_logged_in=1`；
   - 无权页面首字节 `rewrite('/_forbidden', { status: 403 })`（物理落位 `app/%5Fforbidden/`，无有效 5s HMAC 签名公网直访返 `404`）；
   - V6 静态永久 `308` 重定向：`/archive` → `/search`、`/archive/print` → `/bindery/print`、`/events/:slug/reviews` → `/reviews/:slug`、`/lore` 与 `/lore/:path*` → `/lab`。
2. **门廊 `/` 与 `'use cache'` 解耦（`D66`、`D69`、`D74`）**：
   - 创社年份锁定 **`2017`**（`POWLSHAW · EST. 2017`），全站取消总篇数/总字数统计；
   - `'use cache'` 仅缓存 `prologue.epigraph_pool` 12 句短句池与 `prologue.audio_asset_key`，严禁在缓存查询内调用 `Math.random()`；静态壳 SSR 直出 `pool[0]` + 经 `phase0-csp.mjs` SHA-256 授权的 `PROLOGUE_EPIGRAPH_INIT_SCRIPT` 首帧前同步替换（零空白、零 CLS）；CSP `media-src` 放行 `'self'` 与 R2 媒体源。
3. **盲审侧信道零泄露 & 自由署名评议强隔离（`D48`、`D54`、`D71`、`D72`）**：
   - 作品首次发布或交稿封存（`submitted_sealed`）后 **`works.slug` 永久不可变**；对外媒体与状态路由统一使用不可变 `works.slug`，文件名统一 `<crypto.randomUUID()>.<ext>`（严禁 ULID 时间戳）；
   - `submitted_sealed` 截稿前对参赛的 `admin`/`curator` 同等返真 `403`；
   - `reviews.judge_id` 可空，前台展示 `reviews.judge_display_name`，后台静默记录 `reviews.reviewer_user_id`（用于改删、限流、防自投及部分唯一索引 `uniq_reviews_submission_vote` 单篇限 1 票），**`reviewer_user_id` 严禁出现在任何 DTO、HTML、`.xlsx` 或主权归档中**；未绑定公开档案的自由署名评议绝不聚合至个人主页。
4. **共读防剧透、`taken_down` 与三目标气泡（`D07`、`D53`、`D75`）**：
   - 共读四入口（章节页、插图、气泡、全站检索）统一复用 `reading_books.status <> 'taken_down'` + `07` 双分支防剧透 SQL（绝不用 `concluded_members_readonly` 短路已报名慢读成员）；
   - `margin_bubbles.target_type` 覆盖 `'work' | 'work_chapter' | 'book_chapter'`，整章总批统一复用零迁移哨兵 `paragraph_index = -1`（`CHAPTER_NOTE_PARAGRAPH_INDEX`，`rebindTextAnchor` 显式跳过且同样受防剧透与 `taken_down` 阻断）。
5. **`D73` 实验室全栈延后与 8 张休眠表硬边界**：
   - `/lab` 仅建不可点击的 7 项静态编目总厅（世界观共创、危机合约、交换写作、接龙写作、文学地图、BP 对决 `待上线` + `pawlkmon go` `策划中`），**严禁建 `/lab/*` 子路由、`/api/media/lore/*`、`_lore-teaser` 或注册 `lore.mode`**；
   - `lore_*` 4 表与 `event_participations` / `rule_snapshots` / `event_match_groups` / `event_match_votes` 4 表仅在 Schema 中休眠保留（V6.0 零读写入口）；`events.capabilities_config_json` 服务端保存时仅允许显隐控制、线下关键词展示与可选创作谈纪要帖 `talkSummaryThreadId`，拒绝一切延后实验维度。
6. **Cron、检索、缓存与文案一致性**：
   - `GET /api/internal/cron/events-tick`（`GET` + `CRON_SECRET`）；通知清理并入 `POST /api/internal/cleanup-expired`（受当日 R2 只读备份验校门闩保护 + `LIMIT 500` 分批）；
   - 揭面使用 `works.needs_search_reindex = 1` + `after()` 分批回写 `search_documents_fts` + Cron 兜底；FTS5 跨句哨兵统一 `_s_`，单字/纯符号查询走转义参数化 LIKE 真实 SQL 路径；`cacheTag` 严格对齐 `01` V6 注册表；UI 文案统一收口于 `apps/web/src/config/site-copy.ts`。
7. **V6 三层白名单策展治理（取代 V5 审美黑名单，D68 / D74）**：
   - **Layer 0（CI/红队刚性底线）**：正文对比度 `>= 4.5:1`、大字/状态图形/`--border-control` `>= 3.0:1`（夜间 `#9E3E37` 仅限静态纯装饰丝框，严禁作交互边框或激活状态图形且由 `verify-tokens-contrast.mjs` 静态拦截，状态图形取 `#CC6258`；所有半透明状态底色与纸晕统一收口于 `tokens.css` 并经 `culori` alpha 合成对比度校验）；凡 `<= 13px` 含中文辅助控制标签强制 `>= 12px` + `--font-ui 500`；全站 `color-mix()` 锁死 `in oklab`；快照词级 Diff 强制 `<del>` 删除线 + `<ins>` 底划线形色双编码；严禁 `font-weight: 800`、严禁业务代码裸引 `lucide-react`（须走 `<Icon />` 覆写 `1.35px square/miter`）、严禁 `768px` 孤立断点与 `/\b(?:max-)?md:/` 失效前缀、严禁 SaaS 实心大红按钮/彩色圆头像/系统彩色 Emoji 图标；盲审期及作者未勾选 `shareCustomCssSource` 时严禁下发 `raw_custom_css` 源码（防 CSS 注释掉马），盲审前后邻篇严禁按投稿时间排序；`pointer: coarse` 热区 `>= 44×44px`；`prefers-reduced-motion: reduce` 动效清零；`CLS <= 0.01`；
   - **Layer 1（默认素纸骨相）**：四案可切换素纸（`washi / porcelain / dawn / gallery`）+ `#FFFFFF` 纯白书页浮阶 + `"Noto Serif SC"` 首位衬线栈 + `ArictiaButton`（门廊 `/` 双门保留 `GateFrameButton` 错位双框与 `❖` 旋转 `45°`）+ `58px` 单层顶栏；
   - **Layer 2（白名单实验舱）**：所有分区覆盖必须集中登记于 `apps/web/src/config/zone-tokens.ts` 的 5 色区（`core / prologue / salon / wander / works`），越界覆盖构建拦截。

---

## 4. 统一验证门禁

- **全仓双门禁（每阶段必过）**：`pnpm verify` **且** `pnpm build`
  - `pnpm verify` 串联执行：`pnpm format:check`、`pnpm lint`、`pnpm typecheck`、`pnpm test`、`pnpm db:fk-check`（及 UI 侧 `verify-tokens-contrast.mjs` / Playwright 门禁）；
  - `pnpm build` 强制校验 Turbopack + `cacheComponents: true` 生产静态壳预渲染与 `phase0-csp.mjs` 脚本哈希白名单，零报错通过。
- **DSH Headless TDD 闭环铁律**：第一棒 `ds4.1flash` 执行微任务全量初建 + 堆量测试 + `pnpm verify` & `pnpm build` 全绿；第二棒 `GPT-6.2 Sol` 先提交锁死的破防红队测试，再点穴收束直至红队零篡改、双门禁全绿并更新 `state-core.md`。

## Agent skills

### Issue tracker

工单保存在 `.scratch/<feature-slug>/`，见 [本地工单约定](docs/agents/issue-tracker.md)。

### Triage labels

使用五个默认分诊状态，见 [分诊标签](docs/agents/triage-labels.md)。

### Domain docs

全仓共用一份术语表和一组决策记录，见 [领域文档](docs/agents/domain.md)。
