# 04 作品模型、上传与装帧工作台、自由 CSS 沙盒与单篇阅读页（V6.0+ · 2026-12-23 基线）

> **2026-12-23 现网与 `v0.2.8`–`v0.2.12+` / `D92` 基线同步**：
> - **彻底去盲审与留守边界（`D92`、`v0.2.10`）**：全仓已移除盲审封存、`is_revealed` 拦截、`SHA-256` 邻篇乱序与匿名评论入口；严格保留 `draft` / `pending_review` / `members_only` 可见性控制、历史 `submitted_sealed` 非公开不可由非作者管理员覆盖、首次发布后永久不可变 `works.slug`、`shareCustomCssSource` 源码显式公开开关（默认关闭）以及作品正文手动 `[黑幕]`（`has_heimu_spoiler`）。
> - **阅读顶栏三档重构、全站阅读字体与 4 套横排书摘图（`v0.2.8`–`v0.2.10`）**：`BookShellFrame` 按 `< 640px` / `640–1023px` / `>= 1024px` 去重分层并外置独立隐藏钮（`^`/`v`）；`SelectionFloatBar` 重构为底部双层纤窄刊笺条（`popover="manual"` + `role="toolbar"`）；支持 6 开源 + 2 系统 + 纯本地 IndexedDB 导入阅读字体（默认尊重作品装帧皮肤，显式切选即时覆盖正文）；跨段选区提取支持 4 套横排书摘图（素纸刊页/朱砂批笺/墨砚夜读/青瓷清笺，原创作品与文章上限 `1500` 字，同步实时重绘 + Android 单槽 `MediaStore` 剪贴板）。
> - **长篇分章隔离与 `ps-chapters-v2` 双模式草稿（`D90`）**：`/desk/editor` 私有与 IndexedDB 草稿统一承载 `single` / `multi_chapter` 状态（含移动端折叠章节栏与手机/平板预览切换），公开分章根正文/JSON/原注严格仅取公开首章，长篇阅读按需仅加载当前章正文；`/desk/editor?event=<slug>` 自动预选开放收稿的活动与默认赛道；文末评论与气泡回复均支持多级树形回应（`a801388`）。

> 2026-12-13 已批准修订。以 [总纲 D76–D96](./00-master.md#renewal-v2) 优先，以下旧条款与修订冲突的部分失效。

> 状态：终审定稿待实施 ｜ 取代：`../v5/04-works-studio.md`（V5.10.1）
> 阶段：P2 ｜ 依赖：`01`、`02`、`03` ｜ 关联决策：D05、D11–D13、D15、D17、D20、D22、D26、D34、D41、D46–D49、D51、D53、D61、D68–D75

---

## 1. 目标与范围

本模块规范破晓原创作品的数据模型（单篇与多章长篇）、写作者上传与装帧工作台（原「书桌」，`/desk/editor`）、**表层 4 套直觉推荐皮肤分组 + 底层零缩水 `8+2` 预设装帧**、6 种斜杠实验块、PostCSS 无感 `ws-` 自由 CSS 安全沙盒、单篇阅读页（含文末**四向静默互文回链**）、修订快照回滚以及文末常规互动区。

**相对 V5.10.1 的核心 V6 变更**（全部沙盒安全规则、盲审封存 `submitted_sealed`、乐观并发锁、草稿隔离与 D22 全链路下架 100% 完整保留）：
1. **V6.0 首期必建创新 ④：表层 4 套直觉推荐皮肤分组（底层 `8+2` 零缩水）**：降低写作者在上传页面对 10 个枚举的选择负担，按文学气质归为 4 组直觉推荐皮肤，同时展开可直达全部 `8+2` 预设（含 `pdf_spread` 与 `long_gallery` 完整兼容 14 份历史 PDF 与第 3 届组图）；
2. **新增 `works.motif_tag` 作者自拟风物轻签**：配合第 10 届起废除科幻/奇幻硬分类（D69），作者可为作品选填一个简短风物轻签（`<= 16` 字，无固定枚举，如「雪霜 · 铜铃」），柔和呈现于首页「近期新作」行尾（H-06）与个人主页年表；
3. **V6.0 首期必建创新 ③：文末「四向静默互文回链」**：文末互动区聚合本篇的静默双向回链（所属正赛/活动卷册、当届评议直达 `/reviews/[eventSlug]`、讨论室提及本篇的 `NOTES`/`THREADS`、本人阅读标记与 `[加入合订本建书篮]`）；
4. **单篇阅读视觉对齐 V6**：落于四案可切换素纸 + 纯白书页，沿用精度分流沉浸阅读眉栏（桌面 `34px` / 触控平板 `44px` / 移动 `48px` 单栏），单篇共读气泡同步升级为 `07` 无框半透微红圆滴标示（`20px` `var(--font-en)` 衬线数字）。

**不在本模块范围**：首次交稿时间锁定归 `05`；共读气泡与独立共读书籍归 `07`；合订本打包工坊归 `09`。

---

## 2. 使用场景

1. 作为受邀作者，我要拖入 `.docx`/`.md` 自动保留格式、插图与脚注，在「4 套直觉推荐皮肤」中轻松挑定气质（或展开调用全部 `8+2` 预设与自由 CSS），并随手填一枚风物轻签即时发布。
2. 作为创作者，我要粘贴或手写自定义 CSS 打造档案体、对话体或实验版式，同时确信绝不会破坏站点顶栏或引发安全漏洞。
3. 作为夜读或偏好素净排版的读者，我要一键点顶栏「标准纸本视图」立即回退至当前素纸/夜间墨砚标准书页。
4. 作为读完一篇佳作的读者，我要在文末一眼看到它在当届评议、讨论室长评/短笺里的回声，顺手点亮想读/在读/已读或将其收入合订本建书篮。

---

## 3. 界面

### 3.1 上传作品与装帧编辑器（`/desk/editor` 与 `/desk/editor/[id]`）

- **壳层隔离（D74）**：通过 `/desk/editor*` 嵌套子 `layout` 隐藏外刊全局 `58px` 吸顶顶栏，仅保留本编辑器专属顶部工具栏，避免双顶栏叠高挤压写作视口；
- 顶部工具栏：返回、笔名署名选择（支持合写排序）、结构模式（`single` / `multi_chapter`）、可选自拟风物轻签输入框（`motif_tag`，`<= 16` 字，无强制分类，引导作者兼写意象或形态宣言如「雪霜 · 铜铃」「纯 CSS 潮汐诗」，`D75`）、所属活动/赛道挂载（兼容第 10 届无分类赛道 `'literary'` 与历史活动赛道）、可见性与收录开关（`allow_robots_index`）、色彩策略（`follow_site` / `light_only` / `custom_only`）、自动暂存状态提示与 `arictia` 主操作钮「发布 / 更新」。
- 主编辑区（单栏禅定写作 ⇄ 左编右览，多章模式展开左侧章目栏）：Tiptap 富文本区，图标统一为单色细线 `<Icon />`（零彩色 Emoji），支持 `/` 斜杠 6 种实验块、`[En]` 外文标点标记（`lang="en"`）、`.docx`/`.md` 拖入、插图暗色策略（自动 `is_bright` / `data-dim` / `data-no-dim` / 线稿 `data-paperize`）与伴读曲目题记（`bgm_meta_json`）。
- **右侧「装帧皮肤」抽屉（V6.0 首期必建创新 ④）**：
  - 首层展示 **4 套直觉推荐皮肤分组**（每组附极简纯排印小样缩略示意）：
    1. **素雅刊本** → 对应 `classic_book`（默认）、`ancient_sidenotes`（右侧原注走廊）；
    2. **诗笺手稿** → 对应 `quiet_poetry`（窄诗栏/竖排稿纸/注音）、`red_hash_manuscript`（朱砂 `#` 手稿）、`typewriter_mono`（打字机原稿）；
    3. **卷宗剧场** → 对应 `dossier_archive`（现代馆藏卷宗）、`stage_script`（剧本台词）、`parallel_columns`（双栏锁步对照）；
    4. **多模态与自由装帧** → 对应 `pdf_spread`（历史/定制 PDF 沙盒双页）、`long_gallery`（长图流）及 `[自由 CSS 源码编辑器]`（底部附显式勾选开关 `shareCustomCssSource`〔默认关闭，零改表存于 `typography_config_json`〕：「公开装帧源码与首段 `/* 装帧手记 */`（仅在作品公开且已揭面后展示，隔离马甲慎开）」，`D75`）。
  - 其余标签：`[排印参数]`（5 款自托管 WebFont、`indentMode` 互斥分段律、5 款定稿内联 SVG 尾花 `cjk_rings` `[〇〇〇]` / `feather` `[破晓白鸟孤羽]` / `twig` `[东亚折枝新芽]` / `eclipse_phases` `[日蚀三阶微相]` / `arch_portal` `[微雕石拱门印]`，并向后兼容旧键 `ivy` / `asterism` / `triple_zero` 映射）、`[旁注与附件]`、`[历史快照]`（按 `(work_id, chapter_id)` 提供**朱砂 `<del>` 删除线 + 青瓷 `<ins>` 底划线形色双编码**词级差异高亮 Diff〔遵守 `refactoring-ui` 法则 12 色盲无障碍〕与一键回滚，`D75`）。

### 3.2 单篇作品空间（`/works/[slug]` 与 `/works/[slug]/[chapterSlug]`）

- **沉浸阅读眉栏（`.ps-system-ui`，`z-index: 102`，位于 `.work-skin-canvas` 外部上方）**：
  - 桌面 `pointer: fine`：`34px` 眉栏 + `58px` 单层主顶栏；触控平板 `pointer: coarse`：`44px` + `58px`；移动端 `< 640px` 合并为 `48px` 单栏沉浸报头（`< 400px` 简写 `[←]` / `[纸本]`）。中文标签强制 `>= 12px` `--font-ui 500`。
  - 滚过一屏后采用 `position: sticky` + `transform: translateY(...)` 合成层位移上收（桌面端收起 `58px` 主栏并常驻 `34px` 阅读眉栏；移动/触控端整组上收仅留 `1px` 进度线与底边常驻 `[标准纸本]` 逃生角标，上滑 `>= 48px` 或轻触底边恢复），同步更新 `--shell-visible-h` 保障脚注与目录锚点偏移精准。
- **作品画布（`.work-skin-canvas`）**：四案可切换素纸托起纯净白书页（`BookTitleBlock` 左对齐错落扉页头：归属眉题 → 源流明体主标题 → 朱雀仿宋导语 → 细线署名/字数/风物轻签 → 空 `2 --lh` 起正文；原结构化活动规则凭证签随 `D73` 取消）；单篇共读气泡（`07`）与 `ancient_sidenotes` 原注走廊挂载于同级外挂坐标层防裁切；文末留朱砂修订戳 `'YY/MM/DD UPDATE`、伴读题记微盒，以及当 `raw_custom_css` 非空且同时满足 **`typography_config_json.shareCustomCssSource === true`（作者显式勾选开放，默认关闭）与 `visibility = 'published'`** 时的极轻只读 **`[ 查看装帧源码 ]`** 抽屉（抽屉顶栏调用 `extractCustomCssArtistNote` 自动识别并温润排印源码首段 `/* ... */` Taper 式「作者装帧手记」；未勾选严禁渲染或下发 `raw_custom_css` 源码，`D75`）。
- **文末「四向静默互文回链」、卷内邻篇/随机串门与常规互动区（V6.0 首期必建创新 ③ + `D75` + `D92`）**：
  - 位于正文与后记之后，以发丝细线隔出清爽的「**四向互文回链条**」（无数据时自动隐藏对应空项，零冗余噪音）：
    1. **归属卷册**：指向所属正赛届次（`/powlshaw/[edition]`）或活动卷册（`/events/[slug]`）；
    2. **当届评议**：若该篇已有公开/可见评议，直达 `/reviews/[eventSlug]#work-[slug]` 并附评议数（如 `7 则评议 ↗`）；
    3. **展厅回声**：反向聚合 `salon_posts.referenced_work_ids_json` 中引用本篇且对当前读者可见的 `NOTES` / `THREADS` 列表（按时间倒序精选前 3 条 + 展开全部，严格隔离 `members_only` 讨论帖防对 `guest` 泄露）；
    4. **收藏与合订**：单行排印 `赞赏印记`、`想读 / 在读 / 已读` 三态索引签（同步入个人主页 28px 柔和点格子）与 **`[ 加入合订本建书篮 ]`** 按钮。
  - **卷内前后邻篇与 `✜ 随机串门` 微导航（`D75`、`D92`）**：紧接四向回链下方以单行细线排印 `← 上一篇 · ✜ 随机串门 · 下一篇 →`（`v0.2.10` 去盲审后不再做 `SHA-256` 乱序，独立作品上下篇改走 `slug` 范围索引，`✜ 随机串门` 共享小时级缓存目录）。
  - 下方为支持多级树形回应的常规读者评论流（保留 `/heimu` 黑幕；`D92` 已取消匿名评论入口）及文末 `Colophon` 奥付。

---

## 4. 交互与业务规则

### R1 `8+2` 装帧预设、互斥分段律与 6 种斜杠块

完整保留 V5.10.1 全部底层能力零缩水：`classic_book`、`ancient_sidenotes`、`quiet_poetry`、`dossier_archive`、`typewriter_mono`、`red_hash_manuscript`、`stage_script`、`parallel_columns`、`pdf_spread`（强制禁用 PDF JavaScript / `isEvalSupported = false` 沙盒渲染）、`long_gallery`；`indentMode` 互斥律（默认 `'cjk_indent'` 首行缩进 `2em` + 段距 `0` vs `'modern_block'` 无缩进 + 段距 `1 --lh`）；6 种斜杠实验块（`/sidenote`、`/heimu`、`/fold`、`/archive-card`、`/chat`、`/typo-art`）。

### R2 `.docx`/`.md` 幂等导入、媒体鉴权矩阵与草稿回收（D46、D51）

- 所有上传走 `01` `powlshaw-staging` 预签名 `PUT` + `upload_jobs` 异步状态机（严禁 `image/svg+xml`，位图经 `sharp` 强剥 EXIF 并写 `media_assets.is_bright`）；
- 正式媒体落库 `powlshaw-media` 不可变键 `work-media/<workId>/<randomUuid>.<ext>`（纯随机 UUIDv4/nanoid 封堵盲审时间侧信道）；正文与修订快照统一存储稳定逻辑路径 **`/api/media/works/[workRef]/[file]`**（`[workRef]` 固定取首次发布/封存后不可变的 `works.slug`），严格按 `scope = 'draft_only'` 与 `works.visibility`（含 `submitted_sealed` 参赛管理员利益冲突锁）执行 O(1) 实时鉴权并签发 `120s` 预签名 `307`（非公开/草稿强制附 `response-cache-control=private, no-store`）。
- 仅 `visibility = 'draft'` 允许作者物理删除，且同事务原子将关联 `active` 媒体降级为 `'staged'` 交 7 天孤儿回收队列清理。

### R3 PostCSS 无感 `ws-` 自由 CSS 安全沙盒与昼夜协同（D11、D47）

100% 完整保留 V5.10.1 全部沙盒安全铁律（`raw_custom_css <= 64 KB`）：
- HTML 与 CSS 双向无感将非内置类/ID 重写为 `ws-*` 前缀（兼容 AO3 Workskin 直接粘贴并物理隔绝全局 Tailwind 类名逃逸）；禁通配属性选择器与指向 `ps-` 前缀；
- `.work-skin-canvas` 设 `isolation: isolate; z-index: 0; background-color: var(--ws-paper); overflow: clip; contain: layout paint;`；PostCSS 构建期直接输出作用域化选择器 `.work-skin-canvas ...`（废除失效的 `@supports not (selector(:scope))`）；
- 明文封禁 `@import`、`@font-face`、`@charset`、`@namespace`、`@property`、`@layer`、`@page`、`@media`、`@counter-style`、`@view-transition` 及 `html`/`body`/`:root`/`:has()`/`[data-theme]`；`@keyframes` 自动加 `ws-<workId>-` 前缀并附加 `prefers-reduced-motion: reduce` 冻结块；`position: fixed` 自动降级为 `sticky`/`relative`，`z-index` 钳制 `[-1, 20]`；限流 `blur <= 12px`、`backdrop-filter <= 8px`（最多 2 处）、阴影最多 2 层；全量 `url()` 仅放行本篇 `/api/media/works/<thisWorkSlug>/*`；HTML 禁内联 `style`，放行合法 `lang` 与白名单 `data-*`（含 `data-bright`、`data-dim`、`data-no-dim`、`data-paperize`）；
- 读者点击 `[标准纸本]` 剥离自定义样式，采用双层 `localStorage`（全局 `ps:reader:standard_paper` + 单篇覆写 `ps:reader:standard_paper:<workId>`）。

### R4 长篇分章、草稿隔离、乐观锁、`submitted_sealed` 封存与 D22 下架全链路（D22、D53）

- 长篇 `multi_chapter` 存 `work_chapters`，防突破 Vercel `4.5 MB` 载荷上限；双层自动保存（本地 `IndexedDB` + 服务端防抖写入 `work_drafts` 不碰线上正文）；发布与合并强制校验整型 `version` 乐观并发锁；
- 修订快照 `work_revisions` 按 `(work_id, chapter_id)` 保留最近 30 条常规版 + 全部里程碑版；
- D22 管理员下架转 `members_only` 在同一短事务内原子收拢：① `works.visibility = 'members_only'` 与分章批量降级；② `search_documents` 作品/分章/评议/讨论室摘句全量转 `members_only`；③ 讨论室引用该篇的摘句降级；④ 隐藏访客可见的关联提问箱与活动票数行；⑤ 加入 `clock.excluded_work_ids` 屏蔽文学时钟；⑥ 登记 `cache.pending_tags` 并调用 `updateTag`（覆盖 `prologue`、`home`、`search-facets`、`wander`、`feed`、`work:<slug>`、`reviews:<eventId>`、`event:<slug>`、`salon`、`author:<slug>`）；
- 作者误发自助撤回严格限定为发布 `<= 15 分钟`、零外部互动且未绑活动的非活动稿；全部写接口接入 `01` `action_rate_limits`。

### R5 文末互动、显式 `(作者)` 绑定与单层评论软删（D48、D49）

- `comments` 物理最多 1 层回复；`has_heimu_spoiler` 由服务端消毒派生；`(作者)` 徽标仅在显式选用已揭面 `work_authors.author_id` 或未揭面期主动勾选 `#阶段编号` 匿名身份时点亮；含子回复的评论删帖走 `deleted_at` 软删保留楼层占位 `[该评论已移除]`。

---

## 5. 数据表（作品与互动 8 张表对象）

完整保留 V5.10.1 全部 8 张表（`works`、`work_authors`、`work_revisions`、`work_relations`、`work_marks`、`comments`、`work_chapters`、`work_drafts`）及其全部约束、乐观锁与 `ON DELETE` 策略，并在 `works` 表新增 1 列 V6 增量字段：

| 表名 | V6 新增列 | 类型与约束 | 说明 |
| --- | --- | --- | --- |
| `works` | **`motif_tag`** | `TEXT NOT NULL DEFAULT ''` | 作者自拟风物轻签（`<= 16` 字，无固定枚举，用于首页 H-06 近期新作行尾与个人主页年表；取消第 10 届起奇幻/科幻硬分类后的自由风物表达） |

> `works` 其余核心列（不可变 `slug`、`structure_mode`、`layout_preset`、`typography_config_json`、`raw_custom_css`、`compiled_scoped_css`、`color_scheme_policy`、`visibility` 五态、`allow_robots_index`、`needs_search_reindex`、`version` 等）及 `work_authors` 作品级合写隐名强一致约束与 V5.10.1 完全一致。

---

## 6. 权限、缓存、SEO 与验收标准

- `/works/[slug]`（含分章）由 `src/proxy.ts` 首字节权威可见性预检放行后，正文复用 `'use cache'` + `cacheTag('work:' + slug)`；有效登录态附 `private, no-store` + `Vary: Cookie`；未登录访问 `members_only` / `submitted_sealed`（含参赛 `admin`）/ `draft` 返真 HTTP `403`；默认 `noindex`，仅 `visibility = 'published'` 且 `allow_robots_index = 1` 放开索引。
- **验收标准**：
  - [ ] 沙盒恶意样例（Tailwind `fixed inset-0`、外部 `url()`、`@media`/`@page`、通配属性选择器、`blur(40px)`）全部被双向 `ws-` 重写或拦截告警；顶部 `.ps-system-ui` 逃生眉栏永不可被作品 CSS 遮挡。
  - [ ] 上传页「4 套直觉推荐皮肤分组」可直达全部 `8+2` 底层装帧预设（含 `pdf_spread` 禁脚本沙盒与 `long_gallery`）；作者填写 `motif_tag` 后正确展示于首页近期新作行尾与个人主页。
  - [ ] 单篇文末「四向静默互文回链」准确聚合归属卷、当届评议、讨论室提及（对 `guest` 严格隐藏 `members_only` 帖）与合订本建书篮加入；卷内前后邻篇在盲审期严格按 `SHA256(event_id + work_id)` 排序零时间侧信道；修订快照 Diff 同时具备 `<del>` 删除线与 `<ins>` 底划线形色双编码；只读「查看装帧源码」抽屉仅在作者显式开启 `shareCustomCssSource === true` 且已揭面公开时渲染并解析首段装帧手记（默认关闭及盲审期零 `raw_custom_css` 源码下发）；`GET /api/works/[slug]/preview` 按当前身份严格脱敏；无关联项时干净不留空壳。
  - [ ] D22 下架后首字节 0 秒拦截正文与媒体并级联收拢分章/检索/评议/讨论室回链/提问箱/文学时钟；多章与草稿合并校验 `version` 乐观锁防覆盖。
