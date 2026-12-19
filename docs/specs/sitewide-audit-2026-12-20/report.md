Status: approved (2026-12-20)

# 破晓 PowlShaw 全仓系统遍历排查与修复报告（2026-12-20）

> 排查口径：本地全仓五路并行静态审计（Helium 只读子代理）+ 现网 Turso 强制只读核验（使用 `TURSO_READONLY_AUTH_TOKEN`，生产库零写入、密钥零落盘）+ 双视角 `ff-review` 独立复核 + 桌面/移动双视口真机渲染验收。

---

## 一、线上只读基线巡检摘要（`powlshaw.com` / Turso）

1. **数据库结构与检索索引健康度**：
   - 全部 12 份迁移（`0000`–`0011`）已在现网完整落库（53 业务表 + FTS5 内部辅助表）。
   - 全库 718 篇可见作品 100% 对应 718 条 `search_documents`（`works_needing_reindex = 0`、`sd_missing_fts = 0`、`fts_orphans = 0`），**现网无需重建 FTS 索引**。
2. **三大用户重点线索的现网实证**：
   - **搜索「鬼」缺少第 9 届破晓《鬼》**：《鬼》（`legacy-9-9607322b`）索引完整，但全库共有 **307 篇**作品正文含「鬼」字；旧版 `searchWorksGroup` 仅按发布时间倒序硬截 `LIMIT 8` 且零标题权重，2026 年较新作品正文里的「鬼」直接把精准标题《鬼》挤出结果；同时 `/search` 下方作品目录完全未消费 `?q=` 参数。
   - **个别用户主页搜不到**：26 位活跃用户中，有 **11 位因暂无公开作品**被 `searchAuthorsGroup` 的 `EXISTS (published work)` 拦截；另有多位有作品的用户（如昵称与笔名不同：`果冻🐟️`/`水母`、`彩佢`/`夜叶`、`马安军牛肉面`/`碑首`、`柏夜明流`/`Neon_Otonashi`、`Innocencer`/`Innoceccer`、`破晓小姐（伪）`）因旧检索完全未查 `users` 表且未保留全角标点原值而搜不到。
   - **认领文章填「一串空格」笔名**：全库扫描确认唯一存量异常笔名为用户 `ricenoodles`（小锅米线）名下的 `pen-01dfc2de`（`display_name` 为 4 个 **Unicode 韩文隐形填充符 `U+3164`**，UTF-8 `E385A4×4`，绑定《高考侠》《流苏钳子》《药命茶》《鬼》《比邻》5 篇作品）。该字符视觉等同空格却不被 JS/SQLite `trim()` 剔除，绕过了旧校验。
     - **处置状态**：遵循「生产库用户存量数据不擅自改写」原则，本次未动生产库该行；已在代码层全局封堵新提交，并为存量隐形名称增加可见回退展示（`空白署名`）。**建议**：可由管理员在后台协商后为 `pen-01dfc2de` 改名或合并回主笔名 `小锅米线`。

---

## 二、已修复问题总览（按优先级）

### P0（阻断 / 安全 / 数据完整性）

| 编号 | 领域 | 位置 | 根因与修复 |
| --- | --- | --- | --- |
| P0-1 | 全站检索 | `apps/web/src/server/queries/search.ts`, `search-directory.ts`, `apps/web/src/app/(editorial)/search/page.tsx` | 作品检索补齐精准/前缀/包含标题权重，SQL 层按 `w.id` `ROW_NUMBER()` 去重后再 `LIMIT`（防多章作品挤占名额）；`/search` 全页每组上限提至 24；下层作品目录真正接入 `?q=` 过滤与标题优先排序。 |
| P0-2 | 用户主页检索 | `apps/web/src/server/queries/search.ts` | `searchAuthorsGroup` 接入 `users` 活跃主页检索（匹配 `profile_nickname`、`public_profile_slug`、`profile_merged_slugs_json`、`profile_bio_markdown`，零公开作品亦可搜，绝不查私密登录 `username`），并与已认领笔名智能合并去重；保留盲审未揭面笔名隔离与 `json_valid()` 防崩溃守卫。 |
| P0-3 | FTS5 哨兵泄漏 | `apps/web/src/server/queries/search.ts` | `buildSearchMatchExpression` 过滤 `token !== SENTENCE_SENTINEL`（`_s_`），修复带空格/标点的单字组合查询（如 `a b`、`我，你`）误匹配全库多句文档的问题；全角标点查询保留原值与 NFKC 双匹配。 |
| P0-4 | 合并笔名认领降级失效 | `apps/web/src/server/works/pen-names.ts` | 修复 `mergePens()` 使用错误正则 `[claim-meta:...]` 的缺陷，正确匹配并改写 `[PS_CLAIM_V1:legacy:...]` → `[PS_CLAIM_V1:work_first:...]`，防止合并后被 `rollback_legacy` 剥夺目标笔名归属权。 |
| P0-5 | 主权公开归档脱敏缺口 | `apps/web/src/server/backup/bundle.ts` | 剥离 `work_drafts`、`auth_rate_limits`、`action_rate_limits`、`invite_codes`、`notifications` 整表，剥离 `users.{reset_token_hash,reset_expires_at,inbox_rss_token_hash}` 与 `authors.inbox_rss_token_hash`，并将 `margin_bubbles` 严格过滤为仅导出 `co_reading_shared`。 |
| P0-6 | 空房间 `#room=` 分享还原失效 | `apps/web/src/components/wander/EmptyRoomClient.tsx` | 修复未解包 `/api/works/[slug]/preview` 的 `json.preview` 包装层导致 `#room=` 引用块永远还原失败的 Bug。 |
| P0-7 | CI 脚本与算术注入 | `.github/workflows/mobile-release.yml` | 全部 `workflow_dispatch` 输入改走 `env:` 传递，严格校验 semver 正则与白名单枚举后再参与算术计算，工作流全局权限收敛为 `contents: read`（仅 `release` job 授予 `contents: write`）。 |
| P0-8 | 运维脚本 SQL 错参 | `apps/web/scripts/apply-library-corrections.ts` | 修复 `INSERT INTO event_submissions` 5 占位符只传 4 参数且误将 `workSlug` 写入 `work_id` 外键的问题，并脱敏输出 URL 凭据。 |

### P1（高影响功能 / 安全权限 / 交互缺陷）

- **全站隐形/空白填充符与双向覆写阻断**：在 `packages/contracts/src/text-validation.ts` 新增共享校验器 `isValidDisplayName`、`hasVisibleText`、`formatVisibleDisplayName`，封堵 `U+3164`、`U+2800`、`U+200B`、控制符与 Bidi 覆写（保留合法 Emoji 如 `果冻🐟️`），全量接入 `dto/actions.ts`、认领（`claims.ts` / `ClaimsFormClient.tsx`）、笔名（`pen-names.ts` / `admin-works.ts` / `bylines.ts`）、代收稿（`intake.ts`）与个人资料（`account-profile.ts`），并在展示层提供安全可见回退。
- **提问箱找人页「直接选择作者」下拉选单**：扩展 `BoxPage.peopleDirectory`、`listAskboxPeople()`、`askbox-copy.ts` 与 `AskboxFind.tsx`，遵循 Modern Web Guidance 采用语义 `<search>` + `<label>` + 无障碍 `<select>` + 显式「前往提问」按钮（保留「找人」模式与暂停收信状态提示），同时为 `/askbox` 找文章补齐标题相关性优先排序并修复选中暂停收信作者时缺失提示的问题。
- **权限与隐私防线**：
  - `apps/web/src/app/api/admin/works/[slug]/authors/route.ts`：路由层权限与领域层对齐（`rename_unclaimed` 查 `moderation`，`unbind`/`assign_user` 查 `members`）。
  - `apps/web/src/server/reviews/write.ts`：作者发表评议附言时校验 `wa.is_revealed = 1` 及全员揭面，防止未揭面盲稿泄露真实署名。
  - `apps/web/src/server/reading/queries.ts`：共读进度矩阵改为读取 `users.profile_nickname`（不再暴露登录凭据 `users.username`）。
  - `apps/web/src/app/api/reading/[slug]/recent-bubbles/route.ts` & `rate-limit.ts`：单条剧透揭示补齐 `reading_bubble_reveal` 限流。
  - `apps/web/src/server/reading/bookmarks.ts`：200 条书签上限检查与写入收进 `withWriteTransaction` 消除 TOCTOU 竞态。
- **检索体验与全站筛选修复**：
  - `SearchDirectoryClient.tsx`：补齐副标题 `subtitleMeta`、剧透折遮开关、`directory.filter` 渲染期同步与 `minWords`/`maxWords` `NaN` 防护；`SearchModal.tsx` 修复 180ms 防抖期回车/方向键误触发旧查询结果并补 IME `isComposing` 守卫。
  - `reading/search.ts` & `TocOverlayDrawer.tsx`：共读内检索改查实时 `users.profile_nickname`（关闭旧昵称侧信道）、补 `total_chapters` 守卫、多次高亮不截断尾部、按 scope 隔离检索态防假空态、切书重置 `searching` 状态并支持气泡 `?p=<idx>#bubble-<ref>` 直达定位。
  - `SalonFoliosBoard.tsx` / `collections/page.tsx` / `RetroSidebar.tsx` / `time-machine.ts` / `AdminConsoleClient.tsx`：修复软导航清除筛选后输入框残留、时光机防匹配 HTML 标签源码并加 `LIMIT 500` 有界查询、后台成员搜索空态区分。
- **后端缓存与多章/多轮一致性**：
  - `works/publish.ts`：删章同步清理 `search_documents_fts`/`search_documents`，非作者编辑保留未删章节于 `toc_json`。
  - `salon/actions.ts`：`revalidateTag` 统一改用 `{ expire: 0 }` 并刷新 `salon:folios`。
  - `reading/admin.ts`：修复 `compactChapterIndices` 删章误标下一章已读并重映射 `last_chapter_index`、调序同步重建两章 FTS、合并标题转义 `&<>`。
  - `events/queries.ts` & `events/cron.ts`：盲审多轮合并保留轮次序并防御性屏蔽未揭面晋级标示；定时提醒排除已归档活动。
- **前端交互与移动端离线加固**：
  - 修复 `WorkStudioEditor` 斜杠菜单闭包/`Enter` 插入/外点关闭/44px 关闭钮/`beforeunload` 防丢稿与 CSS 预览竞态、`PaperDrawer`/`PaperDialog` 拖选误关、`WorkHoverPreview` 登录切换清缓存与滚动残留、`SelectionFloatBar` `toggle` 竞态、`BubbleNotesDrawer` 默认账号切换与 ARIA 键盘导航、`ExcerptShareDialog` 水合风险、`EditorialHeader` 登出清未读数与离线清共读缓存、`ReviewSilkCanvas` 顶层弹窗 `Escape` 穿透、`error.tsx`/`global-error.tsx` 过早强制刷新。
  - 修复 `offline-cache.ts` 写入失败假成功与 `db === null` 清空原生 `index.json`、`OfflineShelfClient` 相对路径校验、`/api/app/version` Atom 回退移除未校验下载链接、`build-shell.mjs` `localStorage` 容错 + 暗黑纸色优先级 + CSP + 同步 `android`/`ios` 壳资产、`MainActivity.java` 离线错误页防循环、`disaster-backup.yml` 尾斜杠与冷备文档属主标志。

---

## 三、双视角 `ff-review` 与验证证据

- **静态对比度与 Layer 0 扫描**：`node apps/web/scripts/verify-tokens-contrast.mjs` → **776 项校验、505 源文件、0 违规**。
- **全量验证门禁**：`pnpm verify` → `prettier --check`、`eslint --max-warnings 0`、`tsc --noEmit`（根 + web）、`vitest run`（**145 文件 / 2,434 用例全通过**，含新增 `tests/sitewide-audit-regressions.test.ts` 8 组回归与全部锁死红队测试）、`pnpm db:fk-check`（53 表 / FTS5 / 0 FK 违规）全部退出码 0。
- **生产构建与 CSP**：`next build`（103 路由全通过）+ `node apps/web/scripts/phase0-csp.mjs` 退出码 0。
- **双视角 `ff-review`**：两轮只读独立审查捕获的 1 项 P1（`searchAuthorsGroup` `public_pens` 盲审揭面与 `json_valid`）及多项 P2（全角标点匹配、`BubbleNotesDrawer`、`TocOverlayDrawer`、`WorkStudioEditor` 触控热区、`time-machine` 上限等）已 100% 闭环并补齐单测。
- **真机浏览器多视口核验（`1280×800` & `390×844` 昼/夜）**：通过隔离本地 SQLite 预览服务验证 `/search?q=鬼`（《鬼》居首 + `空白署名` 回退 + 目录联动）、用户主页检索（`巴别鱼` / `果冻` / `破晓小姐（伪）`）、`/askbox?mode=person` 作者下拉选单与暂停收信提示，零报错、零水平溢出。
