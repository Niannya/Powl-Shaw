# 05 正赛馆、活动循环转轮与盲审活动底座（V6.0+）

> **2026-12-20 现网与 `v0.2.5` 加固同步（`D89`、`D91`）**：
> - **当期页投稿入口与开关状态（`D89`）**：`/powlshaw/current` 与 `/events/current` 在 `intakeOpen === true` 时渲染主按钮「前往投稿」（直达 `/desk/editor?event=<slug>` 自动预选本场），并清晰标示「收稿中 / 暂停收稿」「评议开放中 / 暂停评议」；`intake_open` 在普通投稿入口对包括管理员在内的所有用户统一生效（编务补录走 `/desk/curator/[slug]/intake` 代收稿）。
> - **多轮常规活动归并归档、轮次跳回与查询优化（`D91`）**：常规活动（`special_event`）支持后台新建/追加多轮次及经 `parent_event_id` 归并；进行中多轮系列的已归档前期轮次永久链接统一跳回 `/events/current`，全系列结束后合并为单一往期页面与统一评议卷并按「轮次 → 组别/赛道」呈现 `<Stamp>` 晋级签（盲审期隐藏）；策划台与活动卷完成批量化与并行查询重构（100 篇稿件查询 `~213→≤25`，活动卷耗时 `-45.1%`）。
> - **当期转轮紧凑对齐（`D91`）**：`CycleWheel` 在 1–2 项无前置邻项的当期页面从第 1 行起排，消除顶部 136px 空白下沉并校准多字活动名/轮次名垂直居中与字阶比例。
> - **自定义赛道类别**：除内置 `literary / fantasy / scifi / out_of_comp / special` 外，支持策划人在后台输入并复用自定义类别（`custom:<name>`）。

> 2026-12-13 已批准修订。以 [总纲 D76–D85](./00-master.md#renewal) 优先，以下旧条款与修订冲突的部分失效。

> 状态：终审定稿待实施 ｜ 取代：`../v5/05-events.md`（V5.10.1）
> 阶段：P4 ｜ 依赖：`01`、`02`、`03`、`04` ｜ 关联决策：D05、D09、D14、D15、D23、D33、D41、D48、D54、D55、D68–D75

---

## 1. 目标与范围

本模块定义破晓正赛馆（`/powlshaw`）、历年活动页（`/events`）、动态赛道模型、不可变首次交稿时间与外场判定、通过票人工确认机制、盲审 5 类侧信道封堵与 `submitted_sealed` 状态闭环、多轮父子活动、策划人编务台与结项勘误机制。（原实验特活玩法——危机合约算分、交换写作、接龙场景树、文学地图、双阵营 Tag BP 对决及线上翻牌抽词均依 **`D73`** 全栈取消实现并单独归档于 `deferred/lab-deferred.md`；底层 4 张特活表在 Schema 中休眠保留。）

**相对 V5.10.1 的核心 V6 变更**（全部活动状态机、UTC 时间守卫、盲审 5 类侧信道、`submitted_sealed`、利益冲突防死锁、通过票人工确认与 8 张表结构 100% 保留，其中 4 张特活表休眠）：
1. **桌面吸顶竖排 7 阶「首尾相连循环转轮（`CycleWheel`）」+ 窄屏独立选届条 + 右侧抬升纯白连卷（D71、D74）**：彻底替代旧横向编年条与轮次分栏 Tab；桌面 `>= 1024px` 左轴吸顶落在素纸页衬（硬锁竖排 `flex-direction: column`，最新届与首届循环接缝附细虚线标，正赛 `Newsreader` 巨数 `10/09`，活动 `Noto Serif SC` 节令巨字 + 右上年份上标 `冬²⁶/夏²⁵`，焦点位置恒定不动；`< 1024px` 切换为独立横向可滚动选届条 `EditionStrip`），右侧文章目录抬升为纯净白书页（`#FFFFFF` / 夜 `#1C1A18`，`2px` 朱砂顶线），一镜到底连续下滑阅读并直连当届 `/reviews/[eventSlug]` 与全卷合订本建书篮；
2. **第 10 届起废除「科幻 / 奇幻」硬二分分类（D69）**：`event_tracks.track_variant` 保留既有 4 项（`fantasy | scifi | out_of_comp | special`）完整渲染第 1–9 届历史档案，新增 **`'literary'`** 作第 10 届起默认无分类主赛道；
3. **历年活动同构归档与 `/lab` 实验室延后解耦（D73）**：正赛与活动页（含过往举办过的实验活动作品归档）统一按纯净作品文集呈现，活动规则与线下抽签关键词通过活动导语 `manifesto_markdown` 纯文字说明（不做结构化规则凭证卡或对战组展板）；筹备中的实验企划统一在 `08` `/lab` 实验室总厅作不可点击静态占位陈列。

**不在本模块范围**：独立一级评议系统与 `.xlsx` 互导、提问箱归 `06`；单篇排版底层与合写署名归 `04`；`/lab` 实验室静态总厅视图归 `08`。

---

## 2. 使用场景

1. 作为读者，我要在 `/powlshaw` 或 `/events` 通过左侧吸顶无遮挡循环转轮（窄屏顶部选届条）轻巧切换历届正赛（`10/09/.../01` 首尾相连）或历年活动（`冬²⁶/夏²⁵/秋²⁴`），在右侧纯净书页上一镜到底连续翻阅全卷作品，并一键将整卷加入合订本或直达当届评议。
2. 作为第 10 届及之后的参赛成员，我不再被强制塞进「科幻」或「奇幻」二分标签，直接向无分类主赛道交稿，仅需在截止前锁定首次交稿时间（逾期自动归入外场）。
3. 作为策划人，我要在不改代码的前提下管理多轮父子活动、活动导语与关键词展示、盲审截稿释放与人工通过确认，且参赛时系统自动触发盲态只读锁保护公平。

---

## 3. 界面

### 3.1 正赛馆（`/powlshaw`、`/powlshaw/[edition]`）与活动页（`/events`、`/events/[slug]`）

- **桌面端 `>= 1024px`（`lg/xl`）· 左 3 栏吸顶无遮挡 7 阶首尾相连循环转轮（`CycleWheel`，落于 `--bg-page` 素纸页衬）**：
  - **吸顶与四要素硬锁**：① `position: sticky; top: calc(var(--shell-total-h) + 2rem)` 随右侧长文集滚动常驻；② 强制竖排 `flex-direction: column`（严禁将 `CycleWheel` 改为横排）；③ 上方零标题栏、零英文标签、零年份前缀遮挡；④ 7 阶循环窗口（偏移 `[-2, -1, 0, +1, +2, +3, +4]`，首届与最新届首尾相连循环滚动，**在 `01 ↔ 10` 或首末活动接缝处渲染 `1px dashed var(--border-hair)` 细接缝标**防止误读编年顺序）；焦点项（偏移 `0`）纵坐标恒定不动，右侧落 `2.5px` 朱砂竖标（昼 `#B2342C` / 夜 `#CC6258`，严禁用 `#9E3E37`）。
  - **路由与无障碍语义（D74）**：外层采用 `<nav aria-label="届次切换"><ol>` 语义列表，每阶节点均为真实 `<Link>` 指向 `/powlshaw/[edition]` 或 `/events/[slug]`，焦点项标 `aria-current="page"`，转轮内聚焦支持 `↑` / `↓` 方向键切换届次。
  - **字形与阶梯尺度**：
    - **正赛（`/powlshaw`）**：`Newsreader`（`--font-en`）阿拉伯巨数 `10 / 09 / 08 ... 01`（焦点 `108px` 字重 `600` 朱砂 `#B2342C / #CC6258`，相邻阶梯 `36px / 24px / 18px / 14px` 轻字重 `300` 渐隐；桌面 `>= 1024px` 且非降级动效时允许与 `/home` 封面巨数共享条件 `view-transition-name` 实现归位滑动，窄屏零隐藏 DOM 且样张验收不达标即降级，`D75`）；
    - **活动（`/events`）**：`Noto Serif SC` 节令巨字 + 右上等宽年份上标 **`冬²⁶ / 夏²⁵ / 秋²⁴ / 冬²⁴ / 秋²³ / 夏²³ / 春²³`**（焦点 `92px` 字重 `600` 朱砂，上标 `13px` 朱砂文本墨；相邻阶梯同步衰减，**严禁 `font-weight: 800`**）。
- **移动与平板端 `< 1024px` · 独立横向可滚动选届条（`EditionStrip`）**：卸载竖排 `CycleWheel`，在文集顶部渲染独立的横向可滚动选届条组件（每项 `<Link>` 保持 `>= 44×44px` 触控热区，`aria-current="page"` 自动滚动居中，不留 `768px` 孤立断点）。
- **右 9 栏 · 抬升纯白书页连续单页文集（`--bg-sheet` + `2px` 朱砂顶线）**：
  - 与左轴素纸页衬形成约 `3–4%` 的清雅白阶差，干净托出文章栏目；
  - 顶眉：当届/当期标题、活动导语 `manifesto_markdown`（含当届线下抽签关键词或活动规则文字说明）、快捷链接 `[当届评议 ↗]`（直达 `/reviews/[eventSlug]`）与 `[整卷加入建书篮]`；
  - 正文流：**取消一轮/二轮/决赛分页 Tab**，按轮次/分卷以极简等宽节题连续纵排一镜到底下滑；每篇作品使用干净的 `WorkIndexRow`（序号 + 第 1–9 届可选 `<TrackGlyph />` + 篇名 + 作者/隐名码 + 字数 + 行尾可选风物轻签 + 单篇 `评议 ↗` + 首句导语），入围篇目缀 `◉ 决赛入围` 微墨章；
  - 历年所有活动（含历史实验企划作品）统一按此纯白文集同构展示，仅附导语文字说明、卷尾可选**「本届/本期创作谈纪要 ↗」**入口（当策划人在 `capabilities_config_json.talkSummaryThreadId` 绑定纪要长谈帖时直达 `/salon/threads/[id]`，联动当场公开创作谈问答完整闭环《破晓旧制》「写作 → 评议 → 创作谈」三拍，`D75`）与可选结项勘误尾注，不渲染结构化规则凭证卡、对战组展板或跳 `/lab` 子页链接（`D73`）。
  - 空状态规范（`refactoring-ui §8.4`）：筹备期（`prep`）或尚无公开投稿时呈现克制排印空态占位，隐藏无效排序/筛选控件。

### 3.2 策划人编务台（`/desk/curator` 与 `/desk/curator/[slug]`）

保留正赛与常规活动所需的全部后台能力（归属 `app/(editorial)` 外刊壳层）：活动新建/克隆向导（支持 `parent_event_id` 父子轮次、显隐模式 `public_signed | stage_anonymous`、`blind_release_mode`、活动导语与关键词文本录入、可选创作谈纪要帖 `talkSummaryThreadId` 关联、`emblem_asset_key` 5 档红调东京塔受控枚举 `TOWER_TONE_KEYS`、动态赛道含 `'literary'`）、正赛通过票人工确认视图（D09）、盲审一键揭面操作台（含参赛 `curator`/`admin` 盲态利益冲突只读锁）及 `archived` 后非参赛 `admin` 只追加 Errata 勘误入口。（原规则包/BP 词池工作室与双阵营名册/对战组结算台随 `D73` 延后，见 `deferred/lab-deferred.md`。）

---

## 4. 交互与业务规则

### R1 活动生命周期、UTC 时间守卫、`events.version` 乐观锁与 Errata 勘误（D54）

100% 沿用 V5.10.1 闭环契约：
- **人工主控 + 服务端 UTC 时间守卫**：投稿写接口双校验 `events.status` 与服务端 UTC `now`；`GET /api/internal/cron/events-tick`（`GET` + `CRON_SECRET`，配 `cron_notified_flags` 去重）负责软提醒、可选自动推进、`'submitted_sealed'` 截稿释放与 `works.needs_search_reindex = 1` 检索回写兜底；
- **状态迁移有向图与防死锁**：`prep → writing` 在启用 `stage_anonymous` 时强制校验至少存在 1 名未在本活动（或父活动）参赛投稿的 `curator` 或 `admin` 作为非参赛托管结算人；`writing → prep` 仅允许 `0` 投稿时回退；`writing → review` 仅在改期延长 `writing_deadline_at` 的受控审计窗口下带乐观锁允许 `review → writing` 回退；`review → talk → archived` 揭面结算后永久不可逆，结项笔误仅允许非参赛 `admin` 追加 `errata_log_json` 勘误。

### R2 首次交稿时间锁定与精确截稿边界

同一短写事务内锁定不可变 `initial_submitted_at = now`（开启 `require_submission_audit = 1` 时送审瞬间锁定）；`initial_submitted_at <= writing_deadline_at` 归入目标正赛/活动赛道，严格晚于自动归入 `is_out_of_comp_bucket = 1` 外场赛道。

### R3 正赛通过票人工确认与静默防自投（D09）

系统绝不自动判定入围；评委表态仅作统计汇总，由策划人人工确认 `advancement_status`；后端比对当前评委 `user_id`（含 `06` `reviews.reviewer_user_id`）与作品 `work_authors -> authors.claimed_by_user_id`（含严格隔离马甲），命中时静默拦截防自投且绝不暴露笔名归属。

### R4 盲审 5 类侧信道封堵、`submitted_sealed`、揭面事务与净字数口径（D54、D73）

- **盲审 5 类侧信道封堵**：未揭面期隐藏 `created_at` 与秒级 `initial_submitted_at`、强制随机不可变 `works.slug`、按 `SHA256(event_id + work_id)` 确定性乱序、随机 4 位阶段码（同合写作品强一致）、`blind_release_mode = 'at_deadline'` 写入 `works.visibility = 'submitted_sealed'`（截稿前仅作者与非参赛 `admin` 可见，截稿批量翻转为 `'published'`）；
- **一键揭面短事务与揭面仪式**：非参赛托管结算人在 `talk` 阶段触发揭面，服务端在同一短事务内原子完成 `work_authors.is_revealed = 1`（合写强一致）、关联提问箱 `answered_held → answered_public`、置 `works.needs_search_reindex = 1` 经 Next.js `after()` 分批回写 `search_documents_fts`（失败由 `events-tick` 兜底重试）及登记 `cache.pending_tags` 批量 `updateTag`；客户端在 `talk` 阶段或揭面后 `7` 天内首次浏览按对象 ID 触发单次 `480ms` 揭面仪式；
- **全站统一净字数 `word_count` 口径**：共享纯函数计入正文 CJK 汉字与连续英文/数字单词（按词计 `1`），严格剔除 `/sidenote`、`/fold`、`<rt>`、全部 HTML 标签与标点空白，供作品字数、`06` 重评判定与 `09` 检索字数筛选统一使用。
- **延后说明（`D73`）**：原五维实验能力池（盲抽错位、合写配对引擎、线上翻牌抽词、双阵营 Tag BP 对决、阿奎那对照、场景树、文学地图、猜作者连线、对战组无记名赞成票）、`rule_snapshots` 危机合约算分复算与 Web Worker 正则探针在 V6.0 一律不实施，详见 `deferred/lab-deferred.md`。

---

## 5. 数据表（活动 8 张表对象：4 张活跃 + 4 张休眠）

完整保留 V5.10.1 全部 8 张表 Schema 与显式 `ON DELETE` 策略：其中 **`events`、`event_tracks`、`event_judges`、`event_submissions` 4 张表为 V6.0 活跃表**；**`event_participations`、`rule_snapshots`、`event_match_groups`、`event_match_votes` 4 张特活表依 `D73` 在 Schema 中休眠保留（V6.0 零读写入口）**。新增 V6 赛道枚举值：

| 表名 | V6 变更列 | 枚举与说明 |
| --- | --- | --- |
| `events` | **`emblem_asset_key`** | 对齐 `@powlshaw/contracts` `TOWER_TONE_KEYS` 5 档红调完整倒悬东京塔枚举（`'vermilion'` 正朱砂 \| `'lacquer'` 沉漆红 \| `'mist'` 素绯浅朱 \| `'amber'` 暖丹朱〔夏活/暖色特活〕 \| `'crimson'` 冷绛红〔冬活/冷色特活〕；`NULL` 回退默认正朱砂），取代旧 11 项公版铜版键 |
| `event_tracks` | **`track_variant`** | `'literary'`（**V6 新增：第 10 届起无科幻/奇幻硬分类默认主赛道**） \| `'fantasy'`（`●` 朱砂，兼容 1–9 届） \| `'scifi'`（`■` 松烟，兼容 1–9 届） \| `'out_of_comp'`（`○` 枯墨，外场） \| `'special'`（`◆` 古铜，活动） |

---

## 6. 权限、缓存、SEO 与验收标准

- `/powlshaw` 与 `/events` 主索引页走 `'use cache'` + `cacheTag('events-index')`，允许 `index, follow`（D05）；具体届次与活动页走 `cacheTag('event:' + slug)` 且默认 `noindex`；D22 下架作品对访客替换为脱敏占位行；后台编务台对参赛 `curator`/`admin` 自动降级盲态只读。
- **验收标准**：
  - [ ] 桌面 `>= 1024px` 下 `CycleWheel` 吸顶常驻、严格竖排、上方零条栏遮挡、7 阶首尾循环切换时焦点位置恒定不动且首末接缝细线清晰，`<nav><ol>` `<Link>` + `aria-current="page"` + `↑/↓` 键盘切换正常；`< 1024px` 渲染独立横向选届条 `EditionStrip`（`>= 44×44px` 热区）；右侧纯白文集取消轮次 Tab 连续下滑阅读。
  - [ ] 第 10 届新建主赛道支持 `'literary'`（无奇幻/科幻标签），第 1–9 届历史数据仍正常渲染原四赛道 `<TrackGlyph />`。
  - [ ] 盲审 5 类侧信道、`submitted_sealed` 参赛 `admin` 阻断、`events.version` 乐观锁、精确 `<=` 截稿边界、D09 不自动入围与揭面 `after()` 检索回写全部通过自动化回归。
