# library-corrections — 迁移后修正数据

`apply-library-corrections.ts` 的输入，用于把本次人工策展修正重放到任意一个由
`tools/legacy-migration` 导入出来的库（预览库、正式库、或第三方复刻）。

| 文件                      | 内容                                                                         | 来源                                                                    |
| ------------------------- | ---------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `works.json`              | 30 篇作品的权威正文与元数据（标题、排印预设、字数、所属活动/赛道、署名佚名） | 17 篇在归档外找回／重排的作品 + 13 篇由 PDF 版式转为纯文字的作品        |
| `review-attachments.json` | 3,256 条 `reviewId → submissionId` 归属（仅内部 id，无评委身份）             | `E:\Tzimtzum\通向无地\破晓相关` 逐条取证（xlsx 单元格 / docx 标题段落） |

## 为什么正文进仓库

这 17 篇作品的正文在实际归档里缺位：`audit-report.md` 记录归档 837 篇文档对 682 篇作品
的命中率为 95.5%，缺口正是这些条目；另 13 篇原本只有 PDF 版式（`layout_preset = pdf_spread`），
阅读器无法提取文字。正文一旦只留在本地预览库里，任何一次重放迁移都会重新丢掉它们，
所以按「不可再生的内容必须进版本库」处理。文件只含作品正文，不含评委姓名、
`reviewer_user_id` 或任何后台字段。

## 落本地默认库

没有任何 `TURSO_DATABASE_URL` / `POWLSHAW_DB_URL` 时，应用读的是
`.local-data/local.db`（`resolveDatabaseConfig` 的兜底）。把修正后的库搬过去要用
SQLite 的 `VACUUM INTO` 而不是复制文件，否则 WAL 里未落盘的部分会丢：

```js
const src = createClient({ url: "file:<repo>/.local-data/preview-v7.db" });
await src.execute("VACUUM INTO '<repo>/.local-data/local.db'"); // 目标文件必须不存在
```

落完再对本库跑一次 `--dry-run`：`0 change(s)` 即表示本地库与修正清单同态。

## 使用

```powershell
# 先看清单（默认即 dry-run，不传 --url 会拒绝执行）
node --import ./scripts/ts-run.mjs apps/web/scripts/apply-library-corrections.ts `
  --url "file:E:/Tzimtzum/powl-shaw/powlshaw/.local-data/preview-v7.db" --dry-run

# 确认后落库
node --import ./scripts/ts-run.mjs apps/web/scripts/apply-library-corrections.ts `
  --url "<libsql-url>"

# 正文与归属变化后重建检索索引
pnpm search:repair
```

复跑安全：四个步骤（`title` / `placement` / `work` / `review`）都先比对再写；
第二次运行报 `0 change(s)`。`placement` 只移动「从未进入该活动」的作品，
已有镜像副本（同一篇在正赛与冬活各留一份）不会被合并成重复条目。
