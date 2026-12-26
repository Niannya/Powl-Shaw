# DS41FLASH-EXECUTION-SPEC — 破晓（PowlShaw）V6.0 后端全量初建、堆量测试与二轮自检总契约

> **目标执行体**：DSH（DeepSeek Harness）× **`ds4.1flash`**（第一棒主力施工官）
> **上游前置状态**：Phase 0c 契约同步（V6.0 契约、注册表、CSP 与执行手册）已在 `main` 冻结；`feat/core` 上已存在 V5.10.1 P1 基础提交（`a71ac1a`），需先执行 **P1-V6 增量对齐**并由 6.2 Sol 封板合流，再依次推进 **P2 → P7**。
> **规格唯一真源**：`docs/superpowers/specs/v6/00-master.md` 至 `10-legacy-migration.md`（**V6.0 终审定稿**，含 `D68–D75`；冲突以 `00-master.md` 为准）及仓库根目录 `AGENTS.md`。
> **延后禁建红线（`D73` / `D75`）**：`docs/superpowers/specs/v6/deferred/lab-deferred.md` 与 `docs/superpowers/specs/v6/deferred/v6.1-roadmap.md` **禁止据此实施**——本版本全栈不建世界观共创功能与五维/BP 特活引擎，仅保留 8 张休眠表结构。
> **核心定位**：利用充裕 Token 预算执行「原子微任务拆解 + 强约束全量初建 + 80–120 条穷举式测试网 + 十二铁律二轮自检 + `pnpm verify` & `pnpm build` 双绿」，并输出精确索引交接单 `docs/handoff/relay-flash-to-sol.md`，交由第二棒 `GPT-6.2 Sol` 执行破防红队与高危收束。

## 0. 全局执行状态机与「以量换质」5 步纪律（每阶段强制遵循）

每次承接一个阶段任务（`P1-V6 增量对齐`、`P2`、`P3`、`P4`、`P5`、`P6`、`P7`）或承接 6.2 Sol 退回的机械返工单，必须严格按以下 5 步执行，禁止跳步：

1. **现场核验、返工优先检查与真源精读**：
   - 运行 `git status --short --branch` 与 `git log -n 3 --oneline`，确认位于 **`e:\Tzimtzum\powlshaw-core`** 的 **`feat/core`** 分支，且已通过 `git rebase main` 同步最新主线契约。
   - 若人类指令要求执行 **`docs/handoff/sol-rework-ticket.md`**，则直接跳至本文件 §5【Sol 退回修改单快速返工协议】精准执行，不重跑整阶段。
   - 完整阅读根目录 `AGENTS.md`、本阶段关联的 **`docs/superpowers/specs/v6/0X-*.md`** 原文（尤其是 `§4 交互与业务规则`、`§5 数据`、`§6 权限缓存与验收标准`）以及 `packages/contracts/src/` 当前全部导出类型与纯函数。**遇到 `deferred/lab-deferred.md` 一律跳过不实现。**
   - 涉及 Next.js 16.4 App Router、Route Handlers、`proxy.ts`、`after()`、`revalidateTag`/`updateTag` 或 `'use cache'` 时，先查阅 `apps/web/node_modules/next/dist/docs/` 对应内部文档（**切忌写与 `cacheComponents: true` 冲突的 `export const dynamic` / `export const runtime` 段配置**）。
2. **原子化微任务拆解（严禁一口气改十几个文件）**：
   - 激活 `ff-develop` 技能，将本阶段施工详单按单向依赖拆解为 **6–12 个小颗粒微任务**（每个微任务严格限定 1–3 个业务文件 + 对应单测文件），写入 `docs/handoff/tasks-flash-<phase>.md`。
   - **每完成 1 个微任务，必须立刻运行对应 `pnpm test <target>` 与 `pnpm typecheck` 确认绿灯**，再推进下一个微任务。禁止把所有代码一次性写完再统一排错。
   - 若某单测连续修复 2 轮未收敛，立即切换 `ff-debug` 打印最小复现输入输出定位根因；涉及大批量分词、EPUB 拆章或 816 份文件清洗吞吐时加载 `ff-perf`。
3. **穷举式堆量测试网（80–120 条用例/阶段，以量筛错）**：
   - 严禁只写 3–5 条走过场单测！每个阶段必须编写结构化测试夹具 **`tests/fixtures/flash-<phase>-*.json`** 与测试套件 **`tests/flash-<phase>-*.test.ts`**，覆盖：正常路径、边界值（空串/超长/并发/超时/临界毫秒）、畸形输入、权限矩阵（guest/member/curator/admin/参赛 admin）、外键违规正反断言及 D73 休眠表零读写断言。
   - **严禁写任何 `TODO`、`@ts-ignore`、`as any` 或空壳函数敷衍交差**；若发现 `packages/contracts/` 确实缺漏字段，立即暂停并在汇报中向人类提出在 `main` 补齐。
4. **强制「Flash 二轮自检」与全仓双门禁（`pnpm verify` + `pnpm build`）**：
   - 当本阶段所有微任务完成后，必须依次跑通全仓门禁 **`pnpm verify`**（`format:check` + `lint` + `typecheck` + `test` + `db:fk-check`，Windows 零临时目录清理警告）**且** **`pnpm build`**（Turbopack 生产构建 + `phase0-csp.mjs` 哈希收口 100% 零报错）。
   - **在提交前，强制执行一轮独立自审**：逐条对照本文件 §2 的 12 条 V6 P0 铁律（I-01 ~ I-12）与当期规格验收标准逐项核查自己刚写的代码（特别是 SQL 条件、Cookie 清理、响应头、`getSession()` 调用点、不可变 `slug`、`reviewer_user_id` 零泄露、D73 休眠拦截），发现违背立刻就地修掉并重跑双门禁。
5. **干净中转提交与精确索引交接单 `docs/handoff/relay-flash-to-sol.md`**：
   - 确认无临时调试文件、无硬编码密钥后执行干净提交：`git commit -m "feat(core): <phase> flash full build, exhaustive tests & self-audit"`。
   - 严格按本文件 §4 的固定格式生成/覆写 **`docs/handoff/relay-flash-to-sol.md`**（必须标注高危模块的精确文件路径与核心函数行号范围，方便 6.2 Sol 直接点穴审查），并向人类输出简洁汇报。

## 1. 物理目录所有权硬红线（违反即阻断）

### 1.1 `powlshaw-core` 允许写入路径

- `packages/db/**`（50 表 Drizzle Schema〔42 活跃 + 8 D73 休眠〕、连接工厂、迁移、FTS5 辅助、种子脚本）
- `apps/web/src/proxy.ts`
- `apps/web/src/server/**`（`db/`、`storage/`、`auth/`、`queries/`、`actions/`、`cache/`、`media/`、`proxy/`、`uploads/`、`backup/`、`seo/`）
- `apps/web/src/lib/server/**`（`workskin-sandbox.ts`、`html-sanitizer.ts`、`search-segmenter.ts`、`search-literal.ts`、`xlsx-bridge.ts`、`epub-splitter.ts`、`docx-importer.ts`、`anthology-normalizer.ts` 等）
- `apps/web/src/app/api/**`（全部 Route Handlers；**严禁创建 `/api/media/lore/**`**）
- `apps/web/scripts/{backup-disaster.ts,backup-sovereign.ts,restore-verify.ts,cleanup-expired.ts,import-bundle.ts,verify-migration.ts,db-fk-check.ts,seed-local.ts}`
- `tools/legacy-migration/**`（816 份历史档案只读扫描、清洗、打包 CLI，不进入线上部署包）
- `tests/fixtures/flash-*.json` 与 `tests/flash-*.test.ts`（以及 P7 的 `tests/p7-destructive-drills.test.ts` 脚手架）
- `deploy/chengdu-cold-backup/**` 与 `.github/workflows/{ci.yml,disaster-backup.yml}`
- `docs/handoff/{tasks-flash-*.md,relay-flash-to-sol.md}`

### 1.2 绝对禁区（严禁创建、修改、格式化或删除）

- **严禁触碰 6.2 Sol 专属破防红队资产**：`tests/sol-redteam/**` 与 `tests/fixtures/sol-redteam-*.json`（永远只读！若返工单要求修通红队测试，只能改业务代码，绝对禁止改红队断言）。
- **严禁触碰 UI 领地**：`apps/web/src/app/(prologue)/**`、`apps/web/src/app/(editorial)/**`、`apps/web/src/app/(book)/**`、`apps/web/src/app/bindery/**`、`apps/web/src/app/{layout.tsx,not-found.tsx,error.tsx,global-error.tsx,forbidden.tsx,robots.ts,sitemap.ts,%5Fforbidden/**}`、`apps/web/src/components/**`、`apps/web/src/styles/**`、`apps/web/src/lib/ui/**`、`apps/web/src/config/{site-copy.ts,zone-tokens.ts}`、`apps/web/assets/**`、`apps/web/public/**`、`apps/web/scripts/{build-fonts.mjs,build-tower-plates.mjs,build-paper-grain.mjs,verify-tokens-contrast.mjs}`。
- **严禁私改冻结契约与锁文件**：`packages/contracts/**`、根与子包 `package.json`、`pnpm-lock.yaml`、`apps/web/next.config.ts`、`apps/web/scripts/phase0-csp.mjs` 只读。
- **严禁污染历史源目录**：`E:\Tzimtzum\通向无地\破晓相关` 100% 只读（严禁写临时文件、解压落盘或改名）。
- **严禁越权更新 `docs/handoff/state-core.md`**：该跨端最终指针仅由第二棒 `6.2 Sol` 终审封板后更新。

## 2. V6.0 十二条 P0 铁律与防歪代码/SQL 模板（写前必查、交前必审）

| 编号 | 严禁出现的错误写法（旧版陷阱） | 必须落地的唯一正确模板 / 约束 |
| --- | --- | --- |
| **I-01** | 配置 `experimental.authInterrupts`、写与 `cacheComponents` 冲突的 `export const dynamic`/`runtime`、或漏配 V6 308 跳转 | 锁定 `next@^16.4.5`、`react@^19.3.0`、`cacheComponents: true`（`pnpm build` 必过）；无权页面由 `src/proxy.ts` 首字节 `NextResponse.rewrite(new URL('/_forbidden', req.url), { status: 403, headers })`（物理落位 `app/%5Fforbidden/`，无 5s HMAC 直访返 `404`）；静态 `308` 永久跳转：`/archive → /search`、`/archive/print → /bindery/print`、`/events/:slug/reviews → /reviews/:slug`、`/lore` & `/lore/:path* → /lab` |
| **I-02** | `POST /api/internal/cron/events-tick` 或独立 `cleanup-notifications` | Vercel Cron 仅发 `GET`：实现 **`GET /api/internal/cron/events-tick`**（`CRON_SECRET`）；通知清理并入 **`POST /api/internal/cleanup-expired`**（服务端独立只读核验当日 R2 加密备份存在且校验和完整，再按 `LIMIT 500` 分批清：已读 `>180d`、单用户已读 `>1000` 条、未读 `>365d`、过期会话/限流、`>7d` `staged` 媒体） |
| **I-03** | 在 Server Action 或写 Route Handler 信任 `x-ps-internal-user` 头 | `x-ps-internal-user` 仅限 `<Suspense>` 动态只读渲染验签复用；**所有 Server Actions 与写 Route Handlers 必须直调 `getSession()` 查库验活**；写/清 `ps_session` 同步维护 `ps_logged_in=1`（清除双发 `Max-Age=0`）；上传 presign/commit 必做资源级写授权校验 |
| **I-04** | 在门廊 `'use cache'` 查询内调用 `Math.random()` 或回传总篇数/总字数 | `getPrologueCachedData()`（`'use cache'` + `cacheTag('prologue', 'site-copy:prologue')`）仅返回 `epigraphPool: string[]`（12 句 `「哦，对了，……」`）与 `audioAssetKey: string \| null`，绝不抽随机句、绝不统计总篇数（D69）；前端 SSR 直出 `pool[0]` 并由 CSP 授权 `PROLOGUE_EPIGRAPH_INIT_SCRIPT` 同步替换 |
| **I-05** | 对外媒体路由用 `[workId]`、文件名用 ULID、或私有字节不固定缓存头 | 首次发布或 `submitted_sealed` 后 **`works.slug` 永久不可变**；`/api/media/works/[workRef]/[file]` 与 `/api/private/work-state/[slug]` 仅接受不可变 `works.slug`；正式文件名全用 **`<crypto.randomUUID()>.<ext>`**；R2 私有预签名 GET 强制固定 `response-cache-control=private, no-store` |
| **I-06** | 提问箱允许未登录投递，或在 `askbox_items` 建废弃列 `muted_for_author_ids_json` | 仅限登录 `member` 投递（`sender_user_id NOT NULL`）；**严禁建 `muted_for_author_ids_json` 列**；抽屉/`/inbox`/RSS 全链路实时 `NOT EXISTS (SELECT 1 FROM askbox_mutes m WHERE m.author_id = :authorId AND m.muted_user_id = askbox_items.sender_user_id)`，被屏蔽者投递仍返 HTTP `200` |
| **I-07** | `submitted_sealed` 封存稿对参赛 `admin` 放行 | `submitted_sealed` 截稿前仅放行关联作者与**非参赛 `admin`**；参赛 `curator` 与参赛 `admin` 未揭面期一律触发利益冲突锁（真 `403` 或盲态只读）；`prep → writing` 启用 `stage_anonymous` 时强校至少 1 名非参赛托管结算人 |
| **I-08** | 共读 SQL 用 `concluded_members_readonly` 短路慢读成员 | 列名为 `reading_books.status <> 'taken_down'`；章节页、插图、气泡、全站检索四处**原封不动复用同一双分支 SQL**：`book.status <> 'taken_down' AND ((enrollment.user_id IS NULL AND book.access_mode = 'concluded_members_readonly') OR (enrollment.user_id IS NOT NULL AND (enrollment.spoiler_lock_enabled = 0 OR chapter_index <= enrollment.last_chapter_index)))` |
| **I-09** | 实现 `lore.mode`、建 `/_lore-teaser` 或 `/api/media/lore`、或写入 8 张 D73 休眠表 | **`D73` 全栈延后守卫**：8 张休眠表（`lore_*` 4 + `event_participations`/`rule_snapshots`/`event_match_groups`/`event_match_votes` 4）仅保 Schema 结构、V6.0 **零读写入口**；无 `lore.mode`、无 `/_lore-teaser`、无 `/api/media/lore/*`、无 `doc_type='lore'`；`/lore*` `308 → /lab`，`/lab/*` 返 `404`；`events.capabilities_config_json` 服务端保存时仅允许显隐、线下关键词与可选创作谈纪要帖 `talkSummaryThreadId`，拒绝一切实验维度 |
| **I-10** | `reviews.judge_id` 设为 `NOT NULL`、对外泄露 `reviews.reviewer_user_id`、或允许换名重复刷票 | `event_judges.user_id`、`comments.user_id`、`review_postscripts.user_id`、`reviews.judge_id`、`reviews.reviewer_user_id` 全部为 **`NULLABLE FK ON DELETE SET NULL`**；建齐三张**部分唯一索引**：`uniq_event_judge`（`WHERE user_id IS NOT NULL`）、`uniq_reviews_submission_judge`（`WHERE submission_id IS NOT NULL AND judge_id IS NOT NULL AND deleted_at IS NULL`）与 `uniq_reviews_submission_vote ON reviews(submission_id, reviewer_user_id) WHERE submission_id IS NOT NULL AND reviewer_user_id IS NOT NULL AND pass_vote IS NOT NULL AND deleted_at IS NULL`；**`reviews.reviewer_user_id` 严禁出现在任何 DTO/HTML/`.xlsx`/主权归档中** |
| **I-11** | `margin_bubbles.target_type` 仅支持 2 种值 | 必须支持 **`'work' \| 'work_chapter' \| 'book_chapter'`**，消除多章原创作品段落索引碰撞 |
| **I-12** | 揭面依赖不存在的检索队列表；单字检索退化给 FTS MATCH | `works.needs_search_reindex = 1` + `after()` 分批回写 `search_documents_fts` + `events-tick` 兜底；FTS5 跨句哨兵统一 **`_s_`**；单字/纯符号查询走真实参数化转义 `% _ \` LIKE 路径并共用 ACL 过滤 |

## 3. 分阶段高约束施工详单（P1 → P7）

### 【P1】50 表底座（含 V6 增量列）、FTS5、首字节门禁、双模三桶与加密灾备

> **现有 `feat/core`（`a71ac1a`）P1-V6 增量对齐指令**：`feat/core` 已完成 V5.10.1 P1 全量实现与返修（350 条测试全绿）。在 `git rebase main` 后，无需重写已有 50 表/租约/灾备/字面检索，只需按下列 **V6 增量清单**定点补齐并跑绿双门禁：
> 1. **迁移 `0003_v6_delta.sql` 与 Drizzle Schema 同步**：`works` 增 `motif_tag TEXT NOT NULL DEFAULT ''`；`event_tracks.track_variant` 增 `'literary'`；`reviews` 改 `judge_id NULLABLE ON DELETE SET NULL`、增 `judge_display_name TEXT NOT NULL DEFAULT ''` 与 `reviewer_user_id TEXT NULLABLE FK → users.id ON DELETE SET NULL`、更新 `uniq_reviews_submission_judge`（加 `AND judge_id IS NOT NULL`）并新增部分唯一索引 `uniq_reviews_submission_vote`；`salon_posts` 增 `channel TEXT NOT NULL DEFAULT 'threads'`、`referenced_work_ids_json TEXT NOT NULL DEFAULT '[]'`、改 `prefix_tag NULLABLE` 及索引 `idx_salon_posts_channel_act`；`bulletins` 增 `detail_markdown TEXT`、`detail_html TEXT`；
> 2. **路由与门禁对齐 V6（`src/proxy.ts` & `src/server/proxy/gate.ts`）**：移除 `/_lore-teaser` 重写与 `lore.mode` 逻辑；新增静态永久 `308`（`/archive → /search`、`/archive/print → /bindery/print`、`/events/:slug/reviews → /reviews/:slug`、`/lore` & `/lore/:path* → /lab`）；校验 `/lab/:sub+` 绝不误放行；
> 3. **清理 D73 延后端点与脱敏加固**：删除 `apps/web/src/app/api/media/lore/[universeId]/[file]/route.ts` 及 `media/access.ts`、`search-literal.ts`、`seed-local.ts` 中的 `lore.mode` / `lore` 活跃分支；新增 `GET /api/media/prologue/audio`（支持 `Range` 读 `prologue.audio_asset_key` 或静态音频回退）；`backup-sovereign.ts` 严格剥离 `reviews.reviewer_user_id`；`db-fk-check.ts` 保持 50 表全检零违例与 Windows 零清理警告；
> 4. **更新 Flash P1 测试网**：移除旧 `lore.mode` / `/_lore-teaser` 断言，补充 V6 增量列、`uniq_reviews_submission_vote`、V6 `308` 跳转、D73 8 表休眠护栏与 `reviews.reviewer_user_id` 脱敏断言，跑通 **`pnpm verify` + `pnpm build`** 后更新 `relay-flash-to-sol.md` 交 Sol 终审封板。

- **必读规格**：`docs/superpowers/specs/v6/01-platform.md`（全文）、`00-master.md`（§4–§6）、`03`–`09` 各篇 `§5 数据`。
- **完整 V6.0 P1 终态验收范围**：
  1. `packages/db` 全部 50 张表（42 活跃 + 8 张 D73 休眠表）含全部 V6 增量列与约束、`PRAGMA foreign_keys = ON; WAL`、`db-fk-check.ts`、`seed-local.ts`（含 `prologue.audio_asset_key = null`，无 `lore.mode`、`wander.almanac_seed` 与退役的 `wander.etching_pool`）；
  2. 双列保序 FTS5 分词器（`_s_` 哨兵）+ 单字/纯符号真实参数化 LIKE 检索（与主检索共用 ACL）+ `/api/health`；
  3. 双模三桶存储 + `upload_jobs` 资源级写授权、`330s` 租约、Fencing Token 与安全清理 + 媒体路由（`/api/media/works/[workRef]/[file]`、`/api/media/prologue/audio`、`/api/private/media/books/[bookId]/[file]`、`/api/private/media/drawer/[userId]/[file]`，私有 GET 固定 `response-cache-control=private, no-store`）；
  4. `src/proxy.ts` 首字节门禁（`app/%5Fforbidden/` 5s HMAC、V6 `308` 重定向、双清 Cookie、Fail-Closed 503）+ `/api/internal/revalidate` + `cache.pending_tags`；
  5. 三层加密灾备（`backup-disaster`、`backup-sovereign`〔剥 `reviewer_user_id`〕、`restore-verify` 真实解密空库空桶 50 表/FK/FTS/媒体 SHA-256 校验、`cleanup-expired` 独立验校门闩）与冷备/CI 配置。
- **交接单重点标注给 6.2 Sol 审查的锚点**：`packages/db` `0003_v6_delta.sql` 与部分唯一索引、`src/proxy.ts` & `gate.ts` V6 跳转与去 Lore 边界、`backup-sovereign.ts` 剥离 `reviewer_user_id`、`pnpm build` 生产构筑验证。

### 【P2】身份与 13 平面马甲隔离、PostCSS `ws-` 沙盒、作品 `motif_tag` 与文末四向回链

- **必读规格**：`v6/03-identity-authors.md`（§3.1–3.2, §4 R1–R3, §5, §6）、`v6/04-works-studio.md`（全文）。
- **推荐微任务拆解顺序**：
  1. **微任务 2.1 — 身份鉴权、双层防 DoS 与账号生命期**：`scrypt`、`invite_codes` 原子核销、15m 重置口令、自助改密、`auth_rate_limits`（`user_ip` + `ip`）、`action_rate_limits`、`suspended`/`deactivated` 短事务清会话/口令/RSS 令牌并驳回待审认领、双清 `ps_session` & `ps_logged_in=1`。
  2. **微任务 2.2 — 多笔名、13 平面隔离、历史认领与个人主页查询**：`public_grouped`/`strictly_isolated` 切换与 `author:<slug>` 联动刷新；13 暴露面零泄露；`GET /api/private/author-ownership/[slug]`（`withPrivateNoStore()`）；历史认领部分唯一索引并发保护；**个人主页「评议专栏」查询严格过滤 `reviews.judge_id IS NOT NULL`（排除 `06` 自由署名未绑定评议）**。
  3. **微任务 2.3 — PostCSS `ws-` 沙盒与 HTML 消毒器**：双向 `ws-*` 重写防 Tailwind 类名逃逸；构建期直接 `.work-skin-canvas` 作用域化；剥离禁用 `@` 规则与 `:has()`/`[data-theme]`/`[class*="ps-"]`；`position: fixed` 降级、`z-index` 钳制 `[-1, 20]`、`blur <= 12px`、`url()` 限本篇 `/api/media/works/<thisWorkSlug>/*`；`follow_site` 单写 `color` 告警。
  4. **微任务 2.4 — `.docx` 导入、分章/草稿/修订、`motif_tag`、四向回链、只读预览/源码门禁/邻篇与 D22 下架**：支持 `works.motif_tag`（`<= 16` 字）与 `typography_config_json.shareCustomCssSource`（默认 `false`）；`work_chapters` / `work_revisions` / `work_drafts` + `works.version` 乐观锁；首次发布或 `submitted_sealed` 锁死不可变 `works.slug`；15m 误发撤回与 D22 短事务级联收拢（覆盖 `search-facets`、`reviews:<eventId>`、`salon`、`wander`、`home`、`feed` 等 V6 `cacheTag`）；**单篇文末四向互文回链查询**（归属卷册、当届 `/reviews/[eventSlug]` 计数、反查 `salon_posts.referenced_work_ids_json` 且按当前身份严滤 `members_only` 帖、点格子聚合）；**`D75` 增补**：实现 `GET /api/works/[slug]/preview`（调用 `toWorkHoverPreviewDto`，`members_only` 仅登录可见并附 `withPrivateNoStore()`，拒收 ULID 与未释放稿）、`rawCustomCssSource` 严格经 `toPublicCustomCssSource` 仅向作者显式勾选 `shareCustomCssSource === true` 且已揭面公开作品输出（默认拦截防隔离马甲 CSS 注释掉马）、卷内前后邻篇 `adjacentNavigation` 在盲审期严格按 `SHA256(event_id + work_id)` 确定性乱序（严禁按 `created_at`/`initial_submitted_at`）；单层扁平 `comments` 与 `GET /api/private/work-state/[slug]`。
- **Flash 堆量测试网最低标准（≥ 100 条用例）**：含 `≥ 80` 条 `workskin-sandbox` 消毒向量、个人主页不聚合自由署名评议断言、`motif_tag` 边界、四向回链 `members_only` 防泄露、并发邀请码、409 乐观锁、15m 撤稿与 D22 级联测试。

### 【P3】816 份历史作品真迁移、门廊/首页/空房间候选池、`/search`（吸收 `/archive`）与动态 OG

- **必读规格**：`v6/10-legacy-migration.md`（`--phase=works` 与文学时钟）、`v6/09-home-archive-discovery.md`（全文）。
- **推荐微任务拆解顺序**：
  1. **微任务 3.1–3.3 — `tools/legacy-migration` 与本地两轮真库演练（`--phase=works`）**：只读扫描 `E:\Tzimtzum\通向无地\破晓相关` 816 份文件（跳 `~$` 锁文件、第 9 届 8 份词频表、加密 `.rar.hxd`；`node-unrar-js` `GB18030` 解包第 4 届 `.rar`；OOXML 文本框/公式/脚注；外文段标 `lang`；PII 高低危深扫零残留；第 1–9 届保留旧赛道，第 10 届兼容 `'literary'`；历史 `works.motif_tag = ''`；历史实验活动作品按普通活动文集导入，**不导 `rule_snapshots` / `event_participations`**；`网站残骸.xml` 归一化 301 重定向、拍平旧评、独存公告入 `salon_posts(channel='threads', referenced_work_ids_json='[]')`；生成带确定性 `workId` 的 `literary-clock.json`）。在本地 `.local-data/local.db` 连跑两轮直至 `verify-migration.ts` 100% 全绿且高危 PII === 0。
  2. **微任务 3.4 — 门廊、首页、空房间候选池、`/search` 高级筛选、RSS、Sitemap 与管理配置 Action**：
     - `getPrologueCachedData()`（遵守 I-04，仅返回 `epigraphPool` + `audioAssetKey`，无总篇数）；
     - `getHomePageData()`（无总篇数/总字数，含 `bulletins.detail_html` 手风琴与 `works.motif_tag`）；
     - `getWanderPoolData()`（`cacheTag('wander')`，仅纳 `published` 且 `is_revealed = 1` 纯文字片段，无黄历与铜版图库）；
     - `getSearchDirectoryWorks(filter)`（承接原 `/archive` 全部 AO3 `include/exclude` 筛选 + `motifTag` 筛选；`exclude_author` 强制 `NOT EXISTS (... AND wa.is_revealed = 1)` 防隐名差值反推；支持 `?track=` 兼容）；
     - `GET /api/literary-clock`、`/api/feed/{works,salon,authors/[slug]}`、`getSitemapEntries()`（D05 五白名单 + `allow_robots_index = 1`）、文案/短句池/音轨/公告保存 Actions。
  3. **微任务 3.5 — `GET /api/search`（6+1 分组）与 `GET /api/og`**：
     - `GET /api/search`：返回 **6 个公开/受控分组**（`works` / `authors` / `reviews` / `essays` / `salon` / `book_chapters`，**无 `lore`**）+ 登录态 `my_bubbles` 私有分组，严滤未揭面真名、隔离马甲与共读剧透；
     - `GET /api/og`：Satori `1200×630` 宣白月晕 `#F9F8F5` 迷你封面 + 冷僻字分片兜底 + 私有/封存素笺 `withPrivateNoStore()`（注意遵循 `cacheComponents` 兼容规范，不违规导 `runtime` 导致 `pnpm build` 失败）。
  4. **微任务 3.6 — 合订本数据拉取与竖排归一化（`src/lib/server/anthology-normalizer.ts`）**：公开合订本批量取稿（仅 `visibility = 'published'`、剥自由 CSS、`quiet_poetry` 竖排诗归一化居中横排、插图 CORS 安全源），为 P3 `/search` 建书篮与 P6 全站四入口挂载打好统一后端。
- **Flash 堆量测试网最低标准（≥ 85 条用例）**：两轮迁移幂等 + PII 零残留、`exclude_author NOT EXISTS` 反推测试、6+1 分组检索测试、空房间候选池零未揭面/私有泄露、合订本归一化与非公开过滤、`/api/og` 测试。

### 【P4】正赛/活动循环卷宗底座、独立 `/reviews` 自由署名评议、双轨 `.xlsx`、提问箱与历史评议迁移

- **必读规格**：`v6/05-events.md`（全文）、`v6/06-reviews-askbox.md`（全文）、`v6/10-legacy-migration.md`（`--phase=reviews`）。
- **推荐微任务拆解顺序**：
  1. **微任务 4.1 — 正赛与常规活动状态机、循环卷宗查询与盲审封堵（`D73` 收口）**：
     - 有向状态机（`prep → writing → review → talk → archived`）、UTC 毫秒截稿守卫、`events.version` 乐观锁、`GET /api/internal/cron/events-tick`（`GET` + `CRON_SECRET`）；
     - 盲审 5 类侧信道封堵与参赛 `admin`/`curator` 利益冲突锁；`prep → writing` 校验至少 1 名非参赛托管结算人；揭面事务置 `is_revealed = 1` + `answered_held → answered_public` + `needs_search_reindex = 1` + `after()` 回写 FTS5；
     - **D73 强校验与创作谈纪要关联（`D75`）**：创建/更新活动调用 `@powlshaw/contracts` `validateEventCapabilities`，放行可选 `talkSummaryThreadId` 并在 `toEventDto` 投射，服务端明确拒绝一切延后实验维度；支持第 10 届起 `'literary'` 无分类主赛道与 `CycleWheel` 卷宗连续查询（无轮次分页 Tab）。
  2. **微任务 4.2 — 独立评议 `/reviews` 查询与自由署名写评、重评阈值、跨篇引述与双轨 `.xlsx`**：
     - `/reviews` 总览查询（按 `powlshaw_main` / `special_event` 分组计数，绑定 `cacheTag('reviews-index')`）与 `/reviews/[eventSlug]` 单场双模态聚合查询（含 `extractReviewExcerpt` 60–85 字摘句、`canRenderVerticalShortReview` `<= 36` 字标记、截稿前 `submittedWorkSlugs` 驱动防从众折叠、以及依托 `review_citations` 聚合的 `hotCitedParagraphs` 高频引述段落提示，`D75`）；
     - **自由署名写评与静默防自投/防刷票**：接收 `judgeDisplayName`（1–32 字）+ `bindPublicJudgeProfile`（默认 `false` 使 `judge_id = NULL`），服务端静默写入 `reviewer_user_id = session.user.id`；依 `isLongReviewWordCount`（**`>= 240` 字或当轮前 25%**）置 `is_long_review`；防自投比对 `reviewer_user_id` 与目标作品全部作者（含 `strictly_isolated` 马甲）且报错不掉马；依靠 `uniq_reviews_submission_vote` 阻止同一账号换名对单篇重复投 `pass_vote`；**对外一切 DTO 严禁序列化 `reviewer_user_id`**；
     - 独立表 `review_seconds`、单层 `review_postscripts`、`review_citations` 重定位与双轨 `xlsx-bridge.ts`（`_ps_meta` 严禁存 `user_id` 或 `reviewer_user_id`、公式注入防累加无损往返）。
  3. **微任务 4.3 — 和纸提问箱与实时 Shadowban**：仅登录 `member` 投递、全局 `<= 10/h` + 单目标 `<= 3/d`（第 4 条 `429`）、I-06 `NOT EXISTS (askbox_mutes)` 实时过滤、合写乐观锁。
  4. **微任务 4.4 — 历史 50 份评议 `.xlsx`（4,697 条评语）与第 3 届 `.txt` 迁移（`--phase=reviews`）**：同步回填 `judge_display_name`、`reviewer_user_id = NULL`、按 `>= 240` 字/当轮前 25% 置 `is_long_review`，两轮幂等全绿。
- **Flash 堆量测试网最低标准（≥ 95 条用例）**：状态机与盲审白名单、D73 非法实验维度 400 拦截、自由署名零 `reviewer_user_id` 泄露与换名重复投票拦截、`>= 240`/前 25% 重评与 60–85 摘句断言、ExcelJS 三轮往返、提问箱 Shadowban 与历史 4,697 条评议两轮幂等导入。

### 【P5】流式 EPUB 拆章、四入口双分支防剧透、共读气泡、私密抽屉与站内信箱

- **必读规格**：`v6/07-reading.md`（全文）、`v6/03-identity-authors.md`（§3.3, §4 R4, §5, §6）。
- **推荐微任务拆解顺序**：
  1. **微任务 5.1 — `epub-splitter.ts` 流式拆章与版权下架**：`fflate` 流式解析、拦 `META-INF/encryption.xml` DRM、`#fragment` 切章、`sharp` 剥 EXIF 并写固有 `width`/`height` 与 `is_bright`、重拆章保 `reading_chapters.id`、`copyright_basis` 必填、`status = 'taken_down'` 0 秒四通道阻断；本地导一本公版测试 EPUB 样书。
  2. **微任务 5.2 — 报名、单调进度合并与四入口双分支防剧透**：报名写入 `reading_enrollments`（支持选隔离马甲、默认 `spoiler_lock_enabled = 1`）；`sendBeacon` 进度服务端单调取 `MAX`；章节页、插图、气泡、`/api/search` 四入口共用 I-08 双分支 SQL；公开 `/reading` & `/reading/[slug]` 缓存零报名用户名单，私有进度矩阵隔离输出。
  3. **微任务 5.3 — 双轨气泡（含整章总批 `D75`）与长篇书评**：`margin_bubbles` 三目标类型与整章总批哨兵 `CHAPTER_NOTE_PARAGRAPH_INDEX = -1`（跳过 W3C 重绑定，与段内气泡完全共享 I-08 双分支防剧透 SQL 与 `taken_down` 0 秒阻断）、进度同步兼容向前顺推并集 `MAX` 合并、`rebindTextAnchor` 重绑、独立表 `margin_bubble_replies`/`reactions`、`reading_essays` 公开引文 `<= 1000` 字拦截与 `max_spoiler_chapter_index` 折遮。
  4. **微任务 5.4 — 私密抽屉、站内信箱与通知 RSS**：私密抽屉（`withPrivateNoStore()`）、`notifications` 触发器（`excerpt <= 100` 字，脱敏隔离马甲、隐名态与自由署名账号）、`/api/private/inbox/summary` 与个人/单笔名隔离通知 RSS。
- **Flash 堆量测试网最低标准（≥ 85 条用例）**：DRM/宽高/保 ID、四入口防剧透全矩阵、乱序进度不倒退、1001 字拦截、20 并发气泡回应、通知与 RSS 脱敏测试。

### 【P6】公共讨论室（`NOTES / THREADS`）、自动作品引用生态与 `/lab` 静态总厅支撑

> **V6 合并说明（`D73`）**：原 V5 的 P6a（五维特活引擎/BP 对决/规则表导入）与 P6b 世界观共创馆均已延后至 `deferred/lab-deferred.md`。本阶段聚焦 `08` 讨论室双子页完整后端与 `/lab` 静态护栏。

- **必读规格**：`v6/08-salon-lore.md`（全文）、`v6/09-home-archive-discovery.md`（§3 R2 合订本全站挂载复核）。
- **推荐微任务拆解顺序**：
  1. **微任务 6.1 — 讨论室双频道查询与发布（`src/server/{queries,actions}/salon`）**：
     - 支撑 `/salon` 门廊双舱（5+7 `NOTES` / `THREADS`）、`/salon/notes`（含月度时间刻度聚合）、`/salon/threads`（按 `referenced_work_ids_json` 长度实现智能筛选 `all | single_work | anthology | free` 与排序）及 `/salon/threads/[id]`（`#01/#02` 楼层序、`只看楼主` 过滤）；绑定 `cacheTag('salon')` / `cacheTag('salon:notes')` / `cacheTag('salon:threads')`；
     - **自动作品引用提取**：保存/编辑时服务端解析正文 `@作品链接` / `[[作品名]]` / `/works/[slug]`，核验作品可见性与 `is_revealed = 1` 后去重写入 `salon_posts.referenced_work_ids_json`（单篇摘句同步写 `source_work_id`）；引用 1 篇自动聚合公开作品微匣计数，引用 `>= 3` 篇输出公开合订本列表；反向同步供给 `04` 单篇文末四向回链；
     - 安全红线：未揭面作品禁公开摘句、共读章节摘句严禁发 `public` 公开流、源作品 D22 下架 O(1) 级联降级、30m 编辑窗口、物理单层 `salon_replies`（二级 `400`）、含回复软删占位、`salon_replied` 通知。
  2. **微任务 6.2 — `/lab` 静态护栏与合订本全站四入口批量复核**：
     - 核验 `/lab` 零业务 DB 查询（纯读 `site-copy` + `cacheTag('lab')`），`/lore*` `308 → /lab`、`/lab/*` 返 `404`；
     - 核验合订本批量拉取接口无缝支持来自正赛、活动、个人主页、`THREADS` 书单（`>= 3` 篇）与 `/search` 的任意公开 slug 列表，导出前二次实时剔除 `members_only`/`draft`/`submitted_sealed`。
- **Flash 堆量测试网最低标准（≥ 80 条用例）**：`NOTES` 无标题 / `THREADS` 必填标题校验、自动解析 1 篇微匣与 `>= 3` 篇合订本提取、未揭面/共读章节禁公开流、源作品 D22 下架同时降级讨论帖与单篇回链、31m 编辑拦截、`/lab/*` 404 与 8 张休眠表零写入断言。

### 【P7】云端真环境压测脚手架与历史档案上云导入

- 在人类配置好真实 Preview 云端凭据（Turso Cloud + Cloudflare R2 三私有桶 + 成都节点）后：
  1. 编写 `tests/p7-destructive-drills.test.ts` 完整可运行测试脚手架（覆盖四项破坏性演练的前置造数、接口调用与清理钩子）；
  2. 执行全量 816 份历史档案上云导入（`--phase=works` → `--phase=reviews` 两阶段）与云端五闭环基础冒烟，跑通 `pnpm verify` + `pnpm build` 后提交并更新 `relay-flash-to-sol.md` 交 6.2 Sol 主导破坏性压测终审。

## 4. `docs/handoff/relay-flash-to-sol.md` 强制输出模板

每阶段结束前，必须按此精简结构覆写 `docs/handoff/relay-flash-to-sol.md`（总字数控制在 1200 字内）：

```text
# Relay Handoff: ds4.1flash → GPT-6.2 Sol

- **当前阶段**: P<X>
- **分支与最新 Commit SHA**: `feat/core` @ `<COMMIT_SHA>`
- **双门禁状态**: `pnpm verify` PASS（测试总数 `<N>` 条） / `pnpm build` PASS

## 1. 高危模块精确审查索引（请 Sol 优先精读）
- `<文件路径>:<起始行-结束行>` — <职责与核心不变量说明>
- ...（仅列 3–6 个最核心安全/事务/SQL/AST 文件，不列机械 CRUD）

## 2. 常规与外围变更文件汇总（已通过 Flash 堆量测试）
- `<目录或文件路径>`（<一句话摘要>）

## 3. V6.0 十二铁律二轮自检打勾表
- [x] I-01 ~ I-12 中本阶段涉及项逐条写明验证方式与结果（不适用项标 N/A）

## 4. 建议 6.2 Sol 重点破防红队的 3–5 个风险靶点
1. ...
```

## 5. 承接 6.2 Sol 退回修改单（`docs/handoff/sol-rework-ticket.md`）快速返工协议

当 6.2 Sol 在终审时发现大面积机械性缺陷并生成 `docs/handoff/sol-rework-ticket.md` 时：

1. 逐条读取 `sol-rework-ticket.md` 里的文件路径、行号、修改要求与验收命令；
2. **严禁修改 `tests/sol-redteam/**` 与 `tests/fixtures/sol-redteam-*.json`**，仅修改业务代码与 Flash 自身测试；
3. 逐条改完并跑通 **`pnpm verify` 且 `pnpm build`**（含 Sol 已锁死的红队测试全部转绿）；
4. 提交 `fix(core): <phase> resolve sol rework ticket`，在 `relay-flash-to-sol.md` 顶部追加「返工单已全部清零」及新 Commit SHA，交还 6.2 Sol 快速终审封板。
