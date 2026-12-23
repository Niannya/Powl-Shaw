# 07 双轨共读系统：单篇圆滴气泡与浮层单栏共读室（V6.0+ · 2026-12-23 基线）

> **2026-12-23 现网实态（`v0.2.7`–`v0.2.12+`）与已拍板演进方向（`D93–D95`）总同步**：
> - **【已上线 · `v0.2.7`–`v0.2.12`】双轨续读、阅读时长、当期动态导航与 4 套横排书摘图**：
>   - **双轨阅读进度记忆（迁移 `0013`）与前台阅读时长统计（迁移 `0014`）**：`reading_enrollments` 解耦历史最远进度与实际续读位置（`current_chapter_index` / `current_scroll_paragraph` / `current_scroll_ratio` / `last_read_at`）并新增无索引前台时长双列（`reading_seconds` / `reading_time_through`）；网络同步合并为 5 分钟活跃批/切章/离页去重 `sendBeacon`（读写降 98.67%），`ProgressMatrixSection` 新增等宽「阅读时长」列与顶栏「我的阅读」胶囊，并修复时钟偏移阻断翻章；
>   - **当期共读动态导航与全站阅读字体（`v0.2.9`）**：新增 `reading-index` 缓存标签，顶栏「共读」下拉与移动目录抽屉实时直达当期 `active`/`recruiting` 书目；全面支持 6 开源 + 2 系统 + 纯本地 IndexedDB 导入阅读字体；
>   - **三档阅读顶栏、纤窄选文浮条与 4 套横排书摘图（`v0.2.8`–`v0.2.10`）**：`BookShellFrame` 三档响应式去重并外置独立隐藏钮（`^`/`v`）；`SelectionFloatBar` 升级底部双层纤窄刊笺条（`popover="manual"` + `role="toolbar"`）；跨段选区支持 4 套横排书摘图（素纸刊页/朱砂批笺/墨砚夜读/青瓷清笺，共读上限 `900` 字、实时同步 `<canvas>` 预览、Android 10+ 单槽 `MediaStore` 图片剪贴板）；`v0.2.12` 对齐纯黑 `DK2` 完成态边框（80%）、批注虚线与 `obsidian` 纸阶；
>   - **后台流式拆章与书签**：`/desk/admin/reading` 支持 `.epub/.txt/.md` 拆章（拒收 PDF/SVG、HTML5 净化、标签栈计数合章与 O(1) 调序）；跨设备书签 `reading_bookmarks`（200 条/书）与多级气泡回复树（`a801388`）。
> - **【已拍板待施工 · `D93–D95`（`docs/specs/mobile-reader-v2/` Tracks 0–5）】全站取消自动剧透锁与折遮框、书目三态分离、结营补报名与无加密整书离线**：
>   - **`D93` 取消自动章节剧透锁与长评强制折遮框**：App 与 Web 全站取消自动章节防剧透锁、目录未读章气泡密度隐藏与长评/批注强制折遮框（同步清理 `packages/contracts/src/dto/reading.ts` 置空长评正文、`ReadingBookClient` `needsFold` 与长评详情 `<details>` 折遮）；共读新章改为**首读默认清洁纸面**（首帧不预塞他人批注圆滴，章末一键「查看本章批注」，支持按单本书开启「始终显示批注」）；长评保留作者主动勾选的 `has_spoiler_warning` 为**不抹正文的一行直白提示**（`作者提示：本文包含关键剧情剧透`）。
>   - **`D94` 共读书目三态与五类准入谓词（`L/P/E/A`）**：禁止普通软删混写 `status = 'taken_down'`：① **版权下架（`taken_down`）** 0 秒阻断全通道，App 联网 `<= 1s` 停读并三阶段清空本地正文/插图/FTS5（仅留本人纯笔记文字）；② **普通软删（`deleted_at`）** 隐藏公开大厅/搜索入口与新报名，但**已报名老成员照常读写**；③ **已结营（`concluded`）** 保留并补齐前端「报名共读」入口，允许新成员随时补报名写批注/回复。
>   - **`D95` 整书无限期无加密离线与多端时长并集**：App V2 全部共读书统一支持「下载整本书 + 无限期离线 + 取消本地内容加密与租约」（弃用 SQLCipher，改用标准原生 SQLite 物理双分区 + FTS5 `secure-delete`）；迁移 `0015` 新增 `reading_time_days` UTC 日分桶区间并集去重算法（`timeOnly` 解耦 `updated_at`）与游标分页进度矩阵。
>   - **严禁误删的留守红线**：`reading_books.status = 'taken_down'` 版权下架 0 秒阻断、作品正文手动 `[黑幕]`（`has_heimu_spoiler`）、`private_self` 本人可见、`CHAPTER_NOTE_PARAGRAPH_INDEX = -1` 整章批注、`public` 书评引文 `<= 1000` 字。

> 2026-12-13 已批准修订。以 [总纲 D76–D96](./00-master.md#renewal-v2) 优先，以下旧条款与修订冲突的部分失效。

> 状态：终审定稿待实施 ｜ 取代：`../v5/07-reading.md`（V5.10.1）
> 阶段：P5 ｜ 依赖：`01`、`02`、`03`、`04` ｜ 关联决策：D05、D07、D10、D12、D13、D17、D26、D28、D46、D49、D51、D53、D61、D68–D75

---

## 1. 目标与范围

本模块规范破晓双轨共读体系：轨道一为挂载于原创单篇（`/works/[slug]`）的**轻盈共读气泡**；轨道二为面向站内共读活动的**共读总厅（`/reading`）**、书籍主页（`/reading/[slug]`）与**单栏浮层共读阅读室（`/reading/[slug]/[chapter]`）**，涵盖管理员流式拆章、单章与插图鉴权、双分支防剧透章节锁、紧急版权撤书（`taken_down`）、私有周度进度矩阵以及调用个人划线撰写长篇书评闭环。

**相对 V5.10.1 的核心 V6 变更**（全部版权隔离、`taken_down` 0 秒阻断、双分支防剧透 SQL、流式 EPUB 拆章与 W3C 重绑定算法 100% 完整保留）：
1. **废除常驻三栏挤压正文 → 升级为默认「纯单栏黄金书页 + 覆盖式抽屉」**：阅读室不再在桌面端常驻挤压版心的左右侧栏，默认呈 100% 纯净居中单栏书页（`--measure-book: min(100%, clamp(32em, 40em, 720px))`），分章目录与共读便笺分别收纳为左侧/右侧覆盖式滑出抽屉（移动端便笺退化为 `65%–70%` 底部上拉抽屉）；
2. **段末气泡样式精修**：去掉僵硬方框与等宽 `[ 2 ]`，改作**无框半透微红圆滴（`20px` 轻柔圆晕 + `var(--font-en)` 衬线数字）**栖于段末，开启气泡时被批注原句下浮现 `1px dotted` 极细点状下划线（零行距抖动）；
3. **共读总厅报名窗与柔和进度矩阵**：`/reading` 首屏以当期排印书目主推 + 周度日程格 + `arictia` 朱砂线框钮 `✥ 报名本期共读` 触发原生报名 `<dialog>`（选展示笔名/隔离马甲 + 默认勾选防剧透章节锁）；折叠式「周度分章进度矩阵」仅对登录报名成员私有可见，进度格改用柔和淡水墨/微朱砂方格（废除突兀黑砖）；
4. **中文控制字号与单色锁符对齐 `02`**：顶部眉栏「防剧透锁」「共读气泡」等中文标签强制 `>= 12px` `--font-ui 500`；私密划线标签使用 `12×12` 单色矢量 SVG 锁符（严禁彩色 Emoji）。

**不在本模块范围**：文末点格子与常规评论归 `04`；个人划线全站汇总归 `03` 私密抽屉；活动正式评议归 `06`。

---

## 2. 使用场景

1. 作为原创作品首读者，我默认进入纯净无干扰正文；想与同伴交流时开启顶栏「共读气泡」，轻点段末半透微红圆滴滑出覆盖便笺，完全不挤动正文版心。
2. 作为共读参与者，我在 `/reading` 点 `✥ 报名本期共读` 选择笔名并默认开启「防剧透章节锁」，在单栏浮层阅读室放心畅读，既不被目录气泡密度剧透后续高潮，也不被超进度长评剧透。
3. 作为长篇书评作者，我在 `/reading/[slug]/essays/new` 直接调出右侧个人划线抽屉一键插入带章节出处的引文块（公开书评自动校验原文引用 `<= 1000` 字）。
4. 作为领读管理员，我上传 `.epub`/`.md`/`.txt` 流式拆章并登记版权依据 `copyright_basis`；必要时一键置为 `taken_down` 0 秒全通道下架。

---

## 3. 界面

### 3.1 轨道一：单篇轻盈共读气泡（挂载于 `/works/[slug]`）

- 仅对已登录 `member` 在阅读眉栏渲染「共读气泡」开关（中文 `>= 12px` `--font-ui 500`），默认关闭（D12）。
- 开启后被留批语句下方浮现极细点状下划线（`border-bottom: 1px dotted color-mix(in oklab, var(--accent-disp) 65%, transparent)`，零行距变化），段末落一枚**无框半透微红圆滴**（`min-w-[20px] h-[20px] rounded-full`，昼 `rgba(178,52,44,0.085)` / 夜 `rgba(240,159,149,0.15)`，`var(--font-en)` 等宽衬线数字，悬停微亮；严禁彩色头像堆叠或僵硬方框）。点击圆滴或划线句滑出右侧覆盖式便笺抽屉（移动端底抽屉），支持单层简短回应与具名轻表态（`〔妙批〕` / `〔同感〕`）。

### 3.2 轨道二：共读总厅（`/reading`）与书籍主页（`/reading/[slug]`）

归属 `app/(editorial)` 外刊壳层（共享 `58px` 单层顶栏）：

- **当期书目主推（落于四案素纸 + 纯白抬升书页，`2px` 朱砂顶线）**：零封面图排印开本——期次编号（`NO. 08`）、书名、原著者、领读导语、4 格周度日程条、脱敏汇总计数（`N 位成员共读中 · M 枚气泡 · K 篇长评`），右侧置 `arictia` 朱砂线框主钮 **`✥ 报名本期共读`**（已报名转为 `进入第 N 章阅读室 →`）；
- **报名弹窗（`<dialog>`）**：选择本期共读展示笔名（支持严格隔离马甲）、默认勾选「开启防剧透章节锁」、提交即写入 `reading_enrollments` 并可直入阅读室；
- **可折叠「周度分章进度矩阵」（严格私有隔离，绝不进公共 `'use cache'`）**：仅登录报名成员按需展开，成员 × 章节格子采用与 `03` 统一的柔和淡水墨/微朱砂方格（非报名或未登录访客仅见脱敏总人数）；支持本人行快捷**「向前顺推标记至此章」**（自动补齐 `1..N` 章节并集并推进 `last_chapter_index` 单调 `MAX`；若当前开启防剧透锁且向前跨越超过 1 章，弹出轻量确认提示防止误点解锁剧透，`D75`）；
- **往期书目编目 & 防剧透联动长篇书评**：下方并列往期书目无框列表与长篇书评栏；若读者已报名且开启防剧透锁，凡满足 `max_spoiler_chapter_index > enrollment.last_chapter_index` 或 `has_spoiler_warning = 1` 的书评默认以虚线框温柔折遮并提示「你当前读至第 N 章，本文含第 M 章剧透 · `[ 确认展开 ]`」。
- **空状态规范（`refactoring-ui §8.4`）**：尚无进行中共读或尚无长评时展示克制虚线排印占位，隐藏多余筛选控件。

### 3.3 单栏浮层共读阅读室（`/reading/[slug]/[chapter]`）

归属 `app/(book)` 内书沉浸壳层：
- **极简护眼阅读眉栏（`.ps-system-ui`）**：桌面 `pointer: fine` `34px` / 触控平板 `pointer: coarse` `44px` / `< 640px` 移动端合并 `48px` 单栏沉浸报头；左置 `← 返回书目`、`☰ 目录抽屉`、章名；右置 `防剧透锁：开/关`、`共读气泡：开/关`、`A-/A+`（`<= 13px` 中文辅助控制标签一律 `>= 12px` `--font-ui 500`）。滚过一屏后采用 `02` `sticky + transform` 合成层上收规约并同步 `--shell-visible-h`（上滑 `>= 48px` 或轻触底边恢复）。
- **默认 100% 纯净居中单栏书页**：落于 `--bg-sheet`（`--measure-book: min(100%, clamp(32em, 40em, 720px))`，`Noto Serif SC`、`line-height: 1.92` / 移动 `1.78`、`cjk_indent` 首行缩进 `2em`）；正文内嵌插图经 `/api/private/media/books/[bookId]/[file]` 加载并带固有 `width`/`height` 防 CLS，夜间仅对 `is_bright = 1` 亮图精准柔化；段末落**无框半透微红圆滴**（`20px` `var(--font-en)` 衬线数字）。
- **左侧覆盖式「分章目录抽屉」**：点击 `☰ 目录抽屉` 滑出，列出全书章节与个人已读 `✓` 标记；**开启防剧透章节锁时，强制隐藏所有未读章节（`chapter_index > enrollment.last_chapter_index`）的气泡密度数与直达链接，标示「未读锁定」**；
- **右侧覆盖式「共读便笺抽屉」（移动端 `65%–70%` 底部上拉抽屉）**：点击任意圆滴气泡或划线句滑出，不挤压正文；顶部筛选 `全部伙伴 / 仅看自己` 并置顶独立**「整章总批（Chapter Notes）」**槽位（不锚定具体句子，承接读完本章的宏观感叹，零新表新列直接复用 `margin_bubbles` 契约哨兵 `paragraph_index = -1`，完整继承防剧透锁与 `taken_down` 0 秒阻断，`D75`）；其下列出划句引文（朱砂左竖线）、署名、私密标记（`12×12` 单色 SVG 锁符 `私密划线`）、`〔妙批〕` / `〔同感〕` 交互按钮、严格单层回复，底部附快捷落泡素笺（支持切「划句留泡 / 整章总批」）与 `arictia` `落笔留泡` 钮。

### 3.4 长篇书评编辑器（`/reading/[slug]/essays/new`）

左栏为书评正文、可见性（`public` / `members_only`）、剧透预警与 `max_spoiler_chapter_index`（选 `public` 时实时校验引用原书字数 `<= 1000` 字红线）；右栏为「本书个人划线与气泡抽屉」一键插入带章节出处引文块。

---

## 4. 交互与业务规则

### R1 W3C 双重纯文本坐标系与抗改稿重绑定算法

100% 保留 V5.10.1 算法：记录 `TextQuoteSelector`（`quote_exact` + `quote_prefix`/`quote_suffix` `<= 24` 字）与 `TextPositionSelector`（`paragraph_index`、`char_offset_start/end`），基于剥离 `<rt>`/`<sup>`/气泡微标/隐藏元素的规范化纯文本坐标系；重绑置信度门禁（常规 `>= 0.7`，`< 8` 字短句或高频词 `>= 0.8` + 邻近加权，模糊匹配 `>= 0.85` 限 `±5` 段，歧义或删句归入文末「历史段落留批」绝不强绑）。**整章总批契约（`D75`）**：当 `paragraph_index = -1`（`CHAPTER_NOTE_PARAGRAPH_INDEX`、`quote_exact = ""`、`char_offset_start = 0`、`char_offset_end = 0`、`note_text` 非空）时，`rebindTextAnchor` 显式返回 `{ status: "chapter_note" }`，绝不参与段内模糊匹配，也不归入失锚历史留批。

### R2 流式拆章、版权依据审计与紧急撤书 `taken_down`（D07、D51、D53）

- 仅 `admin` 上传书籍，必选登记 `copyright_basis`（`'public_domain' | 'licensed' | 'club_internal_study'`），经 `upload_jobs` 异步状态机（默认 `<= 25 MB`，Pro + `maxDuration = 300` 可至 `50 MB`）+ `fflate` 流式解压：拦截 `META-INF/encryption.xml` DRM 加密、支持单 XHTML 多章 TOC `#fragment` 切分、插图路径归一与 `sharp` 写入固有 `width`/`height` + `is_bright`、自动探测 `GB18030 / UTF-16 / UTF-8` `.txt`、重拆章原位保留 `reading_chapters.id`、原书插图入库 `private-media/books/<bookId>/<randomUuid>.<ext>` 并强制写入 `media_assets.chapter_index`，完成后立即删 `staging` 原包；不引入离线正文缓存或整本导出接口。
- **紧急版权撤书 `reading_books.status = 'taken_down'`**：0 秒联动阻断四大通道——章节页/接口返 `403/410`、`/api/private/media/books/[bookId]/[file]` 拒签、FTS 索引清除/屏蔽、关联书评下线折叠并刷新 `reading:<slug>`。

### R3 三态准入谓词、去自动章节剧透锁与进度/时长同步（`D53`、`D93`、`D94`、`D95`）

- **书目三态与五类准入谓词（取代旧双分支防剧透章节锁，待 Track 4 全量切换）**：
  - 全通道必检未版权下架 `L`（`b.status IN ('recruiting','active','concluded') AND b.taken_down_at IS NULL AND COALESCE(b.deleted_from_status,'') <> 'taken_down'`）；公开可见 `P = L AND b.deleted_at IS NULL`；
  - 公开大厅/搜索/RSS 使用 `P`；书目页详情使用 `P OR (A AND E AND L)`（拆分公共缓存与私有动态查询防泄露）；正文/插图/书内检索使用 `A AND L AND (E OR (P AND b.status = 'concluded' AND b.access_mode = 'concluded_members_readonly'))`；**新增报名使用 `A AND P`（明确开放已结营 `concluded` 补报名）**；共读批注/回复/进度互动使用 `A AND E AND L`（普通软删后已报名老成员照常读写）；
  - **不再按 `enrollment.last_chapter_index` 拦截未读章节、目录气泡密度或抹空长评正文**；共读新章以「首读默认清洁纸面 + 章末一键查看本章批注 + 按书开启始终显示批注」保护首读沉浸，长评保留 `has_spoiler_warning` 为一行直白提示。
- **双轨续读与前台阅读时长同步（`0013` / `0014` 已上线，`0015` 升级多端并集）**：本地保留 `650ms` 即时续读位，Web 网络同步合并为 5 分钟活跃批/切章/离页去重 `sendBeacon`（仅统计可见获焦且 120s 内有交互的前台时长并跨页签去重）；Track 4 迁移 `0015` 引入 `reading_time_days` 按 UTC 日分桶做多设备区间并集去重，且 `timeOnly` 请求解耦 `updated_at / last_read_at / current_chapter_index`。
- **移动端划线**：监听标准 `selectionchange` + 防抖浮条（底部双层纤窄刊笺条，避让系统原生选区菜单）；所有气泡写接口接入 `01` `action_rate_limits`。

### R4 独立关系表并发安全、撤回治理与公开书评引文上限（D10、D49）

- 气泡单层回应与轻表态拆分至独立表 `margin_bubble_replies`（含 `user_id`、`author_id`）与 `margin_bubble_reactions`（`UNIQUE(bubble_id, user_id, kind)`），彻底消除 JSON 并发覆盖；气泡有他人回应时发起人删除置为 `'[批注已撤回]'` 保留上下文；`public` 长篇书评引用原书累计净字数服务端硬阻断 `<= 1000` 字；气泡收到回应触发 `bubble_replied` 站内通知。

---

## 5. 数据表（共读 7 张表对象）

完整保留 V5.10.1 全部 7 张表与显式 `ON DELETE` 外键策略：`margin_bubbles`（`target_type` 覆 `'work' | 'work_chapter' | 'book_chapter'`）、`margin_bubble_replies`、`margin_bubble_reactions`、`reading_books`（含 `status = 'taken_down'`、`copyright_basis`、`access_mode`）、`reading_chapters`、`reading_enrollments`、`reading_essays`（含 `max_spoiler_chapter_index`）。外键矩阵与 `01` §4 R3 完全一致。

---

## 6. 权限、缓存、SEO 与验收标准

- `/reading` 与 `/reading/[slug]` 公开壳走 `'use cache'` + `cacheTag('reading:' + slug)`（`noindex`）；进度矩阵严格隔离于私有 `<Suspense>`；`/reading/[slug]/[chapter]` 与私有接口/插图由 `proxy.ts` 首字节真 `403` 把关并注入 `withPrivateNoStore()` + `noindex, nofollow, noarchive`。
- **验收标准**：
  - [ ] 共读阅读室默认呈现纯单栏黄金书页（零常驻三栏挤压），点击 `20px` 无框微红圆滴气泡流畅滑出覆盖式便笺抽屉（移动端底抽屉），点 `☰ 目录抽屉` 验证防剧透锁开启时第 `last_chapter_index + 1` 章起隐藏气泡密度数；全页中文小字 `>= 12px` `--font-ui 500`，私密划线采用 `12×12` 单色 SVG 锁符零 Emoji。
  - [ ] 页面、插图、检索、进度矩阵四入口全通过防剧透红队验证：未登录零成员名单泄露；`concluded_members_readonly` 下已报名慢读成员仍被锁定在 `last_chapter_index`；`taken_down` 0 秒阻断；`public` 书评引文 `> 1000` 字拦截；并发回应/轻表态零覆盖。
