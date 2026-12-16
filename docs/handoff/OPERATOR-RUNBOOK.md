# 破晓（PowlShaw）历史阶段协同总控手册（已完工归档 · 原 Phase 0c → P7）

> **【2026-12-16 状态：已完工归档，仅供历史参考】**
> - 原 Phase 0c → P7 双工作树（`powlshaw-core` / `powlshaw-ui`）与三模型交替剧本已随 V6.0 上线完结退役。
> - **当前日常修复、优化与新增功能请直接在主仓 `main` 分支全栈开发**，以 `AGENTS.md`（含 `2026-12-16` 现网基线与 `D76–D91`）及 `https://powlshaw.vercel.app` 实态为准，推送 `main` 前跑通 `pnpm verify`（含 `verify-tokens-contrast.mjs`）与 `pnpm build` 即可自动触发 Vercel 线上部署。

---

> **以下为原 P1–P7 建站期历史剧本快照（只读归档）**
> **本手册只给你本人看，不需要发给模型。**
> **当前仓库真实进度**：
> - `main`：已完成 **V6.0 全套 11 篇规格定稿**（`docs/superpowers/specs/v6/`）与本轮 **Phase 0c 契约同步**（`packages/contracts/`、`AGENTS.md`、`site-copy.ts`、`next.config.ts`/`phase0-csp.mjs`、4 份执行手册）；
> - `feat/core`（`powlshaw-core` @ `a71ac1a`）：已按 V5.10.1 完成 P1 后端底座初建与返修（350 条测试全绿，尚未由 Sol 封板合流）；
> - `feat/ui`（`powlshaw-ui` @ `52f5239`）：已按 V5.10.1 完成字体/铜版题饰/纸纹资产与旧版设计系统（118 条测试全绿，尚未合流）。
>
> **V6.0 协同架构**：保持 **「后端单工作树交替（`ds4.1flash` 80% 强约束初建 → `GPT-6.2 Sol` 20% 破防点穴收束）× 前端独立 UI 树（Antigravity × `Gemini 4 Neon` 或通用高阶模型 + 内置 `flash` 子代理）」**，先以一轮轻量 **P1-V6 增量对齐**平滑接住双工作树既有资产并封板 `v6.0.0-p1`，再按 `P2 → P3 → P4 → P5 → P6（合并原 P6a/P6b）→ P7` 直达上线！

## 一、四份核心文件与双工作树布局速览

### 1. 你手头的四份文件各司其职（文件名保持不变，内容已全量升级 V6.0）

| 文件路径 | 给谁用 | 作用 |
| --- | --- | --- |
| `docs/handoff/OPERATOR-RUNBOOK.md` | **仅你本人阅读** | 总控台剧本：Phase 0c 同步、P1-V6 增量对齐到 P7 上线的全部 Prompt 与 PowerShell 合流命令 |
| `docs/handoff/DS41FLASH-EXECUTION-SPEC.md` | **发给 DSH（`ds4.1flash`）** | 第一棒主力契约：微任务初建、80–120 条堆量测试、V6 十二铁律自检、`pnpm verify` + `pnpm build` 双绿与 `relay-flash-to-sol.md` |
| `docs/handoff/SOL62-EXECUTION-SPEC.md` | **发给 DSH（`GPT-6.2 Sol`）** | 第二棒精悍收束契约：定向精读高危索引、10–20 条破防红队、高危点穴修补、双门禁与 `state-core.md` 封板 |
| `docs/handoff/CARBON-EXECUTION-SPEC.md` | **发给 Antigravity（`Gemini 4 Neon` / 高阶模型）** | V6 前端总契约：三层白名单策展治理、四案素纸与 5 色区、`arictia` 原语、`powlshaw-frontend` 技能联动、Tier-B `flash` 分流与四视口验收 |

### 2. 本地磁盘三目录布局（保持现有双工作树零改动）

| 本地绝对路径 | Git 分支 | 绑定的软件与模型 | 你的操作准则 |
| --- | --- | --- | --- |
| `e:\Tzimtzum\powlshaw` | `main` | **主仓合并与契约冻结枢纽** | 保持干净，只在这里提交冻结契约、执行 `git merge` 与打 `v6.0.0-*` Tag |
| `e:\Tzimtzum\powlshaw-core` | `feat/core` | **DSH 桌面端（`ds4.1flash` 第一棒 → `GPT-6.2 Sol` 第二棒交替）** | DSH 永远只打开此目录；切第二棒务必 New Session |
| `e:\Tzimtzum\powlshaw-ui` | `feat/ui` | **Antigravity × `Gemini 4 Neon`（高阶模型）** | Antigravity 永远只打开此目录；每进入下一阶段开新对话 |

## 二、开工前软件配置速查

### 2.1 DSH 桌面端（`e:\Tzimtzum\powlshaw-core`）

1. **第一棒（主力初建）**：模型选 **`ds4.1flash`**，允许读写工作区与终端循环跑 `pnpm test`、`pnpm typecheck`、`pnpm verify`、`pnpm build` 与 `git commit`。
2. **第二棒（破防收束）**：**务必先点 New Session 新建干净会话**，再切 **`GPT-6.2 Sol`（High；P2 沙盒 / P4 盲审与自由署名 / P5 防剧透可开 xHigh）**。
3. **必开 Skills**：`ff-develop`、`ff-debug`、`ff-perf`、`ff-review`、`ff-update`、`ff66ccff`。

### 2.2 Google Antigravity（`e:\Tzimtzum\powlshaw-ui`）

1. **模型档位**：顶部选 **`Gemini 4 Neon (High/XHigh)`**（或当前高阶模型；Tier-B 机械表单由主脑派发内置 `flash` 子代理）。
2. **必开技能/插件**：`powlshaw-frontend`、`modern-web-guidance-plugin`、`refactoring-ui`、`agentic-bundle-web-app`、`context7`、`chrome-devtools-plugin`、`antigravity-sidecar-studio`、`agy-dart`。
3. **换新对话原则**：每进入下一阶段新建干净会话（`+ New Conversation`）。

---

## 三、Phase 0c 同步 & P1-V6 增量对齐 → P7 全流程实操剧本

### 第 0 步：Phase 0c 契约封板并同步至双工作树（PowerShell）

确认 `e:\Tzimtzum\powlshaw` 上本轮 Phase 0c 改动审阅无误且 `pnpm verify` & `pnpm build` 全绿后执行：

```powershell
# 1. 在主仓提交 Phase 0c V6 冻结契约并打 Tag
Set-Location "e:\Tzimtzum\powlshaw"
git add -A
git commit -m "feat(phase0c): freeze V6.0 contracts, site-copy, CSP scripts, AGENTS and handoff runbooks"
git tag v6.0.0-phase0c

# 2. 后端工作树变基同步（预期零冲突或极少测试文件冲突）
Set-Location "e:\Tzimtzum\powlshaw-core"
git rebase main

# 3. 前端工作树变基同步
# 注意：若 site-copy.ts / layout.tsx / (editorial)/layout.tsx / (book)/layout.tsx / (prologue)/page.tsx 报冲突，
# site-copy.ts 一律取 main 的 V6 新版（git checkout --ours apps/web/src/config/site-copy.ts），其余壳层在 P1-UI 增量升级步统一按 V6 重写。
Set-Location "e:\Tzimtzum\powlshaw-ui"
git rebase main
```

---

### 阶段 P1-V6 增量对齐与封板（双窗口并行：`powlshaw-core` 增量补齐+Sol 封板 ∥ `powlshaw-ui` 增量切 V6）

> **推进方式**：双工作树 rebase `main` 后，**P1-Flash (V6 增量)** 与 **P1-UI (V6 增量)** 互不依赖，立刻同时发送！P1-Flash 完成后切 **P1-Sol** 复审关闭历史返修单并封板，双端绿灯后合流打 `v6.0.0-p1`。

#### P1-Flash（V6 增量对齐）：DSH（`e:\Tzimtzum\powlshaw-core`）切 `ds4.1flash` 新会话

- **`@` 挂载**：`@AGENTS.md`、`@docs/handoff/DS41FLASH-EXECUTION-SPEC.md`、`@docs/superpowers/specs/v6/01-platform.md`、`@docs/superpowers/specs/v6/00-master.md`
- **复制粘贴 Prompt**：

```text
当前位于 powlshaw-core（feat/core），已完成 git rebase main 同步 Phase 0c V6.0 契约。此前 V5.10.1 P1 底座与返修已落盘（350 条测试）。请启用 ff-develop，严格按 @docs/handoff/DS41FLASH-EXECUTION-SPEC.md 的 §0、§2 V6 十二铁律与【P1】V6 增量对齐清单执行：
1. 在 packages/db 补写迁移 0003_v6_delta.sql 并同步 Drizzle Schema：works 增 motif_tag；event_tracks.track_variant 兼容 'literary'；reviews 改 judge_id 可空、增 judge_display_name 与 reviewer_user_id、更新部分唯一索引 uniq_reviews_submission_judge（补 AND judge_id IS NOT NULL）并新增部分唯一索引 uniq_reviews_submission_vote；salon_posts 增 channel / referenced_work_ids_json、改 prefix_tag 可空及 idx_salon_posts_channel_act；bulletins 增 detail_markdown / detail_html；保持 50 表完整（8 张 D73 表休眠零读写）。
2. 更新 src/proxy.ts 与 src/server/proxy/gate.ts：移除 /_lore-teaser 与 lore.mode 逻辑；补齐 V6 静态 308 跳转（/archive→/search、/archive/print→/bindery/print、/events/:slug/reviews→/reviews/:slug、/lore 与 /lore/:path*→/lab）；确保 /lab/* 返 404；删除 /api/media/lore/** 及 media/search-literal/seed-local 中的 lore 活跃分支；新增 GET /api/media/prologue/audio；确认 backup-sovereign.ts 严格剥离 reviews.reviewer_user_id。
3. 同步更新 Flash P1 测试网，新增 V6 增量列、uniq_reviews_submission_vote、V6 308 跳转、D73 休眠护栏与 reviewer_user_id 脱敏测试；逐一核验 pnpm verify（Windows 零清理警告）与 pnpm build 100% 全绿后提交，覆写 docs/handoff/relay-flash-to-sol.md（严禁修改 state-core.md 或 tests/sol-redteam/**）。
```

#### P1-UI（V6 增量升级，同步并行）：Antigravity（`e:\Tzimtzum\powlshaw-ui`）用 `Gemini 4 Neon` 新会话

- **`@` 挂载**：`@AGENTS.md`、`@docs/handoff/CARBON-EXECUTION-SPEC.md`、`@docs/superpowers/specs/v6/02-design-system.md`、`@docs/superpowers/specs/v6/00-master.md`
- **复制粘贴 Prompt**：

```text
/goal 当前位于 powlshaw-ui（feat/ui），已完成 git rebase main 同步 V6.0 Phase 0c 契约与 site-copy.ts。此前 P1 已构建的字体 WOFF2/PS-CJK-Punct、17 枚铜版题饰 SVG 与 CREDITS.md、brand-mark.svg 与 Favicon 全部保留复用。请先激活 powlshaw-frontend、modern-web-guidance、refactoring-ui 与 tailwind-patterns 技能，按 @docs/handoff/CARBON-EXECUTION-SPEC.md 的【P1】V6 增量升级指令执行：
1. 重构 src/styles/tokens.css（四案可切换素纸 washi/porcelain/dawn/gallery × 夜间温润墨砚 + 3 分区 4% 印色含夜间三阶窑红 #F09F95/#CC6258/#9E3E37 + @theme inline 显式锁定 640/1024/1280 断点清除 768px + --measure-book: min(100%, clamp(32em,40em,720px)) + "Noto Serif SC" 首位衬线栈）并新增 src/config/zone-tokens.ts（5 色区白名单）。
2. 升级 scripts/verify-tokens-contrast.mjs：用 culori 验算 4 素纸 × 昼夜 × 3 印色及全部半透明状态令牌 alpha 合成后的对比度，并扫描源码拦截 color-mix(in oklch)、font-weight: 800、裸引 lucide-react、768px 孤立断点、/\b(?:max-)?md:/ 失效断点前缀、彩色 Emoji 图标，以及夜间 #9E3E37 误用于交互边框/激活态样式声明（D75）。
3. 升级共享原语与壳层：移除 FactionGlyph、TrackGlyph 兼容 'literary'；保留并按 V6 Layer 0 精修门廊 GateFrameButton（1px 错位双框 + ❖ 旋转 45°），实装 ArictiaButton、12 芒星日/弦月 DayNightPaperPopover、覆写 1.35px 方头尖角的 <Icon />、EmptyState、CycleWheel 与 EditionStrip 原语；将 (editorial) 升级为 58px 单层轻透顶栏 + <1024px 纯白纸面抽屉；(book) 仅服务 /works/* 与共读章节并实装 sticky+transform 上收与 --shell-visible-h。
4. 更新定调样张页并执行「三大高危前端组件样张先行（Prototype-First，D75）」：除基础令牌与原语外，提前隔离打样并验收 CycleWheel⇄EditionStrip（含 >=1024px 封面 10 条件 <ViewTransition> 试测，两端禁嵌挂起 <Suspense>、设 width: fit-content 且结束路由焦点）、SilkLayer 纯文档流 <svg>（一次性缓存相对 offsetTop/Left + ResizeObserver 120ms 防抖，零 <canvas> 防 Safari 16.77MP 白屏且零滚动回流）及空房间 Canvas 2D 竖排 CJK 标点导出（调 layoutVerticalCjkText）；派发内置 browser 子代理完成 390×844 / 1024×768 / 1280×800([A+ 21px]) / 1440×900 四视口 × 4 素纸昼夜截屏与零溢出/CLS <= 0.01 断言，跑通 verify-tokens-contrast.mjs + pnpm verify + pnpm build 后提交并更新 docs/handoff/state-ui.md。
```

#### P1-Sol（复审关闭历史返修单 + V6 破防封板）：等 P1-Flash 绿灯后，在 DSH（`powlshaw-core`）新建会话切 `GPT-6.2 Sol`

- **`@` 挂载**：`@AGENTS.md`、`@docs/handoff/SOL62-EXECUTION-SPEC.md`、`@docs/handoff/relay-flash-to-sol.md`、`@docs/superpowers/specs/v6/01-platform.md`
- **复制粘贴 Prompt**：

```text
当前位于 powlshaw-core（feat/core），第一棒 ds4.1flash 已完成历史 P1 返修项与 V6 增量对齐。请启用 ff-review 与 ff-update，按 @docs/handoff/SOL62-EXECUTION-SPEC.md 的 §0 与【P1】靶点收束封板：
1. 读 @docs/handoff/relay-flash-to-sol.md 与 git diff --stat main...HEAD，定向精读 0003_v6_delta.sql、proxy.ts/gate.ts、search-literal.ts、uploads 写授权与租约、r2-storage.ts 私有缓存与 backup-sovereign/bundle.ts。
2. 更新/追加 tests/sol-redteam/p1.redteam.test.ts（移除已延后的 /_lore-teaser 断言，新增 V6 308 跳转、/lab/lore 404、/api/media/lore 404、uniq_reviews_submission_vote 约束、backup-sovereign 零 reviewer_user_id 泄露、上传越权拦截与真密文空库还原断言）并独立 commit 锁死 <SOL_REDTEAM_SHA>。
3. 核验历史 sol-rework-ticket.md 全部 6 项关闭且红队零篡改，依次跑通 pnpm verify 与 pnpm build 100% 全绿，删除 sol-rework-ticket.md，提交封板并更新 docs/handoff/state-core.md 供前端联调。
```

#### P1 合流与双树共享库初始化（等 P1-Sol 与 P1-UI 都绿灯且你验收完 V6 样张后，在 PowerShell 执行）

```powershell
# 1. 合入后端 P1 V6 底座
Set-Location "e:\Tzimtzum\powlshaw"
git merge --no-ff feat/core -m "feat(core): complete V6.0 P1 50-table schema, proxy gate, R2 state machine and encrypted backup"

# 2. UI 树变基同步并跑联合双门禁
Set-Location "e:\Tzimtzum\powlshaw-ui"
git rebase main
pnpm verify; if ($LASTEXITCODE -ne 0) { throw "verify failed" }
pnpm build; if ($LASTEXITCODE -ne 0) { throw "build failed" }

# 3. 合入 UI V6 设计系统并打 v6.0.0-p1 标签，同步回 powlshaw-core
Set-Location "e:\Tzimtzum\powlshaw"
git merge --no-ff feat/ui -m "feat(ui): complete V6.0 P1 4-paper tokens, 5-zone registry, GateFrameButton/ArictiaButton and 58px shell"
git tag v6.0.0-p1

Set-Location "e:\Tzimtzum\powlshaw-core"
git rebase main

# 4. 一次性建立本地 SQLite 与模拟 R2 双工作树共享 Junction 联接
New-Item -ItemType Directory -Force -Path "e:\Tzimtzum\powlshaw\.shared-local-data", "e:\Tzimtzum\powlshaw\.shared-local-storage" | Out-Null
foreach ($wt in @("e:\Tzimtzum\powlshaw-core", "e:\Tzimtzum\powlshaw-ui")) {
  if (Test-Path "$wt\.local-data") { Remove-Item "$wt\.local-data" -Recurse -Force }
  if (Test-Path "$wt\.local-storage") { Remove-Item "$wt\.local-storage" -Recurse -Force }
  New-Item -ItemType Junction -Path "$wt\.local-data" -Target "e:\Tzimtzum\powlshaw\.shared-local-data" | Out-Null
  New-Item -ItemType Junction -Path "$wt\.local-storage" -Target "e:\Tzimtzum\powlshaw\.shared-local-storage" | Out-Null
}

# 5. 生成本地开发种子库（确切命令以 state-core.md 汇报为准）
Set-Location "e:\Tzimtzum\powlshaw-core"
node scripts/ts-run.mjs apps/web/scripts/seed-local.ts
```

---

### 阶段 P2 → P6 统一五步黄金节拍

从 **P2 到 P6**，每阶段固定走 5 拍：
1. **第一棒（DSH · `ds4.1flash` 新会话）**：全量初建 + 80–120 条堆量测试 + 二轮自检 + `pnpm verify` & `pnpm build` → 写 `relay-flash-to-sol.md`。
2. **第二棒（DSH · `GPT-6.2 Sol` 新会话）**：定向精读 → 10–20 条破防红队 → 点穴收束与双门禁终审 → 更新 `state-core.md`。
3. **中场合流（PowerShell 10 秒）**：`feat/core` 合入 `main`，`powlshaw-ui` 执行 `git rebase main`。
4. **第三棒（Antigravity · `Gemini 4 Neon` 新会话）**：直连真后端与本地共享真库画 UI + 四视口浏览器验收 + 双门禁。
5. **阶段封板（PowerShell 10 秒）**：`feat/ui` 合入 `main` 打 `v6.0.0-pX` Tag，`powlshaw-core` 执行 `git rebase main`。

---

### 阶段 P2：身份与 13 平面隔离、个人主页、上传工作台（4 套皮肤分组）与文末四向回链

#### 第 1 步（P2-Flash）：DSH（`powlshaw-core`）切 `ds4.1flash` 新会话
- **`@` 挂载**：`@AGENTS.md`、`@docs/handoff/DS41FLASH-EXECUTION-SPEC.md`、`@docs/superpowers/specs/v6/03-identity-authors.md`、`@docs/superpowers/specs/v6/04-works-studio.md`
- **Prompt**：
```text
当前位于 powlshaw-core（feat/core），请启用 ff-develop，严格按 @docs/handoff/DS41FLASH-EXECUTION-SPEC.md 的 §0、§2 V6 十二铁律与【P2】微任务详单执行：
1. 拆解 tasks-flash-p2.md 逐模块实现并即时跑绿：03 身份鉴权（scrypt、原子邀请码、15m 重置口令、双层 auth_rate_limits、action_rate_limits、封禁/退社软注销双清 Cookie、strictly_isolated 13 平面隔离、author-ownership 接口、历史认领与个人主页查询〔严滤 reviews.judge_id IS NOT NULL 不聚合自由署名评议〕）；04 PostCSS ws- 沙盒与 HTML 消毒器、.docx 导入、works.motif_tag 与 typography_config_json.shareCustomCssSource（默认 false）、work_chapters/work_revisions/work_drafts 乐观锁发布、15m 撤稿与 D22 0 秒全链路收拢（对齐 V6 cacheTag）、文末四向互文回链查询（严滤 guest 不可见的 members_only 讨论帖）、D75 增补（GET /api/works/[slug]/preview 脱敏单层预览、toPublicCustomCssSource 仅向作者显式勾选 shareCustomCssSource 且已揭面公开稿开放只读源码、盲审期卷内邻篇严格按 SHA256 确定性乱序）、work_marks 与单层 comments，更新 seed-local.ts。
2. 构建 ≥ 100 条用例的堆量测试网（含 ≥ 80 条 workskin 向量、自由署名不挂主页、四向回链防泄露、并发邀请码、409 乐观锁、15m 撤稿与 D22 级联测试）。
3. 跑通 pnpm verify 与 pnpm build 100% 全绿并完成十二铁律二轮自检，提交并覆写 docs/handoff/relay-flash-to-sol.md（严禁更新 state-core.md）。
```

#### 第 2 步（P2-Sol）：DSH（`powlshaw-core`）新建会话切 `GPT-6.2 Sol`
- **`@` 挂载**：`@AGENTS.md`、`@docs/handoff/SOL62-EXECUTION-SPEC.md`、`@docs/handoff/relay-flash-to-sol.md`、`@docs/superpowers/specs/v6/03-identity-authors.md`、`@docs/superpowers/specs/v6/04-works-studio.md`
- **Prompt**：
```text
请启用 ff-review 与 ff-update，按 @docs/handoff/SOL62-EXECUTION-SPEC.md 的 §0 与【P2】靶点收束第一棒产出：
1. 读 @docs/handoff/relay-flash-to-sol.md，定向精读 workskin-sandbox.ts、html-sanitizer.ts、auth_rate_limits、strictly_isolated 序列化出口、四向回链可见性过滤、D22 收拢与乐观锁事务。
2. 先在 tests/sol-redteam/p2.redteam.test.ts 独立编写 12–16 条破防红队断言（CSS 注释拆分/大小写绕过/:has()/外部 url()/!important 覆盖 /heimu/Tailwind 类逃逸、13 平面渗透、自由署名评议不进主页、四向回链对 guest 零 members_only 讨论帖泄露、D75 盲审稿及未勾选 shareCustomCssSource 作品 rawCustomCssSource 恒 null / 邻篇零时间侧信道 / /api/works/[slug]/preview 脱敏与拒 ULID、跨 IP 撞库不锁管理员、20 并发抢注、409 乐观锁、16m 拒撤与 D22 收拢）并独立 commit 锁死。
3. 核心缺陷点穴修补（大面积机械问题写 sol-rework-ticket.md 退回 Flash），核验红队零篡改、pnpm verify + pnpm build 全绿与 ff-review 后提交封板并更新 docs/handoff/state-core.md。
```

#### 第 3 步（P2 中场合流 · PowerShell）
```powershell
Set-Location "e:\Tzimtzum\powlshaw"; git merge --no-ff feat/core -m "feat(core): complete V6.0 P2 identity isolation, ws- sandbox, motif_tag and backlinks"
Set-Location "e:\Tzimtzum\powlshaw-ui"; git rebase main
```

#### 第 4 步（P2-UI）：Antigravity（`powlshaw-ui`）新会话
- **`@` 挂载**：`@AGENTS.md`、`@docs/handoff/CARBON-EXECUTION-SPEC.md`、`@docs/handoff/state-core.md`、`@docs/superpowers/specs/v6/03-identity-authors.md`、`@docs/superpowers/specs/v6/04-works-studio.md`
- **Prompt**：
```text
/goal 请先读 @docs/handoff/state-core.md，激活 powlshaw-frontend、modern-web-guidance、refactoring-ui 与 ui-states 技能，按 @docs/handoff/CARBON-EXECUTION-SPEC.md 的【P2】章节执行：
1. Tier-B 派发 flash 子代理拼装 /login、/register、/reset-password、/desk 作品列表与认领表单、/desk/admin 邀请码与认领审批台、文末单层评论表单。
2. Tier-A 主脑精雕：/desk/editor* 子布局（隐藏外刊 58px 全局顶栏）与 Tiptap 编辑器（6 斜杠块、motif_tag 风物轻签、双层自动保存、朱砂 <del> 删除线 + 青瓷 <ins> 底划线形色双编码快照 Diff、表层 4 套直觉推荐皮肤分组直达 8+2 底层预设、自由 CSS 告警与 shareCustomCssSource 显式开关）；单篇阅读页 app/(book)/works/[slug]*（8+2 预设、pdf_spread 禁脚本沙盒、标准纸本逃生阀、仅勾选 shareCustomCssSource 的已揭面公开稿渲染只读 [查看装帧源码] 抽屉并提取首段装帧手记、文末四向静默互文回链 + 卷内前后邻篇/✜ 随机串门）；个人主页 app/(editorial)/authors/[slug]（五签、28×28px 柔和纸墨/微朱砂点格子且透明热区 >= 44px 并复用 short_memo/tags_json 轻卡随手记、12×12 单色 SVG 锁符私密抽屉、max-w-[560px] 信笺提问箱、空态藏筛选条）。
3. 派发内置 browser 子代理验收高危 z-index 装帧不遮挡眉栏、未登录个人主页零私有请求及 390/1024/1280/1440 零溢出与 CLS <= 0.01，跑通 pnpm verify 与 pnpm build 后提交并更新 docs/handoff/state-ui.md。
```

#### 第 5 步（P2 阶段封板 · PowerShell）
```powershell
Set-Location "e:\Tzimtzum\powlshaw"; git merge --no-ff feat/ui -m "feat(ui): complete V6.0 P2 author profile, 4-skin-group studio and 4-way backlinks"; git tag v6.0.0-p2
Set-Location "e:\Tzimtzum\powlshaw-core"; git rebase main
```

---

### 阶段 P3：816 份历史作品真迁移 × 门廊、季刊首页、空房间（明信片/分享）与 `/search`

#### 第 1 步（P3-Flash）：DSH（`powlshaw-core`）切 `ds4.1flash` 新会话
- **`@` 挂载**：`@AGENTS.md`、`@docs/handoff/DS41FLASH-EXECUTION-SPEC.md`、`@docs/superpowers/specs/v6/10-legacy-migration.md`、`@docs/superpowers/specs/v6/09-home-archive-discovery.md`
- **Prompt**：
```text
当前位于 powlshaw-core（feat/core），请启用 ff-develop 与 ff-perf，严格按 @docs/handoff/DS41FLASH-EXECUTION-SPEC.md 的【P3】微任务详单执行：
1. 拆解 tasks-flash-p3.md，开发 tools/legacy-migration 三阶段离线管线与 import-bundle.ts --phase=works（100% 只读扫描 E:\Tzimtzum\通向无地\破晓相关，跳过第 9 届词频表与 D73 规则/地图表、node-unrar-js GB18030 解包第 4 届 .rar、OOXML 文本框/公式/脚注、外文段 lang、PII 高低危零残留、第 10 届兼容 'literary'、motif_tag=''、网站残骸.xml 重定向与拍平旧评及独存公告入 salon_posts(channel='threads')、literary-clock.json 确定性 workId），并在本地连跑两轮直至 verify-migration.ts 全绿且高危 PII === 0。
2. 实现门廊（I-04 无 Math.random 与总篇数）、首页（含 detail_html 手风琴与 motif_tag）、空房间纯文字候选池（published+revealed）、/search 高级筛选（吸收原 /archive AO3 过滤 + motifTag + exclude_author NOT EXISTS 防隐名差值）、GET /api/search（6 公开组 + 1 私有气泡组，无 lore）、GET /api/literary-clock、GET /api/og（宣白月晕 #F9F8F5 + 冷僻字兜底 + 私有素笺）、RSS、Sitemap、文案/音轨/公告 Actions，以及 anthology-normalizer.ts 合订本归一化取稿接口。
3. 构建 ≥ 85 条堆量测试网，跑通 pnpm verify、pnpm build 与 verify-migration.ts 全绿，完成自检后提交并覆写 docs/handoff/relay-flash-to-sol.md。
```

#### 第 2 步（P3-Sol）：DSH（`powlshaw-core`）新建会话切 `GPT-6.2 Sol`
- **`@` 挂载**：`@AGENTS.md`、`@docs/handoff/SOL62-EXECUTION-SPEC.md`、`@docs/handoff/relay-flash-to-sol.md`、`@docs/superpowers/specs/v6/09-home-archive-discovery.md`
- **Prompt**：
```text
请启用 ff-review 与 ff-update，按 @docs/handoff/SOL62-EXECUTION-SPEC.md 的【P3】靶点收束第一棒产出：
1. 读 @docs/handoff/relay-flash-to-sol.md，核验 verify-migration 报告、PII 零残留与 8 张 D73 休眠表 0 行；定向精读 exclude_author SQL、/wander 候选池、/api/search、/api/og、anthology-normalizer.ts、RSS 与 sitemap。
2. 先在 tests/sol-redteam/p3.redteam.test.ts 编写 10–14 条破防红队断言（exclude_author 隐名差值侧信道、/api/search 6+1 越权/剧透/无 lore、/wander 零未揭面泄露、/api/og 私有素笺零泄露与生僻字无缺字、合订本拒非公开稿、RSS/Sitemap 零私有泄露）并独立 commit 锁死。
3. 点穴修补高危漏洞，确认 pnpm verify 与 pnpm build 全绿及 ff-review 后提交封板并更新 docs/handoff/state-core.md。
```

#### 第 3 步（P3 中场合流 · PowerShell）
```powershell
Set-Location "e:\Tzimtzum\powlshaw"; git merge --no-ff feat/core -m "feat(core): complete V6.0 P3 legacy works migration, search, wander pool, OG and anthology backend"
Set-Location "e:\Tzimtzum\powlshaw-ui"; git rebase main
```

#### 第 4 步（P3-UI）：Antigravity（`powlshaw-ui`）新会话
- **`@` 挂载**：`@AGENTS.md`、`@docs/handoff/CARBON-EXECUTION-SPEC.md`、`@docs/handoff/state-core.md`、`@docs/superpowers/specs/v6/09-home-archive-discovery.md`
- **Prompt**：
```text
/goal 本地数据库已导入十年破晓真实历史作品与活动骨架（详见 @docs/handoff/state-core.md）。请激活 powlshaw-frontend、modern-web-guidance、refactoring-ui 与 ui-states 技能，按 @docs/handoff/CARBON-EXECUTION-SPEC.md 的【P3】章节执行：
1. Tier-B 派发 flash 子代理拼装 /desk/admin/copy（全站文案覆写、12 句短句库、门廊音轨管理台）与 /desk/admin/bulletins（公告手风琴与《破晓旧制》编辑台）。
2. Tier-A 主脑精雕：门廊 /（四案素纸零跳变、EST. 2017、12 句「哦，对了，……」双墨阶 SSR pool[0]+PROLOGUE_EPIGRAPH_INIT_SCRIPT 零空白替换与 240ms 淡入切句、GateFrameButton 双门〔1px 错位双框收拢 + ❖ 旋转 45° 变色〕与飞鸟归位 <ViewTransition>、角落羽毛隐藏音轨《白鸟过河滩》默认音量 0.25–0.3 与 800ms 渐入淡出）；季刊首页 /home（黄金开本 + H-02 槽 + 桌面 >=1024px 条件 10 <ViewTransition>〔禁嵌挂起 Suspense 且设 fit-content 与焦点路由〕、纯净留白无标签文学时钟、近期新作 motif_tag、历年破晓、手风琴公告、S-03 奥付）；空房间 /wander（素铅银灰 4:3 纯文字白立方、满 24 块即时提示、抽取池过滤〔全站/作品/评议〕、四轴正交调节条/窄屏底抽屉 + 桌面选中块边角拖拽直接旋转微柄、房内零出处/底部放置匣跳原文、+ 落字、桌面空白拖拽框选多移与键盘微移、await document.fonts.ready + layoutVerticalCjkText 竖排逐字 PNG 明信片导出 + serializeEmptyRoomJsonCanvas .canvas 导出 + <=2000 字符 #room= 引用式分享复原）；全站检索 /search（吸收 /archive AO3 筛选 + 建书篮）与按平台显示 ⌘K/Ctrl K 检索弹窗；/about 与异常页。
3. 驱动内置 browser 子代理对真实历史稿件验证四视口（390/1024/1280/1440）零溢出、CLS <= 0.01、PNG 导出与 #room= 往返复原，跑通 pnpm verify 与 pnpm build 后提交并更新 docs/handoff/state-ui.md。
```

#### 第 5 步（P3 阶段封板 · PowerShell）
```powershell
Set-Location "e:\Tzimtzum\powlshaw"; git merge --no-ff feat/ui -m "feat(ui): complete V6.0 P3 prologue, quarterly home, empty room postcard/share and unified search"; git tag v6.0.0-p3
Set-Location "e:\Tzimtzum\powlshaw-core"; git rebase main
```

---

### 阶段 P4：正赛/活动循环转轮、独立评议 `/reviews`（自由署名 + 悬链红丝）、双轨 `.xlsx` 与提问箱

#### 第 1 步（P4-Flash）：DSH（`powlshaw-core`）切 `ds4.1flash` 新会话
- **`@` 挂载**：`@AGENTS.md`、`@docs/handoff/DS41FLASH-EXECUTION-SPEC.md`、`@docs/superpowers/specs/v6/05-events.md`、`@docs/superpowers/specs/v6/06-reviews-askbox.md`、`@docs/superpowers/specs/v6/10-legacy-migration.md`
- **Prompt**：
```text
当前位于 powlshaw-core（feat/core），请启用 ff-develop，严格按 @docs/handoff/DS41FLASH-EXECUTION-SPEC.md 的【P4】微任务详单执行：
1. 拆解 tasks-flash-p4.md 逐模块实现：05 赛事状态机（UTC 毫秒守卫、GET /api/internal/cron/events-tick、盲审 5 类侧信道与参赛 admin/curator 利益冲突锁、揭面事务 + after() FTS5 回写、D73 放行可选 talkSummaryThreadId 并拒绝一切延后实验维度、第 10 届 'literary' 赛道与 CycleWheel 连续卷宗查询）；06 独立 /reviews 总览与单场双模态查询、自由署名写评（judge_display_name + 静默 reviewer_user_id 零对外泄露 + uniq_reviews_submission_vote 防换名刷票 + 防自投不掉马 + >=240 字/前 25% 重评 + 60–85 摘句 + 截稿前防从众状态）、review_seconds、单层 postscripts、跨篇引述重定位与双轨 xlsx-bridge.ts；和纸提问箱（I-06 实时 NOT EXISTS）；并将 50 份历史评议 .xlsx（4,697 条）与第 3 届 .txt 通过 --phase=reviews 迁移入本地库跑通两轮幂等。
2. 构建 ≥ 95 条堆量测试网，跑通 pnpm verify 与 pnpm build 全绿并完成十二铁律自检，提交并覆写 docs/handoff/relay-flash-to-sol.md。
```

#### 第 2 步（P4-Sol）：DSH（`powlshaw-core`）新建会话切 `GPT-6.2 Sol`
- **`@` 挂载**：`@AGENTS.md`、`@docs/handoff/SOL62-EXECUTION-SPEC.md`、`@docs/handoff/relay-flash-to-sol.md`、`@docs/superpowers/specs/v6/05-events.md`、`@docs/superpowers/specs/v6/06-reviews-askbox.md`
- **Prompt**：
```text
请启用 ff-review 与 ff-update，按 @docs/handoff/SOL62-EXECUTION-SPEC.md 的【P4】靶点收束第一棒产出：
1. 读 @docs/handoff/relay-flash-to-sol.md，定向精读盲审/利益冲突锁、D73 能力拦截、events-tick、自由署名写评与 DTO 出口、xlsx-bridge.ts 与 askbox_mutes 过滤。
2. 先在 tests/sol-redteam/p4.redteam.test.ts 编写 14–18 条破防红队断言（盲审零侧信道与参赛 admin 强访 submitted_sealed 返 403、提交延后实验维度返 400、自由署名全链路零 reviewer_user_id 泄露与换名重复投票拦截、自投隔离马甲拦截不掉马、ExcelJS 含 --- 与公式注入三轮往返零累加且 _ps_meta 零 user_id/reviewer_user_id、合写单方 Shadowban 与第 4 条 429）并独立 commit 锁死。
3. 点穴修补高危漏洞，确认 pnpm verify 与 pnpm build 全绿及 ff-review 后提交封板并更新 docs/handoff/state-core.md。
```

#### 第 3 步（P4 中场合流 · PowerShell）
```powershell
Set-Location "e:\Tzimtzum\powlshaw"; git merge --no-ff feat/core -m "feat(core): complete V6.0 P4 events, independent free-alias reviews, ExcelJS bridge, askbox and 4697 legacy reviews"
Set-Location "e:\Tzimtzum\powlshaw-ui"; git rebase main
```

#### 第 4 步（P4-UI）：Antigravity（`powlshaw-ui`）新会话
- **`@` 挂载**：`@AGENTS.md`、`@docs/handoff/CARBON-EXECUTION-SPEC.md`、`@docs/handoff/state-core.md`、`@docs/superpowers/specs/v6/05-events.md`、`@docs/superpowers/specs/v6/06-reviews-askbox.md`
- **Prompt**：
```text
/goal 请先读 @docs/handoff/state-core.md，激活 powlshaw-frontend、modern-web-guidance、refactoring-ui 与 ui-states 技能，按 @docs/handoff/CARBON-EXECUTION-SPEC.md 的【P4】章节执行：
1. Tier-B 派发 flash 子代理拼装 /desk/curator 常规活动编务台（仅显隐、线下关键词与可选创作谈纪要帖 talkSummaryThreadId，零实验维度）、入围人工确认汇总台、编务 .xlsx 导入 Diff 预览弹窗与提问箱作者管理抽屉。
2. Tier-A 主脑精雕：正赛 /powlshaw* 与活动 /events*（>=1024px 左轴吸顶竖排 7 阶循环转轮 CycleWheel + 首尾虚线接缝标 + 键盘 ↑/↓、<1024px 独立横向 EditionStrip + 右侧纯白书页连续连卷无轮次 Tab + 兼容 'literary' 赛道 + 卷尾可选创作谈纪要入口）；独立评议 /reviews 总览页与 /reviews/[eventSlug]（静态壳 + 等高 <Suspense> SSR、桌面默认 2D 悬链红丝展卷〔复用 P1 签收的 SilkLayer 纯文档流 <svg> 缓存相对坐标 + 120ms 防抖、夜间激活取 #CC6258、<=36 字可开关同字体短竖、60–85 摘句〕⇄ 窄屏默认无套框书评读本〔顶部高频引述段落提示 + 站内链接桌面单例 @supports 轻悬停预览禁抢焦点〕、登录专属原位宽素笺自由署名写评〔guest DOM 零按钮 + 可折叠非强制评议维度参考〕、截稿前未评折叠同僚防从众、可折叠交叉点阵、CSS Custom Highlight 无 DOM 破坏划词引述、J/K 跳篇、IndexedDB 草稿）；和纸提问箱组件。
3. 基于本地已导入的 4,697 条真实历史评议，驱动内置 browser 子代理验证四视口表现、guest 零写评钮、丝线对齐与 CLS <= 0.01，跑通 pnpm verify 与 pnpm build 后提交并更新 docs/handoff/state-ui.md。
```

#### 第 5 步（P4 阶段封板 · PowerShell）
```powershell
Set-Location "e:\Tzimtzum\powlshaw"; git merge --no-ff feat/ui -m "feat(ui): complete V6.0 P4 CycleWheel volumes, silk-river independent reviews and askbox"; git tag v6.0.0-p4
Set-Location "e:\Tzimtzum\powlshaw-core"; git rebase main
```

---

### 阶段 P5：共读总厅、单栏浮层阅读室（`20px` 圆滴气泡）、防剧透锁与站内信箱

#### 第 1 步（P5-Flash）：DSH（`powlshaw-core`）切 `ds4.1flash` 新会话
- **`@` 挂载**：`@AGENTS.md`、`@docs/handoff/DS41FLASH-EXECUTION-SPEC.md`、`@docs/superpowers/specs/v6/07-reading.md`、`@docs/superpowers/specs/v6/03-identity-authors.md`
- **Prompt**：
```text
当前位于 powlshaw-core（feat/core），请启用 ff-develop 与 ff-perf，严格按 @docs/handoff/DS41FLASH-EXECUTION-SPEC.md 的【P5】微任务详单执行：
1. 拆解 tasks-flash-p5.md 逐模块实现：epub-splitter.ts（fflate 流式拆章、DRM 拦截、#fragment、<img> 固有宽高与 is_bright、重拆章保 chapter id、copyright_basis、taken_down 0 秒下架）；报名与单调离线进度合并（支持向前顺推并集 MAX）、四入口共用 I-08 双分支防剧透 SQL 构造器；margin_bubbles 三目标类型、整章总批哨兵 CHAPTER_NOTE_PARAGRAPH_INDEX=-1（共享防剧透与 taken_down，跳过 W3C 重绑定）与独立回应/表态表、reading_essays 1000 字引文限制；03 私密抽屉、notifications 触发器与个人/隔离马甲通知 RSS；本地导入一本公版测试 EPUB 样书。
2. 构建 ≥ 85 条堆量测试网，跑通 pnpm verify 与 pnpm build 全绿并完成自检，提交并覆写 docs/handoff/relay-flash-to-sol.md。
```

#### 第 2 步（P5-Sol）：DSH（`powlshaw-core`）新建会话切 `GPT-6.2 Sol`
- **`@` 挂载**：`@AGENTS.md`、`@docs/handoff/SOL62-EXECUTION-SPEC.md`、`@docs/handoff/relay-flash-to-sol.md`、`@docs/superpowers/specs/v6/07-reading.md`
- **Prompt**：
```text
请启用 ff-review 与 ff-update，按 @docs/handoff/SOL62-EXECUTION-SPEC.md 的【P5】靶点收束第一棒产出：
1. 读 @docs/handoff/relay-flash-to-sol.md，定向精读 epub-splitter.ts、四入口防剧透 SQL 构造器、进度合并与并发气泡事务。
2. 先在 tests/sol-redteam/p5.redteam.test.ts 编写 12–15 条破防红队断言（DRM 阻断与 <img> 宽高、concluded_members_readonly 下已报名开锁慢读成员 4 入口穿透阻断、taken_down 0 秒阻断、乱序旧进度不倒退、1001 字引文阻断、20 并发气泡零覆盖）并独立 commit 锁死。
3. 点穴修补高危漏洞，确认 pnpm verify 与 pnpm build 全绿及 ff-review 后提交封板并更新 docs/handoff/state-core.md。
```

#### 第 3 步（P5 中场合流 · PowerShell）
```powershell
Set-Location "e:\Tzimtzum\powlshaw"; git merge --no-ff feat/core -m "feat(core): complete V6.0 P5 streaming EPUB splitter, dual-branch spoiler lock, bubbles and inbox"
Set-Location "e:\Tzimtzum\powlshaw-ui"; git rebase main
```

#### 第 4 步（P5-UI）：Antigravity（`powlshaw-ui`）新会话
- **`@` 挂载**：`@AGENTS.md`、`@docs/handoff/CARBON-EXECUTION-SPEC.md`、`@docs/handoff/state-core.md`、`@docs/superpowers/specs/v6/07-reading.md`、`@docs/superpowers/specs/v6/03-identity-authors.md`
- **Prompt**：
```text
/goal 请先读 @docs/handoff/state-core.md，激活 powlshaw-frontend、modern-web-guidance、refactoring-ui 与 ui-states 技能，按 @docs/handoff/CARBON-EXECUTION-SPEC.md 的【P5】章节执行：
1. Tier-B 派发 flash 子代理拼装 /inbox（app/(editorial)，顶栏消息数零红点、RSS 抽屉）、/desk/drawer（app/(editorial)，12×12 单色锁符私密抽屉）、/desk/admin/reading（共读上传与 taken_down 二次确认）。
2. Tier-A 主脑精雕：共读总厅 /reading 与书目主页 /reading/[slug]（当期主推、报名 <dialog>、柔和私有进度矩阵 + 向前顺推带防剧透确认、防剧透折遮书评流）；单栏浮层阅读室 app/(book)/reading/[slug]/[chapter]（废除常驻三栏，默认纯单栏黄金书页 + 左侧覆盖式目录抽屉〔隐藏未读章气泡密度〕+ 右侧覆盖式便笺抽屉/移动底抽屉〔顶部置顶整章总批槽位〕+ 20px 无框半透微红圆滴气泡 + 1px dotted 下划线 + 防抖 selectionchange 划线浮条 + sendBeacon 进度上报）；长篇书评编辑器（侧栏一键插入本人划线 + 1000 字计数校验）。
3. 驱动内置 browser 子代理验证 390px 触控划线、1280px [A+ 21px] 零水平溢出、未登录单篇页零气泡开关，跑通 pnpm verify 与 pnpm build 后提交并更新 docs/handoff/state-ui.md。
```

#### 第 5 步（P5 阶段封板 · PowerShell）
```powershell
Set-Location "e:\Tzimtzum\powlshaw"; git merge --no-ff feat/ui -m "feat(ui): complete V6.0 P5 single-column overlay reading room, red-drop bubbles, inbox and drawer"; git tag v6.0.0-p5
Set-Location "e:\Tzimtzum\powlshaw-core"; git rebase main
```

---

### 阶段 P6：讨论室（纯白青瓷 `NOTES / THREADS`）、实验室静态总厅 `/lab` 与合订本全站挂载

> 原 V5 P6a（五维特活/BP 对决）与世界观共创馆均已随 `D73` 延后，本阶段统一收口讨论室、`/lab` 与合订本工坊。

#### 第 1 步（P6-Flash）：DSH（`powlshaw-core`）切 `ds4.1flash` 新会话
- **`@` 挂载**：`@AGENTS.md`、`@docs/handoff/DS41FLASH-EXECUTION-SPEC.md`、`@docs/superpowers/specs/v6/08-salon-lore.md`、`@docs/superpowers/specs/v6/09-home-archive-discovery.md`
- **Prompt**：
```text
当前位于 powlshaw-core（feat/core），请启用 ff-develop，严格按 @docs/handoff/DS41FLASH-EXECUTION-SPEC.md 的【P6】微任务详单执行：
1. 拆解 tasks-flash-p6.md 逐模块实现：08 讨论室后端（/salon 5+7 门廊、/salon/notes 轻动态与月度刻度聚合、/salon/threads 智能筛选与楼层详情；保存时自动提取正文引用站内作品写入 referenced_work_ids_json 与单篇 source_work_id，驱动 1 篇朱砂微匣、>=3 篇合订本列表与 04 文末四向回链；30m 编辑窗口、物理单层 salon_replies、D22 O(1) 级联降级、未揭面与共读章节严禁发公开流）；核验 /lab 纯静态无 DB 写入与合订本四入口批量导出过滤。
2. 构建 ≥ 80 条堆量测试网（含 8 张 D73 休眠表零写入断言），跑通 pnpm verify 与 pnpm build 全绿并完成自检，提交并覆写 docs/handoff/relay-flash-to-sol.md。
```

#### 第 2 步（P6-Sol）：DSH（`powlshaw-core`）新建会话切 `GPT-6.2 Sol`
- **`@` 挂载**：`@AGENTS.md`、`@docs/handoff/SOL62-EXECUTION-SPEC.md`、`@docs/handoff/relay-flash-to-sol.md`、`@docs/superpowers/specs/v6/08-salon-lore.md`
- **Prompt**：
```text
请启用 ff-review 与 ff-update，按 @docs/handoff/SOL62-EXECUTION-SPEC.md 的【P6】靶点收束第一棒产出：
1. 读 @docs/handoff/relay-flash-to-sol.md，定向精读讨论室引用提取、共读禁公流、D22 级联、合订本可见性过滤与 /lab*/lore* 门禁。
2. 先在 tests/sol-redteam/p6.redteam.test.ts 编写 10–12 条破防红队断言（THREADS 缺标题 400、31m 编辑 403、二级回复 400、共读章节摘句发公开流拦截、源作品 D22 下架同步收拢微匣/书单/回链、合订本拒非公开稿、/lore* 308→/lab 且 /lab/lore 404、8 张休眠表全库 0 写入）并独立 commit 锁死。
3. 点穴修补高危漏洞，确认 pnpm verify 与 pnpm build 全绿及 ff-review 后提交封板并更新 docs/handoff/state-core.md。
```

#### 第 3 步（P6 中场合流 · PowerShell）
```powershell
Set-Location "e:\Tzimtzum\powlshaw"; git merge --no-ff feat/core -m "feat(core): complete V6.0 P6 NOTES/THREADS salon work-reference engine and D73 lab guards"
Set-Location "e:\Tzimtzum\powlshaw-ui"; git rebase main
```

#### 第 4 步（P6-UI）：Antigravity（`powlshaw-ui`）新会话
- **`@` 挂载**：`@AGENTS.md`、`@docs/handoff/CARBON-EXECUTION-SPEC.md`、`@docs/handoff/state-core.md`、`@docs/superpowers/specs/v6/08-salon-lore.md`、`@docs/superpowers/specs/v6/09-home-archive-discovery.md`
- **Prompt**：
```text
/goal 请先读 @docs/handoff/state-core.md，激活 powlshaw-frontend、modern-web-guidance、refactoring-ui 与 ui-states 技能，按 @docs/handoff/CARBON-EXECUTION-SPEC.md 的【P6】章节执行：
1. Tier-B 派发 flash 子代理拼装 /salon/notes 轻动态发帖框、/salon/threads 发帖与 30m 限时编辑表单。
2. Tier-A 主脑精雕：讨论室 /salon 5+7 门廊、/salon/notes 与 /salon/threads/[id]（四案素纸 + 纯白书页零绿底 + 4% 清新青瓷绿，仅大写英文 NOTES/THREADS、1px dashed + ◇ 时间丝 + 行内 @作品名 微卡与已揭面公开原创划线一键转入 NOTES vs 2px solid 实线编目、单篇自动朱砂微匣、文末「本帖提及篇目」索引与 >=3 篇一键转合订本、#01/#02 锚号、划词引用与只看楼主、站内作品链接桌面单例 @supports 轻悬停预览 /api/works/[slug]/preview 禁抢焦点、登录等高 <Suspense> 合并 SSR）；实验室静态总厅 /lab（7 项不可点击编目条目，严禁任何子路由链接）；以及合订本工坊全站四入口联调与纯打印层 /bindery/print（fflate EPUB 3.0 打包〔拉图并发 <= 3 即时释存防移动 Safari OOM〕+ Paged.js A5 横排归一化 + pdf-lib A4 双面骑马钉 (8,1),(2,7),(6,3),(4,5)）。
3. 核验导出 EPUB 合规、8 页测试 PDF 骑马钉页序精确及 /lab 不可点击，驱动内置 browser 子代理完成四视口验收，跑通 pnpm verify 与 pnpm build 后提交并更新 docs/handoff/state-ui.md。
```

#### 第 5 步（P6 阶段封板 · PowerShell）
```powershell
Set-Location "e:\Tzimtzum\powlshaw"; git merge --no-ff feat/ui -m "feat(ui): complete V6.0 P6 NOTES/THREADS salon, static /lab hall and full-site bindery"; git tag v6.0.0-p6
Set-Location "e:\Tzimtzum\powlshaw-core"; git rebase main
```

---

### 阶段 P7：云端真环境切换、四项破坏性终审演练与全站视觉/无障碍收口

配置好真实 **Turso Cloud（`hkg1`/`sin1`）**、**Cloudflare R2 三私有桶**与**成都轻量节点**凭证后：

#### 第 0 步：云端空库首启（一次性）

```powershell
Set-Location "e:\Tzimtzum\powlshaw"
# 1) 只读门禁：迁移是否齐、是否已有在用管理员、是否混入 seed-local 演示数据；有阻塞项即非零退出
node --import ./scripts/ts-run.mjs apps/web/scripts/db-bootstrap.ts
# 2) 首次开通：自动补齐迁移；仅在库中没有任何在用管理员时建号，既有行永不覆盖
$env:POWLSHAW_ADMIN_USERNAME="<首个管理员用户名>"
$env:POWLSHAW_ADMIN_PASSWORD="<至少 12 位，建号后立即清空>"
$env:POWLSHAW_BOOTSTRAP_CONFIRM="1"
node --import ./scripts/ts-run.mjs apps/web/scripts/db-bootstrap.ts --apply
Remove-Item Env:POWLSHAW_ADMIN_PASSWORD
```

门禁报 `demo_rows` 时不要上线：该库混入了 `seed-local` 固定夹具行，应按「空库 → 迁移 → 导入」重建，而不是带着演示数据修补。迁移与建号完成后再进入下面的导入与演练。

1. **P7-Flash（DSH 切 `ds4.1flash` 新会话）**：
```text
当前已配置真实 Preview 云端凭据。请按 @docs/handoff/DS41FLASH-EXECUTION-SPEC.md 的【P7】章节执行：编写 tests/p7-destructive-drills.test.ts 四项破坏性演练测试脚手架，执行两阶段（--phase=works → --phase=reviews）全量 816 份历史档案上云导入与云端五闭环基础冒烟，跑通 pnpm verify 与 pnpm build 后提交并覆写 docs/handoff/relay-flash-to-sol.md。
```
2. **P7-Sol（DSH 新建会话切 `GPT-6.2 Sol`）**：
```text
请按 @docs/handoff/SOL62-EXECUTION-SPEC.md 的【P7】章节读取 @docs/handoff/relay-flash-to-sol.md，主导跑通并核验四项破坏性真环境演练（过期会话/热缓存 0s 下架、25MB/50MB EPUB 强杀 330s 租约与 Fencing Token、全链路盲审与自由署名 reviewer_user_id 零泄露渗透、空库空桶 cas/*.age 全密文解密还原 50 表与媒体 SHA-256 100% 对齐）以及断网续跑 + Turso PITR 回滚 + R2 差量清理，双门禁全绿后提交封板并更新 state-core.md。
```
3. **P7-UI（`powlshaw-ui` `git rebase main` 后在 Antigravity 新会话发送）**：
```text
/goal 请按 @docs/handoff/CARBON-EXECUTION-SPEC.md 的【P7】章节驱动内置 browser 子代理与 Playwright 全量扫描全站全部 16 组路由（390px/1024px/1280px([A+ 21px])/1440px × 4 案素纸 × 昼/夜 × prefers-reduced-motion），逐项清零任何 Layer 0 违例、CLS、溢出或焦点可达性问题，确保 Lighthouse Accessibility >= 95 且 verify-tokens-contrast.mjs + pnpm verify + pnpm build 全绿后提交封板。
```
4. 最后在主仓 `e:\Tzimtzum\powlshaw` 合并双分支并打上正式上线标签 `git tag v6.0.0-rc1`。

## 四、实用应急 Prompt 与常见问题 1 分钟速查

### 4.1 当 6.2 Sol 触发「机械返工退回」输出 `sol-rework-ticket.md` 时

在 DSH（`powlshaw-core`）新建会话切回 **`ds4.1flash`**，挂载 `@docs/handoff/DS41FLASH-EXECUTION-SPEC.md` 与 `@docs/handoff/sol-rework-ticket.md`，粘贴发送：

```text
请按 @docs/handoff/DS41FLASH-EXECUTION-SPEC.md 的 §5 返工协议，逐条执行 @docs/handoff/sol-rework-ticket.md 中的所有修改项：严禁修改 tests/sol-redteam/** 与 tests/fixtures/sol-redteam-*.json，仅修业务代码与 Flash 测试直至 pnpm verify 与 pnpm build 100% 全绿，提交后在 relay-flash-to-sol.md 顶部注明「返工单已全部清零」与最新 Commit SHA。
```
*(Flash 跑绿后，切回 `GPT-6.2 Sol` 对话发一句：`Flash 已按修改单清零并跑绿 pnpm verify 与 pnpm build，请复核最新 commit、删除 sol-rework-ticket.md 并更新 state-core.md 封板。`)*

### 4.2 常见问题速查

1. **问：`ds4.1flash` 在某个复杂模块连续修了 3 轮测试还在原地打转，怎么办？**
   - **答**：在当前 `ds4.1flash` 发：`请暂停修改，立即加载 ff-debug 技能，用最小复现命令打印真实输入输出并列出根因，再做单点修复。` 若 2 轮后仍卡在高危逻辑，先提交已绿部分并把卡点写进 `relay-flash-to-sol.md`，由第二棒 6.2 Sol 收口。
2. **问：前端开发时发现 `packages/contracts/` 少了一个 DTO 字段怎么办？**
   - **答（严禁 `as any`）**：在主仓 `e:\Tzimtzum\powlshaw`（`main`）补齐字段并提交 `chore(contracts): add xxx field`，然后在 `powlshaw-core` 和 `powlshaw-ui` 各自执行 `git rebase main` 即可。
3. **问：为什么 V6 强制每阶段都跑 `pnpm build`？**
   - **答**：吸收 P1 实战教训——Next.js 16.4 `cacheComponents: true` 与旧版 Route Handler `export const dynamic`/`runtime` 段配置互斥，单跑 Vitest 测不出 Turbopack 构建报错与 `phase0-csp.mjs` 脚本哈希拦截，把 `pnpm build` 纳入每棒封板门禁可第一时间清零。
