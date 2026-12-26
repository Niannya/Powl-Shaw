# 更新日志（Changelog）

本文件记录 **破晓 PowlShaw** 近期在现网主应用（`apps/web`）、数据与契约层（`packages/*`）以及跨端全平台客户端（`apps/client` / `apps/mobile`）的主要演进与修复，按时间倒序排列。

---

## v3.0.3（2026-12-27）

本次更新将系统应用名与导出落款统一为 **PowlShaw**，保留第三栏和社区的中文名称「破晓」。客户端更新提示见 [v3.0.3 发布摘要](apps/web/src/config/mobile-releases/3.0.3.json)。

- **书架、共读与文库界面**
  - 空书架改用与主画布一致的素纸底，新增十字框和右上角朱砂折角导入按钮。夜间底色调为中性深墨灰，保留 OLED 纯黑，并重新调校 10 套阅读纸色。
  - 刊物卡片沿用小圆角，原生开关采用胶囊形，滑块改为圆形。底部抽屉与选区浮岛的圆角分别为 18 px 和 12 px。共读与文库减少嵌套边框，文库 718 篇作品的首屏筛选从 7 层减至 2 层。
- **藏书票、无图封面与阅读操作**
  - 两端的读完藏书票沿用品牌图标中的墨黑飞鸟与暗朱砂新月矢量纹章，提供素白、暖纸、墨黑、浅青四套纸色。无图精装封面采用五档低饱和纸色，长书名自动换行，避免截断。
  - 半高排版抽屉支持实时预览，去掉二级面板多余的红线。目录按层级缩进，选区浮岛改用圆点菜单。首次打开时的手势提示不阻断阅读，访客头像不再显示「破」字占位。
- **本地字体、弱网阅读与云盘连接**
  - 支持 TTF、OTF、WOFF、WOFF2、TTC 五种字体，单个文件最高 96 MiB。可分片导入或按文件路径流式读取，导入后在本地书、共读和文库中即时生效。
  - 只读列表在本地保留 14 天快照，先显示缓存再后台刷新。幂等 GET 请求失败后按指数退避重试。登录和设置页均可一键测试主站连接，高级设置支持切换 HTTPS 镜像域名。
  - 新增 WebDAV 和 S3 实际连接测试、手动检查更新与 Google Drive 原生 OAuth 中继。
- **客户端性能、服务端权限与 Android 16 验证**
  - 拆分字体 CSS 后，客户端首包小于 1 MiB，Vite 构建无警告。全仓 3,852 项对比度校验全部通过。
  - 服务端应用迁移 `0017`，展厅按最近回复时间排序。共读封面改用独立接口，并按 D94 复核版权下架、普通软删和结营后的访问权限。
  - Android 16（API 36）双 64 位正式包通过 16 KiB 内存页兼容性和权限白名单检查。实测冷启动约 0.6 秒，测试期间未发生崩溃。

---

## v3.0.2（2026-12-26）

本次大跨度重构与双端精磨版本完成了**全平台客户端 V3 阅读器与社区深度进化、客户端 79% 分包瘦身与无障碍/视觉全面精修、主站 `apps/web` 现态美学与隐私/检索/SEO 治理，以及 Rust 8 Crates / Android API 36 (16 KiB) / iOS / 自动化发版门禁全栈加固**，网页与客户端共用[版本摘要](apps/web/src/config/mobile-releases/3.0.2.json)：

- **全平台阅读器深度升级**：
  - 落地 EPUB 行内脚注气泡（`epub_notes` 表 + UTF-16 锚定触发与防滚还焦）、宽屏右侧固定目录/笔记栏、句级重排保位、按书独立排版覆盖、逐段专注阅读模式与柔和护眼提醒时钟、光学字体并排/上下试排对比（`FontComparison`）、目录内联搜章/只看书签/已读标记（`contentsIndex`）、漫画手动自动/单页/双页与适合宽度模式及旋转 36% 读线保位（`comicPosition`）、破晓文库多跳一键「回到查阅前」与连续回翻接上上一章末尾，以及独立文库读本键盘翻页与动态视口注释浮笺。
- **个人书架、笔记与共读全面进化**：
  - 新增全局 `Ctrl/⌘K` 搜索与 `?` 情境快捷键面板、书架排版偏好记忆与收起搜索清空关键词、内联「全部作者 / 全部格式」筛选与透明可见全选计数、书籍详情阅读历程与交互式 `2:3` 封面裁切、跨源「想读」书单抽屉（`WishDrawer`）、阅读日历单日可辨认书目、隐私优先默认隐藏书名的 7 日细线节律长图报告、全部笔记「全部 / 有笔记 / 仅划线」筛选与按书章层级 Markdown 导出（`notesIndex`）、共读长评同源「编辑 / 预览」校读与草稿防丢，以及书友圈/展厅原生高清书摘图导出。
- **主站 `apps/web` 现态美学、无障碍与隐私/性能治理**：
  - 收口展厅首卡与实验室卡片顶对齐、390px 首页「破晓·」绑定防孤立点折行、DK2 分隔线零重影、1440px 作品页 `纸色·A` 弹层完整不裁切、同名作品眉标去重、评议空轮次主次降权、公告页轻巧空态、装订页 `<main>` 地标与外刊「跳到正文」跳转链接、A5 `@media print` 暗色与链接色隔离（`12.45:1`）、390px 读本恢复键避让订书机、`SearchModal` 键盘滚动/防陈旧结果与退出登录草稿保护、全局 2px `:focus-visible` 与 `forced-colors` 兜底。
  - 修复访客 RSS/首页/搜索章节可见性与 D22/整篇引用主键校核、下架活动 OG 隔离、账号订阅先滤隐藏作品再截断、时光机单章正文按需拉取、展厅 20 条有界回帖预览、旧月随笔链接携带 `?month=` 参数与首页延迟楼层计算。
- **全端分包、Rust 核心、原生端与发版门禁加固**：
  - 客户端主 JS 分包压降 79%（`788.77 kB → 190 kB`，全量 JS/CSS `< 500 kB`，接入 `scripts/verify-client-chunks.mjs` 强制门禁）；修复 `WarmDialog` 实色底、`WarmDrawer` 焦点陷阱与还焦、`WarmSwitch` 精巧轨道比例、`NoteQuickEditor` 焦点隔离与跨段黑幕复制防护；全仓对比度 2,924 项与客户端 95 文件直白文案 0 违规。
  - Rust 8 Crates 完成迁移原子替换与快照隔离、导入器先落盘后删旧与 MOBI 流式 UTF-8 解码、EPUB SVG 栅格插图映射、BYOS `keep_both` 与传递谱系导出及 S3 分页防环、D94 撤书锁序与时长独立提交；Android API 36 (16 KiB) 加固 Keystore 损坏隔离、`fontScale` Activity 重绑与后台目录扫描；修复 `client-v3-release.yml` iOS 禁发静态库、tag SHA 核对、AAB 签名校验与 `verify-v3-zero-demo.mjs` UTF-8/`\uXXXX` 扫描及 `db:fk-check` FTS5/`WITHOUT ROWID` 硬断言。

---

## v3.0.1（2026-12-25）

本次维护与精修版本**彻底根治 `v3.0.0` Android 正式包冷启动闪退、实现全平台安装包大幅瘦身（新增 ~25 MB `arm64-v8a` 安卓精简安装包与 macOS 双架构拆包）、补齐发版 DEX 反射门禁，并完成移动端阅读器真分页、Android 16 预测性返回与全页面视觉动效深优**，网页与客户端共用[版本摘要](apps/web/src/config/mobile-releases/3.0.1.json)：

- **根治 Android 正式包冷启动闪退（R8 枚举反射修复）与自动化 DEX 防回归门禁**：
  - 实机复现并反编译验证 `v3.0.0` 正式包在 `MainActivity.onCreate → PluginManager.<clinit>` 抛 `NoSuchMethodException: y1.e0.values []`，系 `apps/client/src-tauri/gen/android/app/build.gradle.kts` 开启 `isMinifyEnabled = true` 时漏引 `getDefaultProguardFile("proguard-android-optimize.txt")` 导致 R8 裁除 37/38 个枚举的 `values()`（含 Jackson `SerializationFeature`/`DeserializationFeature`/`MapperFeature`）。
  - 恢复标准 `proguard-android-optimize.txt` 并在 `proguard-rules.pro` 明确保留 `enum *`、`@TauriPlugin` / `@InvokeArg` / `@Command` / `@ActivityCallback` 与 Jackson `ConfigFeature`；新增零依赖发版守卫脚本 [`scripts/verify-android-release-apk.mjs`](scripts/verify-android-release-apk.mjs) 接入 `.github/workflows/client-v3-release.yml`，发版前自动解析 `classes*.dex` 断言核心类与所有枚举 `values()` 完整存活及 16 KiB 未压缩 ELF 对齐，并留存 R8 `mapping.txt` 构建产物。
- **五端安装包大幅瘦身与按架构分包**：
  - `apps/client/src-tauri/Cargo.toml` 补齐 `[profile.release]`（`opt-level = "s"`、`lto = "thin"`、`codegen-units = 1`、`strip = "symbols"`），剥离约 36 MB 冗余符号表并同步精简五端体积；
  - Android 发版新增单架构精简包 `PowlShaw-v3.0.1-android-arm64-release.apk`（从 156 MB 四架构通用包瘦身至约 25 MB，线上 `/api/app/version` 与直链下载优先匹配），保留瘦身后的四架构通用包 `PowlShaw-v3.0.1-android-release.apk` 与 `AAB`；macOS 拆分为 `macos-arm64.zip` 与 `macos-x64.zip` 独立分发。
- **阅读器真分页、触控手势与 Android 16 预测性返回**：
  - `UnifiedReaderView.tsx` 落地真正的多栏横向分页（按真实视口高度与列宽精确计算章节页数，支持单栏/宽屏双栏与覆盖/平滑/无动画翻页）及 1:1 跟手左右滑动翻页，修复旧版单点即跨章问题；新增 Android WebView 防抖 `selectionchange` 选词监听确保长按划词胶囊稳态弹出，补齐横屏刘海 `--ps-safe-left/right` 避让；
  - 落地 Android 16 预测性返回单一状态机（`SystemChromePlugin.backIntercept` ⇄ `useBackHandler`），逐层收起灯箱/编辑器/抽屉/阅读器/二级页与非书架页签，回到纯净书架根态自动交还系统原生返回手势；`WarmDrawer` 新增移动端 1:1 下拉关闭手势与合成层曲线动效。
- **全页面视觉、数据映射与启动韧性精修**：
  - 在 `apps/client/src/styles/v3-client.css` 内恢复客户端专属 `@theme inline` 温润圆角阶梯（不影响主站 Web 0px 刊物规范），修复 `EmptyPlate` 等组件圆角被主站 `tokens.css` 清零呈直角的问题；补齐 `overscroll-behavior: none`、`scroll-padding`、`touch-action: manipulation`、移动端 `16px` 输入防缩放、触控按压微反馈及底导中文 `12px` Layer 0 合规；
  - 修复 `remote.rs` 展厅 `categoryLabel` 空字符串与文库缺省序号、清理共读卡片空 `NO.` 与误导性全零统计、修复书架在 Tauri 端重复拉起原生与 `<input type="file">` 双选择器、`App.tsx` 启动水合改用 `Promise.allSettled` 容错加载。

---

## v3.0.0（2026-12-25）

本次重构推出**破晓全平台阅读器 V3（Tauri v2 五端统一架构 + 共享 React 19 / Tailwind v4 前端 + 补丁版 MIT `foliate-js`）、数据库迁移 `0016`（`63 → 65` 表，5 张 `WITHOUT ROWID` 表）、全部 45 路径 / 48 HTTP 操作原生 `/api/mobile/*` 接口与 Cloudflare SQLite DO 实时撤书 Hub**，规格唯一真源见 [`docs/specs/client-v3/`](docs/specs/client-v3/)：

- **Tauri v2 五端统一客户端（`apps/client/` + 7 个 Rust 核心 Crate）**：
  - 全新四栏原生主壳（`书架 / 共读 / 破晓 / 我的`），彻底移除 `PowlShawCommunity/2` 副 WebView 与网页登录回跳；采用「破晓素纸 × 现代温润器物感」视觉令牌（四套素纸 + 墨砚/OLED 纯黑四边微亮描边 + 10 套独立阅读纸 + 夜间限定极暗夜读 + 可关闭轻透纸雾），`verify-tokens-contrast.mjs` 扩至 **2,924 项** 0 违规。
  - 书架仅收纳用户导入电子书与已报名共读书（零演示数据纯净引导态、单行续读卡、3–6 列精装真封面、分组/改元数据换封面/多选整理）；阅读器落地满屏无框精排、84px 双层悬浮划线胶囊（`SelectionDock`）、直连单条轻编辑器、正文共读点线与气泡讨论抽屉、FTS5 真实查词与搜索、4 套横排书摘图、插图灯箱及漫画模式，彻底根除 `display:none` 闪烁与段落单击劫持。
  - Rust 核心工作区（`ps_db` / `ps_migration` / `ps_importer` / `ps_reader_host` / `ps_sync_byos` / `ps_keystore` / `ps_api_client`）落地标准原生 SQLite（零 SQLCipher、双物理分区 + FTS5 + 8 张 V3 新表）、8 格式流式导入与真封面提取、无脚本 `psreader` 自定义协议、WebDAV/S3 优先不可变 `.ndjson` 同步、9 阶段可恢复 `v0.3.0 → V3` 覆盖升级与零明文三因子演示书清理器；Android 16 KiB 页对齐通过 `llvm-readelf`（全 `LOAD 0x4000`）+ `zipalign -c -P 16` + 正式包拆包零演示扫描（`scripts/verify-v3-zero-demo.mjs`），并在 API 36 (16 KiB) 模拟器通过 `v0.3.0 → V3` 同包名覆盖升级与状态栏反色实测。
- **共享阅读引擎包（`packages/reader-core` & `packages/reader-foliate`）与 V3 契约（`packages/contracts/src/mobile/v3`）**：
  - 冻结 `TextAnchorV3` 脚注无关 UTF-16 锚点、持久化优先树 $O(n \log n)$ 扫描线重叠划线合并、切比雪夫段末气泡聚类、`SelectionDock` 代价函数定位求解器，以及锁定 MIT Commit `78914aef` 的 `TrustedReaderController`（三维生命周期与 WebKit 218086 白名单静态 DOM 兜底）。
- **迁移 `0016`（65 表）、45 路径全原生 `/api/mobile/*` 与 D94 边缘撤书 Hub（`apps/revocation-hub`）**：
  - 追加 `0016_mobile_native_v3.sql`（`sessions` 设备元信息 + `circle_book_lists` / `circle_book_list_items` 复合外键防跨账号拼装），同步 `bundle.ts` 备份恢复与 `db:fk-check`。
  - 落地原生认证/设备会话、资料/头像、共读室、书友圈/书单、独立破晓展厅与只读文库（`allowBookshelf: false` 绝不入架）及消息信箱全量端点；修复 V3 共读插图 R2 预签名窗口（实时验权代理 `private, no-store`），合并 `reading/sync` 进度与 5 分钟时长合批降低免费额度消耗；新增 Cloudflare Worker Free + SQLite DO 休眠 WebSocket 撤书 Hub（本地 1,000 并发 P95 < 1ms、0% 漏送）。

---

## v0.3.0（2026-12-25）

本次更新正式推出**破晓本地优先移动阅读器 V2（V2.3 统合终审版）、数据库迁移 `0015`（`53 → 63` 表）、全站 D93 按书批注开关与 D94 共读三态解耦、原生隔离阅读核与全格式持久渲染、跨模块融合容器与个人云盘 BYOS 增量同步**，网页、Android 和 iOS 共用[版本摘要](apps/web/src/config/mobile-releases/0.3.0.json)：

- **本地优先移动阅读器 V2（朔望时间弧 × 刊/书/笺三层纯净素纸建筑学）**：
  - `apps/mobile` 升级为轻量 Vite + React 19 + Tailwind CSS v4 本地主壳，全应用采用 100% 直白术语（`书架 / 共读 / 社区 / 我的`，阅读底栏 `目录 / 搜索 / 排版 / 笔记·批注`），随包 6 族 46 枚 SIL OFL 1.1 离线字体并新增 `404` 组移动端色彩矩阵（全仓 `verify-tokens-contrast.mjs` 扩至 **2,900 项** 0 违规）。
  - 落地单版素纸案头大笺、`@container` 三档 LOD 微腰封文库书封、左齐错落章首与平面直角折角书签、无内竖线夹页划词坞（落墨原位 `✓ 已划线 · 撤销`）、`<=56dvh` 零滚动两级排版盘、角色感知极暗夜读、我的首屏七列双编码点格阅读月历、三变体虚拟季刊扉页 ⇄ `3:4` 竖幅纯净活版奥付藏书票及六大出版物级非理想态。
- **无脚本隔离阅读核、双物理分区 20 表与全格式持久支持**：
  - 集成安全补丁版 MIT `foliate-js`（移除 PDF/旧 `fflate`、禁用 `allow-scripts`、纯数据 `footnoteTap.runs`、`105+` 恶意 EPUB 压测 + `EPUBCheck 3.4` 0 错 0 警）与 `ReaderHostPort`（Plan C 跨源优先 / Plan A′ 保底，支持 5 分钟会话自动续期、视口安全区约束与全事件绑定）。
  - 采用标准原生 SQLite（Android `androidx.sqlite:sqlite-bundled:2.6.2` 16 KiB 页对齐 + iOS Swift 原生桥，零 SQLCipher）双物理分区 20 表（`personal/` vs `accounts/<scope>/` + FTS5 `secure-delete=1` + 三阶段版权下架清理）；完整支持 EPUB（保留富文本与插图）、固定版式图文 EPUB、CBZ/ZIP 漫画单调半页槽 `0px` 无白裂双页、Markdown 及 TXT 原始字节重解与划线重绑；支持单 `ParcelFileDescriptor` `Os.fstat` 安全导书、Android 16 预测性返回逐层退出、原生文件保存导出、`openBook` 快捷方式恢复、iOS `sceneWillResignActive` 隐私遮罩与 `v0.2.12 → V2` 可断点续传本地迁移。
- **全站 D93 去自动剧透锁、D94 共读三态解耦与迁移 `0015`（`53 → 63` 表）**：
  - 全站移除自动章节剧透锁与长评强制折遮框，共读新章默认直接显示他人批注并提供按书记忆（切章不重置）的手动 **「隐藏批注 / 显示批注」** 开关（Web 存按书 `localStorage`、App 存本地偏好并随 BYOS 同步；长评保留一行直白提示，严格保留 `taken_down` 0 秒版权下架与手动 `[黑幕]`）；Web 同昵称读者改为按书不透明键独立筛选，已结营书目大厅与详情页均恢复直接 `报名共读`。
  - 新增迁移 `0015_mobile_reading_and_sync.sql`（`53 → 63` 表，新增 `reading_books.content_revision`、`reading_chapters.shared_bubble_count`、`sessions.session_kind/parent_session_id` 及 10 张移动同步与时长表，并将 `reading_enrollments.spoiler_lock_enabled` SQL 默认重置为 `0`），同步修复 `server/backup/bundle.ts` `WITHOUT ROWID` 备份恢复与 `uploads/pipeline.ts` 换章修订递增，新增 `mobile_session_codes` / `mobile_mutation_receipts` / `mobile_changes` 有界清理与 `floor_seq` 推进。
- **跨模块融合、个人云盘 BYOS 与依赖安全加固**：
  - 落地原生限制型 `PowlShawCommunity/2` 副容器与 Web 端 100% 实色 `58px` 融合顶栏（精确限定导航 `header`）、两阶段 `anthology/{pack,validate}` 合订入架、展厅随笔 `salon/notes`（修复 `8,000` 字 HTML 静默截断、对齐成员可见性与编辑保留引文元数据）及 App 端可编辑重试待发队列、空房间 `wander-text-v1` + 免 Cookie `quote-resolve` 按章节修订精确恢复引文、共读前台阅读时长/进度双向同步。
  - 个人书架支持本地 `.json/.md/.zip` 备份恢复与可选 Google Drive（`drive.file`）/ OneDrive（`AppFolder`）PKCE 不可变 `.ndjson` 批次日志同步（`writerEpoch`、5 MiB 续传、墓碑防复活、断连代际守卫与 `两版都保留` 唯一安全主框冲突合并）；升级 `apps/web` `fflate` `0.8.3 → 0.8.4`（修 `CVE-2026-142183`）。

---

## v0.2.12（2026-12-23）

本次更新聚焦**扉页双入口重构（K1-C）、纯黑深色模式（DK2）全面排查修复与日间对比度微调（L1）、`/desk/admin` 等 3 处生产 P0 SQL 崩溃与后台/策展/共读高危缺陷修复、首页「最近评论」齐边对齐与展厅同款悬浮（RC1）、错误页文案更新、公告页双区重构（BL1）与极简公告管理后台**，网页、Android 和 iOS 共用[版本摘要](apps/web/src/config/mobile-releases/0.2.12.json)：

- **扉页双入口重构（K1-C 光学精密对齐）**：
  - 主门文案更新为 **`Fly Me To The Dawn`**（`Newsreader` 480 / `16px` / `224px` 宽），次门由「空房间」改指向 **`/reading` 共读室**（思源宋体 600 / `16px` / `--ink-secondary` / `180px` 宽）；校准前导 `❖` 菱标中线对齐，悬停与聚焦时菱标与文字同步转高对比朱砂/夜窑红（`--zone-accent-ink`）。
- **纯黑深色模式（DK2 高辨识度分层）与日间轻微拉高（L1）**：
  - **纯黑 `DK2` 与全站 6 大深色缺陷修复**：保留 `#0B0B0C` 纯黑页底，将纸面抬升至 `#1D1D21`、独立面板 `#242429`、次级层 `#28282E`、悬停 `#303038`、侧栏 `#16161A`；全站暗色边框改为随纸色变化的 `color-mix(in oklab, var(--ink-primary) ..., transparent)`（消除暖灰边框污染冷灰/纯黑）；修复 `--bg-backdrop` 混入亮白主墨导致的弹窗泛白雾问题（改为纯黑 `56% / 68%`）；升级三层暗色阴影、降眩暗色黑幕、阅读器 `obsidian` 纸阶与 `default` 阅读纸全套派生变量、全局 `::placeholder` 实墨、代收稿输入边框、共读矩阵完成态边框（`64% → 80%`）、批注虚线（`65% → 80%`）与章末气泡悬停对比、评议可交互丝线与弱化节点文字可读性及矩阵作用域隔离。
  - **日间 `L1` 微调**：四套日间素纸仅轻微沉降页底、微亮前三纸面（`#F7F6F3/#FEFDFB`、`#F4F4F2/#FDFDFB`、`#F2F4F4/#FBFDFD`、`#F6F6F5/#FFFFFF`），展厅绿在全四案 `whisper` 上仍保持 `>= 4.51∶1`；同步更新 PWA 离线壳（`sw.js` 升至 `powlshaw-static-v5`）、错误降级页、品牌 SVG 与 Android/iOS 原生资源，`verify-tokens-contrast.mjs` 升至 **1,118 项**对比度检查 0 违规。
- **生产 P0 SQL 崩溃与后台 / 策展 / 共读高危缺陷修复**：
  - **3 处 Turso Cloud 生产 SQL 缺陷根治**：重写 `desk/_data.ts`（`/desk/admin`）与 `search.ts`（`/search`）内不被 libSQL/sqld 解析器支持的 `json_group_array(... ORDER BY ...)` 为子查询排序；移除 `rate-limit.ts` `bumpCounter` 中多出的第 9 个参数（修复 `/api/auth/login` 密码输错 500 且限流失效）；新增 `tests/turso-sql-compatibility.test.ts` 静态禁用聚合内 `ORDER BY` 并以严格占位符计数校验器覆盖管理员各标签页、作品检索双路径与认证限流。
  - **后台与业务加固**：修复 `AdminWorkManagementPanel` 筛选账号时沿用旧笔名、`admin-works.ts` 禁止自动分配 `strictly_isolated` 独立笔名、策展台 XLSX 导入核验 `work_id`/`track_id` 一致性、`intake.ts` 防御畸形 JSON、`intake/page.tsx` 先鉴权后查库、`AdminConsoleClient` 邀请码天数防溢出/`Set` 去重/URL `?tab=` 同步、`AdminReadingClient` 切书防竞态、`AdminCopyClient` 保存失败回滚、`enroll.ts` 时钟偏移裁剪不阻断防剧透翻章及 `reading-progress-beacon.ts` 严格可见获焦活跃统计与分书独立重放队列。
- **首页「最近评论」RC1 齐边对齐与展厅同款悬浮**：
  - 下区「历年破晓 / 历年活动 / 公告 / 最近评论」题头统一锁定 `min-h-[44px]` 居中齐平，消除右卡上沿错位；摘录改用展厅同款正文宋体（`--font-body-serif`），悬停复用展厅 `.ps-work-row` `2px` 竖脊 + 篇名右移 `2px` 左起朱砂扫线 + 摘录提亮主墨，并补齐 `prefers-reduced-motion: reduce` 显式覆盖。
- **错误页文案更新、公告页双区重构（BL1）与极简公告管理后台**：
  - 全局页面加载错误文案更新为「此门不能从这一侧打开」/「当前入口未加载，请重试或返回首页。」。
  - `/bulletins` 升级为 **BL1 居中双区单栏**：常驻「站务公告」与「更新日志」专区及分类签（无站务公告时亦保留专区空态提示，置顶事务与更新日志同阶高亮，按 `Asia/Shanghai` 年份分组）；`/desk/admin/bulletins` 重构为极简双栏（标题+可选正文双字段撰写、独立 `setBulletinPinnedAction` 防并发覆盖一键置顶、加粗/列表/链接渲染与安全预览、定时选项独立折叠、编辑会话与脏改保护、更新日志折叠收纳）。
- **工程防污染加固**：`pnpm-workspace.yaml` 启用 `verifyDepsBeforeRun: error`，`AGENTS.md` 明确隔离 worktree 严禁跨树软链复用主仓 `node_modules`。

---

## v0.2.11（2026-12-23）

本次更新聚焦**Turso 数据库免费额度深度优化（迁移 `0014`）、共读进度表阅读时长统计、全站宣纸微光（S3-A）与夜间温润墨砚（N1）板面统筹、首页「最近评论」协调化与移动端齐边、公告板块重构与独立 `/bulletins` 全部公告页**以及**时光机「穿越未来」展开修复**，网页、Android 和 iOS 共用[版本摘要](apps/web/src/config/mobile-releases/0.2.11.json)：

- **Turso 数据库免费额度（5 亿读 / 1,000 万写）P0 + P1 全套治理（迁移 `0014`）**：
  - **文学时钟 0 扫描缓存**：`literary-clock.ts` 抽离 `getPublishedClockCatalog()` 按小时缓存已发布作品 `slug` 与排除列表（作品变更即时失效），`LiteraryClockWidget` 在后台页签自动暂停每分钟轮询并在切回可见时按需刷新。
  - **搜索、作者主页与策展台热点根治**：`SearchModal` 与 `SalonComposer` 实时联想调整为 `380ms` 防抖且 `>= 2` 字自动触发（1 字与纯符号按回车/提交完整保留），展厅作品引用专走轻量 `scope=works` 端点，单次请求跨组复用 FTS 字面候选项；`search-directory.ts` 将公开分面独立缓存；`author-profile.ts` 将跨表 `OR` 双扫 `reviews` 拆为命中现有索引的 `UNION ALL` 并为公开主页接入标签缓存（含 `slug` 长度守卫与 D85 隐私隔离）；`desk/curator/_data.ts` 将单活动 4× 相关子查询票数统计改写为单次 `WITH vote_stats` 分组联查（最大活动扫行降幅 99.38%）。
  - **全仓 4 处 `json_each` 连接修正与部分索引**：将管理台认领（`desk/_data.ts`）、认领 API（`api/desk/claims/route.ts`）与展厅合集（`server/salon/collections.ts` ×2）全部改为 `FROM json_each(...) CROSS JOIN works`；随机作品推荐共享小时级缓存目录，独立上下篇改走 `slug` 范围索引；评议全局统计物化 `visible_works` 并前置翻页；新增迁移 `0014_turso_indexes_and_reading_time.sql` 补齐 `idx_works_recent_public`（对齐首页新作与 RSS 排序消除临时 B-Tree）与 `idx_reviews_submission_live`；首页最近评论作品分支改由 `comments` 索引先行；顶栏未读消息拉取加 `60s` 新鲜度合并。
- **共读进度矩阵新增「阅读时长」统计与 5 分钟合批同步**：
  - 迁移 `0014` 为 `reading_enrollments` 追加无索引列 `reading_seconds` 与防重放水位 `reading_time_through`；`syncReadingProgress` 在单条原子 SQL `UPDATE` 内对合并后的有序不重叠区间按水位累计时长（支持 `timeOnly` 独立刷写不干扰续读位与防剧透边界，拒收未来/超限区间、并发重试零双计）。
  - `ReadingRoomClient` 保留本地 `650ms` 即时续读位存储，将原 `650ms / 4s` 高频网络写库合并为「5 分钟活跃批 + 切章/完成 + 离页去重 `sendBeacon`」（读写直降 98.67%），仅在页面可见、获焦且 120s 内有阅读交互时计入前台时长并跨标签页去重。
  - `ProgressMatrixSection` 落地 **M1 方案**：成员名旁新增右对齐等宽「阅读时长」列（`3h 42m` / `42m` / `—`，悬停/读屏报完整中文，桌面 `>= 640px` 固定伴随，并补齐键盘滚动 `role="region"`），顶栏附「我的阅读 · X」胶囊，严守已报名同读成员私有可见边界。
- **全站宣纸微光（S3-A）与夜间温润墨砚（N1）视觉统筹**：
  - 保留高明度轻盈四案素纸页底（`#F9F8F5 / #F6F6F4 / #F4F6F6 / #F8F8F7`），将 `--bg-sheet` 柔化为同温微光纸白（`#FDFCFA / #FCFCFA / #FAFCFC / #FFFFFF`），升级 `--shadow-sheet-subtle` 为顶沿微高光 + 两段轻纸影；夜间四套墨砚去泥棕提纯（`#161412 / #141517 / #10151A / #0B0B0C`）并配顶沿 1px 微光；同步对齐 `layout.tsx`、PWA 离线壳、`apps/mobile` 原生离线中心与 Android 夜间启动底色，`verify-tokens-contrast.mjs` **840 项**对比度与静态审计 0 违规。
- **首页「最近评论」精修 C1 与公告板块重构 + 独立 `/bulletins` 页面**：
  - 首页「最近评论」彻底移除冷靛青底块与蓝字，对齐左侧目录的 `--bg-sheet` 亮度与 `2px` 主墨顶梁，悬停/聚焦清晰切 `--bg-whisper` 并点亮 `2px` 朱砂左脊与朱砂书名；移动端去除突兀粗左竖边，与上方板块严格齐边，默认收拢 3 条配 `44px` 展开钮（桌面端隐藏移动展开条）。
  - 首页「公告」区升级为 **B2 + B2-H2**：所有置顶公告（更新日志与管理员置顶的站务公告享受同等高视觉层级）以朱砂顶梁素纸单行齐整首卡呈现，其余公告收于下方 S3-A 简行卡片；新增 `BulletinDetailRenderer` 自动解析更新日志版本号渲染为「左版本号/日期 + 右条目」时间轴差分（最新一版朱砂轻晕 + `最新` 印签，日期统一按 `Asia/Shanghai` 格式化）。
  - 新增居中纯单栏独立 **`/bulletins` 全部公告页**（**P2 方案**，首页「查看全部公告 →」与页脚公告图标双入口，接入 `'use cache'` `hours` 缓存与 `home` 标签失效，支持分类 Tab、置顶同阶呈现、版本展开与链接复制），全部简洁直白文案注册为 `BULLETINS_PAGE_COPY` 并在 `/desk/admin/copy` 文案管理台可视化编辑。
- **时光机 `/past`「穿越未来」展开修复**：
  - 为 `.wp-future-anchor` 补齐 `width: max-content; max-width: calc(100vw - 32px)` 及 `.wp-future-anchor__reveal-text` `min-width: 0; white-space: nowrap`，修复 `v0.2.10` 绝对定位宽度塌陷导致的 `· 穿越未来 →` 被压至 `0px` 问题，真机实测恢复原位向左平滑浮展与 `CLS = 0`。

---

## v0.2.10（2026-12-22）

本次更新聚焦**书摘实时预览、Android 剪贴板粘贴修复、选文浮条重构、时光机展开与安全区修复、首页右侧「最近评论」板块、统一置顶更新日志公告**以及**全仓彻底移除盲审规则与热路径精简**，网页、Android 和 iOS 共用[版本摘要](apps/web/src/config/mobile-releases/0.2.10.json)：

- **书摘分享实时预览与移动端体验优化**：
  - `excerpt-card-export.ts` 抽离同步绘制 `drawExcerptCardSync()` 与有界已确认字体缓存（支持失败/超时不误缓存与 `onLateReady` 晚到字体自动补刷）。
  - `ExcerptShareDialog` 改用 `useLayoutEffect` 同步重绘可见 `<canvas>` 并即刻预编码 `<img>` 预览，关闭弹窗彻底清理 `previewState` 防止重开复用已撤销 URL；移动端 `< 640px` 采用不透明无缝粘顶预览栏并在「跟随当前阅读字体」旁标示当前生效字体名。
- **Android 图片复制粘贴彻底修复（适配 QQ / 微信）**：
  - `PowlShawClipboardPlugin.java` 在 Android 10+ 改用单槽 `MediaStore` 公共图片 URI（`Pictures/PowlShaw`，`IS_PENDING=1 -> 0` 且严格校验 `update == 1`），串行化主线程剪贴板提交与超时保护（5s 超时拒绝迟到回调，防误删已生效槽位），仅清理精确匹配且 `powlshaw-clip-*.png` 自有旧槽位，避免连点复制污染相册。
  - 在 `AndroidManifest.xml` 补齐 `<queries>`（QQ / TIM / 微信 / 企业微信 / 常见输入法），降级路径 `FileProvider` 仅向显式白名单与当前默认输入法授予只读权限；补充 `PowlShawAndroidUtilsTest` 单元校验。
- **选文浮条重构与时光机展开修复**：
  - `SelectionFloatBar` 重构为底部双层纤窄刊笺条（`popover="manual"` + `role="toolbar"` + `focusgroup` 及隐藏节点过滤 roaming tabindex fallback），手机端 `< 640px` 总高度 `<= 96px`、单行等分不折行、平板与触控端全按钮（含关闭钮）热区 `>= 44×44px`。
  - `/past` 右上角「时间机器」锁定占位原位向左浮展（`heightDelta = 0px`、`CLS = 0`），并补齐 `var(--safe-area-top)` 解决 Android 状态栏压字问题。
- **首页「最近评论」靛青眉批与置顶汇总更新日志**：
  - 新增 `HomeRecentCommentsList` 与靛青冷暖纸阶令牌（`verify-tokens-contrast.mjs` 升至 **832 项**含悬停态全部 0 违规）；桌面端 `>= 1024px` 吸顶于倒悬东京塔尖下方右侧空白栏并限高独立滚动，移动端采用自然 DOM 顺序置于「公告」后且默认展示 4 条可展开其余，按 `Asia/Shanghai` 格式化日期并补齐 `@media (hover: hover)` 与 `:active` 反馈。
  - `loadRecentComments()` 键集分页补足 8 条公开作品评论 / 展厅公开回复 / 评议附言（严格隔离 D85 临时别名、未认领历史笔名、孤儿引用及多级父评论黑幕剧透，旧随记直达 `?month=YYYY-MM#note-`、评议直达 `&work=...#review-`），同步补齐写路径 `home` 缓存失效与 `seo/feed.ts`、`salon/folios.ts`、`time-machine.ts` 黑幕防泄。
  - 新增幂等脚本 `apps/web/scripts/sync-changelog-bulletin.ts` 在首页公告区沉淀单条置顶汇总更新日志（`bulletin-site-changelog`），后续每次发版均持续修订本条公告。
- **全仓彻底移除盲审规则与热路径精简**：
  - 经现网核实盲审相关存量数据全部为 0，在保持数据库迁移 `0000`–`0013` 只追加兼容与物理列不变的前提下，通过 3 个并行隔离工作树重构并合并 112 个文件：移除 `ALL_WORK_CREDITS_REVEALED_SQL` / `is_revealed` 冗余关联子查询、`conflicts.ts` 利益冲突锁定、`SHA-256` 邻篇乱序、双步揭面 UI/徽签、盲审声明与匿名评论入口，并收口 `repair-search-index.ts` 对下架活动评议的一致性判断。
  - 严格保留非盲审隐私与权限边界：`draft` / `pending_review` / `members_only`、历史 `submitted_sealed` 非公开不可被非作者管理员上传覆盖、永久不可变 `works.slug`、`claimed_by_user_id IS NOT NULL` 未认领笔名保护、共读防剧透锁、`has_heimu_spoiler` 黑幕过滤与 D85 `reviewer_user_id` 零暴露。

---

## v0.2.9（2026-12-22）

本次更新汇合 PR #1 的 Android 客户端安全/稳定性/离线阅读器打磨，并上线**当期共读动态导航、全站阅读字体切换（含开源按需分片与纯本地导入）、4 套横排书摘图重构**以及 **Vercel 函数包体积瘦身**，网页、Android 和 iOS 共用[版本摘要](apps/web/src/config/mobile-releases/0.2.9.json)：

- **顶栏与目录「共读」动态展示当期书目**：新增 `CACHE_TAGS.readingIndex()`（`reading-index`）与轻量查询 `loadCurrentReadingNavigation()`，桌面端顶栏「共读」悬停下拉与 `< 1024px` 侧滑「目录」抽屉实时展示当前 `active` / `recruiting` 共读书目直达 `/reading/[slug]`（仅展示当期共读，不附往期共读，且带视口限高滚动）；后台创建、编辑、结营、下架、软删与恢复操作在响应前即时失效缓存并刷新布局。
- **全站阅读字体切换与设备本地字体导入**：
  - 扩充 `build-fonts.mjs` 引入 3 款 SIL OFL 1.1 按需懒加载开源字库（霞鹜文楷 Lite v1.530、思源黑体 / Noto Sans SC 400/600、资源圆体 CN v0.990），结合仓库既有思源宋体、源流明体、朱雀仿宋形成 6 款完整开源阅读矩阵（统一标点 OpenType `halt/vhal/chws/kern` 校验，首屏预加载仍严格锁定 3 枚），并细化「系统黑体」与「系统宋体」双零流量选项，同步补齐 `apps/web/assets/CREDITS.md` 授权台账。
  - 新增纯本地自定义字体引擎 `reading-fonts.ts`：元数据与二进制分表存入 IndexedDB（零服务器上传、经 `FontFace(ArrayBuffer)` 载入零 CSP 弱化），单文件 ≤ 30 MB / 最多 5 款、严格校验 `.ttf / .otf / .woff2` 魔数（明确拒收 `.ttc`），并在桌面 Chromium 渐进支持 `queryLocalFonts()` 选取本机已装字体（自动校验体积与转义字体名）。
  - 覆盖共读室、原创作品页、`/offline` 离线阅读、原生离线中心及共读随笔、展厅帖文（`SalonHtmlProse`）、时光机旧文、评议书评读本（含茶话室与作品评议双分支）全部阅读面；默认状态尊重原创作品作者装帧皮肤，显式切选其他字体则立即覆盖正文并启用光学字号补偿与多容器可取消段落锚定防漂移。
- **书摘分享卡片重构（4 套差异化横排 + 排印引擎升级）**：
  - 移除「竖排诗笺」（归档旧文案键 `shareCardStyleVertical`），升级为 4 套横排 `2×2` 阵容：**素纸刊页（`washi`）**、**朱砂批笺（`vermilion`）**、**墨砚夜读（`inkstone`）**与**青瓷清笺（`celadon`）**；保留英文刊签（`EXCERPT` / `SHARED EXCERPT`），底部中英奥付拆分拉丁 `JetBrains Mono` 与中文 `12px 500 --font-ui` 分体绘制，四套版式全项对比度经校验 ≥ 4.5:1。
  - 重写保留词边界的 CJK/Latin 避头尾推落折行引擎 `wrapKinsokuLines()`（拉丁单词/数字不断词、成对闭合/开启标点成组不拆行、超长无空格串/书名/作者/章节安全折行绝不压扁、短金句 42% 黄金重心留白、强制安全画布像素与高度上限），弹窗新增「跟随当前阅读字体」（全字符去重分片预载）与「段落首行缩进两字」开关及版本号防竞态缓存。
- **Android 客户端安全加固、原生离线阅读器与桥接优化（PR #1 + 双向同步补完）**：
  - WebView 安全与稳定性：修复 `onReceivedError` 误吞真实断网、新增 `onRenderProcessGone` 渲染崩溃恢复与 30s 连续崩溃兜底、进程回收恢复最后阅读页、关闭国产 ROM 强行反色、`FileProvider` 收紧至 `clipboard/` 与 `shares/`、`PowlShawClipboardPlugin` 全量移入后台 I/O 线程、新增 4 个中英文桌面长按快捷方式与 `PowlShawAndroidUtilsTest` 单元校验。
  - 原生离线阅读器与双向外观同步：离线正文经 `<template>` DOM 净化挂载并由 SHA-256 哈希锁入 CSP；重排引文/诗歌/注音/脚注、新增行距三档、8 字体键 + 离线本地字体导入、可收起顶栏与同书上下章、`offline-library/appearance.json` 补齐 `updatedAt` 实现线上与原生离线中心双向外观同步；优化 `NativeAppBridge` 下拉刷新 GPU 合成与软键盘隐藏底栏、`onRouterTransitionStart` 导航进度线及 `sw.js` 并发 `trimCache()` 合并。
- **Vercel 服务端函数包瘦身**：`apps/web/next.config.ts` 新增 `outputFileTracingExcludes` 排除 `./scripts/migrations/**`，消除 147 个路由 `.nft.json` 误追踪 1.44 MB 离线迁移数据文件的问题（核验 `library-corrections` 追踪命中归零，离线 `pnpm library:corrections` 不受影响）。

---

## v0.2.8（2026-12-22）

本次更新聚焦移动端目录减负、阅读顶栏三档响应式重构与独立隐藏钮、跨段选区与全站多阅读面书摘分享，以及 Android / iOS / 网页跨端书摘图片复制修复，网页、Android 和 iOS 共用[版本摘要](apps/web/src/config/mobile-releases/0.2.8.json)：

- **目录实验室子栏折叠**：`EditorialHeader` 在 `< 1024px` 移动端/小屏侧滑「目录」抽屉中收起实验室的 6 项占位子栏，仅显示「实验室」直达 `/lab`，桌面端悬停下拉保持不变。
- **阅读顶栏三档响应式重构与独立隐藏钮**：`BookShellFrame` 按移动端（`< 640px`）、网页小屏（`640–1023px`）与网页大屏（`≥ 1024px`）重新划分外显与折叠项，彻底消除顶栏与 `⋯` 抽屉/弹窗重复项，并补齐作品页顶栏标题、多章目录按钮与选段快速分享入口；所有屏幕尺寸均在顶栏最右侧抽屉外设置独立小巧「隐藏顶栏」图标钮（`^`），收起后右上角保留半透明极简小耳签（`v`）一键恢复。
- **跨段选区提取重构与全站多阅读面书摘分享**：`bubble-anchors.ts` 与 `SelectionFloatBar` 解耦「完整跨段文本提取」与「单段气泡锚点」，修复跨段选择卡死首段、`Range.compareBoundaryPoints` 边界裁剪、诗歌 `<br>` 换行、注音 `<rt>` / 旁注 `<sup>` 及自定义 `<div>` 排版阻断触发的问题，实时显示已选段数与字数；书摘单卡上限放宽为共读 900 字、原创作品与其他正文 1500 字（并保护大画布像素上限防移动端白屏）；全面接入作品正文页、离线阅读页（`/offline`）、共读随笔详情页、展厅帖文详情页与时光机旧文页。
- **跨端书摘图片复制修复（适配手机 QQ / 微信与桌面端）**：Android 原生端新增 `PowlShawClipboardPlugin`（通过 `FileProvider` 写入 `ClipData.newUri`）并在 `MainActivity` 注册，iOS 原生端于 `SceneDelegate.swift` 内置 `PowlShawClipboardPlugin`（写入 `UIPasteboard.general` PNG 数据）；`ExcerptShareDialog` 预编码缓存 PNG 并改用真实 `<img>` 预览（手机浏览器可直接长按复制/发送），桌面与移动网页按浏览器特性采用同步手势 `ClipboardItem` 写入并区分平台反馈提示。

---

## v0.2.7（2026-12-21）

本次更新聚焦展厅合集与置顶治理、FOLIOS 摘要层级、提问箱分层选择与排版重构，以及共读室阅读进度记忆双轨重构（含数据库迁移 `0013`），网页、Android 和 iOS 共用[版本摘要](apps/web/src/config/mobile-releases/0.2.7.json)：

- **展厅合集分工、清单升级与全板块置顶（迁移 `0013`）**：FOLIOS 专管「个人合集」并彻底移出 THREADS 讨论流与门廊 THREADS 预览；THREADS 将原「书单 / 文章单」合并为统一「清单」（平滑兼容历史书单/文章单数据）并提供「全部 / 只看清单」筛选；编排器支持按「正赛 / 活动 / 独立作品」与场次筛选、去除空前言占位并新增单篇可选导读按语（`salon_posts.collection_notes_json`），详情页升级为编号收录目录；新增 `works.folio_pinned` 与原位一键置顶，覆盖 FOLIOS 作品、个人合集、NOTES、THREADS 与清单（权限开放给 `admin` 及 `moderation` 授权成员，写入 `admin_audit_logs`）。
- **FOLIOS 三阶克制摘要层级**：展厅门廊 `/salon` 首篇突出项收紧至 2–3 行（≤ 88 字），其余 3 篇补齐 1 行轻摘要（≤ 46 字，浅墨小字保持主次层级）；进入 `/salon/folios` 书卷流后每篇收紧至 2 行（≤ 96 字）。
- **提问箱作者分离、作品/活动分级选择与双层排版重构**：作者选择拆分为独立的「按账号昵称」与「按公开笔名」双列表（严守盲审与隔离笔名隐私）；「问作品」新增 `/api/askbox/works` 按需拉取接口，在保留搜索框的同时支持「正赛 / 活动 / 独立作品」两级联动拉取，选定某场正赛/活动后可一键「向整场活动提问（创作谈）」；整体升级为「双层刊笺工作台」与「一问一笺」独立信笺卡片并修复移动端日期排版。
- **共读室双轨阅读进度记忆与无抖动精准还原**：`reading_enrollments` 新增 `current_chapter_index`、`current_scroll_paragraph`、`current_scroll_ratio` 与 `last_read_at`，将「上次阅读位置」与「防剧透最远解锁章（`last_chapter_index`）」彻底解耦；补齐切章、停滚 650ms 尾随防抖、4s 心跳、SPA 路由卸载与 `pagehide`/`visibilitychange` 全路径落盘，修复重进平滑滚动自覆盖与客户端时钟偏差拒写；叠加账号隔离本地即时兜底（兼顾结营只读模式），退出重进瞬移精准回位。

---

## v0.2.6（2026-12-20）

本次发布专项根治中国大陆直连下载安装包卡死在 100%（`正在下载…… 已下载 3.56 MB，共 3.56 MB`）的问题，网页、Android 和 iOS 共用[版本摘要](apps/web/src/config/mobile-releases/0.2.6.json)：

- **Cloudflare R2 指纹镜像直连（保留真实 `Content-Length` 与原生断点续传）**：改造 `GET/HEAD /api/app/download/[tag]/[platform]`，对经校验（状态码、MIME、精确字节数与 `PK\x03\x04` ZIP 魔数）的安装包按 GitHub 资产指纹镜像至 R2 `media` 桶并返回 `private, no-store` 的 `307` 预签名直连地址（`GET` 不锁定 `Range` 签名头、`HEAD` 走独立 `HeadObject` 预签名），彻底绕过 Next.js 16.4.5+ `FORBIDDEN_HEADERS` 剥离 `Content-Length` 的缺陷；同步修复流式中转回退的 25 秒全生命周期超时（改用仅限响应头的 `AbortController` + `maxDuration = 120`），并支持 `?resolve=1` 同源解析与 `?relay=1` 显式回源中转。
- **Android 系统浏览器交接与旧域名收敛**：`AppUpdateDialog` 与 `apps/web/src/lib/ui/app-download.ts` 自动将 `*.vercel.app` 入口的下载地址收敛至 `https://powlshaw.com`；Android 原生端改为先同源解析 R2 预签名地址再触发外部导航交由系统完整浏览器（`Intent.ACTION_VIEW`），彻底绕开 Chrome Custom Tab `DownloadInterstitial` 卡死问题（存量已安装 APK 无需重装即可生效）；网页端改用无空白页 `<a download>` 触发，并新增规范直链展示与「复制直连链接」控件（附无障碍实时播报与剪贴板降级回退）。
- **Android 原生壳体与离线中心兜底**：`MainActivity.java` 在 `shouldOverrideUrlLoading` 拦截 `/api/app/download/` 并注册 `WebView.setDownloadListener` 将 HTTPS 附件交由系统浏览器；`apps/mobile/scripts/build-shell.mjs` 不再把 Android 离线中心直连下载劫持进 `@capacitor/browser`。

---

## [2026-12-20] 数据库深度治理、热路径索引迁移（`0012`）、灾备加固与 CSP 修复

本次更新聚焦现网 `https://powlshaw.com` 实态与 Turso 数据库深度排查修复（不涉及原生客户端壳体变更，客户端构建版本维持 `v0.2.5`）：

### 数据库索引迁移（`0012_performance_indexes.sql`）与现网清理

- **补齐 20 个热路径索引并清理冗余索引**：新增迁移 `0012_performance_indexes.sql`（同步更新 Drizzle Schema、`meta/_journal.json` 及 `@powlshaw/contracts` `media_assets.status` / `action_rate_limits.action_type` 枚举），删除与唯一索引完全重复的 `idx_reading_bookmarks_chapter_user`，为 `event_submissions(work_id)`、`work_authors(author_id)`、`reviews`（按活动/评委/活跃行 4 个部分索引）、`work_marks(target_type, target_id)`、`reading_essays`（书目与作者双索引）、`reading_enrollments(user_id)`、`works(needs_search_reindex = 1)`、`notifications`（全部收件箱排序与目标反查）、`event_judges`、`salon_posts`（按创建时间排序）、`comments`（活跃公开评论流）与 `work_relations` 补齐索引。
- **现网数据安全清理与零漂移校验**：线上 Turso 库已同步执行 `0012` 迁移，清理 25 条过期 `upload_jobs` 与 69 条过期 `action_rate_limits`，并对跨第 3/4/5/7 届历史导入产生的 131 条零互动完全同文重复评议执行可逆软删除及检索索引同步（`repair-search-index --dry-run --all-types` 全 6 类 4,020 条文档 0 漂移、0 孤儿 FTS 行，`PRAGMA foreign_key_check` 与 `quick_check` 全绿）。

### 服务端热路径查询优化与运维脚本增强

- **消除 9 处列表/写路径 `SELECT w.*` 全文拉取与单字检索瓶颈**：收窄 `queries/home.ts`、`queries/wander.ts`（增 `LIMIT 120` 分批与 12KB HTML 有界截取）、`queries/search-directory.ts`、`events/queries.ts`、`auth/author-profile.ts`、`seo/feed.ts`、`salon/folios.ts`（同步去重 `loadMarkCounts` 并合并活动出处批量查询）、`works/comments.ts` 与 `works/marks.ts` 的查询列；将 `search-directory.ts` 单字/回退 `LIKE` 由每行关联 `EXISTS` 改为非关联 `w.id IN (...)` 子查询消除 `O(W×D)` 嵌套扫表；`author-profile.ts` 拆分 `/authors/[slug]` 的 `OR + json_each` 为三段顺序探测以命中唯一索引。
- **消除长写锁与重复快照构建**：`events/cron.ts` `reindexPendingWorks` 改为每 5 篇分批短事务；`reading/admin.ts` 列表仅取 800 字符 HTML 预览、重排 `compactChapterIndices` 改为分块 `CASE` 批量更新；`queries/time-machine.ts` 共享单一 `'use cache'` 快照并补 `structure_mode = 'multi_chapter'` 守卫；`works/reading.ts` 合并 `work_marks` 查询并加回复扫描上限；`works/adjacent.ts` 非活动邻篇改用双索引 `LIMIT` 探测；`/desk/admin` `_data.ts` 补齐 `json_valid()` + `json_type() = 'array'` 守卫防脏数据 500。
- **全类型检索修复与只读运维加固**：`apps/web/scripts/repair-search-index.ts` 新增孤儿 FTS 行清理、`--all-types` 全 6 类文档巡检修复与 `--optimize` 合并，并支持只读 Token 执行 `--dry-run`；修复 `db-migrate.ts` / `db-bootstrap.ts` 在符号链接目录的入口判定与只读模式连接，以及 `db-migrate.ts` / `backup-sovereign.ts` / `repair-search-index.ts` 显式 `--url` 时的 Token 隔离。

### 正确性、隐私、灾备归档与 CSP 缺陷修复

- **连接、并发与隐私补漏**：修复 `packages/db/src/client.ts` `getDatabase()` 冷启偶发失败永久缓存 rejected Promise 的隐患；修复 `claims.ts` 无默认笔名认领分支将私密登录名 `users.username` 写成公开笔名的缺陷（改用 `profile_nickname` + `formatVisibleDisplayName`）；`comments.ts` 删评与 `pending_tags` 入队原子化事务化防 TOCTOU 孤立回复；`publish.ts` 删分章同步清理多态 `margin_bubbles` 与气泡通知；`reviews/write.ts` 补删评 `rowsAffected` 校验、`edit_history_json` 50 条滚动上限与单语句 `review_seconds` upsert；`events/state.ts` 为正赛追加轮次补重复赛道防护；`notifications/{inbox,rss}.ts` 补全气泡回复者署名校验避免误脱敏。
- **灾备恢复原子化、主权公开归档收口与定时清理**：`backup/bundle.ts` 灾备恢复改用 `client.migrate()` 跨本地/远程单事务原子回放（动态挂起/重建触发器、保留 `search_documents` `rowid` 与 FTS 对齐、`finally` 恢复外键），并校验 `backupArtifactStorageKey` 路径安全；公开主权归档全面对齐 D80/v0.2.5 隐私标准，新增剥离 `reading_enrollments`、`users.username` 与 `profile_hidden_*` / `profile_merged_slugs_json`，过滤下架/软删共读书目及章节、非公开/软删展厅与评论、软删评议及其附言/引用；修复 `backup-sovereign.ts` 按清单校验并同步 `immutable-v1` 备份目录；`packages/db/src/scripts/seed-local.ts` 补生产/远程禁写护栏并纳入 `DEMO_ROW_IDS`；`.github/workflows/disaster-backup.yml` 每日定时备份成功后自动触发受 `CLEANUP_ENABLED=1` 与当日备份签名双门闩保护的过期清理。
- **全站 CSP 主题脚本哈希与隐形署名兜底**：将 `THEME_INIT_SCRIPT` 哈希加入 `apps/web/src/lib/server/csp.ts` `PHASE0_CSP_STABLE_INLINE_SCRIPT_HASHES` 与 `apps/web/scripts/phase0-csp.mjs` 静态种子，彻底消除 Vercel 构建下每页控制台拦截主题防闪烁脚本的 CSP 报错；`packages/contracts/src/dto/works.ts` `toPublicWorkBylinesDto` 接入 `formatVisibleDisplayName`（并将全站默认隐形署名回退由「空白署名」精简为「空白」）、`WorkIndexRow.tsx` 改用 `hasVisibleText`，解决现网 `U+3164` 存量空白署名渲染问题（新增回归测试 `tests/query-optimizations-regression.test.ts`，全仓 152 测试文件 / 2,508 用例、776 项对比度审计与生产构建全绿）。

---

## v0.2.5（2026-12-20）

本版汇合三轮系统遍历排查、双模型交叉红队审查修复与**中国大陆直连网站/APP 体验专项优化**。网页、Android 和 iOS 共用[版本摘要](apps/web/src/config/mobile-releases/0.2.5.json)，更新接口的内置说明和 GitHub Release 从同一文件读取。

### 国内直连网站与 APP 弱网体验专项优化

- **同源国内直连安装包下载通道（免代理更新）**：新增 `GET/HEAD /api/app/download/[tag]/[platform]`（与 `/api/app/version` 共用 `apps/web/src/lib/server/app-release.ts`），严格校验官方 GitHub Release 资产路径、文件名与二进制 MIME 白名单，支持 `Range` / `206` 断点续传（带 `Content-Range` 校验与 `Vary: Range`）及完整 `200` 二进制边缘不可变缓存（`s-maxage=604800, immutable`），异常统一 `502 + no-store`；`AppUpdateDialog`（含页脚 `Colophon` `<AppDownloadIconTrigger>` 与移动抽屉）默认走破晓国内直连通道下载 APK/IPA（桌面同时呈现 Android + iOS 直连按钮），并保留 GitHub Releases 备用入口。
- **零库连通探测、边缘缓存与前端弱网调度**：新增零数据库查询的 `GET/HEAD /api/ping`（仅对 Capacitor 壳源 `https://localhost` / `capacitor://localhost` 反射 CORS）；`proxy.ts` matcher 放行 `/audio`、`/brand-mark.svg`、`/offline-shell.*`、`/api/ping`、`/api/app/download`；`next.config.ts` 为 manifest、图标与离线壳补齐显式边缘缓存头；`/api/app/version` 缓存态附 `s-maxage=60, stale-while-revalidate=300`；遵循 Modern Web Guidance 为次要拉丁字体 `Newsreader` 标记 `fetchPriority="low"`，为后台更新/未读数/文学时钟/悬停预览/进度同步标记 `priority: "low"` 加超时护栏；`NativeAppBridge` 改探 `/api/ping` 并在路由加载超 4.5s 时呈现克制纸面慢网提示与 `/offline` 快捷入口。
- **APP 离线中心与冷启体验升级**：`apps/mobile/scripts/build-shell.mjs` 改用真 CORS `/api/ping` 校验 HTTP 200（阻断 `no-cors` 误判 502/503/522/524 引发死循环）、安全保留 `?from=` 原阅读页（防 `//` 协议相对开放重定向并二次校验 `origin`）、细分 Android/iOS 国内常见网络错误码（DNS/超时/重置/TLS）提示、联网恢复自动轻探并内置国内直连下载按钮；`capacitor.config.ts` 将 `SplashScreen.launchShowDuration` 调优至 `3000ms` 消除国内弱网冷启白屏。

### 隐私防线、主权归档与权限隔离

- **主权公开归档深度脱敏与灾备恢复非空库护栏**：`sanitizeSovereignDump` 彻底过滤草稿作品/草稿章节/未揭面署名、清空 `work_revisions`/`pen_name_claims`/`upload_jobs` 导出行，剥离未授权 `raw_custom_css`、`review_postscripts.{user_id,author_id}`、`users.askbox_author_id`、私有 `work_marks`、`private_self` 气泡的子回复/反应及匿名作者评论的 `user_id`；`restoreDisasterBundle` 恢复前先校验 52 张非 FTS 表全空（拒覆非空库且校验通过前绝不清理目标媒体目录），随后逐表清表消除 `users` 触发器插入默认 `user_grants` 导致的 `UNIQUE` 冲突。
- **跨账号本地存储强隔离**：新增不可逆单向 `opaqueAccountScope`（零暴露登录名与内部 ID），`POST /api/auth/{login,register}` 同步返回并在登录/注册/登出时即时刷新/清场，统一隔离评议草稿（IndexedDB）、共读书评草稿（按账号 × 笔名，并修复已有线上书评的时间戳恢复）、共读离线进度队列（`POST /api/reading/[slug]/progress` 强制校验作用域，缺省或错账号返 409）以及会员作品/共读离线书架条目（含原生 `offline-library/session.json`）。
- **消除原始登录名泄露与权限越界**：展厅帖子/回复与共读气泡回复/「妙批/同感」反应统一使用 `profile_nickname`；收件箱与个人/单笔名 RSS 仅保留经目标表 `author_id`/`judge_display_name` 确证的署名，其余命中 `users.username` 的历史记录统一脱敏为 `'成员'`（杜绝跨账号误关联）；非作者编辑前台严格禁止增改或撤回普通投稿；Proxy 代理层允许活跃成员直访 `members_only` 章节 URL（草稿章节继续严格隔离）；共读下架后收件箱列表与未读计数同步隐藏历史气泡回复摘要。
- **多篇跨历史笔名认领精确回滚**：`approvePenNameClaim` 逐篇记录 `creditId` / 原 `authorId` / 目标 `authorId` 映射，逐篇回滚精确恢复对应历史署名，杜绝跨笔名认领回滚张冠李戴，对历史歧义申请安全返回 `ambiguous_credit`。

### 创作台、长篇分章与评议系统

- **长篇分章安全与双模式草稿闭环**：公开分章作品根正文/JSON/原注统一仅取自公开首章（杜绝会员章或私人草稿章正文泄露进摘要、检索或非作者编辑器）；取消全草稿章发布时静默提升首章的逻辑；新建稿首次保存草稿同步落盘完整 `ps-chapters-v2` 双模式草稿与本地恢复迁移；修复旧版本私有草稿阻塞新版保存及静默升版问题；补齐单篇/分章原注与 BGM（曲名/歌手/歌词摘录）持久化；非作者编辑会员书加载可见会员章并禁止追加重复首章；分章切回单篇同步清理旧章节检索文档并校验 `structure_mode = 'multi_chapter'`。
- **评议与多轮活动完整性**：D91 合并评议卷的读者 `.xlsx` 导出与「我未评」筛选统一复用 `loadEditionEventIds()` 涵盖全轮次并解除 2,500 条静默截断；活动关闭通过票（`enable_pass_ticket = 0`）时服务端于新建与编辑评议事务双拦截新票/改票；修复 `review_open = 0` 或归档后编务无法打开既有评议编辑面板；补全茶水间评议的引用/附议/附言挂接及跨作品评议引用的目标作品投影；修复进行中 D91 多轮常规活动已归档前期轮次永久链接跳回 `/events/current`。

### 共读进度、检索防剧透与性能深化

- **共读矩阵、合章与检索防剧透**：合并章节改用 HTML 标签栈统计最外层段落并剥离气泡控件，精确迁移续读、书签与批注；旧共读矩阵延迟提交受 `recorded_at >= updated_at` 保护不再回退新设备进度，顺推采用增量 `1..N` 并集；矩阵服务端直接返回 `isSelf` 并确保本人行入选；跨章推进清零新章段号、无 `?p=` 时自动续读滚动、矩阵调低进度后同步重折遮最新批注；展厅全站检索强制复用共读来源门禁，书评搜索纳入 `max_spoiler_chapter_index` 并在服务端剥离剧透摘要；章节调序/合并同步更新气泡回复通知链接并排除历史空章对 `total_chapters` 的干扰。
- **全仓高频查询与前端性能实测优化**：消除展厅共读摘句 N+1（10 条摘句 SQL `15→6`、15ms RTT 耗时 `-64.5%`）、并行化检索目录（`-43.0%`）、活动卷（`-45.1%`）与首页回源查询；策划台 100 篇稿件权限查询由 ~213 次降至 ≤25 次，工作台撤回资格由 ~76 次降至 ≤6 次，共读相邻调序改 O(1) 原地交换，批注总览聚合限定当前书目，长篇阅读按需只加载当前章正文，评议卷消除无效深链接二次整卷查询，时光机 `/past` 改用无参索引缓存消除高基数 `?s=`/`?page=` 缓存放大；补齐时光机图集 `decoding="async"` 与首页主标题 `text-balance`。

### Android、iOS、PWA 与构建发布

- **离线书架与 PWA 断网壳**：首次安装正确识别 `OS-PLUG-FILE-0008`，索引损坏或读取异常时提示重试并停止覆盖；双存储删除失败保留可重试项，修复原生端 IndexedDB 不可用时删缓存阻断；升级 `/sw.js`（`v4`）优先保活 `/fonts/`、缓存 `/audio/`、新增公开静态零内联脚本 `/offline-shell.html` + `/offline-shell.js`（安装阶段强制核心双文件原子预缓存成功才激活，严守零 `/api/` 与零动态 HTML 缓存红线）。
- **检查更新与双端发布流水线**：自动检查期间手动点击检查实时升格反馈；GitHub API 与 Atom 双失败明确返回 `fallback`，不续期旧缓存、不触发 24h 节流；预览和正式包离线壳统一跟随原生 `POWLSHAW_VERSION_NAME`；`mobile-release.yml` 强制 Android 正式签名校验及 `platform=all` 双端成功门禁，杜绝同标签重跑旧产物掩盖构建失败。

### 全站检索系统深度重构与各检索页修复

- **修复单字与标题作品被正文匹配挤出结果**：重构 `apps/web/src/server/queries/search.ts`——为作品、评议、书评、展厅与共读章节全部补齐「精准标题 → 前缀标题 → 标题包含 → 章节/作者 → 摘要/正文」相关性分级排序；作品分组在 SQL 层按 `w.id` `ROW_NUMBER()` 去重后再 `LIMIT`（防止多章长篇独占槽位），并放宽署名子查询以显示已全员揭面的历史未认领作者；`/search` 全页每组上限提升至 `24` 条；下层作品目录（`search-directory.ts`）正式接入 `?q=` 关键词过滤与标题优先排序。
- **修复活跃用户主页漏检与全角标点失配**：`searchAuthorsGroup` 接入 `users` 活跃主页检索（支持按 `profile_nickname`、`public_profile_slug`、`profile_merged_slugs_json` 与公开简介查找，不再要求必须有公开作品，同时严格不查私密登录 `username`、不泄露未揭面盲审笔名，并对 JSON 列加 `json_valid()` 守卫），并与已认领笔名智能合并去重；保留原始全角标点与 NFKC 双匹配（解决 `样例（丙）` 等全角名称检索失配）；修复 FTS5 `buildSearchMatchExpression` 将单句内 `_s_` 哨兵误输出为独立 `MATCH` 项导致全库误命中的 P0 缺陷。
- **检索界面与全站辅助搜索补齐**：`/search`（`SearchDirectoryClient`）补齐结果副标题 `subtitleMeta`、剧透折遮开关、`directory.filter` 导航同步与字数区间 `NaN` 防护；`SearchModal` 修复 180ms 防抖期回车/方向键误跳转陈旧结果并补 IME 组合态守卫；共读内检索（`reading/search.ts` & `TocOverlayDrawer`）改查实时 `users.profile_nickname`（消除旧昵称侧信道）、补 `total_chapters` 守卫、修复 16 次匹配后截断与切书卡死加载态，并支持气泡 `?p=<idx>#bubble-<ref>` 直达；修复展厅/合集/时光机清除筛选后输入框残留、时光机防匹配 HTML 标签源码并加 `LIMIT 500` 有界查询，以及后台成员搜索空态文案区分。

### 提问箱找人页「直接选择作者」下拉选单

- **新增作者下拉选择功能（`/askbox?mode=person`）**：在 `packages/contracts/src/dto/askbox.ts`、`apps/web/src/server/askbox/{targets,page}.ts`、`apps/web/src/config/{askbox-copy,copy-atlas}.ts` 与 `apps/web/src/components/askbox/AskboxFind.tsx` 新增 `peopleDirectory` 与语义化 `<search>` + `<select id="askbox-person-picker">` + 显式「前往提问」提交钮（附公开笔名与「暂停收信」状态，跳转并保留「找人」返回模式），遵循无障碍与移动端 16px 防缩放规范；同步为 `/askbox` 找文章补齐标题相关性排序，并修复查看暂停收信作者时未渲染 `作者已暂停收信。` 提示的问题。

### 全站隐形/空白填充符防线与笔名认领安全修复

- **新增共享可见文本校验（`packages/contracts/src/text-validation.ts`）**：统一封堵普通空格、全角空格、韩文隐形填充符（`U+3164`）、盲文空白（`U+2800`）、零宽字符（`U+200B` 等）、控制符与双向覆写（Bidi RLO）绕过，同时完整兼容合法 Emoji 昵称（如 `示例乙🌦️`），接入全部笔名、认领（`claims.ts` / `ClaimsFormClient`）、代收稿（`intake.ts`）、个人资料（`account-profile.ts`）、自由署名评议与正文 Schema；为历史存量隐形署名提供安全可见回退标签（初版为 `空白署名`，后统一精简为 `空白`）。
- **修复笔名合并后历史认领未降级 P0 缺陷**：修正 `apps/web/src/server/works/pen-names.ts` `mergePens()` 中不匹配的正则，将 `[PS_CLAIM_V1:legacy:...]` 准确改写为 `[PS_CLAIM_V1:work_first:...]`，杜绝后续 `rollback_legacy` 剥夺目标笔名归属权；同步收紧 `approvePenNameClaim` 并发认领驳回匹配。

### 全仓安全、缓存、前端交互与移动端/CI 加固

- **隐私与后端治理修复**：`backup/bundle.ts` 主权公开归档剥离 `work_drafts`、`auth_rate_limits`、`action_rate_limits`、`invite_codes`、`notifications`、密码重置与 RSS 令牌哈希及 `private_self` 私密笔记；`reading/queries.ts` 共读进度矩阵改用 `profile_nickname`（不再暴露登录名 `username`）；`reviews/write.ts` 评议附言校验 `wa.is_revealed = 1` 及全员揭面；`api/admin/works/[slug]/authors/route.ts` 对齐 `moderation`/`members` 权限；`api/reading/[slug]/recent-bubbles` 补单条剧透揭示限流；`reading/bookmarks.ts` 200 条上限事务化防 TOCTOU；`works/publish.ts` 删章同步清 FTS 与非作者目录保同步；`salon/actions.ts` 缓存失效统一改为 `{ expire: 0 }` 并刷新 `salon:folios`；`reading/admin.ts` 修复删章/合并/调序进度映射、合并标题转义与 FTS 重建；`events/queries.ts` 盲审多轮排序保轮次序并防御性屏蔽晋级签；`events/cron.ts` 排除已归档活动提醒；修复 `scripts/apply-library-corrections.ts` `event_submissions` SQL 错参。
- **前端交互修复**：修复 `EmptyRoomClient` `#room=` 分享链接预览响应解包 P0 缺陷、`WorkStudioEditor` 斜杠菜单闭包/`Enter` 插入/外点与 44px 移动关闭/`beforeunload` 防丢稿与 CSS 预览竞态、`PaperDrawer`/`PaperDialog` 拖选误关、`WorkHoverPreview` 切换账号清缓存与滚动残留、`SelectionFloatBar` 异步 `toggle` 竞态、`BubbleNotesDrawer` 默认账号选择与 ARIA 键盘导航、`ExcerptShareDialog` 原生判定水合、`EditorialHeader` 登出未读清零与离线清共读缓存、`ReviewSilkCanvas` 弹窗 `Escape` 穿透及错误页过早硬刷新。
- **移动端离线与 CI/运维加固**：`.github/workflows/mobile-release.yml` 消除输入脚本/算术注入并收敛全局权限为 `contents: read`；`offline-cache.ts` 校验写入失败并修复无 IndexedDB 时清空原生 `index.json`；`OfflineShelfClient` 校验相对跳转路径；`/api/app/version` Atom 回退移除未校验下载 URL；`apps/mobile/scripts/build-shell.mjs` 补 `localStorage` 容错、CSP、暗黑阅读纸色 CSS 优先级，由双端同步脚本重建离线壳；`MainActivity.java` 增离线错误页防死循环保护；修复 `disaster-backup.yml` 尾斜杠与成都冷备 `README.md` 文件属主标志。
- **归档文档**：全仓遍历与修复证据详见 [sitewide-audit-2026-12-20/report.md](docs/specs/sitewide-audit-2026-12-20/report.md)，新增回归测试 `tests/sitewide-audit-regressions.test.ts`（首轮记录为 145 个测试文件、2,434 条用例通过）。

---

## [2026-12-19] 独立主域名 `powlshaw.com` 国内直连上线、Cloudflare 代理加固与 `app-v0.2.4`

### 独立主域名切换与免备案国内直连基础设施

- **主域名正式切换至 `https://powlshaw.com`**：完成 `powlshaw.com`（主域）与 `www.powlshaw.com`（`308` 永久重定向至裸域）在 Vercel 的绑定与源站证书签发，更新生产环境变量 `NEXT_PUBLIC_SITE_URL=https://powlshaw.com`，全站 `robots.txt`、`sitemap.xml` 与 RSS（`/feed.xml`）均输出规范新域名。
- **Cloudflare 边缘代理与零改写安全配置**：启用 Cloudflare `Full (strict)` 全链路严格加密代理实现中国大陆免代理直连；关闭 Cloudflare 默认的电子邮件混淆（Email Address Obfuscation）与 Web Analytics 脚本注入，消除与破晓严格每请求 CSP `nonce` 及 React 19 水合的冲突；同步为生产 R2 桶（`powlshaw-staging`、`powlshaw-media`）补充 `https://powlshaw.com` CORS 授权，确保传图与附件上传畅通。

### 服务端代理安全与真实访客 IP 限流修复

- **修复 Cloudflare 代理下共享边缘节点限流桶隐患**：在 `apps/web/src/server/auth/tokens.ts` 中新增 `isCloudflareProxyIp()`（内置 Cloudflare 官方 15 个 IPv4 与 7 个 IPv6 回源 CIDR 网段）。在平台可信前提下（`VERCEL=1`），仅当平台覆写的对端 IP（`x-vercel-forwarded-for` / `x-real-ip`）真实落入 Cloudflare 官方网段时，才解包并校验 `cf-connecting-ip` 提取真实用户 IP；直连 `powlshaw.vercel.app` 伪造 `cf-connecting-ip` 仍被彻底忽略（配套补齐 `tests/r3c-malformed-and-guards.test.ts` 红队回归测试）。

### 移动客户端主域名迁移与覆盖升级优化（`app-v0.2.4`）

- **全端默认地址切换与 `www` 对等留内跳转**：将 `apps/mobile/capacitor.config.ts`、`apps/mobile/scripts/build-shell.mjs` 与 `.github/workflows/mobile-release.yml` 默认站点统一改为 `https://powlshaw.com`；Capacitor `allowNavigation` 与站内 `NativeAppBridge` 同步支持主域与 `www.powlshaw.com` 对等放行，避免应用内跳转 `www` 时误弹外部系统浏览器。
- **老版本覆盖升级自动迁移**：原生离线中心 `getActiveServerUrl()` 自动识别并清理历史默认地址 `https://powlshaw.vercel.app`，老版用户覆盖安装后无需手动重置即自动直连 `https://powlshaw.com`，并升级断网诊断文案；同步将 `apps/mobile/package.json` 与 `/api/app/version` 回退版本升至 `0.2.4`（并在 `b7ef97d` 扩展版本更新摘要截断上限、补齐 Prettier 格式检查）。

### GitHub 仓库主页与工程记录同步

- **GitHub 仓库元信息更新**：将仓库主页地址由旧 `https://powlshaw.vercel.app` 切换至 `https://powlshaw.com`，同步刷新仓库简介覆盖双轨共读、独立提问箱、时光机与离线跨端客户端能力。
- **全仓文档基线纠偏**：同步更新 `README.md`、`AGENTS.md`、`docs/specs/mobile-app/spec.md`、`docs/superpowers/specs/v6/00-master.md`、`docs/agents/domain.md` 与 CI 注释，统一修正过时的 `51 表` → **`53 表（45 活跃 + 8 休眠）`**、`576 项` → **`776 项`**对比度审计、旧网页/阅读纸色命名、旧 `powlshaw.vercel.app` 默认地址、旧 `macos-latest` iOS 节点描述与 `/lab` 6 项实态，并补齐 `app-v0.2.1–v0.2.4` 规格与摘要记录。

---

## [2026-12-19] 全站文案系统打通、阅读抽屉重构、移动端与双端客户端深度优化（`app-v0.2.3`）

### 全站文案后台补齐、运行时断链修复与纸色直白重命名

- **修复扩展文案后台保存不生效的断链问题**：全站 23 组扩展文案（涵盖阅读纸色、移动端/离线书架、时光机旧站、评议、共读、展厅、创作台、提问箱、个人主页与后台工作台）全部接入运行时 `useExtraCopy()` / `getResolvedExtraCopyCached()`，在 `/desk/admin/copy` 修改任意文案后即刻在前台生效。
- **补齐遗漏文案组与清理 AI 装饰性文艺文案**：将 `READING_PAPER_COPY`（含字体预览样句、10 种阅读纸色名称与说明、行距标签）、`MOBILE_APP_COPY` 与 `TIME_MACHINE_COPY` 纳入后台可视化文案图谱；统一将扉页默认回退短句池切换为《抽取库》12 句，并清理 AI 填充的装饰性文艺功能文案（保留原有文学典故与引文）；修复服务端 3 处过期术语与内部字段泄露。
- **阅读纸色与深色四案网页底色精确重校**：
  - 昼夜开关简化为「浅色 / 深色」；阅读纸色重命名为直白色名与简明说明（浅色：`纯白 / 米白 / 浅绿 / 浅灰 / 暖黄`；深色：`深灰 / 暖黑 / 墨绿 / 深蓝 / 纯黑`），排印样句改为可后台编辑的「字体预览」；
  - 网页底色补齐独立深色名称与色块下方短标签（浅色：`暖白 / 浅米 / 冷白 / 纯白`；深色：`暖灰 / 深灰 / 冷灰 / 纯黑`），并在维持原有色温方向的前提下通过 CIEDE2000 色度学微调拉开克制、可辨识的深色区分度（776 项对比度门禁 0 违规）。

### 阅读页面抽屉与浮层跨屏重构

- **桌面/平板阅读设置不再占满大半屏**：`BookShellFrame` 在 `>= 640px` 下将 `[ ⋯ ]` 由全宽 `82svh` 底部抽屉重构为顶栏锚定紧凑浮层（宽 `≤ 296px`、高自适应不超 `70svh`，并去掉与 `[ 纸色 · A ]` 重复的纸色/字号控件）；手机端（`< 640px`）保留紧凑双列操作底部抽屉（`≤ 70svh`）。
- **多端抽屉比例、触屏碰撞与键盘遮挡修复**：收束目录抽屉与批注抽屉在不同断点下的宽度比例；修复触屏下 `.ps-icon-action` 写死 `width: 44px` 导致 `[ 纸色 · A ]` 撞上相邻按钮的问题；给纸色浮层补齐 `max-height` 滚动与双侧视口边界夹紧；重构手机端批注抽屉为固定头尾弹性布局并自动聚焦输入框，避免软键盘遮挡提交按钮；给 `PaperDialog` / 书摘图弹窗补齐顶部固定关闭栏与内层滚动，修复 iOS Safari/WKWebView 复制书摘图片失效问题。

### 移动端网页与双端 APP（Android / iOS）深度优化

- **根治 Android 巨型 Logo 遮挡与下拉菜单撑高**：移除 `apps/mobile/android/.../values/styles.xml` 中 `AppTheme.NoActionBarLaunch` 的 `android:background="@drawable/splash"`，彻底消除系统选词浮窗与 `<select>` 下拉项继承启动图背景并被撑高的故障；同步补齐 `colors.xml` 缺失主题色，移除 `capacitor.config.ts` 中与 `SystemBars` 冲突的 `Keyboard.resizeOnFullScreen`。
- **修复移动端布局挤压、遮挡与交互痛点**：修复 `/desk/admin/reading`、`/desk/admin/bulletins`、`/desk/admin` 三处列表卡片左列 1 字竖排挤压；封顶全站 5 处嵌套评论/回复树移动端缩进；修复空房间 PNG 导出被 CSP `connect-src` 拦截的问题；精简 APP/PWA 顶栏（隐藏重复「目录 ☰」与窄屏「返扉页」）、收束工作台移动端双层导航为单行横滑标签、重构手机端写作台（取消顶部双层粘性挤占、新增手机/平板预览切换、斜杠菜单防溢出与手机章节调序）；统一防 iOS `< 16px` 输入框自动放大、修复底部导览与「回到顶部」/ 评议底栏 / 合订本坞 / 离线横幅碰撞及下拉刷新误触。
- **双端原生壳安全与实时检查更新**：修复原生 `offline.html` 反射型 XSS、`MainActivity` 返回键与自定义镜像持久化逻辑；为 iOS `SceneDelegate.swift` 补齐动态深浅底色、`-999` 取消容错、502–504 网关离线切换与自定义镜像代理；升级 PWA `sw.js` 为 `v2` 并为非哈希静态资源启用后台更新；重构 `GET /api/app/version`（支持 `?fresh=1` 即时绕过缓存、跳过元信息行精准抽取更新亮点、按 Semver 选最新版本并增加免限流 `releases.atom` 实时兜底）与更新弹窗实时展示最新更新日志；将 `mobile-release.yml` 默认 iOS 构建节点切至 `macos-15-intel` 并增加 `macos-15` 自动兜底，确保双端安装包稳定挂载至 GitHub Release。

---

## [2026-12-19] 阅读色板重校解耦、共读体验重构、全站安全治理（53 表）与 `app-v0.2.2`

### 阅读页面配色重校与底色独立解耦（方案 A · 清浅素纸×低眩光夜砚）

- **恢复网页底色与阅读纸色独立分离**：移除全局外围覆盖 `[data-reading-outer="true"]`，恢复网页外框四案素纸（`--bg-page`）与书页正文容器（`[data-reading-surface="true"]`）独立控制；`PaperSchemePopover`（「纸色 · A」）恢复「阅读纸色」与「网页底色」双区并列明面展开，保持字号与三档行距（紧凑 `1.68` / 标准 `1.92` / 舒朗 `2.16`）完全不变。
- **10 套光学护眼色板经 CIELAB / APCA / WCAG 2.1 全量重校**：
  - 昼间 5 色：**素白**（`#FFFFFF`）、**暖宣**（`#FAF5EA`）、**竹露**（`#EFF6F1`）、**云笺**（`#F1F2F3`）、**茶笺**（`#F5EEE0`）；
  - 夜间 5 色：**玄墨**（`#1C1A18` 配防散光柔白墨 `#E4DFD6`）、**暖炭**（`#221E19`）、**松烟**（`#1A211E`）、**暮砚**（`#1D2024`）、**静夜**（`#151514`）；
  - 同步更新 `apps/mobile/scripts/build-shell.mjs` 原生离线阅读器色板，776 项 `verify-tokens-contrast.mjs` 对比度校验 0 违规。

### 阅读顶栏精简与锁隐、整章/划线批注单模解耦与已读翻章优化

- **阅读顶栏去杂减负与可切换隐藏**：统一面向共读阅读室（`/reading/[slug]/[chapter]`）与原创作品阅读页（`/works/[slug]*`）重构 `BookShellFrame` 顶栏——移除重复内联 `A- 17px A+`，将「防剧透锁 / 正文批注显隐 / 离线保存」等低频设置收进 `[ ⋯ ]` 阅读工具抽屉，主栏仅留「返回 · 目录 · 章节名」与「划线批注 · 书签 · 纸色·A · 昼夜 · [ ⋯ ] · 隐藏」；新增跨端生效的「隐藏顶栏」开关（跨章持久化 `ps_book_header_hidden`，隐藏后零 CLS 且仅在右上角留一枚极简「展开顶栏」浮标，彻底杜绝桌面与平板临界宽度拥挤重叠）。
- **整章批注章尾气泡化与单模纯净抽屉**：在章节正文末尾卷尾花饰（`❖`）下方增设克制的「整章批注水滴印记」（零评论墙侵入书页），点击直达抽屉「整章批注」单模视图；重构 `BubbleNotesDrawer` 为极细底线 Tab 单模切换（「划线批注 | 整章批注」一次仅渲染一类批注与对应发表框，彻底消除点段落水滴时顶部常驻整章块造成的视觉杂乱）；`/reading/[slug]/annotations` 全部批注页同步升级为「全部 / 仅划线 / 仅整章 / 仅我的」四筛与卡片类型标牌，并补充分页与防剧透掩码。
- **已读 / 未读章节导航优化**：共读阅读室已标记过已读的章节底部清爽显示「下一章 →」（直接跳转、避免重复写库），仅未标记首次阅读的章节显示「标记本章已读并进入下一章 →」。
- **共读离线缓存登出清理**：保留共读章节离线缓存便利，同时在登出时自动清理本地共读缓存条目（`kind === "reading"`）。

### 划词浮条顶层化、共读书签与防剧透检索

- 重构 `SelectionFloatBar` 为原生顶层 `popover="manual"`，新增统一 `--z-*` 层级令牌（回收 `WorkHoverPreview` 至 `135`），支持选段锁存、外部 `hidePopover()` / 返回键状态同步、弹窗互斥收起与眉栏快捷「选段操作」入口。
- 新增迁移 `0010_reading_bookmarks.sql`（`reading_bookmarks` 表，配套限流、原子 `ON CONFLICT` 写入与 200 条/书上限），实现 Web / Android / iOS 跨设备书签与备注同步；新增 `GET /api/reading/[slug]/search?scope=text|bubbles`（SQL 级防剧透过滤、零标题/摘录泄露）；`TocOverlayDrawer` 升级为「目录 / 书签 / 检索」三标签抽屉（含 `AbortController` 竞态保护与完整 ARIA 键盘导航）。

### 全站治理安全加固与后台操作审计（53 表）

- 新增数据库迁移 `0011_admin_audit_logs.sql`（全库升至 **53 表**），集中记录账号状态变更、密码重置码签发、作品署名绑定/解绑/改名、认领审批/回滚、共读拆章/下架与活动状态治理日志；主权公开归档同步剥离 `admin_audit_logs` 与 `reading_bookmarks`。
- **共读与上传安全防线**：`sanitizeEpubHtml` 替换为真实 HTML5 解析器 `sanitize-html`（启用 `recognizeSelfClosing` 并拦截未加引号属性 XSS、内联样式与 `.svg`）；`processImage` 与 `inspectZip` 补齐 SVG 与 ZIP64 炸弹拦截；`authorizeUploadTarget` 封堵非本人私人草稿、未揭面盲审稿与活动利益冲突上传；`readingGateSql` / `isChapterUnlocked` 严格校核 `status = 'concluded'`；后台章节调序与合并同步重算 `reading_bookmarks`、`completed_chapters_json`、`max_spoiler_chapter_index` 与 `margin_bubbles.paragraph_index`。
- **评议、后台与账号治理修复**：修复 `bindPublicJudgeProfile` 写入 `judge_persona_alias` 导致普通成员越权进入活动编务提问箱的问题；补齐 `adminAssignWorkAuthor` 的 `members` 权限校验、禁自指派及冲突认领清理；修复 `registerWithInvite` 漏写 `profile_nickname` 与保留路由名 `me` 抢注；`changePassword` 改为事务内原子轮换会话令牌；`resetPassword` 拒绝封禁/停用账号；`mergePenNames` 自动转换历史整笔名认领以防回滚误伤主笔名作品；旧笔名回滚清理 RSS Token、简介与 `askbox_author_id`；升级私密通知 RSS 令牌至 256-bit 并支持一键吊销；补齐资料/头像/笔名/提问箱/书签/RSS 写接口限流与已读通知千条上限保留顺序修复（保留最新 1000 条）。

### 第 8 届破晓 · 交换写作补遗与占位昵称修复（现网已原子落库）

- 事务化重构 `scripts/winter-2025-errata.ts` 并完成现网落库：拆分「原文（17 篇）」与「交换稿（17 篇）」双赛道；补录《列车到站》《南方》《爆炸吧学园！绝望高中生的触底反击！》《旧日重现》4 篇交换稿（全集 30 → 34 篇）；将 19 条核实错挂评议无损迁回对应交换稿并补齐《墙》遗漏的 4 条评议（共 113 条，100% 重建作品与评议 FTS5 索引）；保留 `新城` 等线上既有认领关系，将《列车到站》归属至 `fact1647293065`（达拉然），写入合规 `errata_log_json`。
- 新增并执行 `scripts/repair-default-nicknames.ts`，一次性修复现网受历史注册缺陷影响的 8 个 `破晓读者·*` 默认占位昵称账号。

### APP 自动更新与 GitHub Releases 入口（`app-v0.2.2`）

- 新增 `GET /api/app/version`（`connection()` + 短缓存解析 GitHub 正式 `app-vX.Y.Z` Release、校验仓库域名并安全回退），客户端新增 `AppUpdateDialog` 与 `getNativeAppVersion()`（启动静默检测、24h 节流、精准区分 Android Web/APP 与 iOS），同步在目录抽屉、页脚 `Colophon` 与原生离线中心（`offline.html` 外链调用 Capacitor `Browser.open`）提供常驻入口，递增 `apps/mobile/package.json` 至 `0.2.2`。

---

## [2026-12-18] 阅读纸色系统、文学时钟重构与移动客户端 `app-v0.2.1`

### 阅读页面独立纸色系统（昼 / 夜 10 套方案）

- **解决阅读书页切素纸始终纯白的问题**：新增严格限定于阅读容器（`[data-reading-surface="true"]`）的独立阅读纸色系统，覆盖原创作品阅读页（`/works/[slug]*`）、共读阅读室（`/reading/[slug]/[chapter]`）、离线书架阅读器（`/offline`）以及 APP 原生离线中心（`offline.html`）；非阅读页面完全维持原有全局四案素纸（`washi / porcelain / dawn / gallery`）逻辑不变。
- **10 套光学护眼阅读纸色 × 昼夜独立记忆**：
  - 昼间 5 色：**素白**（`#FFFFFF`）、**暖宣**（`#F7F1E3`）、**竹青**（`#EBF2EC`）、**雾灰**（`#ECEEED`）、**茶笺**（`#EFE5D3`）；
  - 夜间 5 色：**玄墨**（`#1C1A18`）、**暖炭**（`#231E18`）、**松烟**（`#16201B`）、**靛夜**（`#161C24`）、**极夜 OLED**（`#0B0B0A` 配低眩光柔白字 `#D8D4CC`）；
  - 昼间与夜间阅读纸色分开独立持久化（`ps-reading-paper-day` / `ps-reading-paper-night`）并接入 `THEME_INIT_SCRIPT` 预渲染防闪烁初始化（同步更新 `phase0-csp.mjs` SHA-256 授权哈希）；全部 10 套纸面的正辅字、边框、红印、气泡与高亮底色均纳入 `verify-tokens-contrast.mjs` `culori` WCAG 2.1 自动对比度门禁（776 项校验 0 违规）。
- **双区切换弹层与装帧优先级**：阅读页沿用原「底色」入口，在桌面弹层与移动端工具抽屉内清晰分为「阅读纸色」（上区）与「网页底色」（下区）；含作者自定义纸色装帧（WorkSkin）的作品默认尊重作者装帧，切换「标准」后即按读者所选阅读纸色渲染。

### 文学时钟全库重挖与零跨时错配优化

- **根治未命中时高频展示跨时段「一点」句子的问题**：升级 `tools/legacy-migration/src/literary-clock.ts` 提取器并面向全站 694 篇已公开作品全量重建 `apps/web/src/lib/server/literary-clock.json`（从原先 173 篇 / 800 条含 490 条「一点」积压升级为 **381 篇公开作品 / 905 条均衡语料**，覆盖全部 24 小时与 8 个自然时段，同时保留「镜子时」「一点」等中文双关趣味且对高频词分槽限额，并剔除纯日期日志头、补全「晚间/早上」等上下文上下午解析）。
- **三级按时匹配引擎（零跨时矛盾）**：重构 `selectClockQuotes()`，按「① 精确时刻/时辰 ±15 分钟（无前缀 1–11 点支持 12 小时制双窗命中） → ② 当前所属十二时辰与 8 个自然时段意象（深夜/破晓/清晨/上午/正午/午后/黄昏/入夜） → ③ 无时刻冲突静态兜底」逐级匹配，彻底消除将 `01:00` 的「一点」跨时段拿去兜底的现象；前端 `LiteraryClockWidget` 同步校准为整分边界刷新。

### 移动客户端（`app-v0.2.1`）

- `apps/mobile/scripts/build-shell.mjs` 原生离线阅读器同步接入 5 昼 + 5 夜阅读纸色选择条（共享独立昼夜偏好键），并升级客户端版本至 `0.2.1`。

---

## [2026-12-18] 移动客户端 `app-v0.2.0` — 崩溃根治、双轨离线阅读与弱网体验重构

### 致命故障修复

- **修复真机 APP 根布局崩溃循环（P0）**：排查 Capacitor Android/iOS 原生注入脚本（`JSExport.java` / `native-bridge.js`）发现 `window.Capacitor.Plugins.App.addListener` 同步返回普通对象 `{ remove }` 而非 `Promise`，此前直接链式调用 `.then()` 导致 `NativeAppBridge` 在 `RootLayout` 同步抛出 `TypeError` 并触发 `global-error.tsx` 死循环；现封装 `addCapacitorListener` 统一兼容同步与异步句柄，并为 `NativeAppBridge` 套上独立 `NativeBridgeErrorBoundary` 彻底隔离原生桥接异常。
- **修复错误页重试按钮无反馈（P0）**：全面升级 `apps/web/src/app/global-error.tsx` 与 `error.tsx`——点击「重试」立即切换为加载态并给出无障碍状态提示，若 `reset()` 无法恢复则自动执行硬刷新兜底；同步补齐安全区避让、昼夜模式自适应、「强制刷新」、直达「离线书架」与 APP 内「切换线路 / 离线中心」入口。
- **修复 Android 业务 403/404 页面被误拦截（P1）**：在 `apps/mobile/android/.../MainActivity.java` 定制 `BridgeWebViewClient`，仅在真实网络层失败或上游网关异常（`HTTP 502–504`）时跳转离线中心并附带诊断错误码，不再劫持站点自身的 `403`（盲审门禁）与 `404` 页面。

### 离线阅读缓存与离线书架

- **双轨离线阅读缓存（IndexedDB + 原生沙盒文件系统双向同步）**：
  - 在公开作品阅读页（`/works/[slug]*`）与已解锁共读章节页（`/reading/[slug]/[chapter]`）自动留存最近 30 篇阅读记录（可在离线书架开关或一键清空），同时在阅读眉栏与移动端工具抽屉新增一键「离线保存 / 已离线保存」钉选按钮；
  - 严格遵守 V6 盲审与共读防剧透底线，仅缓存服务端已合法下发给当前读者的正文与公开/匿名舞台署名，绝不越权预拉未解锁章节；
  - 新增 `/offline` 离线书架页与内置素纸阅读器（支持 `A-` / `A+` 字号调节与昼夜素纸），在 Capacitor APP 内同步镜像写入 `Directory.Data/offline-library/`，确保**彻底断网冷启动也能在本地离线中心直接翻阅全部已缓存篇目**。

### 弱网体验与连接优化

- **交互式原生离线中心与线路切换**：重写 `apps/mobile/scripts/build-shell.mjs` 生成的 `offline.html`，提供实时连通测速（7 秒超时诊断与耗时反馈）、错误原因解析、自定义 HTTPS 镜像地址持久化切换（`MainActivity` 单域安全放行）以及内嵌离线书架阅读器。
- **安全静态资源 Service Worker（`/sw.js`）**：严格仅缓存 `/fonts/*`、`/_next/static/*`、`/brand/*`、`/plates/*`、`/textures/*` 及 manifest 等公开静态资源，大幅降低弱网下中文字体分片重复下载耗时；绝不缓存 `/api/*`、私密路由、登录态或含动态 CSP Nonce 的 HTML。
- **弱网视觉反馈**：新增顶部 `2px` 朱砂路由加载进度丝线（语义化 `<progress>`，尊重 `prefers-reduced-motion`）以及非阻塞断网/切网状态横幅（监听浏览器事件与 Capacitor `Network` 插件）。
- **iOS 防白屏打磨**：`SceneDelegate.swift` 为 `WKWebView` 补齐昼/夜原生底色，消除深色模式下冷启动白闪。

### 文档与仓库主页

- 同步更新 GitHub 仓库描述与 Topics，重写 `README.md` 展示最新 V6.0+ 项目进度，并建立本 `CHANGELOG.md`。

---

## [2026-12-18] 移动客户端首版 `app-v0.1.0` — Android / iOS 容器封装与自动化发布

- 新增 `apps/mobile/`（Capacitor 8.7.1 + 官方 9 项插件），生成 Android SDK 36 与 iOS 15+ Swift Package Manager 原生工程。
- 新增 `apps/web/src/app/manifest.ts`、`viewport-fit=cover`、全站 `--safe-area-*` 令牌与仅在 APP / PWA 独立模式呈现的 5 项素纸底部导览栏（`AppBottomNav`）。
- 补齐四案素纸 × 昼夜系统状态栏同步、Android 预测性返回、iOS 边缘右滑返回、外链系统内嵌浏览器隔离，以及 D88 书摘图与空房间明信片的原生系统分享/存相册能力。
- 新增基于 `brand-mark.svg` 与 `sharp` 的全平台图标与昼夜启动屏自动生成脚本（PWA、Android 13+ Adaptive/Monochrome、iOS 18 昼/夜/着色图标）。
- 新增 `.github/workflows/mobile-release.yml` 并配置专用 Android 4096-bit Release 签名密钥，实现 `app-v*` 标签自动云端编译并上传 GitHub Releases（`38ed6ec`、`47f0f1e`）。

---

## [2026-12-17 – 2026-12-18] 时光机 `/past` 复古 WordPress 档案馆

- 新增门廊时光机触发器与 `/past` 复古 WordPress 档案路由（含按年月归档、分类树、旧文阅读与隐私页），保留 2017–2021 破晓早期历史档案风貌（`2479fd1`）。
- 升级 B1 扇形图标、编年跃迁转轮、R1 复古主题、H1 锚点聚焦，并修复返回门廊时的 `Activity` 过渡遮罩问题（`a769103`）。

---

## [2026-12-17] V6 现网基线对齐与 `D87–D91` 综合落地

- **共读多本并行与流式拆章（`D87`）**：`/reading` 主栏并列展示全部「共读中」与「报名中」书目；后台 `/desk/admin/reading` 支持 `.epub` / `.txt` / `.md` 流式拆章（含嵌套 NCX/NAV 解析、编码自动探测与章节校对面板），并加固防跨书覆写（`61e639a`、`1dcd4f0`）。
- **书摘图分享与共读最新批注（`D88`）**：共读室与原创阅读页上线微信读书风格 4 套破晓版式 2× DPR 书摘图弹窗（素纸刊页 / 朱砂批笺 / 墨砚夜读 / 竖排诗笺），书目页展示最新同读共享批注并做服务端防剧透折遮。
- **活动收稿与评议开关全局生效（`D89`）**：前台投稿与写评入口对全员严格执行 `intake_open` / `review_open`，当期页新增直达预选活动的「前往投稿」入口。
- **FOLIOS 长篇分章一体化创作（`D90`）**：`/desk/editor` 完善多章节侧栏、自动初始化首章防丢稿、章节管理与单事务原子发布。
- **多轮常规活动合并归档与转轮校准（`D91`）**：支持 `parent_event_id` 归并多轮活动并在全系列结束后合并呈现「轮次 → 组别」与晋级 `<Stamp>`，校准当期 `CycleWheel` 紧凑顶对齐。

---

## [2026-12-14] 独立提问箱、多级回复、可视化文案图谱与移动端打磨

- **独立提问箱 `/askbox`（`D86`）**：上线账号级投递、同意与可见性控制、站内信提醒、提问箱阅读器与发信器，并将公开信件投影至文化备份（`0d1a015`–`ec158da`）。
- **全站解除单层回复限制**：作品评论、共读气泡、展厅回复与评议附言全面支持多级回复树（`a801388`）。
- **工作台与社区体验增强**：分离 `/desk/works` 与 `/desk/bookshelf`；上线认领撤销与未使用笔名清理、管理员作品管理面板、编辑器吸顶工具栏、FOLIOS 个人合集、文学时钟、可视化全站文案图谱（`/desk/admin/copy`）以及移动端排版与签名精修（`39551dd`、`c967640`、`9e01bc7`）。
- **自定义活动赛道与转轮精修**：支持策划者录入并复用自定义赛道分类，打磨当期转轮焦点、轮次编号与响应式布局（`3067e2d`–`8021613`、`01772ad`–`8365597`）。
- **存储与 EPUB 健壮性**：R2 预签名 URL 统一路径风格对齐 CSP；从 ZIP 中央目录精确探测 EPUB/OOXML MIME（`118c64f`、`bde13c9`）。

---

## [2026-12-13] V6 现网修订（`D76–D85`）与文案/评议收束

- 落地 `D76–D85` 优先修订：活动五态自由切换、逐篇公开/揭名、不可降级超管 + `user_grants` 权限（51 表架构）、自由笔名与一稿多投、每账号唯一 `/authors/<主页名>` 与月窗双环圆头像、按批代收稿、展厅 `/salon/folios` 首栏化、风羽丝线评议与自由署名强隔离。
- 清理退役旧版评议长度分档与排名列、接入全站实时文案覆盖校验并完善空房间移动端触控控件（`bd21a19`–`6ceb56e`）。
