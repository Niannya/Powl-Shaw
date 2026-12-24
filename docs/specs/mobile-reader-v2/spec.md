Status: approved (2026-12-24 · V2.3 自包含统合终审版，完整包含 V2.1–V2.2 底座与四模型审美圆桌 A1–A8 统合契约，主创已批准开工)

# PowlShaw（破晓）App V2 原生阅读器、个人书架与共读联动技术规格（`spec.md` · V2.3 自包含主稿）

> 本文为 **100% 自包含工程技术主稿**（彻底闭合 `P0-01`，无需回查旧 Git 提交），完整承接 [design.md](./design.md)（`M01–M12` + `Q1–Q11` + `U1–U10` + `A1–A8`）与 [visual-system.md](./visual-system.md)（`V-01–V-28`），并合入全部八轮多模型（**Codex `gpt-6.3-astra · max + Fast` × Gemini Neon XH × Gemini Helium XH × Gemini Carbon High**）源码审计、现网像素走查与 SQLite 3.53 / `culori` / 几何枚举实验结论。
> **当前边界**：在主创批准将首行改为 `Status: approved` 进入编码轨道前，主仓业务代码、`package.json` 与数据库迁移保持零修改。

---

## 1. 核心架构收敛总览（`R-1..R-10`）

| #        | 架构议题                   | V2.2 终审定案（最高工程约束）                                                                                                                                                                                                                                                                                                            | 实证依据与工程收益                                                                                                                                      |
| -------- | -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **R-1**  | **同核阅读容器**           | **同核 `ReaderHostPort`（带 `ReaderEnvelope<T>` 代次序号信封）：方案 C（单主壳 WebView + 跨源隔离 Reader 子 iframe）优先竞速，方案 A′（按需单活独立 Reader WebView，与社区互斥存活）保底**，黄金原型与样稿先行（`Q1`）                                                                                                                   | 省去常驻 3 WebView 内存开销；`footnoteTap` 传无 HTML 纯数据 `runs` AST，杜绝宿主二次 HTML 解析风险                                                      |
| **R-2**  | **社区融合与报刊目次**     | **独立 `PowlShawCommunity/2` 副容器 + 离线非对称双线报刊三卷目次页（补齐 `/bulletins`、`/past`、`/inbox`、`/search`）+ 网页 100% 实色不透底 `58px` 单层顶栏融合 `← 返回` / 单篇 `＋ 加入书架` / 活动与合集实体 `＋ 整卷加入书架`（并隐藏遮挡尾行的移动端右下悬浮圆 `↑`）**（`Q2/U7/A7`）                                                 | 根治 `native-bridge.ts:149` / `AppBottomNav.tsx` 双壳重叠、半透明顶栏东京塔穿字与悬浮回顶遮挡；合集识别绑定已验证实体（覆盖 `/salon/threads/<postId>`） |
| **R-3**  | **无加密双物理分区**       | **全部共读书支持下载整本书 + 无限期离线 + 取消本地加密与租约**；弃用默认捆绑 SQLCipher 的 `@capacitor-community/sqlite@8.1.1`，采用 **标准原生 SQLite（确保 `>= 3.42` FTS5 `secure-delete=1`）+ 双物理分区（`personal/` vs `accounts/<scope>/`）20 张业务表**（`Q3`）                                                                    | 免除 SQLCipher 体积、16 KiB 页与出口合规风险；若低版本 Android 系统 SQLite `< 3.42`，随包提供无 SQLCipher 的标准 SQLite 编译版                          |
| **R-4**  | **书目三态五谓词**         | **分离五类准入谓词（`L/P/E/A`）**：`taken_down` 版权下架联网 `<= 1s` 停读并三阶段清本机正文缓存；`deleted_at` 普通软删隐藏公开入口但**老报名成员照常读写**；**`concluded` 已结营继续开放补报名写批注**（`Q4`）                                                                                                                           | 修复 `admin.ts:280` 状态混写、`permissions.ts:90`/`queries.ts:43` 漏映射 `deleted_at` 及结营页隐藏报名按钮的历史缺陷                                    |
| **R-5**  | **全站去剧透锁**           | **全站（App + Web）取消自动章节锁与三处长评折遮框**；共读新章**默认直接显示他人批注**（`workbench` 保留首帧拉取，提供按书记忆的手动「隐藏批注 / 显示批注」开关，切章不重置）；`共读 → 动态` 用主动筛选替代强制折叠；长评保留一行直白提示（`Q5/D93` 2026-12-24 修订）                                                                     | 修复 `dto/reading.ts:79` 服务端抹空剧透长评正文，同时保留手写 `[黑幕]` 与极简交互体验                                                                   |
| **R-6**  | **20 表、BYOS 与跨卷笔记** | 本机保持 **20 张表**（`local_books` 含 `site_anthology`，`spine_items/marks` 增精确 `canonical_work_slug / canonical_chapter_slug`，`marks` 增 `pinned`）；站内作品个人笔记按 `scope_key + canonical_work_slug` 单份实体跨卷同源投影；BYOS 采用 **`.ndjson` 不可变批次日志段**（`Q9/U7/U8`）                                             | 300 操作云盘请求减少 96%+；`D79` 撤稿与 `D22` 转私密支持按精确列与 `fts_rowid` 局部无残留清理，零前缀 `LIKE` 误删                                       |
| **R-7**  | **迁移 `0015` 与备份修复** | 服务端迁移 `0015`（`53 → 63` 表）**同步修复 `server/backup/bundle.ts:227` 对 4 张 `WITHOUT ROWID` 新表的 `SELECT rowid` 崩溃**与恢复期派生触发器暂停/游标失效；时长改为 `reading_time_days` UTC 日分桶区间并集（`timeOnly` 解耦 `updated_at`）                                                                                           | 内存重放 `0000–0015` 全通过，32,000 批乱序时长并集零误差                                                                                                |
| **R-8**  | **整卷两阶段打包**         | `POST /api/mobile/anthology/pack` 拆为 **`manifest` + `content` 两阶段有界游标分批**（每批 `<= 8` 章、`<= 2 MiB`、`<= 300 rows_read`）+ `validate` 三维对账（`source + membership + content`）+ 虚拟季刊扉页（`U7`）                                                                                                                     | 彻底解决 200 章长篇合订卷单次查询击穿 `300 rows_read` 与 Vercel `4.5 MB` 响应体上限问题                                                                 |
| **R-9**  | **本地随笔抽屉与空房间**   | `发到展厅随笔` 采用**本地同构素纸抽屉 + 离线 Outbox `联网后发布` + `POST /api/mobile/salon/notes`**（修 `8,000` HTML 静默截断、校验关联笔名、持久化章节版本引用、单写事务幂等）；空房间冻结 `@powlshaw/contracts` `wander-text-v1` + `GET /api/works/[slug]/quote-resolve`（`U7`）                                                       | 地铁离线可用、零启动副 WebView 延迟；长篇第 17 章摘句在空房间 100% 逐字精确恢复，绝不回退简介或误降级 `user_note`                                       |
| **R-10** | **多形态、极暗、原生安全** | 角色感知极暗色板（180 组 0 违规 + 纯函数派生主题）；二维 `W × H` 自适应（矮窗 `92px` 两行划词坞 + 切比雪夫矩形圆滴聚类 + 单调漫画半页槽）；Android 单 `ParcelFileDescriptor` `fstat` 防糊涂代理人导书；TXT `decode(chunk,{stream:true})` + 三窗预览 + 字节区间优先重绑；iOS `sceneWillResignActive` 遮罩联动快捷方式书名脱敏（`U1–U10`） | 全方位闭合视觉、几何、数据一致性与原生边界安全                                                                                                          |

---

## 2. 开源组件选型与原生能力合规边界

| 能力模块                           | 选定实现与版本边界                                                                                                                                                                                                          | 协议                    | 关键安全与工程约束                                                                                                                                                                                                                                                                                                               |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **移动宿主框架**                   | Capacitor **`8.7.1`**（锁定，不升 9.x）                                                                                                                                                                                     | MIT ✅                  | Android `compileSdk = 36 / minSdk = 24`；iOS `15.0+` SPM；开工第 0 步先独立将根仓/Web `fflate` 从 `0.8.3` 升至 **`>= 0.8.4`**（修 `CVE-2026-142183`）；**不建桌面 Widget Extension** 保 iOS 无签名 `.ipa` 侧载兼容                                                                                                               |
| **排版与解析核**                   | `johnfactotum/foliate-js`（锁 Commit，留 `LICENSE`，vendored 至 `apps/mobile/vendor/foliate-js/`）                                                                                                                          | MIT ✅                  | 移除 PDF 模块与旧 `fflate`；修补 `paginator.js`/`fixed-layout.js` **移除 `allow-scripts`**；修补 `view.js`/`epub.js` 禁用整包 `BlobReader`；原始章节解析期先建立脚注目标索引并提取纯数据 `runs` 树                                                                                                                               |
| **流式 ZIP 读取**                  | `@zip.js/zip.js`（锁稳定版）                                                                                                                                                                                                | BSD-3-Clause ✅         | 自定义原生按 Offset/Length 随机读取 Reader，支持 Zip64；强校条目数 `<= 20,000`、解压膨胀比、路径穿越与加密归档拒收                                                                                                                                                                                                               |
| **本机数据库**                     | **自研极薄标准原生 SQLite 适配层**（**弃用 `@capacitor-community/sqlite@8.1.1`**）                                                                                                                                          | 自有 / Public Domain ✅ | 开启 `WAL`、`foreign_keys = ON`、`secure_delete = ON` 与 FTS5 `secure-delete=1`（要求 SQLite `>= 3.42.0`；因 Android API 24–34 部分系统自带 SQLite `< 3.42`，Android 端统一随包编译标准无 SQLCipher 的 SQLite `>= 3.45` 并过 16 KiB 页对齐校验，iOS 运行时实测校验 FTS5 `secure-delete`）                                        |
| **凭据安全存储**                   | `@aparajita/capacitor-secure-storage@8.0.1`（或极薄 Keystore/Keychain 桥）                                                                                                                                                  | MIT ✅                  | 仅存移动端 `Bearer` 设备会话令牌与 Google/OneDrive OAuth 刷新凭据；配置 Android `dataExtractionRules` 排除设备迁移拷贝                                                                                                                                                                                                           |
| **文件选择与入站打开**             | 原生 `ACTION_OPEN_DOCUMENT` + 受保护入站 `ACTION_VIEW/SEND` + iOS `UIDocumentPicker` / `CFBundleDocumentTypes` + App/Universal Links                                                                                        | 自有 ✅                 | 弃用已废弃的 `@capawesome/capacitor-file-picker`；严格执行 §4.5 **单 `ParcelFileDescriptor` `fstat` 防糊涂代理人协议**，按 `64 KiB` 分块流式入 `staging/`，**严禁整包 Base64 跨桥**                                                                                                                                              |
| **词典、快捷方式、常亮与隐私遮罩** | `NativeLookup` + `NativeShortcuts` + `PrivacyVeil` + `@capacitor-community/keep-awake` + `@capacitor/screen-orientation`                                                                                                    | 自有 / MIT ✅           | 查词仅用户点击触发（iOS `UIReferenceLibraryViewController` / Android `ACTION_PROCESS_TEXT`）；动态快捷方式清理/整合既有 `res/xml/shortcuts.xml` 遵守平台上限且在开启隐私遮罩时自动隐去书名；iOS 用 `SceneDelegate.sceneWillResignActive` 同步盖遮罩，Android 13+ 用 `setRecentsScreenshotEnabled(false)`（禁常驻 `FLAG_SECURE`） |
| **仓内共享纯算法与原语**           | `reading-fonts.ts`、`excerpt-card-export.ts`（增末行单字平衡回拉防孤字）、`Fleuron.tsx`（`cjk-rings / eclipse-phases`）、`DayNightToggle.tsx`、`bubble-anchors.ts`、`rebinding.ts`、`empty-room-codec.ts`、`wander-text-v1` | 本仓自有 ✅             | 纯算法沉淀至 `packages/contracts/src/**`；日常书摘保持现网 4 套 `560px` 横排零分叉，读完纪念卡共用同一安全像素预算与排版引擎输出 `3:4` 竖幅活版藏书票（`540×720 @2×`）                                                                                                                                                           |
| **纯交互参考（禁引代码）**         | `readest/readest`、`pacexy/flow`（AGPL-3.0）、`Jane Reader`、`KOReader`、`Mihon`                                                                                                                                            | AGPL / 闭源 ⚠️          | **严禁复制一行源码**                                                                                                                                                                                                                                                                                                             |

---

## 3. 全局架构、容器隔离与 `FR × DP` 单向解耦

### 3.1 容器拓扑（方案 C 优先竞速 vs 方案 A′ 按需单活保底）

```mermaid
flowchart TD
  subgraph Shell["主壳 WebView (https://localhost / capacitor://localhost · 常驻)"]
    AppUI["双形态四栏(底栏⇄72px左轨): 书架 / 共读 / 社区三卷扉页 / 我的 + 本地展厅随笔抽屉 + HUD/划词坞(方案 C)"]
    NativeCap["受限原生能力桥(仅主 frame 绑定): 标准 SQLite >=3.42(双物理分区) · 单FD流式IO · SecureStorage · Sync · Lookup · Shortcuts · PrivacyVeil"]
  end

  subgraph PathC["方案 C (优先竞速): 同 WebView 内跨源隔离 Reader 域"]
    CFrame["可信阅读控制器 (Android: https://psreader.androidplatform.net · iOS: psreader://app)"]
    CDoc["无脚本书籍内容层 (CSP: script-src 'none' / 受控静态 DOM 分页层)"]
    CFrame --> CDoc
  end

  subgraph PathA["方案 A′ (保底): 按需单活独立 Reader WebView (与 Community 互斥存活)"]
    AWV["无 Capacitor 独立 WebView: 同一 ReaderHostPort + 同一 React HUD 包 + 补丁版 foliate-js"]
  end

  subgraph ResSvc["只读会话资源处理器 (短生命周期 sessionKey + generation)"]
    BookRes["按 offset/chunk 流式供给当前书章节/图片/单活跃字体 (CSP: default-src 'none')"]
  end

  subgraph Comm["按需独立 Community WebView (UA: PowlShawCommunity/2 · 无高权原生桥)"]
    WebSSR["https://powlshaw.com 单层顶栏融合 (← 返回 / + 加入书架 / + 整卷加入书架) · 派生 web 会话 Cookie"]
  end

  AppUI -- "ReaderEnvelope<ReaderCommand/Event> (含 appearanceRevision & ackSeq)" --> CFrame
  CFrame --> BookRes
  CDoc --> BookRes
  AppUI -. "若 P0-B 切 A′: 同一协议走原生转发" .-> AWV
  AWV -.-> BookRes
  AppUI -- "30s 一次性兑换码 / 单篇与合订入架指令 / 空房间 #room= 跳转" --> WebSSR
```

#### 方案 C 必须全部通过的 7 项安全与交互准入（`P0-B`）

1. **关闭 Capacitor Android 额外全局桥插件**：在 `Bridge` 配置中显式禁用内置 `CapacitorCookies`（`CapacitorCookies.java:22-23`）与 `CapacitorHttp`（`CapacitorHttp.java:31-32`）的 `addJavascriptInterface` 注册；
2. **禁止主桥旧接口回退**：验证 `MessageHandler.java:27-41` 仅运行现代 `WebMessageListener`（强校验 `isMainFrame` + 主壳 Origin），若运行环境触发 `addJavascriptInterface` 回退则直接切方案 A′；
3. **跨源黑名单**：Reader Origin 严禁加入 Capacitor `server.allowNavigation`，确保 iOS `WebViewDelegationHandler.swift`（`isMainFrame && isTrusted`）与 Android 主桥 100% 拒收子 frame 调用；
4. **通道握手绑定**：`MessageChannel` 仅在同时验证 `event.origin`、`event.source === readerIframe.contentWindow` 与一次性会话随机值后建立（区分运行 `ReaderHostPort` 的可信阅读控制器与 `script-src 'none'` 的纯书籍内容文档），换书或重载立即作废旧端口并递增 `generation`；iOS 自定义 Scheme 若返回不可辨识 `null` Origin 严禁放宽为 `*`；
5. **内层零脚本与 WebKit Bug 218086 兜底**：章节内容入库或渲染前剥离全部脚本/事件属性/危险标签并附 `CSP: default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src <res>; font-src <res>`；若目标 iOS `WKWebView` 在无脚本子层触发 Bug 218086 选区/点击失灵，在隔离 Reader 控制器域内启用受控静态 DOM 分页渲染，**严禁重开 `allow-scripts`**；
6. **帧率与手势不回传**：翻页惯性、正弦纸口微影 $\alpha(t)=\alpha_{\max}\sin(\pi t)$、长按选区手柄、划线矩形与圆滴碰撞聚类全部在 Reader 核内闭环（`60Hz <= 16.67ms` / `120Hz <= 8.33ms`），`排版` 滑块拖动发合并预览指令而不逐帧等 SQLite 写盘 ACK；
7. **无缝保底切换**：任一安全、系统选区菜单或帧率指标在基准真机不达标，立即启用 **方案 A′**（保证 Reader 与 Community 互斥存活），业务层与协议层零重写。

### 3.2 `FR × DP` 单向依赖矩阵（右上角全 `0`，严防阅读核越权）

| 需求                                                                                   | 物理模块（DP）          | 拟建独占路径                                                                                      | 依赖的下游 DP                |
| -------------------------------------------------------------------------------------- | ----------------------- | ------------------------------------------------------------------------------------------------- | ---------------------------- |
| **FR-1** 双偏移定位、`wander-text-v1`、光学字号、五阶纸色 `fnv1a32`、极暗求解器        | **DP-1** 共享契约核     | `packages/contracts/src/mobile/**`、`algorithms/**`                                               | 无（根模块）                 |
| **FR-2** 标准原生 SQLite `>=3.42`、单 FD 流式导书、词典、快捷方式、隐私遮罩、资源服务  | **DP-2** 原生能力层     | `apps/mobile/src/native/**`、Android `nativeio/`、iOS `NativeIO/`                                 | `DP-1`                       |
| **FR-3** 双物理分区 20 表仓储、跨卷单实体笔记、FTS5 `secure-delete`、三阶段清理任务    | **DP-3** 本地持久化层   | `apps/mobile/src/storage/**`、`migrations/**`、`legacy/**`                                        | `DP-1..2`                    |
| **FR-4** 流式 ZIP、多编码 TXT 三窗预览与字节重绑、脚注 `runs` 提取、`foliate-js` 补丁  | **DP-4** 格式引擎层     | `apps/mobile/src/formats/**`、`vendor/foliate-js/**`                                              | `DP-1..2`                    |
| **FR-5** `ReaderHostPort`、二维双栏/竖排排版、切比雪夫圆滴聚类、单调漫画半页槽         | **DP-5** 隔离阅读核     | `apps/mobile/src/reader/**`（**零数据库/Token/网络直访权**）                                      | `DP-1..2, DP-4`              |
| **FR-6** 书架、自适应划词坞、原位注疏/灯箱、深读备忘/同词回溯、点格日历、纪念卡        | **DP-6** 书架与阅读界面 | `apps/mobile/src/library/**`、`notes/**`、`stats/**`                                              | `DP-1, DP-3..5`              |
| **FR-7** 本地备份（`.md/.json/.zip`）与单云盘 BYOS `.ndjson` 批次日志同步              | **DP-7** 云同步与备份   | `apps/mobile/src/byos/**`、`backup/**`                                                            | `DP-1..3`                    |
| **FR-8** 迁移 `0015`、五类谓词、去剧透、备份修复、两阶段合订接口、随笔接口、空房间解析 | **DP-8** 服务端增量层   | `apps/web/src/server/{reading,salon,works,auth,mobile,backup}/**`、`app/api/**`、`packages/db/**` | `DP-1`                       |
| **FR-9** 共读整书离线、合订卷两阶段同步、本地展厅随笔 Outbox 投递与动态短期缓存校验    | **DP-9** 站内同步层     | `apps/mobile/src/co-reading/**`、`salon-outbox/**`                                                | `DP-1..3, DP-8`              |
| **FR-10** 三卷社区扉页、`PowlShawCommunity/2` 单层顶栏融合、入架触发与 `#room=` 跳转   | **DP-10** 社区融合层    | `apps/mobile/src/community/**`、`apps/web/src/lib/ui/native-bridge.ts` 等                         | `DP-1..2, DP-8..9`           |
| **FR-11** 双形态主壳总装（含本地随笔抽屉装配）、矢量启动资产、单一返回状态机与 CI 门禁 | **DP-11** 应用总装层    | `apps/mobile/src/app/**`、`scripts/{generate-assets,verify-mobile-assets}.mjs`                    | `DP-1..3, DP-5..7, DP-9..10` |

---

## 4. 本地存储 20 表完整定义、精准清理协议、阅读核与原生安全契约

### 4.1 物理双分区与完整 20 张本地 SQLite 业务表定义

```text
DATA (Application Support)/
├── personal/                        # 设备级个人藏书（退登/换号永久保留，允许参与用户 BYOS 云盘同步）
│   ├── library.sqlite               # WAL + foreign_keys=ON + secure_delete=ON
│   ├── books/<bookId>.<ext>         # 本地导入 / 系统「用破晓打开」原书与漫画包（<= 512 MiB）
│   ├── covers/<bookId>.webp
│   ├── fonts/<fontId>.<ttf|otf|woff2>
│   └── indexes/<bookId>.fts.sqlite  # 自存内容 FTS5 索引 (secure-delete=1)
└── accounts/
    └── <opaqueAccountScope>/        # 站内受限分区（按账号或 acct:guest 严格隔离，排除系统云备份与 BYOS 同步）
        ├── account.sqlite           # WAL + foreign_keys=ON + secure_delete=ON
        ├── books/<bookId>/          # 共读整书章节、单篇作品快照与整卷合订文集分篇 HTML/受控插图
        ├── indexes/<bookId>/<rev>.sqlite  # 受管书/合订卷独立自存内容 FTS5 索引 (secure-delete=1)
        └── quarantine-delete/       # 三阶段下架/失权/退登原子移动隔离删除目录
```

**完整 20 张逻辑业务表 Schema**（时间戳统一为 UTC 毫秒整数；`scope_key = 'device' | 'acct:<opaqueScope>' | 'acct:guest'` 非空）：

1. `local_books(id PK, scope_key NOT NULL, source_kind NOT NULL CHECK(source_kind IN ('local','personal_cloud','reading_book','site_work','site_anthology')), remote_ref, edition_id, stable_identity NOT NULL, title NOT NULL, author, format NOT NULL, txt_encoding, content_revision INTEGER NOT NULL DEFAULT 1, availability NOT NULL DEFAULT 'ready', local_file_released INTEGER NOT NULL DEFAULT 0, created_at NOT NULL, last_opened_at)`
2. `assets(id PK, book_id NOT NULL REFERENCES local_books(id) ON DELETE CASCADE, scope_key NOT NULL, canonical_work_slug, canonical_chapter_slug, kind NOT NULL CHECK(kind IN ('source_book','cover','manifest','chapter_html','illustration','custom_font')), relative_path NOT NULL, size INTEGER NOT NULL, digest NOT NULL, mime NOT NULL, revision INTEGER NOT NULL DEFAULT 1, state NOT NULL)`
3. `spine_items(id PK, book_id NOT NULL REFERENCES local_books(id) ON DELETE CASCADE, ordinal INTEGER NOT NULL, kind NOT NULL CHECK(kind IN ('chapter','comic_page')), canonical_work_slug, canonical_chapter_slug, round_event_slug, track_slug, title, href NOT NULL, asset_id REFERENCES assets(id) ON DELETE SET NULL, byte_start INTEGER, byte_end INTEGER, width INTEGER, height INTEGER, placement TEXT, slot_delta INTEGER NOT NULL DEFAULT 0, content_revision INTEGER NOT NULL DEFAULT 1, fts_rowid INTEGER NOT NULL)`（建索引 `idx_spine_work_ref(canonical_work_slug, canonical_chapter_slug)`，**严禁用 `href LIKE 'work:w1%'` 前缀匹配以防误命中 `w10`**；1 条 `spine_item` 严格一对一对应当前索引 generation 内唯一稳定的 `fts_rowid`）
4. `shelves(id PK, scope_key NOT NULL, name NOT NULL, sort_order INTEGER NOT NULL, created_at NOT NULL)`
5. `shelf_books(shelf_id NOT NULL REFERENCES shelves(id) ON DELETE CASCADE, book_id NOT NULL REFERENCES local_books(id) ON DELETE CASCADE, sort_order INTEGER NOT NULL, pinned_at INTEGER, PRIMARY KEY(shelf_id, book_id))`
6. `preferences(scope_key NOT NULL, target_kind NOT NULL CHECK(target_kind IN ('global','format','book')), target_id NOT NULL, key NOT NULL, value_json NOT NULL, revision INTEGER NOT NULL DEFAULT 1, PRIMARY KEY(scope_key, target_kind, target_id, key))`
7. `reading_progress(book_id PRIMARY KEY REFERENCES local_books(id) ON DELETE CASCADE, current_locator TEXT, furthest_locator TEXT, completed_json TEXT NOT NULL DEFAULT '[]', reading_round INTEGER NOT NULL DEFAULT 1, updated_at NOT NULL)`
8. `reading_sessions(id PK, book_id REFERENCES local_books(id) ON DELETE SET NULL, scope_key NOT NULL, started_at NOT NULL, ended_at NOT NULL, active_spans_json NOT NULL, credited_seconds INTEGER NOT NULL, sync_state NOT NULL)`
9. `marks(id PK, book_id REFERENCES local_books(id) ON DELETE SET NULL, scope_key NOT NULL, canonical_work_slug, canonical_chapter_slug, kind NOT NULL CHECK(kind IN ('highlight','note','bookmark','book_note','draft_quote')), pinned INTEGER NOT NULL DEFAULT 0 CHECK(pinned IN (0,1)), anchor_state NOT NULL DEFAULT 'anchored' CHECK(anchor_state IN ('anchored','needs_relocation','detached')), locator_json, quote, note, color, style, tags_json NOT NULL DEFAULT '[]', round INTEGER NOT NULL DEFAULT 1, revision INTEGER NOT NULL DEFAULT 1, state NOT NULL DEFAULT 'active', updated_at NOT NULL)`（建索引 `idx_marks_work(scope_key, canonical_work_slug)` 与部分索引 `idx_marks_pinned(book_id, updated_at DESC) WHERE pinned = 1`；**站内作品个人划线/笔记/作品级备忘以 `scope_key + canonical_work_slug` 为唯一逻辑实体跨单篇书与多合订卷同源投影展示**，整卷级备忘 `canonical_work_slug IS NULL` 归属该合订卷 `book_id`）
10. `drafts(id PK, scope_key NOT NULL, book_id REFERENCES local_books(id) ON DELETE SET NULL, canonical_work_slug, kind NOT NULL CHECK(kind IN ('reading_essay','salon_note','legacy_studio','legacy_review')), title, body_json NOT NULL, remote_ref, updated_at NOT NULL)`
11. `remote_cache(scope_key NOT NULL, kind NOT NULL, remote_ref NOT NULL, root_ref, revision INTEGER NOT NULL DEFAULT 1, payload_json NOT NULL, expires_at INTEGER, validated_at INTEGER, PRIMARY KEY(scope_key, kind, remote_ref))`
12. `publications(id PK, scope_key NOT NULL, book_ref NOT NULL, mark_ref, kind NOT NULL CHECK(kind IN ('book_policy','excerpt')), policy_mask INTEGER NOT NULL DEFAULT 0, remote_ref, expected_revision INTEGER, state NOT NULL)`
13. `byos_accounts(id PK, provider NOT NULL CHECK(provider IN ('gdrive','onedrive')), account_ref NOT NULL, vault_id NOT NULL, credential_ref NOT NULL, active INTEGER NOT NULL DEFAULT 0, state NOT NULL)`（`CREATE UNIQUE INDEX idx_byos_single_active ON byos_accounts(active) WHERE active = 1`）
14. `byos_devices(vault_id NOT NULL, device_id NOT NULL, writer_epoch INTEGER NOT NULL, next_seq INTEGER NOT NULL, acknowledged_heads_json NOT NULL, last_seen_at NOT NULL, PRIMARY KEY(vault_id, device_id))`
15. `sync_outbox(operation_id PK, channel NOT NULL CHECK(channel IN ('powlshaw','byos')), scope_key NOT NULL, root_ref NOT NULL, entity_ref NOT NULL, op NOT NULL, payload_json NOT NULL, expected_revision INTEGER, state NOT NULL, retry_at INTEGER)`
16. `applied_operations(channel NOT NULL, scope_key NOT NULL, operation_id NOT NULL, digest NOT NULL, applied_at NOT NULL, PRIMARY KEY(channel, scope_key, operation_id))`
17. `sync_cursors(channel NOT NULL, scope_key NOT NULL, stream_ref NOT NULL, epoch INTEGER NOT NULL, seq INTEGER NOT NULL, checkpoint_json, PRIMARY KEY(channel, scope_key, stream_ref))`
18. `sync_conflicts(id PK, scope_key NOT NULL, entity_ref NOT NULL, base_revision INTEGER, local_version_json NOT NULL, remote_version_json NOT NULL, state NOT NULL, created_at NOT NULL)`
19. `byos_tombstones(vault_id NOT NULL, entity_ref NOT NULL, generation INTEGER NOT NULL, operation_id NOT NULL, deleted_at NOT NULL, deletion_flags INTEGER NOT NULL, PRIMARY KEY(vault_id, entity_ref, generation))`
20. `jobs(id PK, scope_key NOT NULL, kind NOT NULL CHECK(kind IN ('import','migrate','byos_transfer','purge_book','purge_work_ref','build_fts')), root_ref NOT NULL, generation INTEGER NOT NULL, phase NOT NULL, checkpoint_json, retry_at INTEGER)`

### 4.2 版权下架（`taken_down`）、单篇失权（`D22`）与退登的三阶段可恢复清除协议

由于 SQLite WAL 模式下多数据库文件（`account.sqlite` 与各书独立自存内容 `indexes/<bookId>/<rev>.sqlite`）及文件系统不具备跨文件崩溃原子性，整书下架（`purge_book`）与跨卷单篇/单章失权（`purge_work_ref`，`root_ref = 'work:<slug>' | 'work:<slug>#ch:<chSlug>'`）统一执行以下幂等三阶段协议：

1. **阶段一（内存瞬时阻断，`<= 1s`）**：收到可信 `taken_down` 或作品/章节失权状态 → 立即关闭正在阅读该目标的会话、吊销 `sessionKey` 资源句柄、清空内存选区/图片解码缓存/20 步跳转栈、暂停关联同步与 FTS 构建任务，并同步持久化 `jobs(kind='purge_book' | 'purge_work_ref', phase='blocked', checkpoint_json={affectedBooks, ftsFiles, ftsRowIds})`；
2. **阶段二（分库幂等净化）**：
   - 先对每个受影响的独立自存内容 FTS5 库（开启核心 `PRAGMA secure_delete = ON` 与 FTS5 `INSERT INTO fts(fts, rank) VALUES('secure-delete', 1)`，不使用 `contentless_delete`）按精确 `rowid IN (...)` 删除目标行（整书下架直接准备整库销毁）；
   - 再在 `account.sqlite` `BEGIN IMMEDIATE` 内：将含用户自写 `note` 文字的 `marks` 脱钩（置 `book_id = NULL, canonical_work_slug = NULL, anchor_state = 'detached'`，**彻底清空 `quote`、`locator_json` 中的 `exact/prefix/suffix/cfi` 及 `drafts` 中的受限原文**，无自写 `note` 的纯划线直接删除）；删除精确匹配的 `spine_items`（`WHERE canonical_work_slug = ?`）、`assets`、`remote_cache`、`sync_outbox`、`sync_conflicts`，更新合订卷 `manifest` 与 `reading_progress`（若整书下架则删 `local_books` 根记录）后提交；
   - 注：`D79` 仅从某场活动撤稿而作品仍 `published` 时，仅当该卷内 `activeMembershipCount(bookId, workSlug) == 0` 才移除该合订卷中的 `spine_items` 与该卷 FTS5 行，单独入架的 `site_work` 与跨卷个人笔记完好保留；
3. **阶段三（文件隔离销毁与非忙 WAL 截断核验）**：关闭所有旧读取句柄 → 将整书目录或失权章节/插图/旧 revision 临时索引原子移入 `quarantine-delete/` 递归删除 → 对 `account.sqlite` 及所有保留的合订卷 FTS5 库逐一执行 `PRAGMA wal_checkpoint(TRUNCATE)` **并检查返回码确认 `busy == 0`（若遇忙锁则保留 `job` 重试，绝不提前标完成）** → 核验完成后标记任务终结。App 每次冷启最先扫描未完成 `purge_*` 任务续跑，完成前严禁读取目标内容。

### 4.3 `ReaderHostPort` 信封契约、双偏移定位、单调漫画槽与 TXT 重解重绑

- **带版本回执的同核窄契约**：
  - 信封：`ReaderEnvelope<T> = { protocol: 1, sessionId: string, generation: number, seq: number, ackSeq?: number, appearanceRevision?: number, payload: T }`；
  - 命令：`open | navigate | turn | layout | marks | annotations | suspend | resume | destroy`；
  - 事件：`ready | opened | position | selection | layoutApplied | footnoteTap | imageTap | intent | externalLink | error`；
  - **严格禁令**：`footnoteTap` 仅传纯数据排版树 `runs: Array<{ type: 'text'|'em'|'strong'|'sup'|'sub'|'break', text?: string }>`（零 HTML 字符串跨界）；`imageTap` 仅传绑定当前 `(sessionId, generation)` 的受控资源句柄 `assetHandle`；主壳为唯一外观写入源，双方按 `(sessionId, generation, appearanceRevision, ackSeq)` 丢弃一切迟到命令与迟到回执。
- **光学字号、排版节奏与 4 色划线自包含契约**：
  - 复用 `reading-fonts.ts` 8 种字体 `opticalScale`，按 `Math.round(baseSize * opticalScale * 10) / 10` 计算（`< 640px` 三档名义字号 `16 / 18 / 20px`、行高 `1.70 / 1.80 / 1.90`、段距 `6 / 9 / 12px`、单侧边距 `M = 16 / 20 / 24px`；`>= 1024px` 双栏行高 `1.75 / 1.85 / 1.95`、外边距 `40 / 48 / 56px`、栏距 `32 / 40 / 48px`）；
  - `[data-reading-surface="true"]` 下四色标记令牌取 `--mark-red: var(--accent-vermilion)`、`--mark-green: var(--zone-salon-ink)`、`--mark-yellow: #8c6200`（夜 `#ddb052`）、`--mark-gray: var(--ink-secondary)`，底色取 `color-mix(in oklab, var(--mark-ink) 10%, var(--bg-sheet))`（选中态 `14%`），「底色」模式统一绘 `10% 浅底色 + 1px 同色细底线`，多条个人划线重叠处强制按单底单线渲染。
- **双偏移 `TextLocator` 与合订卷虚拟季刊扉页正交**：
  - `TextLocator` 同时存储 UTF-16 `[startUtf16, endUtf16)`（对齐 `rebinding.ts`）、Unicode 码点 `[startCodePoint, endCodePoint)`（对齐 W3C 导出防四字节扩展汉字错位）及 `wander-text-v1` 段落坐标映射；
  - 合订卷季刊扉页定义为独立视图态 `{ kind: 'anthology_frontispiece' }`，不写入 `spine_items`、不占真实章节计数与全书百分比权重分母 $P = (\sum_{j<i} w_j + p_i w_i) / \sum_{j=1}^n w_j$（整卷 0 可读作品时展示 `EmptyState`，禁止 `0/0` 算成 `100%`）。
- **漫画单调半页槽游标与 `ComicLocator`**：
  - `ComicLocator` 永绑原始页 `{ bookId, contentRevision, pageAssetId, sourceOrdinal, normalizedFocus }`；双页配对使用 [visual-system.md §6.6](./visual-system.md#66-漫画单调半页槽游标与无白裂-0px-双页几何v-08) 的单调半页槽游标 $s$（`20w > 23h` 宽图与封面独占遇奇补空槽再占 2 槽，稀疏 `slot_delta` 仅记手动偏移事件）与共享整数绘制高度 $h = \lfloor \min(H, (W-g)/(r_1+r_2)) \rfloor$。
- **TXT 跨块流式解码、首中尾三窗预览与源字节优先重绑**：
  - 流式读取 `64–256 KiB` 块：先判 BOM 与 UTF-16 字节分布再判二进制 NUL；**中间块必须调用 `decoder.decode(chunk, { stream: true })`，末块调用 `decoder.decode()` flush**（修复仅在 `new TextDecoder()` 传参导致跨块多字节变成 `` 的缺陷）；
  - 因 `Big5` 与 `GB18030` 存在双合法字节重叠（如 `A4 A4 A4 E5` 在 Big5 为「中文」、在 GB18030 亦无报错解码为「いゅ」），手动切编码时同时展示**文件首段 + 中部 + 尾部三处 `4 KiB` 有界预览**；
  - 确认切换后采用**新旧双代索引原子切换**（后台完成新章节切分、新 FTS5 构建与锚点重绑前，旧书仍可读，取消或失败无损回退）；重绑顺序为：① 优先按 `TextLocator` 记录的原文件稳定字节区间 `[sourceByteStart, sourceByteEnd)` 映射至新解码字符偏移 → ② 无字节区间的记录回退 `rebinding.ts` 上下文匹配 → ③ 仍歧义或原建于乱码上的记录保留原 `kind / color / style / quote / note` 并置 `anchor_state = 'needs_relocation'`（标「待重新定位」，绝不粗暴永久抹平为普通 `book_note`）。
- **Android 16 预测性返回唯一状态机**：收归原生单一 `OnBackPressedCallback`，依据 `{ ActiveSurface: Shell|Reader|Community, TopLayer: Lightbox|FootnoteSlip|Sheet|SelectionDock|JumpMemorySlip|SearchPreview|HUD|Frontispiece|None }` 同步快照执行 `Start → Progress → Cancel(零变更) → Commit(仅退一层)`，停用 `AppPlugin` 与 `NativeAppBridge` 重复监听。

### 4.4 `v0.2.12 → V2` 三源无损升级迁移与 BYOS 不可变批次日志段

- **三源升级迁移（免发过渡包）**：① 原生 `DATA/offline-library/` 直读；② 本地旧源 `legacy-export.html` 分块（`<= 128 KiB` + 游标禁 `getAll()`）导出 `powlshaw-offline-fonts`（`<= 30 MiB`）与滚动位；③ 远端 `https://powlshaw.com/mobile-migrate` 分块导出 `powlshaw-offline-reading-v1`、`powlshaw-reader-fonts` v2（`<= 150 MiB`）及草稿进度，并通过 **30 秒一次性挑战码（`POST /api/mobile/session/code` → `exchange`）** 换取独立设备 `Bearer` 会话；字号迁移按实际像素值与预设键恢复（不复用旧档位下标）；清理 `MainActivity.java` 与 `SceneDelegate.swift` 将主壳导航至远程 URL 的旧逻辑。
- **BYOS `.ndjson` 批次日志段**：目录为 `vault/writers/<deviceId>/<writerEpoch>/head.json`、`vault/journals/<deviceId>/<writerEpoch>-<seq>-<digest>.ndjson`（每段 `50–100` 操作或 `128–256 KiB`）、`vault/objects/<contentHash>`（5 MiB 分片断点续传）、`vault/snapshots/<snapshotId>.json`；只建新段绝不原地覆盖（OneDrive 冲突失败校验，Google Drive 预生成持久化文件 ID），克隆/恢复递增 `writerEpoch`，先传日志段再更 `head.json`，删除带 `generation` 代际（120 序乱序枚举 `0` 复活），首发关闭自动墓碑 GC；「仅删除本地文件」置 `local_file_released = 1` 防下次同步自动重下原书。

### 4.5 Android / iOS 原生入站导书防「糊涂代理人（Confused Deputy）」安全协议

外部应用通过 `ACTION_VIEW / ACTION_SEND`（Android）或 `CFBundleDocumentTypes`（iOS）唤起破晓导书时，严格执行以下 8 步零信任流式入库：

1. **Intent 收敛**：仅接受单明确 `content://` URI（拒绝 `file://`、多跳嵌套 Intent、不明 scheme 及内部私有路由参数）；
2. **Provider 与调用方权限双重核验**：解析 URI `authority` 拒绝本应用自身 `FileProvider`；在 Android 15+（API 35+）使用冷启动/`onNewIntent` 绑定的 `ComponentCaller.checkContentUriPermission()` 校验调用方自身确实持有该 URI 读权限（不依赖可能为 `null` 的 `getCallingPackage()`；无法验证可信授权的模糊来源引导用户走系统 `ACTION_OPEN_DOCUMENT` 选择器）；
3. **单一文件描述符（Single-FD）打开与 `Os.fstat` 校验**：仅打开一次只读 `ParcelFileDescriptor`（禁止先查路径再按路径二次打开防 TOCTOU 调包），立即对该 `fd` 执行 `Os.fstat(fd)`：拒绝 `st_uid == Process.myUid()` 的一切本应用私有文件，以及 `(st_dev, st_ino)` 命中应用私有 `dataDir / filesDir / cacheDir` 树的文件；兼容流式管道描述符；
4. **有界流式复制与去重**：在同一输入流上以 `64 KiB` 缓冲边读边算 SHA-256 并累计字节数（超 `512 MiB` 或超时立即中断删除暂存文件，展示名仅作 UI 标题绝不拼入落盘路径），魔数与 ZIP 炸弹校验通过后原子移入 `personal/books/`（拒绝越界资源时仅提示通用导入失败，零回显内部路径）。

---

## 5. 服务端迁移 `0015`、五类准入谓词、两阶段合订、本地随笔与空房间精确恢复

### 5.1 共读书目状态机与五类准入谓词（`server/reading/permissions.ts`）

合并为单一完整 `ReadingBookRow` 映射函数（修复 `admin.ts:252-283` 软删混写 `taken_down` 及 `permissions.ts:90` / `queries.ts:43` 漏映射 `deleted_at`）：

- `A` = 有效登录活跃账号；`E` = 当前账号持有该书 `reading_enrollments`；
- `L`（未版权下架）= `b.status IN ('recruiting','active','concluded') AND b.taken_down_at IS NULL AND COALESCE(b.deleted_from_status,'') <> 'taken_down'`；
- `P`（公开可见）= `L AND b.deleted_at IS NULL`；
- **五类静态 SQL/TS 等价谓词**（移除 `chapterIndexSql` 章节锁参数）：
  1. `readingPublicSql`（大厅/搜索/RSS/SEO/作者公开页）= `P`
  2. `readingOverviewSql`（书目详情）= `P OR (A AND E AND L)`（严格拆开公共 `'use cache'` `loadPublicReadingOverview` 与 `private, no-store` `loadViewerReadingOverview`！）
  3. `readingBodySql`（章节正文/受控插图/书内检索/本人书签）= `A AND L AND (E OR (P AND b.status = 'concluded' AND b.access_mode = 'concluded_members_readonly'))`
  4. `readingEnrollmentSql`（新增报名，**含 `concluded` 结营补报名**）= `A AND P`
  5. `readingInteractionSql`（共读共享批注/回复/点赞/进度同步，**含软删书老成员**）= `A AND E AND L`
- **强制五步上线顺序**：① 上线兼容新旧状态的五类谓词与 31 处公开过滤 → ② 确认旧实例退出并刷缓存 → ③ 一次性 SQL 修复历史普通软删记录（`WHERE status='taken_down' AND deleted_at IS NOT NULL AND taken_down_at IS NULL AND deleted_from_status IN ('recruiting','active','concluded')`）→ ④ 重建搜索索引与 `shared_bubble_count` → ⑤ 开放新版后台软删/下架分离与移动端增量接口。

### 5.2 迁移 `0015_mobile_reading_and_sync.sql`（`53 → 63` 表）与 `backup/bundle.ts` 同步修复

1. **既有表增列**：`reading_books.content_revision INTEGER NOT NULL DEFAULT 1`；`reading_chapters.shared_bubble_count INTEGER NOT NULL DEFAULT 0`；`sessions.session_kind TEXT NOT NULL DEFAULT 'web' CHECK(session_kind IN ('web','device'))` + `sessions.parent_session_id TEXT NULL REFERENCES sessions(id) ON DELETE CASCADE`（网页 Cookie 仅认 `'web'`，`/api/mobile/*` Bearer 仅认 `'device'`，拒收混带 Cookie 与 Bearer 的请求，注销设备级联吊销派生社区会话）。
2. **新增 10 张表**（保持 `63` 表总数零膨胀）：
   - `mobile_streams(id PK, kind IN ('book','user'), scope_ref, epoch, head_seq, floor_seq, bulk)`
   - `mobile_changes(stream_id, seq, entity_kind, entity_ref, root_ref, op IN ('upsert','delete','reset'), created_at, PK(stream_id, seq) WITHOUT ROWID)`
   - `mobile_circle_feed(seq PK AUTOINCREMENT, kind, entity_ref, root_ref, created_at)`（有界 8,192 行；单次 `LIMIT 30` 主键合批验权、按最后扫描候选推进游标、禁循环补满 30 条，单次 `<= 400 rows_read`；配 `POST /api/mobile/circle/validate` 校验客户端 100 条/24h 短期动态缓存的撤回与转私密）
   - `mobile_mutation_receipts(user_id, operation_id, digest, response_json, created_at, PK(user_id, operation_id) WITHOUT ROWID)`（保留 30 天，共读与本地展厅随笔写操作共用）
   - `mobile_session_codes`（30s 一次性挑战码哈希）
   - `local_reading_shares`（7 位 `policy_mask 0..127`，未授权位 SQL `CHECK IS NULL`，带 `expectedRevision`）
   - `local_reading_excerpts`（摘句 `<= 300` 码点、想法 `<= 1,000` 码点）+ `local_excerpt_replies` + `local_excerpt_reactions`（`WITHOUT ROWID`）
   - `reading_time_days(enrollment_id, day_utc, spans_json, covered_seconds, PK(enrollment_id, day_utc) WITHOUT ROWID)`
3. **触发器与 `bulk=1` 集中 `reset` 分流**：单行增删改走 `AFTER TRIGGER`（排除仅 `replies_count` 变化的父表重复触发）；合章/调序/重拆章/撤书/软删/恢复置 `bulk = 1` → 业务变更 → `epoch + 1` 并仅写 1 条 `reset` → `bulk = 0`。
4. **同步修复 `server/backup/bundle.ts`（P0）**：修复 `bundle.ts:227` 对所有表查 `SELECT rowid` 导致 4 张 `WITHOUT ROWID` 表崩溃（仅对 `search_documents` / `search_documents_fts` 查显式 `rowid`）；修复 `bundle.ts:1150` 恢复期暂停新增派生触发器并在恢复后使移动端旧游标整体失效；同步更新 `table-names.ts`、`table-rows.ts`、`db-fk-check.ts` 与 `db-migrate.test.ts`（`53 → 63`）。

### 5.3 多设备乱序阅读时长区间并集去重（`reading_time_days`）与全站去剧透改造

- **时长并集**：按 `(enrollment_id, day_utc)` 存有序无重叠半开区间 `spans_json`（`0..86400s`），冻结既有 `reading_time_through` 为历史边界；客户端合批提交（`<= 24` 段、`<= 3600s`、`operationId`）在有效窗口 `[max(now - 14*86400, frozenThrough, enrolledAt), now)` 内切分 `<= 15` 个日桶算并集增量 $\Delta = |U \cup I| - |U|$（超窗段返回 `outsideWindowSeconds` 供本机日历保留）；**`timeOnly` 请求严禁修改 `updated_at / last_read_at / current_chapter_index`**，更新 `tests/reading-time.test.ts`。
- **全站去剧透与结营补报名**：同步清理 `dto/reading.ts:70-86`、`ReadingBookClient.tsx:553-563` 与长评详情页三处折遮，勾选 `has_spoiler_warning` 仅显示一行直白提示 `作者提示：本文包含关键剧情剧透`；`workbench.ts:78-88` 保留首帧并行拉取他人共享批注（默认直接显示，App/Web 均提供按书记忆、切章不重置的手动「隐藏批注 / 显示批注」开关）；恢复 `ReadingBookClient` / `ReadingHallClient` / `ProgressMatrixSection` 在公开 `concluded` 书目上的 `报名共读` 按钮；`BubbleNotesDrawer` 成员筛选改用稳定不透明引用去排名；保留手写 `[黑幕]`、`private_self`、`paragraph_index = -1`、公开引文 `<= 1000` 字与 `D85` 匿名红线。

### 5.4 正赛 / 活动 / 展厅个人合集两阶段有界打包与三维对账接口（零新表）

显式声明数据库 `works.visibility`（`'draft' | 'pending_review' | 'submitted_sealed' | 'published' | 'members_only'`）与 `work_chapters`（无 `chapter_index` 列，以稳定 `slug` 标识、按 `sort_order, slug, id` 排序，前言与分章正文分离）映射规则：

1. **`POST /api/mobile/anthology/pack`（两阶段有界分页）**：
   - **`phase: "manifest"`**：复用 `server/events/queries.ts`（含 `D91` `parent_event_id` 系列归档合并、`D79` 跳过 `advancement_status = 'withdrawn'`、排除 `taken_down_at IS NOT NULL`）与 `server/salon/collections.ts`（绑定已验证的 `prefix_tag = '个人合集' AND channel = 'threads'` 实体，支持 `curated = true` 全量收录清单，不靠 URL 前缀猜测）；按索引游标（单批 `<= 16` 条作品关系、`<= 32` 条章节元数据）返回卷目录树、各条目真实 `(roundEventSlug, trackSlug, workSlug)`（供 `/reviews/<roundEventSlug>?track=<trackSlug>&work=<workSlug>` 精准跳转）与各章 `(chapterSlug, version, visibility)`；
   - **`phase: "content"`**：每次请求最多拉取 **`<= 8` 个新增或版本变化的单篇/章节正文**，单次响应 UTF-8 JSON 硬上限 **`<= 2 MiB`**（超长单章独立分块传送，远低于 Vercel `4.5 MB` 非流式响应上限），单次总数据库读取含鉴权硬预算 **`<= 300 rows_read`**（严禁循环补满、严禁下发未授权 `raw_custom_css` 或内部用户 ID）；客户端全部章节校验落盘后才原子切换本地合订卷 `manifest`。
2. **`POST /api/mobile/anthology/validate`（三维权限与收录对账）**：
   - 同时校验 ① **来源维度**（活动/合集是否下架、删除或失权）、② **收录关系维度**（作品是否在该轮次/赛道撤稿或从合集移除）、③ **正文与章节维度**（`works.visibility` 及各已缓存 `work_chapters.visibility / version` 在当前设备会话下是否仍可读），按 §4.2 精确触发局部移除或 `purge_work_ref`。

### 5.5 本地展厅 `NOTES` 随笔接口与空房间 `wander-text-v1` 精确引用恢复契约

1. **`POST /api/mobile/salon/notes`（修复 6 处现网隐患的事务幂等接口，仅认设备 `Bearer`）**：
   - **笔名资格前置过滤（`P0-03a`）**：对齐 `server/salon/write.ts:222–245` `requireReferencedOwnedAuthor()`——仅当本帖结构化 `quoteSource` 或正文显式关联了该笔名署名的作品时才允许选用该笔名；本地书纯文本短摘无站内关联作品时仅开放账号默认身份，同步失败转入待用户处理态，**严禁静默改用账号身份重发防掉马**；
   - **独立 HTML 容量与代理对保护（`P0-03b`）**：抽离展厅专用 HTML 清洗器（修复现网 `comment-html.ts:20` 将 `20,000` 字输入静默截断为 `8,000` HTML 及截断 UTF-16 代理对的缺陷），显式校验清洗后可见纯文本非空与容量上限，超限返回明确错误并保留本地草稿；
   - **章节稳定引用与持续验权（`P0-03c/d`）**：服务端先在 `visibility IN ('published','members_only') ORDER BY sort_order ASC, slug ASC, id ASC` 全集中由 `chapterSlug` 定位并校验公开帖目标章为 `published`，在写事务内重解原文核对 `quoteText`（失配返 `409` 保随想草稿），并在 `source_ref_json` 完整持久化 `{ targetType, slug, chapterSlug, chapterIndex, contentRevision, textVersion: 1, paragraphIndex, offsetStart, offsetEnd, quoteText }`（展厅回读与编辑持续校验证书/章节双重可见性；自动将 `quoteSource` 来源作品并入作品微卡投影；本地书纯文本短摘禁用 `@slug`/`[[标题]]` 自动关联解析；**严禁设置旧 `prefixTag = "摘句"`** 防 `salon-lore.ts:89` 隐藏随想正文）；
   - **单写事务幂等与持久化缓存失效（`P0-03e/f`）**：在单一写事务内先查 `mobile_mutation_receipts(user_id, operation_id)`（同 digest 返原结果不重复扣 `10次/10分钟` 限流配额，异 digest 返 `409`）→ 限流与验权 → 写帖与搜索投影 → 写回执与 `pending-tags.ts` 事务内缓存失效标记（覆盖 `cacheTag.salon()` 与 `cacheTag.salon("notes")`）。
2. **空房间 `wander-text-v1` 与 `GET /api/works/[slug]/quote-resolve`（闭合 `P0-02`）**：
   - 将 `server/queries/wander.ts:48` `extractQuoteParagraphs()` 与 `server/works/adjacent.ts:222` `plainText()` 抽入 `packages/contracts/src/algorithms/wander-text.ts` 冻结为 `wander-text-v1`（统一按字素簇/码点边界保护 UTF-16 偏移，修复 `empty-room-codec.ts` 接纳合法 1 字符公开 `chapterSlug`，修复 `EmptyRoomClient.tsx:155–169` 保留原始 `quote_ref` 的 `chapterSlug / refId` 且加载失败/失权绝不降级为 `user_note`）；
   - 新增纯公开零会话分支（在 `proxy.ts` / `gate.ts` 显式免读会话 Cookie）`GET /api/works/[slug]/quote-resolve?ch=<chapterSlug>&p=<paragraphIndex>&s=<offsetStart>&e=<offsetEnd>&tv=1&rev=<contentRevision>`：严格要求作品与目标章节均为 `published`、响应头 `Cache-Control: no-store`（防 `D22` 转私密后残留）、使用完整净化正文按 `wander-text-v1` 提取精确原句（`<= 140` 码点），版本或偏移失配统一返回 `{ status: "unavailable" }`，**彻底废除拿 `/preview` 一句话简介冒充原句的回退逻辑**。

---

## 6. 五项分批技术验证（PoC）、自动化门禁与施工路线（Tracks 0–5）

### 6.1 分批技术准入验证表

| 准入节点           | 编号与内容                             | Go 放行硬指标                                                                                                                                                                                                                                                      | No-Go 无损切换方案                                                                                       |
| ------------------ | -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------- |
| **开工第 0 步**    | **独立安全微提交**                     | `apps/web` `fflate` 升至 `>= 0.8.4`，`pnpm verify && pnpm build` 全绿                                                                                                                                                                                              | —                                                                                                        |
| **Track 1 前置**   | **视觉门禁与工程/审美样稿基线**        | `verify-tokens-contrast.mjs` 新增 **`404` 组移动端色彩场景**（含 40 组微洗腰封，累计总断言 **`>= 2,670` 次**）`0` 违规 + 无伪 `small-caps` / 无 `--washi-grain-image` 消费断言；纯只读 `verify-mobile-assets.mjs` 全绿；工程样稿 `A–G` 与审美盲测样张 `A+–F+` 通过 | 修正不达标令牌、字阶或布局参数后再冻结分页                                                               |
| **Track 1 准入**   | **`P0-B` 容器竞速与 SQLite FTS5**      | `>= 100` 恶意 EPUB 零脚本/零外连/零桥调用；Android 随包标准 SQLite `>= 3.45`（无 SQLCipher、16 KiB 页对齐）与 iOS 实测 FTS5 `secure-delete=1` 词表零残留；C vs A′ 帧耗达标                                                                                         | 方案 C 任一不过立即锁方案 A′（同一 `ReaderHostPort` 零重写）；iOS 遇 Bug 218086 启用控制器域受控静态 DOM |
| **Track 2 准入**   | **`P0-C` 大文件流式与单 FD 安全**      | 4 GB Android + 基准 iPhone 打开 `512 MiB` EPUB/CBZ、30 MiB 字体与跨块 Big5/GB18030 TXT 翻页 1,000 次零崩溃（额外内存 `<= 150 MiB`）；单 FD `fstat` 100% 拒收自应用 UID/私有目录诱导 URI                                                                            | 收紧解码窗口；超限复杂 MOBI/AZW3 提示「此文件暂不支持」；不可信模糊 URI 退回系统文件选择器               |
| **覆盖 V1 升级前** | **`P0-A` 三源迁移与双分区隔离**        | Android Release 与 iOS 重签覆盖升级实测：三源分块迁移、30s 会话兑换、双账号隔离通过                                                                                                                                                                                | 异常环境回退旧版导出 + V2 一键恢复（永久保留手动备份导入入口）                                           |
| **Track 3 准入**   | **`P0-F` BYOS 双云盘批次日志**         | 有/无 GMS Android 与 iOS 实测 Google `drive.file` / OneDrive `AppFolder`：`.ndjson` 并发合并、5 MiB 续传 20 次中断恢复、120 序乱序零复活                                                                                                                           | 无 GMS 引导 OneDrive/本地备份；OneDrive 会话受限切 `.part` 分块对象                                      |
| **Track 4/5 准入** | **`P0-E` 迁移 `0015`、合订分块与清理** | `0015` 与 `bundle.ts` 63 表备份恢复全过；200 章长篇合订两阶段分块单批 `<= 2 MiB` & `<= 300 rows_read`；展厅 `20,000` 字零静默截断；`taken_down`/`D22` `<= 1s` 禁读且非忙 `wal_checkpoint(TRUNCATE)` 零残留                                                         | 合订与动态进一步收紧单批页大小                                                                           |

### 6.2 推荐施工轨道（Tracks 0–5）

- **`Track 0`**：独立提交 `fflate >= 0.8.4` 安全升级。
- **`Track 1 前置`**：6 款随包开源字体 OFL 与字表核验（确认 `PS-CJK-Punct-*` 与 `Newsreader` 显式真大写规范）、重构 `generate-assets.mjs` + 新增纯只读 `verify-mobile-assets.mjs`、扩展 `verify-tokens-contrast.mjs` 覆盖新增 **`404` 组场景**（`>= 2,670` 次断言 0 违规）、完成工程样稿 `A–G` 与审美盲测样张 `A+–F+`。
- **`Track 1`（黄金阅读原型 & `P0-B`）**：落地 `DP-1`（含 `wander-text-v1`、跨端稳定 `paperIndex`、极暗色板求解器、`excerpt-card-export.ts` 末行单字平衡回拉）、`DP-2` 标准 SQLite `>= 3.42` + 流式资源服务、`DP-4/5` 补丁版 `foliate-js` 与 `ReaderHostPort`（C vs A′ 竞速定型，含单层阅读纸幕脱壳开卷帧预算核验）。
- **`Track 2`（完整本地阅读器、三层素纸二维壳、深读三件套、安全流式导书 & `P0-C/P0-A`）**：落地双物理分区 20 表、二维 `W × H` 实色主壳（98% 实色底栏 ⇄ 纯 `--bg-whisper` `72px` 书脊左轨 + 按 `R >= 18E+2M` 分流并排/浮叠抽屉 + 动态双栏 + `vertical-rl` 竖排 + 蓝牙翻页器/键盘）、单版素纸案头大笺 + `@container` 三档单信物微腰封文库封与封下防口吃、无内竖线夹页划词坞（`120ms` 落墨留坞显 `✓ 已划线 · 撤销`）、`<=56dvh` 半高零滚动两级排版盘（`<=6` 框线、无网页底色、二级单列真字样滑入）、左齐错落沉降章首 + 平面直角窑红折角 + 章末/终卷 `Fleuron` 双层尾花、纯数据 `runs` 脚注笺、插图灯箱、角色感知极暗夜读、正弦纸口微影、长按 3 步返回记忆笺、切比雪夫圆滴聚类、置顶「本书备忘」、同词出场分页回溯+系统离线词典、TXT 单笺三段编码重解+字节优先重绑、单调半页槽 `0px` 无白裂双页漫画、`我的` 首屏当月七列双编码点格月历、`3:4` 竖幅纯净活版奥付藏书票、原地 `2:3` 虚线幽灵封单 FD 安全导书、`sceneWillResignActive` 隐私遮罩联动快捷方式脱敏、非对称双线报刊三卷社区目次与 `v0.2.12 → V2` 三源迁移。
- **`Track 3`（个人云盘 BYOS 批次同步 & `P0-F`）**：落地 Google Drive / OneDrive `.ndjson` 批次日志段、`writerEpoch`、5 MiB 续传、两级直白删书与 **`两版都保留` 唯一安全主框**垂直双卡 `<del>/<ins>` 冲突合并界面。
- **`Track 4`（服务端 `0015`、备份修复、两阶段合订、展厅随笔/空房间补丁 & `P0-E`）**：按五步顺序上线五类谓词、迁移 `0015`、`backup/bundle.ts` 修复、`reading_time_days` 时长并集、两阶段 `POST /api/mobile/anthology/{pack,validate}`、`POST /api/mobile/salon/notes`（修 `8,000` 截断与章节持续验权）、`GET /api/works/[slug]/quote-resolve`（修 `EmptyRoomClient` 保留原始 `quote_ref`）及全站去自动章节锁/长评折遮 + 结营补报名恢复。
- **`Track 5`（共读整书离线、三变体季刊扉页 ⇄ `3:4` 藏书票闭环、实色顶栏跨模块流转与双端发版）**：打通共读整书下载、下架与 `D22` 分库三阶段清理（呈 `mist` `TowerPlate` 抚慰留笔记页）、单篇/整卷入架、三变体虚拟季刊扉页（`sun/moon` 相位）与精准评议深链跳转、`PowlShawCommunity/2` 100% 实色 `58px` 融合顶栏（隐藏悬浮圆 `↑` 遮挡）、本地青瓷虚线展厅随笔抽屉离线队列投递、空房间拼贴跳转与 `共读 → 动态` 无框左丝流主动筛选互动，完成真机 `H/I` 与 `A+–F+` 三步审美盲测验收、全仓门禁、Maestro 真机回归、Android 16 KiB 页校验与 iOS 无签名侧载 `.ipa` 归档核验。
