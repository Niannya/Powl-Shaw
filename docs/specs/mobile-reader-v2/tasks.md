# PowlShaw App V2（V2.3 统合终审版）施工任务单（`tasks.md`）

> 对应已批准规格：`docs/specs/mobile-reader-v2/{README,visual-system,design,spec,optimization-backlog-and-next-steps}.md`（`Status: approved (2026-12-24)`）
> 分支：`feat/mobile-reader-v2`（切自 `main@b4c84d8`，最终提交 `cc9cbf1`）已合入并推送至 `main@908464f`。
> 当前里程碑：**Tracks 0–5（`T-0..T-25`）全部完工并经 Codex `xhigh` 终审 `APPROVE`（0 阻塞项）**，全仓门禁、Web/Mobile 浏览器实测与 Android API 36（16 KiB）模拟器 + Maestro E2E 证据齐全。

---

## Track 0 · 独立依赖安全微补丁

- [x] **T-0**：升级 `apps/web` `fflate` `0.8.3 → 0.8.4`（修 `CVE-2026-142183`）
  - **负责方**：Codex（`gpt-6.3-astra` High + Fast）执行，主脑审计提交
  - **Owned Files**：`apps/web/package.json`、`pnpm-lock.yaml`
  - **验证**：`verify-tokens-contrast.mjs`（1,118 项 0 违规）+ `pnpm lint` + `pnpm typecheck` + `pnpm test`（2,596 通过）+ `pnpm db:fk-check` + `pnpm build` 全绿

---

## Track 1 前置 · 脚手架、随包字体核验、矢量资产、`404` 组色彩门禁与 `A–G / A+–F+` 样稿

- [x] **T-1**：搭建 `apps/mobile` 轻量 `Vite + React 19 + Tailwind CSS v4 + TypeScript` 工程并安装 `spec.md §2` 批准依赖（保持 `offline.html` 兼容，零破坏）
  - **FR/DP**：DP-11 / DP-6 底座
  - **前置**：T-0
  - **负责方**：主脑（Gemini）
  - **Owned Files**：`apps/mobile/package.json`、`pnpm-lock.yaml`、`apps/mobile/vite.config.ts`、`apps/mobile/tsconfig.json`、`apps/mobile/index.html`、`apps/mobile/src/styles/**`、`apps/mobile/src/main.tsx`
  - **验证**：`pnpm --filter @powlshaw/mobile typecheck && pnpm --filter @powlshaw/mobile build`
- [x] **T-2**：6 款随包 SIL OFL 字体与 `PS-CJK-Punct-*` / `Newsreader` 字表核验 + 扩展 `verify-tokens-contrast.mjs` 覆盖新增 **`404` 组移动端色彩矩阵**（`>= 2,670` 次断言 0 违规 + 无伪 `small-caps` / 无 `--washi-grain-image` 消费静态断言）
  - **FR/DP**：V-02 / V-07 / V-13 / V-26
  - **前置**：T-1
  - **负责方**：Codex（`gpt-6.3-astra` High + Fast）
  - **Owned Files**：`apps/web/scripts/verify-tokens-contrast.mjs`、`apps/mobile/scripts/verify-mobile-fonts.mjs`
  - **验证**：`node apps/web/scripts/verify-tokens-contrast.mjs && node apps/mobile/scripts/verify-mobile-fonts.mjs`
- [x] **T-3**：重构 `apps/mobile/scripts/generate-assets.mjs` 并新增纯只读 `apps/mobile/scripts/verify-mobile-assets.mjs`（Android `0.50` 飞鸟安全圆、iOS 动态底色 + Auto Layout `Newsreader` 转曲 SVG 启动屏、iOS 18 Dark 透明底图标、清旧色与孤儿图）
  - **FR/DP**：V-03 / DP-11
  - **前置**：T-1
  - **负责方**：Codex（`gpt-6.3-astra` High + Fast）
  - **Owned Files**：`apps/mobile/scripts/generate-assets.mjs`、`apps/mobile/scripts/verify-mobile-assets.mjs`、`apps/mobile/android/app/src/main/res/**`、`apps/mobile/ios/App/App/Assets.xcassets/**`、`apps/mobile/ios/App/App/Base.lproj/LaunchScreen.storyboard`、`apps/web/public/brand/**`、`apps/web/public/apple-touch-icon.png`
  - **验证**：`node apps/mobile/scripts/generate-assets.mjs && node apps/mobile/scripts/verify-mobile-assets.mjs`
- [x] **T-4**：实现 V2.3 核心视觉/排印/装帧生产组件及 dev-only 工程样稿 `A–G` 与审美盲测画板 `A+–F+`（含 1/4 缩略、纯灰度、隐 Logo 三步检查器），并通过内置 `browser` 子代理实景截屏验收 + Codex 反向交叉审阅
  - **FR/DP**：V-01–V-28 / DP-6
  - **前置**：T-1（并行于 T-2 / T-3）
  - **负责方**：主脑（Gemini）开发与看图盲测，Codex（`xhigh`）独立反向代码审阅
  - **Owned Files**：`apps/mobile/src/components/**`、`apps/mobile/src/specimens/**`、`apps/mobile/src/shell/**`
  - **验证**：`browser` 子代理多视口（`360×800` / `844×390` / `780×840` / `1024×768` + `DK2` 纯黑 + `1.25×` 大字 + 1/4/灰度/隐标三步）真实截图 + `verify-tokens-contrast.mjs` + Codex 审查 0 P0/P1

---

## Track 1 · `DP-1` 契约核、标准原生 SQLite、补丁版 `foliate-js`、黄金阅读原型与 `P0-B` 真机竞速

- [x] **T-5**：落地 `DP-1` 共享契约与纯算法核（`TextLocator`、`wander-text-v1`、`fnv1a32 paperIndex`、角色感知 OKLab 极暗求解器 + 纯函数主题派生、单调漫画半页槽与 `ComicLocator`、`ReaderEnvelope`、20 步 `JumpHistory`、`excerpt-card-export.ts` 末行单字平衡回拉、直白+同源词典 + 全量 Vitest 单元测试）
  - **FR/DP**：FR-1 / DP-1
  - **前置**：T-4
  - **负责方**：Codex（`gpt-6.3-astra` High + Fast）
  - **Owned Files**：`packages/contracts/src/mobile/**`、`packages/contracts/src/algorithms/wander-text.ts`、`packages/contracts/src/index.ts`、`apps/web/src/lib/ui/excerpt-card-export.ts`、`tests/mobile-contracts.test.ts`
  - **验证**：`pnpm test tests/mobile-contracts.test.ts && pnpm typecheck`
- [x] **T-6**：vendored 并打安全/流式补丁于 `johnfactotum/foliate-js`（MIT，锁 Commit + `LICENSE`、去 PDF/旧 `fflate`/`BlobReader`、禁 `allow-scripts`、接 `@zip.js/zip.js` 偏移流式读取、提取纯数据 `footnoteTap.runs`）+ `100+` 恶意 EPUB 生成与沙箱压测套件
  - **FR/DP**：FR-4 / DP-4
  - **前置**：T-5
  - **负责方**：Codex（`gpt-6.3-astra` High + Fast）
  - **Owned Files**：`apps/mobile/vendor/foliate-js/**`、`apps/mobile/src/formats/**`、`apps/mobile/src/reader/protocol.ts`、`apps/mobile/src/reader/sandbox-runtime.ts`、`tests/mobile-foliate-security.test.ts`
  - **验证**：`pnpm test tests/mobile-foliate-security.test.ts` + `epubcheck` 样本校验
- [x] **T-7**：落地 Android 原生层（`androidx.sqlite:sqlite-bundled` 标准 SQLite `>=3.46` 无 SQLCipher 16 KiB 页对齐 + FTS5 `secure-delete=1` + 短会话流式资源服务 + 禁 `CapacitorCookies`/`CapacitorHttp` 全局 JS 桥 + `ReaderHostPort` 方案 C 跨源 AssetLoader / 方案 A′ 保底桥）及 iOS Swift 对应原生桥代码
  - **FR/DP**：FR-2 / DP-2
  - **前置**：T-5
  - **负责方**：Codex（`gpt-6.3-astra` High + Fast）
  - **Owned Files**：`apps/mobile/capacitor.config.ts`、`apps/mobile/android/app/build.gradle`、`apps/mobile/android/app/src/main/java/**`、`apps/mobile/ios/App/App/NativeIO/**`、`apps/mobile/src/native/**`
  - **验证**：`pnpm --filter @powlshaw/mobile sync:android && gradlew.bat assembleDebug` + APK 全 `.so` 16 KiB ELF 对齐校验
- [x] **T-8**：在 `apps/mobile` 集成黄金阅读原型闭环（原地幽灵导书封 → 单版案头笺 → 单层纸幕开卷 → 左齐错落章首与纯数据脚注笺 → 夹页划词坞 `120ms` 落墨与非破坏撤销 → 置顶本书备忘 → `<=56dvh` 两级排版盘与角色感知极暗 → 同词出场回溯与 3 步返回 → 章末 `Fleuron` 三连环 → 持久续读），并在 **Android API 36（16 KiB 页）模拟器**真机跑通 `P0-B` 竞速（方案 C 胜出 `35ms/25.1ms/17.2ms/16.7ms rAF`，方案 A′ 保底就绪，SQLite 3.50.1 FTS5 `secure-delete=1` `1→0` + 强杀飞行模式持久化 + 实机截屏）与 Codex `xhigh` 双向复审
  - **FR/DP**：FR-5 / FR-6 / `P0-B`
  - **前置**：T-5、T-6、T-7
  - **负责方**：主脑（Gemini）集成与真机/浏览器全链路验证，Codex（`xhigh`）做最终跨轨道深度反向审阅
  - **验证**：`node apps/web/scripts/verify-tokens-contrast.mjs` + `node apps/mobile/scripts/verify-mobile-assets.mjs` + `node apps/mobile/scripts/verify-mobile-fonts.mjs` + `pnpm verify` + `pnpm build` + Android 36 16 KiB 模拟器 `P0-B` 实测与截图取证

---

## Track 2 · 双分区 20 表本地仓储、原生安全能力、全格式/Plan C 阅读引擎与完整本地阅读器 UI（含 D93 修订）

> D93 2026-12-24 修订锁定：共读新章**默认直接显示他人批注**，改提供按书记忆（切章不重置）的手动 **「隐藏批注 / 显示批注」** 开关（App 置顶栏 `⋯` / `更多排版` / 章末并存本地 `preferences(target_kind='book')`；Web 保留首帧拉取并存按书 `localStorage`）。

- [x] **T-9**：落地 `DP-3` 双物理分区完整 20 表 SQLite 仓储（`personal/` vs `accounts/<scope>/`）、增量章节落盘、跨卷单实体笔记投影、按书偏好存储、自存内容 FTS5 `secure-delete=1` 与三阶段清理协议（`purge_book` / `purge_work_ref` + 非忙 `wal_checkpoint(TRUNCATE)` 核验）
  - **FR/DP**：FR-3 / DP-3
  - **前置**：T-8
  - **负责方**：Codex（`gpt-6.3-astra` High + Fast）
  - **Owned Files**：`apps/mobile/src/storage/schema.ts`、`apps/mobile/src/storage/repository.ts`、`apps/mobile/src/storage/purge.ts`、`apps/mobile/src/storage/migrations.ts`、`apps/mobile/src/storage/index.ts`、`tests/mobile-storage-20tables.test.ts`
  - **验证**：`pnpm test tests/mobile-storage-20tables.test.ts && pnpm --filter @powlshaw/mobile typecheck`
- [x] **T-10**：落地 `DP-2` 双端原生扩展与 `v0.2.12 → V2` 三源无损迁移：Android 单 `ParcelFileDescriptor` `Os.fstat` 防糊涂代理人导书、Android 16 单一 `OnBackPressedCallback` 状态机、`NativeLookup`、`NativeShortcuts`、`PrivacyVeil`（联动快捷方式脱敏）、iOS Swift 对等插件与 `project.pbxproj` 接线、三源迁移引擎
  - **FR/DP**：FR-2 / FR-3 / DP-2 / `P0-A` / `P0-C`
  - **前置**：T-8
  - **负责方**：Codex（`gpt-6.3-astra` High + Fast）
  - **Owned Files**：`apps/mobile/android/app/src/main/java/com/powlshaw/app/**`、`apps/mobile/android/app/src/main/AndroidManifest.xml`、`apps/mobile/ios/App/App/**`、`apps/mobile/ios/App/App.xcodeproj/project.pbxproj`、`apps/mobile/src/native/inbound-import.ts`、`apps/mobile/src/native/device-bridge.ts`、`apps/mobile/src/legacy/migration.ts`、`tests/mobile-native-bridges.test.ts`
  - **验证**：`pnpm test tests/mobile-native-bridges.test.ts && pnpm --filter @powlshaw/mobile typecheck`
- [x] **T-11**：落地 `DP-4/DP-5` 全格式流式导入器（EPUB/TXT/MD/CBZ/ZIP/固定版式 EPUB + 全文件流式 SHA-256 + `MOBI/AZW3` 独立内存门禁 + TXT 双代索引与源字节优先重绑）及 Plan C `ReaderHostPort` 真实分页/滚动 `TextLocator` 追踪、`vertical-rl` 逻辑坐标、切比雪夫 `44×44` 圆滴聚类（含二次复验）与蓝牙/外接键盘翻页
  - **FR/DP**：FR-4 / FR-5 / DP-4 / DP-5 / `P0-C`
  - **前置**：T-8
  - **负责方**：Codex（`gpt-6.3-astra` High + Fast）
  - **Owned Files**：`apps/mobile/src/formats/mobi-gate.ts`、`apps/mobile/src/formats/importer.ts`、`apps/mobile/src/reader/chebyshev-clusters.ts`、`apps/mobile/src/reader/keyboard-turner.ts`、`apps/mobile/src/reader/native-controller.ts`、`apps/mobile/src/reader/sandbox-runtime.ts`、`apps/mobile/src/reader/protocol.ts`、`tests/mobile-formats-and-reader.test.ts`
  - **验证**：`pnpm test tests/mobile-formats-and-reader.test.ts && pnpm --filter @powlshaw/mobile typecheck`
- [x] **T-12**：落地 `DP-6/DP-11` 完整本地阅读器与三层素纸二维主壳 UI：接入 20 表真仓储与 Plan C 原生隔离阅读主路径、单层纸幕 `clip-path` 脱壳开卷、D93 按书记忆「隐藏批注 / 显示批注」三处同构入口、漫画单调半页槽 `0px` 无白裂双页视图、深读三件套（置顶本书备忘 / 查词与系统词典 / 纯数据脚注笺 / 灯箱原图亮度 / TXT 单笺三窗编码重解）、`我的` 首屏当月月历与 `全年日历` 逐日详情、`3:4` 活版藏书票真 Canvas PNG 导出与日常 4 套横排书摘、隐私遮罩与外观设置页、原地幽灵导书封与非对称三卷社区目次
  - **FR/DP**：FR-6 / FR-11 / DP-6 / DP-11
  - **前置**：T-9、T-10、T-11
  - **负责方**：主脑（Gemini）
  - **Owned Files**：`apps/mobile/src/components/**`、`apps/mobile/src/reader/GoldenReaderView.tsx`、`apps/mobile/src/reader/ComicReaderView.tsx`、`apps/mobile/src/stats/**`、`apps/mobile/src/App.tsx`、`apps/mobile/src/styles/mobile.css`、`apps/mobile/src/native/index.ts`、`apps/mobile/src/storage/golden-store.ts`
  - **验证**：`pnpm --filter @powlshaw/mobile typecheck && pnpm --filter @powlshaw/mobile build && node apps/web/scripts/verify-tokens-contrast.mjs`
- [x] **T-13**：Track 2 双向交叉核验与真机实证：全仓门禁 + 浏览器多视口截屏 + Android API 36（16 KiB）模拟器实装 APK 跑通并核验 16 KiB ELF 对齐 + Codex（`xhigh`）独立反向审计清零 P0/P1 + 本地原子提交
  - **FR/DP**：AC-1..AC-6 / AC-10
  - **前置**：T-12
  - **负责方**：主脑（Gemini）+ Codex（`xhigh`）互验

---

## Track 3 · BYOS 个人云盘 `.ndjson` 批次同步与安全优先冲突合并

- [x] **T-14**：落地 `DP-7` BYOS 不可变 `.ndjson` 批次日志同步内核（`writerEpoch`、Google Drive `drive.file` / OneDrive `AppFolder` PKCE 适配与环境变量注入、5 MiB 断点续传、两级删书与 `local_file_released`、120 序乱序零复活压测）与本地备份（`.md/.json/.zip` 导出与恢复）
  - **FR/DP**：FR-7 / DP-7 / `P0-F`
  - **前置**：T-13
  - **负责方**：Codex（`gpt-6.3-astra` High + Fast）
  - **Owned Files**：`apps/mobile/src/byos/**`、`apps/mobile/src/backup/**`、`tests/mobile-byos-sync.test.ts`
  - **验证**：`pnpm test tests/mobile-byos-sync.test.ts && pnpm --filter @powlshaw/mobile typecheck`
- [x] **T-15**：落地 `DP-6/DP-7` `云同步与备份` 配置/状态界面（未配 Client ID 优雅提示）与垂直双卡 `<del>/<ins>` 冲突合并抽屉（`两版都保留` 唯一安全主框）
  - **FR/DP**：FR-7 / V-27 / AC-10
  - **前置**：T-14
  - **负责方**：主脑（Gemini）
  - **Owned Files**：`apps/mobile/src/components/ByosSyncPanel.tsx`、`apps/mobile/src/components/ConflictMergeSheet.tsx`、`apps/mobile/src/App.tsx`
  - **验证**：`pnpm --filter @powlshaw/mobile typecheck && pnpm --filter @powlshaw/mobile build` + 浏览器实拍
- [x] **T-16**：Track 3 全仓门禁 + 冲突合并组件验证 + 浏览器全链路实拍 + Codex `xhigh` 终审（含双设备 BYOS 删书与中断上传探针全过）+ 本地原子提交
  - **前置**：T-15
  - **负责方**：主脑（Gemini）+ Codex（`xhigh`）互验

---

## Track 4 · 服务端迁移 `0015`、备份修复、五类谓词、移动接口与全站 Web D93/D94 改造

- [x] **T-17**：落地迁移 `0015_mobile_reading_and_sync.sql`（`53 → 63` 表）、Drizzle Schema、同步修复 `server/backup/bundle.ts`（`WITHOUT ROWID` 查询与恢复期触发器/游标失效）及 `db-fk-check` / 迁移测试
  - **FR/DP**：FR-8 / DP-8 / R-7 / `P0-E`
  - **前置**：T-16
  - **负责方**：Codex（`gpt-6.3-astra` High + Fast）
  - **Owned Files**：`packages/db/**`、`apps/web/src/server/backup/**`、`apps/web/scripts/db-fk-check.ts`、`tests/db-migrate.test.ts`、`tests/mobile-migration-0015.test.ts`
  - **验证**：`pnpm db:fk-check && pnpm test tests/db-migrate.test.ts tests/mobile-migration-0015.test.ts tests/turso-sql-compatibility.test.ts`
- [x] **T-18**：落地共读五类准入谓词（`L/P/E/A`）+ 31 处公开过滤 + Step 3 幂等修复脚本 + `reading_time_days` 区间并集（`timeOnly` 解耦）+ `device` 会话隔离/30s 挑战码/共读与动态增量同步接口
  - **FR/DP**：FR-8 / DP-8 / R-4 / D94
  - **前置**：T-17
  - **负责方**：Codex（`gpt-6.3-astra` High + Fast）
  - **Owned Files**：`apps/web/src/server/reading/{permissions,queries,admin,enrollments,bubble-queries,reading-time}.ts`、`apps/web/src/server/auth/**`、`apps/web/src/server/mobile/{session,sync,circle}.ts`、`apps/web/src/app/api/mobile/{session,reading,circle}/**`、`apps/web/scripts/repair-soft-deleted-reading-books.ts`、`tests/reading-time.test.ts`、`tests/reading-predicates-d94.test.ts`
  - **验证**：`pnpm test tests/reading-time.test.ts tests/reading-predicates-d94.test.ts tests/turso-sql-compatibility.test.ts`
- [x] **T-19**：落地两阶段 `POST /api/mobile/anthology/{pack,validate}`、`POST /api/mobile/salon/notes`（修 `8,000` HTML 截断、笔名关联校验、章节持续验权与单写事务幂等）及纯公开 `no-store` `GET /api/works/[slug]/quote-resolve`（修 `empty-room-codec.ts` 与 `proxy.ts` 免 Cookie 分支）
  - **FR/DP**：FR-8 / DP-8 / R-8 / R-9 / `P0-E`
  - **前置**：T-17
  - **负责方**：Codex（`gpt-6.3-astra` High + Fast）
  - **Owned Files**：`apps/web/src/server/mobile/{anthology,salon-notes}.ts`、`apps/web/src/server/salon/note-html.ts`、`apps/web/src/app/api/mobile/{anthology,salon}/**`、`apps/web/src/app/api/works/[slug]/quote-resolve/route.ts`、`apps/web/src/proxy.ts`、`packages/contracts/src/algorithms/empty-room-codec.ts`、`tests/mobile-server-apis.test.ts`
  - **验证**：`pnpm test tests/mobile-server-apis.test.ts tests/turso-sql-compatibility.test.ts`
- [x] **T-20**：Web 前端去剧透与融合顶栏落地：清理 `dto/reading.ts` 与长评/共读三处剧透折遮（改一行直白提示）、Web 共读按书 `localStorage`「隐藏批注 / 显示批注」手动开关、恢复公开 `concluded` 书目 `报名共读` 按钮、`BubbleNotesDrawer` 去排名引用、`EmptyRoomClient` 保留原始 `quote_ref` 与 `/quote-resolve` 精确恢复、`PowlShawCommunity/2` 100% 实色 `58px` 单层融合顶栏（隐藏悬浮圆 `↑`）
  - **FR/DP**：FR-8 / FR-10 / D93 / D94 / R-2 / R-5
  - **前置**：T-18、T-19
  - **负责方**：主脑（Gemini）
  - **Owned Files**：`apps/web/src/server/dto/reading.ts`、`apps/web/src/components/reading/**`、`apps/web/src/components/wander/EmptyRoomClient.tsx`、`apps/web/src/components/layout/**`、`apps/web/src/lib/ui/native-bridge.ts`、`apps/web/src/styles/**`、`apps/web/src/config/site-copy.ts`
  - **验证**：`node apps/web/scripts/verify-tokens-contrast.mjs && pnpm verify && pnpm build` + Web 浏览器多视口实拍
- [x] **T-21**：Track 4 全仓门禁 + Web 浏览器验证（临时 SQLite `4/4` PASS、0 page errors）+ Codex（`xhigh`）双向复审 + 本地原子提交
  - **前置**：T-20
  - **负责方**：主脑（Gemini）+ Codex（`xhigh`）互验

---

## Track 5 · 共读整书离线、三变体扉页 ⇄ `3:4` 藏书票、实色融合跨模块流转、CI 门禁与终验收

- [x] **T-22**：落地 `DP-9/DP-10` 移动端站内同步层（共读一键整书下载、`taken_down`/`D22` 三阶段清理接线、两阶段合订入架与三维对账、展厅随笔离线 Outbox 投递、动态短期缓存与 `circle/validate`、社区副容器与 30s 兑换桥）+ 更新 `.github/workflows/mobile-release.yml` 双端 CI 门禁与 `release-checklist.md`
  - **FR/DP**：FR-9 / FR-10 / DP-9 / DP-10
  - **前置**：T-21
  - **负责方**：Codex（`gpt-6.3-astra` High + Fast）
  - **Owned Files**：`apps/mobile/src/co-reading/**`、`apps/mobile/src/salon-outbox/**`、`apps/mobile/src/community/**`、`.github/workflows/mobile-release.yml`、`docs/specs/mobile-reader-v2/release-checklist.md`、`tests/mobile-track5-sync.test.ts`
  - **验证**：`pnpm test tests/mobile-track5-sync.test.ts && pnpm --filter @powlshaw/mobile typecheck`
- [x] **T-23**：落地 `DP-6/DP-9/DP-10/DP-11` 全链路交互集成：共读海报/往期档案与主动筛选无框动态流、三变体虚拟季刊扉页（`sun/moon` 相位）⇄ `3:4` 藏书票与精准评议深链、本地青瓷虚线展厅随笔抽屉（`联网后发布`）、空房间 `#room=` 跳转与 `mist` `TowerPlate` 下架留笔记停读页
  - **FR/DP**：AC-7 / AC-8 / AC-9 / AC-10
  - **前置**：T-22
  - **负责方**：主脑（Gemini）
  - **Owned Files**：`apps/mobile/src/components/**`、`apps/mobile/src/reader/GoldenReaderView.tsx`、`apps/mobile/src/App.tsx`
  - **验证**：`node apps/web/scripts/verify-tokens-contrast.mjs && pnpm verify && pnpm build`
- [x] **T-24**：Track 5 终极验收与双向复审：全仓 `pnpm verify && pnpm build`（Vitest `172/173` 文件、`2,906` 项通过、0 失败）+ 404 组色彩（2,900 断言）/ 46 WOFF2 字体 / 50 资产 / 63 表外键门禁 + 浏览器实测 + Android 16（API 36 · `PAGESIZE=16384`）模拟器实跑 + Maestro E2E `20/20` 通过 + APK 16 KiB 四架构 `zipalign -P 16` 验签 + Codex（`xhigh`）终审 **`APPROVE`**（`95bd70a`，0 阻塞项）
  - **FR/DP**：AC-1..AC-10
  - **前置**：T-23
  - **负责方**：主脑（Gemini）+ Codex（`xhigh`）互验
- [x] **T-25**：更新 `tasks.md` 与 `handoff.md`，输出本地交付报告与实证索引。
  - **前置**：T-24
  - **负责方**：主脑（Gemini）

## 生产发布（2026-12-25）

- [x] `main@908464f` 已部署，生产库迁移至 `0015`，63 表灾备 `51658830350` 通过回读校验。
- [x] `9098b2a` 修复 iOS 桥接协议类型，CI `51661902856` 与移动发布 `51663512787` 成功。[v0.3.0 / Build 300](https://github.com/Tzimtzum414/PowlShaw/releases/tag/app-v0.3.0) 四个文件、生产版本接口及双端下载均已核验，详见[发布检查清单第 6 节](./release-checklist.md)。
