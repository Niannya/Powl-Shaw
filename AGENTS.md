# PowlShaw（破晓）仓库工程契约与现网基线（V6.0+）

> **真相源与历史归档**
> - 规格真相源：`docs/superpowers/specs/v6/00-master.md` 至 `10-legacy-migration.md`（**以现网 `https://powlshaw.com` 实态与 `D76–D91` 修订为最新基线**）。
> - 现网发版与历史演进流水（`2026-12-13`–`2026-12-23`，`v0.2.5`–`v0.2.12`）：已归档至 [docs/handoff/CHANGELOG-BASELINE.md](docs/handoff/CHANGELOG-BASELINE.md)（按需查阅，不常驻上下文）。
> - 延后禁建备忘：`docs/superpowers/specs/v6/deferred/lab-deferred.md`、`docs/superpowers/specs/v6/deferred/v6.1-roadmap.md`（**未拍板前禁止实现**）。
> - 只读历史对照：`docs/superpowers/specs/v5/` 及旧 P1–P7 剧本（`docs/handoff/{OPERATOR-RUNBOOK,DS41FLASH-EXECUTION-SPEC,SOL62-EXECUTION-SPEC,tasks-flash-*}`）。

## 当前基线速览（`v0.2.12` · 迁移 `0014` · 53 表）

- **单主线演进**：P1–P7 双 worktree 已退役；全栈修复与迭代统一在主仓 `main` 推进并执行 `pnpm verify` + `pnpm build` 双门禁。
- **数据库与迁移**：53 张表（45 活跃 + 8 休眠），迁移已至 `0014_turso_indexes_and_reading_time.sql`；`0000`–`0014` 保持只追加兼容；每次正式发版同步修订生产库 `bulletins` 表 `bulletin-site-changelog` 置顶日志（`apps/web/scripts/sync-changelog-bulletin.ts --apply` 或 `/desk/admin/bulletins`），双端壳共用 `apps/web/src/config/mobile-releases/<version>.json`。
- **关键现网规则速记**（细则见归档文档与 `v6/` 规格）：
  - **去盲审与留守保护**：新投稿/评论已移除盲审封存、利益冲突锁与匿名评论入口；但历史 `submitted_sealed` 仍严守非公开不可由非作者管理员覆盖，且严守 `draft` / `pending_review` / `members_only`、永久 `slug`、`claimed_by_user_id IS NOT NULL` 未认领笔名保护、共读防剧透锁、`has_heimu_spoiler` 与 D85 `reviewer_user_id` 零暴露。
  - **D76–D91 核心约定**：活动五态任意切换、`intake_open` / `review_open` 对前台全账号（含管理员）生效、自由笔名（1–24 字、每篇 1–12 个）不撞名认领、每账号唯一 `/authors/<主页名>`、代收稿按篇认领且上传者非作者、当期 `/powlshaw/current` & `/events/current`（按 `?e=` 切换、五色东京塔仅当期）、展厅 `FOLIOS` 首栏 + `NOTES` + `THREADS`（含清单，支持置顶）、评议采用风羽线轴/四态点阵/纯白读本、多轮常规活动支持 `parent_event_id` 合并归档。
  - **现网导航**：`58px` 单层顶栏（`破晓 POWLSHAW EST. 2017` + `正赛 / 活动 / 共读 / 实验室 / 评议 / 展厅` + `空房间` `/wander` + `提问箱` `/askbox`；右区图标组 + 登录态消息与月窗双环圆头像特许）；动态 HTML 统一 `connection()` + 每请求 CSP nonce + 内层 `'use cache'`（`export const instant = false`）。

---

## 1. 技术栈版本锁

- **旧仓废弃红线（`D03`）**：原 `v0.3.0` 已清空重建，不做旧代码/旧库迁移；唯一历史数据来源是 `E:\Tzimtzum\通向无地\破晓相关`（只读）。
- **生产架构（`D06`）**：`Vercel Functions`（Node 24 LTS / Fluid Compute）+ `Turso Cloud (libSQL)` 单主区 + `Cloudflare R2` 三私有桶（`staging` / `media` / `backups`）+ 成都只读冷备节点；主站 `https://powlshaw.com`（`www` 308 跳转），经 Cloudflare `Full (strict)`。
- **锁定栈与硬规**：
  - `node`: **24 LTS**（`D25`）
  - `next`: **`16.4.5+`**（`cacheComponents: true` / `'use cache'`；**禁** `experimental.authInterrupts`、**禁**在 Route Handler/Page 声明与 `cacheComponents` 冲突的 `export const dynamic` / `export const runtime`；无权拦截统一由 `src/proxy.ts` 重写至 `/_forbidden`〔物理目录 `app/%5Fforbidden/`〕返真 `403`）
  - `react` / `react-dom`: **`19.3+`**（优先 `<ViewTransition>` / `<Link transitionTypes>`，降级桥接用 `Promise + useLayoutEffect(pathname)`，禁隐藏 DOM 持有同名 `view-transition-name`）
  - `tailwindcss`: **v4**（必须 `@theme inline` + `--spacing-*` + 显式锁定 `640px / 1024px / 1280px` 三档断点并清除默认 `768px`；禁普通 `@theme` 静态冻结暗色/多素纸变量）
  - `drizzle-orm` + `@libsql/client` + `zod` + `postcss` + `sharp` + `exceljs` + `fflate`
- **Next.js 16 内部文档校验**：编写 App Router、`cacheComponents`、`proxy.ts` 或 `<ViewTransition>` 代码前先查 `apps/web/node_modules/next/dist/docs/`（存在时）。

---

## 2. 目录职责与代码检索提示

> 若仓库根存在 `.codegraph/`，优先用 `codegraph_explore`（或 `codegraph explore "<symbol>"`）查符号与调用链，再做精准切片读取。

- **共享契约与数据库**：`packages/contracts/**`（行类型、V6 DTO、Zod、`cacheTag`、纯算法）、`packages/db/**`（53 表 Drizzle Schema〔45 活跃 + 8 休眠〕与迁移 `0000`–`0014`）
- **服务端与路由接口**：`apps/web/src/server/**`、`apps/web/src/lib/server/**`、`apps/web/src/app/api/**`、`apps/web/src/proxy.ts`
- **前端路由、组件、样式与词典**：`apps/web/src/app/(prologue|editorial|book|bindery|legacy-past)/**`、`apps/web/src/components/**`、`apps/web/src/styles/**`、`apps/web/src/lib/ui/**`、`apps/web/src/config/{site-copy,event-copy,studio-copy,zone-tokens}.ts`
- **跨端移动客户端**：`apps/mobile/**`（Capacitor 8.7.1 Android/iOS、离线中心构建脚本与图标启动屏管线）
- **测试、脚本与文档**：`tests/**`、`apps/web/scripts/**`、`docs/specs/**`、`docs/superpowers/specs/v6/**`、`docs/handoff/**`

---

## 3. 绝对不可违背的工程与治理红线（V6.0）

1. **`proxy.ts`、`cacheComponents` 与重定向边界**：
   - `x-ps-internal-user` 仅在 `<Suspense>` 动态边界内只读复用（禁顶层 Layout 读 `headers()` / `cookies()`）；**所有 Server Actions 与写 Route Handlers 必须直调 `getSession()` 验库**；写/清 `ps_session` 同步维护非 `HttpOnly` Cookie `ps_logged_in=1`；
   - 无权页面首字节 `rewrite('/_forbidden', { status: 403 })`（无有效 5s HMAC 签名公网直访返 `404`）；
   - 永久 `308`：`/archive`→`/search`、`/archive/print`→`/bindery/print`、`/events/:slug/reviews`→`/reviews/:slug`、`/lore` 与 `/lore/:path*`→`/lab`。
2. **门廊 `/` 与 `'use cache'` 解耦（`D66`/`D69`/`D74`）**：创社年份锁定 **`2017`**（`POWLSHAW · EST. 2017`），全站取消总篇数/总字数统计；`'use cache'` 仅缓存 `prologue.epigraph_pool` 与 `prologue.audio_asset_key`，禁在缓存内 `Math.random()`；首帧由 `phase0-csp.mjs` SHA-256 授权的 `PROLOGUE_EPIGRAPH_INIT_SCRIPT` 同步替换；CSP `media-src` 放行 `'self'` 与 R2。
3. **永久地址、私密隔离与 D85 评议红线（`D48`/`D54`/`D71`/`D72`/`D85`）**：
   - 首次发布或 `submitted_sealed` 后 **`works.slug` 永久不可变**；对外媒体统一 `<crypto.randomUUID()>.<ext>`（禁 ULID）；
   - 历史 `submitted_sealed` 仍严守非公开不可由非作者管理员覆盖；
   - `reviews.reviewer_user_id` **严禁进入任何 DTO、HTML、`.xlsx` 或主权归档**；未绑定公开档案的临时署名评议绝不聚合至个人主页；`isCloudflareProxyIp()` 仅在 `VERCEL=1` 且对端 IP 属 Cloudflare CIDR 时解包 `cf-connecting-ip`。
4. **共读防剧透、`taken_down` 与三目标气泡（`D07`/`D53`/`D75`）**：四入口（章节页/插图/气泡/检索）统一复用 `reading_books.status <> 'taken_down'` + `07` 双分支防剧透 SQL（绝不用 `concluded_members_readonly` 短路慢读成员）；整章总批复用 `paragraph_index = -1`（`CHAPTER_NOTE_PARAGRAPH_INDEX`），同样受防剧透与 `taken_down` 阻断。
5. **`D73` 实验室延后与 8 张休眠表**：`/lab` 仅作静态编目总厅（**严禁建 `/lab/*` 子路由、`/api/media/lore/*`、`_lore-teaser` 或注册 `lore.mode`**）；`lore_*` 4 表与 `event_participations` / `rule_snapshots` / `event_match_groups` / `event_match_votes` 4 表仅在 Schema 休眠保留（V6.0 零读写入口）；`events.capabilities_config_json` 拒收一切延后实验维度。
6. **Cron、检索、缓存与文案一致性**：`GET /api/internal/cron/events-tick`（`CRON_SECRET`）；通知清理并入 `POST /api/internal/cleanup-expired`（受当日 R2 只读备份验校门闩 + `LIMIT 500`）；揭面用 `needs_search_reindex = 1` + `after()` + Cron；FTS5 跨句哨兵 `_s_`，单字/符号走转义参数化 LIKE；`cacheTag` 对齐 `01` 注册表；UI 文案收口于 `apps/web/src/config/site-copy.ts`。
7. **V6 三层白名单策展治理（`D68`/`D74`）**：
   - **Layer 0（刚性底线）**：正文对比度 `>= 4.5:1`、大字/状态图形/`--border-control` `>= 3.0:1`（夜间 `#9E3E37` 仅限静态纯装饰丝框，状态图形取 `#CC6258`；半透明底色与纸晕收口 `tokens.css` 并经 `verify-tokens-contrast.mjs` 校验）；`<= 13px` 含中文辅助标签 `>= 12px` + `--font-ui 500`；`color-mix()` 锁 `in oklab`；快照词级 Diff 用 `<del>`+`<ins>` 双编码；禁 `font-weight: 800`、禁业务代码裸引 `lucide-react`（须走 `<Icon />`）、禁 `768px` 孤立断点与 `/\b(?:max-)?md:/`、禁 SaaS 实心大红按钮/彩色圆头像/系统彩色 Emoji；未授权禁下发 `raw_custom_css`；`pointer: coarse` 热区 `>= 44×44px`；尊重 `prefers-reduced-motion: reduce`；`CLS <= 0.01`；
   - **Layer 1（素纸骨相）**：四案素纸（`washi / porcelain / dawn / gallery`）+ 阅读页独立 10 套护眼纸色（`[data-reading-surface="true"]`）+ `"Noto Serif SC"` 首位衬线栈 + `ArictiaButton`（`/` 双门保留 `GateFrameButton`）+ `58px` 单层顶栏；
   - **Layer 2（实验舱）**：分区覆盖集中登记于 `apps/web/src/config/zone-tokens.ts` 5 色区（`core / prologue / salon / wander / works`），越界拦截。

---

## 4. 统一验证门禁

- **全仓双门禁**：`pnpm verify` **且** `pnpm build`
  - `pnpm verify` 串联：`format:check`、`lint`、`typecheck`、`test`、`db:fk-check`（及 `verify-tokens-contrast.mjs` / Playwright 门禁）；
  - `pnpm build` 校验 Turbopack + `cacheComponents: true` 静态壳预渲染与 `phase0-csp.mjs` 脚本哈希白名单。
- **隔离 worktree 与 `node_modules` 防污染铁律**：`pnpm-workspace.yaml` 锁定 `verifyDepsBeforeRun: error`（禁止静默删改软链）；**严禁在 `isolateWorktree` / `git worktree` 内通过 Junction 或 Symlink 复用主仓 `node_modules`**。子代理如需在隔离树内跑检查，须独立执行 `pnpm install --frozen-lockfile --prefer-offline`（复用本地 store、零跨树污染），否则直接交由主控合并后在主仓统一跑双门禁，并复核主仓依赖完整性与零跨树链接。
- **DSH Headless TDD 闭环**：第一棒全量初建 + 测试 + 双门禁全绿；第二棒先提交锁死的破防红队测试，再点穴收束并更新 `state-core.md`。

## Agent skills

- 工单：`.scratch/<feature-slug>/`（[docs/agents/issue-tracker.md](docs/agents/issue-tracker.md)）
- 分诊状态：[docs/agents/triage-labels.md](docs/agents/triage-labels.md)
- 领域术语与决策：[docs/agents/domain.md](docs/agents/domain.md)
