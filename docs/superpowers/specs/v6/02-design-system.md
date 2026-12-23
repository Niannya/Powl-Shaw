# 02 视觉设计系统、字体工程与共享组件（V6.0+ · 2026-12-23 基线）

> **2026-12-23 现网实态与 `v0.2.12+` / `D96` 基线同步**：
> - **日间 `L1 / S3-A`、夜间 `N1 / DK2` 纯黑大修与 1,118 项对比度门禁**：网页四案底色对齐现网 `tokens.css`（浅色 `暖白 #F7F6F3/#FEFDFB`、`浅米 #F4F4F2/#FDFDFB`、`冷白 #F2F4F4/#FBFDFD`、`纯白 #F6F6F5/#FFFFFF` + 宣纸微光两段轻纸影；深色 `暖灰 #161412/#221F1C`、`深灰 #141517/#202125`、`冷灰 #10151A/#1B2229`、`纯黑 DK2 #0B0B0C/#1D1D21/#28282E` + `--bg-panel: #242429` + `--surface-admin-sidebar: #16161A` + 纯黑遮罩 `56%/68%` + 随纸边框），并与阅读页 10 套独立低眩光护眼纸色（`[data-reading-surface="true"]`，含 `obsidian #151514`）完全解耦；`verify-tokens-contrast.mjs` 升至 **1,118 项** WCAG 对比度与 Layer 0 静态审计（0 违规，App V2 Track 1 将追加 120 组划线对比度断言）。
> - **字体体系实态（`v0.2.9`）**：边注字体 `--font-marginalia` 已切换为 **`Zhuque Fangsong`（朱雀仿宋）**；全站正文配备 6 款 SIL OFL 自托管按需分片阅读字体（思源宋体、源流明体、朱雀仿宋、霞鹜文楷 Lite v1.530、思源黑体、资源圆体 CN v0.990）+ 2 款系统字体 + 纯本地 IndexedDB 导入（≤ 30 MB、最多 5 款、零上传）与桌面 Chromium 本机读取，首屏 `<link rel="preload">` 仍严格锁定 `<= 3` 枚。
> - **扉页 `K1-C`、阅读顶栏三档重构与交互精修**：扉页 `GateFrameButton` 升级为 `Fly Me To The Dawn`（`Newsreader` 480 / `16px` / `224px` → `/home`）与 `共读室`（思源宋体 600 / `16px` / `180px` → `/reading`），菱标居中对齐并随悬停/聚焦联动变红；`BookShellFrame` 三档响应式去重并外置独立隐藏钮（`^`/`v`）；`SelectionFloatBar` 重构为底部双层纤窄刊笺条（`popover="manual"` + `role="toolbar"` + `focusgroup` 渐进增强，手机 `<= 96px`）；首页 `RC1` 最近评论复用展厅 `.ps-work-row` 扫线悬浮，`BL1` `/bulletins` 采用双区居中单栏；全站 23 组扩展文案接入 `/desk/admin/copy`，`D80` 特许月窗双环圆头像用于账号主页与顶栏菜单。
> - **App V2 视觉与文案方向（`D96`）**：移动阅读器 V2 延续破晓 V6 素纸底色、10 套阅读背景、`<Icon />`（`1.35px square/miter`）与无障碍底线，交互文案 100% 直白化（`docs/specs/mobile-reader-v2/design.md §2`），具体 7 项移动端视觉细则待后续会话拍板沉淀 `visual-system.md`。

> 2026-12-13 已批准修订。以 [总纲 D76–D96](./00-master.md#renewal-v2) 优先，以下旧条款与修订冲突的部分失效。

> 状态：终审定稿待实施 ｜ 取代：`../v5/02-design-system.md`（V5.10.1）
> 阶段：P1 ｜ 依赖：`00` §1.4、`01` ｜ 关联决策：D08、D11、D19、D20、D26、D29、D33–D38、D41、D56、D61、D66–D75

---

## 1. 目标与范围

本规格定义破晓 V6.0 全站统一的视觉设计系统：三层白名单策展落地机制、「一纸贯通四案可切换素纸 × 夜间温润墨砚」基底色板、分区 `zone-tokens.ts` 4% 印色注册表、`arictia.github.io` 动效按钮与控件分级语言、全开源自托管字体与中文字号清晰度硬规、作品级 `--ws-*` 色彩契约、`58px` 单层轻透顶栏与内书沉浸眉栏，以及全站共享排印组件与 5 档红调完整倒悬东京塔（`<TowerPlate />`）+ 飞鸟圆印资产管线。

### 1.1 三层白名单治理落地（彻底废除 V5 §1.1「严禁元素」黑名单）

破晓的视觉北极星仍是**轻盈、克制、富有纸墨呼吸感的当代东亚独立文学季刊**，但 V6 不再用一刀切「严禁元素」阻止分区探索，而是以三层契约管理视觉自由度：

| 层级 | 本模块职责 | 约束强度 |
| --- | --- | --- |
| **Layer 0 · 刚性底线** | ① 正文 WCAG 2.1 `>= 4.5:1`、大字与交互非文本控件边界/状态图形 `>= 3.0:1`（夜间 `#9E3E37` 仅限静态纯装饰细框与未激活背景丝线，严禁用于输入框/控件边框或选中/激活状态图形，状态图形统一用 `#CC6258`）；② `<= 13px` 的含中文辅助控制标签（开关、状态、密集表头、微徽签、索引签）强制 `>= 12px` + `--font-ui` `500`（仪式按钮 `ArictiaButton` / `GateFrameButton` 允许衬线 `>= 14px` `500`）；③ 全站 `color-mix()` 强制 `in oklab`；④ 移动端/`pointer: coarse` 交互触控热区 `>= 44×44px`（桌面弹层内紧凑项 `>= 24×24px`）；⑤ `prefers-reduced-motion: reduce` 动效清零；⑥ 跨路由与滚动收起 `CLS <= 0.01`；⑦ 严禁 SaaS 大红实心 CTA、彩色圆头像、系统彩色 Emoji 图标与杂乱多色贴纸。 | **强制（CI 自动化拦截）** |
| **Layer 1 · 默认素纸骨相** | 四案可切换素纸底色（默认「宣白月晕 `#F9F8F5`」，首次昼夜默认跟随 `prefers-color-scheme`）+ 纯白书页 `#FFFFFF` 浮阶 + 主站 4% 朱砂/夜间草案三阶窑红 + `Noto Serif SC` / `源流明体` / `霞鹜文楷` + `arictia` 线框动效主按钮（门廊 `/` 保留 `GateFrameButton` 错位双框与 `❖` 旋转 `45°`）+ `58px` 单层轻透顶栏。 | **全站默认（无需重复声明）** |
| **Layer 2 · 分区白名单** | 通过 `apps/web/src/config/zone-tokens.ts` 显式登记的 **5 个命名印色分区**（及 `core` 内 3 项显式组件许可），在保持**全站同底零色温跳变**与 Layer 0 前提下，合法启用专属 4% 印色、微圆滴气泡、隐藏音轨、循环转轮、悬链红丝或二维自由画布。 | **白名单受控解锁** |

**不在本模块范围**：各业务页面线框与交互逻辑归 `03`–`09`；单篇自由 CSS PostCSS 沙盒编译器归 `04`。

---

## 2. 尺度体系、四断点响应式与全局壳层

### 2.1 四断点与全局壳层高度（废除 V5 `28px+64px=92px` 双层厚报头，D70）

| 视口档位 | 宽度范围（`@theme` 显式断点） | 外刊壳层 `app/(editorial)` | 内书沉浸壳层 `app/(book)`（仅 `/works/*` 与共读章节） | 正文字号 / 行距基线 |
| --- | --- | --- | --- | --- |
| 移动端（`< sm`） | `< 640px` | **`58px` 单层吸顶顶栏**（左 `破晓`，右 `检索 · 昼夜/素纸 · 目录 ☰` 进纯白纸面抽屉，触控 `>= 44×44px`；`/desk/editor*` 子布局隐藏全局顶栏） | 首屏合并为 **`48px` 单栏沉浸报头**（`[← 返回] · 篇/章名 · [标准纸本] · [⋯ 抽屉]` + 底沿 `1px` 进度线；`< 400px` 自动简写 `[←]`/`[纸本]`） | `16px / 1.78` |
| 平板端（`sm`–`< lg`） | `640px–1023px` | **`58px` 单层吸顶顶栏**（主频道进纯白纸面抽屉） | 按输入精度分流：触控 `pointer: coarse` 为 **`44px` 阅读眉栏 + `58px` 主栏**；键鼠 `pointer: fine` 为 **`34px` 阅读眉栏 + `58px` 主栏** | `16.5px / 1.92` |
| 桌面端（`lg`–`< xl`） | `1024px–1279px` | **`58px` 单层吸顶顶栏**完整展开：左 `破晓 EST. 2017` + 六大主频道（`正赛 / 活动 / 共读 / 实验室 / 评议 / 讨论室`）+ 独立 `空房间`；右 `检索 · 消息 · arictia 昼夜/素纸钮（Popover 含昼夜与 4 素纸，每项 >= 24×24px）· 个人ID▾（超 8 字省略）` | `34px`（触控 `44px`）护眼阅读眉栏 + `58px` 主栏；滚过一屏后采用 `sticky + transform` 上收（桌面常驻 `34px` 眉栏，触控/移动端整组上收仅留 `1px` 进度线与底边 `[标准纸本]` 逃生角标） | `17px / 1.92` |
| 宽桌面（`>= xl`） | `>= 1280px` | 同 `lg`（容器最大宽 `1200px`） | 默认纯单栏黄金书页（`--measure-book: min(100%, clamp(32em, 40em, 720px))`，标准 `17px` 下 `680px`）；共读目录与便笺采用覆盖式滑出抽屉（不再用常驻三栏挤压版心）；单篇作品自由 CSS 容错同保 `[A+] 21px` 零水平溢出 | `17px / 1.92` |

> **全局锚点防遮挡与滚动上收合成层（D74）**：全站声明 `html { scrollbar-gutter: stable; }`；内书顶栏/眉栏滚动上收必须使用 `position: sticky` + `transform: translateY(...)` 合成层位移（严禁动态改高度引发布局重排），同步维护当前可见顶栏高度变量 `--shell-visible-h`（门廊 `0px`、外刊常驻 `58px`、内书未收起为 `--shell-total-h`、桌面内书收起后为 `34px`、移动/触控内书收起后为 `0px`），全站锚点统一声明 `scroll-margin-top: calc(var(--shell-visible-h) + 12px)`，彻底消除锚点被遮挡或收起后顶部过度留白。

### 2.2 Tailwind CSS v4 `@theme inline`、自定义断点与基础尺度令牌

Tailwind v4 **必须**通过 **`@theme inline`** 映射 `--spacing-*` 与语义色彩别名，并显式锁定 **`640px / 1024px / 1280px` 三档断点**（移除默认 `md: 768px`，严禁全仓出现孤立 `768px` 断点、严禁业务代码写出静默失效的 `/\b(?:max-)?md:/` 类名前缀〔由 `verify-tokens-contrast.mjs` 静态拦截〕，且严禁用普通 `@theme` 在 `:root` 静态求值冻结暗色覆写）：

```css
@theme inline {
  --breakpoint-sm: 640px;
  --breakpoint-md: initial;
  --breakpoint-lg: 1024px;
  --breakpoint-xl: 1280px;
}
:root {
  --u: 1em;
  --lh: 1.92em;
  --lh-mobile: 1.78em;
  --measure-book: min(100%, clamp(32em, 40em, 720px));
  --font-marginalia-size: max(12.5px, 0.8em);
  --page-padding-top: calc(3 * var(--lh));
  --page-padding-bottom: calc(4 * var(--lh));
  --page-padding-inline: 4rem;        /* 移动端 < 640px 为 1.25rem */
  --header-main-h: 58px;              /* V6 单层轻透顶栏 */
  --reader-eyebrow-h: 34px;           /* pointer: coarse 覆盖为 44px */
  --reader-mobile-bar-h: 48px;
  --shell-total-h: var(--header-main-h);
  --shell-visible-h: var(--shell-total-h);
}
[data-shell="book"] {
  --shell-total-h: calc(var(--reader-eyebrow-h) + var(--header-main-h));
  --shell-visible-h: var(--shell-total-h);
}
[data-shell="book"][data-header-collapsed="true"] {
  --shell-visible-h: var(--reader-eyebrow-h);
}
@media (pointer: coarse) {
  :root { --reader-eyebrow-h: 44px; }
  [data-shell="book"][data-header-collapsed="true"] { --shell-visible-h: 0px; }
}
@media (max-width: 639px) {
  [data-shell="book"] { --shell-total-h: var(--reader-mobile-bar-h); --shell-visible-h: var(--reader-mobile-bar-h); }
  [data-shell="book"][data-header-collapsed="true"] { --shell-visible-h: 0px; }
}
```

---

## 3. 色彩体系：一纸贯通四案素纸 × 4% 分区印色（D68）

### 3.1 四套用户可切换全站素纸底色（零色温跳变 · `data-paper`）

全站所有路由共享同一套素纸底色与纯白内容书页，路由切换时大底色温绝对恒定；核心内容板块（正赛/活动文集、评议展卷与读本、空房间画布、讨论室 `NOTES/THREADS`、个人主页、共读书页）均抬升为纯净画廊白 `#FFFFFF`（夜 `#1A1918`/`#1C1A18`），以约 **`3%–4%` 的自然白阶浮沉**建立清晰视觉引导。

读者可随时通过顶栏（或扉页右上角）`arictia` 星日/弦月按钮展开的浮层面板及移动抽屉，在以下 4 套素纸间切换（持久化至 `localStorage['ps-paper']` 与 `localStorage['ps-theme']`；`<head>` 防闪烁内联脚本同步写入 `<html data-paper="washi | porcelain | dawn | gallery" data-theme="light | dark">`，其中未存 `ps-theme` 的首次访问自动读取 `prefers-color-scheme: dark` 跟随系统昼夜，默认素纸为 `washi`）：

| 方案键 (`data-paper`) | 名称（浅 / 深） | 昼 · 页底 (`--bg-page`) | 昼 · 书页 (`--bg-sheet`) | 昼 · 微阶 (`--bg-whisper`) | 昼 · 主墨 / 次墨 / 弱墨 | 夜 · 页底 / 书页 / 微阶 | 夜 · 主墨 / 次墨 / 弱墨 | 气质定位 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **`washi`（默认）** | **暖白 / 暖灰** | `#F7F6F3` | `#FEFDFB` | `#F2EFE8` | `#1B1A18` / `#504D47` / `#6A665E` | `#161412` / `#221F1C` / `#292521` | `#EBE6DE` / `#C2BBB0` / `#9E968A` | `L1/S3-A` 宣纸微光 + `N1` 温润墨砚，去黄浊留温润文气 |
| `porcelain` | 浅米 / 深灰 | `#F4F4F2` | `#FDFDFB` | `#F0F0ED` | `#1B1B19` / `#4F4E4A` / `#686660` | `#141517` / `#202125` / `#25272B` | `#E9E8E4` / `#BFBDB8` / `#9C9A95` | 近中性极净白瓷与沉静深灰，最显朱砂与青瓷纯度 |
| `dawn` | 冷白 / 冷灰 | `#F2F4F4` | `#FBFDFD` | `#EDF1F1` | `#191C1D` / `#4B5255` / `#61696C` | `#10151A` / `#1B2229` / `#202932` | `#E6EBEF` / `#BCC6CD` / `#98A4AD` | 拂晓微凉天光玉瓷白与冷夜青灰，与朱砂形成冷暖张力 |
| `gallery` | 纯白 / 纯黑（`DK2`） | `#F6F6F5` | `#FFFFFF` | `#EFF0EE` | `#1A1A1A` / `#505050` / `#686868` | `#0B0B0C` / `#1D1D21` / `#28282E` | `#E9E9EB` / `#C0C0C4` / `#9D9DA2` | 极白画廊与 `DK2` 高辨识度纯黑分层（配 `--bg-panel: #242429`、`--bg-panel-hover: #303038`、纯黑遮罩） |

- **废止旧发黄和纸色值**：严禁再使用 V5 旧版泛黄低明度色值 `#ECE8DF`、`#E9E4D8`、`#F2EDE3`、`#EEE9DD` 作为大面积页面底色。
- **分隔线与交互边框分离（`refactoring-ui §5.6` / WCAG 1.4.11）**：
  - 装饰细线 `--border-hair`：昼 `rgba(27,26,24,0.09)` / 夜 `rgba(235,230,221,0.10)`（仅作结构分隔线，不得作输入框边界）；
  - 交互控件边界 `--border-control`：昼 `#807B73` / 夜 `#7E786E`（实测四底对比度 `>= 3.1:1`，专用于文本输入框底线与表单控件边框）；
  - 夜间浮层层级（`refactoring-ui §6.4.1`）：暗色模式下的抽屉、下拉菜单与悬浮素笺不依赖不可见的深色投影，改以明度抬升（页底 → 书页 → 微抬层）+ 顶部 `1px` 微亮墨线区分海拔。
- **`color-mix()` 色彩空间硬锁**：全站所有 `color-mix()` 表达式**强制使用 `in oklab`**（严禁 `in oklch`，规避 Chromium Bug 565837690 在低彩度暗底上的洋红偏色）。

### 3.2 分区 4% 印色与 `zone-tokens.ts` 五色区白名单注册表（Layer 2，D68、D74）

全站界面 96% 保持素纸与纸墨，仅在约 **4% 的关键视觉线索**（顶梁细线、序码、星丝、焦点巨字、`arictia` 主按钮与作品锚点）施用分区印色。所有覆盖必须集中声明于 `apps/web/src/config/zone-tokens.ts` 的 **5 个印色分区**，未登记分区不得私自覆盖 Layer 1：

| 区域 (`zoneId`) | 路由范围 | 昼 · 关键印色（WCAG AA 实测） | 夜 · 关键印色（WCAG AA 实测） | 允许的 Layer 2 专属表现力与组件许可 |
| --- | --- | --- | --- | --- |
| `core`（默认主站） | `/home`、`/powlshaw*`、`/events*`、`/reviews*`、`/reading*`、`/lab`、`/authors*`、`/search`、`/about`、`/desk*`、`/inbox` | **朱砂双阶**：文本 `#9E2A22`（`7.48:1`）、展示与状态图形 `#B2342C`（`5.58:1`） | **草案三阶窑红（锁定）**：小字 `#F09F95`（`8.42:1`）、巨字/选中焦点/激活星轨 `#CC6258`（`4.82:1`）、静态纯装饰细框与未激活背景丝 **`#9E3E37`**（严禁作交互边框或状态图形） | 显式许可三项 Layer 2 组件：`CycleWheel` 循环转轮（`/powlshaw*`、`/events*`）、`SilkLayer` 悬链渐隐红丝（`/reviews*`）、`20px` 无框微红圆滴气泡（`/reading*`、`/works*`） |
| `prologue` | `/` | 同 `core` 朱砂 | 同 `core` 三阶窑红 | 全屏纯净态、角落极细羽毛隐藏音轨《白鸟过河滩》、霞鹜文楷双墨阶 12 句库 |
| `salon` | `/salon`、`/salon/notes`、`/salon/threads*` | **清新青瓷绿**：主印 `#2B665B`（`6.66:1`）、展示 `#35786C`；站内作品锚点保留朱砂 `#B2342C` / `#9E2A22` | **月青瓷**：主印 `#82C2B5`（`8.64:1`）、展示 `#65A89B`；站内作品锚点保留窑红 `#CC6258` / `#F09F95` | 纯白零绿底铺色双板块：`NOTES`（`1px dashed` 顶眉 + 纵向青瓷时间丝 `◇`）与 `THREADS`（`2px solid` 顶梁） |
| `wander` | `/wander`（空房间） | **素铅银灰**：主印 `#4F545C`（`7.62:1`）、辅线 `#636973`；钉点与牵丝保留一缕朱砂 `#B2342C` | **月银灰**：主印 `#AEB6C2`（`8.59:1`）、辅线 `#949EAA`；钉点与牵丝保留窑红 `#CC6258` | 纯白立方二维画布、可开关 `28px` 极淡银灰点阵与四角裁切刻痕 `⌜ ⌝ ⌞ ⌟`、四轴正交标本积木、PNG 明信片导出 |
| `works` | `/works/[slug]*` | 作品级 `--ws-*` 7 变量映射（D11） | 自动跟随当前素纸与夜间墨砚（`light_only`/`custom_only` 配 `[标准纸本]` 逃生钮） | `8+2` 装帧预设、6 斜杠块、`ws-` 无感 PostCSS 沙盒 |

### 3.3 柔和状态派生色（个人主页点格子、选区、高亮与黑幕）

- **点格子阅读墙、圆滴气泡与纸晕状态派生令牌（统一收口于 `tokens.css` 并经 `culori` alpha 合成校验，严禁组件现场裸写 `rgba`）**：
  - **已读（`done`）**：`--surface-mark-done` / `--border-mark-done` 淡水墨轻晕 + 主墨数字（昼等效 `color-mix(in oklab, var(--ink-primary) 8%, var(--bg-sheet))` + `24%` 细墨边；夜 `12%` + `32%` 细墨边，确保合成边界对比度达标）；
  - **在读（`reading`）**：`--surface-mark-reading` 微朱砂透晕 + `1px solid` 分区状态色（昼 `#B2342C` + `#9E2A22` 数字；夜 `#CC6258` 边框 + `#F09F95` 数字）；
  - **想读（`want`）**：素白透明底 + `1px solid var(--border-control)`（或显式满足文本可读的细框）+ 弱墨数字；
  - **段末圆滴气泡（`--surface-bubble-drop`）与按钮悬浮纸晕（`--halo-accent`）**：全部在 `tokens.css` 集中定义，由 `verify-tokens-contrast.mjs` 将半透明色与 4 套素纸昼/夜书页底色做 alpha 合成后校验前景/非文本边界对比度，彻底杜绝夜间暗底叠加半透明色后静默跌破 WCAG 1.4.11 `3.0:1`。
- **其余交互派生色**：文本选区 `--sel-bg: color-mix(in oklab, var(--zone-accent) 14%, transparent)`；引述与检索命中高亮 `--hl-bg: color-mix(in oklab, #8C6200 18%, transparent)`（夜 `#DDB052 20%`）；黑幕 `.ps-block-heimu` 主墨遮盖、激活转 `--bg-whisper`；禁用态文字 `--ink-muted` + `1px dashed var(--border-control)`（禁全局 `opacity < 1` 糊字）；校验错误用全角 `！` + 朱砂文本墨、成功用 `✓` + 主墨；延迟 `400ms` 纯排印加载态 `「正在取卷……」`；`:lang(zh)` 正文超链接声明 `text-decoration-skip-ink: none`。

---

## 4. 开源自托管字体工程与中文字号清晰度硬规（D08、D34、D68）

### 4.1 六级排印栈（修正 Windows 宋体退化与小字细针问题）

| 角色变量 | 字体族栈（`:lang(zh)`） | 字重范围 | 强制规范与用途 |
| --- | --- | --- | --- |
| `--font-display-serif` | `'PS-CJK-Punct-Display', 'Newsreader', 'GenRyuMin', 'Noto Serif SC', 'Source Han Serif SC', Georgia, serif` | `400` / `500` / `600` | 刊头、作品标题、活动节令巨字 `冬²⁶`；**严禁使用 `font-weight: 800`**（防 VF 退化为锯齿伪粗体） |
| `--font-body-serif` | `'PS-CJK-Punct-Body', 'Newsreader', 'Noto Serif SC', 'Source Han Serif SC', Georgia, serif` | `400` / `600` | 全站默认 `body` 字体、小说正文、评议展卷与读本、共读书页、书评；桌面 `17px` / 移动 `16px` |
| `--font-marginalia` | `'PS-CJK-Punct-Fangsong', 'Newsreader Italic', 'Zhuque Fangsong', 'Zhuque Fangsong Fallback', 'STFangsong', 'FangSong', 'Noto Serif SC', serif` | `400` | 扉页 12 句短句、作者导语、`blockquote`、共读便笺、展厅 `NOTES`、首页风物轻签（现网已由旧文楷切换为朱雀仿宋；霞鹜文楷 Lite 另作为 6 款可选阅读正文字体之一提供）；下限 `max(12.5px, 0.8em)` |
| `--font-en` | `'Newsreader', Georgia, 'Times New Roman', serif` | `300`（仅 `>= 24px`）/ `400` / `600` | 正赛阿拉伯巨数 `10/09`、评议半透作品序号 `01`、共读圆滴气泡数字、点格子编号；开启 `tabular-nums` |
| `--font-mono` | `'JetBrains Mono', 'Source Code Pro', ui-monospace, monospace` | `400` / `500` | **严格仅限纯数字、英文代码、日期与坐标读数（如 `EST. 2017`、`#01`、`X 08 · Y 18`）；严禁用于含中文的小号控件标签** |
| `--font-ui` | `system-ui, -apple-system, 'Segoe UI', 'PingFang SC', 'Hiragino Sans GB', 'HarmonyOS Sans SC', 'Microsoft YaHei UI', 'Noto Sans CJK SC', sans-serif` | `400` / `500` | **凡 `<= 13px` 的含中文辅助控制标签与状态栏（如「状态」「共读气泡」「只看楼主」、索引签、密集矩阵表头、微徽签）一律强制 `>= 12px` + `--font-ui` `font-weight: 500`**，彻底消除 `11px` 细针状宋体退化（仪式按钮 `ArictiaButton` / `GateFrameButton` 允许保持衬线 `>= 14px` `500`） |

- **自托管与阅读字体矩阵（`v0.2.9` 更新）**：`apps/web/scripts/build-fonts.mjs` 统一产出 6 款 SIL OFL 自托管分片字体（思源宋体、源流明体、朱雀仿宋、霞鹜文楷 Lite v1.530、思源黑体、资源圆体 CN v0.990）+ `Newsreader` + `JetBrains Mono` 与保留 `GSUB`/`chws`/`halt`/`vhal`/`kern` 表的标点微子集；支持全站阅读字体切换（6 开源 + 2 系统 + 分表 IndexedDB 纯本地导入 `.ttf/.otf/.woff2` ≤ 30 MB 最多 5 款，带 `opticalScale` 光学补偿）；首屏 `<link rel="preload">` 仍严格限定 3 枚（思源宋体高频片、`Newsreader` 拉丁片〔`fetchPriority="low"`〕、`PS-CJK-Punct-Body-400`）。

---

## 5. 按钮动效、控件分级与 `arictia` 交互原语（D68）

### 5.1 站内主操作原语：`ArictiaButton`（复刻 `arictia.github.io` `.button1`）

用于站内高仪式感主操作——评议登录专属 `✥ 执笔评议` / `落笔提交`、空房间 `✥ 抽取` / `打乱房间` / `布置房间`、共读 `✥ 报名本期共读` / `落笔留泡`（门廊 `/` 双门专用 §5.1.1 `GateFrameButton`）：

```css
.arictia-btn1 {
  --offset: 6px;
  --bsize: 1px;
  --hover-tint: color-mix(in oklab, currentColor 4%, transparent);
  display: inline-flex; align-items: center; justify-content: center; gap: 6px;
  position: relative; padding: 7px 20px; background: transparent; border: 0;
  font-family: var(--font-body-serif); font-size: 14px; font-weight: 500; letter-spacing: 0.16em;
  cursor: pointer; border-radius: 0;
  box-shadow: inset 0 0 0 var(--bsize) currentColor;
  transition: background-color 0.55s ease, color 0.35s ease;
}
@media (pointer: coarse) {
  .arictia-btn1 { min-height: 44px; min-width: 44px; }
}
.arictia-btn1:hover, .arictia-btn1:focus-visible { background: var(--hover-tint); }
.arictia-btn1:focus-visible { outline: 2px solid currentColor; outline-offset: 8px; }
.arictia-btn1__h, .arictia-btn1__v {
  position: absolute; top: var(--h-off, 0); right: var(--v-off, 0); bottom: var(--h-off, 0); left: var(--v-off, 0);
  pointer-events: none;
  transition: transform 0.58s cubic-bezier(0.22, 1, 0.36, 1);
}
.arictia-btn1__h { --v-off: calc(var(--offset) * -1); border-top: var(--bsize) solid currentColor; border-bottom: var(--bsize) solid currentColor; }
.arictia-btn1__v { --h-off: calc(var(--offset) * -1); border-left: var(--bsize) solid currentColor; border-right: var(--bsize) solid currentColor; }
.arictia-btn1:hover .arictia-btn1__h, .arictia-btn1:focus-visible .arictia-btn1__h { transform: scaleX(0); }
.arictia-btn1:hover .arictia-btn1__v, .arictia-btn1:focus-visible .arictia-btn1__v { transform: scaleY(0); }
/* 夜间悬浮纸晕提高至 8%；prefers-reduced-motion: reduce 禁用缩放仅保留静帧微亮与 2px 焦点环 */
```

#### 5.1.1 门廊双门专属原语：`GateFrameButton`（方案 B · 恢复 V5 `1px` 错位双框与 `❖` 旋转 `45°`）

仅用于 `/` 门廊双分支入口（`进入质明集` → `/home`、`空房间` → `/wander`，`D66`）：保留 V5 方案 B 双线错位叠印与菱标旋转仪式感，同时满足 V6 Layer 0 无障碍、衬线字阶与合成层动效规范：

- **尺度与字体**：`0px` 直角、`min-width: 196px; min-height: 46px`（自然满足 `pointer: coarse` `>= 44×44px` 触控热区），`14px` 衬线 `font-weight: 500`（`var(--font-body-serif)`，`letter-spacing: 0.14em`），内嵌前导菱标 `❖`（`aria-hidden="true"`）；
- **色彩与边框纪律**：主分支边框取 `--ink-primary`（或朱砂/夜间激活窑红 `#9E2A22` / `#CC6258`；**严禁夜间取静态装饰色 `#9E3E37` 作交互边框**），次分支降阶取 `--border-control` 与 `--ink-secondary`；
- **合成层动效与降级**：两枚 `::before` / `::after` 细框以 `inset: 0` 叠加，常规态各自通过 `translate: -3px -2.5px` 与 `translate: 3px 2.5px` 错位 `6px × 5px`；在 `@media (prefers-reduced-motion: no-preference)` 下，`:hover` 与 `:focus-visible` 触发 `220ms cubic-bezier(0.22, 1, 0.36, 1)` 双框收拢对齐（`translate: 0 0`），同时 **`❖` 顺时针旋转 `45°`（`rotate: 45deg`）并转为朱砂/夜间窑红**（文本级 `#9E2A22 / #F09F95`、图形 `#B2342C / #CC6258`），底面浮现 4%/8% 纸晕（或 `--bg-whisper`）；`@media (prefers-reduced-motion: reduce)` 禁用空间位移与旋转动画，仅保留静态双框、微染变化与 `:focus-visible` `2px` 外焦点环；`:active` 转主墨反白。

```css
.ps-gate-btn {
  --gate-stroke: var(--ink-primary);
  --gate-tint: color-mix(in oklab, var(--zone-accent, var(--ink-primary)) 4%, transparent);
  position: relative;
  display: inline-flex;
  min-width: 196px;
  min-height: 46px;
  align-items: center;
  justify-content: center;
  gap: 0.55rem;
  padding-inline: 1.5rem;
  font-family: var(--font-body-serif);
  font-size: 0.875rem;
  font-weight: 500;
  letter-spacing: 0.14em;
  color: var(--ink-primary);
  text-decoration: none;
  transition: background-color 220ms ease, color 220ms ease;
}
.ps-gate-btn[data-tone="secondary"] {
  --gate-stroke: var(--border-control);
  color: var(--ink-secondary);
}
.ps-gate-btn::before,
.ps-gate-btn::after {
  content: "";
  position: absolute;
  inset: 0;
  pointer-events: none;
  border: 1px solid var(--gate-stroke);
}
.ps-gate-btn::before { translate: -3px -2.5px; }
.ps-gate-btn::after { translate: 3px 2.5px; }
.ps-gate-diamond { display: inline-block; line-height: 1; }
@media (prefers-reduced-motion: no-preference) {
  .ps-gate-btn::before,
  .ps-gate-btn::after {
    transition: translate 220ms cubic-bezier(0.22, 1, 0.36, 1), border-color 220ms ease;
  }
  .ps-gate-diamond {
    transition: rotate 220ms cubic-bezier(0.22, 1, 0.36, 1), color 220ms ease;
  }
  .ps-gate-btn:hover::before,
  .ps-gate-btn:hover::after,
  .ps-gate-btn:focus-visible::before,
  .ps-gate-btn:focus-visible::after { translate: 0 0; }
  .ps-gate-btn:hover .ps-gate-diamond,
  .ps-gate-btn:focus-visible .ps-gate-diamond { rotate: 45deg; }
}
.ps-gate-btn:hover,
.ps-gate-btn:focus-visible { background-color: var(--gate-tint); color: var(--ink-primary); }
.ps-gate-btn:hover .ps-gate-diamond,
.ps-gate-btn:focus-visible .ps-gate-diamond { color: var(--zone-accent, var(--accent-vermilion)); }
.ps-gate-btn:focus-visible { outline: 2px solid var(--ink-primary); outline-offset: 6px; }
.ps-gate-btn:active { background-color: var(--ink-primary); color: var(--bg-page); }
```

### 5.2 全站按钮颜色分级与反 SaaS 纪律（`refactoring-ui §2.4`）

| 控件层级 | 视觉与颜色规则 | 典型场景 |
| --- | --- | --- |
| **一级主操作（单屏唯一分区主色）** | 站内用 `ArictiaButton` 十字线框，着色严格取所在分区 4% 印色：评议/共读取**朱砂（昼 `#9E2A22` / 夜 `#F09F95`）**、讨论室取**青瓷绿（昼 `#2B665B` / 夜 `#82C2B5`）**、空房间取**素铅银灰（昼 `#4F545C` / 夜 `#AEB6C2`）**；**门廊 `/` 双门专用 `GateFrameButton`（`1px` 错位双框收拢 + `❖` 旋转 `45°` 转朱砂/窑红）**。严禁使用实心红底/蓝底大按钮。 | 扉页双门、执笔评议、空房间抽取、共读报名 |
| **二级次操作** | 同款 `ArictiaButton` 降阶至主墨 `--ink-primary` / 次墨 `--ink-secondary`，或 `1px solid var(--border-control)` 细框平钮 / 纯文字底划线链接 | 空房间 `打乱房间` / `布置房间`、讨论室发帖、切换视图 |
| **三级文字微动作与破坏性操作** | 无框文字（`--ink-muted` 或 `--ink-secondary`），悬停显底线；删除/下架/退出平时呈弱墨，仅在二次确认弹窗显朱砂警告 | 移出标本、退出登录、软删附言、取消钉住 |
| **昼夜与四案素纸切换** | 复刻 `arictia.github.io` `#theme-switcher` 12 芒双环星日 / 弦月纯矢量 SVG（`hover: scale(1.08)`、`0.4s` 转分区印色）；点击展开纯白纸笺 Popover 面板（含昼/夜切换 + 4 套素纸选项，桌面每项交互目标尺寸 `>= 24×24px`，移动端抽屉内升为 `>= 44×44px` 触控条） | 全站顶栏右侧、扉页右上角 |
| **索引签 `IndexTab` & 文本输入框** | 索引签直角无框，选中加 `2px` 分区印色底线（移动端透明热区 `>= 44px`）；输入框透明底 + `1px solid var(--border-control)` 底线，聚焦加粗为 `2px`；全站统一 `:focus-visible` `2px` 焦点环 | 个人主页五签、评议双态、表单输入 |

---

## 6. 核心共享组件与完整东京塔视觉资产管线

- **`BrandMark`**：沿用单路径阴刻飞鸟圆印 `brand-mark.svg`（实心圆 + 阴刻飞鸟负形，昼夜不反转）+「破晓 PowlShaw」横排字标，顶栏点击回 `/home`，页脚 `Colophon` 保留 `[ 返扉页 ]` 回 `/`。
- **`CycleWheel`（桌面 `>= 1024px` 正赛/活动左轴吸顶循环转轮）与 `EditionStrip`（`< 1024px` 窄屏横向选届条）**：桌面端 `CycleWheel` 硬锁竖排 `flex-direction: column` + `position: sticky; top: calc(var(--shell-total-h) + 2rem)`，7 阶无遮挡循环窗口（`[-2, -1, 0, +1, +2, +3, +4]`），最新届与首届循环接缝处落 `1px dashed var(--border-hair)` 缝标，焦点节点恒定不动（`<nav><ol>` 列表 `<Link>` + `aria-current="page"` + `↑/↓` 键切换）；`< 1024px` 切换为独立横向可滚动组件 `EditionStrip`（`>= 44px` 触控热区）。
- **`WorkIndexRow`**：纯排印无封面行，悬停浮现轻纸晕与左微标；支持第 1–9 届 `<TrackGlyph />`（`● ■ ○ ◆` 整像素内联 SVG）与第 10 届起 `'literary'` 无硬分类（行尾可附作者自拟风物轻签 `motif_tag`）。
- **`ProseFigure`**：正文受控插图；入库经 `sharp` 计算 `media_assets.is_bright`，夜间仅对 `data-bright` 亮图柔化 `brightness(0.88) contrast(0.95)`，支持作者勾选 `data-paperize` 线稿昼夜纸色化。
- **`Icon`（单色细线图标纪律与 `lucide-react` 强制封装）**：严格禁止彩色系统 Emoji 图标（如彩色锁形、火焰、图钉等）；功能区图标（私密抽屉 `12×12` 锁符、阅读眉栏、书桌工具栏）统一使用 `1.25px–1.5px` 单色矢量线描 SVG（`currentColor`、方头尖角 `square/miter`）；**业务组件严禁直接裸引 `lucide-react` 图标**（因其默认 `2px` 圆头 `round` 违背规格），必须经 `<Icon />` 包装组件统一强制覆写 `strokeWidth={1.35}`、`strokeLinecap="square"`、`strokeLinejoin="miter"`。
- **`EmptyState`（`refactoring-ui §8.4` 零数据空态原语）**：统一采用居中虚线细框 + 克制宋体说明 + 最多 1 个引导动作，空态下强制隐藏无效筛选与排序条。
- **全站视觉收束（5 档红调完整倒悬东京塔 + 飞鸟圆印 + 纯排印，零 AI 图红线）**：全站彻底退役原 16 枚公版博物/天文铜版矢量化（移除 `etching-process.mjs`、`<Etching />` 与 `wander.etching_pool`），统一由 `apps/web/scripts/build-tower-plates.mjs` 基于破晓自有 4× 透明无损 3D 昼/夜母版离线预烘焙 5 档同源红系完整轮廓（`@powlshaw/contracts` `TOWER_TONE_KEYS`：`vermilion` 正朱砂〔`/home`、`/powlshaw`〕、`lacquer` 沉漆红〔`/reading`、`/search`〕、`mist` 素绯浅朱〔`/salon` 青瓷区、`404/403`〕、`amber` 暖丹朱〔`/events` 夏活/暖色特活〕、`crimson` 冷绛红〔`/events` 冬活/冷色特活〕），零裁切零羽化模糊、两段 Lanczos3 + 边缘微锐化，输出带内容指纹的 `1x/2x/3x` 昼夜双版 `/plates/tower/tones/*.webp`（经 `next.config.ts` 命中 `/plates/*` 一年 `immutable` 缓存）；前端统一由 `<TowerPlate />`（`.ps-mode-day` / `.ps-mode-night` 零 JS 闪切、禁 `filter: invert`）渲染，其余版面回归飞鸟圆印与纯排印，严守 `CREDITS.md` 零 AI 生成图红线。
- **三仪式动效、`<ViewTransition>`、单例悬停预览卡与三大高危组件样张先行（`D75`）**：保留盖印（`320ms`）、揭面（`480ms`）与扉页「飞鸟归位」（`360–380ms`，优先 Next.js 16.4 / React 19.3 官方 `<ViewTransition>` + `<Link transitionTypes={['bird-return']}>`，降级以 `Promise + useLayoutEffect(pathname)` 桥接且严禁隐藏 DOM 持有同名 `view-transition-name`；原「翻牌 `240ms/位`」随 D73 延后）；首页封面巨数 `10` 至正赛左轴 `CycleWheel` 焦点 `10` 允许在**桌面 `>= 1024px` 且非 `prefers-reduced-motion`** 下条件挂载同名 `view-transition-name` 实现平滑归位——**硬性约束**：① 源端与目标端共享节点均必须位于同步静态壳层，严禁包裹在未决挂起的 `<Suspense>` 内部（防与 fallback 骨架错配导致 morph 失效）；② 共享文本节点须声明 `width: fit-content` 防宽高比拉伸变形，且知悉浏览器后退不携带 `transitionTypes` 时的默认回退；③ 过渡 `finished` 后必须显式将无障碍焦点路由至目标页主标题（`tabindex="-1"`）防焦点悬空；④ 窄屏卸载 `CycleWheel` 时零隐藏 DOM，样张验收出现重影即静默降级直切。`06`/`08` 桌面单层悬停作品预览卡统一采用**全局单例浮层**（`@supports` CSS Anchor Positioning 渐进增强 + 视口边缘翻转，绑定 `aria-describedby` 且严禁悬停/聚焦时移走当前键盘焦点，遵守 WCAG 3.2.1）。`prefers-reduced-motion: reduce` 下全部瞬时呈现。三大高危前端组件（`CycleWheel`+`EditionStrip`、`SilkLayer` 纯文档流 `<svg>` 缓存相对坐标 + `ResizeObserver` `120ms` 防抖、空房间 Canvas 2D 竖排 CJK 标点渲染）均须在 P1-UI 定调样张页先行隔离打样验收。

---

## 7. 验收标准

- [ ] CI `culori` 脚本自动验算 4 套素纸（`washi / porcelain / dawn / gallery`）× 昼夜两态 × 3 大分区印色（朱砂/三阶窑红、青瓷绿、素铅银灰）**及全部半透明状态令牌 alpha 合成后**的对比度，正文与文本强调色 `>= 4.5:1`、展示大字/状态图形与 `--border-control` `>= 3.0:1`；源码静态扫描强制校验 `#9E3E37` 仅现于静态装饰变量/未激活背景丝，严禁出现于任何输入框/控件边框或选中/激活态样式声明，且确认全仓零 `color-mix(in oklch, ...)`、零 `font-weight: 800`、零裸引 `lucide-react`、零孤立 `768px` 断点、**零 `/\b(?:max-)?md:/` 失效断点前缀**与零系统彩色 Emoji 图标。
- [ ] 全站中文小号标签核验通过：无任何中文字符以 `< 12px` 或 `--font-mono` 渲染，`<= 13px` 中文辅助标签全部使用 `--font-ui 500`，`ArictiaButton` 与 `GateFrameButton` 为 `14px` 衬线 `500` + `:focus-visible` `2px` 外焦点环（且门廊 `GateFrameButton` `❖` 悬停/聚焦旋转 `45°` 并遵循 `prefers-reduced-motion`）；`build-fonts.mjs` 产物包含 `"Noto Serif SC"` / `GenRyuMin` / `LXGW WenKai Screen` / `Newsreader` / `JetBrains Mono` 与 `PS-CJK-Punct-*`（`halt/vhal/chws/kern` 表完整），首屏 `<link rel="preload">` 严格 `<= 3` 枚。
- [ ] 切换 4 套素纸（`data-paper`）与昼夜模式（`data-theme`，首次默认跟随 `prefers-color-scheme`）在关闭 JS 与开启 JS 刷新时均无白屏闪烁（FOUC），在 `/home`、`/powlshaw`、`/reviews`、`/wander`、`/salon`、`/lab` 间跳转时大底色温零跳变、`CLS <= 0.01`。
- [ ] Playwright 验证 `390px` 移动端、`1024px` 桌面端与 `1440px` 宽屏下 `58px` 顶栏（昼夜/素纸 Popover 目标 `>= 24×24px`、`个人ID▾` 超 8 字省略零换行）、移动纸面抽屉、`48px` 内书单栏沉浸报头（`sticky + transform` 上收与动态 `scroll-margin-top` 精准）、`--measure-book` 在 `390px` 零水平溢出、点格子与触控按钮 `>= 44×44px` 热区、键盘焦点环及 `prefers-reduced-motion: reduce` 全部达标；`zone-tokens.ts` 构建断言拦截 5 色区以外的未登记令牌覆盖。
