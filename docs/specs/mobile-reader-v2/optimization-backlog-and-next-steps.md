Status: draft (2026-12-23)

# PowlShaw App V2 拍板记录与按依赖排序施工清单

本文归档 `Q1–Q11` 全部已闭环的产品与架构决策（原 `D-1..D-6` 悬念已全部消除），并给出**已剔除废弃租约/SQLCipher 任务**、按严格依赖顺序排列的 `Track 0 → Track 5` 正式施工路线图。

---

## 1. 十一项核心决策闭环台账（`Q1–Q11`，全部已拍板）

| 编号    | 决策主题                | 最终定案                                                                                                                                                                                                     |
| ------- | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Q1**  | 阅读器容器与原型先行    | 同一阅读核封装 `ReaderHostPort`，Phase 0 优先实测 **方案 C（单主壳跨源 Reader iframe）**，**方案 A′（按需单活独立 Reader WebView，与社区互斥）** 保底；黄金阅读原型闭环先行                                  |
| **Q2**  | 社区副容器双壳消重      | 独立 `PowlShawCommunity/2` 身份（停用旧 5 栏底导与旧 Web IDB 离线缓存）；**取消常驻原生薄顶栏**，复用网页单层顶栏融合 `← 返回` 与 `＋ 加入书架`（仅首帧加载/异常时原生返回兜底）；Phase 2 起接管 `/reading*` |
| **Q3**  | 共读离线策略与去加密    | **全部共读书统一支持下载整本书 + 无限期离线 + 取消本地内容加密**（裁撤 SQLCipher、`@capacitor-community/sqlite`、`reading_leases`、续租心跳与 `P0-D`，改用标准原生 SQLite + 物理双分区）                     |
| **Q4**  | 共读书目三态边界        | `taken_down` 版权下架联网即清本地正文/插图/FTS 缓存；`deleted_at` 普通软删隐藏公开入口但**老报名成员照常读写**；**已结营（`concluded`）继续开放新成员补报名写批注**                                          |
| **Q5**  | 全站去剧透锁与首读体验  | 全站取消章节锁与折遮框；共读新章**首读默认隐藏且首帧不拉取他人批注**（章末一键 `查看本章批注`，可按书开 `始终显示批注`）；长评保留 `has_spoiler_warning` 为不抹正文的一行直白提示                            |
| **Q6**  | `360px` HUD 与直白文案  | 顶栏 3 操作（`← · 章名 · 书签 · ⋯`）+ 底栏 4 入口；**全应用文案简洁直白、对齐成熟阅读器通用术语，零文艺修饰**                                                                                                |
| **Q7**  | 划线样式与排版预设      | 4 色（红/绿/黄/灰）× 3 样式（马克笔底色〔`10%`底+`1px`细线〕/ 直线 / 波浪线）+ `紧凑(16px) / 标准(18px) / 宽松(20px)` 三档预设                                                                               |
| **Q8**  | 顶层四栏与动态互动      | 底导定名为 **`书架 / 共读 / 社区 / 我的`**；Phase 2B 直接支持公开本地书摘句的回复与点赞；他人动态 24h 短期缓存，撤回/转私密同步即清                                                                          |
| **Q9**  | 本地 20 表、BYOS 与删书 | 本机收敛为 **20 张业务表**；BYOS 采用 **按批不可变 `.ndjson` 日志段**（首发关闭自动墓碑 GC）；两级直白删书 + 笔记冲突自动并存提示合并                                                                        |
| **Q10** | 格式门禁与分批 PoC      | `EPUB/TXT/MD/CBZ/ZIP/固定版式EPUB` 必保首发（正式上限 `<= 512 MiB`）；`MOBI/AZW3` 设独立内存门禁不阻塞主线；5 项 PoC 按阶段分批准入；`fflate >= 0.8.4` 独立微提交先行                                        |
| **Q11** | 简洁书封与漫画首开      | 无封面书仅清爽展示 `书名 + 作者 + 格式标签`（零印章纹饰）；漫画采样内容页中位高宽比 `>= 2.2` 自动进 `上下滚动`，普通页默认 `左向右` 并底部非阻断提示切 `右向左（日漫）`                                      |

---

## 2. 正式开工前的检查与施工顺序（Tracks 0–5）

### Track 0 · 独立依赖安全微补丁（不与移动端重构混提）

- [ ] 在主仓升级 `fflate` `0.8.3 → >= 0.8.4`（修复 `CVE-2026-142183`），跑通 `pnpm verify && pnpm build`。

### Track 1 · 黄金阅读原型闭环、`P0-B`（C vs A′ 竞速）与对比度门禁

- [ ] **共享契约核（`DP-1`）**：落盘 `TextLocator`（UTF-16 + CodePoint 双偏移）、`ComicLocator`（稀疏 `slot_delta`）、`ReaderHostPort`、`JumpHistory`、8 字体 `opticalScale` 计算与直白文案字典。
- [ ] **对比度自动化门禁**：在 `apps/web/scripts/verify-tokens-contrast.mjs` 中补入 10 套阅读背景 × 4 色 × 原纸/`10%`/`14%` 共 120 组断言。
- [ ] **原生最小底座与 `P0-B` 竞速（`DP-2/4/5`）**：
  - 实现极薄标准原生 SQLite（无 SQLCipher，验证 Android 16 KiB 页与 FTS5 `secure-delete`）与短生命周期只读资源处理器；
  - 打好 `foliate-js` 安全与流式补丁（去 `allow-scripts`、去整包 `BlobReader`、去 PDF/旧 `fflate`）；
  - 对 **方案 C**（禁用 `CapacitorCookies`/`CapacitorHttp` 桥、封死旧桥回退、跨源 `MessageChannel`）与 **方案 A′**（按需单活独立 Reader WebView）跑 100+ 恶意 EPUB 样本与黄金闭环（`最近阅读 → 翻页 → 划线写笔记 → 排版实时预览 → 搜索跳转与返回原位置 → 本章读完查看批注 → 杀进程飞行模式续读`），按实测择优定型。

### Track 2 · 完整本地阅读器、四栏主壳、`P0-C` 大文件与 `P0-A` 三源升级迁移

- [ ] 落地 `personal/` 与 `accounts/<scope>/` 双物理分区 20 张 SQLite 表与 FTS5 全文搜索。
- [ ] 完成 `EPUB / TXT（跨块有状态流式解码 + 低置信度『请校对目录』） / MD / CBZ / 图片ZIP / 固定版式EPUB` 导入状态机（`P0-C` 512 MiB 门禁 + 1 GiB 防崩压测），并对 `MOBI / AZW3` 跑独立内存峰值门禁（超限文件提示 `此文件暂不支持`）。
- [ ] 完成四栏主壳（`书架 / 共读占位 / 社区 / 我的`）、`360px` 直白 HUD、漫画三模式与首开高宽比采样、Android 16 预测性返回单一 `OnBackPressedCallback` 状态机、4 版式生成图片、本地 `.md/.json/.zip` 备份导出恢复。
- [ ] 改造 `apps/web` 支持 `PowlShawCommunity/2` 单层网页顶栏融合（去旧 5 栏底导、停用副容器旧 Web IDB 离线缓存）；上线 `/mobile-migrate`、`legacy-export.html` 与 30s 一次性会话兑换接口，跑通 `P0-A` 三源升级迁移并移除旧壳远程 `loadUrl` 路径。

### Track 3 · BYOS 个人云盘批次同步（`P0-F`）

- [ ] 实现 `StorageAdapter`（Google Drive `drive.file` + 无 GMS 探测引导 + OneDrive `Files.ReadWrite.AppFolder` 及 `.part` 降级）。
- [ ] 落地 `.ndjson` 不可变批次日志段、`writerEpoch`、5 MiB 分片断点续传、首发关闭自动墓碑 GC、两级直白删书（`local_file_released`）与「多端修改冲突，点击合并」界面，通过 `P0-F` 120 序乱序零复活测试。

### Track 4 · 服务端迁移 `0015`、备份修复与全站去剧透重构（`P0-E`）

- [ ] **严格按五步上线顺序**落地 `server/reading/permissions.ts` 五类准入谓词（`L/P/E/A`）、31 处 `reading_books` 访问点改造（拆开 `loadPublicReadingOverview` 与 `loadViewerReadingOverview` 防共享缓存污染）及历史普通软删记录修复。
- [ ] 上线迁移 `0015_mobile_reading_and_sync.sql`（`53 → 63` 表，含 `AFTER TRIGGER` 与 `bulk=1` 单条 `reset` 分流），**同步修复 `server/backup/bundle.ts` 的 `WITHOUT ROWID` 查询与恢复期触发器/游标处理**。
- [ ] 落地 `reading_time_days` UTC 日分桶区间并集去重算法（`timeOnly` 解耦 `updated_at`，更新 `tests/reading-time.test.ts`）。
- [ ] 完成全站（契约 + 服务端 + 前端 + 红队测试）去自动章节锁改造：清除 `dto/reading.ts` 等三处长评折遮并改为一行直白提示、`workbench` 首帧拆出他人批注、补齐往期已结营书目 `报名共读` 按钮、进度矩阵改为 `(enrolled_at, id)` 游标分页；同步修订 `AGENTS.md` 与 `docs/superpowers/specs/v6/07-reading.md`。

### Track 5 · 共读整书下载、动态互动与双端正式发版

- [ ] 落地共读一键 `下载整本书`（无限期离线）、版权下架 `taken_down` 三阶段崩溃可恢复清除协议、社区 `/works/[slug]` 快照 `＋ 加入书架`（`默认样式 ⇄ 原作样式`）。
- [ ] 落地 `共读 → 动态`（含 7 位分享开关、公开本地书摘句回复与点赞、24h 短期动态缓存与 `POST /api/mobile/circle/validate` 撤回清理）。
- [ ] 全仓通过 `pnpm verify && pnpm build`，执行 Maestro `v2.14.0` / `mobile-mcp` 真机端到端回归、Android R8 + 16 KiB 页校验与 iOS `PrivacyInfo.xcprivacy` 归档核验。
