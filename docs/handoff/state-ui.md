Status: approved (2026-12-09)

# PowlShaw（破晓）UI 工作树阶段状态指针（`powlshaw-ui` · `feat/ui`）

> 规格真源：`docs/superpowers/specs/v6/00-master.md` – `10-legacy-migration.md`（V6.0 终审定稿，含 `D76–D85` 优先修订）
> 执行契约：`docs/handoff/CARBON-EXECUTION-SPEC.md`


## 2026-12-13 更新

当期双入口保留筹备和零稿活动，往期按归档列出。管理台按权限显示操作，工作室支持草稿重开、中文链接、逐场投稿和撤回。新增批量代收、笔名管理、主页资料编辑、月窗头像与展厅 FOLIOS。评议支持丝线图、点阵、读本和署名选择。

Chrome 本地生产预览已走查活动切换、共读恢复、笔名与多投、三篇 DOCX 代收认领、头像、展厅空态与首次发表、评议交互。走查使用合成数据。最终门禁与覆盖范围见 docs/superpowers/plans/2026-12-13-admin-renewal.md。以下保留历史状态。

---

## 1. 当前工作树与分支状态

- **工作树**：`e:\Tzimtzum\powlshaw-ui`（分支 `feat/ui`）
- **基线同步**：`feat/ui` 已对齐 `main` 最新合流提交 `c27d8bf`（含 Wave 1 洁净历史真库 `v6-clean.db`、Wave 2 安全加固与 P6 讨论室后端、每请求 CSP Nonce 且 `PENDING_UI_HANDOFF_ROUTES` 清零、以及 Wave 3/4 初建），本轮补齐全部 P6 讨论室交互、划线转入 `NOTES`、桌面锚点悬停预览与合订本全站四入口 / `Paged.js` / EPUB 3.0 / 骑马钉收口，直连全部真实 `@/server/*` 与 `/api/*`，零 Mock。
- **前置已保留重资产与拍板项**：
  - 5 款开源字体分片与 `PS-CJK-Punct-*`、5 档红调完整倒悬东京塔预烘焙管线（`build-tower-plates.mjs` + `TowerPlate` 直接消费 `@powlshaw/contracts` `TowerToneKey`）与 `CREDITS.md`（原 16 枚公版铜版资产、`Etching.tsx` 与 `etching-process.mjs` 已彻底清除）；
  - `方案 F1+ · 朔望同圆`（全站昼夜默认常驻 `E3 R=370` 破月残月，悬停/聚焦蚀影转为 `F1+ R=286` 舒展日轮、离开回残月；天体采用「绛绯晚霞」昼 `#9E262B` / 夜 `#C4545A`；页脚奥付精简为墨鸟朱月 + 版权声明；`/home` 编目板块采用顺纸微沉 `--bg-panel` + 顺纸墨阶 `--bg-panel-hover` + 上下 `10%` 细线）；
  - `/home` 锁死 3D 倒悬东京塔与 `L2` 刺线不遮字轨道（`1d81d02`，本阶段仅补齐 `<ArictiaButton>` 复用与 `12px` 字数标签 Layer 0 合规）；
  - Round 2/3 拍板 `sw-theme-eclipse`（先锋日蚀双环 / 残月刻弧）作为 `DayNightPaperPopover` 触发图标。

---

## 2. 阶段完成清单

### 【P1】V6.0 设计系统增量升级、五色区白名单、`arictia` 原语与三大高危组件 Prototype-First — **DONE**

1. **样式令牌与五色区注册表**：
   - `apps/web/src/styles/tokens.css`：四案可切换素纸（`washi / porcelain / dawn / gallery`）× 四夜墨砚、3 分区 4% 印色（含夜间三阶窑红 `#F09F95 / #CC6258 / #9E3E37`）、集中化 `in oklab` 半透明状态/纸晕令牌（`--surface-mark-*`、`--border-mark-done`、`--surface-bubble-drop*`、`--surface-diff-*`、`--halo-accent`）、`@theme inline` 显式锁 `640 / 1024 / 1280` 断点并设 `--breakpoint-md: initial`、`--measure-book: min(100%, clamp(32em, 40em, 720px))`、`"Noto Serif SC"` 首位衬线栈与 `--font-en`。
   - `apps/web/src/styles/globals.css`：清除遗留 rebase 冲突标记与 `!important`，精修 `.ps-gate-btn` / `.ps-arictia-btn`、`.ps-diff-del/.ps-diff-ins` 双编码、`.ps-paper-popover` `@supports (position-area: block-end)`、`(book)` `sticky + transform` 上收与 `prefers-reduced-motion: reduce` 完整特异性降级。
   - `apps/web/src/config/zone-tokens.ts`：实现 `@powlshaw/contracts` `ZoneTokenSpec` 五色区白名单（`core / prologue / salon / wander / works`）并启用模块级完整性断言 `assertZoneTokensIntegrity()`。
2. **Layer 0 对比度与源码静态扫描器**：
   - `apps/web/scripts/verify-tokens-contrast.mjs`：`496` 项 `culori` 对比度断言（4 素纸 × 昼夜 × 3 表面 × 3 分区印色 + 全部半透明令牌 OKLab alpha 合成）+ `60` 份源码静态扫描（零 `in oklch`、零 `font-weight: 800`、零裸引 `lucide-react`、零 `768px`、零 `/\b(?:max-)?md:/`、零彩色 Emoji、零发黄和纸、零组件裸写 `rgba`、零 `!important`、严禁 `#9E3E37` 误用交互边/激活态、1:1 五色区校验）。
3. **共享原语与双壳层升级**：
   - 移除 `FactionGlyph`（`D73`）、`ThemeToggleButton` 与 V5 `BookThreeColumnWorkbench`；
   - 升级 `TrackGlyph`（兼容 `'literary'`）、`Stamp`（去除延后 `canon`/`apocrypha`）、`WorkIndexRow`（支持 `motifTag`、零 `md:`）、`BookTitleBlock`、`Colophon`、`Icon`（名称注册表封装 `lucide-react`，强制 `1.35px square/miter`，业务文件零裸引）；
   - 新增 `ArictiaButton`、`DayNightPaperPopover`（原生 `popoverTarget` + `popover="auto"` + Anchor Positioning 渐进增强，保留 `ThemePaperPopover` 别名）、`EmptyState`、`MarginBubbleDrop`（`20px` 圆滴 + 触控 `>= 44×44px`）、`CycleWheel`、`EditionStrip`、`RouteHeadingFocus`；
   - 升级 `(editorial)` `EditorialHeader`（`58px` 单层轻透顶栏、`ps_logged_in=1` `useSyncExternalStore` 零访客请求 `个人ID▾`、`/lab` 无下拉、`< 1024px` 隐藏 `POWLSHAW` 副标与右侧纯白抽屉）与 `(book)` `BookShellFrame`（四案素纸单栏黄金书页、`sticky + transform` 上收同步 `--shell-visible-h`）。
4. **三大高危前端组件 Prototype-First 签收（`D75`）**：
   - ① `CycleWheel` ⇄ `EditionStrip` + `/specimen` ⇄ `/specimen/wheel/[edition]` 封面巨数 `10` 条件 `<ViewTransition>`（两端静态壳零挂起 `<Suspense>`、`width: fit-content`、`< 1024px` 彻底卸载零隐藏 DOM、`↑/↓` 键盘焦点保活与跨页 `RouteHeadingFocus` 路由焦点）；
   - ② `SilkLayer` 纯文档流 `<svg>`（`apps/web/src/components/reviews/SilkLayer.tsx`：批量 `offsetTop/Left` + `120ms` `ResizeObserver` 防抖、零 `<canvas>`、零滚动回流，昼 `#B2342C` / 夜 `#CC6258` 激活轨 + 静态装饰底丝）；
   - ③ 空房间 Canvas 2D 竖排 CJK 标点导出（`apps/web/src/lib/ui/empty-room-export.ts`：`await document.fonts.ready` + 直调 `@powlshaw/contracts` `layoutVerticalCjkText` 输出 `1920×1440 2x` PNG）。

---

## 3. 验证与终审结论

- **真机四视口验收（`http://localhost:3010` 生产包，内置 `browser` 子代理 + 宿主 `BROWSER_HOST_FACTS` 截屏核验 + Edge Playwright 数值断言）**：
  - `390×844` / `1024×768` / `1280×800 ([A+ 21px])` / `1440×900` 全视口零水平溢出（`scrollWidth <= clientWidth`）、`smallZh = 0`、`CLS = 0`（`<= 0.01`）；
  - 4 套素纸 × 昼/夜 `8/8` 精确背景色匹配；`--shell-visible-h` 移动端上收 `0px` / 桌面端上收 `34px`；`SilkLayer` 滚动前后重测次数零增长；`prefers-reduced-motion: reduce` 生效；
  - 零浏览器控制台错误。
- **自动化门禁**：
  - `node apps/web/scripts/verify-tokens-contrast.mjs` — `0` 违例（`496` 对比度检查 + `60` 文件静态扫描 + `5` 色区）；
  - `pnpm verify` — Prettier / ESLint (`--max-warnings 0`) / TypeScript / `111/111` Vitest / `db:fk-check` 全绿；
  - `pnpm build` — Next.js `16.4.6` (Turbopack + `cacheComponents: true`) + `phase0-csp.mjs` SHA-256 脚本白名单全绿。
- **`ff-review` + `ui-a11y` 双视角终审**：`0 P0`；检出的 9 项 `P1` 及高价值 `P2`（含 `CycleWheel` 键盘保活/外环对比度/字重下限、`EditorialHeader` & `BookShellFrame` `inert` 隐藏交互、`DayNightPaperPopover` 焦点回弹守卫、`prefers-reduced-motion` 特异性、`zone-tokens` 1:1 校验）已全部清零。

---

### 【P2】个人主页（`(editorial)`）、上传工作台（4 套皮肤分组）与单篇阅读页（文末四向回链） — **DONE**

1. **Sol P0 UI 放行项收口 & 共享基础升级**：
   - `apps/web/src/styles/globals.css`：为 `.work-skin-canvas` 补齐 `overflow: clip; contain: layout paint;`（关闭 `sol-rework-ticket.md` P0 UI 放行项 #2）；新增 `[data-shell="editorial"]:has([data-shell="editor-studio"])` 纯 CSS 顶栏/底栏隐藏规则（零 FOUC/CLS）；补齐 `.ps-arictia-btn` 在 `< 640px` 的 `44×44px` 最小热区；引入 `src/styles/presets/index.css`。
   - `apps/web/src/styles/presets/*.css`：落地全部去拟物化 `8+2` 装帧预设（`classic-book`、`ancient-sidenotes`、`quiet-poetry`、`dossier-archive`、`typewriter-mono`、`red-hash-manuscript`、`stage-script`、`parallel-columns`、`multimodal`）与 6 斜杠实验块样式（`experimental-blocks.css`）。
   - `apps/web/src/lib/ui/`：新增 `bindery-basket.ts`（`ps:bindery:basket` 上限 50 篇）、`reader-prefs.ts`（双层 `ps:reader:standard_paper` + 单篇覆写）、`text-diff.ts`（CJK 词级 LCS Diff）、`studio-idb.ts`（IndexedDB 本地草稿保护）、`client-pathname.ts`（零顶层布局 `usePathname` 阻塞）。
   - `apps/web/src/config/site-copy.ts`：保持 `SITE_COPY` 与 `@powlshaw/contracts` `CopyOverrideKey` 1:1 锁定，新增独立冻结导出 `P2_UI_COPY` 收口 P2 全部新增微文案；`apps/web/src/components/primitives/Icon.tsx` 扩充编辑器/管理台单色图标注册表；`EditorialHeader.tsx` 接入真实 `POST /api/auth/logout` 并在 `/desk/editor*` 自动隐去；`BookShellFrame.tsx` 接入双层标准纸本偏好并加固移动端 `>= 44×44px` 热区；`verify-tokens-contrast.mjs` 精修 `md:` 正则消除后端对象键 `md: "text/markdown"` 误报。
2. **Tier-B `flash` 子代理交付（主脑全量审阅 diff 与门禁验证通过）**：
   - 认证与单层评论：`apps/web/src/components/auth/AuthForms.tsx`、`apps/web/src/app/(editorial)/{login,register,reset-password}/page.tsx`、`apps/web/src/components/book/WorkCommentsSection.tsx`（含 `normalizeSafeNextPath` 防开放重定向、密码明暗切换、`/heimu` 黑幕交互、盲审 `#阶段编号` 显式勾选与单层回复/软删占位）。
   - 工作台与历史笔名认领：`apps/web/src/components/desk/{DeskOverviewClient,ClaimsFormClient}.tsx`、`apps/web/src/app/(editorial)/desk/{page.tsx,claims/page.tsx,claims/actions.ts,_data.ts}`、`apps/web/src/app/(editorial)/authors/me/page.tsx`（作品与草稿列表、15 分钟撤回二次确认、名下笔名卡片、历史笔名检索认领含 `strictly_isolated` 选项、自助改密）。
   - 社团管理台：`apps/web/src/components/desk/AdminConsoleClient.tsx`、`apps/web/src/app/(editorial)/desk/admin/page.tsx`（招新邀请码签发与复制、历史认领审批、成员角色/状态与 15 分钟一次性重置口令、D22 作品转入内部馆藏二次确认）。
3. **Tier-A 主脑精雕**：
   - **上传与装帧工作台（`/desk/editor*`）**：`apps/web/src/app/(editorial)/desk/editor/{layout.tsx,page.tsx,[id]/page.tsx,actions.ts}`、`apps/web/src/components/studio/{tiptap-extensions.ts,StudioSkinDrawer.tsx,WorkStudioEditor.tsx}`——嵌套子布局隐藏外刊 `58px` 顶栏、Tiptap 3 集成 6 斜杠实验块、`[En]` 外文标定、`motif_tag`（`<= 16` 字）、`.docx`/`.md` 拖入导入、多章排序、IndexedDB + `work_drafts` 双层自动保存与离线/409 冲突提示、表层 4 套直觉推荐皮肤分组直达全部 `8+2` 预设、自由 CSS PostCSS 实时沙盒告警与默认关闭的 `shareCustomCssSource` 显式开关、朱砂 `<del>` 删除线 + 青瓷 `<ins>` 底划线形色双编码快照 Diff 与回滚。
   - **单篇阅读页（`app/(book)/works/[slug]*`）**：`apps/web/src/app/(book)/works/{_loader.ts,[slug]/page.tsx,[slug]/[chapterSlug]/page.tsx}`、`apps/web/src/components/book/{WorkReadingClient,WorkBacklinksBar,PdfSpreadViewer,LongGalleryViewer}.tsx`——`8+2` 预设、`pdf_spread` 禁脚本沙盒（`isEvalSupported: false, enableScripting: false`）、双层 `[标准纸本]` 逃生阀、仅 `rawCustomCssSource !== null` 时渲染只读 `[查看装帧源码]` 抽屉并调用 `extractCustomCssArtistNote` 展示首段 `/* 装帧手记 */`、文末「四向静默互文回链」（空项隐藏）+「卷内前后邻篇 + `✜ 随机串门`」与单层评论区。
   - **个人主页（`app/(editorial)/authors/[slug]`）**：`apps/web/src/app/(editorial)/authors/[slug]/page.tsx`、`apps/web/src/components/editorial/AuthorProfileClient.tsx`——纯无状态 `'use cache'` + `cacheTag('author:' + slug)`、五签切换、`28×28px` 柔和纸墨/微朱砂点格子（外层 `45×45px` 透明热区、点击展开轻卡含氛围词与本人原位补写随手记）、`12×12` 单色 SVG 锁符按需私密抽屉（`ps_logged_in=1` 匿名零请求）、`max-w-[560px]` 信笺提问箱、空态隐藏多余筛选/图例。

### P2 真机验收与门禁结论

- **内置 `browser` 子代理 + Playwright 四视口实机验收（`http://localhost:3010` 本地播种真库 `seed-local.ts`）**：
  - 未登录 `/authors/lin`、`/authors/shen`、`/authors/lin-alias` 对 `/api/private/*` 请求数严格为 **`0`**；`/authors/lin-alias` 零关联马甲链接；`/authors/shen` 点格子实测 `28×28px` / 热区 `45×45px`，轻卡展示 `灯下`/`重读` 与随手记；`/authors/lin` 提问箱容器宽 `560px`；
  - `/works/lanterns-at-dawn` `.work-skin-canvas` 计算样式 `isolation: isolate; overflow: clip; contain: layout paint; z-index: 0`，`elementFromPoint` 验证高危 `z-index` 装帧绝不遮挡 `.ps-system-ui` 眉栏；`[标准纸本]` 剥离/恢复 `<style>` 正常；`1280×800` 连点 `[A+]` 至 `21px` 零溢出；
  - 登录 `lin` 后：`/authors/lin` 渲染 `12×12` 单色 SVG 锁符 `私密抽屉`；`/works/lanterns-at-dawn` 渲染 `[查看装帧源码]` 抽屉并展示首段手记 `作者手记：灯影偏左，请勿居中。`；`/desk` 列表、`/desk/claims` 搜索检出 `old-pen`、`/desk/editor/[id]` 隐藏外刊 `58px` 顶栏 + 4 套皮肤分组直达 `8+2` 预设 + `shareCustomCssSource` + 6 斜杠实验块 + `.ps-diff-del`/`.ps-diff-ins` 词级 Diff 全通；登录 `admin` 后 `/desk/admin` 四签全通；
  - `390×844` / `1024×768` / `1280×800 ([A+ 21px])` / `1440×900`（× 4 套素纸 × 昼/夜 × `prefers-reduced-motion: reduce`）全矩阵 **`noOverflow = true`、`smallZh = 0`、`CLS = 0`（`<= 0.01`）**，移动端按钮热区全部 `>= 44×44px`。
- **自动化门禁**：
  - `node apps/web/scripts/verify-tokens-contrast.mjs` — **`0` 违例**（`520` 对比度断言 + `198` 源文件静态扫描 + `5` 色区）；
  - `pnpm verify` — Prettier / ESLint (`--max-warnings 0`) / TypeScript / `34 文件 / 919 例` Vitest（含 Sol P1/P2 红队）/ `db:fk-check` 全绿；
  - `pnpm build` — Next.js `16.4.6` (`cacheComponents: true` + Turbopack) + `phase0-csp.mjs` SHA-256 脚本白名单全绿。
- **跨端平台契约备忘（供 `main` / Core 下个契约窗口跟进，未越界私改只读文件）**：
  1. **动态 SSR 路由生产 CSP Nonce**：冻结的 `apps/web/next.config.ts` 与 `apps/web/scripts/phase0-csp.mjs` 仅将构建期静态 `.html` 壳中的 Flight 脚本哈希写入 `script-src`，在 `next start`（`NODE_ENV=production`）下访问动态 DB 路由（`/authors/[slug]`、`/works/[slug]`、`/desk*`）时，浏览器会拦截 Next.js 按请求生成的动态 Flight `<script>` 导致 React #412；需在后续 `main` 契约窗口由 `src/proxy.ts` 为动态响应下发 per-request CSP `nonce`（开发模式 `next dev` 下 `script-src` 放行 `'unsafe-inline'`，本次已据此完整通过真机交互验收）。
  2. **合流提醒**：由于开工时 `main` 尚停留在 `v6.0.0-p1`（`f891fcf`），本分支已在 `powlshaw-ui` 无冲突变基至 `feat/core`（`f0ae086`）；待主控将 `feat/core` 合入 `main` 后，再合入 `feat/ui` 将零冲突平滑快进/合流。
  3. **多章独立章目写接口**：当前 Core P2 提供作品级 `publish` 与按章 `draft` 接口，新建/重排本地草稿章目已于前端提示并暂存 IndexedDB，待后续 Core 补齐章目 CRUD 端点即可直连落库。

---

## 4. 阶段完成清单（续）

### 【P3】门廊 `/`、季刊首页 `/home`、空房间 `/wander`、全站检索 `/search`、合订本底座、管理台与字体/页脚焕新 — **DONE**

1. **字体体系焕新与原语升级（主创亲审拍板）**：
   - **朱雀仿宋替代霞鹜文楷**：引入官方开源 SIL OFL 1.1 `ZhuqueFangsong-Regular.ttf`（v0.212，TrionesType），升级 `apps/web/scripts/build-fonts.mjs`、`apps/web/assets/CREDITS.md`、`tokens.css` 与 `empty-room-export.ts` / `WorkReadingClient.tsx` / `WorkStudioEditor.tsx`，生成自托管 WOFF2 分片与同源锐利明朝 `PS-CJK-Punct-Fangsong`（保留完整 `GSUB/GPOS` `halt/vhal/chws/kern`），彻底清除霞鹜文楷；
   - **封面巨数与增强动效**：`EditionNumeral.tsx` 改用 `Georgia / Newsreader` `font-normal (400)` 且上限压回 `9rem`；`ArictiaButton` 强化左向右朱砂墨晕扫掠 + 极细内双框 + `✥` 轻旋 `90°` 动效，新增 `.ps-spine-action` 书脊刻线次钮；`PaperSchemePopover` 及移动端抽屉素纸切换器取消纸名文字改为纯纸页图样；
   - **零重复双层页脚 `Colophon.tsx`（参考 `gilatod.art`）**：取消 `line1`/`line3`，上层不对称双栏（左：`破晓写作组 · EST. 2017` + 墨鸟朱月圆印 + 版权声明；右：`联系方式` → `E-mail：DZxyaoism@outlook.com` + `QQ群：621635432`），下层底条（`© 2017–2026 「破晓 · PowlShaw」` + 4 枚无框 `1.35px` 单色图标：邮箱 / 关于破晓 / RSS / 返扉页）；
   - **全站主创对齐文案与动态覆写消费**：`apps/web/src/config/site-copy.ts` 新增 `PROLOGUE_CURATED_EPIGRAPH_POOL`（100% 对齐《抽取库.txt》12 句）、`CALVINO_CLOCK_FALLBACK_LINES`（卡尔维诺《如果在冬夜，一个旅人》10 句）与 `P3_UI_COPY`，全站「风物轻签 → 标签」、「建书篮 → 订书机」，新增 `apps/web/src/lib/ui/site-copy-server.ts`（`'use cache'` + `cacheTag('site-copy')`）使 `/desk/admin/copy` 覆写实时生效；修复 `PaperDialog` `m-auto` 居中与 `PaperButton` 图标方括号间距。
2. **Tier-B `flash` 子代理交付（主脑全量审阅 diff 与实机验收通过）**：
   - `/desk/admin/copy`（`app/(editorial)/desk/admin/copy/page.tsx` + `AdminCopyClient.tsx`）：全站 `CopyOverrideKey` 覆写编辑、门廊 12 句短句库管理（自动归一引号前缀 + 双墨阶实时预览）与门廊隐藏音轨配置（V6 终审纯文字白立方无铜版池）；
   - `/desk/admin/bulletins`（`app/(editorial)/desk/admin/bulletins/{page.tsx,actions.ts}` + `AdminBulletinsClient.tsx`）：首页公告手风琴 CRUD（对接 `saveBulletinAction` / `deleteBulletinAction`）与 `《关于破晓》` 页面正文自由编辑（管理员验库读写 `site_settings['about.charter_md']` 并失效 `about` 标签）；
   - `AdminConsoleClient.tsx`：顶栏接入两处新管理台直达入口。
3. **Tier-A 主脑精雕**：
   - **门廊 `/`**（`app/(prologue)/page.tsx` + `PrologueInteractiveEpigraph.tsx`）：直连 `getPrologueCachedData()`，值比对识别未自定义库回退 `PROLOGUE_CURATED_EPIGRAPH_POOL`（解决 `'use cache'` 反序列化数组引用不等问题），CSS 渲染浅墨 `“哦，对了，”` + 主墨后半句，`PROLOGUE_EPIGRAPH_INIT_SCRIPT` 首帧前同步切句 + `useSyncExternalStore` 接管 `240ms` 淡入切句，`GateFrameButton` 双门触发 `<ViewTransition>` 飞鸟归位，角落羽毛隐藏音轨《白鸟过河滩》（`0.28` 音量 / `800ms` 渐入淡出）；
   - **季刊首页 `/home`**（`app/(editorial)/home/page.tsx` + `HomeEditorialExperience.tsx` + `HomeEditionNumeral.tsx` + `LiteraryClockWidget.tsx`）：保留锁死 3D 倒悬东京塔 + `L2` 刺线不遮字骨架与 `H-02` 槽位、可自由拟定眉题（现默认 `破晓·PawlkMon Going`）、桌面 `>= 1024px` 条件 `<ViewTransition>`（禁嵌挂起 Suspense、`w-fit`、`RouteHeadingFocus`）、三行动钮（`阅读当期作品` / `评议区` / `提问箱`）、无标签纯留白实时文学时钟（`GET /api/literary-clock` + 卡尔维诺 10 句仅留时间兜底）、真实历史库近期新作（`暂无` 空态）、**方案 B「十年合轴编年表」（2026→2017）**与原生 `<details>` 公告手风琴（`暂无` 空态）；
   - **空房间 `/wander`**（`app/(editorial)/wander/page.tsx` + `EmptyRoomClient.tsx`）：素铅银灰 4:3 纯文字白立方、眉题「一间不属于自己的房间」去导语、空房完全留白、顶栏顺序 `抽取 → 布置房间 → 打乱房间` + 轻量池子过滤（`全站随机 / 作品摘句 / 评议金句`）+ 无字图标手写纸片/微点阵开关、满 24 枚即时提示、四轴标本栏（底材/字阶/墨色纯图标无文字 + `横排/竖排/复位/固定/连线/移出`，`< 1024px` 底部抽屉）、桌面边角拖拽旋转微柄 + 空白框选多移 + 键盘 `Tab`/方向键微移/`Delete`/`Esc`、底部「碎纸袋」（`拼贴`/`溯源`）、`await document.fonts.ready` + `layoutVerticalCjkText` 2x PNG 明信片导出 + `serializeEmptyRoomJsonCanvas` `.canvas` 导出 + `<= 2000` 字符 `#room=` 分享链接往返复原；
   - **全站检索 `/search`、`⌘K/Ctrl K` 弹窗与「订书机」合订本底座**（`SearchModal.tsx`、`EditorialHeader.tsx`、`SearchDirectoryClient.tsx`、`search/{page.tsx,actions.ts}`、`book-anthology-epub.ts`、`saddle-stitch-pdf.ts`、`bindery/print/page.tsx`、`BinderyPrintClient.tsx`、`print-a5.css`）：跨平台 `⌘K`/`Ctrl K` 实时检索弹窗、AO3 包含/排除多维筛选（`标签` / 赛道 / 届次 / 作者 / 字数 / 排序 / 目录与编年双视图）、免登录 `订书机` 底部坞（空态隐藏、避让安全区）与纯前端 EPUB 3.0（并发锁死 3）/ A5 印刷排版层 / A4 双面骑马钉 PDF 重排；
   - **`/about` 与 `404`/`403` 异常页**：`/about` 自由改写默认留空（`'use cache'` + `cacheTag('about')`）；`404` 定稿 `从陡壁悬崖上探出身躯`（`进入空房间 · 返回首页`），`403` 定稿 `门不能从这一侧打开`（`受邀成员登录 · 返回首页`）。
4. **`sol-rework-ticket.md` 涉 UI 放行项定向修复**：
   - `#2`（P0 `.work-skin-canvas` containment）：已于 P2 落地，本轮复核保留；
   - `#6`（P0 系统装帧/Heimu 级联隔离与键盘揭示）：`globals.css` 顶层声明 `@layer workskin;` 且 `WorkReadingClient.tsx` 将作者装帧 CSS 包入 `@layer workskin { ... }`（低于未分层系统样式），同时为正文 `.ps-block-heimu` 自动补齐 `tabIndex="0"`、`role="button"`、`aria-pressed` 与 `Enter`/`Space` 键盘揭示；
   - `#7`（D75 公共源码抽屉）：UI 已无条件凭 `rawCustomCssSource !== null` 渲染，待 Core 提交工作树内 `reading.ts` 修复后即可在访客态联验；
   - `#8`（更新请求 `expectedVersion`）：已复核 `WorkStudioEditor.tsx` 既有作品发布与草稿保存全路径均携带 `expectedVersion` / `baseVersion`；
   - `#9/#10/#11/#12`（UI 缓存标签依赖）：`apps/web/src/app/(book)/works/_loader.ts` 为公开作品页补挂 `CACHE_TAGS.salon()`，`apps/web/src/app/(editorial)/authors/[slug]/page.tsx` 动态绑定页面引用作品的 `CACHE_TAGS.work(slug)`（上限 120 条，严格守 Next 16 单次 128 上限）。

### P3 真机验收、门禁结论与跨端备忘

- **真实十年历史库（`migration-bundle-v2` 685 作品 / 693 作者 / 10 届活动 / 685 FTS5 行）实机四视口验收**：
  - 内置 `browser` 子代理（核对 `BROWSER_HOST_FACTS` 与真实截屏）+ Edge Playwright 几何矩阵：`390×844` / `1024×768` / `1280×800 ([A+ 21px])` / `1440×900` 全路由 **`noOverflow = true`、`smallZh = 0`、`CLS = 0`（`<= 0.01`）**，4 素纸 × 昼/夜 `8/8` 色值精确匹配；
  - 实测通过：门廊《抽取库》12 句双墨阶切句、纯图样素纸切换、`/home` 十年合轴编年表与实时公告手风琴保存生效、`/wander` 抽取→拼贴→竖排无裁切→2x PNG 导出→`#room=`（`760` 字符）重载 1:1 复原、`/search` 685 篇筛选与「订书机」、`/desk/admin/copy` 与 `/desk/admin/bulletins` 读写、`/about` 留白与 `404` 异常页。
- **自动化门禁**：
  - `node apps/web/scripts/verify-tokens-contrast.mjs` — **`0` 违例**（`520` 对比度断言 + `238` 文件静态扫描 + `5` 色区；豁免服务端浅底 OG 静态图生成文件 `src/server/seo/og*.ts` 的 `#9E3E37` 印章色）；
  - `pnpm format:check` / `pnpm lint` (`--max-warnings 0`) / `pnpm typecheck` / `pnpm db:fk-check` — **全部 0 报错通过**；
  - `pnpm test` — **`47 / 48` 文件、`1,133 / 1,137` 用例通过**（唯一 4 条红灯为 `tests/sol-redteam/p2.defensive.test.ts`，对应 `powlshaw-core` 工作树内尚未提交的 3 个后端点修文件，属 UI 写权禁区）；
  - `pnpm build` — **Next.js 16.4.6（Turbopack + `cacheComponents: true` + 57 条路由）+ `phase0-csp.mjs` SHA-256 白名单，退出码 `0` 通过**。
- **跨端 Core 缺陷与契约备忘（未越界触碰后端写权禁区，请 Core 跟进）**：
  1. **`import-bundle.ts` vs `search.ts` 公开检索 `visibility_scope` 不一致（实机联调发现）**：`apps/web/scripts/import-bundle.ts` 向 `search_documents` 写入 `visibility_scope = 'published'`，而 `apps/web/src/server/queries/search.ts` 查询条件过滤 `visibility_scope = 'public'`，导致 685 篇迁移作品在 `GET /api/search` 均返回 `0` 命中（`publicScopeCount = 0`）。请 Core 在 `powlshaw-core` 统一两边枚举值后重导本地库。
  2. **`powlshaw-core` 未提交 P2 点修**：`author-profile.ts`、`adjacent.ts`、`audience-restriction.ts`、`reading.ts`（含 D75 公共源码抽屉放开）仍在 `powlshaw-core` 工作树未提交；待 Core 提交合流后，`feat/ui` 变基即可让 `p2.defensive.test.ts` 4 条用例一并转绿。

---

### 【P4】Core UI 核验对齐、正赛与活动循环转轮、独立评议 `/reviews`（悬链红丝 ⇄ 书评读本 + 自由署名写评）、和纸提问箱与 `/desk/curator` 编务台 — **DONE**

1. **`powlshaw-core` UI 核验对齐与共享原语底座（W0）**：
   - **架构 A `instant = false` 收口**：同步 `(prologue)/page.tsx`、`(editorial)/home/page.tsx`、`(editorial)/wander/page.tsx` 添加 `export const instant = false;`；为 `(editorial)/about/page.tsx` 及全部 P4 新建路由（`/powlshaw*`、`/events*`、`/reviews*`、`/desk/curator*`）统一施加外层 `await connection()` + `export const instant = false;`（保留内层 `'use cache'` 数据缓存与标签），消除 ISR 重生成后的 Flight inline 哈希失配风险；按约定暂保留 `/login`、`/register`、`/reset-password`、`/specimen`、`/_specimen`、`/specimen/wheel/1..10` 原状以兼容 Core 未合流的 `PENDING_UI_HANDOFF_ROUTES` 精确集合断言；
   - **清理深路径导入**：`apps/web/scripts/build-tower-plates.mjs` 去除跨包相对深导入，改用 `@powlshaw/contracts`；
   - **共享原语与微文案**：`apps/web/src/config/site-copy.ts` 保持 `SITE_COPY` 与 `CopyOverrideKey` 1:1 锁定不变，新增冻结导出 `P4_UI_COPY` 收口全阶段微文案；`globals.css` 新增 `::highlight(ps-citation)`、`ps-vertical-short-review`（同主衬线字体竖排）、`.ps-hover-preview`（`@supports (position-area: block-end)` + `@starting-style` + `prefers-reduced-motion`）、`.ps-matrix-wrap`（吸顶行列头）与细横向滚动条；新建 `apps/web/src/lib/ui/custom-highlight.ts`（`TreeWalker` + `CSS.highlights` 无 DOM 破坏三段式锚点高亮与降级）、`review-draft-idb.ts`（IndexedDB 断网草稿保护）与 `apps/web/src/components/editorial/WorkHoverPreview.tsx`（桌面 `@media (pointer: fine)` 全局单例作品悬停预览，`role="tooltip"` + `aria-describedby`，绝不抢焦点、绝不递归）。
2. **Tier-A 主脑精雕**：
   - **正赛 `/powlshaw*` 与活动 `/events*`**（`app/(editorial)/_lib/events-data.ts`、`powlshaw/{page,[edition]/page}.tsx`、`events/{page,[slug]/page}.tsx`、`components/events/EventVolumeClient.tsx`）：`>= 1024px` 左 3 栏吸顶竖排无遮挡 7 阶循环转轮 `CycleWheel`（正赛 `10/09` 阿拉伯巨数 + 条件 `<ViewTransition>`、活动 `冬²⁵` 节令巨字与年份上标、少于 7 项自动去重不重复渲染、首尾 `1px dashed` 接缝标、`↑/↓` 键盘切换），`< 1024px` 彻底卸载 `CycleWheel`（DOM 计数 `0`）并挂载独立横向 `EditionStrip`（热区 `>= 44×44px`）；右 9 栏抬升纯白书页连续连卷（零轮次 Tab，严守 Phase B 去图标纯排印并按赛道极简分节，兼容第 1–9 届奇幻/科幻/外场与第 10 届 `'literary'` 无硬分类主赛道，`?edition=` 兼容 `/home` 十年编年表跳转，支持整卷一键入订书机、可选卷尾 `talkSummaryThreadId`「本届/本期创作谈纪要 ↗」、归档勘误尾注与 `#askbox`）；
   - **独立一级评议 `/reviews` 与 `/reviews/[eventSlug]`**（`app/(editorial)/reviews/{_data,page,[eventSlug]/page,[eventSlug]/actions}.ts`、`components/reviews/{ReviewWorkspaceClient,ReviewComposerPanel,ReviewSilkCanvas,ReviewBookReader,ReviewCrossMatrix}.tsx`）：
     - `/reviews` 总览页按「正赛评议 / 活动评议」倒序呈现篇数、评议数与重评 `◉` 数；
     - `/reviews/[eventSlug]` 采用缓存静态页眉 + 等高 `<Suspense>` 动态流（`400ms` 延迟纯排印 `正在取卷……`、`CLS = 0`）；桌面 `>= 1024px` 默认 2D 悬链红丝展卷（复用 P1 签收的 `SilkLayer` 纯 `<svg>`，0 `<canvas>`，0 滚动回流，`120ms` `ResizeObserver` 防抖；历史无绑定评议按公开展示名聚轨点亮跨篇星轨，夜间激活取 `#CC6258`、重评 `60–85` 字摘句、中评直出原文、`<= 36` 字极短评同主衬线字体可一键切「全部横排」，大场次支持 30 篇分段「继续展卷」）；`< 1024px` 默认无套框书评读本（顶部高频引述段落静默提示、桌面 `WorkHoverPreviewScope` 单例轻悬停预览、`J/K` 跳篇在输入框豁免、截稿前未评折叠同僚评语并支持原位手动展开、无评分筛选器、附议防重入锁、单层附言 `> 3` 条折叠、CSS Custom Highlight 无 DOM 破坏划词引述、可折叠吸顶交叉点阵与无 `_ps_meta` 阅览版 `.xlsx` 导出）；
     - 登录专属原位宽素笺写评（**guest DOM 严格零写评按钮与零空白占位**）：自由署名 + `[换名]` 灵感池 + 可选公开档案绑定（默认关闭）+ 非本人作品三态通过票 + 可折叠非强制「评议维度参考」+ `[对照原文]` 侧栏 + IndexedDB 断网草稿保护（切篇防串写）。
   - **和纸提问箱组件**（`app/(editorial)/_actions/askbox.ts`、`components/askbox/WashiAskbox.tsx`、`AuthorProfileClient.tsx`）：严格 `max-w-[560px]` 信笺版心，匿名访客零私有请求（`useSyncExternalStore` 读 `ps_logged_in=1`），支持 `author_room` 与 `event_talk`（指定作品强制 `targetAuthorSlug = null`）、实名/匿名切换、限流友好提示与个人主页无缝升级。
3. **Tier-B `flash` 子代理交付（主脑全量审阅 diff 与双视角 `ff-review` 加固）**：
   - `/desk/curator` 与 `/desk/curator/[slug]`（`desk/curator/{_data,actions,page,[slug]/page}.tsx`、`components/desk/{CuratorConsoleClient,CuratorAdvancementPanel,CuratorXlsxImportModal}.tsx`）：常规活动新建/克隆（严守 `D73` 仅显隐、线下关键词与可选 `talkSummaryThreadId`，零实验维度；支持第 10 届 `'literary'` 默认赛道与 5 档 `TOWER_TONE_KEYS`）、盲审参赛利益冲突全路径服务端与前端双锁、生命周期流转与揭面二次确认、归档勘误追加、正赛入围人工确认汇总台（`none / passed / finalist / loss_once / eliminated`，绝不自动入围）以及编务双轨 `.xlsx` 导出与上传 Diff 预览弹窗（`<del class="ps-diff-del">` / `<ins class="ps-diff-ins">` 形色双编码词级 Diff + CAS 与幂等落库）；
   - `components/askbox/AskboxManageDrawer.tsx` & `DeskOverviewClient.tsx`：作者提问箱管理抽屉（待答 / 待揭面暂存 / 已公开三态、乐观锁作答、暂停收信、批量归档与严格 Shadowban 服务端静默屏蔽，前端零 `user_id` 暴露）。
4. **`ff-review` 双视角终审清零（0 P0 / 0 P1 残留）**：
   - 清零 1 项 P0（`desk/curator/actions.ts` 全写/导/预检入口补齐服务端 `isEventBlindConflictBlocked` 利益冲突阻断，`.xlsx` 提交补齐服务端全字段强校验，编务导出排除 `submitted_sealed`）；
   - 清零 5 项 P1（`.xlsx` 导出与分页引述补齐目标评议软删及可见性/揭面双端过滤；`ReviewWorkspaceClient` / `ReviewComposerPanel` 补 `key` 与派生同步；`ReviewComposerPanel` 切篇防跨篇草稿串写及离线态转 `useSyncExternalStore`；`ReviewBookReader` 附议防重入锁与异常捕获、分页绑定评委 `opaqueTrailKey` 对齐 Core；`/powlshaw` 接住 `?edition=` 跳转兼容 `/home` 编年表）；
   - 同步修复 P2（`reviews/[eventSlug]/page.tsx` 页眉走 `'use cache'` 并将 `searchParams` 下沉至 `<Suspense>` 内、`loadPublicReviewEventViewCached` 补挂 `CACHE_TAGS.reviews(eventId)`、`WorkHoverPreview` 防 220ms 移出残留与子元素闪烁、`--font-mono` 纯数字与 `--font-ui 12px 500` 中文字分离、移动端按钮热区 `>= 44px`）。

### P4 双库四视口实机验收与门禁结论

- **Pass A（只读副本 `p4-migration-reviews.db` · 10 届正赛 / 685 作品 / 5,133 条真实历史评议，内置 `browser` 子代理 + `BROWSER_HOST_FACTS` 截屏 + Edge Playwright 数值矩阵）**：
  - `390×844` / `1024×768` / `1280×800 ([A+ 21px])` / `1440×900`（× 4 素纸 × 昼夜 × `prefers-reduced-motion: reduce`）全部 10 组实测：**`CLS = 0`（`<= 0.01`）、`smallZh = 0`、`noOverflow = true`、业务 `consoleErrors = 0`**；
  - `CycleWheel` 在 `1440×900` 下滚动 `500px` 前后稳定吸顶于 `y = 92`、`ArrowDown` 键盘切届正常；在 `390×844` 下彻底卸载（`wheelCount = 0`、`stripCount = 1`，热区 `44×44px`）；
  - `/reviews/legacy-10` 与 `/reviews/legacy-4`（106 篇 / 1,965 评，验证「继续展卷」30→60 篇）：guest DOM **`writeBtnCount = 0`**；纯 `<svg>` `SilkLayer`（`canvasCount = 0`、`data-scroll-listeners="0"`）滚动 `500px` 重测次数 `data-measure-count = 2` 零增长；点击星轨后 16 条激活路径与 17 枚菱形锚对齐偏差 `<= 2px`；夜间激活 `--accent-vermilion = #cc6258`；短竖排与正文字体 100% 一致（`shortVertFontSameAsProse = true`）且一键切「全部横排」清零；`390×844` 默认进入书评读本。
- **Pass B（隔离副本 `local.db` · 验完即删，原库零改动，内置 `browser` 子代理全链路实测）**：
  - 访客态：`/events` 节令转轮 `冬²⁵`（单活动去重不重复）、`本期创作谈纪要 ↗` 与 `#askbox` 正常；P2 `#7` `/works/lanterns-at-dawn` 访客只读 `[查看装帧源码]` 抽屉正常展示首段作者手记；`/reviews/spring-2026` guest 零写评钮；
  - 登录 `shen`：`/reviews/spring-2026` 读本展示截稿前防从众折叠条并支持 `[手动展开查看]` 展开同僚评语，原位宽素笺验证 `[换名]`、`评议维度参考`、`[对照原文]`、`通过` 票型与自由署名 `海风书签` 提交落库；`/authors/lin` 和纸提问箱投递成功；
  - 登录 `lin`：`/desk` `AskboxManageDrawer` 收到提问并原位回复公开呈现；
  - 登录 `curator`：`/desk/curator` 新建第 10 届 `p4-demo-10` 自动生成 `文学组 ('literary')` 与 `破晓外场`；`spring-2026` 触发盲审利益冲突只读锁；`winter-2025` 入围人工确认（`finalist`）持久化保存、编务 `.xlsx` 导出及上传 `winter-2025-diff.xlsx` 差异预览弹窗与确认入库全链路通过。
- **自动化门禁（全绿通过）**：
  - `node apps/web/scripts/verify-tokens-contrast.mjs` — **`0` 违例**（`520` 对比度断言 + `280` 源码文件扫描 + `5` 色区）；
  - `pnpm verify` — Prettier / ESLint (`--max-warnings 0`) / TypeScript / **`56 文件 / 1,274 例` Vitest 全绿** / `db:fk-check`（5 迁移 / 50 表 / FTS5 正常 / 0 FK 违规）；
  - `pnpm build` — Next.js `16.4.6`（Turbopack + `cacheComponents: true` + `66` 条路由）+ `phase0-csp.mjs` SHA-256 脚本白名单，退出码 `0` 通过。
- **跨端 Core / 迁移备忘（未越界修改后端或迁移代码）**：
  1. **`PENDING_UI_HANDOFF_ROUTES` 同步说明**：本轮已按架构 A 完成 `/`/`/home`/`/wander` 的 `export const instant = false` 与 `/about` 的 `await connection()` + `export const instant = false`（`/about` 在生产构建已转为 `ƒ Dynamic`），新建 P4 页面亦全部采用动态/PPR 安全边界；待 Core 将未提交的 CSP 分支合入 `main` 后，可在下一个窗口同步把 Core `tests/flash-csp-nonce.test.ts` 的 `PENDING_UI_HANDOFF_ROUTES` 移除 `/about` 或按需收敛剩余 15 条纯静态登录/样张壳。
  2. **离线迁移库 `legacy-4` 归并现象**：实测 `p4-migration-reviews.db` 中 `legacy-4` 归入了 128 篇作品（含奇幻组 106 篇 / 1,965 条评议、多轮同题稿件与标题 `"3"` 含 75 评），当前 UI 已通过赛道切换 + 30 篇分段加载兼容展示；后续若需细化历史届次归类，可在 Core `tools/legacy-migration` 侧复核。

---

### 【P5】双轨共读总厅、单栏浮层阅读室（`20px` 微红圆滴气泡 + 整章总批 `-1`）、单篇圆滴气泡、私密抽屉与站内信箱 — **DONE**

1. **主仓 Core 合流与 4 项后端消费缺口补齐（经 `E:\Tzimtzum\powlshaw` Codex `step-5` 洁净执行）**：
   - 将 `feat/core`（`630e964` P5 Core Sol 封板）零冲突合流至 `main`（`ca3c675`），并提交 4 项最小消费桥（`2f1a7ea`，`pnpm verify` 62 文件 / 1,385 例与 `pnpm build` 全绿）：`gateReading` 放行已登录未报名成员访问 `/reading/[slug]` 概览与 `/reading/[slug]/essays/*`（保留既有 P1 代理锁定测试零篡改）、`viewer-state.ts` 补齐单篇 `work`/`work_chapter` 气泡读路径与稳定 `slug` 解析、新增 `server/reading/admin.ts` + `/api/admin/reading` 与 `/api/admin/reading/[slug]/take-down`（单事务置 `taken_down` + 清 FTS + 失效标签）、以及 `GET /api/reading/[slug]/essays`（本书个人划线工作区 + 防剧透书评按需展开）。
   - `powlshaw-ui`（`feat/ui`）零冲突变基至 `main`（`2f1a7ea`），直连全量真实后端接口与本地隔离库验证，零 Mock。
2. **W0 共享底座升级**：
   - `apps/web/src/config/site-copy.ts`：保持 `SITE_COPY` 与 `CopyOverrideKey` 1:1 锁定不变，新增冻结导出 `P5_UI_COPY` 集中收口全部 P5 微文案；
   - `apps/web/src/styles/globals.css` & `components/primitives/overlays.tsx`：新增 `::highlight(ps-bubble-quote)` / `::highlight(ps-bubble-quote-active)` `1px dotted` 零抖动下划线、`.ps-reading-chapter-prose img` 固有宽高防 CLS 与夜间按需柔化、`.ps-selection-float-bar` 底部安全区浮条、以及 `PaperDrawer` 响应式底抽屉模式（`mobileBottom`：`>= 640px` 右滑抽屉、`< 640px` `68svh` 底抽屉）与 `@starting-style` + `transition-behavior: allow-discrete` 顶层进场动画；
   - `apps/web/src/lib/ui/book-shell-context.tsx` & `components/book/BookShellFrame.tsx`：新增页面级内书眉栏槽位注册上下文，使 `/reading/[slug]/[chapter]` 呈现 `← 返回书目` / `☰ 目录抽屉` / `防剧透锁：开/关` / `共读气泡：开/关` / `共读便笺` / `A-/A+` 精简眉栏（`< 640px` 合并 `48px` 单栏），同时使 `/works/[slug]` 仅对已登录成员注册默认关闭的 `[ 共读气泡：关 ]` 开关（未登录 DOM 严格零开关）。
3. **Tier-B `flash` 子代理并行交付（主脑逐文件审阅 diff 与门禁验证通过）**：
   - **站内信箱 `/inbox` 与顶栏零红点消息数**（`EditorialHeader.tsx`、`app/(editorial)/inbox/page.tsx`、`components/inbox/InboxClient.tsx`）：顶栏仅在 `ps_logged_in=1` 时拉取 `GET /api/private/inbox/summary`（匿名访客严格零请求），呈现 `消息 N` / `消息`（严禁红点）；页内支持 `全部通知 / 仅看未读`、名下笔名与隔离马甲分组过滤、`50` 字摘要截断、单条/全部已读联动刷新顶栏，以及账号级与单笔名独立 RSS 一次性密钥管理抽屉；
   - **本人私密抽屉 `/desk/drawer`**（`app/(editorial)/desk/drawer/page.tsx`、`components/desk/PrivateDrawerClient.tsx`）：`12×12` 单色 SVG 锁符（零 Emoji）、三签 `IndexTab` 聚合未发布作品/书评草稿、可检索全站个人划线与共读气泡库，以及复用 P4 `AskboxManageDrawer` 的提问箱待答队列；
   - **共读书目管理与紧急版权下架台 `/desk/admin/reading`**（`AdminConsoleClient.tsx`、`app/(editorial)/desk/admin/reading/page.tsx`、`components/desk/AdminReadingClient.tsx`）：管理员建书/改书与 4 格周度日程配置、必选 `copyright_basis`、`.epub`/`.txt`/`.md` 流式上传拆章状态机（`presign -> PUT -> commit -> poll`），以及要求手输书目 `slug` 的 `taken_down` 原生 `<dialog>` 二次确认紧急下架。
4. **Tier-A 主脑精雕**：
   - **共读总厅 `/reading` 与书目主页 `/reading/[slug]`**（`app/(editorial)/reading/{_data.ts,page.tsx,[slug]/page.tsx}`、`components/reading/{ReadingHallClient,ReadingBookClient,EnrollDialog,ProgressMatrixSection}.tsx`）：零封面排印当期主推开本、4 格周度日程条、先验实时 `taken_down` 后入 `'use cache'` 的概览安全边界、原生报名 `<dialog>`（支持严格隔离马甲 + 默认勾选防剧透锁）、隔离于私有 `<Suspense>` 的可折叠柔和 `28×28px` 进度矩阵（零黑砖、`>= 44×44px` 触控热区、本人行「向前顺推标记至此章」并在开启防剧透锁跨越 `> 1` 章时弹出原生确认 `<dialog>`，`D75`）与防剧透折遮书评流（`[ 确认展开 ]` 按需拉取）；
   - **单栏浮层共读阅读室 `app/(book)/reading/[slug]/[chapter]` 与单篇轨道一圆滴气泡**（`lib/ui/{bubble-anchors,reading-progress-beacon}.ts`、`components/reading/{ReadingRoomClient,TocOverlayDrawer,BubbleNotesDrawer,SelectionFloatBar}.tsx`、`app/(book)/reading/[slug]/[chapter]/page.tsx`、`components/book/WorkReadingClient.tsx`）：废除常驻三栏挤压，默认居中单栏黄金书页（`--measure-book`）+ 左侧覆盖式目录抽屉（防剧透锁下隐藏未读章气泡密度并标「未读锁定」）+ 右侧覆盖式/移动 `68svh` 底部便笺抽屉（顶部置顶复用 `CHAPTER_NOTE_PARAGRAPH_INDEX = -1` 的「整章总批」槽位、`12×12` 单色锁符 `私密划线`、`〔妙批〕`/`〔同感〕` 防重入表态、单层回应与 `[批注已撤回]`）+ Portal 挂载的段末 `20px` 无框半透微红圆滴 `<MarginBubbleDrop />` + CSS Custom Highlight API `1px dotted` 零抖动下划线 + `200ms` 防抖底部安全区 `selectionchange` 划线浮条 + `3.5s` 节流滚动心跳 / `sendBeacon` / `localStorage` 断网补传进度同步；`/works/[slug]` 同步接入轨道一单篇气泡（访客零开关零请求、登录默认关闭）；
   - **长篇书评编辑器 `/reading/[slug]/essays/new`**（`app/(editorial)/reading/[slug]/essays/new/page.tsx`、`components/reading/ReadingEssayEditorClient.tsx`）：左栏正文与剧透章节配置 + 实时 `countNetWords` 公开书评引文 `1000` 字红线校验（超限实时拦截并提供一键转「仅成员可见」）+ 本地草稿保护；右栏/移动抽屉一键插入带章节出处 `<blockquote>` 的本书个人划线。

### P5 四视口实机验收与门禁结论

- **内置 `browser` 子代理全链路实机验收（`http://localhost:3015` 隔离临时验证库 `p5-qa.db`，原共享库零改动；主脑核对 `BROWSER_HOST_FACTS` 与 10 份真实截屏）**：
  - **未登录单篇页 `/works/lanterns-at-dawn`（`1440×900`）**：DOM 中 `[data-bubbles-toggle]` 计数 **`=== 0`**，`/api/private/*` 请求数 **`=== 0`**，`htmlBox.width = 1425 <= 1440`；
  - **登录 `lin` 单篇页 `/works/lanterns-at-dawn`（`1280×800`）**：默认 `[ 共读气泡：关 ]`；切开后呈现段末 `20px` 圆滴与 `1px dotted` 下划线，点击打开 `篇内共读便笺` 与 `[ 查看全章气泡 ]`；
  - **共读总厅 `/reading`、书目主页 `/reading/shared-morning` 与报名流程（`1440×900`）**：`shen` 未报名直入 `/reading/shared-morning` 完成 `<dialog>` 报名；`lin` 展开柔和进度矩阵点击第 3 章触发顺推防剧透确认 `<dialog>`；剧透长评点击 `[ 确认展开 ]` 正常展开；
  - **单栏浮层阅读室 `/reading/shared-morning/1`**：
    - `1280×800` 连点 `[A+]` 至 `21px`：`htmlBox.width = 1265 <= 1280` 零水平溢出、单栏版心 `814px` 无三栏挤压；左目录抽屉对第 2/3 章展示 `未读锁定` 隐藏密度；右便笺抽屉置顶 `整章总批 (1)`、`12×12` 单色锁符 `私密划线` 与 `〔妙批〕` 实时落库；四套素纸（`washi / porcelain / dawn / gallery`）× 昼/夜高对比度切换正常；
    - `390×844` 移动端：`htmlBox.width = 375 <= 390` 零溢出，选中第 2 段文本触发防抖 `[data-selection-float-bar="true"]`（`left=93.75..281.25 <= 390`），点击 `留泡评注` 呼出 `68svh` 底部便笺抽屉并预填引文与置顶整章总批；
  - **长篇书评编辑器 `/reading/shared-morning/essays/new`（`1440×900`）**：右栏 `+ 插入引文` 自动生成 `<blockquote data-chapter-index="1">`；输入 `1020` 字引文触发公开书评 `1000` 字红线拦截并禁用提交，点 `改为仅成员可见` 解除阻断；
  - **Tier-B 实机验证**：`lin` 顶栏显示 `消息 2`（零红点），`/inbox` 生成一次性账号 RSS 地址并全部标已读后顶栏同步回 `消息`；`/desk/drawer` 三签切换与 `12×12` 单色锁符正常；`admin` 在 `/desk/admin/reading` 创建 `qa-demo-book` 并经手输 `slug` 二次确认执行 `taken_down` 后，访问 `/reading/qa-demo-book` 首字节即返 `403`。
- **自动化门禁（100% 全绿通过）**：
  - `node apps/web/scripts/verify-tokens-contrast.mjs` — **`0` 违例**（`520` 对比度断言 + `332` 源码文件扫描 + `5` 色区）；
  - `pnpm verify` — Prettier / ESLint (`--max-warnings 0`) / TypeScript / **`62 文件 / 1,385 例` Vitest 全绿**（含 P5 红队与 9 条 P5 消费桥测试） / `db:fk-check`（5 迁移 / 50 表 / FTS5 正常 / 0 FK 违规）；
  - `pnpm build` — Next.js `16.4.6`（Turbopack + `cacheComponents: true` + `79` 条路由）+ `phase0-csp.mjs` SHA-256 脚本白名单，退出码 `0` 通过。
- **独立 `ff-review` + `ui-a11y` 终审**：`0 P0 / 0 P1`（像素核验顺手收束了 `640–1023px` 眉栏章节名显隐、`SectionRule` 尾钮基线对齐与单段筛选重置文案）。

---

## 5. 下一阶段入口（P6）

- **开工前必做**：待 Core 合流 P6 后端（讨论室 `NOTES / THREADS`、自动作品微匣与书单合订本接口）至 `main` 后，在 `e:\Tzimtzum\powlshaw-ui` 执行 `git rebase main`。
- **P6 施工范围**：`08-salon-lore.md` & `09-home-archive-discovery.md` 讨论室纯白青瓷双子页 `/salon`、`/salon/notes`、`/salon/threads*`、实验室静态不可点击总厅 `/lab`（7 项 `D73` 编目）与合订本全站挂载。
- **复现验证命令**：
  ```powershell
  node apps/web/scripts/verify-tokens-contrast.mjs
  pnpm verify
  pnpm build
  ```

### 【Phase B 视觉定稿局部落地（纯排印列表 & 5 款章节尾花）】 — **DONE**

1. **作品列表去图标纯排印（已锁定）**：
   - `apps/web/src/components/editorial/WorkIndexRow.tsx` 与 `apps/web/src/components/book/BookTitleBlock.tsx` 全届次彻底停止渲染 `TrackGlyph` 几何图标（含第 1–9 届历史赛道参数），保留可选 `trackVariant`/`isTeaRoom` 兼容接口名以防外侧调用断裂；`/specimen` 同步撤销 `TrackGlyph` 陈列改为纯排印锁定说明。
2. **章节尾花 5 款定稿落地（`<Fleuron />`）**：
   - `apps/web/src/components/primitives/Fleuron.tsx` 与 `primitives/index.ts` 正式上线 Round 2 定稿 5 款带对称延伸细线的章节尾花（`cjk-rings` 东亚古典三连零 `〇〇〇`、`feather` 破晓白鸟孤羽、`twig` 东亚折枝新芽、`eclipse-phases` 日蚀三阶微相、`arch-portal` 微雕石拱门印），响应式宽 `180px`（mobile）/ `220px`（`>= 640px`）自适应书籍栏宽并继承 `--ink-muted` 昼夜变色；正面下线旧款 `floral`/`asterism` SVG 源码（内部仅保留对只读 `@powlshaw/contracts` `FLEURON_STYLES` 枚举 `"ivy" | "asterism" | "triple_zero"` 与 `"floral"` 的安全回退映射）；`/specimen` 与 `SpecimenBookReader` 同步展示全部 5 款。
   - **契约同步备忘**：`packages/contracts/src/dto/views.ts` 内的 `FLEURON_STYLES` 目前仍为只读契约旧三枚枚举，后续随主仓契约窗口同步扩充或切换至上述 5 键即可。

---

### 【P6 + 全站视觉重构与色彩治理（Wave 3 & Wave 4）】 — **DONE（2026-12-09）**

1. **Wave 3：讨论室 P6 全套界面、实验室静态总厅 `/lab`、退役 `/specimen*` 与清零 CSP 悬空路由**：
   - 接入主仓 `main`（`3f1772e`，含 P6 后端、R2 鉴权加固、每请求 CSP Nonce 与洁净 `v6-clean.db`）；
   - 新建公共讨论室 4 路由 + 服务端胶水 + 写 Actions（全部直调 `getSessionActor()`）：`/salon`（5+7 纯白青瓷双舱，`1px dashed` 青瓷顶眉 `◇ NOTES` + `2px solid` 青瓷顶梁 `THREADS`，零绿底铺色）、`/salon/notes`（9+3 无标题轻动态流 + 月度刻度轨 + 单层短评）、`/salon/threads`（智能视图下划线筛选 + 排序 + 发起长谈）、`/salon/threads/[id]`（`max-w-[680px]` 居中书页、`#01/#02` 楼号、`只看楼主`、划词引用、30 分钟修订/删除、单篇朱砂作品微匣、`>= 3` 篇一键入订书机）；
   - 新建 `/lab` 纯静态 7 项不可点击编目总厅（消费 `getLabHallViewCached()`，0 DB、0 `<a>` 链接、0 `/lab/*` 子路由，100% 通过 `flash-p6-d73-static-audit` 18/18）；
   - 按用户审批 A4 退役 `/specimen`、`/_specimen`、`/%5Fspecimen`、`/specimen/wheel/[edition]`、`/specimen-book` 生产路由及 `SpecimenInteractiveLab` / `SpecimenBookReader` / `SPECIMEN_COPY`；为 `/login`、`/register`、`/reset-password` 补齐 `await connection()` + `export const instant = false`，彻底清空 `PENDING_UI_HANDOFF` 悬空清单。
2. **Wave 4：全站色彩调和、三阶暗色表面阶梯、五色区动态联动与重点页面重构**：
   - `tokens.css`：统一 `--brand-accent` 至朱砂红系（日 `#B2342C` / 夜 `#CC6258`），重塑 `--bg-panel` 昼夜三阶表面阶梯（暗色 `#141311 → #1C1A18 → #22201D`），提高 `--bg-header-frost` 至 `96%` 消除东京塔透色晕染；
   - `EditorialZoneScope.tsx` + `(editorial)/layout.tsx` + `EditorialHeader.tsx`：激活 `resolveZoneForPathname` 挂载五色区 `data-zone`（顶栏活动下划线随讨论室青瓷 / 空房间墨银 / 核心朱砂自动变色），抽取共享 `useAuthCookie` 与 `downloadBlob`；
   - `PaperSchemePopover.tsx`：升级为 2×2 具象中文纸名（宣白月晕 / 冷素瓷白 / 破晓玉白 / 极白画廊）与双层色块预览；
   - `HomeEditorialExperience.tsx` + `globals.css`：东京塔贴顶 `top-0` 不侵入顶栏、去除刺穿塔身的横线、十年合轴编年表与公告放宽至全幅、收紧移动端首屏空白；
   - `EventVolumeClient.tsx` + `EditionStrip.tsx` + `reviews/page.tsx` + `SilkLayer.tsx`：接入特活六色 `data-event-accent`、将行尾 `评议 ↗` 退红至 `--ink-secondary`、统一页眉按钮文法、隐藏移动端 `EditionStrip` 原生灰滚动条、去除 `/reviews` 重复届次与重复重评标、加固 `SilkLayer` `MutationObserver` + 稳定 `trailsKey`；
   - `BookShellFrame.tsx` + `WorkReadingClient.tsx`：移除冗余 5 链副导航栏收归单层 34px 眉栏、将 `<Colophon />` 移出书页为全幅页脚、清理硬编码文案至 `P6_UI_COPY`；
   - `EmptyRoomClient.tsx` + `SearchDirectoryClient.tsx` + `ReadingHallClient.tsx`：空房间收为单主钮 `ArictiaButton` 彻底消除十字准星撞车、回收银灰区泄漏红调并加入克制空画布引导语；修复检索 `<select>` 垂直居中；修正共读总厅期号排序。
3. **生产实机终验（`next start` @ `http://127.0.0.1:3022`，隔离副本 `v6-clean.db` 694 作品 / 3,549 评议）**：
   - 核对 `BROWSER_HOST_FACTS` 与 9 份实机截屏：**全站 0 控制台报错、0 Pageerror、0 CSP 违规、0 水合错误**，11/11 核验项全绿；
   - `node apps/web/scripts/verify-tokens-contrast.mjs`：**520/520 对比度检查 0 违例**（358 源码文件 / 4 素纸 / 5 色区）；`pnpm build` 退出码 `0`。

### 【P6 完整闭环精修：讨论室全功能表单、悬停预览、划线转入 `NOTES` 与合订本工坊全站联调】 — **DONE（2026-12-09）**

1. **Tier-B（内置 `flash` 子代理分流并经主脑逐行审 diff）**：
   - `apps/web/src/components/salon/SalonComposer.tsx` & `apps/web/src/app/(editorial)/salon/actions.ts`：
     - 补齐 `loadEditableSalonPostDraftAction`（会话直验库 + `user_id === actor.id` + `30` 分钟修订窗验算）与 `createSalonPostAction` `quoteSource` 入参；
     - 实装 `@作品名` 实时联想（防抖 200ms + `AbortController` 调 `GET /api/search?q=...`，支持键盘 `↑/↓/Enter/Esc` 与 `role="listbox"` / `role="option"`，自动插入 `[[作品名]]` 对齐服务端 `references.ts`）、`/heimu` 黑幕一键包裹与提交规范化（`/heimu{...}` → `%%...%%`）、`NOTES` `500` 字温和软引导、笔名与严格隔离马甲标注、`30` 分钟限时编辑原稿加载与剩余分钟提示、以及离线/错误草稿保全。
2. **Tier-A（主脑精雕讨论室、桌面单例锚点预览与划线流转）**：
   - `apps/web/src/components/editorial/WorkHoverPreview.tsx` & `apps/web/src/styles/globals.css`：激活 `@supports (position-area: block-end) and (anchor-name: --a)` CSS Anchor Positioning 渐进增强与固定坐标降级，保持桌面 `pointer: fine` 单例、`role="tooltip"` + `aria-describedby` 禁抢焦点、零递归链接；
   - `apps/web/src/components/salon/{SalonPortalClient,SalonNotesClient,SalonThreadsClient,SalonThreadDetailClient,SalonHtmlProse,SalonLoadingFallback}.tsx` & `apps/web/src/app/(editorial)/salon/{page,notes/page,threads/page,threads/[id]/page}.tsx`：全区接入 `<WorkHoverPreviewScope>`、四页保留 `await connection()`（每请求 CSP Nonce）+ 等高 `<Suspense>` 零 CLS 流式壳、`NOTES` 补齐 `30` 分钟限时修订与微卡行内引用条、`THREADS` 详情页修复编辑 `initialBody=""` 缺陷并实装楼层/主帖选中文字浮出式「划词引用」浮条与 `.ps-block-heimu` 键鼠无障碍展开；
   - `apps/web/src/app/(book)/works/{_loader,[slug]/page,[slug]/[chapterSlug]/page}.ts(x)`、`apps/web/src/components/reading/SelectionFloatBar.tsx`、`apps/web/src/components/book/WorkReadingClient.tsx`：仅在已公开且全员揭面原创作品上开放「转入讨论室 NOTES」一键划句弹窗（严格拦截未揭面、`members_only` 与 `07` 共读版权书）。
3. **合订本工坊全站挂载、EPUB 3.0 严谨化、`Paged.js` A5 真分页与骑马钉**：
   - 新建全站共享 `apps/web/src/components/bindery/BinderyDock.tsx` 挂载于 `EditorialZoneScope` 与 `BookShellFrame`（移出 `SearchDirectoryClient` 重复实现，空篮隐藏、支持一键收起胶囊、同步 `data-bindery-dock-open` 使 `.ps-selection-float-bar` 自动避让零叠压），正赛/活动/个人主页/讨论室书单/检索/单篇六处入口即点即亮；
   - 加固 `apps/web/src/lib/ui/book-anthology-epub.ts`：OCF 3.0 首条目无压缩 `mimetype`、RFC 4122 `urn:uuid:...`、严格 XHTML5 实体转化与不可达远程图片剔除、并发拉图锁死 `BINDERY_IMAGE_FETCH_CONCURRENCY = 3` + 离屏 `createImageBitmap` `finally` 中显式 `bitmap.close()` 防移动 Safari OOM；
   - 升级 `apps/web/src/lib/ui/saddle-stitch-pdf.ts` 导出单源 `computeSaddleStitchSheetOrder`；升级 `apps/web/src/components/bindery/BinderyPrintClient.tsx`、`apps/web/src/lib/ui/pagedjs.d.ts` 与 `apps/web/src/styles/print-a5.css` 接入真实 `Paged.js` `Previewer` A5 (`148mm × 210mm`) 分页（通过轻量 `initializeHandlers` 适配器绕过 Turbopack 下 `event-emitter/pipe.js` `es5-ext` 互操作异常）、横排归一化、直接导出 EPUB 3.0 与内嵌 `pdf-lib` A4 双面骑马钉落版工具。
4. **实测与双门禁结论（`next start` @ `http://127.0.0.1:3026`，隔离副本 `v6-clean.db` + 合成讨论帖）**：
   - **EPUB 3.0 与 8 页测试 PDF 实测**：OCF 3.0 字节级首条目无压缩 `mimetype`、OPF 3.0/XHTML5 严格校验、并发峰值 `3` 全部通过；8 页测试 PDF 经 `imposeSaddleStitchA4Pdf` 实测生成 4 面 `841.89×595.28pt` A4 横版且 PDF 对象级落版页序精确为 `(8,1),(2,7),(6,3),(4,5)`（5 页补白为 `(空,1),(2,空),(空,3),(4,5)`）；
   - **`/lab` D73 核验**：`tests/flash-p6-d73-static-audit.test.ts` **18/18** 通过；实机核实 `/lab` 精确 7 项、`0` 条 `<a>` 链接，`/lore` 跳转 `/lab`，`/lab/lore` 返回 `404`；
   - **内置 `browser` 子代理四视口实机验收（核对 `BROWSER_HOST_FACTS` 与 16 份真实截屏）**：`1440×900`（昼/夜/4 素纸 + 登录发帖联想 + 30m 修订原稿 + 单例悬停预览禁抢焦点 + `Paged.js` 真实 9 页 `559.37×793.70px` A5 书页与骑马钉页序同步）、`1024×768`（`58px` 单层顶栏零折行）、`1280×800`（`[A+]` 至 `21px` 零溢出 + 划词浮条与订书机间距 `23px` 零叠压 + `转入讨论室 NOTES`）、`390×844`（`/salon`、`/salon/notes`、`/lab`、`/bindery/print` 全量零横向溢出）；真实 Chromium 采集 `/salon`、`/salon/notes`、`/salon/threads`、`/lab` `CLS = 0`、`smallZh = 0`、`prefers-reduced-motion: reduce` 通过，全程 `0` 控制台报错、`0` CSP 违规；
   - **全仓门禁**：`node apps/web/scripts/verify-tokens-contrast.mjs` **520/520 0 违例**（362 源码文件）；`pnpm verify` **Exit 0**（104 套 / 2,075 用例全绿，`db:fk-check` 50 表 / FTS5 / 0 FK 违规）；`CIRCLE_NODE_TOTAL=2 pnpm build` **Exit 0**；`CSP_BUILD_CHECK=1 CSP_E2E=1 pnpm exec vitest run tests/flash-csp-nonce.test.ts` **31/31 全绿（0 跳过）**。

### 【对齐 `powlshaw-core` 后端审计提交的 UI 侧问题收口】 — **DONE（2026-12-09）**

对照 `powlshaw-core` 审计报告（`powlshaw-audit-{api,salon,final-adjudication,final-report,final-verdict,fix-r3b3,fix-r6}.md`）排查并闭环 UI 写域全部待办：

1. **`/reading/[slug]` 流式边界与 PPR 软 404 口径对齐**：
   - 将 [reading/[slug]/page.tsx](file:///E:/Tzimtzum/powlshaw-ui/apps/web/src/app/(editorial)/reading/[slug]/page.tsx) 中 `loadReadingBookOverviewSafe(slug)` 与 `notFound()` 前移至 `<Suspense>` 之外（私有 `<ReadingBookPrivateStream>` 仍严格隔离于 `<Suspense>` 内），避免未知或 `taken_down` 书目刷出「正在取卷……」占位壳并避免触发私有鉴权查询；
   - 核验 Next 16 `cacheComponents` + `partialPrefetching` 构建产物：动态 `[slug]`/`[edition]`/`[eventSlug]`/`[id]` 路由外层挂在静态布局 `(editorial)/layout.tsx`（`◐` PPR），未命中路径均带 `<meta name="robots" content="noindex">` 与 `private, no-cache, no-store`（零数据泄漏），与 Core `t32`/`r3b3`（`powlshaw-audit-fix-r3b3.md`、`powlshaw-audit-final-verdict.md` §3/§9）双口径完全兼容。
2. **`cacheTag` fail-closed 防无标签缓存与防 500（`API-P2-06`）**：
   - 在 [works/_loader.ts](file:///E:/Tzimtzum/powlshaw-ui/apps/web/src/app/(book)/works/_loader.ts)、[reading/_data.ts](file:///E:/Tzimtzum/powlshaw-ui/apps/web/src/app/(editorial)/reading/_data.ts)、[authors/[slug]/page.tsx](file:///E:/Tzimtzum/powlshaw-ui/apps/web/src/app/(editorial)/authors/[slug]/page.tsx) 与 [reviews/[eventSlug]/page.tsx](file:///E:/Tzimtzum/powlshaw-ui/apps/web/src/app/(editorial)/reviews/[eventSlug]/page.tsx) 进入 `'use cache'` 前先用 `isCacheTag(...)` 预校验，且 `catch` 分支直接 `return null`（不再降级查库或写入无失效标签的缓存条目）。
3. **`/salon/notes` `#note-<postRef>` 深链锚点（`r6 §4.1` / `M3`）**：
   - 为 [SalonNotesClient.tsx](file:///E:/Tzimtzum/powlshaw-ui/apps/web/src/components/salon/SalonNotesClient.tsx) 每一条笔记 `<li>` 补齐 `id={\`note-${item.postRef}\`}` 与 `scroll-mt-[calc(var(--shell-total-h)+1.5rem)]`，对齐 `/salon/feed.xml`、`/search` 与作品页讨论回声链接。
4. **全站 `429 retryAfterSeconds` 消费与倒计时禁用（`M7` / `R6`）**：
   - 新增共享工具 [rate-limit-notice.ts](file:///E:/Tzimtzum/powlshaw-ui/apps/web/src/lib/ui/rate-limit-notice.ts)（`normalizeRetryAfterSeconds` / `parseRetryAfterSeconds` / `formatRetryAfterMessage`）与 [use-retry-cooldown.ts](file:///E:/Tzimtzum/powlshaw-ui/apps/web/src/lib/ui/use-retry-cooldown.ts)（消除 `AuthForms` / `WorkCommentsSection` 重复实现）；
   - 补齐 [reviews/[eventSlug]/actions.ts](file:///E:/Tzimtzum/powlshaw-ui/apps/web/src/app/(editorial)/reviews/[eventSlug]/actions.ts)（`submitReviewAction`、`toggleReviewSecondAction`、`createReviewPostscriptAction`）与 [_actions/askbox.ts](file:///E:/Tzimtzum/powlshaw-ui/apps/web/src/app/(editorial)/_actions/askbox.ts)（`submitAskboxQuestionAction`）对 `rate_limited` 与 `retryAfterSeconds` 的显式透传；
   - 在 [ReviewComposerPanel.tsx](file:///E:/Tzimtzum/powlshaw-ui/apps/web/src/components/reviews/ReviewComposerPanel.tsx)、[ReviewBookReader.tsx](file:///E:/Tzimtzum/powlshaw-ui/apps/web/src/components/reviews/ReviewBookReader.tsx)、[WashiAskbox.tsx](file:///E:/Tzimtzum/powlshaw-ui/apps/web/src/components/askbox/WashiAskbox.tsx)、[SalonComposer.tsx](file:///E:/Tzimtzum/powlshaw-ui/apps/web/src/components/salon/SalonComposer.tsx)、[ReadingEssayEditorClient.tsx](file:///E:/Tzimtzum/powlshaw-ui/apps/web/src/components/reading/ReadingEssayEditorClient.tsx)、[BubbleNotesDrawer.tsx](file:///E:/Tzimtzum/powlshaw-ui/apps/web/src/components/reading/BubbleNotesDrawer.tsx)、[ReadingRoomClient.tsx](file:///E:/Tzimtzum/powlshaw-ui/apps/web/src/components/reading/ReadingRoomClient.tsx)、[WorkReadingClient.tsx](file:///E:/Tzimtzum/powlshaw-ui/apps/web/src/components/book/WorkReadingClient.tsx)、[WorkBacklinksBar.tsx](file:///E:/Tzimtzum/powlshaw-ui/apps/web/src/components/book/WorkBacklinksBar.tsx)、[AuthorProfileClient.tsx](file:///E:/Tzimtzum/powlshaw-ui/apps/web/src/components/editorial/AuthorProfileClient.tsx)、[WorkStudioEditor.tsx](file:///E:/Tzimtzum/powlshaw-ui/apps/web/src/components/studio/WorkStudioEditor.tsx)、[AdminReadingClient.tsx](file:///E:/Tzimtzum/powlshaw-ui/apps/web/src/components/desk/AdminReadingClient.tsx) 与 [InboxClient.tsx](file:///E:/Tzimtzum/powlshaw-ui/apps/web/src/components/inbox/InboxClient.tsx) 统一展示精确等待秒数并在评议/附议/后记/提问/讨论/书评/气泡表单上执行冷却期禁用倒计时。
5. **Server Actions 输入校验补全（`API-P1-03`）**：
   - 为 [desk/curator/actions.ts](file:///E:/Tzimtzum/powlshaw-ui/apps/web/src/app/(editorial)/desk/curator/actions.ts)（`cloneCuratorEventAction` / `advanceCuratorEventAction` / `confirmSubmissionAdvancementAction`）与 [search/actions.ts](file:///E:/Tzimtzum/powlshaw-ui/apps/web/src/app/(editorial)/search/actions.ts)（`fetchAnthologyBundleAction`）补齐零依赖运行时输入校验；确认其余 `reviews` / `askbox` / `salon` / `desk` Actions 均直调 `getSessionActor()` 验库。
6. **跨工作树边界备忘（非 UI 写域）**：
   - `R4`/`M5`/`M6`（`AGENTS.md` / `01-platform.md` / `.env.example` / `ci.yml` / `package.json`）、`server/salon/write.ts` 接入 `rebuildSalonPostSearchDocument`、`server/reviews/queries.ts` `mySecondedReviewRefs` 与 `tools/legacy-migration/**` 均属主控或 Core Worktree 领地，本工作树未越界修改。

---

## 6. 下一阶段入口（P7）

- **P7 施工范围**：按 `CARBON-EXECUTION-SPEC.md【P7】` 对全站 16 组路由执行四视口 × 四案素纸 × 昼夜 × `prefers-reduced-motion: reduce` 视觉终审与 Lighthouse Accessibility `>= 95` 收口封板。

## 2026-12-13 页头与分赛道评议验收

- 空房间恢复题眉在前、标题在下的版式，保留原纸匣、按钮和画布。共读室新增独立词条 SHARED，展厅眉题下间距与评议统一。390、1024、1440 三档使用 Chrome 实测，三页标题与眉题分别处于相同纵坐标。
- 活动卷、丝线图、点阵及读本标识已撤稿。历史记录只读，原评票仍展示，排除有效计数与问答选项。在新赛道按赛道判断本人是否已经评议。
- 合卷编辑使用原活动，普通赛道总评保留空作品关联。工作簿预览对已撤稿的评议标记冲突，导入修改记录修订历史并更新检索。
- 真实副本以访客走查 14 个页面、三种宽度。四案页头与评议截屏在独立验收目录的 shots 下。真实库缺少共读与展厅内容，相关非空路径由隔离数据和测试覆盖。未完成全部登录角色的浏览器逐步操作。
- 暂无评议使用通用 EmptyState 的 48px 单色破晓标志，保留开始评议操作。手机和桌面已实测。

## 2026-12-14 当期轮次、首页和管理台

桌面转轮从编务设置读取名称，每个轮次名称横排，上下显示相邻轮次。双字名称单独调字宽和基线，长名称按可用宽度排版。小屏沿用横向切换条。首页和扉页不显示面包屑，首页题签沿用原来的封面位置。

Chrome 桌面及窄屏检查覆盖轮次循环、空态、评议开关、新增和修改轮次、活动季节名称、下架检索和翻页。人工确认区三项操作统一横排。另在本地发布 33 篇书单，模拟超过修订时限后重排并移除一篇，重载核对剩余 32 篇及顺序。
