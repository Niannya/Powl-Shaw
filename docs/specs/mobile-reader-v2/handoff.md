Status: active (2026-12-24 · V2.3 经四模型审美圆桌两轮看图辩论与 A1–A8 拍板统合定稿)

# 跨会话交接单：PowlShaw App V2 视觉、美术与工程统合终审版（`handoff.md` · V2.3）

> 按 `ff66ccff` 规约编写：只存精准现场指针、已锁定决策、八轮多模型对撞排雷要点与正式开工启动提示词。

---

## 1. 仓库与现场快照

- **主仓路径**：`e:\Tzimtzum\powl-shaw\powlshaw`（工作分支 `feat/mobile-reader-v2`，切自 `main@b4c84d8`；生产基线 `v0.2.12+` · 迁移 `0014` · 53 表 · `sw.js v5` · `D76–D96`）
- **当前落地进度（截至 2026-12-24，Track 0 + Track 1 前置 + Track 1 黄金原型与真机 `P0-B` 竞速已完成，待主创看图签收后启动 Track 2）**：
  - **Track 0（`b596d2f`）**：`apps/web` `fflate` 独立升至 `0.8.4`（修 `CVE-2026-142183`）；
  - **Track 1 前置（`ab33937`）**：`apps/mobile` Vite + React 19 + Tailwind v4 壳体、`verify-tokens-contrast.mjs` 扩至 **2,900 次断言（含 404 组移动端色彩矩阵 0 违规）**、`verify-mobile-fonts.mjs`（6 族 46 WOFF2 0 违规）、`generate-assets.mjs` + 纯只读 `verify-mobile-assets.mjs`（Android `<=72.73dp` 安全圆、iOS 动态启动屏 17 枚转曲 `Newsreader 500` 字形、iOS 18 Dark 透明底图标）、以及 `A–G` / `A+–F+` 样稿四视口两轮浏览器实拍与 Codex `xhigh` 复审闭环；
  - **Track 1（`c611bbe` + T-8 终稿提交）**：`DP-1` 共享契约核（29/29 通过）、vendored 补丁版 MIT `foliate-js@78914ae`（0 `allow-scripts` / 0 `pdf.js` / 0 `fflate.js` / 0 `BlobReader`，105/105 恶意载荷全拦截，本机 `EPUBCheck 3.4` 0 错 0 警，118/118 通过）、Android `androidx.sqlite:sqlite-bundled:2.6.2`（SQLite `3.50.1`、0 SQLCipher、12 段 ELF 16 KiB + `zipalign -P 16` 全过）与 iOS Swift 接线，并在 **Android 16（API 36 · `PAGESIZE=16384`）模拟器**实测通过 **Plan C 胜出（握手 `35.0ms` / 首开 `25.1ms` / 重排中位 `17.2ms` / 并发 `rAF` 峰值 `16.7ms`）+ Plan A′ 保底（`84.6ms / 26.1ms / 16.1ms / 16.8ms`）+ FTS5 `secure-delete=1` `1→0` + 强杀飞行模式持久化 + 5 张真机截屏**；全仓 `pnpm verify`（2,743/2,743）+ `pnpm build` 全绿；
  - **Track 2 衔接遗留项（已由 Codex `xhigh` 终审登记）**：将主阅读视图默认正文渲染全面切入原生 `ReaderHostPort`（替代 React 原型段落）、落盘完整 20 张双分区表（增量章节存储替代整库 KV 快照）、补全全文件流式 SHA-256 与真实滚动视口 `TextLocator` 追踪，以及在 macOS/CI Runner 上执行 iOS Xcode 编译与实机验证。
- **四阶段演进完结记录（累计 41 轮主创拍板：`M01–M12` + `Q1–Q11` + `U1–U10` + `A1–A8`，及 8 轮多模型深度交叉碰撞）**：
  - V2.1–V2.2 阶段完成架构减重、无加密双物理分区 20 表、角色感知极暗色板、二维 `(W, H)` 多形态、两阶段合订、本地展厅随笔抽屉与空房间 `wander-text-v1`；
  - V2.3 阶段（2026-12-24）召集 **Codex（`gpt-6.3-astra · max`）、Gemini Neon（XHigh）、Gemini Helium（XHigh）与主脑（Gemini Carbon High）** 对照现网 `https://powlshaw.com` 12 张多视口真实渲染像素完成两轮交叉辩论与 `A1–A8` 拍板，确立**「一册随身增订的破晓文库 —— 朔望时间弧 × 刊/书/笺三层纯净素纸建筑学」**唯一主轴，并将移动端新增色彩门禁扩至 **`404` 组（`>= 2,670` 次总断言，`0` 违规）**。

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

## 3. 正式进入施工阶段的推荐开场提示词

```text
请先读 docs/specs/mobile-reader-v2/{handoff,visual-system,design,spec,optimization-backlog-and-next-steps}.md。按已统合定稿的 V2.3 规格（朔望时间弧 × 刊/书/笺三层纯净素纸建筑学），先完成 Track 0 独立 fflate >= 0.8.4 安全微提交；再执行 Track 1 前置任务（6 款随包开源字体与字表核验、Newsreader 转曲启动与图标资产生成 + 纯只读 verify-mobile-assets.mjs、扩展 verify-tokens-contrast.mjs 覆盖新增 404 组色彩矩阵、产出工程样稿 A–G 与审美盲测样张 A+–F+）。门禁与样稿通过后推进 Track 1 黄金阅读原型与 P0-B 容器竞速。
```
