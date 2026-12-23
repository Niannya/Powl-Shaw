# 10 历史档案清洗管线与离线导入（V6.0+ · 2026-12-23 基线）

> **2026-12-23 现网实态对齐**：本地离线历史档案清洗工具链（`tools/legacy-migration/`）与导入基线保持稳定；线上生产库为 **53 表**（迁移已至 `0014_turso_indexes_and_reading_time.sql`，后续 V2 规划 `0015` 升至 63 表），文学时钟语料 381 篇 / 905 条已接入小时级缓存，2017–2021 复古档案同步于 `/past/**` 只读呈现；`apps/web/next.config.ts` 已通过 `outputFileTracingExcludes` 排除 `./scripts/migrations/**` 避免服务端函数误追踪离线修正数据；全仓已于 `v0.2.10` 移除盲审逻辑（`D92`，保留只追加迁移兼容）。

> 2026-12-13 已批准修订。以 [总纲 D76–D96](./00-master.md#renewal-v2) 优先，以下旧条款与修订冲突的部分失效。

> 状态：终审定稿待实施 ｜ 取代：`../v5/10-legacy-migration.md`（V5.10.1）
> 阶段：活动骨架与作品 P3；评议表 P4 ｜ 依赖：`01`、`03`、`04`、`05`、`06`、`08`、`09` ｜ 关联决策：D03–D06、D13、D16、D18、D22、D24、D26、D28、D33、D34、D46、D50、D56、D61、D69、D71–D73

---

## 1. 目标与范围

本模块规范将本地唯一历史档案源 `E:\Tzimtzum\通向无地\破晓相关`（2026-12-01 实测 816 份常规文件，71.01 MB；含 50 份真实评议 `.xlsx` / 73 张表 / 4,697 条评语与 `网站残骸.xml`）在本地 Windows 环境离线清洗、去重定稿、格式转换、分级 PII 脱敏并分阶段幂等导入新版 Turso + R2 的三阶段工具链，以及「文学时钟」确定性 `workId` 语料索引生成。

**相对 V5.10.1 的 V6 同步修订**（其余全部离线清洗、OOXML 预扫、`node-unrar-js` 解包、确定性命名空间哈希 ID、P3→P4 防外键死锁顺序、上线后防覆盖锁与 PITR + R2 差量回滚 Runbook 100% 完整保持不变）：
1. **纳入 4,697 条真实历史评语统计基线与重评阈值对齐**：依据实测（50 份评议 `.xlsx`、单轮 5–18 篇 / 25–118 条评语、字数分布 `P25=48` / 中位数 `109` / `P75=206` / `P90=320` / `Max=1,902`），导入期自动派生的 `reviews.is_long_review` 与 `06` V6 对齐为 **`>= 240` 字（或当轮有效主评前 25%）**；
2. **同步回填 V6 新增列**：
   - `reviews`：导入历史评议与第 1–3 届匿名评委槽位时，同步回填 **`judge_display_name`**（取对应评委马甲/匿名槽位名），`reviewer_user_id = NULL`；
   - `event_tracks`：第 1–9 届历史正赛保持 `'fantasy' | 'scifi' | 'out_of_comp'` 映射，第 10 届起无分类主赛道兼容映射到 **`'literary'`**；
   - `works`：历史作品 `motif_tag` 默认 `''`（上线后允许认领作者自助补填）；
   - `salon_posts`：源自 `网站残骸.xml` 的独存历史公告默认写入 `channel = 'threads'`、`referenced_work_ids_json = '[]'`；
3. **验证路由口径同步**：评议验收路径由 `/events/[slug]/reviews` 更新为 `/reviews/[eventSlug]`；
4. **取消 P6a 特活规则与互动表入库阶段（`D73`）**：历史实验活动的作品本身随 P3 正常导入 `/events` 活动文集（规则以活动导语 `manifesto_markdown` 文字说明），原计划导入 `rule_snapshots` 与 `event_participations` 的规则/盲猜/地图 `.xlsx` 表不在 V6.0 入库，原始文件完整保留于本地离线档案目录，入库脚本收敛为 `--phase=works|reviews` 两阶段。

**不在本模块范围**：废弃旧仓 `v0.3.0` 数据（D03，不做迁移）；线上日常 `.docx` 上传解析归 `04`。

---

## 2. 历史源盘点与三阶段离线管线（D16、D24、D56）

### R1 历史源实测清单（严禁直接写源目录）

| 扩展名 | 实测数量 | 处置方式 |
| --- | --- | --- |
| `.docx` | 678 | OOXML 预扫（`w:txbxContent` 文本框与 `m:oMath` 公式）+ `mammoth` 无损转换 |
| `.xlsx` | 84（+10 锁文件） | 丢弃全部 `QQ`/`QQ号` 隐私列与第 9 届 8 份词频分析表；50 份评议表（4,697 条评语，含转置表与第 1–3 届匿名槽位）入 `reviews`（同步填 `judge_display_name` 与 `is_long_review` `>= 240` 字阈值）；其余规则/盲猜/地图表依 `D73` 不入库，原件保留本地离线档案 |
| `.doc` / `.rtf` | 18 / 2 | 本地 LibreOffice Headless 批量转 `.docx` 合并解析 |
| `.pdf` | 14 | 原件入 R2 并登记 `media_assets (status='active', is_bright=0)` 激活 `pdf_spread`，抽纯文本建 FTS5 |
| `.png` / `.jpg` | 9 / 1 | 第 3 届 `PART1–8.png` 等组图激活 `long_gallery` 并经 `sharp` 算 `is_bright` 写 `media_assets` |
| `.txt` | 3 | 自动识别 `GB18030/UTF-8`：2 份第 3 届编辑评价按标题锚点切入 `reviews`（填 `judge_display_name`），1 份第 5 届番外入 `works` |
| `.rar` / `.zip` / `.rar.hxd` | 3 / 2 / 1 | 纯 WASM **`node-unrar-js`** 按 `GB18030` 内存提取 `第四届破晓.rar` 内 3 篇散落外稿，跳过重复包与已有副本的加密 `.rar.hxd` |
| `.xml` | 1 | `网站残骸.xml`（113 篇发布文章、113 条评论）：回填早期日期/笔名、多级嵌套评论拍平为 `@原评论者` 单层、归一化 301 路径（含 `?p=<id>`）及独存文章兜底 |

### R2 三阶段离线管线（`tools/legacy-migration/`）

1. **阶段一 · 扫描与权威定稿遴选（Dry-Run）**：读 `events_catalog.yaml`（含 1–10 届赛道 `track_variant`〔第 10 届兼容 `'literary'`〕与合写拆分规则），按「终稿标注 > 最高版本号 > 最新完整稿」择一主稿，后记合入 `/fold`，产出 `migration_manifest_preview.html` 并由版本化 `overrides.yaml` 固化人工修正。
2. **阶段二 · 多模态转换与分级 PII 脱敏**：
   - OOXML 预扫提取文本框/公式，剥离 `docProps/core.xml` 实名元数据；QQ/手机号按高危（带联系前缀/11 位号段强制标红脱敏）与低危（孤立数字折叠）分级；
   - 按去空白标点后有效字符占比识别纯外文段（CJK `< 5%` 且非中文外文 `>= 60%`）自动标 `lang="en"` 等脱离 `PS-CJK-Punct`；
   - 提取全部插图经 `sharp` 剥离 EXIF、算 SHA-256 与 `is_bright`（亮图 `<img>` 自动注 `data-bright`）；
   - `.xlsx` 解析按 `06` 协议处理转置表与第 1–3 届匿名评委槽位（确定性 ID 强制带 `${event_slug}:anon_judge:${slotIndex}` 前缀防跨届碰撞），回填 `reviews.judge_display_name` 与 `is_long_review`（`>= 240` 字或当轮前 25%）。
3. **阶段三 · WXR 回填与文学时钟语料库**：路径归一化入 `legacy_redirects`；独存公告入 `salon_posts (channel = 'threads')`；`literary-clock.json` 每条语料强制绑定确定性 26 位 `workId` 以支撑 `09` `GET /api/literary-clock` D22 实时过滤。

### R3 分阶段防外键死锁导入与 PITR + R2 协同回滚 Runbook

`apps/web/scripts/import-bundle.ts --phase=works|reviews`：
- **防外键死锁顺序**：`P3 (--phase=works)` 先导全部历史活动骨架（`events` 置 `active_rule_snapshot_id = NULL`、`event_tracks`、`event_submissions`），再导 `authors`（无署名/佚名/官方稿 `is_claimable = 0`）、`works`（`visibility = 'published'`、`allow_robots_index = 0`、`motif_tag = ''`）、`work_authors (is_revealed = 1)`、`comments`、`legacy_redirects` 与 `media_assets (status = 'active', is_bright)`；`P4 (--phase=reviews)` 导 `event_judges`、`reviews`（含 `judge_display_name`）、`review_postscripts`（原 `P6a --phase=events` 随 `D73` 取消）；
- **确定性命名空间哈希 ID（D56）**：`SHA-256("powlshaw:legacy:v1:" + entityType + ":" + legacy_source_id)` 截取 128 bit 编码为 26 位 Crockford Base32 类 ULID，实现跨机跨重跑 100% 幂等；
- **上线后人工防覆盖锁 & 冻结护栏**：已认领笔名、已改简介/活动说明、已修订（`version > 1`）或已 D22 转 `members_only` 作品、已人工确认赛果及已有线上互动的记录一律跳过覆盖；启动前校验 `site_settings['migration.frozen_phases']` 防误重跑；
- **维护写冻结 + 干净基线 PITR 锚点 + R2 差量回滚**：导入前开写冻结窗口并持久化首次干净 Turso UTC PITR 时间戳（断点续跑严禁覆盖），仅记录本次新上传对象至 `migration-r2-delta-<batchId>.jsonl`；遇严重异常一键 PITR 回退 + 清理差量 R2 孤儿对象 + 调用 `POST /api/internal/revalidate` 刷新缓存。

---

## 3. 验收标准（`apps/web/scripts/verify-migration.ts`）

- [ ] 全库入库行数与 `bundle/manifest.json` 100% 一致，`PRAGMA foreign_key_check` 返回空集；`P3 → P4` 两阶段导入零外键死锁。
- [ ] 所有历史图文稿、`pdf_spread` 与 `long_gallery` 引用媒体 100% 登记 `media_assets (status = 'active', is_bright IN (0, 1))` 且 R2 `HEAD` 命中 100%；`works` 全量 `work_authors.is_revealed = 1`，无署名/官方笔名 `is_claimable = 0`。
- [ ] `reviews` 全部历史行均非空回填 `judge_display_name`、`reviewer_user_id IS NULL`、`is_long_review` 按 `>= 240` 字/前 25% 口径准确置位，且在 `/reviews/[eventSlug]` 悬链展卷与读本模式正常渲染；第 10 届无分类赛道正确映射 `'literary'`。
- [ ] 高危 PII（QQ/手机号/系统实名元数据）残留为 `0`；第 9 届 8 份词频表未误入；`literary-clock.json` 100% 带有效 `workId` 且下架实时过滤生效；Preview 完整演练一次「写冻结 → 断网续跑保原 PITR 锚点 → PITR 回滚 + R2 差量清理」闭环零缺陷。
