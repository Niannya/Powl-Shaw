# PowlShaw（破晓）仓库工程契约与现网基线（V6.0+）

> **真相源与历史归档（2026-12-25 全面同步）**
> - **全站规格真相源**：`docs/superpowers/specs/v6/00-master.md` 至 `10-legacy-migration.md`（**以现网 `https://powlshaw.com` `v0.3.0` 实态与 `D76–D96` 修订为最新唯一基线**）。
> - **全平台阅读器 V3 演进规格（Tauri v2 五端统一 · 已拍板并全量落地 `apps/client`）**：[`docs/specs/client-v3/`](docs/specs/client-v3/)（`powlshaw-v3-product-and-visual-design.md`、`powlshaw-v3-tauri-architecture-and-roadmap.md`、`b0-alignment-addendum.md`）。
> - **移动阅读器 V2 演进规格（V2.3 统合终审版 · `v0.3.0` 覆盖升级基线）**：[`docs/specs/mobile-reader-v2/README.md`](docs/specs/mobile-reader-v2/README.md)（`handoff.md`、`visual-system.md`、`design.md`、`spec.md`、`tasks.md`、`release-checklist.md`、`optimization-backlog-and-next-steps.md`；现网 V1 壳历史规格见 [`docs/specs/mobile-app/spec.md`](docs/specs/mobile-app/spec.md)）。
> - **现网发版与历史演进流水（`2026-12-13`–`2026-12-23`，`v0.2.5`–`v0.2.12+`）**：归档至 [docs/handoff/CHANGELOG-BASELINE.md](docs/handoff/CHANGELOG-BASELINE.md)（按需查阅，不常驻上下文）。
> - **延后禁建备忘**：`docs/superpowers/specs/v6/deferred/lab-deferred.md`、`docs/superpowers/specs/v6/deferred/v6.1-roadmap.md`（**未拍板前禁止实现**）。
> - **只读历史对照**：`docs/superpowers/specs/v5/` 及已退役 P1–P7 剧本（`docs/handoff/{OPERATOR-RUNBOOK,DS41FLASH-EXECUTION-SPEC,SOL62-EXECUTION-SPEC,CARBON-EXECUTION-SPEC,tasks-flash-*}`）。

## 当前基线速览（`V3` 候选 · 迁移 `0016` · 65 表 · 免费额度红线）

- **单主线演进与免费运营约束**：P1–P7 双 worktree 已彻底退役；全栈修复与迭代统一在主仓 `main` 推进并执行 `pnpm verify` + `pnpm build` + `verify-tokens-contrast.mjs`（**2,924 项**：Web + 移动端 404 组 + V3 客户端 19 文件，0 违规）+ `fonts:verify` + `assets:verify` + `verify-v3-zero-demo.mjs` 门禁。所有方案严守 **Vercel Hobby / Turso Free（5 亿读 / 1,000 万写）/ Cloudflare R2 Free** 零超额约束（`v0.2.11` 读/写行治理、`v0.2.12` `tests/turso-sql-compatibility.test.ts` SQL 兼容守卫与 `v0.3.0` / V3 移动同步有界清理）。
- **数据库与发版基线**：全库 **65 张表**（57 活跃 + 8 `D73` 休眠，5 张 `WITHOUT ROWID`），迁移至 `0016_mobile_native_v3.sql`（`0000`–`0016` 只追加兼容，并已同步维护 `server/backup/bundle.ts` `WITHOUT ROWID` 读取与恢复）；每次正式发版同步修订生产库 `bulletins` 表 `bulletin-site-changelog` 置顶日志（`apps/web/scripts/sync-changelog-bulletin.ts --apply` 或 `/desk/admin/bulletins`），双端壳共用 `apps/web/src/config/mobile-releases/<version>.json`。
- **现网实态与最新决策速记（`D76–D96`）**：
  - **`D92` 全仓去盲审（已上线 `v0.2.10`）**：全站彻底移除盲审封存、`is_revealed` 盲审查询拦截、`conflicts.ts` 利益冲突锁、`SHA-256` 邻篇乱序、双步揭面 UI 与匿名评论入口；**严格保留非盲审护栏**：`draft` / `pending_review` / `members_only`、历史 `submitted_sealed` 非公开不可被非作者管理员上传覆盖、永久不可变 `works.slug`、`claimed_by_user_id IS NOT NULL` 未认领笔名保护、正文手动 `[黑幕]`（`has_heimu_spoiler`）与 `D85` `reviews.reviewer_user_id` 零暴露。
  - **`D93` 全站取消自动章节剧透锁与强制折遮框（已全量落地 `v0.3.0`）**：Web 与 App 统一取消自动章节防剧透锁、目录未读章气泡密度隐藏与长评/批注强制折遮框（`dto/reading.ts`、`ReadingBookClient`、长评详情同步清折遮，保留 `has_spoiler_warning` 为不抹正文的一行直白提示「作者提示：本文包含关键剧情剧透」）；共读新章**默认直接显示他人批注**（不再隐藏首读批注，`workbench.ts` 保留首帧并行拉取 `listMarginBubbles()` 并配不透明读者筛选键），并提供直白的手动 **「隐藏批注 / 显示批注」** 开关且 **按书记忆**（切换章节不重置；App 存本地 `preferences(target_kind='book')` 并随 BYOS 同步，Web 存按书 `localStorage`）；**严禁误删**：`reading_books.status = 'taken_down'` 0 秒版权下架、正文手动 `[黑幕]`、`private_self` 本人可见、`paragraph_index = -1` 整章批注、`public` 书评引文 `<= 1000` 字。
  - **`D94` 共读书目三态解耦与结营补报名（已全量落地 `v0.3.0`）**：严分五类准入谓词（`L/P/E/A`），禁止普通软删混写 `status = 'taken_down'`——① **版权下架（`taken_down`）** 全站 0 秒阻断且 App 联网 `<= 1s` 停读并三阶段清空本机正文/插图/FTS5（仅留本人纯笔记）；② **普通软删（`deleted_at`）** 隐藏公开大厅/搜索与新报名，但**已报名老成员照常读写**；③ **已结营（`concluded`）** 继续开放新成员**补报名共读**并写批注/回复。
  - **`D95` 移动阅读器 V2 本地优先、无加密无租约离线与个人云盘 BYOS（已全量落地 `v0.3.0`）**：Capacitor `8.7.1` 锁定；本地主壳 + 同核 `ReaderHostPort`（方案 C 跨源 iframe 优先 / 方案 A′ 保底，含 5 分钟会话自动续期与安全区视口约束）+ 补丁版 `foliate-js`（MIT，**禁 `allow-scripts`**）+ `PowlShawCommunity/2` 限制型副容器与单层实色 `58px` 融合顶栏；**取消本地内容加密与离线租约**（全部共读书支持整书无限期离线；**禁用捆绑 SQLCipher 的 `@capacitor-community/sqlite` 与已废弃的 `@capawesome/capacitor-file-picker`**，改用标准原生 SQLite 双物理分区 `personal/` vs `accounts/<scope>/` 20 表 + FTS5 `secure-delete=1`）；必保 `EPUB/TXT/MD/CBZ/ZIP/固定版式EPUB`（`<= 512 MiB`），`MOBI/AZW3` 独立门禁，**放弃 PDF**；个人跨设备同步走用户自备 Google Drive（`drive.file`）/ OneDrive（`AppFolder`）不可变 `.ndjson` 批次日志段（破晓侧 `$0`）。`fflate` 已升至 `0.8.4`（修 `CVE-2026-142183`）。
  - **`D96` App V2 视觉终审（`A1–A8`）与交互文案 100% 直白化（已全量落地 `v0.3.0`）**：保留 V6 素纸底色、10 套阅读背景与 `<Icon />`（`1.35px square/miter`）视觉骨相，App V2 全部导航与交互文案采用成熟阅读器直白通用命名（`书架 / 共读 / 社区 / 我的`，阅读底栏 `目录 / 搜索 / 排版 / 笔记·批注`，零文艺修饰），**`404` 组移动端色彩矩阵**纳入自动化对比度门禁（全仓 **2,900 项** 0 违规）。
  - **D76–D91 现网既定规则**：活动五态任意切换、`intake_open` / `review_open` 对前台全账号（含管理员）生效、自由笔名（1–24 字、每篇 1–12 个）不撞名认领、每账号唯一 `/authors/<主页名>`、代收稿按篇认领且上传者非作者、当期 `/powlshaw/current` & `/events/current`（按 `?e=` 切换、五色东京塔仅当期）、展厅 `FOLIOS` 首栏（含个人合集与三阶摘要）+ `NOTES` + `THREADS`（合并「清单」、全板块置顶）、评议风羽线轴/曙绛丝线/四态点阵/纯白读本、独立提问箱 `/askbox`（双作者选择器 + 作品/活动两级联动）、多轮常规活动 `parent_event_id` 合并归档、共读双轨续读（`0013`）+ 前台阅读时长（`0014` 5 分钟合批同步）、全站 6 开源 + 2 系统 + 本地导入阅读字体与 4 套横排书摘图。
  - **现网扉页、视觉与导航实态（`v0.2.12+`）**：扉页 `/` 双门为 `Fly Me To The Dawn`（→ `/home`）与 `共读室`（→ `/reading`，`K1-C`）；外刊 `58px` 单层顶栏（`破晓 POWLSHAW EST. 2017` + `正赛 / 活动 / 共读〔当期书目动态下拉〕 / 实验室〔桌面 6 项锚点下拉，移动折叠〕 / 评议 / 展厅` + `空房间` `/wander` + `提问箱` `/askbox`；右区图标组 + 登录态消息与月窗双环圆头像特许）；首页含 `RC1` 右栏最近评论与 `B2+B2-H2` 置顶公告，并设独立居中单栏 `/bulletins` 双区页；网页四案日间 `L1 / S3-A` 宣纸微光 + 夜间 `N1` 墨砚 & 纯黑 `DK2`（`#0B0B0C / #1D1D21 / #28282E` + `--bg-panel: #242429`）+ 阅读页 10 套独立纸色；静态资源 SW 已升至 `powlshaw-static-v5`；动态 HTML 统一 `connection()` + 每请求 CSP nonce + 内层 `'use cache'`（`export const instant = false`）。

---

## 1. 技术栈版本锁

- **旧仓废弃红线（`D03`）**：原 `v0.3.0` 已清空重建，不做旧代码/旧库迁移；唯一历史数据来源是 `E:\Tzimtzum\通向无地\破晓相关`（只读）。
- **生产架构（`D06`）**：`Vercel Functions`（Node 24 LTS / `sin1` / Fluid Compute）+ `Turso Cloud (libSQL)` 单主区 + `Cloudflare R2` 三私有桶（`staging` / `media`〔含 App 安装包指纹镜像〕/ `backups`）+ 成都只读冷备节点；主站 `https://powlshaw.com`（`www` 308 跳转），经 Cloudflare `Full (strict)` 国内免代理直连。
- **锁定栈与硬规**：
  - `node`: **24 LTS**（`D25`）
  - `next`: **`16.4.5+`**（`cacheComponents: true` / `'use cache'`；**禁** `experimental.authInterrupts`、**禁**在 Route Handler/Page 声明与 `cacheComponents` 冲突的 `export const dynamic` / `export const runtime`；无权拦截统一由 `src/proxy.ts` 重写至 `/_forbidden`〔物理目录 `app/%5Fforbidden/`〕返真 `403`）
  - `react` / `react-dom`: **`19.3+`**（优先 `<ViewTransition>` / `<Link transitionTypes>`，降级桥接用 `Promise + useLayoutEffect(pathname)`，禁隐藏 DOM 持有同名 `view-transition-name`）
  - `tailwindcss`: **v4**（必须 `@theme inline` + `--spacing-*` + 显式锁定 `640px / 1024px / 1280px` 三档断点并清除默认 `768px`；禁普通 `@theme` 静态冻结暗色/多素纸变量）
  - `drizzle-orm` + `@libsql/client` + `zod` + `postcss` + `sharp` + `exceljs` + `fflate@0.8.4` + `@capacitor/*@8.7.1`（锁定 Capacitor 8，不跨版本升 9.x）
- **Next.js 16 内部文档校验**：编写 App Router、`cacheComponents`、`proxy.ts` 或 `<ViewTransition>` 代码前先查 `apps/web/node_modules/next/dist/docs/`（存在时）；编写 HTML / CSS / 客户端 DOM JS 前必先执行 `modern-web-guidance`。

---

## 2. 目录职责与代码检索提示

> 若仓库根存在 `.codegraph/`，优先用 `codegraph_explore`（或 `codegraph explore "<symbol>"`）查符号与调用链，再做精准切片读取。

- **共享契约、数据库与阅读引擎**：`packages/contracts/**`（含 `src/mobile/v3/` 45 路径契约与 `legacy-demo-v1` 指纹）、`packages/db/**`（65 表 Drizzle Schema 与迁移 `0000`–`0016`）、`packages/reader-core/**`（纯 TS 锚点/扫描线/气泡聚类/胶囊几何）、`packages/reader-foliate/**`（锁定 MIT `foliate-js` 与无脚本 `TrustedReaderController`）
- **服务端、边缘撤书与路由接口**：`apps/web/src/server/**`、`apps/web/src/lib/server/**`、`apps/web/src/app/api/**`（含 45 路径全原生 `/api/mobile/*`）、`apps/web/src/proxy.ts`、`apps/revocation-hub/**`（Cloudflare Worker Free + SQLite DO 休眠 WebSocket 撤书推送服务）
- **前端路由、组件、样式与词典**：`apps/web/src/app/(prologue|editorial|book|bindery|legacy-past)/**`、`apps/web/src/components/**`、`apps/web/src/styles/**`、`apps/web/src/lib/ui/**`、`apps/web/src/config/{site-copy,event-copy,studio-copy,zone-tokens}.ts`
- **五端全平台客户端（V3 Tauri v2）与旧版基线**：`apps/client/**`（Tauri v2 Rust 7 核心 Crate + React 19 / Tailwind v4 四栏主壳 + Android 16 KiB Kotlin `SystemChrome` / iOS Swift 插件；规格见 `docs/specs/client-v3/`）；`apps/mobile/**`（`v0.3.0` Capacitor 8.7.1 只读覆盖升级基线）
- **测试、脚本与文档**：`tests/**`、`apps/web/scripts/**`、`docs/specs/**`、`docs/superpowers/specs/v6/**`、`docs/handoff/**`

---

## 3. 绝对不可违背的工程与治理红线（V6.0+）

1. **`proxy.ts`、`cacheComponents` 与重定向边界**：
   - `x-ps-internal-user` 仅在 `<Suspense>` 动态边界内只读复用（禁顶层 Layout 读 `headers()` / `cookies()`）；**所有 Server Actions 与写 Route Handlers 必须直调 `getSession()` 验库**；写/清 `ps_session` 同步维护非 `HttpOnly` Cookie `ps_logged_in=1`；
   - 无权页面首字节 `rewrite('/_forbidden', { status: 403 })`（无有效 5s HMAC 签名公网直访返 `404`）；
   - 永久 `308`：`/archive`→`/search`、`/archive/print`→`/bindery/print`、`/events/:slug/reviews`→`/reviews/:slug`、`/lore` 与 `/lore/:path*`→`/lab`。
2. **门廊 `/` 与 `'use cache'` 解耦（`D66`/`D69`/`D74`）**：创社年份锁定 **`2017`**（`POWLSHAW · EST. 2017`），全站取消总篇数/总字数统计；`'use cache'` 仅缓存 `prologue.epigraph_pool` 与 `prologue.audio_asset_key`，禁在缓存内 `Math.random()`；首帧由 `phase0-csp.mjs` SHA-256 授权的 `PROLOGUE_EPIGRAPH_INIT_SCRIPT` 同步替换；CSP `media-src` 放行 `'self'` 与 R2。
3. **永久地址、私密隔离、去盲审与 D85 评议红线（`D48`/`D71`/`D72`/`D85`/`D92`）**：
   - 全仓已彻底移除盲审规则（`D92`），不再新增或恢复 `is_revealed` 拦截、利益冲突锁、邻篇乱序、双步揭面或匿名评论；
   - 首次发布后 **`works.slug` 永久不可变**；对外媒体统一 `<crypto.randomUUID()>.<ext>`（禁 ULID）；历史 `submitted_sealed` 仍严守非公开不可由非作者管理员上传覆盖；
   - `reviews.reviewer_user_id` **严禁进入任何 DTO、HTML、`.xlsx` 或主权归档**；未绑定公开档案的临时署名评议绝不聚合至个人主页；`isCloudflareProxyIp()` 仅在 `VERCEL=1` 且对端 IP 属 Cloudflare CIDR 时解包 `cf-connecting-ip`。
4. **共读版权下架、三态解耦、取消自动剧透折遮与无加密离线（`D07`/`D53`/`D75`/`D93`/`D94`/`D95`）**：
   - **版权下架不可妥协**：`reading_books.status <> 'taken_down'` 0 秒全通道阻断（章节页/插图/气泡/检索/App 本地缓存联网即清）；普通软删（`deleted_at`）与版权下架严格分离（已报名老成员照常读写）；已结营（`concluded`）开放新成员补报名写批注；
   - **取消自动章节剧透锁与长评强制折遮框（`D93`，Track 2–4 落地）**：不再新建或强化章节锁与折遮框；共读新章**默认直接显示他人批注**，改提供按书记忆（切章不重置）的手动「隐藏批注 / 显示批注」开关，长评保留 `has_spoiler_warning` 为不抹正文的一行直白提示；完整保留作品正文手动 `[黑幕]`（`has_heimu_spoiler`）、`private_self` 本人可见、`CHAPTER_NOTE_PARAGRAPH_INDEX = -1` 整章批注与 `public` 书评引文 `<= 1000` 字；
   - **取消本地加密与离线租约（`D95`）**：App V2 共读书统一整书无限期无加密离线，严禁引入 SQLCipher / `@capacitor-community/sqlite` 或 PDF 解析，依靠标准原生 SQLite 双物理分区（`personal/` vs `accounts/<scope>/`）+ FTS5 `secure-delete=1` + 下架三阶段清理保障隔离。
5. **`D73` 实验室延后与 8 张休眠表**：`/lab` 仅作静态编目总厅（现网展示 **6 项**：5 项待上线 + 1 项策划中 `PawlkMon Go`，**严禁建 `/lab/*` 子路由、`/api/media/lore/*`、`_lore-teaser` 或注册 `lore.mode`**）；`lore_*` 4 表与 `event_participations` / `rule_snapshots` / `event_match_groups` / `event_match_votes` 4 表仅在 Schema 休眠保留（零读写入口）；`events.capabilities_config_json` 拒收一切延后实验维度。
6. **Turso SQL 兼容、Cron、检索、缓存与文案一致性**：
   - 严禁在 SQL 聚合函数内写 `ORDER BY`（如 `json_group_array(... ORDER BY ...)`）或错误绑定参数数量（受 `tests/turso-sql-compatibility.test.ts` 严格守卫）；
   - `GET /api/internal/cron/events-tick`（`CRON_SECRET`）；通知清理并入 `POST /api/internal/cleanup-expired`（受当日 R2 只读备份验校门闩 + `LIMIT 500`）；FTS5 跨句哨兵 `_s_`，单字/符号走转义参数化 LIKE；`cacheTag` 对齐 `01` 注册表；Web UI 文案收口于 `apps/web/src/config/site-copy.ts`，App V2 遵循 `docs/specs/mobile-reader-v2/design.md §2` 直白术语表。
7. **V6 三层白名单策展治理（`D68`/`D74`）**：
   - **Layer 0（刚性底线）**：正文对比度 `>= 4.5:1`、大字/状态图形/`--border-control` `>= 3.0:1`（夜间 `#9E3E37` 仅限静态纯装饰丝框，状态图形取 `#CC6258`；半透明底色与纸晕收口 `tokens.css` 并经 `verify-tokens-contrast.mjs` **1,118 项**审计校验）；`<= 13px` 含中文辅助标签 `>= 12px` + `--font-ui 500`；`color-mix()` 锁 `in oklab`；快照词级 Diff 用 `<del>`+`<ins>` 双编码；禁 `font-weight: 800`、禁业务代码裸引 `lucide-react`（须走 `<Icon />`）、禁 `768px` 孤立断点与 `/\b(?:max-)?md:/`、禁 SaaS 实心大红按钮/彩色圆头像（`D80` 月窗双环头像特许除外）/系统彩色 Emoji；未授权禁下发 `raw_custom_css`；`pointer: coarse` 热区 `>= 44×44px`；尊重 `prefers-reduced-motion: reduce`；`CLS <= 0.01`；
   - **Layer 1（素纸骨相）**：四案网页素纸（`washi / porcelain / dawn / gallery`，日间 `L1 / S3-A` + 夜间 `N1 / DK2` 纯黑）+ 阅读页独立 10 套护眼纸色（`[data-reading-surface="true"]`）+ `"Noto Serif SC"` 首位衬线栈（边注 `Zhuque Fangsong`，6 开源 + 2 系统 + 本地导入阅读字体）+ `ArictiaButton`（`/` 双门保留 `GateFrameButton` `K1-C`）+ `58px` 单层顶栏；
   - **Layer 2（实验舱）**：分区覆盖集中登记于 `apps/web/src/config/zone-tokens.ts` 5 色区（`core / prologue / salon / wander / works`），越界拦截。

---

## 4. 统一验证门禁

- **全仓门禁**：`node apps/web/scripts/verify-tokens-contrast.mjs` **且** `pnpm --filter @powlshaw/mobile fonts:verify` **且** `pnpm --filter @powlshaw/mobile assets:verify` **且** `pnpm --filter @powlshaw/mobile typecheck` **且** `pnpm --filter @powlshaw/mobile build` **且** `pnpm --filter @powlshaw/client typecheck` **且** `pnpm --filter @powlshaw/client build` **且** `node scripts/verify-v3-zero-demo.mjs apps/client/dist` **且** `pnpm verify` **且** `pnpm build`（Rust 侧：`cd apps/client/src-tauri && cargo fmt --all -- --check && cargo clippy --workspace --all-targets -- -D warnings && cargo test --workspace`）
  - `pnpm verify` 串联：`format:check`、`lint`、`typecheck`、`test`、`db:fk-check`；
  - `pnpm build` 校验 Turbopack + `cacheComponents: true` 静态壳预渲染与 `phase0-csp.mjs` 脚本哈希白名单。
- **隔离 worktree 与 `node_modules` 防污染铁律**：`pnpm-workspace.yaml` 锁定 `verifyDepsBeforeRun: error`（禁止静默删改软链）；**严禁在 `isolateWorktree` / `git worktree` 内通过 Junction 或 Symlink 复用主仓 `node_modules`**。子代理如需在隔离树内跑检查，须独立执行 `pnpm install --frozen-lockfile --prefer-offline`（复用本地 store、零跨树污染），否则直接交由主控合并后在主仓统一跑双门禁，并复核主仓依赖完整性与零跨树链接。

## Agent skills

- 工单：`.scratch/<feature-slug>/`（[docs/agents/issue-tracker.md](docs/agents/issue-tracker.md)）
- 分诊状态：[docs/agents/triage-labels.md](docs/agents/triage-labels.md)
- 领域术语与决策：[docs/agents/domain.md](docs/agents/domain.md)
