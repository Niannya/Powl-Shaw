# 冻结证据：方案 A 之前的迁移基线（e6ae42d）

> 状态：**已收口（v7 终态）**。本文件原为「方案 A」实施前的冻结证据；方案 A + 静默丢数据修复 + `af74fb7` 保留策略已在 `68647cf`（代码基准 `af74fb7`）完成，v7b 复验 PASS（见 §6）。
> 冻结时间：2026-12-09 18:38（Asia/Shanghai）｜收口时间：2026-12-09 19:52（Asia/Shanghai）

## 1. 冻结对象

- core HEAD：`e6ae42d3872ae66d4938d388688668f1efc79ce1`
- 审计补丁：`/tmp/powlshaw-audit-v4.patch`
  - SHA-256：`b990a05bf32ac5ccb76b521a57540c7d27f5aad7a94291e29ec4a380aec38974`
  - 19012 B，4 files，+324/−24
  - 对 `e6ae42d` pristine / core index `git apply --cached --check` 均为 exit 0
- 干净树复验：`/tmp/powlshaw-audit-final-report-v5.md`（t39，PASS）

## 2. 门禁证据（e6ae42d）

| 项 | 结果 |
|---|---|
| `pnpm verify` ×2 | 105 files，**2086 passed / 31 skipped**，exit 0 |
| `pnpm build` ×2 | 均一次成功；BUILD_ID `Hc2R0496…` / `JBfdoGsP…`；占位符 0 |
| CSP | 25 sha256，无 nonce/unsafe-inline；E2E **31/31** |
| R3B HTTP | **8/8** |
| db:fk | 5 迁移 / 50 表 / FTS5 ok / 0 FK |
| 清洁库 | migrate 5 + seed **69 行**，`--reset` 幂等 |

## 3. 迁移计数（e6ae42d 的 final-v3 DB）

- `works` 682、`authors` 682、`event_submissions` 742、`reviews` 3538、`events` 74、`media_assets` 77
- 外部 verify-migration：22/22
- 两轮导入幂等；同届同正文 hash 重复组 0

## 4. 为什么不是终态

`e6ae42d` 之后，另一条车道正在实施「方案 A：轮次子事件末端折叠」（见 `docs/handoff/ui-round-aggregation-plan.md`），活跃 WIP 包括：

- `apps/web/scripts/import-bundle.ts`
- `apps/web/scripts/verify-migration.ts`
- `tools/legacy-migration/src/bundle.ts`
- `tests/flash-p3-migration-bundle.test.ts`

预期方案 A 提交后会重建单层事件 final DB（`events` 74→36），届时必须按新 HEAD / 新 DB 重新生成干净证据（v6），不得把本文件当作最终交付。

## 5. 当前动作（历史）

- t40（v5 终审）已取消，避免把 pre-A 证据误判为终态。
- 不触碰上述 4 个迁移 WIP 文件。
- 等方案 A 提交、final DB 重建后，再按新 SHA 重绑终审。

## 6. 收口结果（v7 终态，2026-12-09 19:52）

最终基准：**代码 `af74fb7` + docs `68647cf`**；final DB
`E:/Tzimtzum/powlshaw/.shared-local-data/final-v7/powlshaw-final.db`；bundle `migration-bundle-t37/`。

- **v7 干净复验（t44）PASS**：干净树 `68647cf + patch`，patch 仍 `b990a05b…`/19012 B/4 文件，两树 apply-check 0；
  verify ×2 **2086 passed / 31 skipped**、build ×2（#1 SQLITE_BUSY 后重试）、CSP 31/31、R3B 8/8、db:fk 5/50/0、清洁库 5+69。
- **计数**：works 682 / authors 682 / event_submissions 690 / reviews 3538 / events 36 / event_tracks 50 /
  event_judges 166 / media_assets 77；verify-report **22/22**；两轮导入第二轮 inserted 全 0；storage v6↔v7 零差异。
- **v7b 复核（t46）PASS**：报告 `final-report-v7.md`（sha `ff3565f3…`，sidecar 同步）与 `final-verdict-v7b.md` 已入库；
  v6 文件已标 **superseded**；`audit.patch` = v4 `b990a05b…`。
- **不等于 v6**：DB Δ4096 B；三页 HTML sha 均不同（diff 4153/3445/110 B），差异仅限 af74fb7 的 49 个投稿 ID 互换、
  147 行 reviews 改挂；不得声称字节等价。
- **页面 smoke 真实结果**：`/powlshaw/legacy-1` 200/56 篇；`/reviews/legacy-1` 200/20 article；
  `/events/legacy-1` **200 但是 404 壳**（`__next_error__`、4×404、未 redirect `/powlshaw/1`）；
  `/events/nonexistent` 200 软 404。两者列为残余 UI/路由 handoff，**不是 smoke 通过**。
- **其他残余未闭合**：16 条 UI `PENDING_UI_HANDOFF`、P6 三项、主窗 docs/env（`PS_ALLOWED_ORIGINS`/`PS_TRUST_PROXY_IP`）、
  `/reading/nope` 软 404、Windows 139/SQLITE_BUSY 抖动；详见 `final-report-v7.md` §5。
