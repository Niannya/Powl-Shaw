Status: approved (2026-12-22)

# PowlShaw `v0.2.10` 体验精修、首页「最近评论」与统一公告日志设计文档

> 规格基线：V6.0+（`AGENTS.md` 现网演进基线、`docs/superpowers/specs/v6/00-master.md`–`09-home-archive-discovery.md`、`docs/specs/time-machine/design.md`、`docs/specs/mobile-app/spec.md`）
> 前置约束：`powlshaw-frontend`（V6 Layer 0–2 刚性底线）、`modern-web-guidance`（`toolbar` / `copy-button` / `css-layout`）、`refactoring-ui`（Workflow B/C 层级与色阶律）

---

## 1. 痛点与场景

结合真机（Android 客户端 + QQ 群粘贴 + 移动端阅读器 + 时光机页）实测反馈与首页桌面留白现状，本期聚焦 6 项闭环任务：

1. **书摘分享样图不实时刷新**：用户在 `ExcerptShareDialog` 切换 4 套版式或勾选「跟随当前阅读字体 / 段落首行缩进两字 / 附带批注 / 显示章节出处 / 显示日期与破晓印记 / 附带原文地址」时，样图停留在旧图或长时间卡滞。根因在于每次勾选均重复等待全量 `document.fonts.load`（最高 4.5s 超时）+ 无上限 `document.fonts.ready` + 2× DPR 完整 PNG 编码完成才替换 `<img src>`，且移动端弹窗整体滚动导致下方勾选时上方样图移出视口、默认字体态勾选「跟随当前阅读字体」缺乏当前字体提示。
2. **Android「复制图片」在 QQ 弹窗点确定仍发送失败**：QQ 已识别剪贴板 MIME 并弹出「确认发送剪贴板中图片？」，但点击「确定」后发送失效。根因在于 `PowlShawClipboardPlugin` 仅将私有 `cacheDir/clipboard/` 的未导出 `FileProvider` URI 写入剪贴板，未在 `AndroidManifest.xml` 声明目标包 `<queries>`、未调用 `grantUriPermission()`，且 NTQQ/部分国产 ROM 在跨进程压缩发送时强依赖可公开解析的 `MediaStore` 图片 URI。
3. **选中文段后弹出的 `SelectionFloatBar` 版面臃肿折行**：在 390px 手机屏上，4 个带完整外框的按钮与字数摘要使用 `flex-wrap` 自动折成 3–4 行、高达 ~200px 的大方框，严重遮挡底部多行正文。
4. **时光机按钮展开剧烈顶高页头 + Android 状态栏压字**：`/past` 手机端页头 `.wp-masthead-top` 使用 `flex-wrap: wrap`，点击「时间机器」展开 `· 穿越未来 →` 后宽度超限导致整个按钮掉到副标题下一行，整页向下跳动约 50px（高 CLS）；同时 `/past` 页头缺少 `var(--safe-area-top)` 导致 Android 边到边状态栏压住「破晓：海纳阎锡山」。
5. **首页 `/home` 右侧空白区域缺少读者动态板块**：桌面端（`>= 1024px`）倒悬东京塔尖下方（自「历年破晓」至「公告」全段）右侧存在约 290–350px 宽、超 1200px 高的连续空白带，需要新增一个在视觉层级与配色上贴合破晓气质、又不抢占左栏主卷焦点的「最近评论」板块。
6. **站内公告区更新日志同步与全链交付**：在首页「公告」区域沉淀一份持久可续写的置顶更新日志手风琴，并规定后续每次版本更新持续修订此公告；全部改完后经 Powertools 调用 Codex 交叉验证，随后发布 GitHub、网页、`v0.2.10` 双端 APP 并同步全仓更新日志与 GitHub 文档。

---

## 2. 选定方案与取舍

### 2.1 书摘分享弹窗实时渲染（#1）

- **选定方案**：
  - **两阶段零阻塞渲染**：抽离同步绘制函数 `drawExcerptCardSync()` 与字体加载结果内存缓存（已就绪字体组 0ms 跳过）；任何选项切换时**当帧同步重绘可见 `<canvas>`**（`< 16ms` 即时响应），仅在切换到未加载字体时异步加载并在完成后无闪烁补刷一次（给 `document.fonts.ready` 加有界超时，绝不永久挂起）。
  - **异步 PNG 预编码与移动长按兼容**：绘制完成后于微任务/防抖后异步调用 `canvasToPngBlob()` 更新缓存 Blob 与透明覆盖（或无缝同步）的 `<img>` 层，保留手机浏览器长按存图与同步手势剪贴板复制能力，同时彻底解耦预览响应速度与 PNG 压缩耗时。
  - **移动端固定可视预览 + 字体提示**：在 `< 640px` 视口下将预览区置顶固定（`max-h-[34dvh]` 紧凑可视区）与下方独立滚动选项区分离，勾选任意项时肉眼实时看见样图变化；在「跟随当前阅读字体」旁标示当前生效阅读字体名（如 `（当前：思源宋体）`），消除默认字体勾选无变化的困惑。

### 2.2 Android 剪贴板图片跨应用粘贴与选文浮条重构（#2）

- **选定方案（Android 剪贴板）**：**单槽 `MediaStore` 公共图片 URI + 显式包授权双保险**。
  - Android 10+（API 29+）零权限向 `MediaStore.Images.Media.EXTERNAL_CONTENT_URI`（`Pictures/PowlShaw`，`IS_PENDING=1 -> 0`）写入新时间戳 PNG 获取全新 `content://media/external/images/media/<id>`（防止 QQ 缓存旧 URI 缩略图），写入系统剪贴板并尝试 `grantUriPermission` 后，再自动删除 `SharedPreferences` 记录的**上一张**剪贴板专用 MediaStore 行，确保相册中永远最多仅留 1 张最新剪贴板槽位、绝不刷屏相册。
  - Android < 10 或 `MediaStore` 写入异常时自动降级 `FileProvider`（`cacheDir/clipboard/`），同时在 `AndroidManifest.xml` 中增加 `<queries>` 声明常见社交与输入法包（QQ / TIM / 微信 / 企业微信 / 讯飞 / 搜狗 / 百度 / Gboard 及 `ACTION_SEND image/*`）并调用 `context.grantUriPermission(..., FLAG_GRANT_READ_URI_PERMISSION)`。
  - 同步补齐 `PowlShawAndroidUtils` 单元测试与 iOS 剪贴板核查（iOS `UIPasteboard.general.setData(..., UTType.png.identifier)` 同时补充 `UIImage` 多表征兼容性核验）。
- **放弃备选**：纯 `FileProvider` 不写相册（在部分 NTQQ/国产 ROM 上因缺少公共 MediaStore 路径仍有发送失败风险）；每次复制新增独立相册图（反复调版式会产生大量冗余图片）。
- **选定方案（`SelectionFloatBar` 版面重构）**：**底部双层纤窄刊笺条**。
  - 保留顶层 `popover="manual"` 与防误清选区锁存机制，补充 `role="toolbar"` 与方向键/Esc 键盘支持（遵循 `modern-web-guidance` `toolbar`）。
  - **窄屏（`< 640px`）**：双层紧凑结构——上层极窄元数据行（`min-h-[32px]`，左侧显示 `已选 X 段 · Y 字`，右侧独立 `44×44px` 触控区 `[×]`）；下层单行等分不折行操作轨，取消逐项独立边框盒子，改以内部 `1px var(--border-hair)` 竖线分隔，主操作「添加批注」以轻朱砂微晕 `--surface-bubble-drop` + `--accent-vermilion-ink` 建立唯一视觉重心；总高度从 ~200px 压降至 ~82px。若同时出现 4 项操作（含「转入随记」），自动切换为紧凑上下排（图标上/短字下 `>= 44px` 高）保证 390px 屏零折行零溢出。
  - **桌面端（`>= 640px`）**：自动舒展为单行精炼横向刊笺条（左侧摘要+短摘引 + 细竖线 + 分段按钮组 + `[×]`）。

### 2.3 时光机按钮展开显示优化（#3）

- **选定方案**：**原位向左平滑浮展 + 补齐顶部安全区**。
  - 锁定 `.wp-future-anchor` 占位容器宽度为静默态「四叶扇 + 时间机器」（`flex-shrink: 0`），`.wp-masthead-top` 窄屏改为 `flex-wrap: nowrap` + 品牌区 `min-width: 0; flex: 1`，杜绝任何折行与页头跳高（`CLS = 0`）。
  - 悬停、键盘聚焦或移动端首次轻触（`data-tm-armed="true"`）时，按钮主体以绝对定位锚定右侧（`position: absolute; right: 0; top: 50%; transform: translateY(-50%)`）**向左侧平滑展开为复古素纸微浮签**（`background: var(--wp-sheet)` + `1px solid var(--wp-border-strong)` + 柔和纸影），展示旋转四叶扇与朱砂色 `时间机器 · 穿越未来 →`，不挤动站名、不推高导航栏。
  - 同步在 `.wp-masthead-top` 顶部补齐 `padding-top: calc(18px + var(--safe-area-top))`（桌面 `calc(26px + var(--safe-area-top))`），彻底修复 Android Edge-to-Edge 状态栏压字问题；同步巡检 `/` 扉页左下角 `PrologueTimeMachineTrigger` 移动端展开样式，确保双向一致零偏移。

### 2.4 首页右侧「最近评论」板块设计（#4）

- **数据范围**：聚合全站三类**纯公开、已揭面、非剧透**互动，按时间倒序取最新 8 条：
  1. **作品评论（`comments`）**：`deleted_at IS NULL AND has_heimu_spoiler = 0` 且所属作品 `visibility = 'published'`，匿名作者严格沿用 `is_work_author_anon` 脱敏与 `loadPublicBadgesForRows` 公开昵称，链接直达 `/works/[slug]#comment-[id]`。
  2. **展厅公开回复（`salon_replies`）**：所属 `salon_posts` 满足 `deleted_at IS NULL AND visibility = 'public' AND is_collapsed = 0`，链接直达 `/salon/threads/[postId]#reply-[id]`（若属 `notes` 频道则直达 `/salon/notes#post-[postId]`）。
  3. **评议附言（`review_postscripts`）**：所属 `reviews.deleted_at IS NULL`、活动 `events.taken_down_at IS NULL` 且关联稿件为公开已揭面（满足 `ELIGIBLE_REVIEW_PREDICATE_SQL` 与 `ALL_WORK_CREDITS_REVEALED_SQL`，绝不泄露未揭面盲审稿与 `reviewer_user_id`），链接直达 `/reviews/[eventSlug]?track=[trackSlug]#review-[reviewId]`。
  - 所有写接口（新增/删除作品评论、展厅回复、评议附言）同步失效 `home`（或专用 `home-comments`）缓存标签，保证新评论及时呈现。
- **视觉层级与色彩设计（靛青眉批·冷暖纸阶）**：
  - **层级逻辑（遵循 `Refactoring UI` Law 1/2/5/6 与 V6 Layer 0–2）**：
    - 网页画布层：`--bg-page`（四案素纸）
    - 左栏主卷层（近期新作 / 历年破晓 / 历年活动）：最高白阶 `--bg-sheet` + `2px --ink-primary` 顶栏 + 朱砂主印色
    - 公告辅助层：暖灰 `--bg-panel`（`--bg-whisper`）
    - **右栏「最近评论」眉批层**：采用 V6 `core` 区原生注册的**靛青色系（`--accent-indigo` / `--accent-indigo-ink`）**作为次级冷调纸阶，在 `tokens.css` 集中定义并经 `verify-tokens-contrast.mjs` 全量 4 素纸 × 昼/夜 `culori` 对比度审计：
      - 日间底色：`--surface-home-comments: color-mix(in oklab, var(--accent-indigo) 3.5%, var(--bg-whisper))`（微冷宣青纸面，比纯白主卷沉半阶，比暖灰公告多一分清朗书房边注感）
      - 夜间底色：`--surface-home-comments: color-mix(in oklab, var(--accent-indigo) 6%, var(--bg-sheet))`（低眩光月靛夜笺）
      - 脊线与分隔：`--border-home-comments-spine: color-mix(in oklab, var(--accent-indigo) 46%, var(--border-hair))`（左侧 `2px` 细靛青竖脊替代粗黑顶栏，瞬间区分主卷与边批），条目间 `1px var(--row-rule-l3)` 细丝线。
      - 排印层级：区块题眉用小字追踪衬线 + 英文副标 `RECENT COMMENTS`（可选或保持纯中文「最近评论」与左栏一致——默认保持与左栏「近期新作 / 历年破晓 / 公告」完全统一的中文衬线标题风格，不堆杂乱英文装饰）；每条含：① 评论者公开名（`--ink-primary`, `13px`, `500`）+ 极轻来源分类签（`作品` / `展厅` / `评议`，`12px --font-ui --accent-indigo-ink`）+ 右侧相对/日期时间戳（`12px --font-mono --ink-muted`）；② 2 行截断评语摘要（`--font-marginalia` 朱雀仿宋 `13.5px`, `--ink-secondary`, `line-clamp-2`）；③ 出处篇名（`《…》`, `12.5px --accent-indigo-ink`，悬停细下划线）。
- **响应式落位**：
  - **`>= 1024px` 桌面端**：倒悬东京塔位于 Upper Stage（Hero + 文学时钟 + 近期新作）；其下的 Lower Stage 升级为双栏网格（左栏宽 `calc(100% - var(--track-mr))` 承接「历年破晓 / 历年活动 / 公告」与上方「近期新作」严格左对齐；右栏宽 `calc(var(--track-mr) - 1.5rem)` 承接「最近评论」并设 `position: sticky; top: calc(var(--shell-visible-h) + 1.5rem)` 随滚动优雅伴随，零遮挡塔尖）。
  - **`< 1024px` 移动与平板端**：折叠为单栏，落于「近期新作」与「历年破晓」之间，保持读者发现动线连贯（无右侧挤压、390px 零水平溢出）。

### 2.5 首页「公告」区统一更新日志与持续演进规范（#5）

- **选定方案（用户已拍板方案 2）**：
  - 在生产库 `bulletins` 中维护**单条置顶手风琴公告**（确定性 ID：`bulletin-site-changelog`，`is_pinned = 1`）：摘要为 `破晓站点与客户端近期更新日志（截至 v0.2.10）`，展开后按版本倒序清晰列出 `v0.2.10`、`v0.2.9`、`v0.2.8`、`v0.2.7`、`v0.2.6`、`v0.2.5` 及前期重点演进，保留全部既有非日志类公告不被覆盖或挤出首页。
  - 新增幂等运维脚本 `apps/web/scripts/sync-changelog-bulletin.ts`（支持 `--dry-run` 预检并调用线上同款 Markdown 净化管线），并在 `AGENTS.md` 固化工程约定：**此后每次发版更新均同步修订此公告记录**。

### 2.6 全仓交叉验证、三端发版与文档同步（#6）

- 全部改动与本地双门禁（`verify-tokens-contrast.mjs` + `pnpm verify` + `pnpm build` + 四视口真机浏览器渲染验收）通过后，通过 `agy-powertools_external` 调用本地 **Codex** 对本轮全量改动执行独立交叉代码审查与风险验证，并立即修复发现的所有问题。
- 完成后推进版本至 **`v0.2.10`**（新建 `apps/web/src/config/mobile-releases/0.2.10.json`、同步 `apps/mobile` Android/iOS 版本号与离线壳、更新 `CHANGELOG.md`、`README.md`、`AGENTS.md` 及生产库公告表），推送 GitHub `main` 触发 Vercel 网页线上部署，并打 `app-v0.2.10` 标签触发 `.github/workflows/mobile-release.yml` 完成双端 APP 构建发布与现网巡检。

---

## 3. 交互与全状态设计

| 场景 / 状态                       | 覆盖模块                                | 具体行为与无障碍约束                                                                                                                                                                                                                                 |
| --------------------------------- | --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **正常主路径**                    | 书摘弹窗 / 选文浮条 / 时光机 / 首页评论 | 书摘点击任意开关 `< 16ms` 即时刷新样图；Android 点击复制图片后切至 QQ/微信可直接发送；选文浮条双层单行等分不折行；时光机点击原位向左展露零跳动；首页右侧吸顶展示 8 条最新公开评论直达原文锚点                                                        |
| **加载态（`loading`）**           | 书摘字体按需下载 / 首页缓存加载         | 书摘切换未缓存字体时当帧先以现成字栈瞬时重绘，仅在微弱文字区轻提示字体加载中（零旋转 Spinner），字体就绪后无缝补绘；首页「最近评论」随 SSR `'use cache'` 首屏直出零闪烁、零 CLS                                                                      |
| **空数据态（`empty`）**           | 首页「最近评论」                        | 当全站暂无可公开展示的评论/回复/附言时，渲染破晓既有克制 `<EmptyState>`（不展示多余筛选或链接）                                                                                                                                                      |
| **错误与降级态（`error/retry`）** | Android 剪贴板 / Web 剪贴板 / 书摘导出  | Android 10+ `MediaStore` 异常自动降级 `FileProvider` + 显式授权；Web 浏览器不支持 `ClipboardItem` 时保留清晰提示与长按 `<img>`/「分享或存图」兜底；`prefers-reduced-motion: reduce` 下时光机零旋转直切且浮条零动画                                   |
| **权限、盲审与隐私隔离**          | 首页「最近评论」                        | 仅查公开已发布作品评论、公开未折叠展厅回复、公开已揭面评议附言；严禁泄露 `reviewer_user_id`、`username`、黑幕剧透、私密共读批注、草稿/仅成员可见内容与未揭面匿名作者真名                                                                             |
| **响应与无障碍**                  | 全改动页面                              | 严格锁死 `640px / 1024px / 1280px` 三档断点（零 `768px` / `md:`）；`pointer: coarse` 触控热区 `>= 44×44px`；`:focus-visible` `2px` 清晰外环；全站可见文案收口于 `apps/web/src/config/site-copy.ts`；通过 `verify-tokens-contrast.mjs` 全部对比度校验 |

---

## 4. 范围与不做清单（Not Doing）

### 本期实施范围

- `ExcerptShareDialog` + `excerpt-card-export.ts` 同步即时重绘、字体缓存加速、移动端固定预览布局与当前字体提示；
- `PowlShawClipboardPlugin.java` + `AndroidManifest.xml` + `PowlShawAndroidUtils` 单槽 `MediaStore` + 显式包授权双保险（及 iOS 剪贴板复核）；
- `SelectionFloatBar.tsx` + `globals.css` 底部双层纤窄刊笺条重构；
- `TimeMachineReturnButton.tsx` + `time-machine.css` 原位向左平滑浮展（`CLS = 0`）与顶部安全区修复（同步巡检 `/` 扉页入口）；
- `/home` 右侧「最近评论」数据查询、缓存失效、DTO、令牌与靛青眉批视觉组件落地；
- 生产库置顶更新日志公告同步脚本与现网写入，以及 `AGENTS.md` 持久约定；
- Codex 交叉验证、修复闭环、`v0.2.10` 三端发版与 GitHub 文档全量同步。

### 明确不做（Not Doing）

- 不新增数据库表或执行数据库结构迁移（100% 复用现有 53 表索引）；
- 不在首页「最近评论」中混入需报名/登录权限的共读室私密或同读批注（`margin_bubbles`），防止访客越权或剧透；
- 不新增任何第三方 npm 依赖或 UI/动画库；
- 不触碰 `D73` 延后禁建的 `/lab/*` 任何功能；
- 不改变左栏「近期新作 / 历年破晓 / 历年活动」既有信息密度与倒悬东京塔几何比例。

---

## 5. 验收标准（AC）

- **AC-01（书摘样图实时刷新）**：`Given` 用户在桌面或手机端打开 `ExcerptShareDialog`，`When` 切换 4 套版式或勾选/取消任意 6 项排版开关，`Then` 预览样图在单帧内（`< 50ms` 感知延迟）实时更新且手机端操作选项时预览保持在可视区域内；若切换至尚未下载的字体，待字体就绪后自动补刷精确字形，导出/复制的 PNG 与样图 100% 一致。
- **AC-02（Android 剪贴板图片粘贴发送）**：`Given` Android 客户端调用 `PowlShawClipboard.copyImage`，`When` 写入合法 PNG，`Then` Android 10+ 写入单槽 `MediaStore` 公共 URI 并清理上一张旧剪贴板槽位，同时对已知社交/输入法包授予只读权限（低版本或异常降级 `FileProvider` + 显式授权），确保 QQ/微信读取并成功发送最新书摘图且不刷屏相册；JVM 单测覆盖路径校验与防误删逻辑。
- **AC-03（选文浮条重构版面）**：`Given` 390×844 手机视口选中单段或多段正文，`When` `SelectionFloatBar` 弹出，`Then` 浮条以双层纤窄刊笺条呈现（顶部字数+关闭，底部单行等分不折行分段按钮），总高度 `<= 96px`、零水平溢出、全部触控热区 `>= 44×44px`；桌面 `>= 640px` 合并为单行横向条且支持键盘方向键与 `Esc`。
- **AC-04（时光机按钮零抖动展开与安全区）**：`Given` 390×844 移动端与 1440×900 桌面端访问 `/past`，`When` 悬停/聚焦或首次轻触右上角「时间机器」，`Then` 按钮原位向左平滑浮展为「时间机器 · 穿越未来 →」，页头高度变化为 `0px`（`CLS = 0`）、不换行掉入副标题下；且页头顶部正确响应 `var(--safe-area-top)` 不再被系统状态栏遮挡。
- **AC-05（首页右侧「最近评论」层级与安全隔离）**：`Given` 1024/1280/1440 桌面端与 390 移动端访问 `/home`，`When` 浏览页面，`Then` 桌面端在倒悬东京塔尖下方右侧空白栏吸顶展示「最近评论」靛青眉批卡片（移动端位于「近期新作」与「历年破晓」之间），聚合作品评论 + 展厅公开回复 + 评议附言最新 8 条并直达锚点；未揭面盲审、黑幕剧透、`reviewer_user_id` 与非公开内容零泄露；全部色值经 `verify-tokens-contrast.mjs` 四素纸昼/夜对比度全绿。
- **AC-06（首页置顶统一更新日志公告）**：`Given` 访客访问线上 `https://powlshaw.com/home`，`When` 查看「公告」区，`Then` 顶部呈现 1 条置顶折叠手风琴汇总近期版本更新日志（截至 `v0.2.10`），原有其他公告完整保留；`AGENTS.md` 已记录后续每次发版持续更新此公告的规范。
- **AC-07（Codex 交叉验证、全门禁与三端发版）**：`Given` 全部代码修改完毕，`When` 完成 Powertools Codex 交叉验证并修复全部反馈，执行 `verify-tokens-contrast.mjs`、`pnpm verify`、`pnpm build`、四视口真机浏览器截屏核验，`Then` 全部零错误通过，随后成功推送 GitHub `main`、部署线上网页、触发并发布 `app-v0.2.10` 双端客户端，且 `CHANGELOG.md`、`README.md`、`AGENTS.md` 与 `0.2.10.json` 全部对齐。
