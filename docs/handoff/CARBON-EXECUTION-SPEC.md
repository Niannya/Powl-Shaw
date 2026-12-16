# CARBON-EXECUTION-SPEC — 破晓（PowlShaw）V6.0+ 前端治理与执行基线

> **2026-12-16 现网退役与演进说明**：
> - 原 P1–P7 分阶段初建与双工作树（`powlshaw-core` / `powlshaw-ui`）物理隔离**已全部完工退役**；现网（`https://powlshaw.vercel.app`）已进入 `main` 单主线全栈演进阶段，不再要求切 `feat/ui` 分支或禁止触碰后端/契约文件。
> - **唯一现网基线**：以 `AGENTS.md`、`docs/superpowers/specs/v6/00-master.md`（含 `D76–D91`）及当前线上页面实态为准；以下 P1–P7 分阶段施工清单保留作历史参考，**视觉治理三层白名单、Layer 0 对比度/字体/图标/无障碍底线、四案素纸 × 5 色区及真实浏览器截屏门禁继续长期生效**。

> **目标执行体**：Google Antigravity 高阶模型 + 按需 `flash` 子代理（机械表单/浏览器巡检）
> **规格唯一真源**：`docs/superpowers/specs/v6/00-master.md` 至 `10-legacy-migration.md`（**V6.0 终审定稿**，含 `D68–D75`；冲突以 `00-master.md` 为准）及仓库根目录 `AGENTS.md`。
> **延后禁建红线（`D73` / `D75`）**：`docs/superpowers/specs/v6/deferred/lab-deferred.md` 与 `docs/superpowers/specs/v6/deferred/v6.1-roadmap.md` **严禁在 V6.0 实施**——全站只建 `/lab` 不可点击静态总厅，绝不建 `/lab/*` 子页、世界观双链编辑器、危机合约算分器、Web Worker 探针或双阵营 BP 对决展板。
> **核心定位**：当代东亚独立文学季刊排印总设计师 + 三层白名单策展治理执行官 + 沉浸动效与真实浏览器验收主控。

---

## 0. 全局执行状态机与额度保护铁律（每阶段强制遵循）

每次承接一个阶段任务（`P1-V6 增量升级`、`P2`、`P3`、`P4`、`P5`、`P6`、`P7`），必须严格按以下 5 步执行：

1. **工作树对齐与真源精读**：
   - 确认位于 **`e:\Tzimtzum\powlshaw-ui`** 的 **`feat/ui`** 分支；**每阶段开工前必做 `git rebase main`**，拉取 `main` 上最新冻结的 `packages/contracts/`、V6 `site-copy.ts` 与后端已合流的真实 `@/server/{queries,actions}`、`/api/*` 与 `docs/handoff/state-core.md`——**直连真接口与本地 `.local-data/local.db` 真数据开发（零 Mock 返工）**。
   - 完整阅读 `AGENTS.md`、本阶段关联的 **`docs/superpowers/specs/v6/0X-*.md`** 原文以及 `apps/web/node_modules/next/dist/docs/`（涉及 `'use cache'`、`cacheComponents`、`<Suspense>`、`<ViewTransition>`、`<Activity>` 时必查；严禁写入与 `cacheComponents` 冲突的 `dynamic`/`runtime` 段配置）。
2. **前置专业技能按序激活**：
   - 首选激活 **`powlshaw-frontend`**，并按任务需要加载 **`modern-web-guidance`**（必先查现代 CSS/DOM API）、**`refactoring-ui`**（视觉层级/间距/空态/对比度）、**`frontend-developer`**、**`tailwind-patterns`**（Tailwind v4 `@theme inline`）、**`ui-states`**（空态、400ms 延迟纯排印加载态、离线态、越权态）与 **`ui-a11y`**。
3. **强制 Tier-A / Tier-B 双档算力分流（严禁主脑手写机械 CRUD 表单）**：
   - **Tier-A（高阶主脑亲自精雕）**：四案素纸 `tokens.css` 与 5 色区 `zone-tokens.ts`、`ArictiaButton`、`GateFrameButton`（门廊 `/` 保留方案 B 错位双框与 `❖` 旋转 `45°`）与星日/弦月 Popover、`58px` 单层顶栏与移动纸面抽屉、门廊 `/`（双墨阶 12 句 + 隐藏羽毛音轨 + 飞鸟归位）、季刊 `/home`、空房间 `/wander`（素铅银灰白立方 + 四轴积木 + 竖排逐字 PNG 明信片 + `#room=` 分享）、`8+2` 装帧预设（表层 4 套皮肤分组）与 Tiptap 6 斜杠块 + 文末四向回链、正赛/活动 `CycleWheel` 循环转轮与纯白连卷、独立 `/reviews` 2D 悬链红丝展卷与书评读本 + 原位自由署名写评、单栏浮层共读室与 `20px` 无框微红圆滴气泡、讨论室纯白青瓷 `NOTES / THREADS` 双子页、合订本前端拼版工坊（`/bindery/print`）。
   - **Tier-B（强制通过 `invoke_subagent` 委托 `Model: "flash"` 子代理拼装）**：`/login`、`/register`、`/reset-password`、`/inbox` 列表页、`/desk/drawer`、`/desk/admin/**` 全套管理表单（含文案覆写/短句池/音轨/公告编辑）、`/desk/curator/**` 编务表单、常规评论区表单与批量 `SITE_COPY` 键绑定。
   - **派发标准**：调用 `invoke_subagent(TypeName: "self", Model: "flash", Role: "<模块> UI Builder", Prompt: "...")`，明确传入文件白名单、必须复用的 `src/components/primitives/*`（禁止裸引 `lucide-react`、禁止彩色 Emoji、禁止实心红按钮）、对接的 `@/server/actions/*` 与 `SITE_COPY` 键名，禁止子代理执行 `git commit`。主脑审查 `git diff`。
4. **内置 `browser` 子代理四视口实机截屏与几何断言（P1–P7 必跑）**：
   - 启动本地开发服务后，派发 `invoke_subagent(TypeName: "browser", Model: "flash", Role: "Viewport & CLS Verifier", Prompt: "...")` 检验以下 **4 组 V6 必检矩阵（已全面清除 `768px` 孤立断点，D74）**，主脑核对 `BROWSER_HOST_FACTS` 与真实截图：
     - **`390×844`（移动端 `< 640px`）× 昼/夜**：`58px` 顶栏 + 右滑纯白纸面抽屉、`48px` 内书单栏沉浸报头、`--measure-book: min(100%, ...)` 零水平溢出、`/reviews` 默认进入书评读本、`/wander` 等比 `4:3` 画布 + 底抽屉调节条、所有触控热区 `>= 44×44px`；
     - **`1024×768`（桌面起点 `lg`）× 昼/夜**：`58px` 单层顶栏完整展开不折行（`个人ID▾` 超 8 字单行省略）、昼夜/四素纸 Popover 每项 `>= 24×24px`、`CycleWheel` 吸顶竖排无遮挡 + 首尾接缝虚线标；
     - **`1280×800` × 连点 `[A+]` 至 `21px`**：执行 JS 断言 `document.documentElement.scrollWidth <= document.documentElement.clientWidth`（单栏黄金书页与覆盖式抽屉零水平溢出）；
     - **`1440×900` × 4 套素纸 × 动效与无障碍**：切换 `washi / porcelain / dawn / gallery` 跨页零色温跳变、`/` → `/home`「飞鸟归位」过渡、`prefers-reduced-motion: reduce` 瞬时直切、跨路由与内书 `sticky + transform` 上收前后 `CLS <= 0.01`。
5. **全仓双门禁与跨端交接**：
   - 运行 `node apps/web/scripts/verify-tokens-contrast.mjs`（4 素纸 × 昼夜 × 3 分区印色 `culori` 对比度 + 源码静态扫描零违例）+ **`pnpm verify`** + **`pnpm build`** 100% 通过；
   - 加载 `ui-a11y` 与 `ff-review` 终审，更新 `docs/handoff/state-ui.md` 指针交接单并干净提交。

---

## 1. 物理目录所有权硬红线

### 1.1 `powlshaw-ui` 唯一允许写入路径
- `apps/web/src/app/(prologue)/**`（门廊扉页 `/`）
- `apps/web/src/app/(editorial)/**`（`/home`、`/powlshaw/**`、`/events/**`、`/reviews/**`、`/reading`、`/reading/[slug]`、`/salon/**`、`/lab`、`/wander`、`/search`、`/authors/**`、`/desk/**`〔含 `/desk/editor*` 隐藏顶栏子布局〕、`/inbox`、`/about`、`/login`、`/register`、`/reset-password`）
- `apps/web/src/app/(book)/**`（**严格仅限 `/works/[slug]*` 与 `/reading/[slug]/[chapter]`**，D74）
- `apps/web/src/app/bindery/**`（`/bindery/print` 纯打印层）
- `apps/web/src/app/{layout.tsx,not-found.tsx,error.tsx,global-error.tsx,forbidden.tsx,robots.ts,sitemap.ts,%5Fforbidden/**}`（`sitemap.ts` 仅作 `<= 10` 行薄壳调用 `@/server/seo/sitemap`；**严禁创建 `_lore-teaser` / `%5Flore-teaser` / `/lab/*`**）
- `apps/web/src/components/**`（`primitives/`、`editorial/`、`book/`、`studio/`、`events/`、`reviews/`、`reading/`、`salon/`、`wander/`）
- `apps/web/src/styles/**`（`tokens.css`、`globals.css`、`presets/*.css`、`print-a5.css`）
- `apps/web/src/lib/ui/**`（`view-transition.tsx`、`book-anthology-epub.ts`、`saddle-stitch-pdf.ts`、`empty-room-export.ts`、`custom-highlight.ts` 等）
- `apps/web/src/config/{site-copy.ts,zone-tokens.ts}`
- `apps/web/assets/**`、`apps/web/public/**`
- `apps/web/scripts/{build-fonts.mjs,build-tower-plates.mjs,build-paper-grain.mjs,verify-tokens-contrast.mjs}`
- `docs/handoff/state-ui.md`

### 1.2 绝对禁区（严禁修改）
- **严禁触碰后端与测试领地**：`packages/db/**`、`apps/web/src/proxy.ts`、`apps/web/src/server/**`、`apps/web/src/lib/server/**`、`apps/web/src/app/api/**`、`tools/**`、`tests/**`、`deploy/**`、`.github/**`。
- **严禁私改冻结契约与锁文件**：`packages/contracts/**`、`package.json`、`pnpm-lock.yaml`、`next.config.ts`、`phase0-csp.mjs` 只读。若发现 DTO 缺漏字段，向人类提出在 `main` 补齐。

---

## 2. V6.0 三层白名单策展治理红线（取代 V5 审美黑名单，D68 / D74）

1. **Layer 0 · 对比度与三阶窑红纪律**：正文 WCAG AA `>= 4.5:1`，大字、状态图形与 `--border-control`（昼 `#807B73` / 夜 `#7E786E`）`>= 3.0:1`；**夜间第三阶窑红 `#9E3E37` 仅限静态纯装饰细框与未激活背景丝线，严禁用于输入框边框或承载选中/激活状态图形**（激活状态图形统一用 `#CC6258`，小字文本用 `#F09F95`）；所有半透明状态底色与纸晕统一收口于 `tokens.css` 并经 `culori` alpha 合成对比度校验（严禁组件现场裸写 `rgba`）。
2. **Layer 0 · 色彩运算、色盲双编码与字重禁令**：全站 `color-mix()` **强制锁死 `in oklab`**（严禁 `in oklch`）；快照词级 Diff 强制 `<del>` 删除线 + `<ins>` 底划线形色双编码；衬线栈首位显式纳入 `"Noto Serif SC"`；**严禁 `font-weight: 800`**（仅用 `300`〔`>= 24px` 装饰数〕/`400`/`500`/`600`）。
3. **Layer 0 · 中文字号清晰度硬规**：`--font-mono` **严格仅限纯数字、拉丁代码、日期与坐标**；凡 `<= 13px` 含中文的辅助控制标签（开关、状态栏、密集表头、微徽签、索引签）一律强制 **`>= 12px` + `--font-ui` `font-weight: 500`**（仪式按钮 `ArictiaButton` / `GateFrameButton` 允许衬线 `14px / 500`）。
4. **Layer 0 · 图标、空态与反 SaaS 纪律**：严禁 SaaS 大红实心按钮、彩色圆头像与系统彩色 Emoji 图标；**业务组件严禁直接裸引 `lucide-react`**，必须经 `<Icon />` 包装组件统一覆写 `strokeWidth={1.35}`、`strokeLinecap="square"`、`strokeLinejoin="miter"`；全站所有新增页面必须落地 `EmptyState`（`refactoring-ui §8.4`）并在空态隐藏无效筛选条；延迟 `> 400ms` 仅用纯排印提示 `「正在取卷……」`，零旋转 Spinner。
5. **Layer 0 · 触控、断点与零溢出**：Tailwind v4 必须用 `@theme inline` 显式锁定 `640px / 1024px / 1280px` 断点并清除默认 `md: 768px`（静态扫描严禁业务代码出现 `/\b(?:max-)?md:/` 失效类名前缀）；`--measure-book: min(100%, clamp(32em, 40em, 720px))`；`pointer: coarse` 与移动端触控热区 `>= 44×44px`（桌面弹层项 `>= 24×24px`）；`prefers-reduced-motion: reduce` 动效清零；跨路由与上收 `CLS <= 0.01`。
6. **Layer 1 · 一纸四案素纸骨相（废止发黄和纸）**：全站共享四套极淡素纸（`washi #F9F8F5` 默认 / `porcelain #F6F6F4` / `dawn #F4F6F6` / `gallery #FAFAFA` + 各自夜间温润墨砚双阶，首次昼夜默认跟随 `prefers-color-scheme`，由 `<head>` `THEME_INIT_SCRIPT` 同步写 `data-theme` 与 `data-paper` 防 FOUC），核心内容栏抬升至 `#FFFFFF`（夜 `#1A1918`/`#1C1A18`）建立 3–4% 白阶浮沉；**严禁再使用 `#ECE8DF` / `#E9E4D8` / `#F2EDE3` / `#EEE9DD` 作大底色**。
7. **Layer 1 · `arictia` 动效控件、门廊 `GateFrameButton` 与单层顶栏**：站内高仪式主操作采用 `ArictiaButton`（复刻 `.button1` 十字外延 `6px` 线框、`0.58s cubic-bezier(0.22, 1, 0.36, 1)` 收拢 + 4%/8% 纸晕 + `:focus-visible` `2px` 外焦点环）；**门廊 `/` 双门保留方案 B `GateFrameButton`（`1px` 错位 `6px × 5px` 双框 `220ms` 收拢对齐 + 前导 `❖` 旋转 `45°` 转朱砂/窑红，夜间禁取 `#9E3E37` 作边框，`prefers-reduced-motion` 下禁位移与旋转）**；昼夜与 4 套素纸收进 `arictia` 12 芒双环星日/弦月按钮 Popover；外刊统一 `58px` 单层轻透顶栏（废除 `28+64=92px` 双层厚报头），内书沉浸页保留精度分流眉栏并以 `position: sticky + transform: translateY(...)` 合成层上收同步维护 `--shell-visible-h`。
8. **Layer 2 · `zone-tokens.ts` 五色区白名单**：全站 96% 保持素纸与纸墨，4% 印色与分区表现力严格登记于 `apps/web/src/config/zone-tokens.ts` 的 **5 个色区**（`core` 朱砂/三阶窑红〔许可 `CycleWheel` / `SilkLayer` / `MarginBubbleDrop`〕、`prologue`、`salon` 青瓷绿 `#2B665B / #82C2B5`、`wander` 素铅银灰 `#4F545C / #AEB6C2`、`works` `--ws-*` 7 变量），构建脚本拦截越界覆盖。
9. **D67 全站微文案零硬编码 & 缓存边界**：全站微文案 100% 源自 `apps/web/src/config/site-copy.ts`；顶层 Layout 严禁调 `headers()` / `cookies()`；`个人ID▾` 与个人主页私密抽屉以 `useSyncExternalStore` 读 `ps_logged_in=1` 实现访客零私有请求。

---

## 3. 分阶段详细施工契约（P1 → P7）

### 【P1】V6.0 设计系统、四案素纸、5 色区注册表、`arictia` 原语与视觉定调样张

> **现有 `feat/ui` P1-V6 资产升级基线**：`feat/ui` 已完成 5 款开源字体分片与 `PS-CJK-Punct-*`、5 档红调完整倒悬东京塔预烘焙管线（`build-tower-plates.mjs` + `TowerPlate`）与 `CREDITS.md`、飞鸟 `brand-mark.svg` 与 Favicon 套件（旧 16 枚公版铜版与 `etching-process.mjs` 已退役）——**这批重资产产物全部保留复用**！`git rebase main`（冲突时 `site-copy.ts` 以 `main` V6 版为准）后，集中完成下列 V6 增量升级：
> 1. **重构 `tokens.css` & `verify-tokens-contrast.mjs`**：废止发黄和纸色值，全面落地 4 套 `data-paper` 素纸 × 昼夜温润墨砚 + 3 大分区印色（含夜间三阶窑红）+ 半透明状态/纸晕令牌；`@theme inline` 显式锁定 `640 / 1024 / 1280` 断点清除 `768px`；`--measure-book: min(100%, clamp(32em, 40em, 720px))`；`"Noto Serif SC"` 置入衬线栈首位；`verify-tokens-contrast.mjs` 升级为 4 素纸 × 昼夜 × 3 印色及半透明令牌 alpha 合成全组合 `culori` 断言 + 全仓源码静态扫描（零 `in oklch`、零 `font-weight: 800`、零裸引 `lucide-react`、零 `768px`、**零 `/\b(?:max-)?md:/` 失效断点前缀**、零彩色 Emoji 图标，**且 `#9E3E37` 严禁现于任何交互边框/输入控件/激活态样式声明**，`D75`）；
> 2. **新增 `apps/web/src/config/zone-tokens.ts`**：实现 `@powlshaw/contracts` `ZoneTokenSpec` 5 色区注册表（`core / prologue / salon / wander / works`）并接入校验断言；
> 3. **升级共享原语与壳层**：移除 D73 延后的 `FactionGlyph`、`TrackGlyph` 兼容新增 `'literary'`；**保留并按 V6 Layer 0 精修门廊 `GateFrameButton`（`1px` 错位双框 + `❖` 旋转 `45°`，字阶 `14px/500` 衬线与合成层 `translate`/`rotate`）**，实装 `ArictiaButton`、12 芒双环星日/弦月 `DayNightPaperPopover`、强制覆写方头尖角 `1.35px` 的 `<Icon />`、`EmptyState`、`CycleWheel` 与 `EditionStrip` 基础原语；外刊壳层升级为 **`58px` 单层吸顶顶栏**（6 主频道 + 独立 `空房间` + `检索 · 消息 · 昼夜/素纸 Popover · 个人ID▾`）与 `< 1024px` 纯白纸面抽屉；内书壳层仅服务 `/works/*` 与共读章节并实装 `sticky + transform` 上收与 `--shell-visible-h`；
> 4. **三大高危前端组件样张先行（Prototype-First，`D75`）与四视口验收**：在定调样张页同屏展示 4 案素纸昼夜、5 色区印色、`ArictiaButton`、`GateFrameButton`、柔和 `28px` 点格子、`20px` 圆滴气泡、`EmptyState`、`Noto Serif SC + PS-CJK-Punct` 与 5 档红调 `<TowerPlate />`，并**提前独立打样签收三大高危原语**——① `CycleWheel`（吸顶竖排 + 首尾接缝标）⇄ `EditionStrip` 切换（并试测 `>= 1024px` 封面巨数 `10` `<ViewTransition>`，确保两端不在挂起 `<Suspense>` 内、设 `width: fit-content` 且结束路由无障碍焦点，若重影即标降级）、② `SilkLayer` 纯文档流 `<svg>`（一次性缓存相对 `offsetTop/Left` + `ResizeObserver` `SILK_LAYER_RESIZE_DEBOUNCE_MS = 120ms` 防抖，零全高 `2x` `<canvas>` 防 Safari `16.77MP` 白屏且零滚动 `getBoundingClientRect` 回流）、③ 空房间 Canvas 2D 竖排 CJK 标点渲染器（直调 `@powlshaw/contracts` `layoutVerticalCjkText`）；跑通 `390 / 1024 / 1280([A+ 21px]) / 1440` 四视口截屏 + `verify-tokens-contrast.mjs` + `pnpm verify` + `pnpm build` 后提交并更新 `docs/handoff/state-ui.md`。

- **必读规格**：`v6/02-design-system.md`（全文）、`v6/00-master.md`（§1.4, §3, §4.2）。

### 【P2】个人主页（`(editorial)`）、上传工作台（4 套皮肤分组）与单篇阅读页（文末四向回链）

- **必读规格**：`v6/03-identity-authors.md`（§3.1–3.2, §6）、`v6/04-works-studio.md`（全文）。
- **Tier-A 主脑攻坚清单**：
  1. **上传作品编辑器（`/desk/editor*` & `src/components/studio/*`）**：通过 `/desk/editor*` 嵌套子布局**隐藏外刊 `58px` 全局顶栏**；基于 Tiptap 实装 6 种斜杠实验块、`[En]` 外文标定、可选 **`motif_tag`（风物轻签，`<= 16` 字）**、双层自动保存（`IndexedDB` + `work_drafts`）、`.docx`/`.md` 拖拽上传、多章排序与**朱砂 `<del>` 删除线 + 青瓷 `<ins>` 底划线形色双编码词级快照 Diff（`D75`）**；右侧「装帧皮肤」抽屉首层提供 **4 套直觉推荐皮肤分组**（素雅刊本 / 诗笺手稿 / 卷宗剧场 / 多模态与自由装帧）直达全部 `8+2` 底层预设、自由 CSS 沙盒告警与**显式勾选 `shareCustomCssSource` 开关**（默认关闭，防隔离马甲注释掉马）。
  2. **单篇阅读页（`app/(book)/works/[slug]*` & `src/styles/presets/*.css`）**：落于四案素纸 + `#FFFFFF` 纯白书页，保留 `BookTitleBlock`（含风物轻签，无结构化活动规则卡）与 8 套去拟物化预设 + `pdf_spread`（禁脚本沙盒）/`long_gallery`、`[标准纸本]` 逃生阀；当 `rawCustomCssSource !== null`（仅作者勾选 `shareCustomCssSource` 且已揭面公开作品）渲染只读 **`[查看装帧源码]` 抽屉**（调用 `extractCustomCssArtistNote` 在顶栏展示首段 `/* 装帧手记 */`）；实装**文末「四向静默互文回链」**（归属卷册、当届 `/reviews/[eventSlug]`、讨论室 `NOTES/THREADS` 回声、赞赏/阅读标记 + `[加入合订本建书篮]`，空项自动隐藏）与**「卷内前后邻篇 + ✜ 随机串门」**微导航（`D75`）。
  3. **个人主页（`app/(editorial)/authors/[slug]/page.tsx`）**：归属外刊 `58px` 顶栏、纯无状态 `'use cache'` + 五签切换；点格子阅读墙视觉格 **`28×28px` 柔和纸墨/微朱砂三态**（透明外扩 `>= 44×44px` 触控热区，零黑砖），轻卡复用 `work_marks.short_memo`（80 字轻引导）与 `tags_json`（1–2 氛围词，`D75`）；私密抽屉用 **`12×12` 单色 SVG 锁符** + `useSyncExternalStore` 读 `ps_logged_in=1` 按需请求 `/api/private/author-ownership/[slug]`；提问箱收窄至 **`max-w-[560px]`** 信笺版心；空态隐藏多余筛选。
- **Tier-B `flash` 子代理派发清单**：`/login`、`/register`、`/reset-password`、`/desk` 作品列表与认领表单、`/desk/admin` 邀请码/用户/认领审批台、文末单层评论表单。

### 【P3】门廊扉页 `/`、季刊首页 `/home`、空房间 `/wander`、全站检索 `/search` 与合订本底座

- **必读规格**：`v6/09-home-archive-discovery.md`（全文）、`v6/02-design-system.md`（飞鸟归位）。
- **Tier-A 主脑攻坚清单**：
  1. **门廊扉页 `/` 与「飞鸟归位」**：四案素纸全屏纯净态 + 右上 `arictia` 昼夜/素纸 Popover + `POWLSHAW · EST. 2017`（无总篇数/总字数）+ 12 句 `「哦，对了，……」` 双墨阶霞鹜文楷（SSR 直出 `pool[0]` + `PROLOGUE_EPIGRAPH_INIT_SCRIPT` 首帧前同步替换 + 水合接管 `240ms` 淡入轻点切句，零空白零 CLS）+ `GateFrameButton` 双门（`1px` 错位双框收拢 + `❖` 旋转 `45°` 变色：`进入质明集` / `空房间` + `<ViewTransition>` 飞鸟归位）+ 角落极细单色矢量羽毛隐藏音轨《白鸟过河滩》（`audioAssetKey` 为 `null` 时静默不渲染，默认音量 `PROLOGUE_AUDIO_DEFAULT_VOLUME` + `800ms` 渐入淡出，播放柔化为双声波细线、切页淡出即停，`D75`）。
  2. **季刊首页 `/home`**：保留黄金开本封面（预留 `H-02` 主图槽；桌面 `>= 1024px` 可按 P1 样张结论条件挂载 `10` `<ViewTransition>`，严禁嵌于挂起 `<Suspense>` 且设 `width: fit-content` 与焦点路由）、「关键词」、**去四字标签且宽屏 100% 纯净留白文学时钟**、「近期新作」行尾 `motif_tag`、「历年破晓」、「公告」手风琴展开、以及 `Colophon`（`EST. 2017`、`S-03` 三段可调文案、仅此一处放「关于破晓」与 `[ 返扉页 ]`）。
  3. **空房间 `/wander`（素铅银灰纯文字白立方实验舱 + V6 创新 ② + `D75`）**：无黄历/练笔抽签/背景白噪音/铜版小图；`ArictiaButton` 三钮（`✥ 抽取` 银灰 + 轻量池子过滤 `全站/作品/评议` / `打乱房间` 主墨 / `布置房间` 次墨）+ 显式 `+ 落字` 按钮 + `导出明信片 PNG` + `导出 .canvas` + `复制分享链接`；四轴正交调节条（单击稳态锁定，`< 1024px` 收为底抽屉；桌面 `pointer: fine` 选中块同步提供**边角拖拽直接旋转微柄**与滑块双向联动）；`4:3` 锁定白立方画布（窄屏等比缩放、微点阵与裁切刻痕、房内严格零出处、满 `EMPTY_ROOM_MAX_BLOCKS = 24` 块即时温和提示、支持 `Tab` + 方向键微移/`Delete`/`Esc`、桌面 `pointer: fine` 支持空白拖拽框选多块微移）；底部虚线放置匣留出处与 `展读原文 ↗`；**`await document.fonts.ready` + `@powlshaw/contracts` `layoutVerticalCjkText` 导出 `2x` 明信片 PNG**，调用 `serializeEmptyRoomJsonCanvas` 导出标准 `.canvas`，调用 `encodeEmptyRoomHash`/`decodeEmptyRoomHash` 实现 `<= 2000` 字符 `#room=` 无库分享与 1:1 复原。
  4. **全站检索 `/search`（吸收原 `/archive`）与 `⌘K` / `Ctrl K` 弹窗 & `/about`**：顶部检索按平台显示 `⌘K` / `Ctrl K`，结果呈现 6 公开分组 + 登录专属 `我的气泡与笔记`；`/search` 承接 AO3 包含/排除筛选 + `motifTag` 筛选 + 免登录建书篮底部槽（空篮隐藏，避让 `safe-area-inset-bottom`）；`/about` 平面案内图与《破晓旧制》；`404` & `%5Fforbidden` 异常页。
- **Tier-B `flash` 子代理派发清单**：`/desk/admin/copy`（文案覆写/12 句短句库/门廊音轨）、`/desk/admin/bulletins`（公告手风琴与《破晓旧制》编辑）。

### 【P4】正赛与活动循环转轮、独立评议 `/reviews`（悬链红丝 ⇄ 书评读本 + 自由署名写评）与提问箱

- **必读规格**：`v6/05-events.md`（全文）、`v6/06-reviews-askbox.md`（全文）。
- **Tier-A 主脑攻坚清单**：
  1. **正赛馆 `/powlshaw*` 与活动页 `/events*`**：桌面 `>= 1024px` 左 3 栏吸顶竖排无遮挡 7 阶循环转轮 `CycleWheel`（正赛 `Newsreader` `10/09`，活动 `Noto Serif SC` 节令巨字 `冬²⁶/夏²⁵`，首尾接缝 `1px dashed` 细线，`<nav><ol><Link>` + `aria-current="page"` + `↑/↓` 键盘切换），`< 1024px` 切换独立横向 `EditionStrip`；右 9 栏纯白书页一镜到底连续文集（取消轮次 Tab，兼容第 1–9 届 `<TrackGlyph />` 与第 10 届 `'literary'` + 行尾 `motif_tag`，快捷连 `/reviews/[eventSlug]`、`[整卷加入建书篮]` 及卷尾可选 `talkSummaryThreadId` **「本届/本期创作谈纪要 ↗」**，`D75`）。
  2. **独立评议总览 `/reviews` 与单场评议 `/reviews/[eventSlug]`**：
     - 总览页按「正赛评议 / 活动评议」分组呈现编目与重评计数；
     - 单场页采用静态壳 + 等高 `<Suspense>` 私有动态流；桌面 `>= 1024px` 默认 **2D 悬链红丝展卷**（采用 P1 签收的 **`SilkLayer` 纯文档流 `<svg>`**：一次性批量缓存相对 `offsetTop/Left` + `ResizeObserver` `120ms` 防抖，零 `<canvas>`、零滚动监听回流，夜间激活必须取 `#CC6258`、重评用 60–85 字摘句、极短评 `<= 36` 字支持同字体偶发竖排且可一键切换「全部横排」，`D75`），`< 1024px` 默认 **无套框书评读本**（手动切展卷退化单栏星团内串丝）；读本顶部呈现高频引述段落静默提示，正文内站内作品链接支持桌面全局单例轻悬停预览（`GET /api/works/[slug]/preview`，`@supports` 锚点定位渐进增强 + `aria-describedby` 禁抢焦点，绝不递归，`D75`）；
     - **登录专属原位写评宽素笺**：`✥ 执笔评议` 仅对登录成员渲染（guest DOM 零按钮），自由填临时署名 + `[换名]` + 可折叠非强制「评议维度参考」灵感词（`D75`）+ 可选 `[对照原文]` 滑栏 + `IndexedDB` 断网草稿保护；截稿前未评篇目默认折叠同僚评语并可一键展开；保留可折叠全景交叉点阵、CSS Custom Highlight 无 DOM 破坏划词引述、`J/K` 跳篇与 `.xlsx` 导出。
  3. **和纸提问箱组件**：挂载于活动入口与个人主页（`max-w-[560px]` 信笺版心）。
- **Tier-B `flash` 子代理派发清单**：`/desk/curator` 常规活动新建/克隆（仅显隐、线下关键词与可选创作谈纪要帖 `talkSummaryThreadId`，零实验维度）、入围人工确认台、编务 `.xlsx` 导出与导入 Diff 预览弹窗、作者提问箱管理抽屉。

### 【P5】共读总厅、单栏浮层共读室（`20px` 微红圆滴气泡）、私密抽屉与站内信箱

- **必读规格**：`v6/07-reading.md`（全文）、`v6/03-identity-authors.md`（§3.3）。
- **Tier-A 主脑攻坚清单**：
  1. **共读总厅 `/reading` 与书目主页 `/reading/[slug]`**：当期主推排印开本 + 周度日程格 + `✥ 报名本期共读` 原生 `<dialog>`（选笔名/隔离马甲 + 默认勾选防剧透锁）+ 私有隔离的柔和周度进度矩阵（零黑砖，本人行支持「向前顺推标记至此章」并在开启防剧透锁跨越 `> 1` 章时弹轻确认，`D75`）+ 防剧透折遮长篇书评流。
  2. **单栏浮层共读阅读室 `app/(book)/reading/[slug]/[chapter]` 与单篇圆滴气泡**：**废除常驻三栏**，默认 100% 纯净居中单栏书页（`--measure-book: min(100%, clamp(32em, 40em, 720px))`）+ 左侧覆盖式「分章目录抽屉」（防剧透锁开启时隐藏未读章气泡密度与直达链接）+ 右侧覆盖式「共读便笺抽屉」（移动端 `65%–70%` 底抽屉；**顶部置顶「整章总批」槽位**，复用 `CHAPTER_NOTE_PARAGRAPH_INDEX = -1` 零迁移契约，`D75`）+ 段末 **`20px` 无框半透微红圆滴气泡**（`var(--font-en)` 衬线数字）+ `1px dotted` 零抖动下划线 + 移动端防抖 `selectionchange` 浮条与 `sendBeacon` 进度上报；长篇书评编辑器（侧栏一键插本人划线 + `1000` 字实时计数校验）。
- **Tier-B `flash` 子代理派发清单**：`/inbox`（`app/(editorial)`，顶栏 `消息 N` 零红点、50 字摘要、RSS 密钥抽屉）、`/desk/drawer`（`app/(editorial)`，私密抽屉 `12×12` 单色锁符）、`/desk/admin/reading`（上传 `.epub`/`.txt`、`copyright_basis` 与 `taken_down` 紧急下架二次确认）。

### 【P6】讨论室纯白青瓷 `NOTES / THREADS`、实验室静态总厅 `/lab` 与合订本全站挂载

- **必读规格**：`v6/08-salon-lore.md`（全文）、`v6/09-home-archive-discovery.md`（§3 R2 合订本全站挂载）。
- **Tier-A 主脑攻坚清单**：
  1. **讨论室门廊 `/salon` 与双独立子页 `/salon/notes`、`/salon/threads`、`/salon/threads/[id]`**：共享四案素纸 + **全页纯白书页零绿色铺底** + 4% 清新青瓷绿（`#2B665B / #82C2B5`）；仅以大写英文 `NOTES`（`1px dashed` 青瓷顶眉 + 纵向时间丝 `◇` + 霞鹜文楷 + 行内 `@作品名` 轻微卡 + 右侧月度刻度；支持已揭面公开原创划线一键转入 `NOTES`）与 `THREADS`（`2px solid` 青瓷顶梁 + 宋体重墨编目 + 智能视图筛选）区分；帖子内页自动渲染单篇朱砂细竖线作品微匣、文末「本帖提及篇目」干净书目索引（`>= 3` 篇同栏激活一键转合订本）、`#01/#02` 锚号、划词引用与 `只看楼主` 开关；全区站内作品链接复用桌面全局单例轻悬停片段预览（`GET /api/works/[slug]/preview`，`@supports` 锚点渐进增强 + `aria-describedby` 禁抢焦点，绝不递归，`D75`）；登录态等高 `<Suspense>` 合并 SSR 零 CLS。
  2. **实验室静态总厅 `/lab`（`D73`）**：落于 `core` 色区纯白书页，读取 `SITE_COPY.pages.lab` 静陈全部 **7 项不可点击编目条目**（世界观共创/危机合约/交换写作/接龙写作/文学地图/BP 对决 `待上线`，`pawlkmon go` `策划中`；严禁渲染 `<a>` 或手型悬停，不建任何 `/lab/*` 子页）。
  3. **合订本工坊全站挂载与纯打印层 `/bindery/print`（V6 创新 ① + `D75`）**：在正赛、活动、个人主页、`THREADS` 书单与 `/search` 完整联调 `localStorage` 建书篮（上限 50 篇）+ 纯前端 `fflate` EPUB 3.0 打包（通过 `epubcheck`，拉图并发锁死 `BINDERY_IMAGE_FETCH_CONCURRENCY = 3` 并即时 `close()` 释放位图防移动端 Safari OOM）+ `/bindery/print`（`Paged.js` `@page { size: A5; }` 竖排诗横排归一化）+ `pdf-lib` 本地 A4 双面骑马钉重排下载。
- **Tier-B `flash` 子代理派发清单**：`/salon/notes` 轻量无标题发帖框、`/salon/threads` 长谈发帖与 30m 编辑表单。

### 【P7】全站四视口 × 四案素纸视觉终审、跨浏览器降级核验与无障碍 ≥ 95 收口

- 驱动内置 `browser` 子代理与 Playwright 全量扫描全站全部 16 组路由（`390px / 1024px / 1280px([A+ 21px]) / 1440px` × 4 案素纸 × 昼/夜 × `prefers-reduced-motion: reduce`）。
- 核验全部 Layer 0 红线（对比度与半透明令牌 alpha 合成、`#9E3E37` 禁作交互边/状态图、`<= 13px` 中文 `--font-ui 500`、零 `font-weight: 800`、零 `in oklch`、零裸引 `lucide-react`、零 `768px`、零 `/\b(?:max-)?md:/` 失效前缀、零彩色 Emoji、零水平溢出、全站 `CLS <= 0.01`、Lighthouse Accessibility `>= 95`），`pnpm verify` + `pnpm build` 全绿后提交封板。
