# PowlShaw V6 后端审计 — v1f 终态 `23b7442` 干净复验（v6）
> **已被 v7b 取代（2026-12-09 19:52）**：v6 仅为 `23b7442` 历史证据；最终交付见 `final-report-v7.md`。

> 生成：2026-12-09 19:08 +08:00 ｜ 执行：runtime-verifier（t41，attempt 2 `a59de52b`）
> 性质：只读复验 + 交付重绑；未改源码、未 commit/push、未写库。
> 证据目录：`/tmp/powlshaw-verify-t41/`
> 文件完整性：v6b 于 2026-12-09 19:16 修正；此前 19:09:01 落盘版 sha256 为 `fc8abacc…`，t41 上报的 `f6008410…` 是写入完成前的中间草案、已作废。v6b 自身 sha256 见同名 `.sha256` sidecar（避免自引用）。

## 1. 结论

**v1f PASS（终态方案 A）**：`/tmp/powlshaw-audit-v4.patch` **无需改动**，对终态 HEAD `23b7442` 的 pristine index apply-check 通过；干净树 `23b7442 + patch` 下 verify ×2、build ×2、CSP E2E、R3B E2E、db:fk、清洁库迁移+seed 全绿；final-v6 DB 计数与 verify-report 22/22 与外部声明一致，页面 smoke 三路 200 独立复现。

## 2. 交付物（本次唯一交付，未变）

| 项 | 值 |
| --- | --- |
| Patch | `/tmp/powlshaw-audit-v4.patch`，**sha256 不变** `b990a05bf32ac5ccb76b521a57540c7d27f5aad7a94291e29ec4a380aec38974` |
| Patch 内容 | 4 files +324/−24：`apps/web/src/server/salon/write.ts`(+27/−2)、`tests/flash-p6-salon-search.test.ts`(新增 202)、`tests/flash-csp-nonce.test.ts`(+22/−18)、`tests/r3b-http-forbidden.test.ts`(+73/−4) |
| 干净树 | `/e/Tzimtzum/powlshaw-clean-t28b` @ `23b74424e059a66eb5d149e63237f16917ca9c32` |
| apply 复核 | 干净树 pristine index `git apply --cached --check` → **CLEAN_INDEX_OK**；core index（HEAD 23b7442）→ **CORE_INDEX_OK** |
| working-tree apply | 恰 3 M + 1 new，无冲突 |
| `pnpm install --offline --frozen-lockfile` | Already up to date（271ms） |

`23b7442` 相对 v5 基线 `e6ae42d` 的提交范围（`61f705e` 方案 A 折叠 + `23b7442` 三处静默丢数据缺口）：5 files（`import-bundle.ts`、`verify-migration.ts`、`tests/flash-p3-migration-bundle.test.ts`、`tools/legacy-migration/src/bundle.ts`、docs），**与 patch 4 文件 NO_OVERLAP**，无 package/lock/config 变化。

## 3. 干净树门禁（`23b7442 + patch`）

| 门禁 | 结果 |
| --- | --- |
| `pnpm verify` #1 | **EXIT 0**；105 files passed +1 skipped(106)，**2086 passed / 31 skipped (2117)** |
| `pnpm verify` #2 | **EXIT 0**（连续两轮全绿）；同计数 |
| 分阶段 | format:check 0、lint 0、typecheck 0、test 0、db:fk 0 |
| `pnpm build` #1 | attempt 1 **EXIT 139**（Windows 0xC0000005 段错误，`Finalizing page optimization` 后、phase0-csp 前）→ attempt 2 **EXIT 0**（日志未单列 BUILD_ID） |
| `pnpm build` #2 | attempt 1 **EXIT 0**；两次占位符扫描均为 **0**（`build-2.log`/`build-3.log` 仅记退出码，未记 BUILD_ID） |
| CSP manifest | 25 个唯一 sha256；script-src **无** nonce / unsafe-inline / strict-dynamic；media-src `'self'`；source `/:path*` |
| `CSP_BUILD_CHECK=1 CSP_E2E=1` | **EXIT 0，31/31 passed** |
| `R3B_HTTP_E2E=1` | **EXIT 0，8/8 passed** |
| `pnpm db:fk-check` | **EXIT 0**：applied 5 migrations、50 tables、FTS5 ok、0 FK、integrity ok |
| 清洁库 migrate | **EXIT 0**：`0000_wandering_human_fly.sql`、`0001_search_documents_fts.sql`、`0002_preserve_fts_sentence_token.sql`、`0003_v6_delta.sql`、`0004_retire_book_originals.sql`（count 5） |
| 清洁库 seed | **EXIT 0**：totalRows **69**；`--reset` 重跑仍 69（幂等） |
| 清洁库 fk | **EXIT 0**：50 tables、FTS5 ok、0 FK、integrity ok |

## 4. final-v6 终态只读核验（不写库）

DB 副本：`final-v6/powlshaw-final.db` → 复制到干净树 `.tmp-final-v6-copy.db` 后查询；原库 mtime/size 全程 18:52:42 / 130535424 未变。

| 计数 | 实测 | 外部声明 |
| --- | --- | --- |
| works | 682 | 682 ✅ |
| authors | 682 | 682 ✅ |
| event_submissions | 690 | 690 ✅ |
| reviews | 3538 | 3538 ✅ |
| events | 36 | 36 ✅ |
| event_tracks | 50 | 50 ✅ |
| event_judges | 166 | 166 ✅ |
| media_assets | 77 | 77 ✅ |
| 表总数 | 56（含 FTS 影子表） | — |

- `verify-report.json`：解析 **22 checks / 22 ok / 0 failed**（含 works 682 published invariants、36 single-layer edition events round_code/parent_event_id 全 NULL、reviews 3538 且 reviewer_user_id NULL、bundle PII 0 high-risk 等）。
- 页面 smoke（自跑，`next start` 指向 DB 副本，用后关服）：`/powlshaw/legacy-1` **200**（HTML 含「**56 篇**」）；`/reviews/legacy-1` **200**（**20 个 `<article>`**）；`/events/legacy-1` **200**。三路均与外部声明一致。
- 两轮导入幂等 `inserted 全 0` 为外部 verify-gate 证据（日志 `final-v6/verify-gate.log`），本次未重放导入。

## 5. 与 v5 / pre-A 的差异

- 干净基线上移：`e6ae42d` → **`23b7442`**（方案 A 折叠 + 静默丢数据缺口修复）；patch 不变、apply 仍 0。
- 终态形态变化（方案 A）：events **74 → 36**、event_submissions **742 → 690**，新增 `event_tracks` **50**、`event_judges` **166**；works/authors/reviews/media 不变（682/682/3538/77）。
- 门禁计数不变：verify 仍 2086 passed / 31 skipped；CSP 仍 25 唯一 sha256、CSP E2E 31/31、R3B 8/8、db:fk 5/50/0、清洁库 seed 69。
- 构建 flake 复现：v5 两轮 build 均 attempt 1 通过；v6 build #1 attempt 1 段错误（139）后重试通过，build #2 attempt 1 通过。Windows 原生 `0xC0000005` 环境 flake 仍在（与本审计 patch 无因果）。

## 6. 残余 handoff（与 v4/v5 一致，未新增；v6b 恢复全部条目）

### 6.1 外部 P6（salon/lab）三项，不得省略

- `apps/web/src/server/queries/salon.ts:320`：`hasAnthologyBundle` 以 `cards.length >= 3` 判定，契约注释口径为 `referencedWorks.length >= 3`；两者在过滤/隐藏作品时不等价。修复锚点见 `/tmp/powlshaw-audit-fix-r6.md`。
- `apps/web/src/server/salon/write.ts` 的 create/update/delete 写路径缺少 `revalidateSalonTags`，salon 缓存失效不完整；锚点同上。
- `apps/web/src/server/queries/salon.ts:921/:936/:954` 为 `'use cache'` 但无 `cacheLife("minutes")`，缓存寿命未声明。

### 6.2 16 条 `PENDING_UI_HANDOFF`（state-core.md:37/39/123）

以下路由仍为 hash-only 静态/ISR 壳，**不是已修复**；CSP E2E 以 `PENDING_UI_HANDOFF` 显式 fail-closed：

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

另：UI 侧 `/reading/<不存在 slug>` 返回 200 软 404（`noindex`/`no-store`/`x-ps-gate:1`，无正文 canary）；若 UI 改真 404，需同步 `tests/r3b-http-forbidden.test.ts`。

### 6.3 主窗 / 环境 / 冻结面

- `AGENTS.md:71-72`、`specs/v6/01-*.md:74/217/228` 的 `rewrite{status:403}` 与 proxy 直出 403 的文档对齐；`PS_ALLOWED_ORIGINS`/`PS_TRUST_PROXY_IP` 部署变量（r4）。
- `docs/handoff/audit-v6/audit.patch` 仍为 v3c（`dc443444…`），待 captain 换 v4（本次未改 docs）。
- Windows 上 vitest/next build 存在非确定性原生崩溃（本次 build #1 139 后重试通过）；最终 CI 建议 Linux 门禁。
- `frozen-pre-a.md` 更新由 captain 执行。

## 7. 执行窗口与漂移（重要）

- 窗口：19:00:41 基线 → 19:08:09 收尾。HEAD 全程 **`23b7442` 未变**；audit 4 文件 sha256 start/end 完全一致；未 commit/push、未改源码。
- 基线 dirty：3 M（audit）+ 6 untracked（4 docs + `flash-p6-salon-search.test.ts` + `frozen-pre-a.md`）。
- **漂移**：`tools/legacy-migration/src/bundle.ts` 于 **19:06:10** 被外部再次改写（+30/−19 行，改「保留评议最多投稿」折叠逻辑），当前 worktree ≠ `23b7442`，与「迁移路径干净且 18:57–18:59 无新写」声明不符。该文件不在 patch、不在 audit 统计、也不影响本次干净树复验（复验用的是 23b7442 提交态）；但**若最终合并以工作树为准，需重新冻结并复跑本报告门禁**。
- final-v6 DB 全程未被本审计写入（仅复制后查询；原库 mtime/size 未变）。

## 8. 证据清单

`/tmp/powlshaw-verify-t41/`：`verify-1.log`、`verify-2.log`、`build-1.log`（crash 139）、`build-2.log`（exit 0）、`build-3.log`（exit 0；两者均未记 BUILD_ID）、`csp-e2e.log`、`r3b.log`、`db-fk.log`、`clean-migrate.log`、`clean-seed.log`、`clean-seed-reset.log`、`clean-fk.log`、`counts.cjs`、`smoke-server.log`、`powlshaw_legacy-1.html`、`reviews_legacy-1.html`、`events_legacy-1.html`。
