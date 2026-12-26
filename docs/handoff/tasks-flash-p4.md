# P4 · Flash 分解单（events / reviews / askbox / migration）

> 规格真相源：`docs/superpowers/specs/v6/05-events.md`、`06-reviews-askbox.md`、`10-legacy-migration.md`、`00-master.md`（D73/D75）。
> 执行位：`../powlshaw-core`（feat/core）。UI 页面不在本阶段，服务器查询/写入与 DTO 供 UI worktree 消费。
> 写权：仅 §2.2 Core 清单；冻结契约 `packages/contracts/**` 只读，不新增依赖，不改 `phase0-csp.mjs`/`next.config.ts`/`package.json`。

## 0. 验收总纲

- `pnpm verify` 与 `pnpm build` 全绿；P4 新增用例 ≥95 条（含迁移、xlsx 桥、事件、评议、问笺）。
- 评论/问笺路径 `reviewer_user_id`、`judge_id` 等内部标识零外泄；D73 休眠 8 表零读写。
- 提交信息：`feat(core): p4 flash full build, exhaustive tests & self-audit`；填 `docs/handoff/relay-flash-to-sol.md`。

## 4.1 事件状态机、周期卷宗与盲审封存

| 文件 | 职责 |
| --- | --- |
| `apps/web/src/server/events/state.ts` | `createEvent` / `updateEvent` / `advanceEvent` / `appendEventErratum`；R1 有向状态机、UTC 毫秒校验、`events.version` CAS、未参与策展人门闩、已交稿后 slug 冻结、D73 capabilities 拒绝 |
| `apps/web/src/server/events/queries.ts` | `getEventDto`、`getReviewsIndexView`、`getEventVolumeView`、`getCycleWheelItems`；盲审期仅返回 DTO（无 created_at / 秒级时间 / 投稿顺序） |
| `apps/web/src/server/events/cron.ts` | `runEventsTick` + `reindexPendingWorks`：软提醒 flags、到点解封 `submitted_sealed`、按批重建 `search_documents_fts`、revalidate 标签 |
| `apps/web/src/server/events/reveal-drain.ts` | 揭面事务提交后以 `after()` 调度 `reindexPendingWorks`（cron 为兜底） |
| `apps/web/src/server/events/reveal.ts` | 复用 P2 `revealWorkCreditsInTransaction`；talk 揭面统一置 `is_revealed=1` + `answered_held→answered_public` + `needs_search_reindex=1` |
| `apps/web/src/app/api/internal/cron/events-tick/route.ts` | `GET` + `CRON_SECRET`（timing-safe），`maxDuration=300`，返回 tick 计数 |

验收：`prep→writing` 匿名赛道缺未参与 staff 拒绝；`writing→prep` 有投稿拒绝；`review→writing` 未延长截止拒绝；`talk→archived` 后不可逆；`stage_anonymous` 下 admin/curator 参赛者截稿前统一 403；`blind_release_mode=at_deadline` 到点后才公开 `submitted_sealed`；talk 揭面后 FTS 待重建标记与缓存标签齐全；D73 能力 JSON 出现 `pairingMode` 等实验维即拒绝。

## 4.2 独立评议总览、自由署名写入与双轨 XLSX

| 文件 | 职责 |
| --- | --- |
| `apps/web/src/server/reviews/queries.ts` | `/reviews` 总览（正赛/活动分组 + work/review/long review 计数）；单事件双模（桌面矩阵 + 移动横排/缂丝画布）；互引热点段落聚合；访客零写入 CTA、成员 viewState |
| `apps/web/src/server/reviews/write.ts` | 自由署名 upsert（`judge_id` 可空、静默 `reviewer_user_id`）、绑定公开档案分支、长评 240/前 25%、60–85 摘录、`uniq_reviews_submission_vote` 单篇一票、自投拒绝、互引、单层附言、复议 second、`review_seconds` |
| `apps/web/src/lib/server/xlsx-bridge.ts` | 公开/编辑双轨导出；访客剥 `members_only`；`_ps_meta` 无任何用户 id；公式注入 `'` 转义与对称还原；`─── [破晓附栏] ───` 分隔 |

验收：别名评议 DTO/HTML/xlsx 均无 `reviewer_user_id`；改笔名刷票被唯一索引/预检拦截；自投被拒但不泄露作者身份；同一评议 upsert 版本 CAS；摘录落在 60–85 且保留 `……`/`」`；未交稿者截止前矩阵折叠、交稿/截止后展开；互引仅同事件可定位。

## 4.3 和纸问笺与影子禁言

| 文件 | 职责 |
| --- | --- |
| `apps/web/src/server/askbox/write.ts` | `submitAskboxQuestion`：仅成员、≤1000 字、event_talk 的 targetWork 禁止显式 targetAuthor、10/小时 + 3/日/目标、被禁言者仍 200 但 `archived_hidden` |
| `apps/web/src/server/askbox/queries.ts` | 收件箱/RSS/个人主页三处统一 `NOT EXISTS askbox_mutes`；`answered_held` 仅在作品已揭面且公开后可见；乐观版本 |

验收：第 4 次对同一目标提问 429；被目标作者禁言后提交仍 200 且列表零出现；未揭面作品的 held 答复对外不可见；作者收件箱可见 held；答复 CAS。

## 4.4 历史评议迁移（50 份 / 4,697 条 + 第三届 txt）

| 文件 | 职责 |
| --- | --- |
| `tools/legacy-migration/src/{types,bundle,cli}.ts`、`convert/xlsx.ts` | `--stage=export` 同时产出 works + reviews（50 份真实评议表）；确定性 id + SHA-256 → 26 位 Crockford Base32；标题归一映射 work/track（跨届同名作品强制回退本场 track）；1–3 届匿名评委槽确定性化；`is_long_review` 按 240/前 25% |
| `apps/web/scripts/import-bundle.ts` | `--phase=reviews`：`judge_id`/`reviewer_user_id` 全 NULL、HTML 转义、幂等（二轮 inserted=0）、不写 D73 |

验收：两轮导入二轮零新增（实测 5,133 条唯一评议：首轮 inserted=5133、次轮 inserted=0/skipped=5133）；`reviewer_user_id` 全 NULL；`judge_display_name` 非空；长评阈值准确；未匹配作品保留 `submission_id NULL`；`verify-migration` 扩展校验行数与 PII。注：唯一化后高于规格 4,697 基线（重复合并行 5,795 长单元格 → 5,133 唯一条目），迁移以唯一评论为准，已在 relay 说明。

## 5. 自审（12 铁律）

逐条勾选：类型/无 any/无 TODO；UTC 毫秒；D73 零入口；PII 零外泄；CAS；幂等；分页/上限；转义；缓存标签对齐；测试覆盖；`pnpm verify`；`pnpm build`。红队靶点写入 relay：①伪造 `reviewer_user_id` 刷票；②截止前通过矩阵反推投稿顺序；③held 答复在揭面前经 RSS 泄漏；④xlsx 公式反序列化；⑤cron 无密钥触发解封。
