# PowlShaw V6 审计 — v1d 最终干净树复验报告（含 salon）

生成：2026-12-09 16:48 +08:00 ｜ 执行：runtime-verifier（t36 / attempt 2 `0cb5add6-16fa-473b-b092-4113b53e6b6b`）
结论：**PASS**。干净 worktree @ `03a9dae` + `/tmp/powlshaw-audit-v4.patch` 下，除本机已知 Windows/并发 flake 外全部门禁通过；不再需要 scaffold。

## 1. 交付物与边界

| 项 | 值 |
| --- | --- |
| 最终 patch | `/tmp/powlshaw-audit-v4.patch`，sha256 **`b990a05bf32ac5ccb76b521a57540c7d27f5aad7a94291e29ec4a380aec38974`**，19012 B |
| patch 内容 | 4 files，**+324/−24**：`apps/web/src/server/salon/write.ts` +27/−2；`tests/flash-p6-salon-search.test.ts` 新增 202；`tests/flash-csp-nonce.test.ts` +22/−18；`tests/r3b-http-forbidden.test.ts` +73/−4 |
| 干净树 | `/e/Tzimtzum/powlshaw-clean-t28b`，detached **`03a9daeb7f6fb3c2ee9a610a2cff0fabf7af7768`** |
| pristine apply | 干净树 `git apply --cached --check` **OK**；core index（HEAD）`git apply --cached --check` **OK**；working-tree `git apply` 后 status 恰为 3 M + 1 new |
| core 源码边界 | core HEAD `03a9dae` 未变；工作树仍为 4 个 audit 代码文件 + docs；4 文件 start/end SHA-256 完全一致；**未 commit/push、未改源码** |
| docs（不入 code patch） | `docs/handoff/state-core.md`（M，sha256 `ebdf7cc2…d61f`，+10 行审计段）；`docs/handoff/audit-v6/{audit.patch,final-report.md,final-verdict.md,handoff.md}`（未跟踪 docs 副本） |

## 2. 证据表（干净树 @03a9dae + patch，`/tmp/powlshaw-verify-t36/`）

| 门禁 | 结果 | 证据 |
| --- | --- | --- |
| `pnpm install --offline --frozen-lockfile` | EXIT 0（Already up to date，294ms） | `install`（终端）；HEAD 漂移仅 legacy 10 文件，package/lock/config 零变化 |
| `pnpm verify` #1 | **EXIT 0 全链绿** | `verify-1.log`：105 files passed +1 skipped(106)，**2083 passed / 31 skipped (2114)**，18.94s；format/lint/typecheck/test/db:fk 全过 |
| `pnpm verify` #2 | **EXIT 1（仅 test 阶段环境 flake）** | `verify-2.log`：format/lint/typecheck 过；test 阶段 unhandled `[vitest-pool]: Worker forks emitted error` / `Worker exited unexpectedly`（libsql 原生 worker 崩溃）；104 files/2082 tests |
| 分阶段退出码 | format:check **0**、lint **0**、typecheck **0**、test(默认) **0**、test(`--maxWorkers=2`) **0**、db:fk **0** | `stage-*.log`；test 默认与串行均 **2083 passed / 31 skipped** |
| `pnpm build` #1 | **EXIT 0**（attempt 1/1），BUILD_ID `5MrTMuRKEAU7cQpJmaTDG` | `build-1-1.log`：Compiled 11.4s，31 workers，70 static pages |
| `pnpm build` #2 | **EXIT 0**（attempt 2/2；attempt 1 为已知 0xC0000005 段错误 EXIT 139） | `build-2-1.log`（崩溃）/`build-2-2.log`；BUILD_ID `ucz3qUMrzIIy8eqkfv7Z7`；`__PHASE0_CSP_*` 占位符扫描 = **0** |
| CSP manifest | 1 条 `/:path*` 策略；**25 个唯一 sha256**；`script-src` **无 nonce、无 unsafe-inline、无 strict-dynamic**；`media-src 'self'`；`style-src 'self' 'unsafe-inline'` | routes-manifest 解析命令输出 |
| `CSP_BUILD_CHECK=1 CSP_E2E=1` | **EXIT 0，31/31 passed** | `csp-e2e.log` |
| `R3B_HTTP_E2E=1` | **EXIT 0，8/8 passed**（含 UI 软 404 适配、未报名 403、sealed/draft 403、RSC 403、`/_forbidden` 404） | `r3b-e2e.log` |
| `pnpm db:fk-check` | EXIT 0：applied 5 migrations、**50 表、FTS5 ok、0 FK violation、integrity ok** | `stage-db-fk.log` / verify 日志 |
| 清洁临时库重放 | migrate EXIT 0（5 迁移 `0000…0004`）；seed EXIT 0（**69 行**）；seed `--reset` EXIT 0（69 行，幂等）；FK EXIT 0（50 表/FTS5/0 FK） | `clean-db-*.log`，DB 用后删除 |

### flake 归因（不计代码失败）
- verify #2 唯一失败为 vitest worker 原生崩溃；同内容单跑 test 默认/串行均 2083 passed，verify #1 整链绿。
- build #2 首次段错误 `0xC0000005`（Windows 已知，崩溃总在 Finalizing 后、phase0 未跑），重试即绿；与 t7–t33 样本一致。
- 建议最终 CI 在 Linux 跑（`.github/workflows/ci.yml` 已含 verify/build/CSP/db-fk/备份冒烟）。

## 3. 与 v3c 的差异（本版新增）
- HEAD 由 `7994400` → `03a9dae`（cfbf7eb+03a9dae 两个外部 legacy 修复提交），`import-bundle.ts`/`verify-migration.ts` 已被吸收，**不再入 patch**；无 scaffold 即 typecheck EXIT 0（不再有外部 legacy 7 条错误）。
- 测试面扩大：新增 `tests/flash-p6-salon-search.test.ts` 6 例（salon 检索生产者闭环），总计 **2083 passed / 31 skipped**（v3c 为 2075/31）。
- CSP manifest 25 sha256（与 v3c 一致；UI 合并后为 25，早期阶段态 218 已作废）。
- R3B 以 8/8 为准（v3c 同）。

## 4. salon 生产者闭环（t35 并入 patch）
- `apps/web/src/server/salon/write.ts` +27/−2：create/update 在同一写事务内调用 `rebuildSalonPostSearchDocument`；delete 三路径（无回复硬删、有回复软删、并发回复二次判定、已删幂等）在 `withWriteTransaction` 内收敛文档（行消失/软删即删文档）。
- 测试：`flash-p6-salon-search.test.ts` 6 例（create 文档+FTS 同提交、excerpt/tokens 对齐 canonical、members_only scope、update 全量替换旧 token、硬删/软删 0 文档 0 FTS 孤儿、非法 create 无残留）。
- 残余（非本 patch）：`D22` 引文收窄不联动 salon scope（pre-existing，待规格裁决）；`verify-migration` 已有 salon 投影（`verify-migration.ts:616/625/1433`，`doc_type='salon'`），无需补。

## 5. 残余 handoff（不属 audit patch）
- **外部 P6（salon/lab）**：`hasAnthologyBundle` 口径（contracts 注释 `referencedWorks.length>=3` vs 实装过滤后 `cards.length>=3`，建议改文档/MT-P6-06）；salon 写路径缓存失效 `revalidateSalonTags`（r6 报告 /tmp/powlshaw-audit-fix-r6.md 有可粘贴实现与 5 个写函数锚点）；`queries/salon.ts` 三处缓存壳补 `cacheLife("minutes")`。
- **主窗/V6.1 文档**：`AGENTS.md:71-72` 与 `docs/superpowers/specs/v6/01-*.md:74/217/228` 的「rewrite{status:403}」需改为「proxy 直出 403」（t22）；`PS_ALLOWED_ORIGINS`/`PS_TRUST_PROXY_IP` 部署变量（r4）；三树 `.github/workflows/ci.yml` 均已含 verify/db-fk/build/CSP 门（P1-10 已闭）。
- **UI（已合并 9ec8b67）**：`/reading/nope` 为 UI 流式软 404（HTTP 200 + `noindex` + `no-store` + `x-ps-gate:1`，无正文 canary）——r3b3 测试已按此契约断言；若 UI 后续改回真 404，需同步 `tests/r3b-http-forbidden.test.ts`。
- **环境/CI**：Windows 上 vitest 默认并发与 next build 存在非确定性原生崩溃；建议 Linux 门禁 + 串行 fallback 记录（本报告已给双证据）。

## 6. 复核命令
```bash
cd /e/Tzimtzum/powlshaw-clean-t28b
git rev-parse HEAD                     # 03a9dae…
git apply --cached --check /tmp/powlshaw-audit-v4.patch && echo OK
git apply /tmp/powlshaw-audit-v4.patch
pnpm install --offline --frozen-lockfile
pnpm verify
pnpm build
CSP_BUILD_CHECK=1 CSP_E2E=1 pnpm exec vitest run tests/flash-csp-nonce.test.ts
R3B_HTTP_E2E=1 pnpm exec vitest run tests/r3b-http-forbidden.test.ts
pnpm db:fk-check
node --import ./scripts/ts-run.mjs apps/web/scripts/db-migrate.ts --url file:E:/tmp/replay.db
node --import ./scripts/ts-run.mjs apps/web/scripts/seed-local.ts --db file:E:/tmp/replay.db --json
node scripts/db-fk-check.mjs --url file:E:/tmp/replay.db
```
证据目录：`/tmp/powlshaw-verify-t36/`（verify-1/2、stage-*、build-*、csp-e2e、r3b-e2e、clean-db-*）。
