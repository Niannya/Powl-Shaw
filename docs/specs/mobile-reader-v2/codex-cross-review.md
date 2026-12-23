Status: reference (2026-12-23)

# Codex（`gpt-6.3-astra` · `max` / `max + Fast`）四轮交叉审阅与对撞裁决档案

本文完整归档 PowlShaw App V2 方案在两个会话中历经的 **四轮只读 Codex（`gpt-6.3-astra`）深度交叉审阅、反提案辩论与内存实验记录**，明确标注哪些早期防御性结论已在第三、四轮经主创 `/grill-me`（`Q1–Q11`）拍板废止或升级，防止后续施工误用过期假设。

- **审阅代码基线**：`main@550b061` / `app-v0.2.12@5408137` / 数据库迁移 `0014`（四轮全程 `read-only`，零仓库源码修改）
- **Round 1**（首会话）：`codex_3af6cb8879842b05`（Thread `01a2a29c-089a-7962-8e44-89e78e2740b6`，`max`，输出 `41,572` tok）—— 首轮风险扫描
- **Round 2**（首会话）：`codex_764a25d7561f561c`（Thread `01a2a2ae-f811-7a71-a1dd-370fcac50017`，`max`，输出 `35,274` tok）—— 初版反提案裁决
- **Round 3**（本会话）：`codex_b9ef63a228991de4` / `run_0e1a318f72f3275f`（Thread `01a2a2db-8662-7c31-8747-2c297597c3d3`，`max` + `Fast [priority]`，输出 `38,014` tok，`50.4 tok/s`）—— 零预设教条架构减重与体验破局对撞
- **Round 4**（本会话）：`codex_b9ef63a228991de4` / `run_9d284e813a1dfab8`（续接同一 Thread，`max` + `Fast [priority]`，输出 `86,035` tok，`47.4 tok/s`）—— `Q1–Q11` 定案后的全仓 SQL、备份兼容性、20 表 FTS5 清理与 120 组对比度终审验算

---

## 1. 四轮演进裁决对照表（哪些保留、哪些已被推翻升级）

| 议题                            | Round 1–2 旧结论                                                             | Round 3–4 对撞 + 主创 `Q1–Q11` 最终裁决                                                                                                                                                                                                                                                                                  | 状态变更                             |
| ------------------------------- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------ |
| **阅读器容器拓扑**              | 否决跨层方案，锁死 3 个原生 WebView 实例                                     | 查实 Capacitor `8.7.1` 原生桥源码后**重开方案 C（单主壳 WebView + 跨源隔离 Reader 子 iframe）作为优先竞速方案**，与 **方案 A′（按需单活独立 Reader WebView，与社区互斥存活）** 共享同一窄 `ReaderHostPort`；黄金阅读原型先行（`Q1`）                                                                                     | 🔄 **已升级替换**                    |
| **社区副 WebView 与双壳冲突**   | 要求常驻原生薄顶栏，未检出现网 UA/缓存冲突                                   | **新发现 P0**：`native-bridge.ts:149` / `AppBottomNav.tsx` / `use-offline-reading-sync.ts` 会导致副容器出现旧 5 栏底导、双顶栏与重复 IDB 写盘。改用 **`PowlShawCommunity/2` 身份 + 取消常驻原生薄顶栏、复用网页单层顶栏融合 `← 返回` 与 `＋ 加入书架`**（仅加载/异常时原生返回兜底）（`Q2`）                             | 🆕 **新发现并定案**                  |
| **共读离线授权与本地加密**      | `0h` 默认在线读 + `168h` 分级租约 + 单本 AES-GCM 密钥 + SQLCipher + `P0-D`   | 主创拍板：**全部共读书统一支持下载整本书 + 无限期离线 + 取消本地内容加密**（`Q3`）！彻底裁撤 SQLCipher、租约表、心跳接口与 `P0-D`；同时查出 `@capacitor-community/sqlite@8.1.1` 明文模式仍打包 SQLCipher，**改走标准原生 SQLite + 物理双分区（`personal/` vs `accounts/<scope>/`）+ FTS5 `secure-delete`**               | ❌ **旧租约/加密废止，架构大幅减重** |
| **软删、撤书与结营报名**        | 拆 `suspended/revoked`，但要求结营后禁止新报名转可写（`C7`）                 | 保留版权撤书（`taken_down` 联网即清本地正文缓存）与普通软删（`deleted_at` 隐藏公开入口，**已报名老成员照常读写**）；**废止 `C7`，已结营（`concluded`）继续开放新成员补报名写批注**，并反向修复 `ReadingBookClient` / `ReadingHallClient` 隐藏报名按钮及 `permissions.ts`/`queries.ts` 漏映射 `deleted_at` 的问题（`Q4`） | 🔄 **已修正并补齐 31 处 SQL 谓词**   |
| **全站去剧透锁与纸面安静度**    | 列出波及面，未定首读气泡默认态与服务端 DTO 置空细节                          | 查实 `dto/reading.ts:70-86` 在服务端即把剧透长评 `contentHtml` 置 `null`！定案：**三处折遮全清，保留长评作者勾选的一行直白提示**；共读新章**首读默认隐藏且首帧 `workbench` 不拉取他人批注**（章末一键查看，支持按书开启始终显示）（`Q5`）                                                                                | ✅ **已闭环细化**                    |
| **本机表规模与 BYOS 云同步**    | 本机 34 张表；BYOS 单操作一个小 JSON 文件 + 单实体云端墓碑文件               | 本机收敛至 **20 张高内聚业务表**；BYOS 改为 **按批打包不可变 `.ndjson` 日志段 + `writerEpoch` + 首发关闭自动墓碑 GC**（300 操作云盘请求砍掉 **96.4%–97.4%**，防 `429` 限流）；两级直白删书 + 笔记冲突并存合并（`Q9`）                                                                                                    | 🔄 **已升级减重**                    |
| **HUD 密度与产品文案风格**      | 顶栏 6 控件 + 底栏多项叠加 + 大量文艺命名（书房/案头/寻句/校样/便笺/夹页笺） | `360px` 顶栏压至 **3 操作（`← · 180px 章名 · 书签 · ⋯`）**，12 项体验合并入 6 组自然入口；**全应用强制执行简洁直白、零文艺修饰的成熟阅读器通用命名**（`书架 / 共读 / 社区 / 我的`、`目录 / 搜索 / 排版 / 笔记·批注`）（`Q6/Q8`）                                                                                         | 🔄 **全面洗练定案**                  |
| **迁移 `0015`、备份与时长算法** | 提出触发器+集中 reset 思路与多端时长问题，未验备份兼容性                     | **第四轮新抓 P0**：`server/backup/bundle.ts:227` `SELECT rowid` 会被 4 张 `WITHOUT ROWID` 新表直接打断！已补齐 `bundle.ts` 修复契约、3,000 行 `bulk=1` 单条 `reset` 验证，以及 `reading_time_days` UTC 日分桶区间并集算法（32,000 批乱序测试零误差，且 `timeOnly` 解耦 `updated_at`）                                    | 🆕 **重大隐患排雷完成**              |
| **格式边界与 PoC 节奏**         | 6 项 PoC 全部前置阻塞；`spec.md` 512 MiB 上限与 1 GiB 验收自相矛盾           | 正式支持上限明确为 `<= 512 MiB`（`1 GiB` 仅作防崩压测）；`EPUB/TXT/MD/CBZ/ZIP/固定版式EPUB` 必保首发，**`MOBI/AZW3` 设独立内存门禁不阻塞首发**；剩余 5 项 PoC 按阶段分批准入，`fflate >= 0.8.4` 列为开工第 0 步微提交（`Q10`）                                                                                           | ✅ **已理顺解耦**                    |

---

## 2. 仍完全有效的前两轮核心源码排雷（施工必守）

1. **三域升级迁移（`P0-01/P0-15`）**：实查 `build-shell.mjs:1182-1537,2462` 确认 `v0.2.9` 的 `powlshaw-offline-fonts`（最高 30 MiB）位于本地旧 Origin（`https://localhost` / `capacitor://localhost`），而 `powlshaw-reader-fonts` v2（最高 150 MiB）、`powlshaw-offline-reading-v1` 与草稿位于远端 `https://powlshaw.com`，加上原生 `DATA/offline-library/` 共 **3 个独立存储域**；同时必须清理 `MainActivity.java` 与 `SceneDelegate.swift` 把高权限主壳导航至远程站点的历史路径；iOS 因侧载重签可能变更容器身份，永久保留手动备份导入入口。
2. **禁止整包 Base64 跨桥与位图预算（`P0-02`）**：`@capacitor/filesystem` `readFile()` 整包 Base64 会把 300 MiB 放大至 700+ MiB 峰值，单页 `3000×4500` RGBA 位图约 `51.5 MiB`；必须走原生流式拷贝 + 只读会话资源服务 + 低内存机 `64 MiB` / 常规机 `128 MiB` 解码窗口，同时修补 `foliate-js/view.js` 整包 `BlobReader`。
3. **独立设备会话与跨域边界（`P0-04`）**：绝不放宽全站 `requestOriginDecision()`，仅 `/api/mobile/*` 接受 `session_kind = 'device'` 的 `Bearer` 令牌（拒绝同时携带 Cookie 与 Bearer 的歧义请求）。
4. **免费额度压测与有界动态流（`P0-07/P0-08` + 纯内存压测账本）**：
   - 现网 `loadAllBookBubblesPage`（扫 10,000 行 ~2.88 MB）、`loadReadingToc`（每次进章扫全书气泡）、`searchReadingBook`（拉整书 HTML）在 300 活跃用户高频调用下会击穿 Turso 5 亿月读行与 Vercel 10 GB Origin Transfer（300 人保守模型下 Origin Transfer `5.17 GB / 10 GB` 最紧！）；
   - 依靠「冷启零网络请求 + 章节 `shared_bubble_count` 原子维护 + 本地缓存书走本机 FTS5 搜索 + 5 分钟时长合批 + 8,192 行有界 `mobile_circle_feed`（单请求 `<= 400 rows_read`，禁循环补满 30 条）」，可将 300 活跃用户月读行压在 ~`1,737 万`（仅占免费上限 3.5%）。
5. **双偏移定位与漫画稀疏纠偏（`P1-11`）**：`rebinding.ts` 使用 UTF-16 偏移而 W3C 选择器使用 Unicode 码点（四字节扩展汉字如 `甲𠮷乙` 差 1），`TextLocator` 必须双存；漫画跨页稀疏 `slot_delta` 经 43,688 组纯内存枚举零冲突。
6. **`fflate` CVE 精确边界（`P1-12`）**：`apps/web/package.json` 现锁 `fflate@0.8.3`（已修 `CVE-2026-45820`，但受 `CVE-2026-142183` 影响，须在施工第 0 步升至 `>= 0.8.4`）。

---

## 3. 第三、四轮新增的八项关键源码证据与内存实验结果

### 3.1 新增源码级发现

1. **Capacitor `8.7.1` 原生桥细节**：Android `MessageHandler.java:27-41` 虽校验 `isMainFrame`，但注册失败会回退 `addJavascriptInterface`，且内置 `CapacitorCookies.java:22-48` 与 `CapacitorHttp.java:31-33` 默认直接调用 `addJavascriptInterface`（可通过 `Bridge.java:795-798` `disabled` 关闭）；iOS `WebViewDelegationHandler.swift:194-198` 与 `JSExport.swift` 已强制 `forMainFrameOnly: true` 与 `isMainFrame`。
2. **`backup/bundle.ts:227` `WITHOUT ROWID` 崩溃复现**：现网备份对所有注册表执行 `SELECT rowid AS __rowid, * FROM ...`，在内存库加载候选 `0015` 后对 4 张 `WITHOUT ROWID` 表直接复现 `no such column: rowid`；改为仅对 `search_documents` / `search_documents_fts` 读显式 `rowid` 后 63 表全量导出通过。
3. **`permissions.ts:90` 与 `queries.ts:43` 丢弃 `deleted_at`**：两处书目行映射函数均丢弃了 `deleted_at` 与 `deleted_from_status`，且 `admin.ts:182-191` 普通编辑可意外洗白 `taken_down_at`。
4. **长评三层折遮与结营按钮隐藏**：`packages/contracts/src/dto/reading.ts:70-86` 在服务端将含剧透标记的长评 `contentHtml` 置 `null`；`ReadingBookClient.tsx:250-291` 与 `ReadingHallClient.tsx:361-400` 在 `concluded_members_readonly` 分支隐藏了主报名入口。
5. **批注成员筛选同名混批与隐性排行**：`workbench.ts:21-33` 与 `BubbleNotesDrawer.tsx:164-168` 按 `displayName` 聚合且按气泡数倒序排列，同名书友会混批且产生隐性数量排行。
6. **`enroll.ts:275-283` `timeOnly` 污染位置竞争时间戳**：仅上报阅读时长也会刷新 `reading_enrollments.updated_at`，干扰 30 秒跨设备位置防回退判断，且 `tests/reading-time.test.ts:51-89` 固化了晚到区间丢失预期。
7. **`foliate-js/mobi.js` 内存累积点**：`L248-305`（HUFF/CDIC 词典递归缓存）、`L641-657`（旧 MOBI 全量文本拼接）、`L1054-1125`（KF8 解压缓冲扩充与 DOM 序列化）证实仅改底层随机读不足以消除大体积 MOBI/AZW3 内存峰值，确立独立内存门禁策略。
8. **Android 16 预测性返回三重竞争**：`variables.gradle` 已设 `targetSdk = 36` 且 `AndroidManifest.xml:6` 已开预测性返回，现存 `MainActivity.java:330`、`@capacitor/app` `AppPlugin.java:46` 与 `NativeAppBridge.tsx:563` 三处竞争，V2 必须收归原生单一 `OnBackPressedCallback` 状态快照所有权。

### 3.2 本会话纯内存交叉实验汇总（Node `24.21.0` · SQLite `3.53.4` · `culori@4.0.2`）

- **迁移与权限矩阵**：重放 `0000–0014` + 候选 `0015`（`53 → 63` 表）`db:fk-check` 全过；54 组「书目状态 × 软删/撤书 × 报名身份 × 访问模式」组合与 `L/P/E/A` 五谓词期望 100% 一致；3,000 行章节批量变更在 `bulk = 1` 下仅产出 1 条 `reset` 事件。
- **跨设备乱序时长并集**：32,000 批随机乱序、重复、重叠、跨 UTC 午夜与跨 14 天窗口边界的阅读区间输入，与逐秒布尔集合基准对比 **误差为 `0`**。
- **跨块多字节流式解码**：构造含四字节扩展汉字与跨块 CRLF 的 `30 MiB` `GB18030 / UTF-16LE / UTF-16BE` 文本，故意用奇数字节块（`65,533 B`，481 块）切割码元内部，单一 `TextDecoder({ stream: true })` 解码结果与原文 100% 一致且正确拒绝残缺尾部。
- **FTS5 `secure-delete` 跨账号隔离**：同机模拟个人书 + 账号 A 两本书 + 账号 B 一本书，经 `MATCH`、`fts5vocab` 词表直查与 `integrity-check` 核验，撤书与退登后受限独有词项残留为 **`0`**，个人书与另一账号词项毫发无损。
- **BYOS 请求压缩与防复活**：50–100 操作打包为一段 `.ndjson` 将 300 操作云盘请求从 `604` 压至 `10–22` 次（减少 **96.4%–98.3%**）；120 种跨设备创建/修改/删除乱序投递在代际删除优先规则下 **删书复活 `0 / 120`**（朴素到达序覆盖为 `70 / 120`）。
- **10 套阅读背景 × 4 色划线 120 组对比度**：在 `10%` 底色与 `14%` 选中底色 + `1px` 同色细底线下，标记线最低 `3.659:1`（`>= 3.5:1`）、正文最低 `9.468:1`（`>= 9.0:1`）、`--ink-secondary` 辅助字最低 `5.820:1`（`>= 5.6:1`）。
