# Core：核验、迁移与交接账本

> 2026-12-13 的变更见第 15 节。此前各节是历史快照，本地验收不代表远端上线放行。

## 1. 本轮根因与最终裁定

- **CSP / ISR**：Turbopack 的构建期 Flight 数据内联脚本不是稳定构建产物；静态壳一旦 ISR 重生成，旧 SHA-256 白名单无法授权新内联脚本。复验中 `/home`、`/wander` 首次重生成各出现 2 条未授权脚本，`/` 标签失效后出现 5/17 条。最终路线是运行时动态 HTML 走 **每请求 nonce**；16 条 UI 静态/ISR 壳仍为显式待办，只有确实静态、不会重生成的壳保留 hash-only。
- **干净构建**：旧 CI 在无库 checkout 上直接 `pnpm build`，预渲染查询 `works` / `salon_posts` 报 `SQLITE_ERROR: no such table`。CI 现在在 build 前用 `db-fk-check --url ... --keep` 幂等建库并校验 50 表/FTS5/FK。
- **检索回填**：旧实现复用 import bundle 的旧标题，并把 `published` 之外的记录（合法草稿、pending review、盲审封存）误当可索引。现在导入时读取 DB 当前标题/可见性；只有 `published`（public）与 `members_only`（operator-restricted）生成工作文档与 FTS 行，`draft` / `pending_review` / `submitted_sealed` 不生成；改名按当前标题收敛；草稿有旧 FTS 残留时删除。
- **迁移门禁**：`verify-migration` 从错误的 `indexed === works` 改为 `indexed === indexableWorks`；t15 进一步逐作品比对索引键、标题、可见性、重复/残留/缺漏，并要求对齐后的 FTS 计数等于索引数。
- **P4**：跨包深导入已收敛为一个桥。`extractVisibleText` 的唯一深导入位于 `apps/web/src/server/reviews/queries.ts:46-51`，由 `events/cron.ts`、`reviews/write.ts`、`uploads/pipeline.ts` 复用。

## 2. 最终渲染 / 缓存架构（裁定 A）

- `/` 改为运行时动态壳：外层 `connection()`，内层 `getPrologueDataCached()` 保留 `"use cache"` + `cacheLife("hours")` + `cacheTag("prologue", "site-copy")`；页面 `export const instant = false;`。这是对 D66“静态壳”要求的**明确架构例外**，换取每请求 nonce；池化短句仍走小时级数据缓存，冻结的 `PROLOGUE_EPIGRAPH_INIT_SCRIPT` 仍在首帧前同步替换 `pool[0]`，保持零空白/零 CLS。
- `/home`、`/wander` 同样改为外层 `connection()` + 内层 `"use cache"` + 注册 tag；UI 页各增加 `export const instant = false;`。`/search` 原已动态，保持 nonce 路径。
- `apps/web/src/lib/server/csp.ts` 将冻结脚本哈希、稳定 prologue 脚本哈希与本请求 nonce 组合成生产 CSP；`script-src` 不使用 `unsafe-inline` 或 `strict-dynamic`。`proxy.ts` 仅对非冻结路由的生产 HTML 导航应用 nonce CSP，并强制 private/no-store、删除 Next/Vercel 缓存头，避免 CDN 复用旧 nonce。
- `apps/web/scripts/phase0-csp.mjs` 的最小 guard 只对动态 `/` 允许缺失/空白 `server/app/index.html`；`_not-found.html` 等必需静态壳仍必须包含 Flight 脚本，意外内联脚本直接失败。授权哈希从实际脚本收集、排序、去重，不再硬编码数量；finalizer 保持幂等并拒绝占位符残留。

## 3. 逐路由处置表

| 路由 | 处置 | 说明 |
| --- | --- | --- |
| `/` | 每请求 nonce | `connection()` 外层；小时缓存仅数据；`instant=false`；D66 静态壳例外 |
| `/home` | 每请求 nonce | 数据缓存 `"home"`；`instant=false` |
| `/wander` | 每请求 nonce | 数据缓存 `"wander"`；`instant=false` |
| `/search` | 每请求 nonce | 原已动态，沿用 `instant=false` |
| `/works/[slug]`、`/works/[slug]/[chapterSlug]` | 每请求 nonce | 动态作品/章节页，无构建期哈希依赖 |
| `/authors/[slug]`、`/authors/me` | 每请求 nonce | 动态作者页，无构建期哈希依赖 |
| `/desk`、`/desk/admin*`、`/desk/claims`、`/desk/editor*` | 每请求 nonce | 后台动态页，无构建期哈希依赖 |
| `/bindery/print` | 每请求 nonce | 动态打印层，无构建期哈希依赖 |
| `/_forbidden`、`/_global-error`、`/_not-found`、`/specimen-book` | hash-only 静态壳 | 不随数据重生成；继续由 phase0-csp 授权 |
| `/robots.txt`、`/sitemap.xml` | hash-only 非 HTML | 无内联脚本；CSP 仍按静态产物处理 |
| `/api/feed/salon`、`/api/feed/works` | 每请求非 HTML | `await connection()` 后读 `'use cache'` 数据；不写入 `prerender-manifest.json`，故不在 finalizer 冻结清单内；无内联脚本，非 HTML 不需 nonce |
| `/feed.xml` | 冻结清单内的重写别名 | finalizer 固定追加（`phase0-csp.mjs:138-141`）；重写目标 `/api/feed/works` 已转请求时动态，该条目仅为 XML 兜底 hash-only，已无静态壳可保护 |
| 非 HTML API/RSC 响应 | 不适用 nonce | 仅 HTML 文档需要 nonce CSP |

### 仍为 hash-only 的 16 条 UI 静态 / ISR 壳（精确清单）

这些路由尚未接 `connection()` 或改为不重生成，内容变更后会重现旧哈希风险；CSP E2E 以 `PENDING_UI_HANDOFF` 显式列出并 fail-closed，**不是已修复**：

```text
/_specimen
/about
/login
/register
/reset-password
/specimen
/specimen/wheel/1
/specimen/wheel/2
/specimen/wheel/3
/specimen/wheel/4
/specimen/wheel/5
/specimen/wheel/6
/specimen/wheel/7
/specimen/wheel/8
/specimen/wheel/9
/specimen/wheel/10
```

UI 分支应逐条选择：页面/数据查询外移 `await connection()` 使用每请求 nonce，或明确改为不会重生成的静态壳；不得只替换构建期哈希。

## 4. 检索回填与迁移门禁

- `apps/web/scripts/import-bundle.ts` 写入/回填时以 DB 当前 `works` 行读取标题与可见性；`draft`、`pending_review`、`submitted_sealed` 不生成 FTS 文档；成员可见记录按实际可见性回填；同一作品改名通过删除旧文档后以当前标题重建。
- `apps/web/scripts/verify-migration.ts` 的索引完成条件为 `indexed === indexableWorks`，不再把合法草稿计入 expected。t15 增加逐作品校验：缺漏（missing）、可见性错位（mis，published↔public / members_only↔members_only）、非索引作品残留（residual）、可索引作品重复文档（duplicate）均单独计数，并要求 `alignedFTS === indexed`。
- t15 回归场景：685 作品 published→draft 并删除文档后，`works=685 / canonical=684 / restricted=0 / indexed=684` 应通过；历史上旧门禁会在此误报 `search_index_complete=false`。

## 5. P4 收敛与主窗 TODO

- 单桥：`apps/web/src/server/reviews/queries.ts:46-51` 深导入 `packages/contracts/src/algorithms/word-count.ts` 的 `extractVisibleText` 并再导出；三个调用方已改为从桥导入。
- **主窗冻结窗口 TODO**：在 `packages/contracts/src/index.ts` 将 `extractVisibleText` 与 `countNetWords` 一起从 `./algorithms/word-count.ts` 导出，然后删除该桥与 TODO。
- **既有残余**：74 个文件仍深导入 `packages/db/src/client`；根因是 `@powlshaw/db` 当前无 `exports`/`main`，不是 P4 新增深导入。应在契约包导出面稳定后单独迁移。

## 6. CI 与干净环境复跑

CI 顺序（`.github/workflows/ci.yml`）：

```text
pnpm install --frozen-lockfile
pnpm verify
node scripts/db-fk-check.mjs --url "file:${{ github.workspace }}/.local-data/local.db" --keep
pnpm build
CSP_BUILD_CHECK=1 CSP_E2E=1 pnpm exec vitest run tests/flash-csp-nonce.test.ts
```

本地干净副本复跑结果：

| 命令 | 退出码 | 证据 |
| --- | ---: | --- |
| `pnpm install --frozen-lockfile --offline` | 0 | pnpm 11.19.0；793 packages reused |
| `POWLSHAW_LOCAL_DATA_DIR=<tmp> node scripts/db-fk-check.mjs --url "file:<tmp>/local.db" --keep` | 0 | 5 migrations / 50 tables / FTS5 ok / 0 FK / integrity ok |
| `POWLSHAW_LOCAL_DATA_DIR=<tmp> pnpm build` | 0 | Next 16.4.6；58 static pages；`/` dynamic；phase0-csp finalizer 通过 |
| `CSP_BUILD_CHECK=1 CSP_E2E=1 POWLSHAW_LOCAL_DATA_DIR=<tmp> pnpm exec vitest run tests/flash-csp-nonce.test.ts` | 0 | 31/31（**仅当显式设置 `CSP_E2E=1` 且构建已 finalize**；未设时为 23 passed + 8 skipped，跳过不得计为通过）；含 `/` tag 失效 nonce 刷新、`/home`/`/wander` 缓存重放阻断 |
| `POWLSHAW_LOCAL_DATA_DIR=<tmp> pnpm verify` | 0 | 57 files；1321 passed + 8 skipped；lint/typecheck/db-fk-check 全绿 |
| `pnpm exec vitest run tests/next-phase0-csp.test.ts` | 0 | 19/19（t6） |
| `pnpm exec vitest run tests/flash-p3-import.test.ts` | 0 | 19/19（t4；t15 在历史 18/18 上新增 1 条 T8-01 逐作品回归） |
| `pnpm exec vitest run tests/flash-p4-*.test.ts` | 0 | 114/114（t5） |
| 构建产物 `routes-manifest.json` script-src 审计 | 0 | 218 hashes / 218 unique / 0 nonce / 0 unsafe-inline / 0 strict-dynamic |

可复跑的 ISR 重生成证据即上述 CSP E2E 命令：测试对 `/` 触发 prologue tag 失效并检查 nonce 刷新，对 `/home`、`/wander` 做连续缓存请求并阻断旧 nonce/脚本重放。

- 干净副本：`/tmp/powlshaw-t9-verify-GGdBbT`（排除 `.git`、`.agent-teams`、`node_modules`、`.next`、本地数据/存储与运行产物）。
- 建库数据目录：`C:/Users/DZxya/AppData/Local/Temp/powlshaw-t9-verify-data-oQomdo/.local-data`。
- 当前工作树内的 `pnpm verify` 会因未跟踪运行时文件 `.agent-teams/sol-remediation/team.json` 在 Prettier 阶段 exit 1；干净副本不受影响。不得为过门禁删除/改写 team state，也不得扩大 `.prettierignore`。

## 7. 冻结文件与 UI 写权

当前 SHA-256：

| 文件 | SHA-256 |
| --- | --- |
| `apps/web/scripts/phase0-csp.mjs` | `2206ee0482fe61b27dc370a3d5659eba8f9fa30d41acc6dc1424a9f4cf58c09a` |
| `packages/contracts/src/index.ts` | `41dcb3b16a5ee4a2f15d0f2af64b9158769ef595fd5a1befe50c1e2fb6daa166` |
| `apps/web/next.config.ts` | `df8650c48c1c753ec5ec053c9fe00a3dc8932019c8067b648ee54b3a9d6ef311` |
| 根 `package.json` | `3b621239a42acf8753aa4acdd911d37546eb7811d58bf472e4f9657d60f8e914` |
| `apps/web/package.json` | `3c86b0d0e83b829f00876f88ad60fb997850534e0dd2a287f0b197ae61db1711` |
| `pnpm-lock.yaml` | `fe7215477e7c0a83502ee6ed624f6b1ee584126af23a40e52b186d90f3518592` |

UI 例外仅三行：`apps/web/src/app/(prologue)/page.tsx`、`apps/web/src/app/(editorial)/home/page.tsx`、`apps/web/src/app/(editorial)/wander/page.tsx` 各新增 `export const instant = false;`。必须由主窗确认并原样移回 UI 分支；Core 未改其他 UI 路由/组件/样式/词典。

## 8. 残余风险与交接

- **16 条 `PENDING_UI_HANDOFF`**：仍为 hash-only 静态/ISR 壳；内容变更会复现 CSP 风险，测试会 fail-closed。UI 分支必须逐条加 `await connection()`（页面或其数据查询内）转 per-request nonce；`revalidate` 路由段配置在 `cacheComponents` 下已被 Next 16 移除，且旧 `revalidate = false` 也挡不住布局级 `site-copy` tag 的按需失效。
- **`phase0-csp.mjs` 冻结归属**：当前哈希与主裁授权的 `2206ee…` 一致；HEAD `8144e90` 中该文件已干净（a4 审计结论），后续任何改动仍需主窗确认冻结窗口所有权，不能由 Core 自行提交。
- **Windows 构建 139**：t11 曾出现 2 次 `exit 139 / 3221225477`（`Segmentation fault`），第三次成功；t9 当前工作树与干净副本两次 build 均首次 exit 0。无持续失败，但保留平台抖动记录。
- **运行环境未覆盖**：未推送/运行 GitHub Actions，未验证 Turso Cloud/R2/Fluid Compute，未做真实浏览器 hydration；CSP E2E 是生产 HTTP/HTML 级验证。
- **t9 写范围**：只编辑 `docs/handoff/state-core.md`；未改代码、测试、冻结文件，未 commit/push/deploy。

## 9. 外部 P5 并发改动后的终态记录（captain，2026-12-08 21:59）

本节记录一个**重要边界**：第 1–8 节的双门禁证据是在 `/tmp/powlshaw-t9-verify-GGdBbT` 干净副本、基于 20:14 左右的字节完成的。此后同一工作区出现外部 P5 并发写入，先后提交 `ae2b788 feat(core): p5 flash full build…`、`867ee4b docs(core): record p5 gate results and parallel p4 state` 并继续修改 `apps/web/src/server/reading/**`、`tools/legacy-migration/**`、`tests/flash-p5-*.test.ts`、`apps/web/scripts/verify-migration.ts` 与 `apps/web/scripts/import-bundle.ts`。因此**当前工作树不再等同于第 1–8 节已验证的字节**，不得直接引用上面的 exit 0 作为当前树的全绿证明。

瞬时快照（22:00；外部会话仍在写入，SHA 仅用于定位，下一次写入即失效）：

| 文件 | SHA-256 |
| --- | --- |
| `apps/web/scripts/import-bundle.ts` | `1eb88ef8c8023721c1395bea2a1fd78bd53ee6f7597c8c50bdc389b55127659c` |
| `apps/web/scripts/verify-migration.ts` | `728819a05f19e436b78a5beca5aedc011a31e6226018a12de00220057f50e9df` |
| `tests/flash-p3-import.test.ts` | `45dcfbee37d9f9ee5ef238a53fbd0c152c274a065b09e5405c888e8204f08628` |

- `pnpm --filter @powlshaw/web typecheck`：**当前 exit 2**，报 `scripts/verify-migration.ts(470,25) TS2345 string|undefined` 与 `(1084,21) TS18048 document possibly undefined`；这是外部会话在 22:00 继续改写该文件后的新错误（21:42 曾 exit 0），同样不是本队 CSP/search 改动引入。
- `pnpm exec prettier --check apps/web/scripts/import-bundle.ts apps/web/scripts/verify-migration.ts tests/flash-p3-import.test.ts`：exit 0。
- `pnpm exec vitest run tests/flash-p3-import.test.ts`：**当前 9 failed / 10 passed**，全部为 `LibsqlError: SQLITE_ERROR: no such column: event_id`，栈指向 `apps/web/scripts/verify-migration.ts:194` 的 `checkWorkContentQuality`。该检查是外部未提交 P5 改动新增，`tests/helpers/p2-db.ts` 的最小 P2 schema 没有 `event_id`。这不是 t21 的 `continue`、也不是 T8-01 逐作品门禁引入的回归，但它使**当前树的 P3 门禁为红**。
- t22 终审（用户授权的唯一一次）对 20:57 字节的结论为 needs_revision，唯一新发现 **T22-01**：`apps/web/scripts/import-bundle.ts` 的 legacy combined 前缀在纯符号标题（如 `!!!`）下会把旧 title+body 组合行误判为 current。**已由 `step5-repairer`（magpie/step-5/step-5）的 t23 修复**：仅非空当前标题 token 可验证 legacy combined 行；canonical 空标题仍精确匹配并保持幂等。回归见 `tests/flash-p3-import.test.ts` “rebuilds a legacy combined row when the current title is only punctuation”；22:15 复核 P3 **20/20**、web typecheck exit0、Prettier exit0。绑定 SHA：`import-bundle.ts=e08a163c615ff21a067f9dc763c0857381a0d8c43f51fd72ff2bd913e0791a56`、`tests/flash-p3-import.test.ts=cfe8a6b0d3a23c987678206b4f805e0f776dec9f3795594b83a12d05d533919f`。

- 并发解锁（captain）：外部 P5 在 `apps/web/src/server/reading/bubbles.ts` 调用了 `mergePendingTags` 但只导入 `mergePendingTagsInTransaction`，使整树 typecheck 卡死约 8 分钟；captain 补上 import 并按仓库 Prettier 规整该文件后，`pnpm --filter @powlshaw/web typecheck` 与 `prettier --check` 均 exit0（bubbles.ts SHA `1ea95ca3db0597a9fa64d85d68b442696b5bed02c8ae9178a4711e35a613441c`）。该文件属外部 P5 写域，若其继续改写，以最终绑定 SHA 为准。
- t21 的 `if (stored === null) continue;` 早退修复、slug 冲突回归、Prettier、T8-01 逐作品 scope/缺漏/重复检查在 20:47 的字节上均通过（P3 19/19、typecheck exit0、Prettier exit0）。
- 结论：**本工作树当前仍不可整体合并/宣称全绿**：外部 P5 仍在写，且 t14/t16/t19 的 verdict 未绑定当前字节；t20 的 follow-up 与 t22/t23 的终审仍未闭环。T22-01 与 `event_id` 已在本树通过，但需在外部 P5 静默后的干净副本上重跑双门禁并由 step-5/主窗终审绑定；本次团队未 commit/push/deploy。

- **23:47 收束更新（r6/r7）**：`step5-repairer` 的 t23 修 T22-01、t24 闭环 t20；`step5-reviewer` 的 t25 终审 r6 与 t26 r7 内容绑定均 PASS。三文件当前 SHA：`import-bundle.ts=e08a163c615ff21a067f9dc763c0857381a0d8c43f51fd72ff2bd913e0791a56`、`verify-migration.ts=0c471756a94219c5a0ea760a7c580d2b6d0755226b8893c0d5ae2690a1dc0be8`、`tests/flash-p3-import.test.ts=cfe8a6b0d3a23c987678206b4f805e0f776dec9f3795594b83a12d05d533919f`。P3 20/20、web typecheck 0、Prettier 0、`pnpm build` 0（t25），r7 复核 T8-01/T22-01/T20 未回退。t16 旧 verdict 已由 t26 正式 supersede，t14/t19 由 t25 supersede；团队 `Delivery` 仅剩 `escalation resolution` 旗标（review ceiling 3），无代码或内容绑定阻塞。仍未 commit/push/deploy。

## P5：Sol 本地防御封板（2026-12-08）

- `feat/core`：Flash 基线 `3697147`；独立锁定 `591fabb` 的 [15 条本地防御回归](../../tests/sol-redteam/p5.redteam.test.ts)及[合成夹具](../../tests/fixtures/sol-redteam-p5.json)，修前 9 过／6 失败，修后 15/15，锁定字节零差异。Sol 实现 `067663d1acabf06f18cc82dbb8736c92109b1a31`。
- **EPUB**：[上传管线 `processUploadJob`](../../apps/web/src/server/uploads/pipeline.ts#L59) 调用[流式 splitter](../../apps/web/src/lib/server/epub-splitter.ts)，拦 DRM，支持 TOC `#fragment` 和实际插图尺寸／亮度；重拆章在写事务内重查版权与下架状态，复用章节 ID；缩章清理退役章的全文索引；已开读或可读的书、以及任何有效批注锚点，均保留原编号空壳，不降低原防剧透门槛。仅 `enrolled_only` 且零报名的招募书可按唯一高置信摘句重绑旧记录；整章总批始终保留原章。此不可读阶段中，缺少有效坐标且无法重绑的遗留行仍保留原笔记，不生成可读章节。
- **四入口**：[I-08 `READING_GATE_SQL`](../../apps/web/src/server/reading/permissions.ts#L36) 供章节／首字节代理、插图授权、气泡投影、FTS 与 LIKE 检索共用。结营只放宽未报名登录成员的只读权限，不解开已报名慢读者的锁。`taken_down` 后新请求立即封锁这些入口并隐藏书评，公开概览不允许缓存未经重验证即复用；签发前以实时 SQL 授权插图；章节页代理返 403，API 保留 Flash 锁定的隐藏式 404。已签发的 R2 URL 仍受 V6 既定 120 秒有效期约束。
- **UI 接入**：[`loadReadingWorkbench(client, actorId, bookSlug, chapterIndex)`](../../apps/web/src/server/reading/workbench.ts#L36)、[`loadReadingBookOverview`](../../apps/web/src/server/reading/queries.ts#L106)、[`loadReadingProgressMatrix`](../../apps/web/src/server/reading/queries.ts#L178) 对应 `/api/reading/[slug]/{workbench,overview,matrix}`；`POST /api/reading/[slug]/{enroll,progress}` 走直验会话，进度用单语句 `MAX` 推进、完成章取并集，旧滚动不覆盖新游标。章节、矩阵、气泡和个人接口不得复用公共缓存；公开概览外层缓存须先验实时书态。
- **气泡／书评／私密通知**：[`listMarginBubbles`](../../apps/web/src/server/reading/bubble-queries.ts#L120) 与 `/api/reading/[slug]/bubbles`、`/[bubbleId]/{replies,reactions}` 共用护栏；互动写入和计数／通知同事务，撤回保持他人回复语境。[`upsertReadingEssay`](../../apps/web/src/server/reading/essays.ts#L81) 对公开书评复核 1,000 净字，拒绝 1,001。`/api/private/{drawer,inbox,read,rss-token,summary}` 与 [RSS](../../apps/web/src/server/notifications/rss.ts#L45) 保持账户／隔离马甲收件范围。
- **数据边界**：沿用 `reading_books`、`reading_chapters`、`reading_enrollments`、`reading_essays`、`margin_bubbles`、`margin_bubble_replies`、`margin_bubble_reactions` 及现有媒体／通知／限流表；无迁移、无 D73 休眠表读写。共享 [local.db](../../.local-data/local.db) 当次只读盘点：2 本书／3 章／1 条报名／2 篇书评；气泡、通知各 0；未改数据。
- **门禁**：在与实现提交一致的独立源码树 `be3eac60446a2d594d9e877817acf3660dfadf0a` 按序跑通 `pnpm verify`（61 文件／1,376 用例，含 P5 独立锁 15 项；5 个迁移／50 张表／FTS5、完整性通过／0 FK 违规）和 `pnpm build`（Next 16.4.6／Turbopack／静态预渲染／CSP；Windows 以 `CIRCLE_NODE_TOTAL=2` 使用一个 worker 和已迁移临时 SQLite 库）。
- **ff-review**：完成两位只读评审的规范／架构与状态／安全／可靠性复核；末轮摘句归一化缺陷已修复并经独立合成用例证实，无未解决 P0/P1。未夹带共享树其他改动，未推送或部署；UI 集成、Turso Cloud／R2 多实例行为未联验。

## P6：讨论室后端（已封板，2026-12-09）

- `feat/core`：Flash 实现 `b4be17d`，Sol 独立锁定 `0ec5b0d966c60bef0f90aeb7794a0f54eb4c4d2d` 的 [12 条本地防御回归](../../tests/sol-redteam/p6.redteam.test.ts)与[合成夹具](../../tests/fixtures/sol-redteam-p6.json)。基线 9 过／3 失败；修补后 12/12，锁定测试与夹具零差异。
- **修补（已入库 `b52acdf`）**：[讨论室写入口](../../apps/web/src/server/salon/write.ts)拒绝显式二级回复目标（400）。公开署名复核笔名认领、引用关系及相关作品的完整揭面状态。写事务内重查原帖、引用可见性和所有保留的[引文](../../apps/web/src/server/salon/quotes.ts)，包括共读章节；普通编辑保留原有署名行为。[D22 级联](../../apps/web/src/server/works/audience-restriction.ts)同事务持久化帖级限制，去掉引用或源作品再次公开都不会解除已有收窄，无需迁移。
- **接入与数据**：沿用 `salon_posts`、`salon_replies`、现有读源、通知、限流及缓存标签，无新增迁移或 API 路由。[讨论室服务](../../apps/web/src/server/salon/index.ts)提供读模型与写入口；写 Server Action／Route Handler 必须先直调 `getSession()`，成员视图不得进入公共缓存。`/lore*` 308 到 `/lab`，`/lab/*` 404；UI 已随 `9ec8b67` 合入讨论室页面与 `/lab` 静态总厅。本轮仅使用合成内存库和临时迁移库，未写共享本地数据库。
- **定向验证**：隔离树以 `0ec5b0d` 为基线，仅叠加本轮三处服务文件。`pnpm test tests/sol-redteam/p6.redteam.test.ts tests/flash-p6- tests/flash-p2-identity.test.ts` 为 19 套／487 条通过，另有 4 条临时复核用例通过（D22 持久收窄、存量作品／共读引文、部分揭面署名）。锁定断言与夹具零差异；D73 八表零写入。
- **ff-review**：规格与架构复核通过；状态、安全与可靠性复核确认 D22 帖级限制持久化、旧引文逐次验权两项 P1 均已关闭，无剩余 P0/P1。未联验 UI 写入口；存量畸形引文快照须显式移除后可编辑。
- **全仓双门禁**：在 `9ec8b67419626aaf426cf18ff55755d2a0fef265` 的独立 `git archive` 副本复验，两条命令均退出 0。`pnpm verify`：104 套通过／1 套跳过，2,075 条通过／31 条跳过（含锁定套件 12/12）；5 个迁移／50 表，FTS5 和完整性通过，0 外键违规。`pnpm build`：Next.js 16.4.6／Turbopack、TypeScript、预渲染和 CSP 收尾通过（Windows，`CIRCLE_NODE_TOTAL=2`，使用已迁移的临时 SQLite 库）。未采用共享工作树中未提交的迁移、CSP 或 R3B 改动。

## 全站审计收口（Wave 1 & Wave 2 封板，2026-12-09）

- **Wave 1 数据清洗与 `v6-clean.db` 重建**：
  - 清洗非作品文件（章程 PDF、第一轮对战表、写作实验室规则）并保留第 3 届科幻决赛图稿《第3届破晓图像档案》；修复 `import-bundle.ts` 裸露 HTML `<title>` 与 Word 畸形超链接属性；具名历史作者落库 `is_claimable = 1`、佚名/官方保持 `0`；跨作品共享图片改为按 `(ownerId, bundlePath)` 独立归属并分配唯一 `storageKey`；过滤 `"赛况"`/`"+"`/`"-"`/`"。"` 及算式/Excel 错误伪评议；修复 `literary-clock.ts` 前导标点截断（800 条零前导标点）；对齐 `verify-migration.ts` 的 `track.slug -> track.id` 映射与 PDF 作品 `plainText` 检索投影口径。
  - 洁净实库 `E:\Tzimtzum\powlshaw\.shared-local-data\v6-clean.db`（36 活动 / 50 赛道 / 694 作品 / 694 作者 / 3,549 评议 / 145 评委 / 78 媒体 / 4,243 检索文档 / 8 休眠表全 0 行）通过 `verify-migration.ts --json` **21/21 全绿**。
- **Wave 2 后端安全与读模型收口**：
  - 统一 `reviews/queries.ts` `ELIGIBLE_REVIEW_PREDICATE_SQL` 与 `extractVisibleText` 契约导出；`proxy/gate.ts` 按 V6 `00-master §4.3` 对游客放行 `/reading`、`/reading/[slug]` 与 `/reading/[slug]/essays`（章节与写作仍 403/307 拦截）；`queries/salon.ts` 补齐共读下架/防剧透读时实时校验、`IN` 分块、`onlyOp` SQL 层前置过滤、合订本导出公开作品过滤；`salon/write.ts` 补齐 `createSalonReply` / `deleteSalonReply` 事务内并发守卫；`salon/notify.ts` 拒绝已删主帖发通知；`salon/anthology.ts` 消除重复解析器；新增 `tests/flash-wave2-hardening.test.ts`（5/5）并通过全量双门禁（`pnpm build` + `pnpm verify`）。

## 后端 V6 审计（backend-v6-audit）收口交接（2026-12-09）

- **结论**：t34 独立核验 **PASS**。audit-owned patch 在 scaffold（不交付）下全绿；残余均为外部 legacy、外部 P6 与主窗/UI handoff，已如实列示。本轮只读整理，未 commit/push/deploy。
- **交付物**（`/tmp`，未入库）：patch `dc443444…a856dad`（13158 B，4 files +177/−28：`apps/web/scripts/import-bundle.ts`、`apps/web/scripts/verify-migration.ts`、`tests/flash-csp-nonce.test.ts`、`tests/r3b-http-forbidden.test.ts`）；报告 `/tmp/powlshaw-audit-final-report.md`（`5cc85048…`，152 行）；裁决 `/tmp/powlshaw-audit-final-verdict-v2.md`（`67d7b626…`，68 行）；交接 `/tmp/powlshaw-audit-handoff.md`（`bd6e63e7…`，153 行）；证据 `/tmp/powlshaw-verify-t33/`。
- **干净树**：`7994400f…`；`git apply --cached --check` 对 pristine HEAD index 通过。
- **门禁**（clean + patch）：format 0、lint 0、test `--maxWorkers=2` 0×2（104 files / 2075 passed / 31 skipped）、build 0×2（`BUILD_ID DpO7…`）、CSP_E2E 31/31（25 sha256、无 nonce/unsafe-inline/strict-dynamic）、R3B HTTP E2E 8/8、db:fk 0（5 migrations / 50 tables / FTS5 / 0 FK）、清洁库 5 迁移 + seed 69 行 + FK 0。
- **无 scaffold 根 typecheck EXIT 2 仅外部 legacy**：`BundleEvent.parentEventId` 缺失（import-bundle 194/195/212、verify-migration 358/376/400）、`catalog.resolveLongReviewRoundCode` 未导出（verify-migration 28）、外部 `tools/legacy-migration/src/bundle.ts:1697` 语法损坏（TS1109/TS1128）。外部补齐后在 HEAD 重跑 `pnpm typecheck && pnpm build`，patch 无需改。**不得把 `pnpm verify` 宣称整链全绿**。
- **残余风险**：P0-01（work_chapter 无 producer、book_chapter/salon producer 未接线）、P1-15（`import_dedup_hash` 仍 NULL、xlsx 无生产调用者）、P1-16 依赖 P0-01、P1-04/P1-17 外部 open；R2 salon `rebuildSalonPostSearchDocument`（`documents.ts:533`）生产 0 调用（external P6）；R4 `AGENTS.md:71-72`、specs 01:74/217/228 旧文案与 env 表缺 `PS_ALLOWED_ORIGINS`/`PS_TRUST_PROXY_IP`；Windows build 偶发 `0xC0000005`。
- **漂移**：HEAD 自 t33 稳定 `7994400f…`；本段追加于 16:2x，**未提交**；`git status` 16:21 为 12 条（审计 4 + 外部 legacy 3 + 外部 P3 测试 4 + 本段），外部在途仍活跃。core 工作树 `apps/web/scripts/verify-migration.ts` 在 patch 快照后于 16:14:08 再改（`cfb1ccee…`，含 `checkEventRoundMapping`/`resolveLongReviewRoundCodes`，约 +10 行），**不在交付 patch 内**，需另轮验证或重生成；其余 3 个 audit 文件 start/end 未变。报告 §2 勘误：raw `94ce8b81…` vs 格式化后 `883da1b5…`（同改动排版差异，不影响 patch/门禁）。

## P3/P4 迁移最终重建与验收（2026-12-09 16:3x，captain 收口）

- **提交**：`cfbf7eb fix(migration): replay event round hierarchy and long-review buckets`、`03a9dae fix(migration): close verify false-green, frozen-phase fail-open and search churn`。上述审计段提到的外部阻塞（`BundleEvent.parentEventId` 缺失、`resolveLongReviewRoundCode` 未导出、`bundle.ts` 语法损坏）均已随这两个提交消除；根 `tsc` 与 web `tsc` 现均 EXIT 0。
- **赛事层级**：events 74 = 36 父 + 38 轮次子（第1轮10、第2轮9、决赛8、半决赛3、第3轮3、第4轮2、预赛2、终极对决1），全部 `parentEventId` 有效、无孤儿；子事件复用父事件轨道 slug（`event_tracks` 唯一键为 `(event_id, slug)`），`work.trackId` / `review.trackId` 跨轮稳定。
- **评议映射**：标题解析改为「届次事件族（父 + 全部子事件）」查找，修掉父级评议表落 main 后命中不到子事件作品的回归；长评按 source → title → body 解析轮次，多标题歧义时守 main。
- **最终产物**：`E:/Tzimtzum/powlshaw/.shared-local-data/p3-migration-final.db`、`.../migration-bundle`、`.../t13-storage`。works 695 / authors 695 / reviews 3549 / longReviews 979 / submissions 744（0 悬空）/ media 78 / clock 800 / events 74 / event_judges 167 / unresolvedReviews 1122 / PII highRisk 0。
- **幂等**：works 与 reviews 两阶段各跑两轮，第二轮 inserted 全 0、skipped 等于首轮 inserted；review 搜索文档只重写本轮新增或缺失行，重跑不改写无关 `updated_at`。
- **门禁**：`pnpm verify` 全绿（format / lint / root+web typecheck / 105 files 2083 passed 31 skipped / db:fk 50 tables 0 violation）；`pnpm build` EXIT 0。
- **verify-migration**：22/22 通过，含 `event_round_mapping`、`literary_clock_workids_valid`（shipped=800 且与 bundle workId 集一致，空或错配即失败）。
- **页面抽查**：production 起本地库（`INTERNAL_REWRITE_SECRET` 必填，否则 proxy 503）后 `/`、`/powlshaw`、`/powlshaw/10`、`/reviews`、`/reviews/legacy-10`、`/works/<slug>`、`/reading`、`/lab`、`/events`、`/about`、搜索页全 200；作品页 0 个 `[object Object]`、可见标记 0 个 `undefined`、无 `reviewer_user_id`/`judge_id` 泄露。
- **残余**：P6 侧 `tests/flash-csp-nonce.test.ts`、`tests/r3b-http-forbidden.test.ts` 与本文件（含上方审计段）仍为他人未提交改动。未解析评议在最终 manifest 上重新分类：1122 行 = structural_mapping 455 / duplicate_archive 353 / title_variant 172 / true_missing_work 111 / unresolved_other 15 / cross_event_ambiguity 13 / duplicate_archival_review 2 / rule_result_noise 1；1122 行正文 hash 全部已存在于已导入评议（去重 763 个正文），**无评议正文丢失**。真作品源缺口收敛为 24 个作品标题、111 条评议行（第1/2/3/4/5/6/7/8 届分布见清单），跨赛事同名候选 15 行（`弦歌`，仅存在于「第4届 · 2021年冬季活动」）待人工裁定。隔离清单与逐行分类：`E:/Tzimtzum/powlshaw/.shared-local-data/migration-quarantine/{SUMMARY.md,quarantine-missing-works.json,quarantine-missing-works.csv,audit-final-unresolved-classified.csv}`；不伪造作品行。

- 2026-12-09：最终 v4 干净复验 PASS（HEAD 03a9dae；patch b990a05b…，4 files +324/−24；verify-1 2083/31、build×2、CSP 31/31、R3B 8/8、db:fk 50/0；v3b 裁决放行，残余见 audit-v6/handoff.md）。

### 勘误（2026-12-09 实跑复核）

- 门禁数字更新：「104 files / 2075 passed」是早于 `03a9dae` 的快照；当前实测 `pnpm test` 为
  **105 files / 2083 passed / 31 skipped（20.07s）**，差异来自新增 `tests/flash-p6-salon-search.test.ts`
  等文件，不是回归。
- 解除自相矛盾：本节「不得把 `pnpm verify` 宣称整链全绿」与下文「`pnpm verify` 全绿」并存，
  结论以本节为准并把范围写清：`typecheck`/`lint`/`format:check`/`test`/`db:fk-check`/`build` 实测全绿；
  但 **`tests/r3b-http-forbidden.test.ts` 在默认 `pnpm test` 中 8 skipped**，它的 8/8 与 CSP 的
  31/31 都是手工加 `R3B_HTTP_E2E=1` / `CSP_E2E=1` 才跑出来的——`.github/workflows/ci.yml` 在原状态下
  只设 `CSP_E2E=1`、**从未设置 `R3B_HTTP_E2E`**，因此原记录不得声称「403 首字节线缆契约已由 CI 覆盖」。
- 上述 CI 缺口已于同日修复：`.github/workflows/ci.yml` 在 `- run: pnpm build` 之后新增
  `403 forbidden wire contract (R3B HTTP e2e)` 步骤（`R3B_HTTP_E2E: "1"`），实测该套件 8/8 通过。
- 证据（HEAD `03a9dae`，工作树含并行改动）：`CSP_E2E=1 pnpm exec vitest run tests/flash-csp-nonce.test.ts`
  = 31/31（4.05s）；`R3B_HTTP_E2E=1 pnpm exec vitest run tests/r3b-http-forbidden.test.ts` = 8/8（8.01s）；
  `pnpm db:fk-check` = 50 tables / 0 FK violation；`pnpm build` = EXIT 0。
- 口径更正（同次复核）：`+1 文件 / +8 用例` 精确对应未跟踪的 `tests/flash-p6-salon-search.test.ts`；
  `tests/flash-wave2-hardening.test.ts` 早在 `b52acdf` 就已被 Git 跟踪，不构成增量。
- 时点说明：上文证据取自 `03a9dae` 时点；其后 HEAD 已前进到 `dd286c1`
  （fix(migration): merge same-edition duplicate manuscripts across activities），三点门禁结论不变（我当日复跑确认）。

## 13. v7 终态：af74fb7 / 68647cf + final-v7（2026-12-09 19:52）

- 最终基准：代码 **`af74fb7`**（`bundle.ts` 仅改重复投稿保留策略：优先评议数最多者，平局取 sortOrder，+30/−19），
  docs **`68647cf`**；v6（`23b7442`）已被 v7 取代。
- final DB：`E:/Tzimtzum/powlshaw/.shared-local-data/final-v7/powlshaw-final.db`；bundle `migration-bundle-t37/`。
- 计数：works 682 / authors 682 / event_submissions 690 / reviews 3538 / events 36 / event_tracks 50 /
  event_judges 166 / media_assets 77；verify-report 22/22；两轮导入第二轮 inserted 全 0；storage v6↔v7 零差异。
- v7 复验（t44）+ v7b 复核（t46）均 PASS：patch 仍 `b990a05b…`/4 文件；verify ×2 2086/31、build ×2
  （#1 SQLITE_BUSY 后重试）、CSP 31/31、R3B 8/8、db:fk 5/50/0、清洁库 5+69。
- **不等于 v6**：DB Δ4096 B；三页 HTML sha 均不同（diff 4153/3445/110 B），差异仅限 49 个投稿 ID 互换、
  147 行 reviews 改挂；不得声称字节等价。
- **smoke 真实结果**：`/powlshaw/legacy-1` 200/56 篇；`/reviews/legacy-1` 200/20 article；
  `/events/legacy-1` **200 但是 404 壳**（`__next_error__`、4×404、未 redirect `/powlshaw/1`）；
  `/events/nonexistent` 200 软 404。二者列为残余 UI/路由 handoff，不是 smoke 通过。
- 文档：`docs/handoff/audit-v6/final-report-v7.md`（sha `ff3565f3…`）、`final-verdict-v7b.md`；
  v6 文件已标 superseded；`frozen-pre-a.md` 已按 v7 收口；`audit.patch` = v4 `b990a05b…`。
- 未闭合 handoff 不变：16 条 UI `PENDING_UI_HANDOFF`、`/reading/nope` 与 `/events/*` 软 404、主窗 docs/env、
  P6 三项、Windows 139/SQLITE_BUSY 抖动。

## 14. Core 本地结算与发布边界（2026-12-09）

### 基线与已入账改动

- 复验从 `feat/core@76ac2379b8def28246567e9979ce89216c5c867a` 的 Git 归档开始。并行会话已将 Core 纳入 `main@ab0e4d4ac4a26c0595b226babf7d01eb761e9ca2`（也是 `feat/ui` 与 `v6.0.0-p6` 的基线）；结算前两树之差仅是方案 A 的交接说明。结算不重做合并。原 `c7a2074` 的分支落后或未推送计数不再作当前事实。
- 历史 [v7b 裁定](audit-v6/final-verdict-v7b.md) 仍只适用于 `af74fb7` / `68647cf` 加 v4 补丁。核对 [audit.patch](audit-v6/audit.patch) 的 SHA-256 `b990a05bf32ac5ccb76b521a57540c7d27f5aad7a94291e29ec4a380aec38974`、稳定 patch-id `98f07d21958f7f82572a745fb075dbd380834da0`：四文件已由 `d347a55` / `f72d608` 入账，`e12e7b9` 已接入 R3B CI，均不再重贴或重复提交。
- 本轮修正两处门禁，不改应用业务、Schema、契约或迁移原件：[CI](../../.github/workflows/ci.yml) 为本地备份冒烟生成一次性 age 身份，实际从 `.tar.zst.age` 恢复并校验 CAS 入口，同时在 CI 限制 Next 构建工作进程；[CSP E2E](../../tests/flash-csp-nonce.test.ts) 显式锁定 `next start` 使用夹具库，即使父进程配置了数据库 URL，也与测试 SQL 写入同一临时库。原断言不变，测试用外部对照库哈希不变。

### 验证回执

- Windows Git Bash，Node `24.21.0` / pnpm `11.19.0`，冻结锁离线安装，独立源码归档、SQLite 与产物；无云数据库和对象存储连接。`VITEST_MAX_WORKERS=2 pnpm verify` 含格式、lint、类型、测试及 FK，105 文件通过 / 1 跳过，2086 测试通过 / 31 跳过；独立的 `CIRCLE_NODE_TOTAL=2 pnpm build` 和 Phase 0 finalizer 通过。首次旧快照无限并行出现 Vitest worker 退出，不能据此宣称 Windows 无抖动。
- 基于生产构建单独运行 `R3B_HTTP_E2E=1 pnpm exec vitest run tests/r3b-http-forbidden.test.ts` **8/8**、`CSP_BUILD_CHECK=1 CSP_E2E=1 pnpm exec vitest run tests/flash-csp-nonce.test.ts` **31/31**；当前 `PENDING_UI_HANDOFF_ROUTES` 已空，§2 的 16 条仅是历史交接清单。CSP 夹具修正后也在两个覆盖变量均存在时通过 31/31。
- 执行修订后 CI 的备份步骤本体：临时空库导出 `zstd` + age 密文并解密恢复，`ok=true`、50 表、FTS5 可用、0 FK 违规；临时私钥已删除。不用生产签名、未发布 R2，此结果不替代有媒体及生产凭据的冷备演练。

### 方案 A：交付物与数据对账

- 本轮只认 `E:/Tzimtzum/powlshaw/.shared-local-data/final-v7/powlshaw-final.db`、同级 `storage/` 及 `E:/Tzimtzum/powlshaw/.shared-local-data/migration-bundle-t37/manifest.json`。DB SHA-256 `105665518dbb23829dd4e8504966ee58efc6c5c50faba6b496c6bbc6e7e53734`，manifest SHA-256 `2ff3d04446f91f61585ed905bb40c793c8e8674c96227a89ac8683083efaf912`。旧 `p3-migration-final.db` 实为 74 活动 / 744 投稿、仍有父子轮次，不是本次交付，未改名、覆盖或删除。
- 原库副本与从干净库导入 works → reviews 的独立重放，两边 `verify-migration` 均 **22/22**（含媒体对象及其摘要）；原件复验前后哈希一致。第二轮两个阶段各表新增均为 **0**、跳过数等于首轮新增数；10 张关键表按行内容核对摘要不变。
- 两边均为 5 迁移、50 表、0 FK 违规、FTS5 4220 行、`integrity_check=ok`；36 活动（`parent_event_id`、`round_code` 全空）、50 赛道、682 作品和作者、690 投稿、3538 评议（849 条无投稿关联但有活动关联）、166 评委、77 媒体。36 活动并非 10 届各一活动；作品数、投稿数与评议数不能互代。
- 本地生产模式真库烟测：`/powlshaw/legacy-1` 与 `/powlshaw/1` 均 200、56 篇 / 54 评议；`/reviews/legacy-1` 200、首页 20 条，HTML 未出现私有 reviewer ID 字段名；`/lore` 308 至 `/lab`。`/events/legacy-1` 仍是 **200 + 404 壳、无重定向**，`/events/nonexistent` 及 `/reading/nonexistent` 同为软 404，未记作路由通过。

### 未结项与责任

| 责任 | 未结项 | 验收口径 |
| --- | --- | --- |
| UI / 主控（需要 Core 配合） | 方案 B 的届次聚合、旧正赛 URL 跳转及真 404 | 方案 A 已折叠自动子轮，不等于 B。第 2、4 届当前页面分别 52 篇 / 102 则、67 篇 / 667 则；全届去重作品 / 按活动聚合评议为 64 / 102、128 / 1043。先定主活动及计数口径，保留无投稿关联评议；分别验证有效旧 URL 与不存在 URL 的 HTTP 状态。 |
| 内容编辑 | 缺源和跨活动同名歧义 | [迁移底账](migration-p3-final-report.md) 记录缺源 24 题名 / 111 评议格；[方案 A 交接](option-a-delivery-and-ui-report.md) 追踪同名归属。正文摘要重复不能证明绑定正确；不自动串联同名稿，不造占位作品。 |
| Core / UI 的 P6 后续 | 公开流 `cacheLife("minutes")`、讨论帖写后 RSS 缓存失效、合订本徽标口径 | 本次静态复核未确认 Core 业务 P0/P1；主路径已有沙龙页失效，导出仍过滤非公开作品。以上是生命周期、跨入口失效和列表提示的一致性余项，不更改冻结契约。 |
| 主控 / 运维 | GitHub Actions 与上线环境 | 已读到 [main CI](https://github.com/Tzimtzum414/PowlShaw-v6-/actions/runs/48300913114) 缺备份 recipient，以及 [Core CI](https://github.com/Tzimtzum414/PowlShaw-v6-/actions/runs/48300912734) 构建 `WorkerError`；修复后未推送，远端仍待复验。 [cache-drain](https://github.com/Tzimtzum414/PowlShaw-v6-/actions/runs/48291676600) 与 [disaster-backup](https://github.com/Tzimtzum414/PowlShaw-v6-/actions/runs/48224798012) 有环境配置缺项；不改预览/生产凭据或调度。上线另需 Preview 冻结、Turso PITR 锚点及恢复和 R2 清退实演。 |

下一棒在发布前先用当前提交跑 GitHub CI；UI/Core 联调单独按[交接说明](option-a-delivery-and-ui-report.md)验收方案 B。工作树、旧迁移原件、远端分支与标签均保留。

## 15. 第六轮修正库的搜索、评议与访问对应收口（2026-12-11）

> **来源与复核（2026-12-11）**：本节最初由并发会话写入；本轮已独立复核数据哈希、`pnpm verify` / `build` / CSP 31-31，并在修复副本上完成浏览器抽检。UI 修复位于 `powlshaw-ui` 工作树（未提交）；Core 侧验证数据与读模型。

- **两代数据库不可混用。** `E:/Tzimtzum/powlshaw/.shared-local-data/final-v7/powlshaw-final.db`（`sha256 105665518dbb23829dd4e8504966ee58efc6c5c50faba6b496c6bbc6e7e53734`，50 赛道 / 682 作品 / 690 投稿）是 12-09 方案 A 交付；第六轮评议补正副本 `.../round6-review-align/review-aligned.db`（`sha256 74620afd20aa4773c7072fd2795864f7e85842dbcee1cb39895a9c66e8f51b67`，128 赛道 / 680 作品 / 687 投稿）是 UI 第六轮实机验收所用的「阶段·题材」新模型。第六轮的 1687 则改轨是旧候选 `candidate.db`（`sha256 10edb82b…`）的塌缩重放，**不得回放到 final-v7**；final-v7 已是 50 赛道、0 错轨。
- **搜索索引缺口已闭环。** 修正库原件有 3 条死 `work` 文档（`5w4r1wra…` / `4jtdf0nkn…` / `42a2rwvw…`）与 1 篇缺文档的《命のシェイプ》`legacy-3-996728ab`；`pnpm search:repair --url <libsql-url>` 删除 3 条死行并重建 1 篇，文档 4220→4218、FTS 4218，二次运行 0 变更。修复副本 `.../round7-search-repair/review-aligned.db`，`sha256 43ace7ed6cd8b252204b7ecc659de07bb8b440db9e9e149ace794bbfb1cb3207`（含媒体行清理）；原件保留不动。全站检索实测「命のシェイプ」命中 `/works/legacy-3-996728ab`。
- **评议读模型。** 去掉 `PAGE_SIZE=30` 对 `matrixRows` / `workGroups` / `teaRoomReviews` 的截断，`nextCursor` 恒为 `null`；裸 `/reviews/{event}` 默认打开首个「有可见作品」的轮次（题材根轨 0 投稿不再成为首屏），显式 `?track=` 指向空赛道时回落到默认；`tracks` DTO 过滤 0 作品且 0 自由评议的 17 条空赛道，有自由评议的根轨保留；`tracks[].workCount` 改按 track id 统计，题材根轨与轮次共用 `track_variant` 不再串数。`/reviews` 目录把旧 `legacy-[2-7]-friendship` 事件移出（直达保留，正赛行已含其评议），届码徽标只在标题未含该届阿拉伯/中文数字时显示（UI `reviews/page.tsx`）。回归 `tests/core-reviews-readmodel-pagination.test.ts` 8 项、`tests/core-reviews-index.test.ts` 1 项。
- **访问与索引批处理。** `members_only` 书评对任意已登录成员可读（客人 401、`taken_down` 404、公开投影仍排除）；揭面事务的评议文档改为 ≤10 条批量语句，与旧逐条写入逐字节等价（`tests/core-reveal-search-batch.test.ts`）；相邻作品只取 `id/slug/title/visibility` 四列，避免每次渲染拉全量正文。
- **CSP 与构建。** `/api/feed/salon`、`/api/feed/works` 已是请求时读取，`prerender-manifest` 无 `complete` 条目；`CSP_BUILD_CHECK=1 CSP_E2E=1` 31/31。Windows 下 31 worker 会在 `next build` 末尾 `0xC0000005`，按 CI 的 `CIRCLE_NODE_TOTAL=2` 重跑退出 0、25 个哈希。
- **门禁、构建与浏览器抽检。** `pnpm verify` 2114 通过 / 31 跳过 / 0 失败，50 表、FK 0、`integrity_check=ok`；`CIRCLE_NODE_TOTAL=2 pnpm build` 退出 0、25 个哈希。修复副本上实测：`legacy-5` 默认 `一轮·科幻` 12 篇、友谊赛 4 篇/22 则、选中《故事空间操作台》2 则；`legacy-6` 科幻组自由评议 128 则未截断；390×844 无横向溢出。**UI 空态已修并复验：** `legacy-2?track=legacy-2-prelim-scifi` 的 10 篇作品全部出现在目录，tablist 与读本入口可见，不再以「本轮评议尚无落笔」遮住整页；有作品但 0 评议时默认 `reader`。UI 修复已由并行 UI 会话提交（`82eaed3` / `eadaba1`）；Core 改动未提交。
- **仍属 UI/主控：** 修复副本暂不晋升 `final-v8`/Turso（按主控决定）；UI 工作树的 `server/reviews/queries.ts` 仍是合并前版本，空赛道过滤、友谊赛退出目录与默认赛道以 Core 合并后为准；13 条 UI 改动未提交。

## 15. 2026-12-13 管理台与作品更新

- D76–D85 已同步到主线。迁移 0005 新增 user_grants，合计 51 表，保留 8 张休眠表。运行 `pnpm --filter @powlshaw/db migration:verify` 检查空库、含旧稿的 0004 库与重复执行，使用临时数据库。
- 活动独立切换阶段和收稿。删除、恢复与单场撤回联动目录、检索、评议、出处和缓存。共读下架与删除分开记录。历史封存稿仍须逐篇决定公开与揭名。
- 支持逐篇署名、一稿多投、批量代收和按篇认领，评议改删保留归属。公开头像以主页名和内容摘要定位。临时署名不关联账号，公开输出排除内部评议身份。
- 本轮只使用隔离样例库和本地对象存储模拟服务。发布前仍须由运维按上线手册备份并执行正式迁移。

## 2026-12-13 分赛道投稿历史与本地上线核验

- D79 补充替代同一活动同一作品只有一行的旧假设。0006_track_history 在活动、作品、赛道上唯一，另以部分唯一索引保证同一活动一篇作品最多一条有效投稿。撤稿和恢复写入该投稿的内部时间记录。新赛道独立建行，回原赛道恢复原行。跨赛道重投回归用例调用真实写评服务验证旧评票、新票、重复票和原赛道恢复。
- 评议页将历史可读性和有效统计分开。活动删除、作品下架和未揭名仍受原规则约束。作品有效出处和邻篇过滤撤稿及已删除活动。历史工作簿不能覆盖已撤稿的评议。
- 本次本地验收指定主仓 .local-data/local.db 的一致性快照。禁止对主库播种或混入其他代库。原库仍处于 0005，验收副本应用 0006。主库基线 698 作、35 场、3538 评、77 媒体。历史错配不能仅靠结构迁移推断修复。
- 仓外 powlshaw-release-1213 下的 数据核对.md、evidence.json、repair.cjs 与 verify-copy.mjs 记录了副本核对、纠偏和恢复路径。检索清除 161 个已删除评议文档，另重建 567 个作品关联，搜索文档和 FTS 各 4075 行。恢复前后评议正文、署名及票值摘要相同。
- 上线前须复核数据基准、远端定时任务、三桶、冷备以及托管平台配置。先迁移空库或验证预备库，再做生产预渲染。在已有跨赛道历史的库中禁止直接退回旧唯一索引。回滚需恢复与旧应用匹配的完整快照和媒体集。
- 最终核验 37 条错配已在本地副本全部修正。《飞入深渊》按用户确认补回第四届夏活条目，保留第六届，5 条评语归第四届。708 投稿，3377 条未删除评议逐场均可读。rehearsal-37 已恢复验证。

## 2026-12-14 正赛轮次、活动和合集

同一届正赛按届号聚合，每轮独立保存投稿、评议与开关。只要还有一轮未结束，已结束的同届轮次仍归入当期。全部结束后合为一卷，恢复任意一轮会重新进入当期。创建或恢复其他届前会检查是否已有当期正赛。独立活动不受此限制。

发布人可随时重排个人合集、书单、文章单。保存、修订、展示和回链均保留第 30 篇以后的项目。普通帖仍沿用原有限制。下架管理对公开和仅成员作品先筛选再分页，每页 30 篇，总数独立计算。

本地用第十届副本验证了一轮的 23 篇投稿、134 条评议及两个赛道，另两轮只继承赛道和初始设置。沿用现有字段，无需数据库结构迁移。
