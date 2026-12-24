Status: completed (2026-12-24 · Tracks 0–5 全量落地，全仓门禁全绿并获 Codex xhigh 终审 APPROVE)

# 跨会话交接单：PowlShaw App V2 视觉、美术与工程统合终审版（`handoff.md` · V2.3）

> 按 `ff66ccff` 规约编写：记录最终交付快照、本地提交链、全仓实测门禁数字、Codex `xhigh` 终审轨迹、待办发版清单指针与不可违背铁律。

---

## 1. 仓库与交付快照

- **主仓路径**：`e:\Tzimtzum\powl-shaw\powlshaw`（本地分支 `feat/mobile-reader-v2`，切自 `main@b4c84d8`；严格遵守纯本地边界：**未执行 `git push`、未合并 `main`、未触碰生产 Turso / R2 / Vercel**；本地工作树干净，0 残留 `agy-worker/*` 分支）。
- **Tracks 0–5 全部完成（`T-0..T-25` 全 `[x]`，共 21 个业务/修复提交 + 本收尾文档提交）**：
  - **Track 0 & Track 1（`b596d2f` → `34fa92c`）**：`fflate` 安全升级至 `0.8.4`；`apps/mobile` Vite + React 19 + Tailwind v4 壳体；6 族 46 WOFF2 随包字体与字表核验；Android/iOS 矢量启动图标生成与只读门禁；`verify-tokens-contrast.mjs` 扩至 `404` 组移动端矩阵（`2,900` 断言 0 违规）；`DP-1` 共享契约核；MIT `foliate-js@78914ae` 去 PDF/禁脚本安全补丁与 105 向量压测 + `EPUBCheck 3.4` 0 错 0 警；Android `androidx.sqlite:sqlite-bundled:2.6.2`（无 SQLCipher、16 KiB 页对齐）+ iOS Swift 原生桥；Android API 36 模拟器 `P0-B` Plan C 胜出实测。
  - **Track 2（`85c55a0` → `4587ece`）**：锁定 **D93 2026-12-24 修订**（共读新章默认直接显示他人批注 + 按书记忆手动「隐藏批注 / 显示批注」开关）；双物理分区完整 20 表仓储与三阶段清理协议；Android 单 `ParcelFileDescriptor` `Os.fstat` 安全导书、Android 16 `OnBackPressedCallback` 状态机、`NativeLookup`/`NativeShortcuts`/`PrivacyVeil` 及 iOS 对等 Swift 插件与 `v0.2.12 → V2` 三源无损迁移；全格式流式导入器（含 `MOBI/AZW3` 独立门禁与 TXT 编码重解）、切比雪夫圆滴聚类、漫画 `0px` 中缝双页视图与三层素纸二维主壳 UI。
  - **Track 3（`2e28829`）**：BYOS 个人云盘不可变 `.ndjson` 批次同步（Google Drive `drive.file` / OneDrive `AppFolder` PKCE、`writerEpoch`、5 MiB 断点续传、120 排列乱序零复活）、本地 `.md/.json/.zip` 备份恢复与垂直双卡 `<del>/<ins>` 冲突合并抽屉（`两版都保留` 唯一安全主框）。
  - **Track 4（`72e0b49` → `ef2924d` → `2470aa8`）**：数据库迁移 `0015_mobile_reading_and_sync.sql`（`53 → 63` 表，`reading_enrollments.spoiler_lock_enabled` SQL/Drizzle/Zod/运行时全量默认 `0`）、同步修复 `server/backup/bundle.ts` `WITHOUT ROWID` 备份缺陷、共读五类准入谓词（`D94` 三态隔离）与 `timeOnly` 阅读时长、`/api/mobile/{session,reading,circle,anthology,salon}` 全套接口（含 Bearer 原子 `POST /api/mobile/reading/book` 与免 Cookie `GET /api/works/[slug]/quote-resolve`）、Web 端 D93/D94 改造与 `PowlShawCommunity/2` 100% 实色 `58px` 融合顶栏。
  - **Track 5 与多轮 Codex `xhigh` 交叉审计加固（`0525862` → `42ccde1` → `42cd3f9` → `65e92cd` → `c44a99c` → `777bccb` → `e5b298b` → `debcbad` → `a5a7773` → `d0fff06` → `95bd70a`）**：共读整书离线同步、两阶段合订入架、展厅随笔离线 Outbox、动态短期缓存、社区副容器与 `/authors/me` 30s 令牌回跳、双端 CI 门禁 `.github/workflows/mobile-release.yml` 与 `release-checklist.md`；并经多轮独立 Codex `xhigh` 审计清零全部 P0/P1/P2（Android `minSdk=24` 纯 API-24 File I/O、原生分区文件根路径 `noBackupFilesDir`/`Application Support` 对齐与整书目录递归清理、`personal` / `accounts/<scope>` 严格物理隔离、已下架共读书目零引文脱锚笔记/备忘保留、`powlshaw://session/callback` 代际守卫防乱序覆盖令牌与提示、BYOS 仅本机 `byos_device_id`、`byos_tombstones` 双设备远端删书及中断上传 `sync_outbox`/`golden_kv` 零复活）。
- **最终门禁与实测结果（在提交 `95bd70a` 上全部退出码 `0`）**：
  - **格式 / Lint / TypeScript**：`prettier --check .`、`eslint . --max-warnings 0`、`@powlshaw/web lint`、`tsc --noEmit`（root + `@powlshaw/web` + `@powlshaw/mobile`）全部 0 错 0 警。
  - **色彩 / 字体 / 资产 / 数据库 / Android API 24**：
    - `node apps/web/scripts/verify-tokens-contrast.mjs`：**2,900 项断言（404 组移动端矩阵 + 1,118 项 Web 检查），0 违规**；
    - `pnpm --filter @powlshaw/mobile fonts:verify`：**6 字体族、46 枚 WOFF2、8 份 OFL 声明，0 违规**；
    - `pnpm --filter @powlshaw/mobile assets:verify`：**45 Android + 5 iOS 图像，0 孤儿、0 旧色**；
    - `pnpm db:fk-check`：**16 份迁移、63 张表、FTS5 正常、0 外键违规、integrity ok**；
    - 递归扫描 Android Java 源码 `java.nio.file` / `.toPath(`：**0 命中（`minSdk=24` 兼容）**。
  - **全仓测试与构建**：
    - `pnpm test --maxWorkers=3`：**172/173 测试文件通过（1 跳过），2,906 项通过 / 31 跳过 / 0 失败**（含 `EPUBCheck 3.4` 0 错 0 警及最新中断上传防孤儿回传回归测试）；
    - 洁净 `pnpm build`（清理 `.next` 后执行 `next build && node scripts/phase0-csp.mjs`）：**PASS**；
    - `pnpm --filter @powlshaw/mobile sync:android` + `.\gradlew.bat assembleDebug --no-daemon`：**`BUILD SUCCESSFUL`**；
    - `zipalign -c -P 16 -v 4 app-debug.apk`：**`Verification successful`**（`arm64-v8a`、`armeabi-v7a`、`x86`、`x86_64` 四架构 `libsqliteJni.so` 全通过 16 KiB 对齐验签）。
  - **独立 Codex `xhigh` 终审签收**：会话 `codex_28083c96e0f9cfd3`（`codex::gpt-6.3-astra`，`xhigh` + `priority`，只读沙箱）对 `95bd70a` 完成双设备删书、脱锚笔记三轮重载、六序回调竞态与两轮中断上传探针验证，给出 **`Final Verdict — APPROVE`（Remaining blockers: None）**。
  - **真机与多视口浏览器 QA 实证**：
    - Android API 36（16 KiB，`PAGESIZE=16384`）模拟器实装运行 + Maestro E2E 冒烟 **20/20 步骤通过**；
    - Mobile Playwright（`390×844`）全链路 8 帧实拍通过；
    - Web Playwright（临时隔离 SQLite）4/4 用例通过、0 页面报错、5 帧实拍通过。
- **待人工/远端 CI 接力项（仅限当前 Windows 本机不可执行部分）**：
  - **iOS Xcode 打包与真机验证**：Swift 原生桥与 `project.pbxproj` 已接线且 iOS 资产门禁全绿，需在 macOS / GitHub Actions `macos-15` Runner 上按 `.github/workflows/mobile-release.yml` 与 [`docs/specs/mobile-reader-v2/release-checklist.md`](./release-checklist.md) 执行 Xcode 归档与真机签名验收。
  - **上线发布流程**：按 [`docs/specs/mobile-reader-v2/release-checklist.md`](./release-checklist.md) 的五步顺序推进（先合并审查、预发验证 `0015` 迁移与 Step 3 幂等修复脚本、再推生产与提审双端商店）。

---

## 2. 施工阶段绝对不可违背的十四条统合铁律

1. **朔望时间弧、双层 `Fleuron` 尾花与三层净纸建筑学（`A1`）**：全端禁用图片颗粒纹理（不挂载 `--washi-grain-image`）；确立**刊页 / 书页 / 笺页**去框建筑学与实色不透底导航；静置与归档守 `moon` 弦月，**仅在当期季刊扉页与全书读完藏书票点亮 `sun` 破晓日轮**；章末启用现网 `Fleuron` `cjk-rings` 三连环、终卷启用 `eclipse-phases` 日蚀尾花；阅读腹地 100% 退隐。
2. **直白操作 × `site-copy.ts` 同源词（`D96 / U1`）**：四栏 `书架 / 共读 / 社区 / 我的`，阅读底栏 `目录 / 搜索 / 排版 / 笔记（批注）`；界面四案显示 **`暖白 / 浅米 / 冷白 / 纯白`**（收归 `我的 → 设置 → 外观与阅读默认`，从阅读排版抽屉移除），阅读面板称 **`阅读纸色`**，日常书摘四式维持 **`素纸刊页 / 朱砂批笺 / 墨砚夜读 / 青瓷清笺`** 横排不变。
3. **单版素纸案头大笺、`@container` 三档 LOD 与单信物微腰封（`A2 / A3`）**：书架搜索折叠进 `48px` 页头，最近阅读 `1 主 + 2 次` 合装于无重黑顶梁的 `--bg-sheet` 单版案头浮笺（次行去缩略图改置 `3×18px` `paperIndex` 竖脊条），下方唯一 `2px` `SectionRule` 接单行无框 `IndexTab` 与默认 3 列网格；无图书封按 `@container` 分 `LOD 0 (<84px 独立缩封) / LOD 1 (84–127px 短题锁 0.94rem) / LOD 2 (>=128px)`，底部设 `22%` 同色微洗腰封（昼 `2.5%`/夜 `4.0%` 主墨 OKLab 微混，40 组最低 `4.617∶1`）+ 四类单信物（本地素笺 / 共读顶右 `2×11px` 红丝 / 合订叠册顶梁 / 单篇无腰封天头双细线抽印本）；有图封加左缘咬口折光与 38:62 贴画精装；网格封下 `20–22px` 等高槽消除无图封书名口吃。
4. **微观排印与五道跨端防线（`V-26`）**：鉴于仓内 `Newsreader` 不含 `smcp/c2sc/onum` 表，拉丁刊眉统一用显式校准真大写（`uppercase + 0.78em + 500 + 0.12em`）；全部展示标题启用 `text-wrap: balance; line-break: strict` 且 Canvas `wrapKinsokuLines` 增加末行单字回拉消灭孤字；抽屉严守单一纵向滚动容器 + `scrollbar-width: thin`；`PowlShawCommunity/2` 采用 **100% 实色不透底 `58px` 融合顶栏**并取消遮挡尾行的移动端悬浮圆 `↑`。
5. **开卷三变体季刊扉页 ⇄ 合卷 `3:4` 竖幅纯净活版奥付藏书票（`A4`）**：合订卷首开呈现左倾非对称竖脊扉页（正赛巨数 / 常规活动题名 / 展厅合集青瓷双线，矮横屏切双栏，不入 `spine_items`）；读完纪念卡采用 **`3:4` 竖幅（`540×720 @2×`）**（`24px paperIndex` 裱边 + 单线内框零角标 + `FINIS` 与日轮飞鸟 + `0.42` 光学重心默认高留白零划线，吸底栏可选附 1 句）。
6. **左齐错落章首、平面直角折角书签与单层纸幕开卷（`A5`）**：承袭 `BookTitleBlock` 左齐错落沉降章首（保 `>=3L` 正文、保留诗歌/剧本/注疏文体差异）；书签采用 `.ps-btn-bookmark` 平面直角窑红折角（仅按钮触发，禁下拉 64px 拉丝防冲突）；开卷采用单层阅读纸幕 `clip-path: inset()` 无变形展开（低端机降级 `transform+opacity`）。
7. **无内竖线夹页划词坞留坞 `撤销` 与 `<=56dvh` 零滚动两级排版盘（`A6`）**：划词坞单击 4 色笺 `120ms` 落墨后留坞将 `已选 N 字` 原位切为 **`✓ 已划线 · 撤销`**（零 Toast）；排版盘主面 `<=56dvh` 免滚动（`12%` 轻遮罩直透锚定正文、`<=6` 框线，`字体 ›` 单列无框同句真字样与 `更多排版 ›` 原位水平滑入）。
8. **角色感知极暗夜读与 `404` 组色彩门禁（`U5 / V-07`）**：5 夜纸 OKLab 角色降亮色板（180 组 0 违规）+ 纯函数派生 $T_{\mathrm{effective}}$；`verify-tokens-contrast.mjs` 覆盖现网 `1,118` 次 + 新增 **`404` 组移动端色彩场景** = `>= 2,670` 次断言 `0` 违规。
9. **二维 `(W, H)` 实色书脊左轨、`vertical-rl` 竖排与切比雪夫圆滴聚类（`U4–U6 / A1`）**：`>=640` 切纯 `--bg-whisper` `72px` 书脊左轨（按 `R >= 18E+2M` 分流并排/浮叠抽屉）；矮横屏 `92px` 两行底坞；切比雪夫真实矩形相交圆滴聚类二次复验。
10. **非对称三卷报刊目次、`我的` 首屏当月点格月历汇总卡与六大非理想态（`A7 / A8`）**：社区卷 I 双栏头版 + 虚点引导丝配极轻 `›`；`我的` 首屏原位呈现 `200–232px` 当月七列双编码点格月历整卡入口（点击进 `全年日历` 逐日 `>=44px` 详情，整页 `~1.15` 屏）；原地 `2:3` 虚线幽灵导书封、首帧真文字零 shimmer 排页、青瓷虚线 `联网后发布` 条、`mist` 东京塔抚慰留笔记停读页、**`两版都保留` 唯一强调安全主框**的垂直双卡 `<del>/<ins>` 冲突合并。
11. **漫画单调半页槽与 `0px` 无白裂中缝（`U10`）**：单调半页槽游标 `s`（`20w > 23h` 宽图与封面独占，349,520 组 0 冲突）+ 共享整数绘制高度贴紧中缝。
12. **矢量启动资产、单 FD 安全导书与隐私遮罩联动（`U3 / U9`）**：写盘 `generate-assets.mjs` 与只读 `verify-mobile-assets.mjs` 分离；单 `ParcelFileDescriptor` `Os.fstat` 防糊涂代理人导书；iOS `sceneWillResignActive` 同步盖遮罩并联动隐去动态快捷方式书名；不做桌面小组件。
13. **两阶段合订、本地展厅随笔抽屉（修 `8,000` 截断）与空房间 `wander-text-v1`（`U7`）**：`anthology/{pack,validate}` 两阶段有界分块 + 跨卷单实体共享笔记；`salon/notes` 抽离清洗器修截断并持续验权；`wander-text-v1` + `quote-resolve` 逐字恢复第 17 章原句。
14. **同核容器竞速、标准 SQLite `>= 3.42` FTS5 分库三阶段清理、五步上线与迁移 `0015` `bundle.ts` 修复（`Q1/Q3/Q4/Q9`）**：Android 随包无 SQLCipher 标准 SQLite `>= 3.45`（16 KiB 页对齐）；分库清理确认非忙 `wal_checkpoint(TRUNCATE)`；修复 `bundle.ts:227` `WITHOUT ROWID`；`timeOnly` 解耦 `updated_at`；BYOS `.ndjson` 批次同步。

---

## 3. 下一步发版与验收启动参考

```text
请先读 docs/specs/mobile-reader-v2/{handoff,tasks,release-checklist}.md。feat/mobile-reader-v2 分支已完成 Tracks 0–5 全量开发并通过本地全仓门禁与 Codex xhigh 终审 APPROVE（95bd70a）。请在人工审阅本地提交后，按 release-checklist.md 推进合并、macOS CI iOS Xcode 归档实机验收、预发库 0015 迁移与灰度发版。
```
