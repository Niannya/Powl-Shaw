# PowlShaw（破晓）仓库工程契约与现网演进基线（V6.0+）

> 规格真相源：`docs/superpowers/specs/v6/00-master.md` 至 `10-legacy-migration.md`（**以现网 `https://powlshaw.com` 实态与 `D76–D91` 修订为最新有效基线**）。
> 延后禁建备忘：`docs/superpowers/specs/v6/deferred/lab-deferred.md` 与 `docs/superpowers/specs/v6/deferred/v6.1-roadmap.md`（**未拍板前禁止实现**）。
> 历史基线归档：`docs/superpowers/specs/v5/`（V5.10.1）及旧 P1–P7 三模型阶段剧本（`docs/handoff/{OPERATOR-RUNBOOK,DS41FLASH-EXECUTION-SPEC,SOL62-EXECUTION-SPEC,tasks-flash-*}`）**仅作只读历史对照**。

---

## 2026-12-23 Turso 免费额度治理、共读阅读时长统计、全站 S3-A/N1 纸阶、首页最近评论/公告重构与独立 `/bulletins` 页基线（迁移 `0014` · `v0.2.11`）

- **53 表迁移至 `0014_turso_indexes_and_reading_time.sql` 与 Turso 免费额度深度优化**：`reading_enrollments` 新增无索引列 `reading_seconds` 与 `reading_time_through`（同步 Drizzle Schema 与契约），新增部分索引 `idx_works_recent_public`（对齐首页新作与 RSS 排序消除临时 B-Tree）与 `idx_reviews_submission_live`；落地 P0 + P1 全套读/写行治理：`literary-clock.ts` 小时级缓存目录与排除项（热命中 0 查询）并暂停隐藏页签轮询、`SearchModal` / `SalonComposer` 380ms/≥2 字自动联想（按回车保留单字搜索）与 `scope=works` 轻量查询、`search-directory.ts` 公开分面独立缓存、`author-profile.ts` 拆 `UNION ALL` + 公开主页标签缓存、`desk/curator/_data.ts` 单次 `WITH vote_stats` 聚合、全仓 4 处 `json_each` 改 `CROSS JOIN`、随机推荐共享缓存目录与独立上下篇 `slug` 范围查询、评议物化 `visible_works` 与前置翻页、首页最近评论 `comments` 先行与顶栏未读 60s 合并。
- **共读阅读时长统计（M1）与 5 分钟合批同步**：`ReadingRoomClient` 保留 `650ms` 本地续读位、将网络同步合并为 5 分钟活跃批/切章/离页去重 `sendBeacon`（读写降 98.67%），仅统计可见获焦且 120s 内有交互的前台时长并跨页签去重；`syncReadingProgress` 原子水位累计防重放并支持 `timeOnly`；`ProgressMatrixSection` 新增独立等宽「阅读时长」列（`3h 42m / 42m / —`）与顶栏「我的阅读」胶囊，严格隔离未报名访客。
- **全站 S3-A / N1 视觉统筹、精修 C1 最近评论、B2+B2-H2 公告与独立 P2 `/bulletins` 页**：`tokens.css` / `appearance.ts` / `offline-shell.html` / `apps/mobile` 升级日间 S3-A 宣纸微光 + 双段轻纸影与夜间 N1 温润墨砚（840 项对比度校验 0 违规）；首页最近评论移除冷靛青改为同亮 S3-A/N1 纸面与静/动朱砂对比（移动端去粗左竖边齐边、默认 3 条可展开）；首页公告升级 B2+B2-H2 置顶独立单行首卡（更新日志与置顶站务公告同阶层级）+ `BulletinDetailRenderer` 版本时间轴差分（`Asia/Shanghai` 日期），新增独立居中单栏 `/bulletins` 页（首页与页脚双入口，`BULLETINS_PAGE_COPY` 接入 `/desk/admin/copy`）；修复 `/past` `.wp-future-anchor` 缺少 `width: max-content` 导致的「· 穿越未来 →」展开塌陷。网页与双端共用 `apps/web/src/config/mobile-releases/0.2.11.json` 升级至 `v0.2.11`。

## 2026-12-22 书摘实时预览、Android 剪贴板修复、选文浮条/时光机重构、首页「最近评论」、全仓去盲审及统一公告日志基线（`v0.2.10`）

- **书摘实时同步预览与选文浮条重构**：`excerpt-card-export.ts` 与 `ExcerptShareDialog` 抽离 `drawExcerptCardSync()`（`useLayoutEffect` 同步绘制可见 `<canvas>`、有界确认字体缓存与 `onLateReady` 晚到补绘、立即预编码 `<img>`、关闭清理 `previewState` 防复用已撤销 URL、手机端不透明无缝粘顶预览栏并在字体开关旁显示当前生效字体名）；`SelectionFloatBar` 升级底部双层纤窄刊笺条（`popover="manual"` + `role="toolbar"` + `focusgroup` 及隐藏节点过滤 fallback、手机 `<= 96px` 单行等分、平板/触控全热区 `>= 44×44px`）。
- **Android 剪贴板单槽 `MediaStore` 与时光机零抖动安全区**：`PowlShawClipboardPlugin.java` 在 Android 10+ 改用单槽 `Pictures/PowlShaw` 公共 `MediaStore` URI（严格校验 `update == 1`、串行提交并在超时时拒绝迟到主线程回调防误删、仅删除正则匹配且 `powlshaw-clip-*.png` 自有旧槽位）+ 显式包名 `<queries>` 授权与 `FileProvider` 降级；`/past` `.wp-future-anchor` 锁定占位原位向左浮展（`CLS = 0`）并补齐 `var(--safe-area-top)`。
- **首页「最近评论」靛青眉批与方案 A 布局**：`HomeEditorialExperience` 与 `HomeRecentCommentsList` 采用自然 DOM 顺序（`近期新作 → 历年破晓 → 历年活动 → 公告 → 最近评论`），桌面端 `>= 1024px` 落于倒悬塔尖下方右侧吸顶并限高独立滚动，移动端默认折叠 4 条可展开其余；`tokens.css` 新增靛青冷暖纸阶令牌并通过 **832 项**对比度校验（含悬停态）；`home.ts` `loadRecentComments()` 分批补足 8 条公开作品评论 / 展厅回复 / 评议附言（严格隔离 D85 临时别名、未认领历史笔名、孤儿引用与多级父评论黑幕剧透，随记直达 `?month=YYYY-MM#note-`、评议直达 `&work=...#review-`、日期按 `Asia/Shanghai` 格式化），同步补齐评论/展厅/评议写路径 `home` 缓存失效与 `/seo/feed.ts` / `/salon/folios.ts` / `time-machine.ts` 黑幕防泄。
- **全仓移除盲审规则与持续公告约定**：基于现网 `0` 存量盲审数据核实结果，在保持 `0000`–`0013` 迁移只追加兼容与物理列不变的前提下，移除全仓盲审封存/未揭面 SQL 拦截、`conflicts.ts` 利益冲突锁、`SHA-256` 邻篇乱序、双步揭面 UI 与匿名评论入口（历史 `submitted_sealed` 仍严守非公开不可由非作者管理员上传覆盖）；完整保留 `draft` / `pending_review` / `members_only`、永久 `slug`、`claimed_by_user_id IS NOT NULL` 未认领笔名保护、共读防剧透锁、`has_heimu_spoiler` 与 D85 `reviewer_user_id` 零暴露。**后续每次发版均须同步修订生产库 `bulletins` 表 ID `bulletin-site-changelog` 的置顶汇总更新日志公告（`apps/web/scripts/sync-changelog-bulletin.ts --apply` 或 `/desk/admin/bulletins`）**。网页与双端共用 `apps/web/src/config/mobile-releases/0.2.10.json` 升级至 `v0.2.10`。

## 2026-12-22 当期共读导航、全站阅读字体与本地导入、四套横排书摘图及 Android 稳定性基线（`v0.2.9`）

- **顶栏与目录当期共读动态导航**：`packages/contracts/src/cache-tags.ts` 新增 `reading-index`（`minutes`），`events-data.ts` 新增 `loadCurrentReadingNavigation()` 并在 `EditorialLayout` 注入 `EditorialHeader`，桌面端顶栏「共读」悬停下拉与 `< 1024px` 侧滑「目录」抽屉仅实时展示当期共读中/招募中书目直达 `/reading/[slug]`（不附往期共读，带视口限高滚动）；共读管理写接口在响应前即时失效 `reading-index` 并在后台同步 `router.refresh()`。
- **全站阅读字体切换、开源按需分片与纯本地导入**：`build-fonts.mjs` 补齐 3 款 SIL OFL 1.1 按需懒加载字库（霞鹜文楷 Lite v1.530、思源黑体 400/600、资源圆体 CN v0.990，统一完整标点 OpenType 校验并严格锁定首屏 3 枚预加载，同步更新 `apps/web/assets/CREDITS.md`），与思源宋体/源流明体/朱雀仿宋及「系统黑体 / 系统宋体」构成 8 款内置字体；新增 `reading-fonts.ts` 支持分表 IndexedDB 纯本地导入 `.ttf / .otf / .woff2`（≤ 30 MB、最多 5 款、`FontFace(ArrayBuffer)` 零上传/零 CSP 弱化）及桌面 Chromium `queryLocalFonts()` 渐进选取；全覆盖 `(book)` 阅读页、`/offline`、原生离线中心（含 8 字体键 + 离线本地字体导入 + `appearance.json` 带 `updatedAt` 双向同步）以及共读随笔、展厅帖文、时光机旧文与评议书评读本，默认尊重作品装帧皮肤、显式切换覆盖正文并附光学缩放补偿与可取消多容器段落锚定防漂移。
- **4 套横排书摘图重构、PR #1 正式发版与 Vercel 函数包瘦身**：`excerpt-card-export.ts` 与 `ExcerptShareDialog` 移除竖排并升级为素纸刊页 / 朱砂批笺 / 墨砚夜读 / 青瓷清笺（保留英文刊签与中英分体绘制、全项 WCAG 对比度 ≥ 4.5:1），重写保留词边界的避头尾推落引擎、超宽折行与安全画布上限，新增「跟随当前阅读字体」与「段落首行缩进两字」开关；`apps/web/next.config.ts` 新增 `outputFileTracingExcludes: { "/**": ["./scripts/migrations/**"] }` 消除 147 路由误追踪 1.44 MB 离线迁移数据；合入 PR #1 Android WebView 安全/崩溃恢复/离线阅读器优化，网页与双端共用 `apps/web/src/config/mobile-releases/0.2.9.json` 升级至 `v0.2.9`。

## 2026-12-22 阅读顶栏三档重构、跨段书摘分享与双端原生剪贴板基线（`v0.2.8`）

- **目录减负与三档阅读顶栏重构**：`EditorialHeader` 在 `< 1024px`「目录」抽屉中收起实验室 6 个子栏仅显示「实验室」（桌面悬停保留）；`BookShellFrame` 按 `< 640px` / `640–1023px` / `≥ 1024px` 三档精简外显与抽屉/弹窗分工（零重复项，作品页补齐标题、目录与选段书摘入口），全尺寸在顶栏最右侧外置独立小巧「隐藏顶栏」按钮（`^`），隐藏态于右上角保留极简半透明小耳签（`v`）恢复。
- **跨段实时选区与全站多阅读面书摘分享**：`bubble-anchors.ts` 新增 `extractProseSelection()` 与 `rangesOverlap()`，解耦跨段/诗歌 `<br>` / `<rt>` / `<sup>` / 自定义排版选区与单段气泡锚点，解决跨段停在第一段与非共读区难触发问题；`excerpt-card-export.ts` 单卡上限放宽为共读 900 字、原创作品与文章 1500 字；书摘分享全面覆盖共读室、作品正文页、`/offline` 离线阅读页、共读随笔详情页、展厅帖文详情页与时光机旧文页。
- **跨端书摘图片复制（适配 QQ / 微信）与 `v0.2.8` 发布**：Android 新增 `PowlShawClipboardPlugin.java`（`FileProvider` `ClipData.newUri`）并在 `MainActivity` 注册，iOS 在 `SceneDelegate.swift` 内置 `PowlShawClipboardPlugin`（`UIPasteboard` PNG）；`ExcerptShareDialog` 改为预编码 PNG 缓存 + 真实 `<img>` 预览（手机浏览器支持长按复制/转发）与同步手势 `ClipboardItem` 写入；网页与双端共用 `apps/web/src/config/mobile-releases/0.2.8.json` 升级至 `v0.2.8`。

## 2026-12-21 展厅合集与置顶、FOLIOS 层级、提问箱重构与共读室双轨进度记忆基线（迁移 `0013` · `v0.2.7`）

- **53 表迁移至 `0013_salon_pinning_collections_reading_resume.sql`**：`works` 新增 `folio_pinned` 及 `idx_works_folio_pinned_pub`；`salon_posts` 新增 `collection_notes_json` 及 `idx_salon_posts_collections`；`reading_enrollments` 新增 `current_chapter_index`、`current_scroll_paragraph`、`current_scroll_ratio` 与 `last_read_at` 并由原 `last_chapter_index`/`last_scroll_paragraph` 回填。
- **展厅分工、标准编目、FOLIOS 三阶摘要与全板块置顶**：`个人合集` 归属 FOLIOS 专属陈列并移出 THREADS 讨论流；THREADS 合并原「书单 / 文章单」为「清单」（历史数据平滑兼容）并支持 `?filter=lists`；编排页支持来源/活动筛选与单篇可选导读按语（零前言硬占位），详情页升级为编号收录目录；FOLIOS 摘要收紧为入口首篇 2–3 行（≤ 88 字）/ 入口次级 1 行（≤ 46 字）/ 内页 2 行（≤ 96 字）；超管与 `moderation` 授权管理员可对 FOLIOS 作品、个人合集、NOTES、THREADS 与清单原位一键置顶并记入 `admin_audit_logs`。
- **提问箱作者分离、分级拉取与双层工作台**：`/askbox?mode=person` 拆分独立「按账号昵称」与「按公开笔名」双选择器（严守 `public_grouped` 与盲审隔离）；`/askbox` 作品模式新增 `GET /api/askbox/works` 支持「正赛 / 活动 / 独立作品」两级联动拉取与一键「向整场活动提问（创作谈）」；整体升级为双层刊笺工作台与「一问一笺」卡片。
- **共读室双轨进度记忆与 `v0.2.7` 发布**：解耦 `last_chapter_index`（防剧透边界与矩阵）与 `current_*`（上次实际阅读章/段/段内偏移），修复 SPA 退出漏存、重进平滑滚动自覆盖、时钟偏移拒写与结营只读模式零记忆，结合同页签事件同步的账号隔离本地兜底实现退出重进无抖动精准回位；客户端共用 `apps/web/src/config/mobile-releases/0.2.7.json` 升级至 `v0.2.7`。

## 2026-12-20 国内直连下载根治与客户端发布基线（`v0.2.6`）

- **R2 指纹镜像直连 + 真实 `Content-Length` 与中转超时修复**：`apps/web/src/app/api/app/download/[tag]/[platform]/route.ts` 接入 Cloudflare R2 `media` 桶指纹镜像（`app-releases/<tag>/<platform>/<fingerprint>/<fileName>`，经 MIME、字节数与 `PK\x03\x04` ZIP 魔数校验），`GET` 返回不锁 `Range` 头的 `307` 预签名 GET 地址、`HEAD` 返回独立 `HeadObject` 预签名地址（307 响应严守 `private, no-store` 防缓存过期签名），绕过 Next.js 16.4.5+ `FORBIDDEN_HEADERS` 剥离 `Content-Length`；中转回退改为仅限响应头超时的 `AbortController`（`maxDuration = 120`），并支持 `?resolve=1` 与 `?relay=1`；`*.vercel.app` 自动收敛至 `NEXT_PUBLIC_SITE_URL`（`https://powlshaw.com`）。
- **Android 系统浏览器交接、复制直链与双端壳升级至 `v0.2.6`**：`AppUpdateDialog`（辅以 `apps/web/src/lib/ui/app-download.ts`）在 Android 原生端先同源解析 R2 地址再以跨域导航触发 `Intent.ACTION_VIEW` 直达系统完整浏览器，彻底绕开 `@capacitor/browser` Chrome Custom Tab `DownloadInterstitial` 100% 卡死（存量 APK 即刻生效），网页端改用无空白页 `<a download>` 并提供「复制直连链接」控件；`MainActivity.java` 同步拦截 `/api/app/download/` 与 `setDownloadListener`，`build-shell.mjs` 放行 Android 直连下载；网页与双端共用 `apps/web/src/config/mobile-releases/0.2.6.json`。

## 2026-12-20 数据库深度治理与索引优化基线（迁移 `0012`）

- **53 表迁移至 `0012_performance_indexes.sql`**：删除重复的 `idx_reading_bookmarks_chapter_user`，补齐 `event_submissions(work_id)`、`work_authors(author_id)`、`reviews`、`work_marks`、`reading_essays`、`reading_enrollments(user_id)`、`works(needs_search_reindex = 1)`、`notifications`、`event_judges`、`salon_posts`、`comments` 与 `work_relations` 等 20 个热路径索引；同步 Drizzle Schema、`meta/_journal.json` 与 `media_assets.status` / `action_rate_limits.action_type` 枚举。
- **查询瘦身、容灾原子化与隐私/CSP 加固**：全站 9 处列表与写路径消除 `SELECT w.*` 全文拉取，`search-directory.ts` 单字回退改为非关联 `w.id IN (...)`，`author-profile.ts` 改为三段顺序索引探测，Cron 重建索引与共读重排拆分为短事务/分块更新，`/past` 共享单一缓存快照，`/desk/admin` 补 `json_valid()` 守卫；修复 `client.ts` `getDatabase()` 冷启毒化、`claims.ts` 改用 `profile_nickname`、删评事务化、删章清气泡、`reviews/write.ts` CAS 与历史上限；`bundle.ts` 灾备恢复改用 `client.migrate()` 原子回放，主权公开归档剥离 `reading_enrollments`、`users.username`、`profile_hidden_*` 及下架/软删内容，`backup-sovereign.ts` 支持 `immutable-v1` 校验，`repair-search-index.ts` 扩展至全 6 类文档与孤儿 FTS 行并支持只读 `--dry-run`，`disaster-backup.yml` 每日备份后自动触发双门闩清理；`csp.ts` 与 `phase0-csp.mjs` 无条件放行 `THEME_INIT_SCRIPT` 哈希，`toPublicWorkBylinesDto` 接入 `formatVisibleDisplayName`（152 测试文件 / 2,508 用例、776 项对比度校验全绿）。

## 2026-12-20 移动端与网页修订及国内直连基线（`v0.2.5`）

- **国内直连网站与 APP 弱网专项优化**：新增同源流式安装包下载通道 `GET/HEAD /api/app/download/[tag]/[platform]`（与 `/api/app/version` 共用 `apps/web/src/lib/server/app-release.ts`，白名单二进制 MIME、支持 `Range`/`206` 续传与完整 `200` 边缘不可变缓存，`AppUpdateDialog` 与页脚 `Colophon` 默认免代理直下并保留 GitHub 备用）；新增零库只读探测 `GET/HEAD /api/ping`（严格仅对 Capacitor 本地壳源 `https://localhost` 与 `capacitor://localhost` 反射 CORS）；`proxy.ts` matcher 放行静态 `/audio`、`/brand-mark.svg`、`/offline-shell.*` 与 `/api/ping`、`/api/app/download`；`next.config.ts` 补齐 manifest/图标/离线壳边缘缓存头；遵循 Modern Web Guidance 为次要拉丁预加载字体设 `fetchPriority="low"`、后台请求设 `priority: "low"`、`NativeAppBridge` 改探 `/api/ping` 并加 4.5s 慢网纸面提示；原生离线中心改用真 CORS `/api/ping` 阻断 502 死循环、保留 `?from=` 原阅读页（防 `//` 开放重定向并二次校验 `origin`）、细分国内网络错误码诊断；`capacitor.config.ts` 调整 `SplashScreen` 为 `3000ms` 过渡减少弱网冷启白屏。
- **创作、归档、认领与隐私加固**：D90 私有整书草稿与本地恢复统一采用 `ps-chapters-v2`（含单篇/分章双模式与原注/BGM 持久化），公开分章根正文与 JSON 严守仅取公开首章并阻断全草稿章静默公开；多篇跨笔名认领按篇记录 transfer ledger 精确回滚；主权归档全面剥离草稿/修订/认领证明/私密标记/匿名作者身份与私密气泡子记录，灾备恢复新增非空目标库校验（拒覆非空库且校验前不删媒体目录）与逐表清表防触发器冲突；登录/注册同步返回 `opaqueAccountScope`，统一隔离评议/书评草稿、共读进度接口（强制 409 作用域校验）与会员离线条目并登出清理；展厅/共读改用 `profile_nickname`，通知/RSS 仅保留经目标表 `author_id`/`judge_display_name` 确证的署名、其余命中 `username` 一律脱敏为 `'成员'`。
- **评议、共读与高频性能优化**：D91 合并评议卷读者 `.xlsx` 导出与「我未评」统一复用 `loadEditionEventIds()`，关票开关在新建/编辑评议双拦截，编务可于暂停/归档后编辑既有评议；合章按 HTML 标签栈统计最外层段落并映射摘句章号与通知 URL（不吞库异常），矩阵保存加 `recorded_at >= updated_at` 守卫并由服务端直出 `isSelf`；消除展厅共读摘句、策划台、工作台、长篇阅读、评议卷与共读相邻调序等 10 处查询/缓存瓶颈（含 `/past` 无参索引缓存）。
- **离线书架、PWA 与双端发布**：原生书架严格识别 `OS-PLUG-FILE-0008`，读取异常停止覆盖并支持重试，删除保留失败可重试态；`/sw.js` 升级至 `v4`（严守零 `/api/` 与零动态 HTML 缓存、优先保活 `/fonts/`、缓存 `/audio/`，安装阶段强制 `/offline-shell.html` 与 `/offline-shell.js` 零内联脚本原子预缓存成功才激活）；网页与 Android / iOS 共用 `apps/web/src/config/mobile-releases/0.2.5.json`，同步离线壳与原生构建版本号，双端发布要求本轮双端成功且通过 Android 正式签名校验。

## 2026-12-20 全仓系统排查修复基线（检索重构 · 提问箱作者下拉 · 隐形字符防线 · 安全/离线加固）

- **全站检索与 `/askbox` 增强**：`search.ts` 补齐标题精准/前缀/包含分级权重、作品按 `w.id` SQL 去重、活跃用户主页全覆盖检索（零公开作品可搜、不查 `username`、严守盲审笔名隔离与 `json_valid()`）、全角标点原值+NFKC 双匹配与 `_s_` 哨兵过滤；`search-directory.ts` 正式消费 `?q=`；`/askbox?mode=person` 新增 `peopleDirectory` 下拉选择提问作者（详见 `docs/specs/sitewide-audit-2026-12-20/report.md`）。
- **隐形字符与安全治理加固**：`@powlshaw/contracts` 新增 `text-validation.ts` 全局拦截 `U+3164`/`U+2800`/`U+200B`/控制符/Bidi 覆写并提供可见回退标签；修复 `mergePens()` 历史整笔名认领降级正则、主权归档私密表/令牌剥离、共读进度矩阵去登录名暴露、评议附言未揭面防泄露、书签事务化上限、离线缓存 `index.json` 保护与 `mobile-release.yml` CI 输入防注入（145 测试文件 / 2,434 用例、776 对比度校验全绿）。

## 2026-12-19 现网增量基线同步（主域直连 · 53 表治理 · 阅读器解耦 · 时光机与跨端客户端）

以下演进已合入 `main` 并在线上 `https://powlshaw.com` 生效，覆盖后文旧版基线中的表数量、对比度项数与域名/导航表述：

- **独立主域名与 Cloudflare 代理安全**：主站正式切换至 `https://powlshaw.com`（`www.powlshaw.com` 308 跳转），经 Cloudflare `Full (strict)` 实现中国大陆免代理直连并关闭边缘 HTML 改写；`apps/web/src/server/auth/tokens.ts` 新增 `isCloudflareProxyIp()`，在 `VERCEL=1` 下仅当平台对端 IP 落入 Cloudflare 官方 IPv4/IPv6 回源 CIDR 时解包 `cf-connecting-ip`，严防直连伪造头。
- **53 表架构与安全治理加固（迁移 `0010`–`0011`）**：全库升级为 **53 张表**（**45 活跃** + 8 张 `D73` 休眠表），新增 `reading_bookmarks`（跨设备共读书签，200 条/书上限）与 `admin_audit_logs`（后台治理审计日志，主权公开归档剥离）；同步落地 `sanitize-html` EPUB 净化、SVG/ZIP64 上传拦截、草稿/盲审上传隔离、256-bit 可吊销个人通知 RSS 与全站写接口限流。
- **网页底色与阅读纸色独立解耦 + 全站文案打通**：恢复全局四案网页底色（浅色 `暖白 / 浅米 / 冷白 / 纯白`；深色 `暖灰 / 深灰 / 冷灰 / 纯黑`）与阅读页 10 套独立纸色（浅色 `纯白 / 米白 / 浅绿 / 浅灰 / 暖黄`；深色 `深灰 / 暖黑 / 墨绿 / 深蓝 / 纯黑`）独立控制，`verify-tokens-contrast.mjs` 对比度审计升至 **776 项**；全站 23 组扩展文案接入 `/desk/admin/copy` 实时覆盖；`BookShellFrame` 顶栏精简可锁隐、抽屉跨屏重构、`SelectionFloatBar` 升级顶层 `popover="manual"`、`BubbleNotesDrawer` 单模切换（划线/整章）、`TocOverlayDrawer` 升级三标签（目录/书签/防剧透检索）；文学时钟重挖至 381 篇 / 905 条全时段均衡语料。
- **时光机 `/past` 与跨端客户端 `apps/mobile`（当时为 `v0.2.4`，当前构建版本 `v0.2.5`）**：新增 `(legacy-past)` 只读复古 WordPress 档案路由组（`/past/**`）；新增 `apps/mobile` Capacitor 8.7.1 Android/iOS 容器（默认直连 `https://powlshaw.com`、自动迁移旧 `vercel.app` 缓存配置）、`/offline` 双轨离线书架、公开静态资源 `/sw.js` (`v2`) 与 `/api/app/version` 实时更新检测。

## 2026-12-16 现网基线对齐与优先修订（`D87–D91`）
以当前线上网站（`powlshaw.com`）呈现的界面与功能为后续所有修复、优化与新增功能的基础。本节与 `D76–D86` 覆盖后文所有历史冲突条款：

- **工作流退役与主线单一演进**：P1–P7 双 worktree（`powlshaw-core` / `powlshaw-ui`）初建阶段已完结退役。后续全栈修复与功能演进**统一在主仓 `main` 分支单线协作并执行 `pnpm verify` + `pnpm build` 双门禁**，不再强制物理目录双树隔离。
- **现网导航与交互实态**：
  - 顶栏为 `58px` 单层轻透顶栏：左区品牌 `破晓 POWLSHAW EST. 2017` + 6 主频道（`正赛` / `活动` / `共读` / `实验室`〔含 6 项锚点下拉，页内条目不可点击〕/ `评议` / `展厅`）+ 细竖线 + 独立入口 **`空房间`**（`/wander`）与 **`提问箱`**（`/askbox`，`D86`）；右区为独立无框图标组（`返扉页` / `检索` / `素纸切换` / `昼夜切换`）+ 登录态「消息」与月窗圆头像菜单（`D80` 特许）。
  - 展厅（`/salon`）以 `FOLIOS`（`/salon/folios`，含个人合集 `/salon/folios/collections`、编排合集 `/salon/folios/new`）为首栏，`NOTES` 与 `THREADS`（含书单 `/salon/threads/new`）纵向堆叠。
  - 全站评论、共读气泡、展厅回复与评议附言均已解除物理单层限制，支持多级回复树（`a801388`）；工作台细分 `/desk/works`、`/desk/bookshelf`、`/desk/pen-names`、`/desk/claims`（含认领撤销）、`/desk/admin/copy`（可视化文案图谱）。
  - 运行时动态 HTML 页面统一采用 `connection()` + 每请求 CSP nonce + 内层 `'use cache'` 数据缓存（`export const instant = false`），取代早期 D66 纯静态哈希壳假设；数据库共 **53 表**（45 活跃 + 8 休眠，含 `user_grants`、`reading_bookmarks`、`admin_audit_logs`）。
- **D87（共读总厅多本并行、书目自动拆章与后台章节校对）**：`/reading` 主栏并列展示全部「共读中（`active`）」与「报名中（`recruiting`）」书目，仅「已结营（`concluded`）」归入「往期共读」；后台 `/desk/admin/reading` 支持 `.epub` / `.txt` / `.md` 流式拆章（严格拒收 PDF 与 SVG；重构 EPUB 嵌套 NCX/NAV 目录解析、HTML5 安全闭合与标签平衡切分、自动过滤 `nav`/`linear="no"` 空白与目录页；TXT/MD 自动探测 UTF-8/UTF-16/GB18030 并按章标题拆分），并内置「章节校对与管理」面板（改章名、上/下调序、并入上一章、无批注删章）。
- **D88（书摘图片分享 + 共读书目页最新批注）**：共读阅读室（`/reading/[slug]/[chapter]`）与原创作品阅读页（`/works/[slug]*`）均在划词浮条与气泡便笺卡提供微信读书风格「生成书摘图」弹窗（4 套破晓版式：素纸刊页 / 朱砂批笺 / 墨砚夜读 / 竖排诗笺，2× DPR Canvas 导出高清 PNG 与剪贴板复制图片；共读书摘单卡上限 400 字，盲审未揭面稿严禁泄露真名与链接）；`/reading/[slug]` 书目页向已报名成员及结营只读成员展示最新 6–8 条同读共享批注/划线，超进度章节按服务端防剧透折遮（初始 HTML 零正文泄露）并支持单条按需点击展开。
- **D89（活动收稿与评议开关全局生效 + 当期投稿入口）**：`events.intake_open` 与 `events.review_open` 在普通前台投稿与写评入口对**所有账号（含管理员/策划者）**严格生效（策划者仍可通过后台 `/desk/curator/[slug]/intake` 代收稿，并保留对既有评议的编辑/删除权限）；当期正赛/活动页（`/powlshaw/current`、`/events/current`）在 `intakeOpen === true` 时展示主操作钮「前往投稿」直达 `/desk/editor?event=<slug>` 自动预选本场活动，并清晰标示收稿/评议开关状态。
- **D90（FOLIOS 长篇分章一体化创作与发布）**：`/desk/editor` 在 `multi_chapter` 模式下支持桌面左侧章节栏与移动端折叠章节栏、自动初始化首章（承接已写正文不丢稿）、章节改名/删章/调序与单章草稿/公开切换；保存草稿不触发 `chapters_required` 阻断；发布时在单事务内原子写入 `works` + `work_chapters` + `toc_json` + 总字数并保留既有章节永久短名。
- **D91（多轮常规活动合并归档、轮次×组别×晋级标示与当期转轮校准）**：常规活动（`special_event`）支持后台新建/追加轮次，亦支持通过 `parent_event_id` 将已有独立活动（如两轮 `PawlkMon Go`）归并至同一系列主活动下；当期各自独立切换，全系列轮次结束后自动合并为单一往期活动页与统一评议卷；合并页按「轮次 → 组别/赛道」两级标题呈现，并以克制 `<Stamp>` 印章标明晋级状态/自定义结果签（盲审未揭面期隐藏）；当期 `CycleWheel` 紧凑顶对齐，消除少项顶部空槽下沉与多字名垂直偏低失真。

## 2026-12-13 生效的优先修订（`D76–D86`）
以下内容和总纲 D76–D85 覆盖本文件后文及各模块冲突的 V6.0 条文，旧版断言仅保留仍适用的不变量。新功能允许同一任务在各自物理树分别完成服务端与 UI 的对应文件。路由组内既有 actions.ts 与 _data.ts 的适配归 UI 树，授权和业务逻辑归 Core。主线只冻结规格、契约与协同计划。

- **D76** 活动与共读。活动五态任意切换，收稿独立于阶段和截止，删除只隐藏活动、评议、活动问答和出处，恢复保留原状态。保留作品自身可见性。共读下架可恢复，软删除另记。写作与评议截止只提醒编务及对应作者或评委、写评人。
- **D77** 新投稿不再盲审、迟交转外场或自动揭面，取消同僚评议折叠。存量盲稿保留 D48、D54 的隔离与利益冲突保护。作者、超管或策划者分别确认逐篇公开正文及揭名，合著成员不得单独替他人揭名。作品永久地址规则不变。
- **D78** 现有 admin 均为不可降级的超级管理员。仅超管授撤 events、reading、content、members、moderation 权限。curator 初始获 events、content。策划者管理全部活动，可跨阶段修订参赛稿正文、排版及写改删评议，保留作者、投票归属与修订记录。增 user_grants，彼时 51 表含 43 活跃及原 8 休眠（现已随 `0010`/`0011` 扩展至 53 表：45 活跃 + 8 休眠）。
- **D79** 本人自由笔名 1–24 字，每篇 1–12 个。撞名不认领他人署名。支持一稿多投和逐场撤回，草稿不产生投稿。
- **D80** 每账号一个 /authors/<主页名>。所有已认领笔名含原隔离笔名关联账号头像及主页，隐藏只改变主页陈列。本人发言实时昵称，笔名保留署名。月窗双环圆头像是圆形头像禁令的特许。匿名和私人内容仍隔离。
- **D81** 代收稿按批处理、逐篇排版，上传者不是作者。批内同名合并，空名每篇独立。按篇认领，不可自批。
- **D82** 当期使用 /powlshaw/current 和 /events/current，含筹备及零稿，按 ?e= 切换。归档归往期。五色东京塔仅当期展示。活动状态相关跳转使用临时重定向。
- **D83** 讨论室更名展厅，/salon/folios 为首栏，NOTES 和 THREADS 上下堆叠。新作默认勾选，历史及代收稿默认不收录。访客缓存 salon:folios，账号展示使用 public-profiles 及 user 标签。
- **D84** 评议采用风羽线轴、曙绛丝线、四态点阵、纯白读本和矢量风羽空态。动效尊重减弱设置。沿用四案素纸、ArictiaButton 和五色区。
- **D85** 勾选本人身份才按账号显示公开评议，历史主动绑定档案保留。临时署名无头像且不反查账号。reviewer_user_id 永不进入 DTO、页面、工作簿或主权归档。

## 1. 仓库状态与技术栈版本锁

- **旧仓废弃红线（`D03`）**：原 `v0.3.0`（Hono 代理、`@vercel/blob`、`next@16.3.4`）已于 Phase 0 清空重建，**不做旧代码或旧库迁移**；唯一历史数据来源是本地只读目录 `E:\Tzimtzum\通向无地\破晓相关`。
- **生产唯一架构（`D06`）**：`Vercel Functions`（Node 24 LTS / Fluid Compute）+ `Turso Cloud (libSQL)` 单主区 + `Cloudflare R2` 三私有桶（`staging` / `media` / `backups`）+ 成都只读冷备节点。
- **锁定版本与框架硬规**：
  - `node`: **24 LTS**（`D25`）
  - `next`: **`16.4.5+`**（启用 `cacheComponents: true` / `'use cache'`；**严禁使用已弃用的 `experimental.authInterrupts`**，**严禁在 Route Handler / Page 中声明与 `cacheComponents` 冲突的 `export const dynamic` / `export const runtime`**；无权拦截统一由 `src/proxy.ts` 首字节重写至 `/_forbidden`〔物理目录 `app/%5Fforbidden/`〕返真 `403`）
  - `react` / `react-dom`: **`19.3+`**（优先使用官方 `<ViewTransition>` 与 `<Link transitionTypes>`，降级桥接须用 `Promise + useLayoutEffect(pathname)` 且严禁隐藏 DOM 持有同名 `view-transition-name`）
  - `tailwindcss`: **v4**（必须使用 **`@theme inline`** + `--spacing-*` + 显式锁定 `640px / 1024px / 1280px` 三档断点并清除默认 `768px`；严禁普通 `@theme` 静态冻结暗色/多素纸变量）
  - `drizzle-orm` + `@libsql/client` + `zod` + `postcss` + `sharp` + `exceljs` + `fflate`
- **Next.js 16 内部文档校验**：继承 `apps/web/AGENTS.md` 规范，编写 App Router、`cacheComponents`、`proxy.ts` 或 `<ViewTransition>` 代码前必须查阅 `apps/web/node_modules/next/dist/docs/`（存在时）。

---

## 2. 仓库目录职责与协作约定（`main` 单主线模式）

> **注（2026-12-16 退役说明）**：原 P1–P7 双 `git worktree`（`powlshaw-core` / `powlshaw-ui`）物理写权隔离已于首期完工后退役。现网维护与功能迭代统一在主仓 `main` 分支全栈推进，修改契约、数据库、服务端逻辑或 UI 均须同提交跑通 `pnpm verify` 与 `pnpm build`。下表保留核心目录分工供快速导航：

- **共享契约与数据库**：`packages/contracts/**`（53 表行类型、V6 DTO、Zod Schema、`cacheTag`、纯算法）、`packages/db/**`（53 张表 Drizzle Schema〔45 活跃 + 8 张 D73 休眠表〕与迁移 `0000`–`0012`）
- **服务端与路由接口**：`apps/web/src/server/**`、`apps/web/src/lib/server/**`、`apps/web/src/app/api/**`、`apps/web/src/proxy.ts`
- **前端路由、组件、样式与词典**：`apps/web/src/app/(prologue|editorial|book|bindery|legacy-past)/**`、`apps/web/src/components/**`、`apps/web/src/styles/**`、`apps/web/src/lib/ui/**`、`apps/web/src/config/{site-copy,event-copy,studio-copy,zone-tokens}.ts`
- **跨端移动客户端**：`apps/mobile/**`（Capacitor 8.7.1 原生容器、Android/iOS 工程、离线中心构建脚本与图标启动屏管线）
- **测试、运维脚本与规格文档**：`tests/**`、`apps/web/scripts/**`、`docs/specs/**`、`docs/superpowers/specs/v6/**`、`docs/handoff/**`

---

## 3. 绝对不可违背的工程与治理红线（V6.0）

1. **`proxy.ts`、`cacheComponents` 与路由重定向边界**：
   - `x-ps-internal-user` 仅允许在 `<Suspense>` 动态边界内的只读渲染路径复用（禁止在顶层 Layout 读取 `headers()` / `cookies()`）；**所有 Server Actions 与写 Route Handlers 必须直调 `getSession()` 验库**；写/清 `ps_session` 同步维护非 `HttpOnly` Cookie `ps_logged_in=1`；
   - 无权页面首字节 `rewrite('/_forbidden', { status: 403 })`（物理落位 `app/%5Fforbidden/`，无有效 5s HMAC 签名公网直访返 `404`）；
   - V6 静态永久 `308` 重定向：`/archive` → `/search`、`/archive/print` → `/bindery/print`、`/events/:slug/reviews` → `/reviews/:slug`、`/lore` 与 `/lore/:path*` → `/lab`。
2. **门廊 `/` 与 `'use cache'` 解耦（`D66`、`D69`、`D74`）**：
   - 创社年份锁定 **`2017`**（`POWLSHAW · EST. 2017`），全站取消总篇数/总字数统计；
   - `'use cache'` 仅缓存 `prologue.epigraph_pool` 12 句短句池与 `prologue.audio_asset_key`，严禁在缓存查询内调用 `Math.random()`；静态壳 SSR 直出 `pool[0]` + 经 `phase0-csp.mjs` SHA-256 授权的 `PROLOGUE_EPIGRAPH_INIT_SCRIPT` 首帧前同步替换（零空白、零 CLS）；CSP `media-src` 放行 `'self'` 与 R2 媒体源。
3. **盲审侧信道零泄露 & 自由署名评议强隔离（`D48`、`D54`、`D71`、`D72`）**：
   - 作品首次发布或交稿封存（`submitted_sealed`）后 **`works.slug` 永久不可变**；对外媒体与状态路由统一使用不可变 `works.slug`，文件名统一 `<crypto.randomUUID()>.<ext>`（严禁 ULID 时间戳）；
   - `submitted_sealed` 截稿前对参赛的 `admin`/`curator` 同等返真 `403`；
   - `reviews.judge_id` 可空，前台展示 `reviews.judge_display_name`，后台静默记录 `reviews.reviewer_user_id`（用于改删、限流、防自投及部分唯一索引 `uniq_reviews_submission_vote` 单篇限 1 票），**`reviewer_user_id` 严禁出现在任何 DTO、HTML、`.xlsx` 或主权归档中**；未绑定公开档案的自由署名评议绝不聚合至个人主页。
4. **共读防剧透、`taken_down` 与三目标气泡（`D07`、`D53`、`D75`）**：
   - 共读四入口（章节页、插图、气泡、全站检索）统一复用 `reading_books.status <> 'taken_down'` + `07` 双分支防剧透 SQL（绝不用 `concluded_members_readonly` 短路已报名慢读成员）；
   - `margin_bubbles.target_type` 覆盖 `'work' | 'work_chapter' | 'book_chapter'`，整章总批统一复用零迁移哨兵 `paragraph_index = -1`（`CHAPTER_NOTE_PARAGRAPH_INDEX`，`rebindTextAnchor` 显式跳过且同样受防剧透与 `taken_down` 阻断）。
5. **`D73` 实验室全栈延后与 8 张休眠表硬边界**：
   - `/lab` 仅建不可点击的静态编目总厅（现网呈现 6 项：世界观共创、危机合约、交换写作、接龙写作、文学地图 `待上线` + `PawlkMon Go` `策划中`；词典保留 `BP 对决` 键位未启用），**严禁建 `/lab/*` 子路由、`/api/media/lore/*`、`_lore-teaser` 或注册 `lore.mode`**；
   - `lore_*` 4 表与 `event_participations` / `rule_snapshots` / `event_match_groups` / `event_match_votes` 4 表仅在 Schema 中休眠保留（V6.0 零读写入口）；`events.capabilities_config_json` 服务端保存时仅允许显隐控制、线下关键词展示与可选创作谈纪要帖 `talkSummaryThreadId`，拒绝一切延后实验维度。
6. **Cron、检索、缓存与文案一致性**：
   - `GET /api/internal/cron/events-tick`（`GET` + `CRON_SECRET`）；通知清理并入 `POST /api/internal/cleanup-expired`（受当日 R2 只读备份验校门闩保护 + `LIMIT 500` 分批）；
   - 揭面使用 `works.needs_search_reindex = 1` + `after()` 分批回写 `search_documents_fts` + Cron 兜底；FTS5 跨句哨兵统一 `_s_`，单字/纯符号查询走转义参数化 LIKE 真实 SQL 路径；`cacheTag` 严格对齐 `01` V6 注册表；UI 文案统一收口于 `apps/web/src/config/site-copy.ts`。
7. **V6 三层白名单策展治理（取代 V5 审美黑名单，D68 / D74）**：
   - **Layer 0（CI/红队刚性底线）**：正文对比度 `>= 4.5:1`、大字/状态图形/`--border-control` `>= 3.0:1`（夜间 `#9E3E37` 仅限静态纯装饰丝框，严禁作交互边框或激活状态图形且由 `verify-tokens-contrast.mjs` 静态拦截，状态图形取 `#CC6258`；所有半透明状态底色与纸晕统一收口于 `tokens.css` 并经 `culori` alpha 合成对比度校验）；凡 `<= 13px` 含中文辅助控制标签强制 `>= 12px` + `--font-ui 500`；全站 `color-mix()` 锁死 `in oklab`；快照词级 Diff 强制 `<del>` 删除线 + `<ins>` 底划线形色双编码；严禁 `font-weight: 800`、严禁业务代码裸引 `lucide-react`（须走 `<Icon />` 覆写 `1.35px square/miter`）、严禁 `768px` 孤立断点与 `/\b(?:max-)?md:/` 失效前缀、严禁 SaaS 实心大红按钮/彩色圆头像/系统彩色 Emoji 图标；盲审期及作者未勾选 `shareCustomCssSource` 时严禁下发 `raw_custom_css` 源码（防 CSS 注释掉马），盲审前后邻篇严禁按投稿时间排序；`pointer: coarse` 热区 `>= 44×44px`；`prefers-reduced-motion: reduce` 动效清零；`CLS <= 0.01`；
   - **Layer 1（默认素纸骨相）**：网页四案可切换素纸（`washi / porcelain / dawn / gallery`，浅色 `暖白 / 浅米 / 冷白 / 纯白` × 深色 `暖灰 / 深灰 / 冷灰 / 纯黑`）+ 阅读页独立 10 套护眼纸色（`[data-reading-surface="true"]`）+ `#FFFFFF` 纯白书页浮阶 + `"Noto Serif SC"` 首位衬线栈 + `ArictiaButton`（门廊 `/` 双门保留 `GateFrameButton` 错位双框与 `❖` 旋转 `45°`）+ `58px` 单层顶栏；
   - **Layer 2（白名单实验舱）**：所有分区覆盖必须集中登记于 `apps/web/src/config/zone-tokens.ts` 的 5 色区（`core / prologue / salon / wander / works`），越界覆盖构建拦截。

---

## 4. 统一验证门禁

- **全仓双门禁（每阶段必过）**：`pnpm verify` **且** `pnpm build`
  - `pnpm verify` 串联执行：`pnpm format:check`、`pnpm lint`、`pnpm typecheck`、`pnpm test`、`pnpm db:fk-check`（及 UI 侧 `verify-tokens-contrast.mjs` / Playwright 门禁）；
  - `pnpm build` 强制校验 Turbopack + `cacheComponents: true` 生产静态壳预渲染与 `phase0-csp.mjs` 脚本哈希白名单，零报错通过。
- **DSH Headless TDD 闭环铁律**：第一棒 `ds4.1flash` 执行微任务全量初建 + 堆量测试 + `pnpm verify` & `pnpm build` 全绿；第二棒 `GPT-6.2 Sol` 先提交锁死的破防红队测试，再点穴收束直至红队零篡改、双门禁全绿并更新 `state-core.md`。

## Agent skills

### Issue tracker

工单保存在 `.scratch/<feature-slug>/`，见 [本地工单约定](docs/agents/issue-tracker.md)。

### Triage labels

使用五个默认分诊状态，见 [分诊标签](docs/agents/triage-labels.md)。

### Domain docs

全仓共用一份术语表和一组决策记录，见 [领域文档](docs/agents/domain.md)。
