# PowlShaw（破晓）

破晓（PowlShaw · EST. 2017）写作组档案站及跨端客户端：集门廊扉页、文章阅读、正赛与多轮活动、评议、提问箱、双轨共读批注、展厅合集（FOLIOS / NOTES / THREADS）、空房间、复古时光机（`/past`）以及 **Android / iOS 原生客户端与离线阅读书架** 于一体。

- **线上站点**：[https://powlshaw.com](https://powlshaw.com)
- **移动端下载（Android APK · iOS IPA）**：[破晓国内直连 Android 下载](https://powlshaw.com/api/app/download/latest/android) ｜ [破晓国内直连 iOS 下载](https://powlshaw.com/api/app/download/latest/ios) ｜ [GitHub Releases 备用](https://github.com/Tzimtzum414/PowlShaw/releases)
- **完整更新日志**：[`CHANGELOG.md`](CHANGELOG.md)
- **工程契约与现网基线**：[`AGENTS.md`](AGENTS.md)

---

## 项目当前进度（截至 2026-12-23 · 现网 `v0.2.12+`）

> P1–P7 初建期双 `git worktree` 阶段已全面完结退役；站点已正式运行于独立主域名 `https://powlshaw.com`（Cloudflare `Full (strict)` 国内免代理直连 → Vercel `sin1` Node 24 + Turso Free 53 表迁移至 `0014` + Cloudflare R2 三私有桶），当前在 `main` 单主线持续推进 V6.0+ 现网演进（`D76–D96`）与下一代本地优先移动阅读器 V2（[`docs/specs/mobile-reader-v2/`](docs/specs/mobile-reader-v2/README.md)）研发准备。

| 模块                         | 状态                            | 核心能力与当前进展                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ---------------------------- | ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **门廊、季刊首页与视觉系统** | 已上线                          | 扉页 `K1-C` 双门（主门 `Fly Me To The Dawn` → `/home`、次门 `共读室` → `/reading`，菱标居中对齐与红变联动）；网页四案日间 `L1/S3-A` 宣纸微光（`暖白 / 浅米 / 冷白 / 纯白`）与夜间 `N1` 墨砚 + 纯黑 `DK2`（`#0B0B0C / #1D1D21 / #28282E`，独立面板与纯黑遮罩）和阅读页 10 套独立护眼纸色解耦（**1,118 项**对比度审计 0 违规）、5 色区白名单、边注 `Zhuque Fangsong` + 6 款 SIL OFL 自托管阅读字体 + 2 款系统字体 + 纯本地 IndexedDB 导入与本机读取、`58px` 单层轻透顶栏（含当期共读书目动态下拉与目录抽屉折叠）、首页 `RC1` 齐边「最近评论」与 `B2+B2-H2` 置顶独立首卡公告、独立居中单栏双区 `/bulletins` 全部公告页与极简公告后台、381 篇 / 905 条小时缓存文学时钟与《抽取库》12 句门廊随机短句                                                                                                                            |
| **正赛与多轮常规活动**       | 已上线                          | 活动五态切换、收稿/评议开关全局生效、自定义赛道分类、当期转轮（`CycleWheel`）与五色倒悬东京塔、多轮常规活动（如 `PawlkMon Go`）合并归档及晋级 `<Stamp>` 标示、策展台 `WITH vote_stats` 批量查询优化与 XLSX 校验                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| **作品阅读与长篇创作台**     | 已上线                          | TipTap 编辑器（含移动端折叠章节栏与手机/平板预览切换）、FOLIOS 长篇分章一体化创作与发布、三档响应式阅读顶栏与外置独立隐藏钮（`^`/`v`）、底部双层纤窄刊笺条选文浮条（`popover="manual"` + `role="toolbar"`）、全站阅读字体切换（默认尊重 8+2 种装帧皮肤）、自由笔名与一稿多投（`D92` 已全面移除盲审规则，保留永久地址、`draft`/`pending_review`/`members_only` 与正文手动 `[黑幕]`）、合订本打印工坊（`/bindery/print`）                                                                                                                                                                                                                                                                                                                                                                                                    |
| **评议系统与独立提问箱**     | 已上线                          | 风羽线轴 + 曙绛丝线（`SilkLayer`）、自由署名评议强隔离（`D85` `reviewer_user_id` 零暴露）、`.xlsx` 双向互导、独立双层刊笺提问箱（`/askbox`，拆分账号昵称与公开笔名双选、两级联动问作品/整场活动创作谈）与评议读本字体切换                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| **双轨共读与书摘分享**       | 已上线（V2 演进已拍板）         | 共读总厅多本并行、顶栏与目录抽屉实时展示当期共读书目、双轨阅读进度记忆（迁移 `0013`）与前台阅读时长统计（迁移 `0014` 独立「阅读时长」列 + 5 分钟合批同步零额外查询）、后台 `.epub` / `.txt` / `.md` 流式拆章与章节校对、跨设备共读书签（`reading_bookmarks`）、多级回复树、4 套差异化横排书摘图（素纸刊页/朱砂批笺/墨砚夜读/青瓷清笺，同步实时重绘、移动端无缝粘顶预览、避头尾推落、跟随阅读字体、首行缩进与单槽 `MediaStore` 跨端原生图片剪贴板）；已拍板在下一阶段（`D93–D94`）全站取消自动章节剧透锁与长评强制折遮框（改首读默认清洁纸面 + 章末一键查看批注 + 长评一行直白提示）、分离软删与版权下架并开放已结营补报名                                                                                                                                                                                                  |
| **展厅、空房间与时光机**     | 已上线                          | `/salon`（`FOLIOS` 个人与编排合集及三阶摘要、`NOTES`、`THREADS` 统一清单与全板块原位一键置顶）、`/wander` 空房间排印明信片与 `.canvas` 导出、`/past` 2017–2021 复古 WordPress 档案时光机（B1 四叶扇、原位向左浮展零抖动与安全区适配、编年拨盘过渡与 R1 纸页复古主题），展厅/随笔/时光机均支持书摘分享与阅读字体切换                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| **工作台、权限与文案治理**   | 已上线                          | `/desk` 细分作品/书架/笔名/认领（含撤销）/代收稿、不可降级超管 + 细粒度 `user_grants` 授权、23 组扩展文案全量打通的后台可视化文案图谱（`/desk/admin/copy`）、极简双栏公告管理台（`/desk/admin/bulletins`）、后台操作审计日志（`admin_audit_logs`）与 256-bit 可吊销个人通知 RSS                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| **Android / iOS 移动客户端** | 现网 `v0.2.12`（V2 规格已定稿） | **现网 V1**：Capacitor 8.7.1 原生容器（直连 `https://powlshaw.com`、R2 指纹镜像直连 `/api/app/download` 与 Android 系统浏览器交接、WebView 崩溃自恢复与精确断网诊断、Android 10+ 单槽 `MediaStore` `PowlShawClipboard` 适配 QQ/微信图片粘贴、4 项桌面快捷方式、Android 15/16 Edge-to-Edge & 预测性返回、iOS 15+ SPM、S3-A/N1/DK2 色板同步）、APP/PWA 底部导览、按 `opaqueAccountScope` 隔离的双轨离线书架与原生离线阅读器、静态资源 SW `v5`。<br>**下一代本地优先阅读器 V2（`D95–D96`，待 Tracks 0–5 施工）**：转向纯本地主壳 + 补丁版 `foliate-js` 强隔离阅读核（`书架 / 共读 / 社区 / 我的` 四栏全直白文案、取消本地加密与离线租约、标准原生 SQLite 双物理分区 20 表 + FTS5、整书无限期离线、支持 `EPUB/TXT/MD/CBZ/ZIP/固定版式EPUB` 及独立门禁 `MOBI/AZW3`、放弃 PDF、Google Drive / OneDrive BYOS `.ndjson` 批次同步） |
| **安全、检索与加密灾备**     | 已上线                          | Cloudflare `Full (strict)` 国内免代理直连与官方回源 CIDR 校验防伪造 `cf-connecting-ip`、`proxy.ts` 首字节门禁与真 `403` 重写、每请求 CSP Nonce + 静态哈希、Turso SQL 兼容回归守卫、FTS5 全文 + 单字/纯符号字面检索、R2 私有桶 + 每日 `age` 全密文灾备与成都只读冷备校验                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| **实验室（`/lab`）**         | 延后编目（`D73`）               | 仅保留 **6 项**静态不可点击编目展厅（5 项待上线 + 1 项策划中 `PawlkMon Go`）与 8 张休眠表结构，待正式立项拍板后再启实施                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |

---

## 近期更新日志摘要（详细记录见 [`CHANGELOG.md`](CHANGELOG.md)）

- **2026-12-23 · `v0.2.12`（及后续 UI 精修）扉页 K1-C、纯黑 DK2 / 日间 L1、生产 P0 SQL 修复、RC1 最近评论与 BL1 公告台重构**
  - **扉页 `K1-C` 与错误页文案**：主门更名为 `Fly Me To The Dawn`（→ `/home`），次门改指向 `/reading`「共读室」，精确居中对齐菱标 `❖` 并联动悬停/聚焦红变；页面加载错误文案更新为「此门不能从这一侧打开」；后续精修 `BackToTopButton` 避让奥付栏与移除 `SearchModal` 重复焦点环。
  - **纯黑 `DK2` 大修与日间 `L1` 微调**：修复纯黑底 `#0B0B0C` 纸阶粘连、面板撞色、弹窗泛白遮罩（改纯黑 56%/68%）、暗色阴影与暖灰边框污染，同步阅读器 `obsidian` 纸阶、离线壳（`sw.js v5`）与双端原生底色（**1,118 项**对比度审计 0 违规）；日间 S3-A 轻微拉高纯白纸面与页底对比。
  - **生产 P0 SQL 修复与公告/评论重构**：修复 `/desk/admin`、`/search` 两处 libSQL 聚合内 `ORDER BY` 及 `/api/auth/login` 限流参数错配并增设 `tests/turso-sql-compatibility.test.ts` 回归守卫；首页「最近评论」齐边对齐并复用展厅扫线悬浮（RC1）；`/bulletins` 升级常驻「站务公告 + 更新日志」双区（BL1），`/desk/admin/bulletins` 重构为极简双栏与独立一键置顶（[共享版本摘要](apps/web/src/config/mobile-releases/0.2.12.json)）。

- **2026-12-23 · `v0.2.11` Turso 免费额度治理、共读阅读时长统计、全站 S3-A/N1 纸阶、首页最近评论/公告重构与独立 `/bulletins` 页（迁移 `0014`）**
  - **Turso 数据库读/写行深度治理**：文学时钟目录与排除项接入小时级缓存（热命中 0 查询）并暂停隐藏页签轮询；修复全仓 4 处 `json_each` 连接顺序、策展台活动票数相关子查询、作者主页双扫 `reviews`、随机推荐与检索目录分面缓存，单字实时搜索改 380ms/≥2 字防抖（按回车完整支持单字检索），新增迁移 `0014` 精准部分索引与顶栏未读 60s 合并。
  - **共读阅读时长与 5 分钟合批同步**：`reading_enrollments` 新增无索引前台阅读时长双列与原子水位防重放，将共读进度同步合并为 5 分钟/切章/离页批写（读写降 98.67%、时长零额外查询）；进度矩阵新增独立等宽「阅读时长」列与顶栏「我的阅读」胶囊。
  - **全站 S3-A/N1 视觉统筹与首页/公告重构**：全站浅色卡片升级同温宣纸微光与两段轻纸影、夜间升级 N1 温润墨砚（同步网页/离线壳/原生壳，840 项对比度 0 违规）；首页最近评论去除冷靛青改为同亮纸面与清晰朱砂对比（移动端去粗左竖边齐边、默认 3 条可展开）；首页公告升级 B2+B2-H2 置顶独立首卡（置顶站务公告与更新日志同阶层级）与版本时间轴差分，新增居中单栏独立 `/bulletins` 全部公告页（首页与页脚双入口、全量文案接入后台文案管理台）；修复 `/past` 时光机「· 穿越未来 →」展开宽度塌陷（[共享版本摘要](apps/web/src/config/mobile-releases/0.2.11.json)）。

- **2026-12-22 · `v0.2.10` 书摘实时预览、Android 图片粘贴修复、选文浮条/时光机重构、首页「最近评论」、全仓去盲审与置顶更新日志**
  - **书摘实时预览与 Android 图片剪贴板**：切换版式/排版开关同步重绘可见 `<canvas>` 并即刻预编码 `<img>`，手机端无缝粘顶预览并显示当前阅读字体名；Android 10+ 改用单槽 `MediaStore` 公共 URI（`Pictures/PowlShaw`）+ 显式包授权与超时保护，打通 QQ/微信确认发送图片且不刷屏相册。
  - **选文浮条与时光机**：`SelectionFloatBar` 重构为底部双层纤窄刊笺条（手机 `<= 96px` 单行等分、触控全热区 `>= 44×44px`）；`/past` 右上角「时间机器」原位向左浮展（`CLS = 0`）并补齐 `var(--safe-area-top)`。
  - **首页「最近评论」与统一置顶公告**：桌面端吸顶于倒悬塔尖右侧靛青眉批栏（矮屏独立滚动，**832 项**对比度校验 0 违规），移动端自然排于「公告」后且默认 4 条可展开其余；公告区新增持久置顶汇总更新日志（`bulletin-site-changelog`）并随后续每次版本修订。
  - **全仓彻底移除盲审规则**：清理 `is_revealed` 冗余子查询、利益冲突锁、邻篇乱序、双步揭面 UI 与匿名评论入口（保留 `0000`–`0013` 迁移只追加兼容及 `draft`/`pending_review`/`members_only`、永久 `slug`、未认领笔名保护、共读防剧透锁、`has_heimu_spoiler` 与 D85 评议隐私隔离）（[共享版本摘要](apps/web/src/config/mobile-releases/0.2.10.json)）。

- **2026-12-22 · `v0.2.9` 当期共读动态导航、全站阅读字体与本地导入、4 套横排书摘图重构、Android 客户端加固与函数包瘦身**
  - **当期共读动态导航**：新增 `reading-index` 缓存标签与轻量查询，桌面顶栏「共读」下拉与 `< 1024px`「目录」抽屉实时展示当期共读/招募中书目直达阅读页（不附往期共读），后台增改/下架/软删即时失效刷新。
  - **全站阅读字体切换与设备本地字体**：新增 3 款 SIL OFL 开源按需分片字库（霞鹜文楷 Lite v1.530、思源黑体、资源圆体 CN v0.990），与现有思源宋体/源流明体/朱雀仿宋构成 6 开源 + 2 系统字体矩阵（严格保持 3 枚首屏预加载与统一标点表校验）；新增分表 IndexedDB 本地字体导入（`.ttf/.otf/.woff2`、≤ 30 MB、最多 5 款、零上传、不弱化 CSP）与桌面 Chromium 本机已装字体选取，全覆盖共读室、原创作品、`/offline`、原生离线中心及随笔/展厅/时光机/评议读本，默认尊重作品装帧并附光学补偿与段落防漂移。
  - **4 套横排书摘图重构**：移除竖排并升级为素纸刊页 / 朱砂批笺 / 墨砚夜读 / 青瓷清笺（保留英文刊签与中英分体绘制、全项对比度 ≥ 4.5:1），重写保留词边界的避头尾推落引擎与超宽折行、安全画布上限，新增「跟随当前阅读字体」与「段落首行缩进两字」开关。
  - **Android 客户端与 Vercel 部署优化**：合入 PR #1 并发布 `v0.2.9` 双端包（WebView 崩溃恢复/精确断网诊断、剪贴板后台线程、桌面快捷方式、DOM 净化与 SHA-256 CSP 离线阅读器、外观双向同步与导航进度线）；`next.config.ts` 排除 `./scripts/migrations/**` 使 `.nft.json` 离线迁移数据追踪归零（[共享版本摘要](apps/web/src/config/mobile-releases/0.2.9.json)）。

- **2026-12-22 · `v0.2.8` 目录实验室折叠、阅读顶栏三档重构、跨段书摘分享与双端原生剪贴板**
  - `< 1024px`「目录」抽屉折叠实验室 6 项子栏；`BookShellFrame` 按三档响应式去重分层并在最右侧外置独立隐藏钮（`^`）与右上角恢复小耳签（`v`）；重构跨段/诗歌/注音选区提取并将书摘上限放宽至共读 900 字 / 作品与文章 1500 字，覆盖全站阅读面；Android/iOS 新增 `PowlShawClipboard` 原生图片剪贴板插件适配 QQ/微信粘贴（[版本摘要](apps/web/src/config/mobile-releases/0.2.8.json)）。

- **2026-12-21 · `v0.2.7` 展厅合集与全板块置顶、提问箱双层重构与共读双轨进度记忆（迁移 `0013`）**
  - 新增迁移 `0013`，FOLIOS 专管个人合集并落地三阶摘要，THREADS 合并统一「清单」并支持全板块原位一键置顶；提问箱拆分账号昵称与公开笔名双选择器、支持两级联动问作品与一键向整场活动提问；共读室解耦防剧透边界与实际续读位置并修复 SPA 退页与结营只读记忆（[版本摘要](apps/web/src/config/mobile-releases/0.2.7.json)）。

- **2026-12-20 · `v0.2.6` R2 指纹镜像直连下载与 Android 系统浏览器交接**
  - `/api/app/download/[tag]/[platform]` 接入 R2 指纹镜像预签名 307 直连保留真实 `Content-Length` 与原生断点续传；Android 原生端改为同源解析后触发 `Intent.ACTION_VIEW` 直达系统完整浏览器，根治 Chrome Custom Tab 100% 卡死（[版本摘要](apps/web/src/config/mobile-releases/0.2.6.json)）。

- **2026-12-20 · 数据库深度治理、热路径索引迁移（`0012`）、灾备加固与 CSP 修复**
  - **20 项热路径索引与现网无损治理**：新增 `0012_performance_indexes.sql`（同步 Drizzle Schema 与契约枚举），删除重复书签索引并补齐作品投稿、作者关联、评议活跃筛选、标记计数、书评、共读报名、待重建索引、通知收件箱、展厅与评论流等 20 个热路径索引；现网 Turso 已同步落库，回收过期上传任务与限流记录，对 131 条历史同文重复评议完成可逆软删除及 FTS 同步（4,020 条跨 6 类文档零漂移）。
  - **全仓高频查询瘦身与全类型索引巡检**：消除首页、空房间、检索目录、活动卷、作者主页、RSS、展厅、评论与标记 9 处 `SELECT w.*` 全文拉取；重构 `search-directory.ts` 单字回退消除 `O(W×D)` 嵌套扫表，拆分 `/authors/[slug]` 查询命中唯一索引，分批化 Cron 与共读重排写锁，复用 `/past` 单一缓存快照；扩展 `repair-search-index.ts` 支持孤儿 FTS 清理、`--all-types` 全 6 类校验及只读 `--dry-run`。
  - **并发/隐私/容灾加固与 CSP 修复**：修复 `getDatabase()` 冷启毒化、`claims.ts` 登录名回退泄露、删评 TOCTOU 竞态与删章残留气泡；灾备恢复升级单事务 `client.migrate()` 原子回放，主权公开归档全面对齐 D80 隐私边界（剥离 `reading_enrollments`、`username`、`profile_hidden_*` 与下架/软删内容），修复 `backup-sovereign.ts` `immutable-v1` 校验与每日灾备后自动定时清理；补齐 `THEME_INIT_SCRIPT` CSP 稳定哈希消除全站控制台报错，并在公开署名投影接入隐形字符回退（152 测试文件 / 2,508 用例全绿）。

- **2026-12-20 · 网页、Android 与 iOS 的 `v0.2.5` 国内直连专项优化、安全加固与性能深化**
  - **国内直连与弱网体验优化**：新增同源流式安装包下载通道 `GET/HEAD /api/app/download/[tag]/[platform]`（支持 `Range` 断点续传、白名单二进制 MIME 校验与完整包边缘不可变缓存，App 更新弹窗与页脚默认免代理直下）、零库 CORS 白名单探测 `GET/HEAD /api/ping`、`proxy.ts` 静态与只读公开端点旁路、次要字体低优先级预加载与后台请求 `priority: "low"`、路由慢网纸面提示、原生离线中心真 HTTP 200 测速与保留 `?from=` 原阅读页及国内网络错误码诊断、启动屏 3s 过渡，以及 `sw.js` `v4` 字体优先保活与原子安装。
  - **检索、权限与隐私防线**：检索优先展示同名作品，提问箱支持直接选择作者；补齐书评章节剧透与展厅共读摘句（含失效引用）检索门禁，通知/RSS/气泡消除登录名暴露与跨账号误关联，深度脱敏主权公开归档并为灾备恢复加入非空目标库与媒体目录保护。
  - **创作、评议、共读与跨账号隔离**：修复长篇分章隔离与 `ps-chapters-v2` 双模式草稿恢复、多篇跨笔名认领逐篇回滚、原注/BGM 持久化、合并评议卷导出/关票服务端校验与编务归档期编辑、合章最外层标签栈计数与摘句章号映射、共读矩阵防回退与 `isSelf`；全站评议/书评草稿、离线进度队列（强制 409 作用域校验）与会员离线条目按 `opaqueAccountScope` 强隔离，登录/登出实时同步并支持零内联脚本 PWA `/offline` 离线壳。
  - **实测性能与三端发版对齐**：消除展厅共读摘句（`-64.5%`）、活动卷（`-45.1%`）、检索目录（`-43.0%`）、展厅门廊（`-27.3%`）、策划台、工作台、长篇阅读、评议卷与共读调序等 10 处查询/缓存瓶颈；[共享版本摘要](apps/web/src/config/mobile-releases/0.2.5.json)统一驱动网页、App 与 GitHub Release，强化 Android 正式签名校验与双端门禁。

- **2026-12-19 · 独立主域名 `powlshaw.com` 国内直连上线、Cloudflare 代理加固与 `app-v0.2.4`**
  - 正式启用独立主域名 `https://powlshaw.com`（`www.powlshaw.com` 308 跳转），接入 Cloudflare `Full (strict)` 代理实现中国大陆免代理访问，完成 R2 上传 CORS 放行与边缘 HTML 零改写配置。
  - 修复 Cloudflare 代理下 `clientIpFromHeaders` 共享边缘节点限流桶隐患：仅当平台对端 IP 命中 Cloudflare 官方回源 CIDR 时解包 `cf-connecting-ip`，严防直连伪造头。
  - 移动客户端升至 `v0.2.4`：默认地址切换至 `https://powlshaw.com`，支持老版本覆盖升级自动迁移旧 `vercel.app` 缓存配置与 `www.powlshaw.com` 留内跳转。
- **2026-12-19 · 全站文案打通、阅读抽屉重构与双端客户端精修（`app-v0.2.3`）**
  - 23 组扩展文案全量接入运行时与后台文案图谱；阅读纸色与四案深色网页底色直白重命名并微调深色色差；重构阅读页 `[ ⋯ ]` 抽屉为桌面紧凑浮层与手机双列底抽屉；根治 Android 启动图背景泄漏、补齐 iOS 原生壳容错、升级 SW `v2` 并重构 `/api/app/version` 实时更新检测（含 `releases.atom` 兜底与 `macos-15-intel` / `macos-15` 双节点 iOS 出包）。
- **2026-12-19 · 阅读纸色独立解耦、共读体验重构与 53 表治理加固（`app-v0.2.2`）**
  - 恢复网页底色与阅读纸色独立控制（5 昼 + 5 夜低眩光护眼色板）、精简可锁隐阅读顶栏与单模「划线 / 整章」批注抽屉、升级顶层 `popover="manual"` 划词浮条、新增跨设备共读书签（`reading_bookmarks`）与防剧透检索、引入 `admin_audit_logs` 后台审计日志（全库升至 53 表）、完成第 8 届破晓交换写作补遗与全站安全治理加固，并上线 APP 自动检查更新弹窗。
- **2026-12-18 · 阅读独立纸色体系、文学时钟全库重构与 `app-v0.2.1`**
  - 为作品阅读页、共读室、`/offline` 与原生离线中心上线昼/夜各 5 套独立阅读纸色（独立昼夜持久化并接入预渲染防闪烁脚本）；全库重挖 381 篇公开作品 / 905 条全时段均衡语料并重构三级按时匹配引擎，彻底消除文学时钟跨时段错配。
- **2026-12-18 · 移动客户端 `v0.2.0` 与网络/离线体验重构**
  - 修复真机 Capacitor 原生监听句柄（同步对象 `{ remove }`）导致 `RootLayout` 触发 `global-error.tsx` 死循环及按钮无反馈的 P0 崩溃，为 `NativeAppBridge` 加装独立错误边界。
  - 全面升级 `global-error.tsx` / `error.tsx` 与原生离线中心（`offline.html`）：支持实时连通测速与按钮加载反馈、硬刷新兜底、自定义 HTTPS 镜像地址切换与 Android `MainActivity` 精准错误处理（不再误拦 403/404 业务页）。
  - 新增**双轨离线阅读缓存与离线书架**（`/offline` + 原生 `Directory.Data` 双向镜像）：自动留存近期 30 篇已展卷作品/已解锁共读章 + 阅读工具栏一键「离线保存」钉选，彻底断网冷启动也能在素纸昼夜阅读器中继续阅读。
  - 新增弱网体验三件套：安全静态资源 Service Worker（`/sw.js`，仅缓字体/图片/静态块，零缓存私密与动态页）、顶部 2px 朱砂路由加载进度丝线与非阻塞断网状态横幅。
- **2026-12-18 · 移动客户端首版 `v0.1.0` 与自动化发布管线**
  - 新增 `apps/mobile`（Capacitor 8.7.1 + Android/iOS 工程）、全套昼/夜品牌图标与启动屏自动生成管线、`apps/web` 安全区/PWA Manifest/原生桥接与 `.github/workflows/mobile-release.yml` 云端双端出包流水线。
- **2026-12-17 – 2026-12-18 · 时光机 `/past` 复古档案上线与精修**
  - 新增门廊时光机触发器与 `/past` 2017–2021 复古 WordPress 档案馆、B1 扇形图标、编年跃迁转轮、R1 复古主题与返回遮罩修复。
- **2026-12-17 · V6 现网基线对齐与 `D87–D91` 综合落地**
  - 共读总厅多本并行、EPUB/TXT/MD 流式拆章与章节校对（`D87`）、4 套版式书摘图分享与共读最新批注防剧透展示（`D88`）、收稿/评议开关全局生效（`D89`）、FOLIOS 长篇分章一体化创作（`D90`）、多轮活动合并归档与当期转轮校准（`D91`）。
- **2026-12-14 – 2026-12-15 · 独立提问箱、多级回复、可视化文案图谱与移动端精修**
  - 独立账号级提问箱 `/askbox` 完整落地；解除全站评论/气泡/展厅/评议单层回复限制；上线认领撤销、文学时钟、FOLIOS 个人合集、可视化文案图谱、自定义赛道分类以及 EPUB 跨书覆写防护。

---

## 核心技术架构

- **Web 主应用（`apps/web`）**：Node.js 24 LTS、Next.js 16.4.5+（App Router + `cacheComponents` / `'use cache'` + `proxy.ts` + 每请求 CSP Nonce）、React 19.3+、Tailwind CSS v4（`@theme inline` + `in oklab`）
- **数据与检索（`packages/db`）**：Turso Cloud (`libSQL`) + Drizzle ORM（**53 张表**：45 活跃 + 8 张 `D73` 休眠表，迁移至 `0014_turso_indexes_and_reading_time.sql`；App V2 规划迁移 `0015` 扩展至 63 表）+ FTS5 全文检索与全 6 类文档校验修复脚本
- **网络接入、存储与灾备**：Cloudflare `Full (strict)` 国内免代理直连 → Vercel `sin1` + Cloudflare R2 三私有桶（`staging` / `media` / `backups`）+ 每日 `age` + Ed25519 加密 CAS 灾备与成都只读冷备
- **移动端容器（`apps/mobile`）**：Capacitor 8.7.1 + Android SDK 36（Edge-to-Edge / Predictive Back）+ iOS 15+ Swift Package Manager + 同源国内直连下载 `/api/app/download`（R2 指纹镜像 307）与零库 `/api/ping` 探测 + 双轨离线书架 + 静态资源 Service Worker `v5`（V2 规划演进为本地优先标准原生 SQLite 无加密阅读器 + BYOS 云盘同步）
- **质量门禁**：TypeScript 5.9、ESLint 9（`--max-warnings 0`）、Prettier 3、Vitest 4、Playwright、`verify-tokens-contrast.mjs`（**1,118 项** WCAG 对比度与 Layer 0 静态审计）、`phase0-csp.mjs`、`turso-sql-compatibility.test.ts`

---

## 仓库结构

```text
apps/
  web/          # Next.js 16 主应用（门廊 / 外刊 / 内书阅读 / 时光机 / 公告 / 离线书架 / API / SW v5）
  mobile/       # Capacitor 8.7.1 跨端原生容器（Android / iOS SPM / 离线中心 / 图标启动屏脚本）
packages/
  contracts/    # 共享契约（53 表行类型、DTO、Zod Schema、cacheTag 与文案键白名单）
  db/           # Drizzle Schema（53 表）、libSQL 客户端、迁移（0000–0014）与 FTS5 辅助
docs/
  specs/        # 专项演进规格文档（mobile-app/spec.md、mobile-reader-v2/、time-machine/design.md 等）
  superpowers/  # V6.0+ 现网规格（v6/）与只读历史基线（v5/）
scripts/        # 仓库级校验脚本（db-fk-check.mjs 等）
tests/          # Vitest 单元测试、Turso SQL 兼容、CSP/403 契约测试与红队回归套件
tools/          # 字体/纹理资产管线与历史档案离线迁移工具
```

---

## 常用开发与发布命令

前置要求：Node.js 24 LTS、pnpm 11.19.0。

```bash
# 安装全部工作区依赖
pnpm install

# 启动本地 Web 开发服务器（http://localhost:3000）
pnpm dev

# 全仓双门禁（格式化 + Lint + 类型检查 + Vitest + 53 表 FK 检查 + 生产构建）
pnpm verify && pnpm build

# V6 Layer 0 对比度（1,118 项）与静态红线扫描
node apps/web/scripts/verify-tokens-contrast.mjs

# 同步移动端离线中心与 Capacitor Android/iOS 原生工程
pnpm --filter @powlshaw/mobile sync

# 重新生成 Web/PWA、Android Adaptive 与 iOS 18 昼夜图标及启动屏
pnpm --filter @powlshaw/mobile assets:generate
```

### 移动客户端发版与安装

- 推送 `app-v*` 标签（如 `git tag -a app-v0.2.12 -m "v0.2.12" && git push origin app-v0.2.12`）或在 GitHub Actions 手动运行 `Mobile App Release (Android & iOS)`（`all` 要求双端成功，`android` 或 `ios` 单端重跑仅复用同标签另一端产物计算校验值，iOS 默认 `macos-15-intel` 并带 `macos-15` 自动兜底），将自动在云端编译并发布 Android 正式签名 `.apk`/`.aab`、iOS 未签名 `.ipa` 及 `SHA256SUMS.txt` 至 [GitHub Releases](https://github.com/Tzimtzum414/PowlShaw/releases)。
- **Android**：下载 Release 中的 `*-android-release.apk` 直接安装（国内推荐直接通过 [破晓直连通道](https://powlshaw.com/api/app/download/latest/android)）。
- **iOS**：下载 `*-ios-unsigned.ipa` 通过 AltStore / SideStore / Sideloadly / TrollStore / LiveContainer 侧载安装；普通 iOS 用户也可使用 Safari 访问线上站点后点击「添加到主屏幕」，以独立全屏 PWA 形态使用同款底部导览与离线书架。

---

## 核心规格索引

- 现网工程红线与 `D76–D96` 现网演进基线：[`AGENTS.md`](AGENTS.md)
- 移动阅读器 V2 本地优先架构、无加密离线与全站去剧透规格包（已拍板待施工）：[`docs/specs/mobile-reader-v2/README.md`](docs/specs/mobile-reader-v2/README.md)
- 现网移动端 V1（`v0.1–v0.2.12`）封装、离线阅读与国内直连架构规格：[`docs/specs/mobile-app/spec.md`](docs/specs/mobile-app/spec.md)
- 「时间机器 · 破晓旧站」交互与架构设计方案：[`docs/specs/time-machine/design.md`](docs/specs/time-machine/design.md)
- V6.0+ 全站设计规格总目录：[`docs/superpowers/specs/v6/00-master.md`](docs/superpowers/specs/v6/00-master.md)（`00`–`10` 与 [`CHANGELOG-v6.0.0.md`](docs/superpowers/specs/v6/CHANGELOG-v6.0.0.md)）
- 历史 V5.10.1 基线（只读归档）：[`docs/superpowers/specs/v5/`](docs/superpowers/specs/v5/)
