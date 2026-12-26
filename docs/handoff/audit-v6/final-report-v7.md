# PowlShaw V6 审计 · 终态 v7b 干净复验报告

生成：2026-12-09 19:50（Asia/Shanghai）｜任务：t44（attempt 2 `c9b2cfdd-7086-4ced-9e67-62affd8fcd53`）｜v7b 修正：t45 五项 finding
结论：**审计门禁 PASS；页面 smoke 不是三路全通过**。v7 在干净 worktree @`68647cf` + audit patch 下 verify×2、build×2、CSP_E2E、R3B、db:fk、清洁库 migrate+seed 全绿；final-v7 计数与 22/22 正确；但 `/events/legacy-1` 是 HTTP 200 的 404 壳（本应 redirect），不得按“三路 smoke 通过”表述。v7 **不逐字节等于 v6**（HTML/DB 均有预期差异），故 v7 取代 v6 的口径只能是“计数/不变量/存储等价”，不是字节等价。

> 文件完整性：本 v7b 落盘后 sha256 记在同名 `.sha256`；此前的 v7 初版（声称三页字节相同）已作废。

## 1. 基准与交付物

| 项 | 值 |
| --- | --- |
| HEAD | `68647cf46a1bcfb72c6192147f80f1081905c083`（docs on code `af74fb7`） |
| 代码基准 | `af74fb7`：仅改 `tools/legacy-migration/src/bundle.ts` 重复投稿保留策略，**+30/−19（49 行变更）**，与 patch NO_OVERLAP |
| patch | `/tmp/powlshaw-audit-v4.patch`，sha256 `b990a05bf32ac5ccb76b521a57540c7d27f5aad7a94291e29ec4a380aec38974`（19012 B，4 文件 +324/−24） |
| 干净树 | `E:/Tzimtzum/powlshaw-clean-t28b`，detached @68647cf，`.local-data` → `/e/Tzimtzum/powlshaw/.shared-local-data` |
| patch 校验 | pristine index `git apply --cached --check` = CLEAN_INDEX_OK；core index = CORE_INDEX_OK；worktree apply = 3 M + 1 new |
| 本机 | Windows 11 / Node v24.21.0 / pnpm 11.19.0 / Next.js 16.4.6 |
| 证据目录 | `/tmp/powlshaw-verify-t44/` |

patch 文件：`apps/web/src/server/salon/write.ts`(+27/−2)、`tests/flash-p6-salon-search.test.ts`(new 202)、`tests/flash-csp-nonce.test.ts`(+22/−18)、`tests/r3b-http-forbidden.test.ts`(+73/−4)。不含 docs/UI/外部产权文件。

## 2. 干净树门禁（@68647cf + patch）

| 命令 | 退出码 | 证据 |
| --- | --- | --- |
| `pnpm verify` #1 | 0 | format/lint/typecheck/test/db:fk 全过；105 files passed +1 skipped，**2086 passed / 31 skipped** |
| `pnpm verify` #2 | 0 | 独立复跑，同计数 |
| `pnpm build` #1 | attempt1 **1** → attempt2 **0** | attempt1 `SQLITE_BUSY_RECOVERY`(261) `packages/db/src/client.ts:53`，prerender `/api/feed/works` 竞态；attempt2 日志**未记录 BUILD_ID** |
| `pnpm build` #2 | 0 | 日志未记录 BUILD_ID；本轮 `.next/BUILD_ID` = `EVBvHndJeHLYaTlJ9ZJb1` |
| CSP 占位符 | 0 | 两次成功 build 后 `.next` 均无 `__PHASE0_CSP_*__` |
| CSP manifest | — | `sha256` **25** 个唯一哈希；无 nonce、script-src 无 unsafe-inline、无 strict-dynamic；`media-src 'self'` |
| `CSP_BUILD_CHECK=1 CSP_E2E=1 … flash-csp-nonce` | 0 | **31/31** |
| `R3B_HTTP_E2E=1 … r3b-http-forbidden` | 0 | **8/8**（未知书目 404、未报名 403、公开 200、RSC 403、malformed cookie） |
| `pnpm db:fk-check` | 0 | 5 migrations；50 tables，FTS5 ok，0 FK，integrity ok |
| 清洁库 migrate / seed / seed --reset / fk | 0 | 5 migrations；seed 69 行；--reset 仍 69（幂等）；50 表 / 0 FK |

失败归因：build #1 的 `SQLITE_BUSY_RECOVERY` 是 Windows 本地 SQLite 在 build 并行/prerender 下的竞态，重试即过；生产 Linux/Vercel 不受此竞态影响。

## 3. final-v7 业务库只读核验（未写库）

- DB：`E:/Tzimtzum/powlshaw/.shared-local-data/final-v7/powlshaw-final.db`，**130531328 B**，mtime 19:25:31（核验期间未变）；bundle `migration-bundle-t37/`（manifest 26054422 B）。
- 计数（副本查询，56 表）：works **682** / authors **682** / event_submissions **690** / reviews **3538** / events **36** / event_tracks **50** / event_judges **166** / media_assets **77**，与任务书一致。
- verify-report：**22/22** 通过，0 失败。
- 两轮导入（临时库重放 bundle t37）：round1 inserted events 36 / tracks 50 / authors 682 / works 682 / work_authors 682 / submissions 690 / media 77、reviews 3538 / judges 166；round2 **inserted 全 0**，幂等；临时库计数与 final-v7 一致。

### 3.1 页面 smoke（next start 指向 final-v7 副本，只读）

| 路由 | HTTP | 字节 | 内容断言 | 判定 |
| --- | --- | --- | --- | --- |
| `/powlshaw/legacy-1` | 200 | 334087 | 含「56 篇」；首条工作行由 v6 的「陨星骑士 / legacy-1-28acee90」变为「推荐死法 / legacy-1-5dec06dd」 | **200 且内容有效**，但与 v6 HTML 不同 |
| `/reviews/legacy-1` | 200 | 251328 | 20 个 `<article>` | **200 且内容有效**，HTML 与 v6 不同 |
| `/events/legacy-1` | 200 | 60630 | body 是 **404 壳**：`__next_error__`、4 处 `404`、title「历年活动」；`page.tsx:41` 本应 redirect `/powlshaw/1`，实测未 redirect | **FAIL：200 软 404 壳，不是有效活动页** |
| `/events/nonexistent` | 200 | 60718 | 同类 404 壳 | **FAIL：200 软 404** |

三页 sha256 全不同（v6 vs v7）：`/powlshaw/legacy-1` `dcf9bd65…` → `4dfab271…`（diff 4153 B）；`/reviews/legacy-1` `49432dd2…` → `0a8c0b43…`（diff 3445 B）；`/events/legacy-1` `59faf709…` → `ec5cbccd…`（diff 110 B）。差异与 af74fb7 的 49 个投稿 ID 互换、147 行 reviews 改挂一致；**不得再声称三页字节相同**。

## 4. v7 取代 v6 的口径（修正）

- 等价：全部业务表计数一致；verify 22/22 一致；storage 目录 v6↔v7 `diff -rq` 零差异。
- 不等价：DB 130535424 B → 130531328 B（Δ4096 B）；页面 HTML 三页均不同；`/powlshaw/legacy-1` 的 56 篇作品顺序/首条 ID 变化。
- 预期内容差异：event_submissions **49 个保留稿 ID 互换**、reviews.submission_id **147 行改挂**；其余表仅 created_at/updated_at/applied_at 时间戳不同。
- 结论：v7 是同一导入规模下的“保留评议最多者”策略修正版，**非逐字节重放**；审计口径以“计数 + 22/22 + storage + 预期 ID 差异”为准，不以页面字节等价为准。

## 5. 残余与交接（不因 v7 变化）

### 5.1 外部 P6（salon/lab）三项

- `apps/web/src/server/queries/salon.ts:320`：`hasAnthologyBundle` 以 `cards.length >= 3` 判定，契约注释口径为 `referencedWorks.length >= 3`；过滤/隐藏作品时不等价。修复锚点 `/tmp/powlshaw-audit-fix-r6.md`。
- `apps/web/src/server/salon/write.ts` 的 create/update/delete 写路径缺少 `revalidateSalonTags`，salon 缓存失效不完整；锚点同上。
- `apps/web/src/server/queries/salon.ts:921/:936/:954` 为 `'use cache'` 但无 `cacheLife("minutes")`。

### 5.2 16 条 `PENDING_UI_HANDOFF`（state-core.md:37/39/123）

以下仍为 hash-only 静态/ISR 壳，不是已修复；CSP E2E 以 `PENDING_UI_HANDOFF` fail-closed：

```text
/_specimen /about /login /register /reset-password /specimen
/specimen/wheel/1 … /specimen/wheel/10
```

另：UI 侧 `/reading/<不存在 slug>` 返回 200 软 404（`noindex`/`no-store`/`x-ps-gate:1`，无正文 canary）；`/events/<不存在>` 同样 200 软 404。

### 5.3 主窗 / 环境 / 冻结面

- `AGENTS.md:71-72`、`specs/v6/01-*.md:74/217/228` 的 `rewrite{status:403}` 与 proxy 直出 403 的文档对齐；`PS_ALLOWED_ORIGINS`/`PS_TRUST_PROXY_IP` 部署变量（r4）。
- `docs/handoff/audit-v6/audit.patch` 为 v4 `b990a05b…`；v6 报告/裁决待标 superseded。
- Windows 上 vitest/next build 存在非确定性原生崩溃/竞态（build #1 SQLITE_BUSY 后重试通过）；最终 CI 建议 Linux 门禁。
- `/events/legacy-1`、`/events/nonexistent` 的 200 软 404 属 UI/路由 gate 问题，非本 audit patch；需单独修 redirect 或状态码。

## 6. 运行期漂移与边界

- 开始/结束 HEAD 均 `68647cf`；audit 4 文件 sha 与 t41 一致；patch sha 不变；final-v7 DB mtime/size 未变。
- 工作树仅 audit 3 M + audit docs + state-core M + 外部 `tests/flash-p6-salon-search.test.ts` untracked；`tools/legacy-migration/**` 已 clean。
- 本报告只覆盖 `68647cf + audit patch` 的干净树；未 commit/push、未改源码/docs/DB。

## 7. 证据清单

`/tmp/powlshaw-verify-t44/`：`verify-1.log`、`verify-2.log`、`build-1.log`（exit 1 SQLITE_BUSY）、`build-2.log`（exit 0）、`build-3.log`（exit 0）、`csp-e2e.log`、`r3b.log`、`db-fk.log`、`clean-migrate.log`、`clean-seed.log`、`clean-seed-reset.log`、`clean-fk.log`、`counts.cjs`、`counts-import.cjs`、`curl_powlshaw_legacy-1.html`、`curl_reviews_legacy-1.html`、`curl_events_legacy-1.html`、`chk_events_nonexistent.html`、`coldiff.cjs`、`compare.cjs`。
