# P3/P4 历史迁移最终验收报告（2026-12-09）

规格真相源：`docs/superpowers/specs/v6/10-legacy-migration.md`（V6.0）。
唯一历史数据来源：只读目录 `E:/Tzimtzum/通向无地/破晓相关`。

## 1. 结论

| 项 | 结果 |
| --- | --- |
| 真实源文件评议覆盖 | 源表 4357 个评议单元格 → 3538 条入库评议；残留 1075 行，**全部正文 hash 已存在于已导入评议中**，无正文丢失 |
| 同届重复标题 | 682 works；同名不同内容按内容 hash 保留，同届正文一致的副本择一（`dd286c1` 内容 hash pass + `overrides.yaml` 4 条 `canonicalSourceId`）；库内同届正文 hash 重复组 **0** |
| 跨活动同名作品 | 新增同届唯一标题回退，绑定 47 行（弦歌 30 / 星星的女孩，星星的梦 16 / 朝圣者 1 被数字格过滤） |
| PII 高危 | 0（5144 个导入源全量审计；低危掩码 5） |
| 两轮导入幂等 | 第二遍 works/reviews 两阶段 inserted 全 0、skipped 全量 |
| `verify-migration` | 22/22 通过，exit 0（`final-v7/verify-report.json`） |
| `pnpm verify` | 105 文件 / 2086 passed、31 skipped，`db:fk-check` 50 表 0 违规 |
| `pnpm build` | `Compiled successfully`（Turbopack + `cacheComponents`，CSP 脚本哈希收尾通过） |
| 真实页面抽查 | 4 个被合并作品的规范页 200；第 4 届决赛页、第 5 届页、第 4 届冬活页均只渲染 1 张卡（3 处文本 = 标题/替代文本/aria）；评议卷渲染 5/7 条正文（另 2 条为短评换行差异）；HTML 无 `reviewer_user_id`/`judge_id`、无 `¶ñÄ§` 乱码 |

## 2. 本轮修复（提交 `991dce7`）

1. **纯数字评分格过滤** — `tools/legacy-migration/src/convert/xlsx.ts`
   评分列单元格（`五`/`一`/`三`/`零`）被透传成评议正文。新增 `NUMERAL_ONLY_CELL_PATTERN`
   与 `isNumeralOnlyReviewText()`：紧凑后 ≤4 字符且只含数字/中文数字/分隔符即丢弃；
   `胜出`/`胜负`/`喝`/`33和36` 等真实短评保留。删除 11 条噪声评议。
2. **同届跨活动标题回退** — `tools/legacy-migration/src/bundle.ts`
   第 4 届「预赛」与「2021 年冬季活动」、第 5 届「决赛」与「友谊赛」是独立事件，作品源文件
   被 `canonicalSourceId` 归并到后者，导致前者评议全部 `unmatched_title`。`findWorkByTitle`
   现在在 exact 族查空后，若标题在**同一 edition** 唯一命中一个作品即绑定，并计入
   `BundleStats.sameEditionBindings`；非轮次事件按 `(event_id, work_id)` 惰性补建
   `event_submissions`，保证 `reviews.event_id == submissions.event_id`（manifest 自检 0 不一致）。

## 3. 最终产物（方案 A：单层届次事件）

- DB：`E:/Tzimtzum/powlshaw/.shared-local-data/final-v7/powlshaw-final.db`
- 存储：`E:/Tzimtzum/powlshaw/.shared-local-data/final-v7/storage/`（`media/legacy/` 77 个真实文件）
- Bundle：`E:/Tzimtzum/powlshaw/.shared-local-data/migration-bundle-t37/`
- 验证报告：`final-v7/verify-report.json`（22 项全绿）、`final-v7/verify-gate.log`、`final-v7/build-gate.log`
- 残留分类：`E:/Tzimtzum/powlshaw/.shared-local-data/migration-quarantine-t27-*.{json,csv,md}`

库内计数：events 36 / event_tracks 50 / authors 682 / works 682 / work_authors 682 /
event_submissions 690 / reviews 3538 / event_judges 166 / media_assets 77（全部与 manifest 对齐）。

## 3.1 同届重复作品合并（`dd286c1` + `overrides.yaml`）

两条互补路径，均只保留 1 份正文、评议零丢失：

1. **跨活动内容 hash 合并**（`tools/legacy-migration/src/bundle.ts`）：同 edition、正文
   `contentHtml` 一致的副本合并为 1 个作品，submissions 改挂 canonical、media 转交、
   同活动已有投稿时保守跳过。命中 6 对（神迹/卡西尼/注定坠落/海/志愿活动/牙），
   另有 3 个归档副本被顺带合并（安娜朵莉亚的礼物外场副本、斩月(1)、白夜侠客行归档副本）。
2. **源级 canonical**（`tools/legacy-migration/overrides.yaml`）：同活动内正文一致但标题
   带变体后缀（`（2021冬活版）`、`（破晓"说明书"外场）`）或归档文件名乱码（`¶ñÄ§`）的副本，
   用 `canonicalSourceId` 指向规范源。命中 4 条：下半场恶魔游戏（乱码 zip 成员，含
   `第四届破晓.rar::…/奇幻组.zip::…` 两种嵌套形式）、白夜侠客行的外场副本、伞下的马基雅维利
   的冬活 rar 成员、关于我给本文取了一个轻小说一样的长标题这件事的冬活 rar 成员。

合并前逐一核对：被合并侧评议数均为 0（下半场共 7 条全在规范侧），因此 reviews 恒为 3538。
最终 `682 + 3538` 与 manifest 完全一致，且库内不存在同届正文 hash 重复组（复核脚本见 §4）。

## 3.2 方案 A：轮次子事件折叠（`61f705e` + 本次补全）

UI 侧「届次闭包」改造（`docs/handoff/ui-round-aggregation-plan.md`）要求数据回到单层届次事件。
`bundle.ts` 末尾的 `[option-a]` 块负责折叠，本次补全了三处会让折叠**静默丢数据**的缺口：

1. **重复投稿折叠**：折叠后同一作品在同一届次只能有 1 条 `event_submissions`
   （`uniq_event_submission(event_id, work_id)`）。原实现只改 `eventId`，导致 52 条投稿被
   `INSERT OR IGNORE` 静默丢弃、对应评议被 importer 拒收。现按 `eventId:workId` 保留评议最多的一条（平局取 `sortOrder` 最小），其余投稿的评议改挂保留稿并同步 `eventId`/`trackId`。
2. **长评四分位重算**：`is_long_review` 的口径是「正文 ≥240 字，或该 `event:track` 桶内字数前 25%」。
   折叠把多轮评议并入同一桶，若仍用折叠前的桶计算，`verify-migration` 的
   `reviews_free_alias_invariants` 会报 137 条 `is_long_review` 不一致。现在折叠后重算再落盘。
3. **子事件与轨道回收**：子事件轨道 slug 与父事件重复时把记录改指父轨道，随后删除子事件行。

折叠结果：`events 74 → 36`（38 个轮次子事件）、`event_tracks 139 → 50`、`event_submissions 742 → 690`，
`works 682`、`reviews 3538`、`event_judges 166`、`media 77` 不变。
`/powlshaw/legacy-1` 现在显示整届 **56 篇**，`/reviews/legacy-1` 从空白变为可用（20 篇/页）。

## 4. 复现

```bash
cd E:/Tzimtzum/powlshaw-core
FIN="E:/Tzimtzum/powlshaw/.shared-local-data/final-v7"
node --import ./scripts/ts-run.mjs tools/legacy-migration/src/cli.ts \
  --stage=all \
  --out=E:/Tzimtzum/powlshaw/.shared-local-data/migration-bundle-t37

export POWLSHAW_DB_URL="file:$FIN/powlshaw-final.db"
export POWLSHAW_LOCAL_STORAGE_DIR="$FIN/storage"
node --import ./scripts/ts-run.mjs apps/web/scripts/db-migrate.ts
node --import ./scripts/ts-run.mjs apps/web/scripts/import-bundle.ts --bundle "E:/Tzimtzum/powlshaw/.shared-local-data/migration-bundle-t37" --phase=works
node --import ./scripts/ts-run.mjs apps/web/scripts/import-bundle.ts --bundle "E:/Tzimtzum/powlshaw/.shared-local-data/migration-bundle-t37" --phase=reviews
node --import ./scripts/ts-run.mjs apps/web/scripts/verify-migration.ts --bundle "E:/Tzimtzum/powlshaw/.shared-local-data/migration-bundle-t37" --json
```

同届去重复核：

```bash
python - <<'PY'
import collections, hashlib, sqlite3
db = sqlite3.connect("E:/Tzimtzum/powlshaw/.shared-local-data/final-v7/powlshaw-final.db")
rows = db.execute("select e.edition_number,w.title,w.content_html from works w "
                  "join event_submissions s on s.work_id=w.id join events e on e.id=s.event_id")
groups = collections.defaultdict(set)
for edition, title, html in rows:
    if len(html or "") < 200: continue
    groups[(edition, hashlib.sha256(html.encode()).hexdigest()[:16])].add(title)
print({k: v for k, v in groups.items() if len(v) > 1})  # 期望 {}
PY
```

页面复核（生产服务器需要 `INTERNAL_REWRITE_SECRET`，否则 proxy 对非 `/api/health` 一律 503）：

```bash
cd apps/web
INTERNAL_REWRITE_SECRET=p3-local-internal-rewrite-secret \
POWLSHAW_DB_URL="file:.../final-v7/powlshaw-final.db" \
POWLSHAW_LOCAL_STORAGE_DIR=".../final-v7/storage" \
node ./node_modules/.bin/next start -p 3427
# /powlshaw/legacy-4-bef3b274、/powlshaw/legacy-5、/events/legacy-4-winter-2021、
# /works/legacy-4-19226334、/reviews/legacy-4-bef3b274
```

> 构建注意：`next dev` 会生成 `.next/dev/`，其中保留未收尾的 CSP 占位符，会使
> `pnpm build` 的 `phase0-csp.mjs` 断言失败。跑构建门禁前先停掉 dev 服务并删除
> `apps/web/.next/dev`。file DB 在 `next build` 多 worker 并行预渲染时偶发
> `SQLITE_BUSY: database is locked`（`/home`），重试即可；如需彻底稳定，可先把 DB
> 复制到独立路径再用 `TURSO_DATABASE_URL` 指向它。

## 4.1 并发写冲突（收口时实际发生）

同一工作树上有并行会话（backend-v6 audit）在 `git apply` / revert 自己的补丁。它两次把
`tools/legacy-migration/src/{bundle,catalog,types}.ts` 回退到「无轮次层级」版本（18:13:40、
18:15:59），造成 `ensureRoundSubmission is not defined` 与 bundle 失败。收口处置：

- 备份被改写的工作树到 `E:/Tzimtzum/powlshaw-rescue-175516`、`E:/Tzimtzum/powlshaw-rescue-182124`；
- `git checkout --` 从 HEAD 恢复迁移路径，外部会话的非迁移脏文件（`salon/write.ts`、
  `ci.yml`、`state-core.md`、CSP/R3B 测试、`audit-v6/`）一律不碰；
- 跑门禁时记录 `bundle.ts`/`catalog.ts` 的 mtime 前后一致，作为「闸门期间无并发写」的证据。

结论：迁移路径的最终状态必须与 HEAD 一致；若再次出现 `parseRoundCode`/`resolveLongReviewRoundCode`
缺失或 `ensureRoundSubmission is not defined`，先查是否被并行 revert，再恢复。

## 5. 残留 1075 行分类（可复现）

| 分类 | 行数 | 处置 |
| --- | --- | --- |
| structural_mapping | 455 | 正文已入库；同稿在不同轮次/活动的重复归档，绑定会产生重复评议，保持隔离 |
| duplicate_archive | 330 | 同正文重复归档，去重 |
| title_variant | 172 | 标题变体（省略号/括注）已人工核对，未唯一命中 |
| true_missing_work | 111 | 24 个作品在只读源目录无任何文件（第 2/3/4/5/8 届），需补源，禁止伪造占位作品 |
| cross_event_ambiguity | 5 | 同名跨届/跨活动多命中，需人工裁定 |
| duplicate_archival_review | 2 | 归档重复 |

隔离清单：`migration-quarantine-t27-*`（逐行 CSV 含 sourceId/sheetName/cellKey/bodySha256）。

合并 13 个同届副本后作品数降为 682，
> 隔离行本身仍以**评议单元格**为单位、不受作品去重影响；`true_missing_work` 的 24 个作品
> 在只读源目录中确认无文件，需人工补源，禁止伪造占位作品。

## 5.1 真实页面观察（非迁移缺陷）

- 评议卷页（`/reviews/:slug`）没有 `id="work-<work-slug>"` 锚点，作品页「N 则当届评议 ↗」
  的深链不会跳转到对应作品分组。属 `apps/web` UI worktree 的容器/锚点实现，迁移侧只确认
  评议正文与计数正确（工作页显示 7 则、评议卷渲染其正文），未修改 UI 代码。

## 6. PDF 作品呈现说明

13 篇 `.pdf` 作品 `works.html = ''`、`layout_preset = 'pdf_spread'` 是 V6 规格行为
（`10-legacy-migration.md` §35）：原件入 R2 登记 `media_assets(status='active', is_bright=0)`
并抽纯文本建 FTS，页面由 `PdfSpreadViewer` 走 `/api/media/works/[workRef]/[file]` 渲染。
本轮抽查 `《北纬零度的冰山》.pdf`：307 → 200、`application/pdf`、605307 字节，
SHA-256 与 `media_assets.sha256` 完全一致。
