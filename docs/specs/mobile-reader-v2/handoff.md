Status: active (2026-12-23)

# 跨会话交接单：PowlShaw App V2 深化定稿（`handoff.md` · V2.1）

> 按 `ff66ccff` 规约编写：只存精准现场指针、已锁定决策、关键排雷与下一步启动命令，不重复抄写 `spec.md` 全文。

---

## 1. 仓库与现场快照

- **主仓路径**：`e:\Tzimtzum\powl-shaw\powlshaw`
- **基线版本**：基于现网 `https://powlshaw.com` `v0.2.12+`（迁移 `0014` · 53 表 · `sw.js v5` · 1,118 项对比度审计 · `D76–D96`）；全仓规格文档（`AGENTS.md`、`README.md`、`docs/superpowers/specs/v6/*`、`docs/specs/mobile-app/spec.md`）与本机 `powlshaw-frontend` / `powlshaw-mobile-reader` 技能已全面对齐本方案方向（取消盲审、取消自动剧透锁与折遮框、取消本地加密与离线租约、放弃 PDF、全应用文案直白化）。
- **代码边界**：**当前仍保持零业务代码修改、零 `package.json` 修改、零数据库迁移新增**。
- **视觉审计衔接（第四会话进展）**：已针对本规格包完成一轮对照现网 `tokens.css` 的视觉审计，发现 `360px` 顶栏余量、划词条两层折叠、墨绿夜纸叠加共享点线对比度（`2.64∶1` 需实色错位）、段末圆滴防重排等 P0/P1 视觉议题，并提炼出 7 项待主创拍板的移动端视觉决策（及拟补写 `visual-system.md`）；可先完成视觉 7 题拍板与 `visual-system.md` 定稿，再按下方提示词正式进入 `Track 0 → Track 5` 施工。

---

## 2. 两阶段会话累计完成事项

1. **首阶段（基线建立 + 前两轮 Codex 审阅）**：完成 `M01–M12` 初始产品框架、14 款标杆软件协议与 UX 调研、依赖 CVE 实查（发现 `apps/web` `fflate@0.8.3` 需升 `>= 0.8.4` 修 `CVE-2026-142183`）及 Round 1–2 Codex（`codex_3af6cb8879842b05`、`codex_764a25d7561f561c`）初审。
2. **本阶段（零教条深化对撞 + 11 轮 `/grill-me` 拍板 + Round 3–4 Codex 终审验算）**：
   - 主脑交叉核查现网 `AppBottomNav.tsx`、`native-bridge.ts`、`offline-cache.ts`、`tokens.css`、`admin.ts`、`enroll.ts`、`ReadingRoomClient.tsx` 与 `modern-web-guidance`；
   - 与 **Codex（`gpt-6.3-astra` · `max` 最高思考档 + `Fast [priority]` 加速，只读）** 完成第三轮架构减重对撞（`codex_b9ef63a228991de4` / `run_0e1a318f72f3275f`，输出 `38,014` tok）与第四轮全仓契约终审（同会话 `run_9d284e813a1dfab8`，输出 `86,035` tok）；
   - 与主创逐题完成 **`Q1–Q11` 全部 11 项关键决策拍板**，彻底推翻前两轮过度工程并全量升级本目录 6 份核心文档（[design.md](./design.md)、[spec.md](./spec.md)、[codex-cross-review.md](./codex-cross-review.md)、[benchmark-and-ux-inspirations.md](./benchmark-and-ux-inspirations.md)、[optimization-backlog-and-next-steps.md](./optimization-backlog-and-next-steps.md)、[README.md](./README.md)）。

---

## 3. 施工阶段绝对不可遗忘的八条关键定案与防坑指针

1. **文案全面直白化（`Q6/Q8`）**：四栏定为 **`书架 / 共读 / 社区 / 我的`**，阅读器底栏定为 **`目录 / 搜索 / 排版 / 笔记（批注）`**（漫画为 **`目录 / 缩略图 / 显示 / 设置`**），回退为 **`返回原位置`**，严禁再把旧文艺词汇写进 `site-copy`（对照全表见 [design.md §2](./design.md)）。
2. **容器同核竞速与黄金原型先行（`Q1`）**：优先在 `Track 1` 实测 **方案 C（单主壳跨源 Reader iframe，须禁用 Android `CapacitorCookies` 与 `CapacitorHttp` 桥并封死旧桥回退）** vs **方案 A′（按需单活独立 Reader WebView，与社区互斥）**，共享 `ReaderHostPort`，先跑通黄金阅读闭环。
3. **社区单层顶栏融合（`Q2`）**：副 WebView 使用 `PowlShawCommunity/2` 身份，停用旧 5 栏 `AppBottomNav` 与旧 Web `offline-cache` 写盘，取消常驻原生薄顶栏，仅在加载首帧或断网/502 时显示原生返回兜底。
4. **整书无限期无加密离线 & 弃用 SQLCipher 插件（`Q3`）**：全部共读书统一支持下载整本书无限期离线、不做本地加密；**严禁安装默认捆绑 SQLCipher 的 `@capacitor-community/sqlite@8.1.1`**，改用极薄标准原生 SQLite + `personal/` 与 `accounts/<scope>/` 双物理分区（20 张业务表 + FTS5 `secure-delete=1`）。
5. **书目三态五谓词与五步上线顺序（`Q4`）**：修复 `permissions.ts:90` 与 `queries.ts:43` 漏映射 `deleted_at`；普通软删老报名成员照常读写（拆开 `loadPublicReadingOverview` 与 `loadViewerReadingOverview` 防 `'use cache'` 泄露）；**已结营（`concluded`）书目保留并补齐前端「报名共读」按钮**；历史软删数据修复必须严格遵守 [spec.md §5.1](./spec.md) 五步上线顺序。
6. **迁移 `0015` 必须同步修 `server/backup/bundle.ts`（第四轮 P0）**：4 张 `WITHOUT ROWID` 新表会直接打断 `bundle.ts:227` 的 `SELECT rowid AS __rowid, *`，施工 `0015` 时必须同步修复 `bundle.ts` 的 `rowid` 读取与恢复期触发器暂停/游标失效。
7. **全站去章节锁三处长评折遮同清 & 首读清洁纸面（`Q5`）**：必须同时修改 `packages/contracts/src/dto/reading.ts:70-86`、`ReadingBookClient.tsx:553` 与长评详情页，保留 `has_spoiler_warning` 为不抹正文的一行直白提示；`workbench.ts` 首帧拆出他人共享批注，章末按需查看；`reading_time_days` 多端时长并集须让 `timeOnly` 解耦 `updated_at`。
8. **BYOS `.ndjson` 批次日志段（`Q9`）**：禁止单操作单云端 JSON 小文件，按同步批次写不可变 `.ndjson` 段 + `writerEpoch`，Phase 1C 首发关闭自动墓碑 GC。

---

## 4. 只读状态核对命令（PowerShell）

```powershell
git -C e:\Tzimtzum\powl-shaw\powlshaw status --short --branch
Get-ChildItem e:\Tzimtzum\powl-shaw\powlshaw\docs\specs\mobile-reader-v2 | Select-Object Name, Length
```

---

## 5. 下一阶段（正式进入施工）推荐技能与开场提示词

- **推荐技能**：先读 `ff66ccff` + `ff-develop` + `powlshaw-mobile-reader` + `powlshaw-frontend`（涉及 HTML/CSS/DOM 前必跑 `modern-web-guidance`）。
- **可直接粘贴给施工会话的开场提示词**：

```text
请先读取 docs/specs/mobile-reader-v2/handoff.md、design.md、spec.md 与 optimization-backlog-and-next-steps.md。我已确认批准 spec.md（请先将其首行改为 Status: approved），现在按 ff-develop 启动正式施工：先完成 Track 0（独立升级 fflate >= 0.8.4 并通过双门禁），紧接着推进 Track 1（DP-1 共享契约 + verify-tokens-contrast 120 组划线对比度门禁 + P0-B 方案 C vs A′ 同核黄金阅读原型闭环）。
```
