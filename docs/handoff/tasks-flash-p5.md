# P5 · Flash 分解单（共读、批注气泡与读评）

> 规格真相源：`docs/superpowers/specs/v6/07-reading.md`、`03-identity-and-permissions.md`（§3.3 / §4 / §6 / §8）、`08-search*.md`（共读四入口）、`00-master.md`（D07/D53/D75）、`09-*`（通知与 RSS）。
> 执行位：`../powlshaw-core`（feat/core）。UI 页面不在本阶段，服务器查询/写入、事件载荷、DTO 与 RSS 供 UI worktree 消费。
> 写权：仅 §2.2 Core 清单；冻结契约 `packages/contracts/**` 只读，不新增依赖，不改 `phase0-csp.mjs` / `next.config.ts` / `package.json` / `pnpm-lock.yaml`。

## 0. 验收总纲

- `pnpm verify` 与 `pnpm build` 全绿；P5 新增用例 **≥85 条**（含 EPUB 解析、四入口防剧透矩阵、进度单调、批注并发、通知/RSS 脱敏）。
- 共读四入口（章节页、插图、气泡、全站检索）统一复用 `07` 的 I-08 双分支防剧透 SQL；`taken_down` 在签名、门禁、查询、检索四处 0 秒阻断。
- `margin_bubbles` 三种目标类型与整章总批哨兵 `paragraph_index = -1`（`CHAPTER_NOTE_PARAGRAPH_INDEX`）统一受防剧透与 `taken_down` 阻断，且被 `rebindTextAnchor` 显式跳过。
- `reviews.judge_id` / `reviews.reviewer_user_id` 与本阶段新增内部标识零外泄；隔离笔名绝不聚合到个人主页；通知摘录 ≤100 字。
- 提交信息：`feat(core): p5 flash full build, exhaustive tests & self-audit`；填 `docs/handoff/relay-flash-to-sol.md`。

## 5.1 EPUB 流式解析、图片安全与重分割保 ID

| 文件 | 职责 |
| --- | --- |
| `apps/web/src/lib/server/epub-splitter.ts` | fflate 流式解包（增量读取、不再整包 inflate）；`META-INF/encryption.xml` 检出即拒（DRM）；按 fragment 切章并保留 `#fragment`；`sanitizeEpubHtml` 白名单不变 |
| `apps/web/src/lib/server/image.ts` | sharp 读取固有宽高 + EXIF 剥离；`is_bright` 阈值统一 |
| `apps/web/src/server/uploads/pipeline.ts` | 重分割按 `chapter_index` 复用 `reading_chapters.id`（不许重建）；`copyright_basis` 必填；`taken_down` 后上传/重分割/签名一律阻断；图片写入固有宽高与亮度标签 |

验收：加密 EPUB 直接失败且零入库；两章样本 `total_chapters=2` 且图片 `<img>` 保留固有宽高；同一本书重上传后章节 ID 不变、旧笔记与批注不丢；`taken_down` 书 `presign` / `process` / `resolveBookMedia` / gate 全 0 秒拒绝（403/404）。

## 5.2 共读报名、进度与四入口防剧透

| 文件 | 职责 |
| --- | --- |
| `apps/web/src/server/reading/enroll.ts` | 报名（隔离笔名可空）、默认 `spoiler_lock_enabled=1`、`concluded` 书只读拒绝新报名、重复报名幂等 |
| `apps/web/src/server/reading/progress.ts` | `sendBeacon` 进度写入：服务端单调 `MAX`（乱序请求不回滚）；`completed_chapter_indices` 合并去重；`client_recorded_at` 仅留审计 |
| `apps/web/src/server/reading/queries.ts` | 章节页/插图/气泡三处统一 I-08 SQL；公开 `/reading` 视图不含名册；私有矩阵仅在已报名视图返回；`taken_down` 与锁定章节统一折叠 |
| `apps/web/src/app/api/search/route.ts` 复用 `server/queries/search.ts` | 共读检索分支继续走既有 `BOOK_CHAPTER_GATE`（四入口同源），本阶段补齐回归用例 |

验收：锁定章节四入口全拦截（章节页 403、插图签名 403、气泡列表折叠、检索零条）；取消 `spoiler_lock_enabled` 后四入口同时放开；`concluded_members_readonly` 已报名慢读成员仍受锁保护（不得短路）；乱序 `sendBeacon` 20 次后 `last_chapter_index` 不回退；`taken_down` 后四入口全部 0 秒阻断。

## 5.3 批注气泡、附言与读评

| 文件 | 职责 |
| --- | --- |
| `apps/web/src/server/reading/bubbles.ts` | 三种 `target_type`；整章总批 (`-1`) 校验与去模糊匹配；`withdrawn` 占位 `[批注已撤回]`；私密可见性；限流 30/10min |
| `apps/web/src/server/reading/bubble-queries.ts` | 列表按目标聚合、仍守 I-08；`replies_count` / 反应计数；附言独立表；20 并发回帖不丢失 |
| `apps/web/src/server/reading/essays.ts` | 读评 upsert + 版本 CAS；公开引用 ≤1000 词；`max_spoiler_chapter_index` 折叠；`taken_down` 阻断；缓存 `reading:<slug>` |
| `apps/web/src/server/reading/personal.ts` | 个人主页读记/读评聚合（已报名书 + 公开读评），隔离笔名不反查真身 |

验收：整章总批空引文/零偏移 + 非空批注通过，非总批缺引文拒绝；101 字以上/1001 词公开引用拒绝；20 并发回帖逐一写入且计数正确；撤回后占位可见但正文不可见；`taken_down` 后读评折叠且缓存标签刷新。

## 5.4 私密抽屉、通知与 RSS

| 文件 | 职责 |
| --- | --- |
| `apps/web/src/server/reading/drawer.ts` | 私密抽屉查询，`withPrivateNoStore` + `noindex`；气泡/读评导出 |
| `apps/web/src/server/notifications/emit.ts` | 报名、批注被回复、读评发布三类通知；摘录 ≤100 字；隔离笔名/匿名/自由署名脱敏；`/api/private/inbox/summary` 计数 |
| `apps/web/src/app/api/private/inbox/summary/route.ts` | 私密摘要 JSON（`Cache-Control: private, no-store`） |
| `apps/web/src/app/api/inbox/rss/[token]/route.ts` | 个人收件箱 RSS + 隔离笔名 RSS，剔除 `members_only` / `held` / 已删除 |
| `apps/web/src/server/backup/cleanup.ts` | 通知清理并入 `cleanup-expired`（保留既有 180 天/1000 条规则） |

验收：通知摘录 ≤100 字且不含未公开正文；被禁言/撤回/删除通知不出现在 RSS；隔离笔名 RSS 只含该笔名下通知、不含真身；`members_only` 读评在 RSS 中剔除；私密抽屉字段无 `cache` 头且返回 `private, no-store`。

## 6. 自审（12 铁律）

逐条勾选：类型/无 any/无 TODO；UTC 毫秒；D73 零入口；PII 零外泄（`user_id` / `judge_id` / `reviewer_user_id`）；CAS；幂等；分页/上限；转义；缓存标签对齐；测试覆盖；`pnpm verify`；`pnpm build`。

红队靶点写入 relay：① 锁定章节经章节页/插图/气泡/检索任一路径泄漏；② `sendBeacon` 乱序把小号进度回滚；③ 整章总批被模糊匹配到具体段落从而绕过剧透；④ 20 并发回帖丢失或计数错乱；⑤ `taken_down` 后签名 URL 或阅读缓存仍可读。

## 7. 交付记录（ds4.1flash）

- 实现范围：`server/reading/**`、`server/notifications/{inbox,rss}.ts`、`api/reading/**`、`api/private/{drawer,inbox,read,rss-token,summary}`、`api/inbox/rss/[token]`、`lib/server/epub-splitter.ts` 流式化、`uploads/{authorize,pipeline}.ts` taken_down/版权门闩。
- 提交：`3697147 feat(core): p5 flash full build, exhaustive tests & self-audit`。
- 测试：`tests/flash-p5-{reading,bubbles,essays-inbox,epub}.test.ts` 加 `flash-p1-upload` 流式用例，共 128 passed。
- 门禁：提交在独立干净 worktree 复跑 `pnpm verify` PASS（60 files / 1361 passed，50 表 0 FK）与 `pnpm build` PASS。
- 偏差与红队靶点：见 `docs/handoff/relay-flash-to-sol.md` §3/§6（`emit.ts` 受冻结通知枚举阻塞、`personal.ts` 由 P3 author-profile 承担）。
