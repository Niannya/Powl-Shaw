# 后端 V6 审计 · 最终交接包（i2b / t31）

生成时间：2026-12-09 16:20 +08:00（最后更新 16:22，补充工作树漂移）
生成者：runtime-verifier（attempt `d75b41f3-b335-4600-b0c2-b4503281fc7e`）
性质：**只读整理，未 commit / 未 push / 未部署**。本文件汇总 t34 PASS 后的交付物、复现方式、残余 handoff 与漂移勘误；除 `docs/handoff/state-core.md` 追加审计段（未提交）外未改任何文件。

## 0. 结论

- **t34 裁决 PASS**：`/tmp/powlshaw-audit.patch`（sha256 `dc443444…a856dad`，4 文件 +177/−28）在干净树 `7994400f…` 上 audit-owned 全绿（scaffold 下），残余全部是 external legacy / 外部 P6 / 主窗-UI handoff，且已如实列示。
- **`pnpm verify` 整链不宣称全绿**：无 scaffold 时根 typecheck 红，唯一首因是外部 legacy 在途（§4）；分项门禁见 §3。
- 交付物可复核、可重放；patch 对 pristine HEAD index `git apply --cached --check` 通过。

## 1. 交付物清单（SHA-256 / 范围）

| 文件 | SHA-256 | 大小 / 范围 | 说明 |
| --- | --- | --- | --- |
| `/tmp/powlshaw-audit.patch` | `dc443444679fb913598e3d131b3fdaf42141d383538062644ea57d914a856dad` | 13158 B；4 files changed, **+177/−28** | **最终交付 patch**（已 Prettier 格式化） |
| `/tmp/powlshaw-audit.raw.patch` | `9b4a623518d936121dda733a70e133ffcb098e36ecde8f488bca1899a8097772` | 13118 B | 同一改动的格式化前版本；差异仅在 `verify-migration.ts` 排版（行号偏移 2–5） |
| `/tmp/powlshaw-audit-final-report.md` | `5cc85048dada9de573879d2ea425a49bb255020ac48a62b3cc91ce3f3634f9a0` | 12641 B / 152 行 | t33 验证报告（被 t34 裁决绑定） |
| `/tmp/powlshaw-audit-final-verdict-v2.md` | `67d7b626120be26b152e9c88be5e078e56d3271824a7e5e43ccf78674a378a5c` | 6297 B / 68 行 | t34 最终核验裁决（PASS） |
| `/tmp/powlshaw-verify-scaffold.patch` | `9cf6a8e784deec73ec09d7c5768015741f184e9d7489d41640f1a59ad243c539` | 1705 B | **仅验证用 scaffold，不交付** |
| `/tmp/powlshaw-external-legacy.patch` | `1628ab2dbe0476b10781a68cc0c9ffed8a7538928fd2890499fadd7236092acd` | 15838 B | 外部 legacy 在途快照（**不交付**，仅归因） |

### 1.1 changedPaths（精确 4 条，全部 audit-owned）

| 路径 | numstat |
| --- | --- |
| `apps/web/scripts/import-bundle.ts` | +10/−5 |
| `apps/web/scripts/verify-migration.ts` | +72/−1 |
| `tests/flash-csp-nonce.test.ts` | +22/−18 |
| `tests/r3b-http-forbidden.test.ts` | +73/−4（含 t32 软 404/noindex 断言） |

排除项：外部 legacy `tools/legacy-migration/src/{bundle,catalog,types}.ts`；P6/salon 与 `tests/flash-p6-*`、P3 测试当前不在本 patch；`tests/p5-consumer-bridges.test.ts` 的 9/9 更新已在 base（sha `4821a7df…d1f8f6`，`git status` clean）。

### 1.2 证据目录

`/tmp/powlshaw-verify-t33/`：`typecheck-noscaffold.log`（EXTERNAL 首因）· `typecheck-scaffold.log`（0）· `format.log` · `lint.log` · `test-serial-1.log` / `test-serial-2.log` · `build-B1-a1.log` / `build-B2-a1.log` · `build-summary.txt` · `csp-manifest.json` · `csp-e2e.log` · `r3b-http.log` · `dbfk.log` · `db-migrate.log` / `db-seed.log` / `db-fk-clean.log` · `replay/`（清洁临时库）。

## 2. 干净 HEAD 与 patch 应用方式

- **Base HEAD**：`7994400f2742ebcd1d4a9200c2beea1d5135a91a`（core `feat/core`；较 9ec8b67 仅 `docs/handoff/state-core.md` ±5 行）。
- **干净 worktree**：`/e/Tzimtzum/powlshaw-clean-t28b`（detached 7994400f…；`git status` 仅 patch 4 文件 + scaffold 2 文件，无 UI/外部 legacy 内容）。
- **应用方式**：

```bash
cd /e/Tzimtzum/powlshaw-clean-t28b
git checkout --force --detach 7994400f2742ebcd1d4a9200c2beea1d5135a91a
git apply --check /tmp/powlshaw-audit.patch
git apply         /tmp/powlshaw-audit.patch
# 仅验证用（不交付）：
git apply /tmp/powlshaw-verify-scaffold.patch
```

- **前置环境**：Node 24.21.0 / pnpm 11.19.0 / Next 16.4.6；`pnpm install --offline --frozen-lockfile`（EXIT 0，793 packages reused，31.2s；clean tree 的 `node_modules` 复用 t28 安装）。
- `.local-data` 为指向 `E:/Tzimtzum/powlshaw/.shared-local-data` 的符号链接（gitignored，不在 patch 内）。清洁库复现用 `POWLSHAW_LOCAL_DATA_DIR=<tmp>` 隔离。
- 对 **core 工作树 index** 的 `git apply --cached --check /tmp/powlshaw-audit.patch` 亦通过（16:19 复核）。

## 3. 门禁结果（干净树 7994400 + 交付 patch）

| # | 门禁 | 命令 | 结果 |
| --- | --- | --- | --- |
| 1a | 根+web typecheck（无 scaffold） | `pnpm typecheck` | **EXIT 2**，7 条全部落外部 legacy（§4） |
| 1b | 根+web typecheck（+scaffold） | `pnpm typecheck` | **EXIT 0**（scaffold 不交付） |
| 2 | format:check | `pnpm format:check` | **EXIT 0**（"All matched files use Prettier code style!"） |
| 3 | lint（root + web） | `pnpm lint` | **EXIT 0** |
| 4 | test 串行 ×2 | `pnpm test -- --maxWorkers=2` | **EXIT 0 ×2**；104 files（105，1 skipped）/ **2075 passed / 31 skipped**（16:00:16 / 16:00:37） |
| 5 | build ×2 | `pnpm build` | **EXIT 0 ×2**（首次即过）；`BUILD_ID DpO7_gSDKTnVJg-rnCSZW`（两轮相同） |
| 6a | CSP manifest | routes-manifest 解析 | 1 条 header（`/:path*`）、**25 个 sha256**、无 `nonce-`、`script-src` 无 `unsafe-inline`、无 `strict-dynamic` |
| 6b | CSP E2E | `CSP_BUILD_CHECK=1 CSP_E2E=1 pnpm exec vitest run tests/flash-csp-nonce.test.ts` | **EXIT 0**；**31/31 passed** |
| 7 | R3B HTTP E2E | `R3B_HTTP_E2E=1 pnpm exec vitest run tests/r3b-http-forbidden.test.ts` | **EXIT 0**；**8/8 passed**（含软 404 noindex/no-store/no-canary 与未报名 403） |
| 8 | db:fk-check | `pnpm db:fk-check` | **EXIT 0**；applied 5 migrations、**50 表**、FTS5 ok、**0 FK violation**、integrity ok |
| 9 | 清洁临时库重放 | `db-migrate.ts` + `seed-local.ts --reset` + `db-fk-check --url` | **EXIT 0 ×3**；迁移 0000–0004（5 条）、seed **69 行**（23 表）、FK 0 |

补注：
- build 后 `grep -rl '__PHASE0_CSP_'` 仅命中 2 个 proxy 模板 chunk 源文件（`server/chunks/[root-of-the-server]__05g7luqj2--xr._.js{,.map}`，内含占位符/正则源码）；HTML/路由产物 0 处、routes-manifest 已 finalized → phase0-csp 替换正常。
- **Windows build 抖动**：历史样本有 `0xC0000005 / exit 139`（崩溃均在 Finalizing 后、phase0 未跑）；t33 本轮 2/2 首次通过。**不能把单次 crash 当代码失败，也不能把 2/2 当永久稳定**；建议 Linux CI 复跑。
- `pnpm verify` 是 5 段串联（format→lint→typecheck→test→db-fk），因无 scaffold typecheck 红，**不得声称整链通过**；上表为分项证据。

## 4. EXTERNAL — 外部 legacy 未完成（“无 scaffold”根的精确 handoff）

无 scaffold 根 typecheck **EXIT 2** 的精确 7 条（交付 patch 行号；raw patch 版为 import-bundle 194/195/212、verify-migration **26/355/373/395**）：

1. `apps/web/scripts/import-bundle.ts(194,49)/(195,49)/(212,15)`：`Property 'parentEventId' does not exist on type 'BundleEvent'`
2. `apps/web/scripts/verify-migration.ts(28,3)`：`Module '.../catalog.ts' has no exported member 'resolveLongReviewRoundCode'`
3. `apps/web/scripts/verify-migration.ts(358,34)/(376,17)/(400,39)`：同 `parentEventId` 缺失

另：外部 dirty `tools/legacy-migration/src/bundle.ts`（81302 B，mtime 05:51）**本身语法损坏**：
`bundle.ts(1697,5) const ensureRoundSubmission = (` 后紧跟 `if (raw.edition === null) continue;` → `TS1109 Expression expected` / `TS1128`（`prettier --check` 同报）。

**交接动作**（外部 legacy owner）：完成三件套 `BundleEvent.parentEventId`、`catalog.resolveLongReviewRoundCode`、修复 `bundle.ts:1697` 语法后，在 HEAD 上重跑 `pnpm typecheck && pnpm build`；**本 patch 无需改动**。audit patch 不依赖也不包含外部文件；本轮仅在标注 scaffold 下取得 audit-owned 全绿。

## 5. UI 软 404 与 CSP 25 口径

- **`/reading/nope` 软 404**：UI Wave3/4（9ec8b67）后返回 **HTTP 200**（Next 16 流式 `notFound()` 在 shell flush 后触发）；t32 已更新断言：接受 `200|404`，200 分支强制 noindex（header 或 body meta）+ `private, no-store` + 无 canary；sealed/draft 403、未报名 403、RSC 403、`/_forbidden` 404 保持。本 patch 含该更新，干净树 **8/8 绿**（t28 的 7/8 作废）。
- **CSP 25 vs 218**：b52acdf 时 prerender shell 多 → 218 个内联脚本哈希；9ec8b67 UI 合入后多数页 dynamic 化（`/about`、`/login`、`/register`、`/reset-password`、`/lab`、`/salon*` 均 `ƒ`）→ **25 个 sha256**。hash-only 机制未变，CSP_E2E 31/31（含“每个 hash-only shell 均被覆盖”断言）。若后续 UI 重新静态化，需重跑 `pnpm build` 重生成。

## 6. 外部 P6 handoff — salon 搜索生产重建未接线

- `apps/web/src/server/search/documents.ts:533` `rebuildSalonPostSearchDocument` 在**生产代码 0 调用**：全仓仅 `tests/search-documents-producers.test.ts:16,175,184` 引用；`server/salon/write.ts` 无 import。
- 即 salon 帖子的 `search_documents` 生产重建尚未接线（P0-01 的 salon 分片未闭环）。需 P6 车道在 salon 写路径（或 `after()`/cron 队列）调用该 producer。**R2 状态记为 partial / external P6，不得整体关闭**。

## 7. 主窗 / 冻结文档 / env 清单

1. **文案旧口径（主窗改 V6.1）**：`AGENTS.md:71-72` 与 `docs/superpowers/specs/v6/01-platform.md:74/217/228` 仍写 `rewrite('/_forbidden',{status:403})`、`x-ps-internal-user` 复用 → 应改为「proxy 直出 403」「注入已删」。
2. **env 文档缺口**：specs 01 环境变量表缺 `PS_ALLOWED_ORIGINS`、`PS_TRUST_PROXY_IP`（代码已支持：`apps/web/src/server/http/origin.ts:26,113`、`apps/web/src/server/auth/tokens.ts:76,82`）→ 主窗补文档。
3. **CI / 冻结区**：P1-10/P1-18（main/UI `.github/workflows/ci.yml` 仅 `pnpm verify`，无 db-fk/build/CSP）；root `package.json` 的 `db:migrate` 别名；`phase0-csp.mjs`、`next.config.ts`、`packages/contracts/**` 仍为冻结区，本轮未改。
4. **V6.1 建议**：`review_seconds` 缺 `reviewer_user_id`（FK 哨兵根因）；`contracts` `ActionType` union 缺 `review_second`；`hasAnthologyBundle` 口径（`contracts/dto/views.ts:1076` 注释 vs 实装 `cards.length>=3`，建议按 t15/r6 方案 A 改文档或 MT-P6-06 措辞）。
5. **文档/测试边界**：`/tmp/powlshaw-audit-fix-r6.md` 含 P6 协调报告与逐行建议（notes 锚点 `id="note-<postRef>"` 硬契约、P1-1 salon `revalidateSalonTags`、P0-2 P6 lint）；本轮未执行。

## 8. 残余风险与未闭合项（不属本 patch 范围）

- **P0-01**（检索生产者）：`work_chapter` 无 producer；`book_chapter`/`salon` producer 未接线（r5 无报告）。
- **P1-15**：`reviews.import_dedup_hash` 仍写 NULL；xlsx 无生产调用者。
- **P1-16** 依赖 P0-01；**P1-04 / P1-17** 外部 open（salon 缓存失效、anthology 口径）。
- **R2 salon 搜索重建**：external P6（§6）。
- **R3B**：8/8 已复现；`/_forbidden` 直访 404、无权直出 403（proxy 不再依赖 rewrite status）。
- **环境**：未跑真实 Turso Cloud / R2 / Fluid Compute / 浏览器 hydration；Windows build 偶发 `0xC0000005`；默认高并发 vitest 偶发 `libcrypto malloc failure` / Windows `EPERM rename`（串行 ×2 全绿）。
- **工作树状态**：core 仍未 commit/push；本交接未改源码（仅 state-core.md 追加审计段，未提交）。

## 9. 漂移与勘误（重要）

1. **HEAD 稳定**：t33 生成 patch 至本交接（15:59 → 16:20）HEAD 恒为 `7994400f…`；patch 对 index 仍 `apply --check` 通过。
2. **core 工作树 dirty 8 → 12 条**（16:19 → 16:21）：审计 4 文件 + 外部 legacy 3 文件 + 外部 P3 测试 4 件（`tests/flash-p3-migration-scan.test.ts` mtime 16:10:15、`flash-p3-import.test.ts`、`flash-p3-migration-bundle.test.ts`、`flash-p3-migration-verify.test.ts`，16:1x–16:2x 持续新增/改写，均非 audit 域）。外部 legacy 团队仍在写，`git status` 的条数只是瞬时快照。
3. **verify-migration.ts 已漂移出 t33 快照**：mtime **16:14:08**、当前 sha256 `cfb1ccee94eececa3e9394582f28026185ff12a0854fbd741dfcf25eead1c050`（t33 生成 patch 时为 `94ce8b81…`）。diff 新增 `resolveLongReviewRoundCodes` 与 `checkEventRoundMapping`（约 +10 行），**不在交付 patch 内**。处理建议（二选一，需对应 owner）：
   - (a) 以 `/tmp/powlshaw-audit.patch`（dc443444）为**已裁决最终字节**（绑定 t33 快照），新改动另行走一轮验证；
   - (b) 把新内容并入后重生成 patch 并重跑 §3 门禁（本轮 t31 只读，不做）。
4. **报告 §2 勘误**（t34 指出）：`verify-migration.ts` 的 `94ce8b81…` 是 core 工作树 **raw 版**；交付的 Prettier 格式化 patch 应用后 clean tree 实际为 **`883da1b5b8181f07ed097434beed51598dda22332c680832ac22b991766233a4`**（16:19 复核）。两者属同一改动的 raw/final 排版差异，patch sha、门禁、R3B 证据均不依赖该行。
5. **其余 3 个 audit 文件 start/end 未变**：import-bundle `254cb60e…bcc42a50e`、flash-csp-nonce `e3953965…8cffdf42e2`、r3b `4db50024…fe8ae`。

## 10. 复现命令（干净树）

```bash
cd /e/Tzimtzum/powlshaw-clean-t28b
git checkout --force --detach 7994400f2742ebcd1d4a9200c2beea1d5135a91a
git apply /tmp/powlshaw-audit.patch
pnpm typecheck            # 无 scaffold 预期 EXIT 2（外部 legacy 首因，§4）
git apply /tmp/powlshaw-verify-scaffold.patch   # 仅验证，不交付
pnpm typecheck && pnpm format:check && pnpm lint
pnpm test -- --maxWorkers=2
pnpm build && pnpm build
CSP_BUILD_CHECK=1 CSP_E2E=1 pnpm exec vitest run tests/flash-csp-nonce.test.ts
R3B_HTTP_E2E=1 pnpm exec vitest run tests/r3b-http-forbidden.test.ts
pnpm db:fk-check
node --import ./scripts/ts-run.mjs apps/web/scripts/db-migrate.ts --url file:<tmp>/replay.db
node --import ./scripts/ts-run.mjs apps/web/scripts/seed-local.ts --reset --db file:<tmp>/replay.db
node scripts/db-fk-check.mjs --url file:<tmp>/replay.db
```

## 11. 交付声明

- 未 commit、未 push、未触发 GitHub Actions、未部署；`docs/handoff/state-core.md` 的审计段追加未提交。
- 本文件与 §1 交付物位于 `/tmp/`（本机临时目录），不随仓库分发；需要入库时由主窗决定。
- 未验证项：真实 Turso/R2/Fluid Compute 环境、浏览器 hydration、CI（Linux）实跑。
