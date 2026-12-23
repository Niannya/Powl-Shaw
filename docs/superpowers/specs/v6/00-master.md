# 破晓 PowlShaw 网站设计总纲 V6.0+（现网基线 · 2026-12-23）

> **2026-12-23 现网基线与新需求总同步（`powlshaw.com` `v0.2.12+` · 53 表迁移 `0014` · `D76–D96`）**：本总纲已对齐线上站点 `https://powlshaw.com`（Cloudflare `Full (strict)` 国内免代理直连 → Vercel `sin1` Node 24 + Turso Free 53 表 + R2 三私有桶）及 `main@550b061` / `app-v0.2.12` 现网实态，并吸纳四轮移动阅读器 V2 架构对齐会拍板的 **`D92–D96`** 修订（全仓去盲审、全站取消自动章节剧透锁与折遮框、共读书目三态分离与结营补报名、App V2 本地优先无加密无租约离线与直白文案）。以下修订与根目录 `AGENTS.md` 共同构成当前唯一有效基线，旧 V6.0 初版草案中的冲突条款失效。
>
> - **现网架构、视觉与界面实态（`v0.2.6`–`v0.2.12+`）**：
>   1. **扉页（`K1-C`）与顶栏导航**：扉页 `/` 双门为 `Fly Me To The Dawn`（`Newsreader` 480 / `16px` / `224px` → `/home`）与 `共读室`（思源宋体 600 / `16px` / `180px` → `/reading`），菱标居中并随悬停/聚焦转红；外刊顶栏为 `58px` 单层轻透顶栏（`破晓 POWLSHAW EST. 2017` + `正赛 / 活动 / 共读〔当期共读书目动态下拉〕 / 实验室〔桌面 6 项锚点下拉、移动折叠〕 / 评议 / 展厅` + 独立「空房间」「提问箱」；右区为独立无框图标组与月窗圆头像菜单 `D80` 特许）。
>   2. **视觉纸阶、字体与对比度门禁（`L1 / S3-A / N1 / DK2`）**：网页四案日间宣纸微光（`暖白 #F7F6F3/#FEFDFB`、`浅米 #F4F4F2/#FDFDFB`、`冷白 #F2F4F4/#FBFDFD`、`纯白 #F6F6F5/#FFFFFF`）与夜间温润墨砚/纯黑 `DK2`（`暖灰 #161412/#221F1C`、`深灰 #141517/#202125`、`冷灰 #10151A/#1B2229`、`纯黑 #0B0B0C/#1D1D21/#28282E` + `--bg-panel: #242429` + 纯黑遮罩）和阅读页 10 套独立护眼纸色解耦，`verify-tokens-contrast.mjs` 升至 **1,118 项** 0 违规；边注字体 `--font-marginalia` 锁定 **`Zhuque Fangsong`（朱雀仿宋）**，全站阅读正文配备 6 款 SIL OFL 自托管按需分片字体 + 2 款系统字体 + 纯本地 IndexedDB 导入（零上传、零 CSP 弱化），首屏预加载仍严格 `<= 3` 枚；23 组扩展文案全量打通 `/desk/admin/copy`。
>   3. **首页、公告与展厅实态**：首页含 `RC1` 右栏同亮纸面「最近评论」（`min-h-[44px]` 齐边 + 展厅扫线悬浮）与 `B2+B2-H2` 置顶独立首卡公告（含持久置顶 `bulletin-site-changelog` 更新日志）；新增独立居中单栏双区 `/bulletins` 全部公告页与极简双栏 `/desk/admin/bulletins`；展厅 `FOLIOS` 专管个人合集与三阶摘要，`THREADS` 合并统一「清单」，全板块支持原位一键置顶（迁移 `0013`）；提问箱拆分账号昵称与公开笔名双选及两级联动问作品/整场活动；评论、共读气泡、展厅与评议附言均支持多级树形回复（`a801388`）。
>   4. **共读、书摘与阅读时长**：共读双轨进度记忆（迁移 `0013`）与前台阅读时长统计（迁移 `0014` 独立「阅读时长」列 + 5 分钟合批同步读写降 98.67%）；阅读顶栏三档响应式去重与外置隐藏钮（`^`/`v`）、底部双层纤窄刊笺条 `SelectionFloatBar`（`popover="manual"` + `role="toolbar"`）、跨段选区提取与 4 套横排书摘图（素纸刊页/朱砂批笺/墨砚夜读/青瓷清笺，共读 900 字/原创 1500 字，同步实时重绘与 Android 单槽 `MediaStore` 图片剪贴板）。
>   5. **部署、数据库与移动端**：Turso Free 53 表（45 活跃 + 8 张 `D73` 休眠表，迁移 `0000`–`0014`），完成 `0012`/`0014` 热路径索引、Turso 读/写行深度治理与 `tests/turso-sql-compatibility.test.ts` SQL 兼容守卫；新增 `/past` 时光机复古档案、`/offline` 双轨离线书架、`sw.js v5`、`/api/app/download` R2 指纹镜像 307 直连与 Android 系统浏览器交接、`apps/mobile` Capacitor 8.7.1 客户端（现网 `v0.2.12`；下一代本地优先阅读器蓝图见 [`docs/specs/mobile-reader-v2/`](../../../specs/mobile-reader-v2/README.md)）；P1–P7 双 worktree 阶段已退役，统一在 `main` 单主线维护。
> - **D87（共读多本并行、书目自动拆章与章节校对）**：`/reading` 主栏并行展示全部 `active` + `recruiting` 书目，仅 `concluded` 归入「往期共读」；后台支持 `.epub / .txt / .md` 拆章（嵌套目录、HTML5 闭合、TXT/MD 自动分章，拒收 PDF/SVG）并内置章节改名/调序/并入上一章/删章校对面板。
> - **D88（书摘图片分享与书目页最新批注）**：共读室与原创作品/离线/展厅/随笔/时光机全阅读面支持 4 套横排书摘 PNG 导出与复制图片（共读单卡 `<= 900` 字，原创作品与文章 `<= 1500` 字）；`/reading/[slug]` 展示最新同读共享批注/划线。
> - **D89（活动收稿与评议开关全局生效 + 当期投稿按钮）**：`intake_open` 与 `review_open` 在普通前台入口对所有人（含管理员/策划者）统一生效（保留后台代收稿与改删既有评议编务权限）；当期正赛/活动页在 `intakeOpen === true` 时展示「前往投稿」主钮并预选本场活动，同时呈现收稿/评议状态。
> - **D90（FOLIOS 长篇分章一体化创作与发布）**：`/desk/editor` 支持 `multi_chapter` 桌面侧栏与移动折叠栏完整管理章节、保存草稿零死锁、发布原子写入 `works` + `work_chapters` + `toc_json` 与总字数。
> - **D91（多轮常规活动合并归档、轮次×组别×晋级标示与转轮校准）**：常规活动支持新建/追加多轮次及经 `parent_event_id` 归并已有活动（如两轮 `PawlkMon Go`），全部结束后合并进同一往期页面按「轮次 → 组别/赛道」两级标题呈现并以克制印章标明晋级状态/结果签；当期 `CycleWheel` 紧凑顶对齐消除下沉。

<a id="renewal-v2"></a>

## 2026-12-22 – 2026-12-23 全站规则与移动阅读器 V2 拍板修订（`D92–D96`）

> 本节决策覆盖后文及 `01`–`10` 中所有冲突条款（旧盲审、旧自动剧透章节锁/折遮框、旧「不提供整书离线」表述均已废止）。

- **D92 · 全仓彻底取消盲审规则（已上线 `v0.2.10`）**：经现网核实存量盲审数据为 0，保持 `0000`–`0014` 只追加兼容与物理列不变，彻底移除 `is_revealed` 盲审查询拦截、`conflicts.ts` 利益冲突锁、`SHA-256` 邻篇乱序、双步揭面 UI 与匿名评论入口；严守保留 `draft` / `pending_review` / `members_only`、历史 `submitted_sealed` 非公开不可由非作者管理员覆盖、永久不可变 `works.slug`、`claimed_by_user_id IS NOT NULL` 未认领笔名保护、正文手动 `[黑幕]`（`has_heimu_spoiler`）与 `D85` `reviews.reviewer_user_id` 零暴露。
- **D93 · 全站（Web + App）取消自动章节剧透锁与强制折遮框（已拍板 `M10/Q5`，待 `mobile-reader-v2` Track 4 施工）**：统一取消自动章节防剧透锁、目录未读章气泡密度隐藏与长评/批注强制折遮框（同步移除 `dto/reading.ts` 抹正文、`ReadingBookClient` `needsFold` 与长评详情 `<details>` 折遮）；共读新章采用**首读默认清洁纸面**（首帧不预塞他人批注，章末一键「查看本章批注」，支持按书开启「始终显示批注」）；长评保留 `has_spoiler_warning` 为不抹正文的一行直白提示（「作者提示：本文包含关键剧情剧透」）。严守保留边界：`reading_books.status = 'taken_down'` 0 秒版权下架、正文手动 `[黑幕]`、`private_self` 本人可见、`paragraph_index = -1` 整章批注、`public` 书评引文 `<= 1000` 字。
- **D94 · 共读书目三态解耦与已结营补报名（已拍板 `Q4`，待 Track 4 施工）**：分离五类准入谓词（`L/P/E/A`），禁止普通软删混写 `status = 'taken_down'`：① **版权下架（`taken_down`）** 全站 0 秒阻断且 App 联网 `<= 1s` 停读并三阶段清除本地正文/插图/FTS5（仅留本人纯笔记）；② **普通软删（`deleted_at`）** 隐藏公开入口与新报名，但**已报名老成员照常读写互动**；③ **已结营（`concluded`）** 开放新成员补报名并写批注/回复。
- **D95 · 移动阅读器 V2 本地优先、整书无限期无加密离线与 BYOS 云同步（已拍板 `M01–M12` / `Q1–Q3, Q9–Q11`，详规见 `docs/specs/mobile-reader-v2/`）**：Capacitor 8.7.1 锁定；升级为本地主壳 + 同核 `ReaderHostPort`（方案 C 跨源 iframe 优先竞速 / 方案 A′ 保底）+ 补丁版 `foliate-js`（MIT，禁 `allow-scripts`）+ `PowlShawCommunity/2` 单层网页顶栏融合；**全部共读书支持下载整本书 + 无限期离线 + 取消本地内容加密与离线租约**（禁用带 SQLCipher 的 `@capacitor-community/sqlite`，改用标准原生 SQLite 双物理分区 20 表 + FTS5 `secure-delete`）；必保 `EPUB/TXT/MD/CBZ/ZIP/固定版式EPUB`（`<= 512 MiB`），`MOBI/AZW3` 独立门禁，**彻底放弃 PDF**；个人跨设备同步走 Google Drive（`drive.file`）/ OneDrive（`AppFolder`）不可变 `.ndjson` 批次日志段（破晓侧 `$0`，严守 Vercel/Turso/R2 免费额度）。服务端规划迁移 `0015`（`53 → 63` 表 + 修复 `backup/bundle.ts` `WITHOUT ROWID` + `reading_time_days` 多端时长并集）。
- **D96 · App V2 交互文案 100% 直白化（已拍板 `Q6–Q8`，视觉 7 项待续议）**：保留破晓 V6 素纸底色、10 套阅读背景与 `<Icon />`（`1.35px square/miter`）视觉基因，App V2 全部导航与交互文案采用成熟阅读器直白通用命名（`书架 / 共读 / 社区 / 我的`、阅读底栏 `目录 / 搜索 / 排版 / 笔记·批注`，零文艺修饰），4 色×3 样式划线 120 组对比度接入自动化门禁。

> 2026-12-14 D86 独立提问箱生效。[06 的 D86](./06-reviews-askbox.md#askbox) 优先于旧的 D55 次数限制、D70 导航及 03、06 模块的收信、合著和回答规则。

> 2026-12-13 已批准修订。以 [总纲 D76–D85](./00-master.md#renewal) 优先，以下旧条款与修订冲突的部分失效。

<a id="renewal"></a>

## 管理台与站点体验修订

- **D76** 活动与共读。活动五态任意切换，收稿独立于阶段和截止，删除只隐藏活动、评议、活动问答和出处，恢复保留原状态。保留作品自身可见性。共读下架可恢复，软删除另记。写作与评议截止只提醒编务及对应作者或评委、写评人。
- **D77** 新投稿不再盲审、迟交转外场或自动揭面，取消同僚评议折叠。存量盲稿保留 D48、D54 的隔离与利益冲突保护。作者、超管或策划者分别确认逐篇公开正文及揭名，合著成员不得单独替他人揭名。作品永久地址规则不变。
- **D78** 现有 admin 均为不可降级的超级管理员。仅超管授撤 events、reading、content、members、moderation 权限。curator 初始获 events、content。策划者管理全部活动，可跨阶段修订参赛稿正文、排版及写改删评议，保留作者、投票归属与修订记录。增 user_grants，51 表含 43 活跃及原 8 休眠。
- **D79** 本人自由笔名 1–24 字，每篇 1–12 个。撞名不认领他人署名。支持一稿多投和逐场撤回，草稿不产生投稿。
- D79 补充（2026-12-13）：同一活动同一作品至多一条有效投稿，每赛道保留独立条目。撤稿后原条目及原评票仍按原可见范围展示，标记已撤稿，停止新增评票并退出有效统计。首次转投新赛道从零开始；回到投过的赛道恢复该条目及原评票。作品地址不变，删除活动或下架作品仍优先隐藏。
- **D80** 每账号一个 /authors/<主页名>。所有已认领笔名含原隔离笔名关联账号头像及主页，隐藏只改变主页陈列。本人发言实时昵称，笔名保留署名。月窗双环圆头像是圆形头像禁令的特许。匿名和私人内容仍隔离。
- **D81** 代收稿按批处理、逐篇排版，上传者不是作者。批内同名合并，空名每篇独立。按篇认领，不可自批。
- **D82** 当期使用 /powlshaw/current 和 /events/current，含筹备及零稿，按 ?e= 切换。归档归往期。五色东京塔仅当期展示。活动状态相关跳转使用临时重定向。
- **D83** 讨论室更名展厅，/salon/folios 为首栏，NOTES 和 THREADS 上下堆叠。新作默认勾选，历史及代收稿默认不收录。访客缓存 salon:folios，账号展示使用 public-profiles 及 user 标签。
- **D84** 评议采用风羽线轴、曙绛丝线、四态点阵、纯白读本和矢量风羽空态。动效尊重减弱设置。沿用四案素纸、ArictiaButton 和五色区。
- **D85** 勾选本人身份才按账号显示公开评议，历史主动绑定档案保留。临时署名无头像且不反查账号。reviewer_user_id 永不进入 DTO、页面、工作簿或主权归档。

> 状态：终审定稿待实施 ｜ 日期：2026-12-05（V6.0 全面重构：废除防御式审美黑名单，确立「Layer 0 刚性底线 + Layer 1 一纸四案素纸骨相 + Layer 2 分区 4% 印色白名单」三层治理；重塑全局单层顶栏、循环转轮正赛/活动、悬链红丝评议与匿名自由署名写评、素铅银灰白立方空房间、去绿底 `NOTES / THREADS` 讨论室、单栏浮层共读与 `/lab` 实验室静态总厅） ｜ 取代：`../v5/00-master.md`（V5.10.1，保留只读对照）
>
> 本总纲只写**全局约束**：意图、三层治理体系、决策记录（`D01`–`D75`）、设计系统摘要、信息架构、权限/缓存/SEO 矩阵、技术架构、数据模型总览与实施路线。各模块界面、规则、数据表与验收标准写在同目录 `01`–`10` 中（延后不实施的实验室条款单独归档于 `deferred/lab-deferred.md`，V6.1+ 演进路线图归档于 `deferred/v6.1-roadmap.md`）；模块规格与总纲冲突时，以总纲为准。

---

## 0. 文档索引

| 编号 | 文件 | 范围 |
| --- | --- | --- |
| 00 | `00-master.md` | 本文件（总纲、三层白名单治理、`D01`–`D74`、IA、权限/SEO/缓存矩阵、数据总览与路线） |
| 01 | `01-platform.md` | 单仓架构、Vercel + Cloudflare `Full (strict)` 国内直连 + Turso (`libSQL`) + R2 三私有桶、53 表外键矩阵（45 活跃 + 8 张休眠表，迁移 `0010/0011`）、CSP、`proxy.ts` 首字节真 `403`、`/api/ping` 与 `/api/app/download` 国内直连、CJK Bigram 检索、加密灾备与非空库护栏 |
| 02 | `02-design-system.md` | 三层治理落地、四套用户可切换素纸底色 × 夜间温润墨砚、`zone-tokens.ts` 5 色区白名单、`arictia` 动效与控件分级、`Noto Serif SC` 字体栈、中文字号下限与共享组件 |
| 03 | `03-identity-authors.md` | 账号与邀请、13 暴露面隔离马甲、历史笔名认领、个人主页（原书房 · 五签分栏 + 28px 柔和点格子 + 信笺提问箱）、私密抽屉、站内信箱 |
| 04 | `04-works-studio.md` | 作品模型（含 `motif_tag`）、上传入口（原书桌 · 4 套直觉皮肤分组 + 底层 `8+2` 预设）、6 斜杠块、`ws-` 沙盒、单篇阅读与文末四向互文回链 |
| 05 | `05-events.md` | 正赛馆（`/powlshaw`）与活动页（`/events`）：左轴无遮挡 7 阶循环转轮（`10/09` 与 `冬²⁶/夏²⁵`）+ 右侧纯白书页连卷、废除第 10 届起奇幻/科幻硬二分、盲审与常规活动底座（实验特活底座休眠延后见 `deferred/lab-deferred.md`） |
| 06 | `06-reviews-askbox.md` | 独立一级评议系统（`/reviews`）：2D 悬链红丝展卷（`<= 36` 字可选同字体竖排）⇄ 无套框书评读本 + 登录专属原位写评（自由取名零账号绑定、提交前防从众折叠）、双轨 `.xlsx`、提问箱 |
| 07 | `07-reading.md` | 双轨共读：单篇轻气泡 + 共读总厅（`/reading` 主推书目与报名弹窗）+ 单栏浮层阅读室（覆盖式目录/便笺抽屉 + `20px` 无框微红圆滴气泡）+ 双分支防剧透 SQL |
| 08 | `08-salon-lore.md` | 讨论室（`/salon` 清新青瓷纯白双板块 `NOTES` + `THREADS`，不锁体裁表单、单篇自动微匣、`>= 3` 篇自动合订本）与实验室静态总厅（`/lab`，不可点击陈列世界观共创、五类实验特活与 `pawlkmon go`） |
| 09 | `09-home-archive-discovery.md` | 扉页（`/` `EST. 2017` + 隐藏《白鸟过河滩》）、季刊首页（`/home`）、空房间（`/wander` 素铅银灰白立方 + 明信片导出/URL 分享）、取消 `/archive`（并入 `/search` + 全站合订本建书器）、RSS/OG/关于破晓 |
| 10 | `10-legacy-migration.md` | 本地离线历史档案清洗（实测 816 份）、50 份历史评议 `.xlsx`（4,697 条实测分布）结构化、`网站残骸.xml` 回填、无分类赛道与自由署名回填兼容 |

---

## 1. 意图、边界与三层白名单治理

### 1.1 为什么做

1. **十年文学档案馆（EST. 2017）**：将破晓写作组自 2017 年创社以来的第 1–10 届正赛与历年活动稿件，以清透、轻盈、具有当代东亚独立文学季刊骨相的数字出版物形态长期陈列。
2. **低负担活动与评议主场**：承接《破晓旧制》节律（写作 → 评议 → 创作谈），评议既保留「一页纵览全场」的星丝诗意与点阵效率，又通过自由署名卸下评委心理负担；历年活动（含历史实验企划作品）统一在活动页呈现文集本身，筹备中的实验企划收编于 `/lab` 实验室静态陈列。
3. **小共同体客厅与实验白立方**：共读、文末互文、讨论室（`NOTES` / `THREADS`）与空房间（`/wander`），使站点在保持文学定力的同时具备轻快鲜活的熟人温度与实验灵气。

### 1.2 核心目标

- **G1 零视觉冲击的全站贯通**：所有页面共享同一套四案可切换素纸底色，跨路由切换零白平衡跳变与布局抖动（验收：`CLS <= 0.01`）。
- **G2 开放而有节制的表现力**：以「三层白名单策展体系」取代防御式审美禁令，保障单篇装帧（`8+2` 预设 + `ws-` 沙盒）与分区实验能力自由绽放，同时绝不外泄污染全局壳层。
- **G3 可信的数据主权与零泄露隔离**：受邀成员交稿/改稿即时生效、修订可回滚；评议、共读与活动均支持开放格式无损导出；私密稿、盲审期、隔离马甲与共读防剧透锁严格在服务端首字节兜底。

### 1.3 非目标

- 不做开放注册平台、推荐算法信息流或全站个人积分/胜率天梯。
- 不做直播、语音聊天室或在线录音时间轴；创作谈在线下/群语音进行，线上提供提问箱。
- 不提供面向非成员的共读电子书公开分包下载，也不把用户本地导入的原书/原封面上传至破晓服务器或 R2（App V2 对已报名成员开放共读书「下载整本书 + 无限期无加密离线阅读」，并严格服从 `taken_down` 联网即清红线，见 `D95`）。
- 不接入邮件、短信、微信/QQ 业务推送（运维故障告警 Webhook 归 `01` 运维通道）。

### 1.4 三层白名单策展治理体系（取代 V5 §1.4 全部审美反目标黑名单，D68）

V6 彻底废除 V5（`00` §1.4、`02` §1.1 及各篇）将审美偏好写死为全站禁令的防御式黑名单（包括但不限于：全站 `0px` 直角死律、列表零简介/零辅助色禁令、扉页禁音乐、固定 `3+9` 与 `92px` 双层厚报头硬锁、共读固定三栏、评议唯一宽表、特区禁纸纹/动效等），重构为权责清晰的**三层治理**：

| 层级 | 性质 | 核心内容与边界 |
| --- | --- | --- |
| **Layer 0 · 刚性底线** | **强制（零豁免，CI/红队阻断）** | 1. **永久地址与隐私边界（`D92` 去盲审更新）**：全仓已取消盲审规则；严守首次发布后 `works.slug` 不可变、媒体文件名纯随机 `<randomUuid>.<ext>`、`draft`/`pending_review`/`members_only` 与历史 `submitted_sealed` 非公开不可被非作者管理员覆盖、未认领笔名保护、`D85` `reviews.reviewer_user_id` 零暴露及 `D80` 隔离隐私。<br>2. **缓存零串号与首字节真 `403`**：Next.js 16.4 `'use cache'` 零登录态污染；凡有效 `ps_session` 响应强制 `private, no-store` + `Vary: Cookie`；所有 Server Actions 与写 Route Handlers 必须直调 `getSession()` 验库；无权页面由 `src/proxy.ts` 首字节重写返真 `403`。<br>3. **共读版权下架与三态边界（`D93–D95` 更新）**：`reading_books.status = 'taken_down'` 0 秒全通道阻断（App 联网 `<= 1s` 停读并三阶段清本机正文缓存）；全站取消自动章节剧透锁与强制折遮框（保留正文手动 `[黑幕]`、`private_self` 本人可见与 `public` 书评引文 `<= 1000` 字）；普通软删与下架解耦，已结营开放补报名。<br>4. **社区伦理与数据完整性**：D22 单档下架（转 `members_only`）全链路原子收拢；D09 通过票不自动判定入围；无个人积分/均分/胜率天梯；评议附言、文末评论、共读气泡与展厅回复支持多级树形回应（`a801388`）；禁止纯隐形/控制/Bidi 覆写字符绕过署名校验，客户端草稿与受限离线条目按 `opaqueAccountScope` 强隔离。<br>5. **可读性与色彩无障碍**：WCAG 2.1 正文 `>= 4.5:1`、大字与交互非文本控件边界/状态图形 `>= 3.0:1`（夜间第三阶窑红 `#9E3E37` 仅限静态纯装饰细框与未激活背景丝线，状态图形统一取 `#CC6258`；全站 **1,118 项** 对比度审计 0 违规）；`<= 13px` 的含中文辅助控制标签一律强制 `>= 12px` + `--font-ui 500`；全站 `color-mix()` 锁死 `in oklab` 防低彩度偏色。<br>6. **触控、降级与布局稳定**：移动端/`pointer: coarse` 交互热区 `>= 44×44px`（桌面弹层内紧凑项 `>= 24×24px`）；`prefers-reduced-motion: reduce` 动效清零；跨路由与异步岛 `CLS <= 0.01`；严禁 SaaS 大红实心 CTA、彩色圆头像（`D80` 月窗双环头像特许除外）、Emoji 图标与杂乱多色贴纸破坏整体克制感。 |
| **Layer 1 · 默认素纸骨相** | **默认值（未覆盖即自动生效）** | 全站共享四套用户可自由切换的网页素纸底色（日间 `L1/S3-A`：`暖白 #F7F6F3/#FEFDFB`、`浅米 #F4F4F2/#FDFDFB`、`冷白 #F2F4F4/#FBFDFD`、`纯白 #F6F6F5/#FFFFFF`；夜间 `N1/DK2`：`暖灰 #161412/#221F1C`、`深灰 #141517/#202125`、`冷灰 #10151A/#1B2229`、`纯黑 #0B0B0C/#1D1D21/#28282E`，首次访问昼夜默认跟随 `prefers-color-scheme`），并与阅读页 10 套独立护眼纸色解耦；主站 4% 朱砂 / 夜间草案三阶窑红（`#F09F95 / #CC6258 / #9E3E37`）；正宗 `Noto Serif SC / 源流明体 / 朱雀仿宋（边注）/ Newsreader / JetBrains Mono`（+ 全站 6 开源/2 系统/本地导入阅读字体，禁 `font-weight: 800`）；`arictia` 十字外延 `6px` 收拢线框主按钮（门廊 `/` 双门保留 `GateFrameButton` `K1-C`）与 12 芒双环星日/弦月切换；单层 `58px` 轻透顶栏与纯净排印列表。 |
| **Layer 2 · 分区白名单实验舱** | **登记即合法解锁（`zone-tokens.ts`）** | 仅限登记于 `apps/web/src/config/zone-tokens.ts` 的 **5 个印色分区**在不突破 Layer 0 且保持全站同底零色温跳变的前提下，合法解锁专属 4% 分区印色与受控组件表现力：`core`（默认主站，覆盖 `/home`、`/powlshaw*`、`/events*`、`/reviews*`、`/reading*`、`/lab`、`/bulletins`、`/authors*`、`/search`、`/about`、`/desk*`、`/inbox`、`/askbox*`，并在对应路由显式许可**循环转轮 `CycleWheel`**、**2D 悬链红丝 `SilkLayer`** 与 **`20px` 微红圆滴气泡**三项 Layer 2 组件）、`prologue`（`/` 全屏纯净态与隐藏音轨）、`salon`（`/salon*` 清新青瓷纯白 `FOLIOS/NOTES/THREADS`）、`wander`（`/wander` 素铅银灰白立方画布）、`works`（`/works/[slug]*` 单篇装帧与 `ws-` 沙盒）。 |

---

## 2. 决策记录（`D01`–`D75`）

### 2.1 继承与保留的工程/业务基线（`D01`–`D28`、`D46`–`D56`）

V5.10.1 中全部工程、架构、安全、权限、检索、上传、盲审、迁移与业务核心决策 **100% 继承**：
- **`D01`–`D07`、`D09`–`D18`、`D21`–`D22`、`D24`–`D28`、`D46`–`D56`**：生产唯一栈（Vercel Node 24 LTS + Turso `libSQL` + R2 三私有桶 + 成都只读冷备）、全站默认 `noindex`（D05）、共读版权与防剧透（D07）、通过票不自动判定（D09）、站内信箱与个人 RSS（D10）、`--ws-*` 作品色彩契约（D11）、气泡仅登录可见（D12）、交稿即发与快照回滚（D15）、本地离线迁移（D16/D18/D24）、无 WebSocket（D17）、两步合订本 PDF（D21）、D22 单档下架转 `members_only`（D22）、Next.js 16.4.5+ / React 19.3+ `proxy.ts` 首字节真 `403`（D26）、双层防 DoS 限流（D27）、伴生表 + 保序 CJK Bigram（D28）、R2 三桶与 `upload_jobs`（D46）、`ws-` 无感沙盒与乐观锁（D47）、13 暴露面显式身份绑定（D48）、双轨 `.xlsx` 与软删治理（D49）、合订本竖排归一化（D50）、`media_assets` O(1) 鉴权与禁 SVG（D51）、会话降级与全密文分权灾备（D52）、330s 租约 + 流式 EPUB + `work_chapters`/`work_drafts`（D53）、赛事盲审防侧信道（D54，阵营赞成票部分随 D73 延后）、全站分布式限流与提问箱 Shadowban（D55）、OG 兜底与确定性迁移回滚护栏（D56）。
- **局部升级与延后的旧决策**：
  - `D08 / D19 / D34`：开源 OFL 字体栈与 `PS-CJK-Punct` 标点归位保留，同时在字体族名首位显式纳入 `"Noto Serif SC"` 避免本机/桌面回退点阵宋体，禁用 `font-weight: 800`，且禁止 `--font-mono` 用于中文小字标签。
  - `D20`：解除门廊扉页隐藏音轨禁令（角落纯图样静默开关《白鸟过河滩》，默认静音、切页即停；`01` CSP 放行 `media-src 'self' https://<r2-media-endpoint>`）。
  - `D23 / D30`：依 **`D73`**，世界观共创、危机合约、交换写作、接龙写作、文学地图、双阵营 Tag BP 对决与 `pawlkmon go` 全部纳入 `/lab`（更名「**实验室**」）仅作不可点击静态占位陈列，全栈取消 V6.0 实现并单独提取至 `deferred/lab-deferred.md`（相关 8 张数据表休眠保留于 Schema 中）；V6 确定的**四大创新能力全部列入 V6.0 首期必建（见 D71）**。
  - `D31–D45、D57–D67`：全部视觉/版式旧决策已按「三层治理」完成处置——安全/无障碍/对比度/热区/防溢出规则升入 Layer 0；和纸/双层厚报头/固定 `3+9`/固定三栏/外刊禁图标/全站 `0px` 等硬禁令废除，由下述 **`D68`–`D74`** 取代（完整逐条映射见附录 C）。

### 2.2 V6.0 核心新增与重构决策（`D68`–`D75`）

| # | 决策 | 来源 |
| --- | --- | --- |
| **D68** | **三层白名单策展治理 + 一纸四案可切换素纸 + 4% 分区印色 + `arictia` 控件体系（门廊保留 `GateFrameButton`）**：① 废除 V5 审美黑名单，确立 Layer 0（刚性底线）/ Layer 1（默认素纸骨相）/ Layer 2（`zone-tokens.ts` 5 色区白名单 + `core` 内 3 项组件许可）；② 全站共享同一套**四案可切换极淡素纸底色**（默认「宣白月晕 `#F9F8F5`」、兼备「冷素瓷白 `#F6F6F4`」「破晓玉白 `#F4F6F6`」「极白画廊 `#FAFAFA`」，各自配对夜间温润墨砚双阶，首次昼夜默认跟随 `prefers-color-scheme`，存 `localStorage` + 防闪烁脚本，切页零色温冲击），核心内容栏抬升至纯白书页 `#FFFFFF`（夜 `#1A1918`/`#1C1A18`）做白阶浮沉引导；③ 仅以 **4% 关键印色**区分分区气质：主站/正赛/活动/评议/共读/实验室用**朱砂 / 夜间草案三阶窑红（`#F09F95` 文本 / `#CC6258` 展示与状态图形 / `#9E3E37` 静态纯装饰丝框）**，讨论室用**清新青瓷绿（`#2B665B / #82C2B5`）**，空房间用**素铅银灰（`#4F545C / #AEB6C2`）**；④ 确立站内高仪式主操作 **`arictia.github.io` `.button1` 十字外延 `6px` 线框动效**（`14px` 衬线 `500`，`0.55–0.6s cubic-bezier(0.22, 1, 0.36, 1)` 收拢 + 4%/8% 纸晕 + `:focus-visible` `2px` 外焦点环，`pointer: coarse` `>= 44px`）与 **12 芒双环星日/弦月昼夜/素纸切换按钮**；**门廊 `/` 双门继续保留方案 B `GateFrameButton`（`1px` 错位 `6px × 5px` 双框 `220ms` 收拢对齐 + 前导 `❖` 旋转 `45°` 变色）**；严守单屏唯一分区主色、禁用实心大红按钮与彩色 Emoji。 | V6 10 轮终审 + D74 |
| **D69** | **创社年份、社团名与去科幻/奇幻硬分类纠偏**：全站创社年份统一锁定为 **`2017`**（扉页 `POWLSHAW · EST. 2017`）；取消全站总篇数与总字数统计；社团名称统一为**「破晓写作组」**；自第 10 届起取消正赛「科幻 / 奇幻」硬二分约束（`event_tracks.track_variant` 保留旧四项兼容第 1–9 届档案，新增 `'literary'` 作新届无分类主赛道）；首页「近期新作」行标（H-06）改用**作者自拟风物轻签**（`works.motif_tag`，无固定枚举，淡墨贴于行尾），文学时钟宽屏保持 100% 纯净留白。 | V6 访谈对齐 |
| **D70** | **全局单层顶栏、取消 `/archive`、保留 `/powlshaw` 与 `/wander` 及 `/lab` 实验室总厅**：① 外刊顶栏合并减负为 **`58px` 单层吸顶轻透顶栏**（废除 `28px+64px=92px` 双层厚报头）：左侧 `破晓 EST. 2017` + 六大主频道（`正赛` / `活动` / `共读` / **`实验室`**〔无下拉直达 `/lab`〕/ `评议` / `讨论室`，有子项者悬停展开竖排子栏）+ 独立入口 **`空房间`（`/wander`）**；右侧固定秩序 `检索 · 消息 · arictia 昼夜/素纸钮（点击展开昼夜与 4 枚素纸浮层，每项 >= 24×24px）· 个人ID▾`（`个人ID▾` 超 8 字单行省略，以 `useSyncExternalStore` 读 `ps_logged_in=1` 实现零访客请求，下拉含个人主页、上传作品、私密抽屉、账号管理、退出；`< 1024px` 进纯净纸面抽屉）；页脚仅留「关于破晓」（不占顶栏）与 `[ 返扉页 ]`；② **取消 `/archive`**：AO3 包含/排除高级筛选与盲审反推 `NOT EXISTS (... AND wa.is_revealed = 1)` 完整并入 `/search`；③ **保留 `/powlshaw` 与 `/wander`**，新增独立一级 **`/reviews`**、**`/search`**、**`/lab`**（原 `/lore*` 统一 `308` 跳转 `/lab`）；④ SEO 严格维持 D05 五大公开 `index, follow` 索引面（`/`、`/home`、`/about`、`/powlshaw`、`/events` 及显式开启的公开作品/主页），其余路由默认 `noindex`。 | V6 终审 + D73/D74 |
| **D71** | **核心页面体验革新与四大 V6.0 首期必建创新**：① **正赛与活动**：桌面 `>= 1024px` 左轴吸顶无遮挡 7 阶「首尾相连循环转轮」（硬锁竖排，首尾接缝附细虚线标；`< 1024px` 独立横向可滚动选届条）+ 右侧抬升纯白书页一镜到底连续文集；② **评议（`/reviews`）**：双模态（2D 悬链渐隐红丝展卷〔`<= 36` 字短评允许偶发同字体竖排且可一键关闭，重评阈值 `>= 240` 字或前 25%，`< 1024px` 默认进入书评读本〕⇄ 无套框书评读本 + 登录可见原位宽素笺写评，评委**任意填临时署名零账号绑定**、截稿前提交前默认折叠同僚评议）；③ **空房间（`/wander`）**：素铅银灰白立方纯文字二维自由拼贴、房内零出处/底部放置匣跳原文、四轴正交基础积木（底材 × 字阶 × 墨色深浅 × 横竖/旋转/钉住/红丝，移除旧 `wander.etching_pool` 铜版小图池）；④ **讨论室（`/salon`）**：纯白零绿底铺色双板块，仅用大写英文 **`NOTES`**（`/salon/notes`，`1px dashed` 青瓷顶眉 + 左侧时间细丝 `◇` + 霞鹜文楷轻动态）与 **`THREADS`**（`/salon/threads`，`2px solid` 青瓷顶梁 + 编目 + `#01/#02` 锚号/划词引用/只看楼主），不锁体裁表单；⑤ **共读（`/reading`）**：主推书目 + 报名 `<dialog>` + 默认纯单栏黄金书页 + 覆盖式目录/便笺抽屉 + `20px` 无框半透微红圆滴段末气泡；⑥ **个人主页（`/authors/[slug]`）**：原书房改名，`28px` 柔和纸墨/微红活字点格子（透明外扩 `>= 44×44px` 触控区）+ `12×12` 单色 SVG 锁符私密抽屉 + `max-w-[560px]` 信笺版心提问箱；⑦ **四大创新全部列入 V6.0 首期必建（不分一二期）**：全站建书器挂载（含 `THREADS` 引用 `>= 3` 篇站内作品一键成书）、空房间和纸明信片 PNG 导出与无库 URL Hash 分享、作品文末四向静默互文回链、上传页 `8+2` 装帧预设表层 4 套直觉推荐皮肤分组。 | V6 终审 + D74 |
| **D72** | **V6 数据库增量字段与空状态硬门禁**：在既有 50 张表架构上精准追加 V6 字段（不拆散核心骨架）：`works.motif_tag`（作者自拟风物轻签）、`reviews.judge_display_name` + `reviews.reviewer_user_id`（`judge_id` 转为可空兼容自由署名与历史数据）、`event_tracks.track_variant` 增 `'literary'`、`salon_posts.channel`（`'notes' \| 'threads'`）+ `salon_posts.referenced_work_ids_json`、`bulletins.detail_markdown` / `detail_html`（首页公告手风琴）；同时按 `refactoring-ui §8.4` 要求，所有 V6 新增页面与分区必须定义零数据排印空状态并在空态隐藏无效筛选条。 | V6 审计与终审 |
| **D73** | **实验室（`/lab`）全栈取消实现、仅保留静态占位总厅与休眠表**：①「文学实验室」更名为**「实验室」**；世界观共创降为与其余实验企划平级的子栏目，全站只建 `/lab` 一个静态总厅页，以**不可点击**的纯排印编目陈列 7 项企划（`世界观共创 / 危机合约 / 交换写作 / 接龙写作 / 文学地图 / BP 对决 · 待上线`、`pawlkmon go · 策划中`），不建 `/lab/lore*` 等任何子页，旧 `/lore*` 统一 `308` 跳转 `/lab`；② 全栈取消世界观四态/灰测预告页 `/_lore-teaser`/`/api/media/lore`/双链乐观锁，以及危机合约算分器、Web Worker 探针、双阵营 Tag BP 对决、对战组投票、线上关键词翻牌抽词与 `10` P6a 规则表迁移，被取消内容完整归档于 `deferred/lab-deferred.md`；③ 历史实验活动作品在 `/events` 按普通活动文集同构展示（规则写于活动导语文字，取消单篇结构化规则凭证卡）；④ 底层 8 张实验室/特活数据表（`lore_*` 4 表 + `event_participations` / `rule_snapshots` / `event_match_groups` / `event_match_votes` 4 表）在 Schema 中**休眠保留**（V6.0 零读写入口），确保将来激活零迁移。 | V6 前端审阅拍板 |
| **D74** | **前端工程审阅、壳层归属与响应式/可访问性精修收口**：① **壳层归属**：`(book)` 内书沉浸层严格仅留 `/works/*` 与 `/reading/[slug]/[chapter]`；`/authors/[slug]`、`/inbox`、`/desk/*` 归 `(editorial)` 外刊 `58px` 顶栏（`/desk/editor*` 以子布局隐藏全局顶栏防双栏叠高）；② **色区与断点**：`zone-tokens.ts` 统一为 5 色区（`core / prologue / salon / wander / works`），Tailwind `@theme` 显式锁定 `640 / 1024 / 1280` 断点并清除全套规格中的 `768px`；`--measure-book` 修正为 `min(100%, clamp(32em, 40em, 720px))` 防窄屏溢出；③ **门廊与顶栏**：门廊短句改用 `SSR pool[0] + 首帧前同步内联脚本随机替换`（废除未核实的 `use(browser())`，零首帧空白）；4 枚素纸点收进昼夜钮浮层（每项 `>= 24×24px`），检索快捷键按平台显示 `⌘K` / `Ctrl K`；④ **组件补完**：补齐 `CycleWheel` 吸顶/接缝标/`EditionStrip` 窄屏条/键盘语义、`/reviews` 总览页与摘句句末截断及 `< 1024px` 默认读本、`/wander` 窄屏等比明信片画布 + 底抽屉 + `+ 落字` 按钮 + `<= 2000` 字符引用式 Hash + `document.fonts.ready` 竖排逐字导出 + 键盘微移、`<Icon />` 强制封装 `lucide-react` 方头细线、内书眉栏 `sticky + transform` 上收与动态 `--shell-visible-h`。 | V6 前端审阅拍板 |
| **D75** | **跨站审阅零迁移体验深化、防错纯算法与三大高危组件样张先行**：① **样张先行与渲染/无障碍五重护栏**：P1-UI `specimen` 定调页先行打样并四视口验收 `CycleWheel`+`EditionStrip`、`SilkLayer` 纯文档流 `<svg>`（一次性批量缓存相对 `offsetTop/Left` + `ResizeObserver` `120ms` 防抖重算，废除会在 Safari 超 `16.77MP` 白屏的全高 `2x` `<canvas>` 双层与滚动监听同步回流）与空房间 Canvas 2D 竖排 CJK 标点渲染器（`packages/contracts` 沉淀纯函数与单测）；`verify-tokens-contrast.mjs` 增设夜间 `#9E3E37` 禁作交互边框/激活图形、拦截 `/\b(?:max-)?md:/` 失效断点前缀，以及全部半透明派生色在 4×2 素纸上的 `culori` alpha 合成对比度校验；首页→正赛 `10` 支持桌面 `>= 1024px` 条件 `<ViewTransition>`（两端严禁嵌于挂起 `<Suspense>` 内，共享数字设 `width: fit-content` 并在过渡结束显式路由无障碍焦点，样张不达标即降级）；合订本前端导出限流拉图并发 `<= 3`（`BINDERY_IMAGE_FETCH_CONCURRENCY`）并即时释存防移动端 WebKit OOM；② **单篇与个人主页**：点格子轻卡复用 `work_marks.short_memo`（80 字轻引导）与 `tags_json`（1–2 氛围词）；单篇增补 `<del>` 删除线 + `<ins>` 底划线形色双编码修订 Diff、**作者显式勾选 `shareCustomCssSource`（默认关闭防隔离马甲注释掉马）且已揭面公开**时开放只读「查看装帧源码」抽屉（支持提取首段 `/* 装帧手记 */`），以及文末「卷内前后邻篇（盲审期严格按 `SHA256(event_id + work_id)` 确定性乱序）+ ✜ 随机串门」；③ **活动、评议、共读与讨论室**：活动/正赛卷尾复用 `capabilities_config_json.talkSummaryThreadId` 零改表增补「本届创作谈纪要 ↗」关联位闭环《破晓旧制》；评议维持未评前软折叠边界（保留展卷红丝实时生长感），增可折叠非强制灵感词与读本高频引述段落聚合；讨论室与评议新增桌面单例轻悬停作品片段预览（`GET /api/works/[slug]/preview`，`@supports` 锚点定位渐进增强 + `aria-describedby` 禁悬停抢焦点，脱敏且非递归）；共读以零迁移哨兵 `paragraph_index = -1` 增补「整章总批」及进度矩阵「向前顺推（带防剧透确认）」；讨论室 `NOTES` 支持行内 `@作品名` 微卡与已揭面公开原创书摘一键流转，`THREADS` 文末复用 `referenced_work_ids_json` 自动呈现「本帖提及篇目」书目索引；④ **门廊与空房间**：门廊隐藏音轨锁默认音量 `0.25–0.3` + `800ms` 渐入淡出；空房间收束为纯文字白立方，同步写明满 `24` 块温和提示、桌面选中块边角拖拽直接旋转微柄、按 `sourceKind`（`全站 / 作品 / 评议`）过滤抽取、桌面空白框选多移与开放 `.canvas`（JSON Canvas v1.0）导出（彻底拒绝引入空房间白噪音与铜版小图）；⑤ **远期分流**：其余跨界提案与实验室四梯队溯源升级蓝图统一归档于 `deferred/v6.1-roadmap.md`（非 V6.0 实施范围，严守 `D73`）。 | V6 跨站对标与二审复核拍板 |

---

## 3. 设计系统摘要（详规见 `02-design-system.md`，现网 `v0.2.12+` 实态）

- **一纸贯通四案网页素纸 × 阅读页 10 套独立护眼纸色（`L1/S3-A` 日间 + `N1/DK2` 夜间，1,118 项对比度审计 0 违规）**：
  - **暖白（默认 `washi`）**：昼页底 `#F7F6F3` → 书页 `#FEFDFB` ｜ 暖灰夜页底 `#161412` → 书页 `#221F1C`
  - **浅米（`porcelain`）**：昼页底 `#F4F4F2` → 书页 `#FDFDFB` ｜ 深灰夜页底 `#141517` → 书页 `#202125`
  - **冷白（`dawn`）**：昼页底 `#F2F4F4` → 书页 `#FBFDFD` ｜ 冷灰夜页底 `#10151A` → 书页 `#1B2229`
  - **纯白（`gallery`）**：昼页底 `#F6F6F5` → 书页 `#FFFFFF` ｜ 纯黑 `DK2` 夜页底 `#0B0B0C` → 书页 `#1D1D21` → 微阶 `#28282E`（独立面板 `#242429`、侧栏 `#16161A`、纯黑弹窗遮罩 `68%`）
  - **阅读页独立纸色（`[data-reading-surface="true"]`）**：浅色 5 案（`#FFFFFF / #FAF5EA / #EFF6F1 / #F1F2F3 / #F5EEE0`）× 深色 5 案（`#1C1A18 / #221E19 / #1A211E / #1D2024 / #151514 obsidian`），昼夜独立持久化。
- **4% 分区印色约束（`zone-tokens.ts` 5 色区）**：
  - 主站 / 正赛 / 活动 / 评议 / 共读 / 实验室 / 公告（`core` & `prologue`）：**朱砂（昼 `#B2342C / #9E2A22`）** / **草案三阶窑红（夜 `#F09F95` 文本 / `#CC6258` 展示与状态图形 / `#9E3E37` 静态纯装饰丝框）**
  - 展厅（`salon` · `/salon*`）：**清新青瓷绿（昼 `#2B665B` / 夜 `#82C2B5`）**，凡引用破晓站内作品一律亮起朱砂细竖线
  - 空房间（`wander` · `/wander`）：**素铅银灰（昼 `#4F545C` / 夜 `#AEB6C2`）**，钉住与牵丝保留一缕朱砂红丝
- **字体栈与字号纪律**：
  - 正文/展示衬线栈首位显式包含 `"Noto Serif SC"`，边注 `--font-marginalia` 锁定 **`Zhuque Fangsong`（朱雀仿宋）**；全站正文配备 6 款 SIL OFL 自托管按需分片阅读字体（思源宋体/源流明体/朱雀仿宋/霞鹜文楷 Lite/思源黑体/资源圆体 CN）+ 2 款系统字体 + 纯本地 IndexedDB 导入（≤ 30 MB、最多 5 款），首屏 `<link rel="preload">` 仍锁定 `<= 3` 枚，**严禁 `font-weight: 800`**。
  - `--font-mono` **仅用于纯数字、拉丁代码与日期编号**；`<= 13px` 的含中文辅助控制标签统一采用 **`>= 12px` `--font-ui` (`font-weight: 500`)**。
- **控件与动效语言**：站内高仪式感主操作采用 `arictia` 十字外延 `6px` 线框，门廊 `/` 双门采用 `GateFrameButton`（`K1-C`：`Fly Me To The Dawn` + `共读室`，菱标居中对齐且悬停/聚焦联动变红），昼夜/素纸按钮复刻 12 芒双环星日/弦月 SVG；保留仪式动效与 `prefers-reduced-motion: reduce` 清零。

---

## 4. 信息架构与路由矩阵

### 4.1 全站路由表（V6.0）

| # | 路由 | 布局组 / 层 | 说明 | 规格 |
| --- | --- | --- | --- | --- |
| 0 | `/` | `(prologue)` 门廊 | 全屏纯净态扉页：飞鸟 + 霞鹜文楷 12 句双墨阶库 + `GateFrameButton` 双门（`❖` 旋转 `45°`）+ `EST. 2017` + 角落隐藏《白鸟过河滩》 | 09 |
| 1 | `/home` | `(editorial)` 外刊 | 本期排印封面式季刊首页（关键词、纯净留白文学时钟、近期新作自拟风物轻签、历年破晓、手风琴公告） | 09 |
| 2 | `/powlshaw`、`/powlshaw/current`、`/powlshaw/[edition]` | `(editorial)` 外刊 | 正赛馆（当期按 `?e=` 切轮次、收稿开启展示「前往投稿」；往期 7 阶循环转轮 + 纯白连卷 + 轮次/组别/晋级标示） | 05 |
| 3 | `/events`、`/events/current`、`/events/[slug]` | `(editorial)` 外刊 | 活动页（当期按 `?e=` 切换、紧凑顶对齐转轮 + 投稿按钮；往期支持多轮系列合并归档并区分轮次/组别/晋级） | 05 |
| 4 | `/reviews`、`/reviews/[eventSlug]` | `(editorial)` 外刊 | 独立一级评议系统（风羽线轴 ⇄ 书评读本 + 登录且 `reviewOpen` 时原位自由署名写评 + 四态点阵 + `.xlsx` 互导；`/events/[slug]/reviews` 308 跳转） | 06 |
| 5 | `/reading`、`/reading/[slug]` | `(editorial)` 外刊 | 共读室（主栏并列展示全部进行中/报名中书目、往期仅含结营书目；书目页含私有进度矩阵、防剧透最新批注/划线与长篇书评） | 07 |
| 6 | `/reading/[slug]/[chapter]` | `(book)` 内书 | 共读浮层阅读室（单栏黄金书页 + 覆盖式目录/便笺抽屉 + `20px` 圆滴气泡 + 4 版式微信读书风格书摘图分享） | 07 |
| 7 | `/salon`、`/salon/folios*`、`/salon/notes`、`/salon/threads*` | `(editorial)` 外刊 | 展厅门廊与三子频道（`FOLIOS` 首栏含个人合集与作品流，`NOTES` 轻动态与 `THREADS` 长谈/书单纵向堆叠，多级回复） | 08 |
| 8 | `/lab` | `(editorial)` 外刊 | 实验室静态总厅（顶栏提供 6 项锚点下拉，页内陈列不可点击静态编目，无子页；旧 `/lore*` `308` 跳转 `/lab`） | 08 |
| 9 | `/wander`、`/askbox*` | `(editorial)` 外刊 | 空房间（素铅银灰白立方拼贴与明信片 PNG / `.canvas` / `#room=` 分享）与独立提问箱（`/askbox`、`/askbox/u/[profileSlug]`、`/askbox/q/[ref]`，`D86`） | 09 / 06 |
| 10 | `/search` | `(editorial)` 外刊 | 全站检索与高级筛选中心（原 `/archive` 废除并 308 迁入，承接 AO3 包含/排除筛选、盲审防反推 SQL 与建书篮入口） | 09 / 01 |
| 11 | `/works/[slug]`、`/works/[slug]/[chapterSlug]` | `(book)` 内书 | 单篇/分章作品阅读页（`8+2` 装帧预设、`ws-` 沙盒、内书沉浸眉栏、文末四向静默互文回链） | 04 |
| 12 | `/authors/[slug]` | `(editorial)` 外刊 | 个人主页（原个人书房：五签分栏、28px 柔和点格子阅读墙、信笺提问箱、按需鉴权私密抽屉） | 03 |
| 13 | `/desk/...`（含 `/desk/editor*`、`/desk/drawer`、`/desk/admin`） | `(editorial)` 外刊 | 上传作品入口（`/desk/editor*` 子布局隐藏全局顶栏，4 套推荐皮肤分组 + 底层 `8+2` 预设）、私密抽屉、历史笔名认领与编务/管理后台 | 03/04/05/07 |
| 14 | `/inbox` | `(editorial)` 外刊 | 站内信箱与个人/单笔名隔离通知 RSS | 03 |
| 15 | `/about` | `(editorial)` 外刊 | 关于破晓（页脚入口，不占顶栏）：站点导览与《破晓旧制》 | 09 |
| 16 | `/bindery/print` | 纯打印层 | 合订本纯净打印画布（原 `/archive/print` 迁入，剥离壳层供 `Paged.js` A5 另存 PDF + `pdf-lib` A4 骑马钉） | 09 |
| 17 | `/past`、`/past/**` | `(legacy-past)` 时光机 | 2017–2021 只读复古 WordPress 档案与 B1 编年跃迁视图（无参索引缓存防高基数放大、原位向左浮展零抖动与安全区适配） | 09 |
| 18 | `/bulletins` | `(editorial)` 外刊 | 居中纯单栏独立全部公告页（`BL1`：常驻「站务公告」与「更新日志」双区，含版本号时间轴差分与置顶同阶高亮） | 09 |
| 19 | `/offline`、`/offline-shell.html` | `(editorial)` / 静态离线壳 | 双轨离线阅读书架（按 `opaqueAccountScope` 强隔离受限条目）与 PWA 断网静态回退壳（零内联脚本，SW `v5` 原子预缓存） | `mobile-app` / `mobile-reader-v2` |

### 4.2 全局单层顶栏与移动纸面抽屉（D70、D74）

- **门廊层 `app/(prologue)`（`/`）**：全程隐藏全局顶栏与页脚奥付，仅右上角留 `arictia` 星日/弦月昼夜/素纸切换钮（点击展开昼夜与 4 枚素纸切换面板），左下/右下角落置极浅羽毛隐藏音轨开关。
- **外刊层 `app/(editorial)`**：统一采用 **`58px` 单层半透明吸顶顶栏**（零双层厚报头，桌面 `>= 1024px` 完整展开；`/desk/editor*` 通过嵌套子 `layout` 隐藏该顶栏仅留编辑器专属工具栏）：
  - 左区：`破晓`（源流明体，点击回 `/home`）+ 微标 `EST. 2017`；
  - 中左区：六大一级频道（`正赛` / `活动` / `共读` / **`实验室`**〔无下拉直达 `/lab`〕/ `评议` / `讨论室`，有子项者悬停/聚焦展开极简纯白纸笺竖排下拉，触屏配独立 `44×44px` 展开按钮）+ 细竖线 + 独立入口 **`空房间`**（`/wander`，素铅银灰色，不塞进任何下拉）；
  - 右区（固定秩序）：`检索`（同时监听 `⌘K` / `Ctrl+K`，按平台自适应提示 `⌘K` 或 `Ctrl K`，点击直达弹层/`/search`）· `消息 N`（仅登录渲染，无未读不显数字，禁红点）· **`arictia` 星日/弦月昼夜与素纸钮**（点击展开纯白纸笺 Popover：昼/夜切换 + 4 套素纸选项，每项热区 `>= 24×24px`）· **`个人ID▾`**（`max-w-[8em]` 超 8 字自动单行省略；经 `useSyncExternalStore` 读 `ps_logged_in=1` 实现零匿名请求；未登录显示 `登录`，已登录展开 `个人主页 / 上传作品 / 私密抽屉 / 账号与马甲管理 / 退出登录`）。
  - `< 1024px` 平板与移动端：中左频道收折入右侧纯白纸面滑出抽屉（内含所有主/子频道、空房间与 4 套素纸切换，每项触控热区 `>= 44×44px`），顶栏仅保留 `破晓 · 检索 · 昼夜/素纸 · 目录 ☰`。
- **内书沉浸页 `app/(book)`**（仅限 **`/works/[slug]`〔含分章〕** 与 **`/reading/[slug]/[chapter]`**）：保留 `02` 精度分流护眼阅读眉栏（桌面 `pointer: fine` `34px`、触控平板 `pointer: coarse` `44px`、`< 640px` 移动端合并 `48px` 单栏沉浸报头），滚过一屏后采用 `position: sticky` + `transform: translateY(...)` 合成层位移上收（桌面常驻 `34px` 眉栏、移动/触控端上收仅留 `1px` 进度线与底边 `[标准纸本]` 逃生角标，上滑 `>= 48px` 或轻触底边恢复），并同步切换 `--shell-visible-h` 保障锚点定位精准。

### 4.3 权限、缓存与 SEO 矩阵

角色：`guest`（未登录）、`member`（受邀成员）、`curator`（策划人）、`admin`。
SEO 默认值（D05）：全站默认 `noindex, nofollow`；下表「可收录」列为唯一例外。

| 路由 / 资源 | 读 | 写 | 可收录 | 缓存与门禁 |
| --- | --- | --- | --- | --- |
| `/`、`/home`、`/about`、`/powlshaw`、`/events` 索引页 | 全部 | curator/admin | **是** | 未登录走 `'use cache'` + `cacheTag`（`'prologue'` / `'home'` / `'events-index'` / `'about'` / `'site-copy'`）；`/` 静态壳 SSR 直出 `pool[0]` 并由首帧前极小同步内联脚本按随机索引替换（`suppressHydrationWarning`，零首帧空白与零 CLS） |
| `/works/[slug]`（公开稿） | 全部；气泡/状态仅 member | 作者；member 互动 | 否（作者可按篇开启） | `proxy.ts` 首字节权威预检；有效 `ps_session` 强制 `private, no-store` + `Vary: Cookie`；公开正文复用 `'use cache'` |
| `/works/[slug]`（`members_only` / `draft` / 历史 `submitted_sealed`） | `members_only`：member；`draft` / 历史 `submitted_sealed`：作者与受限管理员（`D92` 已取消新投稿盲审） | 作者 | 否（强制） | 无权访问由 `proxy.ts` 首字节重写返**真 HTTP `403`**；有权附 `private, no-store` |
| `/reviews`、`/reviews/[eventSlug]` | 全部（关联 `members_only` 稿件对 guest 脱敏） | 登录 member 自由署名写评（`reviewOpen=true` 且入口对 guest 隐藏）；curator 编务 `.xlsx` | 否 | 静态壳 + 等高 `<Suspense>` 隔离；guest 走公开 `'use cache'`；登录态直出含 `members_only` 完整 SSR + `private, no-store` |
| `/reading`、`/reading/[slug]` | 全部（书目、简介、公开书评；进度矩阵与阅读时长仅报名成员私有可见） | admin 发书；member 报名（`D94` 含结营补报名）与书评 | 否 | 公共壳走 `'use cache'`（`D94` 软删书拆分动态私有查询不入共享缓存）；进度矩阵隔离于私有 `<Suspense>` + `withPrivateNoStore()` |
| `/reading/[slug]/[chapter]` | 报名成员（或结营只读态未报名成员；`D93` 取消自动章节防剧透锁，首读默认隐藏他人批注） | 报名成员气泡（`D94` 普通软删老成员照常读写） | 否（强制含 `noarchive`） | `taken_down` 或无权访问由 `proxy.ts` 首字节返真 `403`；放行附 `private, no-store` |
| `/salon`、`/salon/folios*`、`/salon/notes`、`/salon/threads*` | 全部（`members_only` 帖对 guest 隐藏） | member | 否 | guest 走 `'use cache'`；登录态 `private, no-store` 直出合并 SSR |
| `/lab` | 全部可读（现网 **6 项**企划不可点击静态占位，无子页） | admin（文案覆写） | 否 | 走 `'use cache'` + `cacheTag('lab')`；旧 `/lore*` 由 `proxy.ts` 统一 `308` 跳转 `/lab` |
| `/bulletins` | 全部可读（`BL1` 站务公告 + 更新日志双区单栏） | admin（`/desk/admin/bulletins`） | 否 | `'use cache'` (`hours`) + `cacheTag('home')` |
| `/wander`、`/search` | 全部（`/search` 按当前身份过滤 `visibility_scope`） | 前端画布交互（无库 Hash 分享） | 否 | `/wander` 候选池走 `'use cache'` + `cacheTag('wander')`；`/search` 登录态附 `private, no-store` |
| `/authors/[slug]` 公开面 | 全部（私密抽屉经 `ps_logged_in=1` 按需私有请求） | 本人编辑 | 否（作者可按笔名开启） | 公开主体纯无状态 `'use cache'` + `cacheTag('author:' + slug)` |
| `/desk/*`、`/inbox` | 本人 / 对应角色 | 同左 | 否（强制） | 未登录 `307` 跳 `/login?next=...`（防开放重定向）；越权 `proxy.ts` 返真 `403`；全量 `private, no-store` |
| `/api/media/*`、`/api/private/media/*` | 经 `media_assets` O(1) 实时查权 | 仅经 `upload_jobs` 状态机 | 否 | 路由本身不进共享缓存；验权通过签发 `120s` R2 Presigned GET `307`（非公开/草稿/共读强制附 `response-cache-control=private, no-store`）；扉页音频放行只读音频流 |
| `GET /api/works/[slug]/preview` | 全部（按当前身份与盲审状态实时脱敏） | — | 否 | 支撑讨论室与评议单层轻悬停作品片段预览（`D75`）；仅公开已发布作品可走公开短缓存，`members_only` 仅登录后返回并强制 `withPrivateNoStore()`，无权/未释放返 `404`/`403` 且绝不泄露未揭面真名或 `user_id` |
| `/fonts/*`、`/plates/*`、`/textures/*`、`/audio/*` | 全部 | 构建期带指纹产出 | 允许 | `public, max-age=31536000, immutable` |

---

## 5. 技术架构概要（详规见 `01-platform.md`）

- **框架与运行时**：Next.js **`16.4.5+`** App Router（`cacheComponents: true` / `'use cache'` / `'use cache: private'`；禁用已弃用 `experimental.authInterrupts`）、React **`19.3+`**（`<ViewTransition>`、`<Link transitionTypes>`、`<Activity>`）、Node **24 LTS**、TypeScript strict、Tailwind CSS **v4**（强制 **`@theme inline`** + `--spacing-*` + 自定义 `640/1024/1280` 断点）、Drizzle ORM + `@libsql/client`。
- **生产唯一架构（D06、D46）**：Vercel Functions（`hkg1`/`sin1` 贴靠主库）+ Turso Cloud (`libSQL`) 单主区 + Cloudflare R2 三私有桶（`staging` / `media` / `backups`）+ 成都轻量节点只读冷备。
- **鉴权与防暴破**：自研 `HttpOnly` `ps_session` + `scrypt` + 同步维护非 `HttpOnly` `ps_logged_in=1`；`auth_rate_limits`（`user_ip` + `ip` 双层防 DoS）与 `action_rate_limits`（全站 UGC 限流）。
- **检索与三层灾备**：`search_documents` 关系伴生表 + `search_documents_fts`（`unicode61`、保序不去重 CJK Bigram + 跨句哨兵 `_s_`）；Turso PITR + 每日海外 `zstd` + `age` 全密文增量灾备（`cas/<hmac>.age`，90 天 Bucket Lock）+ 成都只读 `rclone` 拉取验校 + 低频脱敏主权归档。

---

## 6. 数据模型总览（现网 53 张表对象〔迁移 `0014`〕→ V2 规划 63 表〔迁移 `0015`〕）

> 现网生产库已完成 `0000`–`0014` 迁移，在早期 50 表骨架上依次新增 `user_grants`（`D78`）、`reading_bookmarks`（`0010`）、`admin_audit_logs`（`0011`），合计 **53 张表（45 活跃 + 8 张 `D73` 休眠表）**，并经 `0012`（20 项索引）、`0013`（`works.folio_pinned`、`salon_posts.collection_notes_json`、`reading_enrollments` 双轨续读四列）与 `0014`（`reading_enrollments` 阅读时长双列与部分索引）演进。后续 `mobile-reader-v2` Track 4 规划迁移 `0015` 扩展至 **63 表**（含 `mobile_streams/changes/circle_feed/mutation_receipts/session_codes`、`local_reading_*` 与 `reading_time_days`，并同步修复 `backup/bundle.ts` 的 `WITHOUT ROWID` 读取）。

| 领域 | 现网表对象（共 53 张） | 演进增量与说明 | 规格 |
| --- | --- | --- | --- |
| 平台与检索（9） | `site_settings`、`legacy_redirects`、`auth_rate_limits`、`action_rate_limits`、`upload_jobs`、`media_assets`、`search_documents`、`search_documents_fts`、`admin_audit_logs`（`0011`） | `site_settings` 含 `prologue.audio_asset_key`；`admin_audit_logs` 记录后台与展厅置顶审计 | 01 |
| 身份与授权（7） | `users`、`sessions`、`invite_codes`、`authors`、`pen_name_claims`、`notifications`、`user_grants`（`D78`） | `user_grants` 细粒度五权限授权；`D80` 单账号 `/authors/<主页名>`；`D92` 去盲审但保留未认领笔名保护 | 03 |
| 作品与互动（8） | `works`、`work_authors`、`work_chapters`、`work_drafts`、`work_revisions`、`work_relations`、`work_marks`、`comments` | `works` 含 `motif_tag` 与 `folio_pinned`（`0013`）；`comments` 支持多级回复（`0009`） | 04 |
| 活动（8） | `events`、`event_tracks`、`event_judges`、`event_submissions`、`event_participations`、`rule_snapshots`、`event_match_groups`、`event_match_votes` | `event_tracks.track_variant` 支持 `'literary'` 与 `custom:<name>`；后 4 张特活表依 `D73` **休眠保留（零读写入口）** | 05 |
| 评议与提问（6） | `reviews`、`review_seconds`、`review_citations`、`review_postscripts`、`askbox_items`、`askbox_mutes` | `reviews` 含 `judge_display_name` 与零暴露 `reviewer_user_id`（`D85`）；`askbox_*` 随 `0008` 升级独立提问箱（`D86`） | 06 |
| 共读（8） | `margin_bubbles`、`margin_bubble_replies`、`margin_bubble_reactions`、`reading_books`、`reading_chapters`、`reading_enrollments`、`reading_essays`、`reading_bookmarks`（`0010`） | `reading_enrollments` 含双轨续读四列（`0013`）与阅读时长双列（`0014`）；`D93–D95` 取消自动剧透锁/折遮与本地加密、解耦三态 | 07 |
| 展厅与实验室（6） | `salon_posts`、`salon_replies`、`lore_universes`、`lore_entries`、`lore_revisions`、`work_lore_links` | `salon_posts` 含 `channel`、`referenced_work_ids_json` 与 `collection_notes_json`（`0013`）；`lore_*` 4 表依 `D73` **休眠保留** | 08 |
| 发现（1） | `bulletins` | 含 `detail_markdown` / `detail_html` 及 `bulletin-site-changelog` 置顶日志，驱动首页与 `/bulletins` 双区页 | 09 |

---

## 7. 实施路线（P1–P7 已完结退役 · 现进入 V6.0+ 现网演进与 App V2 轨道）

> **状态更新（2026-12-23）**：下表 P1–P7 初建里程碑及双 worktree 阶段已全面完成并上线至 `https://powlshaw.com`（现网 `v0.2.12+`）。下一阶段重点施工路线为移动阅读器 V2 与全站去剧透改造（`Track 0 → Track 5`，详规见 [`docs/specs/mobile-reader-v2/optimization-backlog-and-next-steps.md`](../../../specs/mobile-reader-v2/optimization-backlog-and-next-steps.md)）。以下 P1–P7 表格保留作历史建站里程碑对照。

| 阶段 | 核心交付 | 验收门禁 |
| --- | --- | --- |
| **Phase 0c 契约同步** | 按 V6.0（含 `D73–D74`）同步 `packages/contracts/`（`TRACK_VARIANTS` 增 `'literary'`、5 色区 `zone-tokens.ts` 契约、V6 新增列 DTO、`cacheTag` 增 `'reviews-index'` / `'lab'` 并移除活跃 `'lore'`、移除 `/archive` 与 `lore.mode` 活跃引用）与 `site-copy.ts`（`EST. 2017`、破晓写作组、「实验室」7 项静态编目文案） | 11 份 V6 规格交叉口径零冲突；`pnpm verify` 全绿 |
| **P1 平台底座与 V6 设计系统** | `01` 真实云端五闭环 + CSP 放行 `media-src`；`02` 四案素纸切换 + 5 色区 `zone-tokens.ts` + `arictia` 动效控件 + 58px 单层顶栏（昼夜/素纸 Popover）与移动纸面抽屉 + `Noto Serif SC` 字体工程 + `culori` 四底全组合对比度门禁 | Preview 五闭环 + 首轮空库还原全绿；`culori` 四案昼夜对比度零违例；`color-mix` 全量 `in oklab` 断言通过；视觉定调样张签收 |
| **P2 身份、个人主页与单篇阅读** | `03` 个人主页（归 `(editorial)`，五签分栏 + 28px 柔和点格子 + 信笺提问箱 + `12×12` SVG 锁符私密抽屉）；`04` 上传页（子布局隐全局顶栏，4 套皮肤分组 + 底层 `8+2` 预设 + `motif_tag` + `ws-` 沙盒 + 文末四向回链） | 沙盒逃逸与 13 暴露面马甲隔离全绿；点格子触控热区 `>= 44×44px`；D22 撤权 0 秒拦截 |
| **P3 历史迁移、扉页、首页、空房间与检索** | `10` 历史作品与活动骨架导入（`--phase=works`）；`09` 扉页（隐藏《白鸟过河滩》+ 12 句双墨阶零空白抽句）、首页（纯净留白时钟 + 自拟轻签 + 手风琴公告）、`/wander` 空房间（素铅银灰白立方 + 4 轴积木 + 窄屏适配 + 明信片 PNG 导出/引用式 URL 分享）、`/search`（吸收原 `/archive` 筛选）与全站建书器核心引擎 | 迁移幂等且抽检零乱码；`/search` 盲审反推隔离断言通过；空房间明信片导出与 URL Hash 往返还原一致 |
| **P4 正赛、活动与独立评议系统** | `05` 正赛 `/powlshaw` 与活动 `/events`（吸顶竖排 7 阶循环转轮 + `< 1024px` 横向选届条 + 纯白连卷 + 无分类赛道）；`06` 独立 `/reviews`（总览页 + 2D 悬链红丝展卷 + `< 1024px` 默认书评读本 + 登录专属自由署名写评 + 折叠防从众 + 双轨 `.xlsx`）；`10` 评议表导入（`--phase=reviews`） | 循环转轮竖排锁定无漂移、接缝标清晰；自由署名与账号/主页零公开绑定；guest 不渲染写评入口；`.xlsx` 往返零丢失 |
| **P5 共读总厅、浮层阅读室与站内信箱** | `07` 共读总厅（主推书目 + 报名 `<dialog>` + 私有进度矩阵）+ 单栏浮层阅读室（覆盖式目录/便笺抽屉 + `20px` 无框微红圆滴气泡 + 双分支防剧透 SQL）；`03` 私密抽屉与 `/inbox` | 未报名/超进度锁三入口（页面/插图/检索）100% 拦截；`taken_down` 0 秒阻断；慢读成员结营只读不短路 |
| **P6 讨论室、实验室静态总厅与合订本全站挂载** | `08` 讨论室（纯白零绿底 `NOTES` / `THREADS` + 单篇朱砂微匣 + `>= 3` 篇一键转合订本 + `#01/#02` 划词引用/只看楼主）与 `/lab` 实验室静态总厅（7 项不可点击编目占位）；`09` 合订本工坊全站挂载（EPUB 3.0 + A5/A4 骑马钉） | `/lab` 7 项状态准确且不可点击，`/lore*` `308` 跳转 `/lab`；`NOTES/THREADS` 登录直出 SSR 零 CLS；`epubcheck` 与骑马钉拼版全绿 |
| **P7 全量验收与四项破坏性演练** | 过期会话/下架压测、`330s` 租约与 Fencing Token 强杀演练、盲审渗透测试、PITR 与成都密文冷备空环境还原演练 + 全站 `390px/1024px/1440px` 视觉与无障碍核验 | 四项破坏性演练零缺陷；50 表恢复 100% 一致；Lighthouse 无障碍 `>= 95`、`CLS <= 0.01` |

---

## 附录 A：参考站机制对照（V6 修订）

| 机制 | 参考站 | V6 落位 |
| --- | --- | --- |
| 十字交错收拢线框按钮与星日/弦月昼夜切换 | `arictia.github.io` | 站内 `ArictiaButton` 控件语言与顶栏/扉页昼夜图标（02 / 09；扉页双门保留 `GateFrameButton`） |
| 现代独立文学刊物网格、留白与素纸层次 | 夏葉社、点滅社、The White Review、VERSE | 四案可切换素纸 + 纯白书页浮阶（02 / 09） |
| 轻博客/长毛象即时流 + 论坛楼层锚号与划词引用 | Mastodon、TROW、Discourse、豆瓣书影音 | 讨论室 `NOTES` 与 `THREADS` 双子页 + 自动作品微匣（08） |
| 温和点格子阅读墙与读想在标记 | Bangumi、豆瓣读书 | 个人主页 28px 柔和纸墨/微红点格子（03 / 04） |
| 作用域 CSS + 包含/排除高级筛选 | AO3 | `ws-` 沙盒（04）、`/search` 高级筛选（09） |
| 建书篮多篇合订本（EPUB + A5/A4 骑马钉） | 中文无治主义图书馆 | 全站四入口建书器 + `/bindery/print`（09） |
| 完整倒悬东京塔 5 档红调题图与无计数纯文字摘句拼贴 | 破晓原创 3D 母版、Are.na | `<TowerPlate />`（5 档红调）+ 飞鸟圆印 + 纯排印与 `/wander` 纯文字白立方（02 / 09） |

## 附录 B：《破晓旧制》种子（`/about` 预置，管理员可编辑）

> **破晓旧制**
> - **组织与评议**：破晓写作组（创社于 2017 年）分为写作组本体和评委组。评委组由组员自愿报名参与，对历次写作活动进行评议（截稿后 1–2 周内），评议结束后于周末线上或线下举行创作谈。
> - **正赛与外场**：正赛采用关键词抽签写作形式（写作期通常 3–4 周）；第 1–9 届设奇幻/科幻分组，自第 10 届起取消硬二分分类回归自由文学创作；错过截稿时间的投稿计入「破晓外场」，评委自由决定是否评议。
> - **三代赛制演进**：第 1–3 届为随机分组双败淘汰制；第 4 届定型为一轮—二轮—决赛三段，前两轮分组获至少一胜进决赛；第 5 届及以后取消分组，前两轮由评委投票与策划人综合确认入围。
> - **学年节律与实验室**：正赛避开期中期末，秋季招新后启一轮，春季期末月前决赛；寒暑假及空档举办冬活、夏活与实验企划（危机合约、交换写作、接龙写作、文学地图、双阵营 Tag BP 对决、`pawlkmon go` 等），历年活动作品统一归档于活动页，筹备中的实验企划陈列于「实验室」。

## 附录 C：V5 决策 `D31`–`D67` 向 V6 三层治理处置映射表

| 原决策 | V6 处置 | 说明 |
| --- | --- | --- |
| `D31` 美学北极星 | 降为 Layer 1 默认骨相 | 保留当代东亚独立文学季刊气质，废除「严禁元素」黑名单 |
| `D32` 暖昼/暖墨夜 | **由 D68 取代** | 废弃发黄和纸 `#ECE8DF/#E9E4D8`，升级为四案可切换素纸 + 温润墨砚 + 夜间草案三阶窑红 |
| `D33` 赛道形色双编码 | 保留（兼容旧届）+ D69 扩展 | 保留 1–9 届四赛道 SVG 形符，新增第 10 届起 `'literary'` 无分类赛道 |
| `D34` 中西标点归位 | **继承并强化** | 保留 `PS-CJK-Punct`，显式置 `"Noto Serif SC"` 于首位，禁 `font-weight: 800` 与中文小字等宽退化 |
| `D35 / D57` 尺度与防溢出 | 安全指标入 Layer 0 / 布局降默认 | 触控 `>= 44×44px`、旁注下限、零水平溢出入 Layer 0；固定三栏由单栏覆盖抽屉取代 |
| `D36 / D37 / D58` 铜版题饰 | **退役并重构为 5 档红调东京塔** | 全站废止 16 枚公版铜版矢量化与 `wander.etching_pool`，统一收束为 5 档红调完整倒悬东京塔（`TOWER_TONE_KEYS`：`vermilion / lacquer / mist / amber / crimson`，`/plates/*` 不可变缓存）+ 飞鸟圆印 + 纯排印，延续 `CREDITS.md` 零 AI 图红线 |
| `D38` 飞鸟品牌印 | 保留 | 延续单路径阴刻飞鸟圆印与字标 |
| `D39 / D59` 色差门禁与交互派生色 | 对比度/色盲校验入 Layer 0 | 保留 OKLab `ΔE` 与 `culori` 自动化门禁；新增 4% 分区印色约束 |
| `D40 / D60` 排印控件与图标 | **由 D68 升级** | 站内主操作升级为 `arictia` `.button1` 动效主按钮与单屏唯一主色纪律，门廊 `/` 双门保留 `GateFrameButton`（`❖` 旋转 `45°`）；废除「外刊绝对零图标」死律，但保留单色细线克制规范（禁彩色 Emoji） |
| `D41` 静默与三仪式 | 保留（局部延后） | 盖印/揭面/飞鸟归位保留（「翻牌」随 D73 阵营对决延后），`prefers-reduced-motion` 清零入 Layer 0 |
| `D42 / D61` 纸纹与插图柔化 | 保留（降默认） | 保留 `media_assets.is_bright` 夜间按需降亮与 `data-paperize`；纸纹默认关闭/极轻按区启用 |
| `D43` 首页排印封面 | 保留 + D69 微调 | 保留黄金开本；去「文学时钟」四字、词池→关键词、十年编年→历年破晓、简讯→手风琴公告 |
| `D44` 制图师图法 | 局部保留 / 画板延后 | 折叠评议点阵保留单色细线矩阵原则；海图/场景树/连线画板随 D73 延后至 `deferred/lab-deferred.md` |
| `D45 / D62 / D63` 双层厚报头与固定 `3+9` | **由 D70 取代** | 废除 `28px+64px=92px` 双层厚报头与外刊强锁 `3+9`；外刊改 `58px` 轻透单层顶栏，内书沉浸眉栏按精度分流保留 |
| `D64` 内书开本与缩进律 | 保留（Layer 1 默认） | 保留文库本留白、错落扉页与 `cjk_indent`/`modern_block` 互斥律 |
| `D65` 讨论室/书房/OG | **由 D71 升级** | 讨论室升级为 `NOTES/THREADS` 双子页；个人书房更名个人主页并优化 28px 柔和点格子；OG 迷你封面保留 |
| `D66` 独立门廊 `/` | **继承并升级** | 保留 `app/(prologue)`、`GateFrameButton`（`❖` 旋转 `45°`）双门与飞鸟归位；更新为 `EST. 2017`、12 句双墨阶库与隐藏《白鸟过河滩》音轨 |
| `D67` 双层可调文案词典 | **完全继承** | 保留 `site-copy.ts` + `site_settings['site.copy_overrides']` 分命名空间 `cacheTag` 实时覆写 |
