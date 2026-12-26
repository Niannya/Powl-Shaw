# 破晓（PowlShaw）全平台阅读器 V3 · Tauri v2 五端技术架构、原生 API 契约与升级实施总案

> **文档状态**：`Status: draft (2026-12-25)` · **设计阶段产物（未修改任何业务代码）**
> **联合审定**：Antigravity × Codex（`GPT-6.3-Astra` · Fast · `full-access` 只读架构核验）
> **配套产品视觉总纲**：[powlshaw-v3-product-and-visual-design.md](./powlshaw-v3-product-and-visual-design.md)
> **仓库基线**：`e:\Tzimtzum\powl-shaw\powlshaw`（`main@8c2989c` · `v0.3.0` · 服务端迁移 `0015` · 63 表）

---

## 1. Tauri v2 五端工作区与 Rust 原生层架构

### 1.1 五端统一架构拓扑

采用 **Tauri v2（Rust 原生壳）+ 共享 React 19 / TypeScript / Tailwind v4 前端 + 补丁版 MIT `foliate-js`**，一套代码覆盖 **Android / iOS / Windows / macOS / Linux** 五端，彻底拆除 `PowlShawCommunity/2` 副 WebView 与网页登录回跳。

```mermaid
flowchart TB
    subgraph UI["五端共享前端 (React 19 + TS + Tailwind v4)"]
        Shell["四栏主壳: 书架 / 共读 / 破晓 / 我的"]
        ReaderUI["阅读器 UI: 悬浮 HUD + SelectionDock + 抽屉"]
        Controller["TrustedReaderController (共享 TS + 补丁版 MIT foliate-js)"]
    end

    subgraph Rust["Tauri v2 Rust 原生核心层 (Cargo Workspace)"]
        Cmd["IPC Commands & Capabilities 门禁"]
        DB["db: rusqlite bundled >=3.45 (双分区 + FTS5 + secure_delete)"]
        Imp["importer: 8 格式流式导入 + 真封面/元数据 + 文件夹监听"]
        Host["reader_host: psreader:// 自定义无脚本资源协议"]
        Sync["sync_byos: WebDAV / S3 / GDrive / OneDrive (.ndjson)"]
        Key["keystore: 五端安全密钥链 + 应用锁凭据"]
        Api["api_client: 白名单 /api/mobile/* Bearer 通道"]
        Mig["migration: Capacitor v0.3.0 无损迁移 + 三因子清演示"]
    end

    subgraph Plat["平台原生适配插件"]
        And["Android Kotlin: SystemChrome / Edge-to-Edge / Back / 音量键 / SAF / 16 KiB"]
        IOS["iOS Swift: SystemChrome / Keychain / Security-Scoped Bookmark"]
        Desk["Desktop Rust: 融合标题栏 / 文件监听 / 快捷键"]
    end

    Shell --> Cmd
    ReaderUI --> Controller
    Controller --> Host
    Cmd --> DB & Imp & Sync & Key & Api & Mig
    Cmd --> And & IOS & Desk
```

### 1.2 仓库目录与过渡治理策略

为避免迁移期双份前端代码漂移，同时保留 `v0.3.0` Capacitor 可构建基线用于**真机覆盖升级实测**：

- **阶段过渡方案**：在 `apps/client` 搭建全新的 Tauri v2 + React 19 五端客户端（共享消费 `packages/contracts`、`apps/web/src/styles/tokens.css` 与 `46` 枚随包 WOFF2 字体，并抽取纯算法与补丁版 `foliate-js` 至 `packages/reader-core` 与 `packages/reader-foliate`）；`apps/mobile` 在覆盖升级验收闭环前保留为只读旧版基线，正式切换发布后完整退役 Capacitor 8 发布链。

```text
apps/
├── web/                              # 独立 Web 站（写作活动）+ 45 个原生 /api/mobile/* 端点
├── mobile/                           # v0.3.0 Capacitor 过渡基线（升级验收完成后退役）
└── client/                           # 全新 Tauri v2 五端统一客户端
    ├── src/
    │   ├── app/                      # 启动、迁移引导、四栏壳、主题与账号会话
    │   ├── features/
    │   │   ├── bookshelf/            # 精装封面书架、筛选排序、分组、元数据编辑
    │   │   ├── coreading/            # 共读室（大厅/报名/矩阵/长评）+ 书友圈
    │   │   ├── powlshaw/             # 独立破晓空间（公告 + 原生展厅 + 站内文库）
    │   │   ├── profile/              # 我的档案、仪表盘/报告、全部笔记、分组设置
    │   │   └── auth/                 # 100% 原生登录、邀请码注册、改密与设备管理
    │   ├── reader/                   # 文本/漫画统一阅读器、HUD、SelectionDock、抽屉
    │   ├── ports/                    # IPC 领域适配接口（Library/Reader/Sync/Account）
    │   └── styles/                   # 承袭现网 powlshaw.com tokens 的温润器物令牌
    └── src-tauri/
        ├── Cargo.toml                # Cargo Workspace
        ├── build.rs                  # 显式登记 AppManifest::commands
        ├── tauri.conf.json
        ├── capabilities/             # main-local / desktop-window / mobile-chrome
        ├── crates/                   # db / importer / reader_host / sync_byos / keystore / api_client / migration
        └── plugins/system_chrome/    # Android Kotlin + iOS Swift 原生系统栏/手势/按键插件
packages/
├── contracts/                        # 扩展 src/mobile/v3/ 统一 DTO 与 Zod 契约
├── db/                               # 追加 0016_mobile_native_v3.sql（仅增设备元数据与书单）
├── reader-core/                      # 五端共享锚点索引、扫描线重叠合并、切比雪夫聚类、漫画双页算法
└── reader-foliate/                   # 锁 Commit 的 MIT foliate-js（去 PDF / 去脚本 / 留 LICENSE）
```

### 1.3 最小权限 IPC Capabilities 铁律

1. 在 `build.rs` 使用 `AppManifest::commands` 显式列出全部业务命令，再按窗口能力分组授权（`main-local`、`desktop-window`、`mobile-chrome`）；
2. **书籍内容域（`book-content`）零 Tauri IPC、零文件系统、零网络权限**；
3. 严禁开放远程来源 IPC、通配符任意文件读写、Shell 执行或任意 URL 代理；
4. 所有敏感操作由 Rust 侧二次校验调用窗口、当前登录态、物理分区归属与输入上限；长期凭据与 OAuth/WebDAV/S3 密钥仅留在系统安全存储与 Rust 内存，永不回传前端 JS。

---

## 2. Android 16 KiB 页对齐、单一 `SystemChrome` 与桌面窗口一体化

### 2.1 Android 16 KiB 页对齐与原生 SQLite 基线

- **四 ABI 覆盖**：`arm64-v8a` (`aarch64-linux-android`)、`armeabi-v7a` (`armv7-linux-androideabi`)、`x86_64` (`x86_64-linux-android`)、`x86` (`i686-linux-android`)。
- **工具链锁**：首选 **NDK r28+** + AGP 8.5.1+ + Build Tools 35/36；在 Rust Android target 链接参数显式传递 `-C link-arg=-Wl,-z,max-page-size=16384` 与 `-C link-arg=-Wl,-z,common-page-size=16384`，原生代码严禁硬编码 `4096` 页大小。
- **标准 SQLite（零 SQLCipher）**：采用 `rusqlite` `bundled` 标准 SQLite **>= 3.45.0**（五端一致编译特性），启动自检 `ENABLE_FTS5`、每连接启用 `PRAGMA foreign_keys = ON` + `PRAGMA secure_delete = ON` + `WAL`，同时为 FTS5 虚表单独启用 `secure-delete=1`。
- **发布四重 16 KiB 门禁**：
  1. `llvm-readelf -lW` 校验全部 64 位 `.so` 的 `LOAD` 段满足 `p_align >= 0x4000`；
  2. `zipalign -c -P 16 -v 4 app.apk` 验签通过（AAB 同步校验 `PAGE_ALIGNMENT_16K`）；
  3. 在 `adb shell getconf PAGE_SIZE` = `16384` 的模拟器/真机上完整跑通启动、导入、FTS5、封面解码与同步；
  4. 同步保留 4 KiB 机型回归验收。

### 2.2 Android 15/16 单一 `SystemChrome` 控制器（彻底根治顶栏乱象）

彻底终结 `v0.3.0` 中 `App.tsx`、`GoldenReaderView.tsx`、`ComicReaderView.tsx`、`MainActivity.java` 多方异步抢写状态栏导致的闪烁与顶栏穿字：

```mermaid
flowchart LR
    React["React 页面 / 阅读状态 / 纸色"] --> Reducer["ChromeStateReducer (单调 revision)"]
    Reducer --> IPC["chrome_apply(state)"]
    IPC --> Kotlin["Kotlin SystemChrome 单一插件"]
    Kotlin --> Win["Edge-to-Edge 透明系统栏 + 窗口/WebView 底色同步"]
    Kotlin --> Insets["WindowInsetsCompat 四边 Insets & IME 下发"]
    Kotlin --> Back["唯一 OnBackPressedCallback 9 级状态机"]
    Kotlin --> Keys["音量键翻页拦截与音频焦点礼让"]
```

- **默认常驻同色状态栏（零跳动）**：
  - Android 15/16 全面屏下系统栏透明，窗口底色、WebView 背景与当前素纸/阅读纸色实时同帧提交，通过 `WindowInsetsControllerCompat` 精确设置状态栏与导航栏黑白图标反色；
  - 阅读器**默认保持状态栏常驻同纸色**，HUD 呼出/收起仅作独立覆盖层淡入淡出，**绝不触发状态栏显隐或正文重新分页**；
  - 用户主动开启「隐藏状态栏全沉浸」时切换 `BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE`，临时滑出系统栏亦仅覆盖不重排。
- **双轨四边 Insets**：原生层下发 `--ps-safe-{top,right,bottom,left}`、`--ps-ime-bottom`、`--ps-gesture-{left,right}`，严格区分**稳定安全区**（供正文排版，屏蔽临时栏波动）与**实时遮挡区**（供 HUD、SelectionDock、笔记键盘避让），并与 CSS `env()` 取并集防重复累加。
- **预测性返回 9 级单一状态机**：
  1. 系统输入法/系统临时浮层 → 2. 笔记编辑器（未保存草稿保护） → 3. SelectionDock / 脚注 / 图片灯箱 → 4. 目录/搜索/排版/批注抽屉 → 5. 阅读 HUD → 6. 跳转返回历史（可选） → 7. 退出阅读器并落盘进度 → 8. 应用内二级路由回退 → 9. 一级根页禁用回调交回系统原生态预测性退场动画。
- **音量键翻页**：默认关闭、开启后支持自定义方向；仅当阅读器获焦且无弹窗/输入法、且系统无音乐/通话/媒体播放活跃时拦截消费，长按不连翻、自身永不申请音频焦点。

### 2.3 Windows / macOS / Linux 桌面窗口一体化

- **Windows**：自绘素纸融合标题栏（保留边缘缩放、Snap 布局与系统菜单），拖动区与交互按钮严格分离；
- **macOS**：透明覆盖式标题栏，保留原生红黄绿交通灯按钮与安全留白；
- **Linux**：优先兼容桌面环境装饰（Wayland / X11 分别验证）；
- **标准桌面快捷键**：`←/→`、`Space/Shift+Space`、`PageUp/PageDown` 翻页（竖排自动适配方向），`Ctrl/⌘F` 搜索、`Ctrl/⌘Shift+T` 目录、`Ctrl/⌘D` 书签、`Ctrl/⌘Shift+N` 新建笔记、`Ctrl/⌘+/-` 字号、`F11 / ⌃⌘F` 全屏、`Esc` 逐层关闭浮层（输入法与编辑框优先）。

---

## 3. 五端统一无脚本阅读容器（`ReaderHostPort` V3）与精准渲染引擎

### 3.1 架构统一：终结 `v0.3.0` 三路断层与 `display:none` 闪烁

五端废弃独立的 Java/Swift 字符串控制器（`ReaderController.java`），统一由随包发布的可信 TypeScript **`TrustedReaderController`** 驱动补丁版 MIT `foliate-js` 与渲染表面，Rust 侧 `reader_host` 仅通过自定义协议 **`psreader`** 安全投递经过清洗的章节与媒体资源：

- **平台协议映射**（由适配层生成，前端零硬编码）：Android WebView / Windows WebView2 使用 `http://psreader.localhost/v3/<session>/<res>`（或 HTTPS 映射）；iOS / macOS WKWebView 与 Linux WebKitGTK 使用 `psreader://localhost/v3/<session>/<res>`。
- **单向安全授权**：`<session>` 为不透明短期内存句柄（本地自动续期、支持无限期离线），Rust 每次请求强制核验会话归属、书目版本、MIME 白名单与版权下架状态，绝不暴露真实磁盘路径。
- **无脚本正文隔离主路径 + WebKit Bug 218086 受控静态 DOM 兜底**：
  - 主路径：可信控制器创建同源 `srcdoc` iframe，锁定 `sandbox="allow-same-origin"`（**永久禁 `allow-scripts`**）+ 严苛 CSP（`default-src 'none'; script-src 'none'; connect-src 'none'; img-src/font-src <reader-origin>`），既 100% 杜绝恶意 EPUB 脚本执行，又允许父级可信控制器直接精准访问正文 DOM、`Selection` 与 `Range`；
  - 兜底路径：启动探测若命中 iOS/macOS/Linux WebKit Bug 218086（无 `allow-scripts` 时父级事件失效），自动无缝切换至**结构化受控静态 DOM + Shadow DOM 渲染器**（逐节点白名单建树，绝不 `innerHTML` 原始书稿，更绝不开启 `allow-scripts`），复用同一套定位索引与标注算法。
- **零 `display:none` 闪烁生命周期**：拆分 `SessionLifecycle`（`opening/ready/closing/revoked`）、`RenderVisibility`（`visible/background`）与 `InputMode`（`reading/selecting/overlay/editing/blocked`）；呼出 HUD、选区胶囊或任意抽屉时**仅切 `InputMode` 与覆盖层，正文常驻布局绝不隐藏或重建**。

### 3.2 四大阅读核心算法规格

1. **脚注无关的规范纯正文 UTF-16 锚点（`TextAnchorV3`）**：
   - 导入阶段剥离脚注正文/引用标记、`<rt>/<rp>` 注音与阅读器装饰节点，建立独立规范正文 `T` 及双向 `TextRun` 索引（全部采用 **UTF-16 code unit** 半开区间 `[start, end)`，Rust 端禁止混用 UTF-8 字节偏移）；
   - 跨脚注选区自动拆分为多个纯正文 Range，彻底根治 `v0.3.0` 脚注导致偏移错位的问题；
   - 持久化 `{ bookId, contentRevision, normalizationVersion, spineId, paragraphId, startUtf16, endUtf16, exact, prefix, suffix }`，正文修订按 `exact + prefix/suffix` 精准重绑，无法消歧则优雅标为 `needs_relocation` 绝不误挂。
2. **`O(n log n)` 扫描线重叠划线合并渲染**：
   - 每条标注独立持久化；渲染时按起止端点排序（同位先结束再开始），生成互不重叠的最小可视切片，按固定视觉优先级合成单底单线样式（防止多次叠色拉低正文对比度）；
   - 优先使用经特性检测的 CSS Custom Highlight API 或独立 SVG/Canvas 覆盖层绘制，**禁止向正文 DOM 嵌套插入破坏选区的 `<span>`**；点击重叠区间时胶囊提供精确条目切换。
3. **选区几何坐标变换与就近悬浮胶囊定位**：
   - 通过 `Range.getClientRects()` 过滤零面积片段，经完整视口/iframe/缩放矩阵映射至覆盖层 CSS 像素系；
   - 以操作端 `focusRect` 为锚点，按代价函数（越界 + 遮挡选区与系统拖柄 + 遮挡系统栏/键盘 + 距离 + 切换滞回惩罚）稳定停靠选区正上方或正下方；进入笔记编辑器前快照逻辑选区并以独立覆盖层维持选区高亮，不依赖系统 Selection 焦点留存。
4. **正文段落批注气泡与切比雪夫防重叠聚类 + 原地热更新**：
   - 气泡锚定段落末行外侧留白（不占正文流），以归一化碰撞判定（触屏热区 `>= 44×44px`）先有限避让、再合并为带实际可见总数的聚类气泡，**零段落单击劫持**；
   - 换纸色/暗黑仅热更新 CSS 变量；调字号/字体/边距在单事务内「捕获首可见正文锚点 → 递增 `layoutRevision` → 批量更新样式 → 等字体稳定 → 重算页索引并还原同一锚点 → 重算标注/气泡几何」，**严禁重建 iframe 或重开阅读会话**。

---

## 4. 双物理分区 SQLite Schema V3 与流式文件/同步引擎

### 4.1 物理分区与书架只读投影

严格延续 `D95`（无 SQLCipher、无内容加密、无离线租约）：

```text
<AppPrivateRoot>/
├── personal/                    # 个人书库（本地书、分组、笔记、阅读统计、BYOS 状态）
│   ├── library.sqlite
│   ├── originals/               # 拷贝模式原书
│   ├── covers/                  # 240px / 480px 派生封面缩略图
│   └── fonts/                   # 用户导入字体
├── accounts/<opaqueScope>/      # 账号隔离区（已报名共读书、离线正文、批注、展厅/文库受限缓存）
│   ├── account.sqlite
│   ├── reading/
│   └── covers/
└── migration/                   # 覆盖升级事务日志与暂存快照
```

- **书架跨分区只读投影**：Rust 侧分别查询 `personal/` 中用户导入的真实书目 + 当前登录 `accounts/<scope>/` 中已报名且未版权下架的 `reading_book`，在内存合并为统一 `ShelfBookDTO` 返回前端；**严禁跨库外键，严禁将破晓文库作品写入书架**。

### 4.2 SQLite V3 增量演进（在现有 20 表基础上扩展 + 新增 8 表）

- **现有表精准扩展**：
  - `local_books` 新增 `description / publisher / isbn / language / imported_at / metadata_revision / cover_asset_id / storage_mode ('copy'|'link')`；
  - `shelves / shelf_books` 补齐 `updated_at / deleted_at / revision`（跨分区分组在双分区各自落库、以分组 UUID 合并展示，个人同步自动过滤账号书映射）；
  - `assets` 增 `origin / width / height / source_digest / last_accessed_at`；`spine_items` 增 `stable_chapter_key / content_digest / locator_json`；
  - `byos_accounts` 重建放宽 `provider IN ('webdav','s3','gdrive','onedrive')` 并增 `config_json`（凭据仅存密钥链引用）；
  - `marks` 增 `detached_at / origin_label / anchor_state`（支撑删书或演示清理时无损脱锚保笔记）。
- **新增 8 张核心表**：
  1. `book_metadata_overrides`（用户改书名/作者/简介/自定义封面覆写，重扫永不覆盖）；
  2. `file_bindings`（原文件关联 URI、SAF/macOS Bookmark、文件指纹、状态 `ready/missing/permission_lost/changed/offline`）；
  3. `watch_roots`（桌面监听书库目录与持久化扫描游标）；
  4. `cover_variants`（`240px / 480px` 封面缩略图缓存）；
  5. `chapter_completions`（**真实单章已读集合**，按 `(book_id, reading_round, chapter_key)` 独立记录，彻底根治跳章虚增已读！）；
  6. `sync_segments`（不可变 `.ndjson` 日志段上传提交与断网续传状态）；
  7. `app_lock_settings`（应用锁方式、闲置锁定秒数、后台防窥开关，凭据走密钥链）；
  8. `migration_receipts`（迁移阶段提交回执与演示清理幂等记录）。

### 4.3 彻底根治「跳章虚增已读」的四态进度模型

将进度清晰解耦为四组独立数据，互不覆盖：
- `current_locator`（下次打开精准续读位置）
- `furthest_locator`（曾到达的最远位置）
- `chapter_completions`（**真实完成章节集合**——仅在自然读至章末并满足有效阅读条件，或用户手动标已读时写入；目录跳转、搜索跳看、拖动进度条**绝不补齐中间章**）
- `reading_sessions`（前台有效阅读秒数，5 分钟合批同步）

### 4.4 Rust 八格式流式导入、真实封面提取与双模式文件策略

- **双模式存储**：手机端（Android / iOS）默认**拷贝入私有库**防误删，支持大文件按需关联（SAF `takePersistableUriPermission` / iOS Security-Scoped Bookmark）；桌面端（Win / Mac / Linux）默认**关联原文件与监听文件夹**，支持一键切拷贝，删书默认仅移出记录绝不删原文件，网络盘掉线绝不批量误删。
- **一次性导入管线**：单本原文件 `<= 512 MiB` 上限 + 防路径穿越/符号链接/压缩炸弹/超大像素守卫；按格式自动提取真实元数据、目录与封面（优先级：`用户自选 → EPUB 3 cover-image / EPUB 2 cover / CBZ 首图 / MOBI EXTH 封面 / 同目录匹配图 → 破晓素纸排版占位`），生成 `240px / 480px` 缩略图，重导入按稳定身份去重且**绝不覆盖已有进度与笔记**；随后后台异步写入 FTS5 索引。
- **个人云盘同步（WebDAV / S3 优先 + GDrive / OneDrive 兼容）**：延续破晓不可变 `.ndjson` 按设备日志段 + 独立设备清单架构（适配缺乏条件写入的 WebDAV/S3 后端），支持坚果云/OpenList/NAS/R2/MinIO 在 App 内直填零跳转同步；分组、笔记、进度与元数据覆写默认同步，原书文件提供独立开关，本地路径/设备授权永不同步；含原书的本地备份改用流式归档，突破旧版 64 MiB JSON 上限。

---

## 5. 100% 原生后端 `/api/mobile/*` 契约、迁移 `0016` 与免费额度治理

### 5.1 完整 45 端点原生接口清表（5 现有 + 40 新增，另保留 `session/logout`）

所有接口统一返回版本化 `MobileResult<T>` 信封，采用 `Authorization: Bearer` 经由 Rust `api_client` 传输，所有写操作直连数据库验会话（零 Cookie 混用、携带 `operationId` 幂等键、编辑带 `expectedRevision`、点赞采用期望状态），复用 `apps/web/src/server/*` 现有业务领域服务而不复制第二套权限逻辑：

| 业务域 | 端点数 | `/api/mobile/*` 目标路径清表 | 复用服务端来源 |
| --- | :---: | --- | --- |
| **认证、会话与个人资料** | **11** | `POST auth/{login,register,change-password,reset-password}` · `GET session/{me,devices}` · `POST session/{renew,revoke}` · `GET profile/get` · `PATCH profile/update` · `PUT profile/avatar`（+ 保留 `POST session/logout`） | `auth/identity`、`auth/password`、`auth/session-store`、`auth/account-profile`、现有注册/头像服务适配 |
| **共读室** | **18** | `GET reading/{lobby,overview,matrix,bubbles,essays,essays/detail,media}` · `POST reading/{enroll,book*,sync*,time*,status,bubbles/create,bubbles/withdraw,bubbles/reply,bubbles/react,essays/save}` · `GET/POST reading/bookmarks`（`*` 为现有路由） | `reading/{queries,enroll,permissions,bubble-queries,bookmarks,essays}`、`mobile/sync` |
| **书友圈** | **6** | `GET circle/feed*` · `POST circle/validate*` · `GET/POST circle/{shares,excerpts}` · `POST circle/excerpts/{reply,react}` | `mobile/circle` + 复用 `0015` 四表与 `0016` 书单表 |
| **破晓独立空间** | **7** | `GET powlshaw/{bulletins,salon/list,salon/detail,library/catalog,library/work}` · `POST powlshaw/salon/{notes,reply}`（`library/work` 仅做文库内只读阅读，绝不走旧合订入架） | `queries/{home,salon,anthology,search}`、`salon/{folios,write}`、`mobile/salon-notes`、`works/reading` |
| **站内消息** | **3** | `GET inbox/{summary,list}` · `POST inbox/read` | `notifications/inbox` |

### 5.2 服务端追加迁移 `0016_mobile_native_v3.sql`

仅做最小追加式扩展（保持 `0000–0016` 100% 向前兼容与 `tests/turso-sql-compatibility.test.ts` 零聚合内 `ORDER BY` 守卫）：
1. `sessions` 表增加 `device_label`、`device_platform`、`app_version`、`last_seen_at`（`last_seen_at` 限频 24h 最多写 1 次，省写行额度）；
2. 新增 `circle_book_lists`（`id, user_id, title, description, visibility, revision, created_at, updated_at, deleted_at`）与 `circle_book_list_items`（`list_id, share_id, sort_order, added_at`，严格联动 `local_reading_shares.policy_mask`，撤回分享即自动隐藏防泄露）。

### 5.3 免费额度预算（Turso Free / Vercel Hobby / R2 Free）与 D94 在线撤书机制

- **硬边界与 70% 健康线**：全站共享 Turso Free（月 5 亿读行 / 1,000 万写行），正常运行目标压在 `<= 3.5 亿读 / <= 700 万写`；建立 `70%` 告警、`85%` 降级、`95%` 非核心熔断（停预取与历史刷新，永久保留权限与版权校验）。
- **核心省额改造**：
  - 彻底修复 `v0.3.0` 每 30 秒上报阅读时长的浪费，改为本地累计 + **5 分钟合批**（写请求直降 90%）；
  - 进度变更本地瞬时落盘，仅在显著位变、章末完成或退后台时合并同步；
  - 共读下载与矩阵全面游标分页，个人电子书、封面缩略图与个人同步 100% 绕开破晓 Turso/R2（破晓侧 `\$0` 成本）；
  - 头像重编码 + UUID 命名；共读插图经 `reading/media` 实时鉴权受限流下发，绝不发永久公开 R2 链接。
- **D94 在线版权下架（`<= 1s` 实时响应 vs 免费额度诚实解耦）**：
  - 严禁采用每秒轮询 Turso（千人日读 1 小时即烧 1.08 亿次读请求）；
  - 采用**双层架构**：① 下架事务提交后服务端全通道 0 秒拒绝，并向轻量边缘实时推送/状态通告通道（仅存不透明 `{ bookRef, status, revision }`，独立于 Turso 读库）广播撤书事件，在线阅读客户端订阅后秒级停读；② 启动、回前台、重连与开书前执行 `POST reading/status` 轻量批量校验（替代旧版逐书拉完整 manifest）；③ 命中下架立即阻断并三阶段清正文/插图/FTS5，保留本人纯笔记，回执落盘防崩溃恢复正文。**该实时通道延迟与免费额度容量列为上线前置原型实测项。**
- **不可退化红线**：完整守护 `D85`（`reviews.reviewer_user_id` 零暴露）、`D92`（无盲审、保草稿/笔名/永久 slug/黑幕）、`D93`（默认显批注、按书记忆开关、长评去折遮、引文 `<= 1000` 字）、`D94`（下架/软删/结营三态严分）、`D95`（零加密、零租约、零 PDF、零 SQLCipher）。

---

## 6. Capacitor 8 (`v0.3.0`) → Tauri v2 无损覆盖升级与零演示污染方案

### 6.1 覆盖升级与旧数据/凭据无损迁入

- **同身份覆盖链**：Android 锁定 `applicationId = com.powlshaw.app` 与同一发布签名链（更高 `versionCode`）；iOS 保持既有 Bundle ID、Team 与 Keychain Access Groups。
- **沿用物理根目录（零大文件搬迁）**：Android 沿用 `Context.getNoBackupFilesDir()`（`personal/library.sqlite`、`accounts/<scope>/account.sqlite`）；iOS 沿用 `Library/Application Support/`（`isExcludedFromBackup = true`）。
- **旧 `SecureStorage` 只读迁移适配器**：兼容读取 `@aparajita/capacitor-secure-storage@8.0.1` 的 `capacitor-storage_` 前缀项（Android `WSSecureStorageSharedPreferences` + Keystore 解密；iOS 同访问组 Keychain），迁入 `device_token_<scope>` 与 `byos_refresh_<provider>` 至新版系统密钥链并回读核验；凭据失效仅提示重登，绝不删库。
- **9 阶段可恢复迁移事务**：`DISCOVER → PREFLIGHT → SNAPSHOT (SQLite Backup API 正确处理 WAL) → TRANSFORM (staging 库) → CLEAN_DEMO → VERIFY (integrity_check + fk_check) → COMMIT (同卷原子切换) → CREDENTIAL_VERIFY → COMPLETE`。断电/崩溃按 `migration_receipts` 幂等续跑，读取失败绝不解释为空库。

### 6.2 三本演示书三因子指纹精确清除与永不复活门禁

针对 `v0.3.0` 正式包实锤残留的三本假书（`book_glass_tower` / `book_anthology_10` / `book_proces_verbal`）：

1. **三因子联合指纹（绝不按书名误删真书）**：
   - `固定 ID 命中` **AND** `stableIdentity 精确命中` **AND** `冻结样本规范化章节内容摘要命中` **AND** `无真实用户导入证据`；
   - 真实导入的《诉讼笔录》等同名书籍 100% 完整保留！
2. **真笔记先脱锚、后删书**：在删除演示书主记录前（避开外键级联误删），精确识别并保留用户写下的任何真实笔记/草稿，将其转为 `book_id = NULL, anchor_state = 'detached'` 保留在「全部笔记」中。
3. **全入口 `LegacyDemoFilter` 阻断复活**：覆盖升级迁移、旧 `golden_kv` 反序列化、本地备份导入与 BYOS 历史 `.ndjson` 回放，写入同步墓碑防止旧设备复燃。
4. **CI 正式包零演示断言**：
   - 彻底移除 `buildSeedState()` 与生产包中的演示文本/假查词/假摘句；`SpecimenLab` 迁出生产依赖图；
   - CI 自动解包正式 APK / AAB / IPA / 桌面安装包，扫描并断言零演示书特征与零诊断按钮；
   - 自动验证「洁净安装 `books=0, marks=0`」与「v0.3.0 覆盖升级后三本假书清零、同名真书与用户真笔记完整存活」。

---

## 7. 环境准备、Top 6 硬风险与 Antigravity × Codex 七批次并行路线图

### 7.1 本机 Windows 环境现状与待补装清单（待进入实施阶段时自动安装配置）

| 工具 / 组件 | 本机核验现状 | 实施前需补齐动作 |
| --- | --- | --- |
| Node.js `v24.21.0` / pnpm / `gh` / WebView2 `159.0` | ✅ 已就绪 | 沿用 |
| Android SDK / `adb` / `android` CLI / `powlshaw_api36_16k` 模拟器 / Maestro / EPUBCheck | ✅ 已就绪 | 修正 `PATH` 使 JDK 21 优先于 JRE |
| **Rust (`rustup` / `rustc` / `cargo`) + 目标三元组** | ❌ 未安装 | 安装 `rustup` + `stable-x86_64-pc-windows-msvc` + Android/Desktop targets |
| **Visual Studio C++ Build Tools & Windows SDK** | ❌ 未检测到 | 安装 MSVC C++ 桌面开发工作负载 |
| **Android NDK（r28+）与 CMake** | ❌ SDK 目录为空 | 通过 `android sdk install` 安装锁定版本 NDK 与 CMake |
| **Tauri v2 CLI (`@tauri-apps/cli`)** | ❌ 未安装 | 在工作区 `devDependencies` 中锁定安装 |
| **iOS / macOS / Linux 构建** | Windows 无本机 Xcode | 走 GitHub Actions 五端矩阵（`macos-15` / `ubuntu-latest` / `windows-latest`） |

### 7.2 Top 6 工程硬风险与三大前置验证原型

| 优先级 | 风险点 | 上线阻断门禁 / 前置原型 |
| :---: | --- | --- |
| **P0** | 覆盖升级丢库、丢凭据或误删真笔记 | **原型 1**：Android 16 KiB 真机/模拟器装旧 `v0.3.0` APK → 写入真书与真笔记 → 覆盖装 V3 APK 实测断电与幂等恢复 |
| **P0** | D94 在线 `<= 1s` 撤书与免费额度冲突 | **原型 2**：独立验证低成本边缘实时撤书通告链路延迟与月度额度预算 |
| **P0** | 恶意 EPUB 逃逸触达 Tauri IPC | **原型 3**：五端 `ReaderHostPort V3` 安全压测（脚本/外链/IPC 零逃逸 + 100 次 HUD 切换零闪烁 + WebKit 218086 兜底实测） |
| **P0** | MOBI / AZW3、固定版式与超大 ZIP 内存峰值 | 真实无 DRM 八格式样本库 + 内存上限与损坏包压测 |
| **P0** | 多端 WebDAV/S3 同步覆盖与墓碑失效 | 并发编辑、中断上传、旧设备上线恢复与乱序回放测试 |
| **P1** | 五端文件授权失效与系统栏厂商差异 | 移动/改名/网络盘离线/三键导航与手势导航真机全矩阵验证 |

### 7.3 Antigravity × Codex 七批次并行实施路线图（进入开发阶段后按此执行）

| 批次 | Antigravity 主责（前端视觉 / UI / 交互 / 真机美学验收） | Codex（`GPT-6.3-Astra` Fast）主责（Rust / 原生壳 / SQLite / 后端 API / 迁移） | 合流签收门禁 |
| :---: | --- | --- | --- |
| **B0** | 补齐本机 Rust/NDK 环境；冻结设计令牌、组件目录与空态视觉规范 | 冻结 `packages/contracts/src/mobile/v3/`、三大前置原型与演示书冻结摘要清单 | 环境全绿 + 三大原型签字 |
| **B1** | 搭建五端响应式四栏主壳（含桌面标题栏）+ 全页面纯净空态 + 视觉令牌对比度扩展 | 初始化 `apps/client` Tauri v2 工程、单一 `SystemChrome` 插件、双分区 SQLite V3、覆盖升级与三因子清演示引擎 | 全新安装 0 演示书 + 旧版升级全绿 + 16 KiB 验签 |
| **B2** | 重写精装真封面书架（续读条/网格/列表/分组/元数据与换封面/多选）+ 全新阅读器 HUD、`SelectionDock`、就地编辑器与四大抽屉 | 实现 Rust 八格式流式导入与真封面提取、双模式文件关联/监听、`ReaderHostPort V3` 与精准锚点/扫描线重叠划线 | **闭环 1**：洁净安装 → 导真 EPUB 提取真封面 → 翻页/划线写笔记/调排版 → 杀进程重启精准续读 |
| **B3** | 重写 `共读` → 共读室（大厅/详情/报名/进度矩阵/长篇书评）+ 阅读器正文共读点线与段落气泡讨论抽屉 | 实现原生认证/设备会话 + 18 个共读 `/api/mobile/reading/*` 端点 + 实时撤书链路 + 5 分钟合批时长 + 真完成章集 | **闭环 2**：原生登录 → 报名下载共读 → 统一书架阅读与正文批注回复 → D93/D94 全通过 |
| **B4** | 重写 `共读` → 书友圈 + 独立 `破晓` 页（公告条 + 青瓷展厅 `FOLIOS/NOTES/THREADS` + 文库编目与站内独立阅读器） | 落地 `0016` 迁移 + 书友圈、破晓展厅/文库、消息信箱全部剩余原生端点 + 离线 Outbox 持久化 | 45 端点全原生打通、零 WebView 残余、文库绝不入架 |
| **B5** | 重写 `我的` 完整仪表盘、柔和点阵月历/可导出长图报告、全部笔记跨书编辑与分组设置页（四素纸色卡/同步/存储/隐私锁） | 实现 Rust WebDAV/S3 优先 + GDrive/OneDrive `.ndjson` 同步引擎、流式全量备份、应用锁与后台防窥桥接 | 多设备冲突合并 + 离线恢复 + 应用锁实测通过 |
| **B6** | Android API 36 模拟器/真机 + 桌面端**逐页面、逐按钮、昼夜与四素纸（含 OLED 纯黑）视觉与交互全检**（截图实证） | 五端 CI/CD 流水线、正式包解包零演示扫描、`verify-tokens-contrast` + `pnpm verify` + `pnpm build` + 覆盖升级终审 | 双方联合签收发布候选 |

### 7.4 二期演进预留位（首期不扩建、架构已留口）

- **听书 TTS**：`ReaderHostPort` 预留 `TextSegmentProvider` 与段落朗读焦点事件；
- **离线词典包（MDict / StarDict）**：查词面板预留 `DictionaryProvider` 接口与独立词典目录；
- **本地书显式关联共读**：`local_books` 与 `spine_items` 预留稳定身份与版本映射字段，二期支持用户手动关联同名共读室（严禁静默合并不同版本）；
- **桌面双书对照分屏（Parallel Read）**：阅读会话按 `readerSessionId` 实例化，绝不使用全局单例状态；
- **局域网 Wi-Fi 续读/传书**：复用设备 UUID 与幂等操作日志协议，预留可替换局域网传输层。
