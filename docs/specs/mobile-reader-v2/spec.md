Status: draft (2026-12-23)

# PowlShaw（破晓）App V2 原生阅读器、个人书架与共读联动技术规格（`spec.md` · V2.1 四轮终审版）

> 本文承接已定稿的 [design.md](./design.md)（`M01–M12` + `Q1–Q11` 全部拍板结论），经四轮 **Codex（`gpt-6.3-astra` · `max` + `Fast`）** 源码核查与内存 SQLite 3.53 / `culori` 实验交叉验算编写。
> **状态说明**：`Q1–Q11` 全部架构与交互决策已按主创拍板落盘；遵循开场边界，**当前未修改任何业务代码、`package.json` 或数据库迁移**，待主创过目确认将首行改为 `Status: approved` 后即可按 §6 顺序开工。

---

## 1. 相对早期草案的八项核心架构收敛（废止前两轮过度工程）

| #       | 早期草案 / 前两轮旧设想（已废止）                              | V2.1 终审定案（最高约束）                                                                                                                                                                                                           | 工程收益与实证依据                                                                                                                              |
| ------- | -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| **R-1** | 常驻维护 3 个原生 WebView 实例                                 | **同核 `ReaderHostPort`：方案 C（单主壳 WebView + 跨源隔离 Reader 子 iframe）优先竞速，方案 A′（按需单活独立 Reader WebView，与社区互斥存活）保底**，黄金阅读原型先行（`Q1`）                                                       | 省去常驻多实例内存开销与跨原生容器转场割裂；同一阅读核零重写切换宿主                                                                            |
| **R-2** | 社区副 WebView 常驻原生薄顶栏 + 沿用旧 UA                      | **独立 `PowlShawCommunity/2` 身份 + 网页单层顶栏/眉栏融合 `← 返回` 与 `＋ 加入书架`**（仅首帧加载或断网/502 异常显示原生返回兜底，彻底停用旧 5 栏底导与旧 Web IDB 离线写盘）（`Q2`）                                                | 修复 `native-bridge.ts:149` / `AppBottomNav.tsx` 双壳碰撞与 ~160px 视口浪费                                                                     |
| **R-3** | 分级离线租约 `0h/168h` + AES-GCM 单本密钥 + SQLCipher + `P0-D` | **全部共读书统一支持下载整本书 + 无限期离线 + 取消本地内容加密**；改用 **标准原生 SQLite（无 SQLCipher）+ 物理双分区（`personal/` vs `accounts/<scope>/`）+ FTS5 `secure-delete`**（`Q3`）                                          | 砍掉 SQLCipher 原生体积/Android 16 KiB 风险/iOS 加密出口合规复杂度与续租心跳；`@capacitor-community/sqlite@8.1.1` 因默认捆绑 SQLCipher 明确弃用 |
| **R-4** | 普通软删混写 `taken_down` + 结营禁止新报名                     | **分离五类准入谓词（`L/P/E/A`）**：`taken_down` 版权下架联网即清本地正文缓存；`deleted_at` 普通软删隐藏公开入口但**已报名老成员照常读写**；**已结营（`concluded`）继续开放补报名写批注**（修复 `ReadingBookClient` 缺口）（`Q4`）   | 修复 `admin.ts:280` 覆写状态与 `permissions.ts:90` / `queries.ts:43` 漏映射 `deleted_at` 的历史缺陷                                             |
| **R-5** | 自动章节剧透锁 + 长评 DTO 抹空正文折遮                         | **全站（App + Web）取消章节锁与折遮框**；共读新章**首读默认隐藏且首帧不拉取他人批注**（章末一键查看，支持按书开启始终显示）；长评保留 `has_spoiler_warning` 为不抹正文的一行直白提示（`Q5`）                                        | 修复 `dto/reading.ts:79` 服务端置空长评正文等三层折遮，同时防止首章批注泄底并节省首帧读行                                                       |
| **R-6** | 本机 34 张碎片表 + BYOS 单操作小 JSON 文件                     | **本机收敛为 20 张高内聚业务表**；BYOS 改为 **按批打包不可变 `.ndjson` 日志段 + `writerEpoch` + 首发关闭自动墓碑 GC**；两级直白删书 + 多端笔记冲突并存合并（`Q9`）                                                                  | 300 次操作云盘请求从 `604` 次降至 `16–22` 次（减少 **96%+**），120 种乱序枚举 `0` 删书复活                                                      |
| **R-7** | 迁移 `0015` 忽略现有备份脚本 `rowid` 依赖                      | 迁移 `0015`（`53 → 63` 表）**同步修复 `server/backup/bundle.ts:227` 对 `WITHOUT ROWID` 表的 `SELECT rowid` 崩溃**与恢复期派生触发器暂停/游标失效；时长改为 `reading_time_days` UTC 日分桶区间并集                                   | 内存重放 `0000–0015` 全通过，32,000 批乱序跨设备时长与逐秒集合基准 100% 一致                                                                    |
| **R-8** | 文艺修饰术语 + 6 项拥挤顶栏 + MOBI 绑死首发                    | **全应用直白通用阅读器文案**（`书架 / 共读 / 社区 / 我的`、`目录 / 搜索 / 排版 / 笔记·批注`）；`360px` 顶栏 3 操作；`10%/14% in oklab` 4 色×3 样式划线；**`MOBI/AZW3` 独立内存门禁不阻塞首发**，5 项 PoC 按阶段分批执行（`Q6–Q11`） | `culori` 120 组实测全过（正文 `>= 9.46:1`，线 `>= 3.65:1`，辅助字 `>= 5.82:1`）                                                                 |

---

## 2. 开源组件选型与合规边界

| 能力模块                   | 选定实现与版本边界                                                                                                                                                                                | 协议                    | 关键安全与工程约束                                                                                                                                                                                  |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **移动宿主框架**           | Capacitor **`8.7.1`**（锁定，不升 9.x）                                                                                                                                                           | MIT ✅                  | Android `compileSdk = 36 / minSdk = 24`；iOS 15.0+ SPM；构建前首个独立微提交先将根仓/Web `fflate` 从 `0.8.3` 升至 **`>= 0.8.4`**（修 `CVE-2026-142183`）                                            |
| **排版与解析核**           | `johnfactotum/foliate-js`（锁定 Commit，保留 `LICENSE`，vendored 至 `apps/mobile/vendor/foliate-js/`）                                                                                            | MIT ✅                  | **移除 PDF 模块与内置旧 `fflate`**；修补 `paginator.js`/`fixed-layout.js` 移除 `allow-scripts`；修补 `view.js`/`epub.js` 禁用整包 `BlobReader` 与不安全同源 Blob 脚本                               |
| **流式 ZIP 读取**          | `@zip.js/zip.js`（锁稳定版）                                                                                                                                                                      | BSD-3-Clause ✅         | 自定义原生按 Offset/Length 随机读取 Reader，支持 Zip64；强制校验条目数（`<= 20,000`）、解压膨胀比、路径穿越与加密归档拒收                                                                           |
| **本机数据库**             | **自研极薄标准原生 SQLite 适配层**（Android 原生 SQLite / 现代捆绑 SQLite `>= 3.42` + iOS 系统 `libsqlite3`，**弃用 `@capacitor-community/sqlite@8.1.1`**）                                       | 自有 / Public Domain ✅ | `@capacitor-community/sqlite@8.1.1` 即使未加密也会打包 SQLCipher；标准原生 SQLite 须开启 `WAL`、`foreign_keys = ON`、`secure_delete = ON` 与 FTS5 `secure-delete`，并通过 Android 16 KiB 内存页核验 |
| **凭据安全存储**           | `@aparajita/capacitor-secure-storage@8.0.1`（或极薄 Keystore/Keychain 原生桥）                                                                                                                    | MIT ✅                  | 仅存移动端 `Bearer` 设备会话令牌与 Google/OneDrive OAuth 刷新凭据；配置 Android `dataExtractionRules` 排除设备迁移拷贝                                                                              |
| **文件选择器与入站打开**   | 原生 `ACTION_OPEN_DOCUMENT` / `UIDocumentPickerViewController` + 入站 Intent/UTI 桥                                                                                                               | 自有 ✅                 | 弃用已 deprecated 的 `@capawesome/capacitor-file-picker@8.x`；原生流式拷贝至私有临时目录校验后原子入库，**禁止整包 Base64 跨桥**                                                                    |
| **常亮与屏幕方向**         | `@capacitor-community/keep-awake` + `@capacitor/screen-orientation`（v8）                                                                                                                         | MIT ✅                  | 仅阅读器前台激活持有常亮（静止 5 分钟或退后台立即释放）；Android 16 大屏/折叠屏可能忽略方向锁，布局必须自适应                                                                                       |
| **仓内直接复用资产**       | `reading-fonts.ts`（8 字体 `opticalScale` + 魔数校验）、`excerpt-card-export.ts`、`bubble-anchors.ts`、`rebinding.ts`、`workskin-sandbox.ts`、`text-book-splitter.ts`（抽离标题正则为流式状态机） | 本仓自有 ✅             | 抽离共享纯算法至 `packages/contracts/src/mobile/**`，严禁重复造轮子                                                                                                                                 |
| **纯交互参考（禁引代码）** | `readest/readest`、`pacexy/flow`（均为 AGPL-3.0）、`Jane Reader`、`KOReader`、`Mihon`                                                                                                             | AGPL / 闭源 ⚠️          | **严禁复制一行源码**                                                                                                                                                                                |

---

## 3. 全局架构、容器隔离与 `FR × DP` 单向解耦

### 3.1 容器拓扑（方案 C 优先竞速 vs 方案 A′ 按需单活保底）

```mermaid
flowchart TD
  subgraph Shell["主壳 WebView (https://localhost / capacitor://localhost · 常驻)"]
    AppUI["四栏导航: 书架 / 共读 / 社区导览 / 我的 + React V6 HUD(方案 C)"]
    NativeCap["受限原生能力桥 (仅主 frame 绑定): 标准 SQLite(双物理分区) · NativeIO · SecureStorage · Sync · Haptics · KeepAwake"]
  end

  subgraph PathC["方案 C (优先竞速): 同 WebView 内跨源隔离 Reader iframe"]
    CFrame["Reader Origin (Android: https://psreader.androidplatform.net · iOS: psreader://app)"]
    CCore["ReaderHostPort (MessageChannel) + 补丁版 foliate-js + 无脚本章节层/受控静态 DOM"]
  end

  subgraph PathA["方案 A′ (保底): 按需单活独立 Reader WebView (与 Community 互斥存活)"]
    AWV["无 Capacitor 独立 WebView: 同一 ReaderHostPort + 同一 React HUD 包 + 补丁版 foliate-js"]
  end

  subgraph ResSvc["只读会话资源处理器 (短生命周期 sessionKey)"]
    BookRes["按 offset/chunk 流式供给当前书章节/图片/单活跃字体 (CSP: default-src 'none')"]
  end

  subgraph Comm["按需独立 Community WebView (UA: PowlShawCommunity/2 · 无原生桥)"]
    WebSSR["https://powlshaw.com 单层网页顶栏融合 (← 返回 / + 加入书架) · 派生 web 会话 Cookie"]
  end

  AppUI -- "统一 ReaderEnvelope<ReaderCommand/Event>" --> CFrame
  CCore --> BookRes
  AppUI -. "若 P0-B 切 A′: 同一协议走原生转发" .-> AWV
  AWV -.-> BookRes
  AppUI -- "30s 一次性兑换码 / 作品 snapshot 入架" --> WebSSR
```

#### 方案 C 必须全部通过的 7 项安全与交互准入（`P0-B`）

1. **关闭 Capacitor Android 额外全局桥插件**：在 `Bridge` 配置中显式禁用内置 `CapacitorCookies`（`CapacitorCookies.java:22`）与 `CapacitorHttp`（`CapacitorHttp.java:31`）的 `addJavascriptInterface` 注册；
2. **禁止主桥旧接口回退**：验证 `MessageHandler.java:27-41` 仅运行现代 `WebMessageListener`（强校验 `isMainFrame` + 主壳 Origin），若运行环境不支持并触发 `addJavascriptInterface` 回退则直接切方案 A′；
3. **跨源黑名单**：Reader Origin 严禁加入 Capacitor `server.allowNavigation`，确保 iOS `WebViewDelegationHandler.swift`（`isMainFrame && isTrusted`）与 Android 主桥 100% 拒收子 frame 调用；
4. **通道握手绑定**：`MessageChannel` 仅在同时验证 `event.origin`、`event.source === readerIframe.contentWindow` 与一次性会话随机值后建立，换书或重载立即作废旧端口；iOS 自定义 Scheme 若返回不可辨识 `null` Origin 严禁放宽为 `*`；
5. **内层零脚本与 WebKit Bug 218086 兜底**：章节内容入库或渲染前剥离全部脚本/事件属性/危险标签并附 `CSP: default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src <res>; font-src <res>`；若目标 iOS `WKWebView` 在无脚本子层触发 Bug 218086 选区/点击失灵，在隔离 Reader 域内启用受控静态 DOM 分页渲染，**严禁重开 `allow-scripts`**；
6. **帧率与手势不回传**：翻页惯性、长按选区手柄、划线矩形计算全部在 Reader 核内闭环（`60Hz <= 16.67ms` / `120Hz <= 8.33ms`），`排版` 字号滑块拖动发合并预览指令而不逐帧等待 SQLite 落盘 ACK；
7. **无缝保底切换**：上述任一安全、系统选区菜单或帧率指标在基准真机不达标，立即启用 **方案 A′**（把同一套 React HUD 与阅读核装入按需独立 Reader WebView，且保证 Reader 与 Community 绝不同时驻留），业务层与协议层零重写。

### 3.2 `FR × DP` 单向依赖矩阵（右上角全 `0`）

| 需求                                                                     | 物理模块（DP）          | 拟建独占路径                                                                                 | 依赖的下游 DP                |
| ------------------------------------------------------------------------ | ----------------------- | -------------------------------------------------------------------------------------------- | ---------------------------- |
| **FR-1** 跨端定位、契约、光学字号与纯算法                                | **DP-1** 共享契约核     | `packages/contracts/src/mobile/**`                                                           | 无（根模块）                 |
| **FR-2** 标准原生 SQLite、流式 IO、选择器、凭据与资源服务                | **DP-2** 原生能力层     | `apps/mobile/src/native/**`、Android `nativeio/`、iOS `NativeIO/`                            | `DP-1`                       |
| **FR-3** 双物理分区 20 表仓储、FTS5 `secure-delete`、迁移与清理任务      | **DP-3** 本地持久化层   | `apps/mobile/src/storage/**`、`migrations/**`、`legacy/**`                                   | `DP-1..2`                    |
| **FR-4** 流式 ZIP、跨块文本解码、格式净化与 `foliate-js` 补丁封装        | **DP-4** 格式引擎层     | `apps/mobile/src/formats/**`、`vendor/foliate-js/**`                                         | `DP-1..2`                    |
| **FR-5** `ReaderHostPort` 阅读核、分页/条漫渲染、选区与跳转栈            | **DP-5** 隔离阅读核     | `apps/mobile/src/reader/**`                                                                  | `DP-1..2, DP-4`              |
| **FR-6** 书架（最近阅读/书单）、阅读器 HUD/实时排版、全部笔记与统计      | **DP-6** 书架与阅读界面 | `apps/mobile/src/library/**`、`notes/**`、`stats/**`                                         | `DP-1, DP-3..5`              |
| **FR-7** 本地备份（`.md/.json/.zip`）与单云盘 BYOS 批次日志同步          | **DP-7** 云同步与备份   | `apps/mobile/src/byos/**`、`backup/**`                                                       | `DP-1..3`                    |
| **FR-8** 服务端迁移 `0015`、五类准入谓词、去剧透重构、备份修复与增量接口 | **DP-8** 服务端增量层   | `apps/web/src/server/{reading,auth,mobile,backup}/**`、`app/api/mobile/**`、`packages/db/**` | `DP-1`                       |
| **FR-9** 共读整书下载、下架三阶段清理、Outbox 与动态短期缓存校验         | **DP-9** 共读同步层     | `apps/mobile/src/co-reading/**`                                                              | `DP-1..3, DP-8`              |
| **FR-10** `PowlShawCommunity/2` 副容器、单层顶栏融合与作品快照入架       | **DP-10** 社区融合层    | `apps/mobile/src/community/**`、`apps/web/src/lib/ui/native-bridge.ts` 等                    | `DP-1..2, DP-8..9`           |
| **FR-11** 四栏导航总装、Android 16 统一返回状态机、外观同步与发布流水线  | **DP-11** 应用总装层    | `apps/mobile/src/app/**`、`capacitor.config.ts`、原生入口、CI                                | `DP-1..3, DP-5..7, DP-9..10` |

---

## 4. 本地存储、阅读核与 BYOS 精确工程契约

### 4.1 物理双分区与 20 张本地 SQLite 业务表

为在**无内容加密**前提下实现最高等级的跨账号防串号与下架彻底清除，本地存储按根路径物理一分为二：

```text
DATA (Application Support)/
├── personal/                        # 设备级个人藏书（退登/换号永久保留，排除站内受限数据）
│   ├── library.sqlite               # WAL + foreign_keys=ON + secure_delete=ON
│   ├── books/<bookId>.<ext>         # 本地导入原书与漫画包（<= 512 MiB 正式支持上限）
│   ├── covers/<bookId>.webp
│   ├── fonts/<fontId>.<ttf|otf|woff2>
│   └── indexes/<bookId>.fts.sqlite  # 按书独立或个人聚合 FTS5 (secure-delete=1)
└── accounts/
    └── <opaqueAccountScope>/        # 站内受限分区（按账号严格隔离，配置系统排除自动云备份）
        ├── account.sqlite           # WAL + foreign_keys=ON + secure_delete=ON
        ├── books/<bookId>/          # 下载的共读整书章节、受控图片与站内作品快照
        ├── indexes/<bookId>/<rev>.sqlite  # 受限大书独立 FTS5 索引（下架时直接整文件销毁）
        └── quarantine-delete/       # 三阶段下架/退登原子移动隔离删除目录
```

**20 张逻辑业务表清单**（时间统一为 UTC 毫秒整数；复合键不用可空 `owner_scope`，统一用非空 `scope_key = 'device' | 'acct:<opaqueScope>'`）：

1. `local_books(id PK, scope_key, source_kind IN ('local','personal_cloud','reading_book','site_work'), remote_ref, edition_id, title, author, format, content_revision, availability, local_file_released, created_at, last_opened_at)`
2. `assets(id PK, book_id FK CASCADE, scope_key, kind IN ('source_book','cover','manifest','illustration','custom_font'), relative_path, size, digest, mime, revision, state)`
3. `spine_items(id PK, book_id FK CASCADE, ordinal, kind IN ('chapter','comic_page'), title, href, asset_id, byte_start, byte_end, width, height, placement, slot_delta, fts_rowid)`
4. `shelves(id PK, scope_key, name, sort_order, created_at)`
5. `shelf_books(shelf_id FK CASCADE, book_id FK CASCADE, sort_order, pinned_at, PK(shelf_id, book_id))`
6. `preferences(scope_key, target_kind IN ('global','format','book'), target_id, key, value_json, revision, PK(scope_key, target_kind, target_id, key))`
7. `reading_progress(book_id PK FK CASCADE, current_locator, furthest_locator, completed_json, reading_round, updated_at)`
8. `reading_sessions(id PK, book_id FK SET NULL, scope_key, started_at, ended_at, active_spans_json, credited_seconds, sync_state)`
9. `marks(id PK, book_id FK SET NULL, scope_key, kind IN ('highlight','note','bookmark','book_note','draft_quote'), locator_json, quote, note, color, style, tags_json, round, revision, state, updated_at)`
10. `drafts(id PK, scope_key, book_id FK SET NULL, kind IN ('reading_essay','legacy_studio','legacy_review'), title, body_json, remote_ref, updated_at)`
11. `remote_cache(scope_key, kind, remote_ref, root_ref, revision, payload_json, expires_at, validated_at, PK(scope_key, kind, remote_ref))`
12. `publications(id PK, scope_key, book_ref, mark_ref, kind IN ('book_policy','excerpt'), policy_mask, remote_ref, expected_revision, state)`
13. `byos_accounts(id PK, provider IN ('gdrive','onedrive'), account_ref, vault_id, credential_ref, active, state)`（`UNIQUE(active) WHERE active = 1`）
14. `byos_devices(vault_id, device_id, writer_epoch, next_seq, acknowledged_heads_json, last_seen_at, PK(vault_id, device_id))`
15. `sync_outbox(operation_id PK, channel IN ('powlshaw','byos'), scope_key, root_ref, entity_ref, op, payload_json, expected_revision, state, retry_at)`
16. `applied_operations(channel, scope_key, operation_id, digest, applied_at, PK(channel, scope_key, operation_id))`
17. `sync_cursors(channel, scope_key, stream_ref, epoch, seq, checkpoint_json, PK(channel, scope_key, stream_ref))`
18. `sync_conflicts(id PK, scope_key, entity_ref, base_revision, local_version_json, remote_version_json, state, created_at)`
19. `byos_tombstones(vault_id, entity_ref, generation, operation_id, deleted_at, deletion_flags, PK(vault_id, entity_ref, generation))`
20. `jobs(id PK, scope_key, kind IN ('import','migrate','byos_transfer','purge_book','build_fts'), root_ref, generation, phase, checkpoint_json, retry_at)`

### 4.2 版权下架（`taken_down`）与退登的三阶段崩溃可恢复清除协议

SQLite、FTS5 与文件系统无法跨介质共享单一事务，必须通过以下三阶段协议实现 **收到下架 `<= 1s` 禁读且崩溃重启零复活**：

1. **阶段一（内存瞬时禁读，`<= 1s`）**：收到可信 `taken_down` 状态 → 立即关闭当前阅读器会话、吊销该书 `sessionKey` 资源句柄、清空内存选区/图片解码缓存/跳转栈，并同步写入 `jobs(kind='purge_book', root_ref=bookId)`；
2. **阶段二（数据库事务净化）**：在 `BEGIN IMMEDIATE` 内将用户本人纯笔记脱离原书（置 `book_id = NULL`，**彻底清空 `quote`、`locator_json` 中的 `exact/prefix/suffix/cfi` 与草稿中的受限原文**，仅留本人撰写的 `note` 纯文字），删除 `reading_fts`（已开 `secure-delete=1`）、`spine_items`、`assets`、`remote_cache`、`sync_outbox`、`sync_conflicts`、`reading_progress` 与 `local_books` 根记录后提交；
3. **阶段三（文件与 WAL 收尾）**：关闭该书独立 FTS 索引库句柄 → 将 `accounts/<scope>/books/<bookId>` 原子移入 `quarantine-delete/` 递归删除 → 对 `account.sqlite` 执行 `PRAGMA wal_checkpoint(TRUNCATE)`（遇忙重试直至完成）→ 标记 `purge_book` 任务完成。App 每次冷启动最先扫描未完成 `purge_book` 任务续跑，未清理完前严禁重开该书。

### 4.3 `ReaderHostPort` 同核窄契约、定位与光学排版公式

- **同核接口**：宿主与阅读核仅通过带信封 `ReaderEnvelope<T> = { protocol: 1, sessionId, generation, seq, payload }` 的 `ReaderHostPort`（命令：`open | navigate | turn | layout | marks | annotations | suspend | resume | destroy`；事件：`ready | opened | position | selection | layoutApplied | intent | externalLink | error`）通信；**严禁在协议中暴露任何任意 SQL、文件路径、URL fetch、Token 或脚本执行接口**。
- **双偏移定位 `TextLocator` & 稀疏纠偏 `ComicLocator`**：保留 UTF-16 `[startUtf16, endUtf16)`（对齐 `rebinding.ts`）与 Unicode 码点 `[startCodePoint, endCodePoint)`（对齐 W3C 导出，防四字节汉字错位），TXT/MD 额外记录源字节偏移与 `splitter` 版本；漫画跨页纠偏采用稀疏 `slot_delta`（`slot = pageIndex + delta`）；漫画首开排除封面与空白页采样最多 7 张内容页，按 `median(height / width) >= 2.2` 自动选 `上下滚动`，否则进 `左向右` 并底部非阻断提示一键切 `右向左（日漫）`。
- **TXT/MD 流式跨块解码**：单次读取 `64–256 KiB`，先判 BOM 与 UTF-16 字节分布再判二进制 NUL（防误杀无 BOM UTF-16），全程复用**同一个 `TextDecoder(..., { stream: true })`** 跨块保留未完多字节、CRLF 与 Markdown 围栏状态。
- **光学字号与 120 组对比度门禁**：
  - 复用 `reading-fonts.ts` 8 种内置字体 `opticalScale`，按 `effectiveFontSize = Math.round(baseSize * opticalScale * 10) / 10` 计算（手机 `<640px` 三档名义字号 `16/18/20px`、行高系数 `1.70/1.80/1.90`、段距 `6/9/12px`、左右边距 `16/20/24px`；平板 `>=1024px` 双栏行高 `1.75/1.85/1.95`、外边距 `40/48/56px`、栏距 `32/40/48px`，单栏不足约 18 字自动退回单栏）。
  - `[data-reading-surface="true"]` 下定义 `--mark-red: var(--accent-vermilion)`、`--mark-green: var(--zone-salon-ink)`、`--mark-yellow: #8c6200`（夜间 `#ddb052`）、`--mark-gray: var(--ink-secondary)`，底色取 `color-mix(in oklab, var(--mark-ink) 10%, var(--bg-sheet))`（选中态 **`14%`**）；因浅底色与原纸对比度 `< 3.5:1`，**「马克笔底色」样式统一渲染 `10% 浅底色 + 1px 同色细底线`**，确保 10 套纸色×4 色×3 状态共 120 组实测最低标记对比度 **`3.659:1`**、正文最低 **`9.468:1`**、`--ink-secondary` 辅助字最低 **`5.820:1`**（写入 `verify-tokens-contrast.mjs`）。
- **Android 16 预测性返回唯一所有权**：由原生单一 `OnBackPressedCallback` 依据当前可见容器上报的 `{ ActiveSurface: Shell|Reader|Community, TopLayer: Selection|Lightbox|Sheet|SearchPreview|HUD|None }` 同步快照决策（`Start` 冻结目标 → `Progress` 仅视觉预览 → `Cancel` 零状态变更 → `Commit` 仅关一层），停用 Capacitor `App` 插件与网页侧重复返回拦截防一次手势关两层。

### 4.4 `v0.2.12 → V2` 三源无损迁移与 BYOS 不可变批次日志段

- **三源迁移（免发过渡包）**：① 原生 `DATA/offline-library/` 直读；② 本地旧源 `legacy-export.html` 分块（`<= 128 KiB` 帧 + 游标禁 `getAll()`）导出 `powlshaw-offline-fonts`（最高 30 MiB）与离线滚动位；③ 远端 `https://powlshaw.com/mobile-migrate` 分块导出 `powlshaw-offline-reading-v1`、`powlshaw-reader-fonts` v2（最高 150 MiB）及草稿进度，并通过 **30 秒一次性挑战码（`POST /api/mobile/session/code` → `exchange`）** 换取独立设备 `Bearer` 会话；验证迁移成功后按账号迁移或清除遗留明文缓存；清理 `MainActivity.java` 与 `SceneDelegate.swift` 中一切把主壳跳回远程 URL 的旧逻辑。
- **BYOS 批次日志段结构**：
  - 目录：`vault/writers/<deviceId>/<writerEpoch>/head.json`、`vault/journals/<deviceId>/<writerEpoch>-<seq>-<digest>.ndjson`（每段上限 `50–100` 操作或 `128–256 KiB`）、`vault/objects/<contentHash>`（5 MiB 分片断点续传）、`vault/snapshots/<snapshotId>.json`；
  - 规则：只创建新段绝不原地覆盖（OneDrive PUT 显式冲突失败校验，Google Drive 持久化预生成文件 ID 防同名重复）；设备恢复或克隆必须递增 `writerEpoch`；先传日志段校验成功再更新 `head.json`（`head.json` 仅作加速提示，支持扫日志段与多 writer 快照重建）；删除含实体 `generation` 代际（旧设备迟到修改不能复活已删书），**Phase 1C 首发关闭自动墓碑 GC**；「仅删除本地文件」置 `local_file_released = 1` 防止下次同步自动重下原书。

---

## 5. 服务端迁移 `0015`、五类准入谓词、时长去重与全站去剧透改造

### 5.1 书目状态机与五类准入谓词（`server/reading/permissions.ts`）

修复 `admin.ts:252-283` 普通软删混写 `status = 'taken_down'` 及 `permissions.ts:90` / `queries.ts:43` 漏映射 `deleted_at` 的缺陷（合并为单一完整 `ReadingBookRow` 映射函数，缺权限字段拒绝授权）：

- `A` = 有效登录活跃账号；`E` = 当前账号持有该书 `reading_enrollments`；
- `L`（未版权下架）= `b.status IN ('recruiting','active','concluded') AND b.taken_down_at IS NULL AND COALESCE(b.deleted_from_status,'') <> 'taken_down'`；
- `P`（公开可见）= `L AND b.deleted_at IS NULL`；
- **五类静态 SQL/TS 等价谓词**（不再接收 `chapterIndexSql` 章节锁参数）：
  1. `readingPublicSql`（大厅/搜索/RSS/SEO/作者公开页）= `P`
  2. `readingOverviewSql`（书目详情）= `P OR (A AND E AND L)`（拆分公共缓存 `loadPublicReadingOverview` 与 `private, no-store` 动态查询 `loadViewerReadingOverview`，严禁软删书进入共享 `'use cache'`！）
  3. `readingBodySql`（章节正文/受控插图/书内检索/本人书签）= `A AND L AND (E OR (P AND b.status = 'concluded' AND b.access_mode = 'concluded_members_readonly'))`
  4. `readingEnrollmentSql`（新增报名，**含 `concluded` 结营补报名**）= `A AND P`
  5. `readingInteractionSql`（共读共享批注/回复/点赞/已有报名进度同步，**含软删书老成员**）= `A AND E AND L`

**强制五步上线顺序**：① 先上线兼容新旧状态的五类谓词与 31 处公开过滤 → ② 确认旧实例退出并刷新共享缓存 → ③ 执行一次性 SQL 修复已确认普通软删记录（`WHERE status='taken_down' AND deleted_at IS NOT NULL AND taken_down_at IS NULL AND deleted_from_status IN ('recruiting','active','concluded')`）→ ④ 重建搜索索引与章节共享批注计数 → ⑤ 开放新版后台软删/下架分离操作与移动端增量接口。

### 5.2 迁移 `0015_mobile_reading_and_sync.sql`（`53 → 63` 表）与备份脚本同步修复

1. **既有表增列**（不设任何租约或内容密钥列）：
   - `reading_books.content_revision INTEGER NOT NULL DEFAULT 1 CHECK(content_revision >= 1)`
   - `reading_chapters.shared_bubble_count INTEGER NOT NULL DEFAULT 0 CHECK(shared_bubble_count >= 0)`
   - `sessions.session_kind TEXT NOT NULL DEFAULT 'web' CHECK(session_kind IN ('web','device'))` + `sessions.parent_session_id TEXT NULL REFERENCES sessions(id) ON DELETE CASCADE`（网页 Cookie 仅认 `'web'`，`/api/mobile/*` Bearer 仅认 `'device'`，同一请求禁混带 Cookie 与 Bearer，注销设备级联吊销派生社区会话）。
2. **新增 10 张表**：
   - `mobile_streams`（`id PK, kind IN ('book','user'), scope_ref, epoch, head_seq, floor_seq, bulk`）
   - `mobile_changes`（`stream_id, seq, entity_kind, entity_ref, root_ref, op IN ('upsert','delete','reset'), created_at`, `PK(stream_id, seq) WITHOUT ROWID`）
   - `mobile_circle_feed`（`seq PK AUTOINCREMENT, kind, entity_ref, root_ref, created_at`，有界 8,192 行；读取 `LIMIT 30` 后主键合批验权、按最后扫描候选推进游标、严禁循环补满 30 条，单次预算 `<= 400 rows_read`；配 `POST /api/mobile/circle/validate` 批量校验客户端最多 100 条/24h TTL 短期动态缓存的撤回与转私密）
   - `mobile_mutation_receipts`（`PK(user_id, operation_id) WITHOUT ROWID`，保留 30 天）
   - `mobile_session_codes`（30s 一次性挑战码哈希）
   - `local_reading_shares`（7 位 `policy_mask 0..127`，各字段附 SQL `CHECK` 未授权位强制 `IS NULL`，带 `expectedRevision` 防旧设备迟到覆盖私密状态）
   - `local_reading_excerpts`（摘句 `<= 300` 码点、想法 `<= 1,000` 码点）+ `local_excerpt_replies` + `local_excerpt_reactions`（`WITHOUT ROWID`）
   - `reading_time_days`（`PK(enrollment_id, day_utc) WITHOUT ROWID`）
3. **触发器与 `bulk` 集中 `reset` 分流**：普通单行增删改（含气泡更新为 `[批注已撤回]` 时按同步 `delete` 扣减计数并清缓存引文，排除仅 `replies_count` 变化的父表重复触发）走 `AFTER TRIGGER`；合章/调序/重拆章/撤书/软删/恢复在写事务内将目标流 `bulk = 1` → 业务变更与重算计数 → `epoch + 1` 并仅写 **1 条 `reset`** → `bulk = 0`。
4. **必须同步修复 `server/backup/bundle.ts`（P0）**：
   - 修复 `bundle.ts:227` 对所有表硬查 `SELECT rowid AS __rowid, *` 导致 4 张 `WITHOUT ROWID` 新表直接报错的问题（仅对 `search_documents` / `search_documents_fts` 查显式 `rowid`）；
   - 修复 `bundle.ts:1150-1155` 灾难恢复时暂停全部新增业务派生触发器并在恢复后使移动端旧游标整体失效；主权公开归档排除全部新增同步与个人分享表；同步更新 `table-names.ts`、`table-rows.ts`、`db-fk-check.ts` 与 `db-migrate.test.ts`（`53 → 63`）。

### 5.3 多设备乱序阅读时长区间并集去重算法（`reading_time_days`）

- **结构与不变量**：按 `(enrollment_id, day_utc)` 存储当日有序无重叠半开区间数组 `spans_json`（偏移 `0..86400` 秒）与 `covered_seconds`；保留 `reading_enrollments.reading_seconds` 累加值，将既有 `reading_time_through` 冻结为升级前历史边界（不再前推）。
- **合并公式**：客户端每次合批提交（`<= 24` 段、总长 `<= 3600s`、带 `operationId`）先截断至服务端 `now`，在有效窗口 `[max(now - 14*86400, frozenReadingTimeThrough, enrolledAt), now)` 内按 UTC 日切分，一次取出涉及的 `<= 15` 个日桶，计算并集增量 $\Delta = |U \cup I| - |U|$ 写入 `reading_seconds` 与幂等回执（超过 14 天窗口部分返回 `outsideWindowSeconds` 供本机统计保留，跨窗口边界段仅裁剪不整段丢弃）。
- **位置解耦与事务回滚**：`timeOnly` 请求**严禁修改 `updated_at / last_read_at / current_chapter_index`**（避免干扰 30 秒跨设备阅读位置竞争）；在 `withWriteTransaction` 内拒绝请求必须先于写入或抛受控异常回滚；同步更新 `tests/reading-time.test.ts:51-89` 旧漏算断言。

### 5.4 全站去剧透锁、长评一行直白提示与结营补报名改造清单

- **三处长评折遮同步清理**：① `packages/contracts/src/dto/reading.ts:70-86` 停止在 `hasSpoilerWarning` 或 `max_spoiler_chapter_index` 时将 `contentHtml` 置 `null`；② `ReadingBookClient.tsx:553-563` 移除 `needsFold` 二次折遮与展开请求；③ `reading/[slug]/essays/[essayId]/page.tsx:146-185` 移除 `<details>` 折叠，统一在勾选 `has_spoiler_warning` 时于标题信息下方直排一行 `12px --font-ui 500` 提示 **`作者提示：本文包含关键剧情剧透`**。
- **结营补报名入口补齐**：保留 `enroll.ts` 允许 `concluded` 报名，修复 `ReadingBookClient.tsx:250-291`、`ReadingHallClient.tsx:361-400` 与 `ProgressMatrixSection.tsx`，使未报名成员在结营书目上清晰可见次操作/主操作 **`报名共读`**（在阅读室内首次点写批注弹出非丢失上下文的就地报名）。
- **首读清洁纸面与矩阵去排名**：`server/reading/workbench.ts:78-88` 首帧不再默认内嵌整章共享批注（待用户点章末 `查看本章批注` 或开启本书 `始终显示批注` 时加载）；`BubbleNotesDrawer` 成员筛选改用书内稳定不透明引用（废除按 `displayName` 聚合与按数量倒序）；进度矩阵改用 `idx_reading_matrix_cursor(book_id, enrolled_at, id)` 首屏本人 + 29 人游标分页。
- **严禁误删的 6 条红线**：作品手写 `[黑幕]`（`has_heimu_spoiler`）、`private_self` 本人可见、`CHAPTER_NOTE_PARAGRAPH_INDEX = -1`、公开长评引文 `<= 1000` 字、D85 `reviewer_user_id` 零暴露、历史 `submitted_sealed`/草稿/未认领笔名保护；施工时同步更新 `AGENTS.md` 与 `docs/superpowers/specs/v6/07-reading.md` 中的旧章节锁条款。

---

## 6. 分阶段施工路线、五项按需 PoC 与统一门禁

### 6.1 按阶段依赖分批的五项技术验证（已裁撤原 `P0-D`）

| 准入节点            | 编号与内容                                 | Go 放行硬指标                                                                                                                                                                                                  | No-Go 无损切换方案                                                                                                 |
| ------------------- | ------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| **正式开工第 0 步** | **独立安全微提交**                         | `apps/web` `fflate` 升至 `>= 0.8.4`，`pnpm verify && pnpm build` 全绿                                                                                                                                          | —                                                                                                                  |
| **Track 1 准入**    | **`P0-B` 容器竞速与黄金原型**              | `>= 100` 恶意/异常 EPUB 零脚本/零外连/零桥调用；C 与 A′ 同跑黄金闭环，Android/iOS 点按/选区/翻页成功率 `>= 99.5%`，帧耗达标                                                                                    | 方案 C 任一指标不过立即锁定方案 A′（同一 `ReaderHostPort` 零重写）；iOS 遇 Bug 218086 启用 Reader 域内受控静态 DOM |
| **Track 2 准入**    | **`P0-C` 大文件流式与字体内存**            | 4 GB Android 基准机 + 最低支持 iPhone 打开 `512 MiB` EPUB/CBZ、30 MiB 字体与 30 MiB 跨块 GB18030/UTF-16 TXT 翻页 1,000 次零崩溃，稳定额外内存 `<= 150 MiB`（`1 GiB` CBZ 作防崩压测）；MOBI/AZW3 独立测内存峰值 | 收紧解码窗口与缩采样；复杂超限 MOBI/AZW3 拦截提示「此文件暂不支持」，不阻塞主线                                    |
| **覆盖 V1 升级前**  | **`P0-A` 三源迁移与双分区隔离**            | Android Release 与 iOS 重签覆盖升级实测：原生目录 + 本地旧源字体 + 远端 `/mobile-migrate` 分块迁移、30s 会话兑换、双账号隔离通过                                                                               | 异常环境回退旧版内导出备份 + V2 一键恢复（书架/我的永久保留手动备份导入入口）                                      |
| **Track 3 准入**    | **`P0-F` BYOS 双云盘批次日志**             | 有 GMS / 无 GMS / iOS 实测 Google `drive.file` 与 OneDrive `AppFolder`：`.ndjson` 批次段并发合并、5 MiB 续传 20 次中断恢复、120 序乱序删书零复活                                                               | 无 GMS 引导 OneDrive/本地备份；OneDrive 上传会话受限自动切 `.part` 分块对象                                        |
| **Track 4/5 准入**  | **`P0-E` 迁移 `0015`、读行预算与下架清理** | 内存+Turso HTTP 实测：`0015` 迁移与 `bundle.ts` 63 表备份恢复全过、动态单次 `max(rows_read) <= 400`、32,000 批时长去重一致、收到 `taken_down` `<= 1s` 禁读且重启 FTS5 零残留                                   | 动态降页大小至 15 条并缩窄候选源                                                                                   |

### 6.2 推荐施工轨道（Tracks 0–5）

- **`Track 0`**：独立提交 `fflate >= 0.8.4` 安全升级。
- **`Track 1`（黄金阅读原型 & `P0-B`）**：搭建 `DP-1` 定位/光学字号契约 + `DP-2` 标准原生 SQLite/流式资源处理器 + `DP-4/5` 补丁版 `foliate-js` 与 `ReaderHostPort`（C vs A′ 择优定型），跑通黄金阅读闭环并完成 `verify-tokens-contrast.mjs` 120 组划线对比度扩展。
- **`Track 2`（本地完整阅读器、四栏主壳 & `P0-C/P0-A`）**：落地双物理分区 20 表 + FTS5 `secure-delete`、`书架 / 共读占位 / 社区(PowlShawCommunity/2 单层顶栏融合) / 我的`、`EPUB/TXT/MD/CBZ/ZIP/固定版式EPUB` + 独立门禁 `MOBI/AZW3`、完整 `360px` 直白 HUD/实时排版/漫画模式、Android 16 统一返回状态机、本地 `.md/.json/.zip` 备份与三源无损升级迁移。
- **`Track 3`（个人云盘同步 & `P0-F`）**：落地 `StorageAdapter`（Google Drive + OneDrive）、`.ndjson` 不可变批次日志段、5 MiB 大文件续传、两级直白删书与多端笔记冲突合并界面。
- **`Track 4`（服务端 `0015`、备份修复与全站去剧透重构 & `P0-E`）**：按五步安全顺序上线五类准入谓词、迁移 `0015`、`backup/bundle.ts` 修复、`reading_time_days` 多端时长并集、全站去章节锁 + 长评一行直白提示 + 结营补报名按钮修复，并同步更新 `AGENTS.md` 与 `v6/07-reading.md`。
- **`Track 5`（共读整书离线、动态互动与双端发版）**：落地共读一键下载整本书、下架三阶段清理、站内作品快照 `＋ 加入书架`（`默认样式 ⇄ 原作样式`）、`共读 → 动态`（含公开本地书摘句回复/点赞与 24h 短期缓存撤回校验），通过全仓 `pnpm verify && pnpm build` + Android R8/16 KiB 页真机 Maestro 验收 + iOS `PrivacyInfo.xcprivacy` 归档验收。
