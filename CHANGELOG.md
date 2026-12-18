# 更新日志（Changelog）

本文件记录 **破晓 PowlShaw** 近期在现网主应用（`apps/web`）、数据与契约层（`packages/*`）以及跨端移动客户端（`apps/mobile`）的主要演进与修复，按时间倒序排列。

---

## [2026-12-18] 移动客户端 `app-v0.2.0` — 崩溃根治、双轨离线阅读与弱网体验重构

### 致命故障修复

- **修复真机 APP 根布局崩溃循环（P0）**：排查 Capacitor Android/iOS 原生注入脚本（`JSExport.java` / `native-bridge.js`）发现 `window.Capacitor.Plugins.App.addListener` 同步返回普通对象 `{ remove }` 而非 `Promise`，此前直接链式调用 `.then()` 导致 `NativeAppBridge` 在 `RootLayout` 同步抛出 `TypeError` 并触发 `global-error.tsx` 死循环；现封装 `addCapacitorListener` 统一兼容同步与异步句柄，并为 `NativeAppBridge` 套上独立 `NativeBridgeErrorBoundary` 彻底隔离原生桥接异常。
- **修复错误页重试按钮无反馈（P0）**：全面升级 `apps/web/src/app/global-error.tsx` 与 `error.tsx`——点击「重试」立即切换为加载态并给出无障碍状态提示，若 `reset()` 无法恢复则自动执行硬刷新兜底；同步补齐安全区避让、昼夜模式自适应、「强制刷新」、直达「离线书架」与 APP 内「切换线路 / 离线中心」入口。
- **修复 Android 业务 403/404 页面被误拦截（P1）**：在 `apps/mobile/android/.../MainActivity.java` 定制 `BridgeWebViewClient`，仅在真实网络层失败或上游网关异常（`HTTP 502–504`）时跳转离线中心并附带诊断错误码，不再劫持站点自身的 `403`（盲审门禁）与 `404` 页面。

### 离线阅读缓存与离线书架

- **双轨离线阅读缓存（IndexedDB + 原生沙盒文件系统双向同步）**：
  - 在公开作品阅读页（`/works/[slug]*`）与已解锁共读章节页（`/reading/[slug]/[chapter]`）自动留存最近 30 篇阅读记录（可在离线书架开关或一键清空），同时在阅读眉栏与移动端工具抽屉新增一键「离线保存 / 已离线保存」钉选按钮；
  - 严格遵守 V6 盲审与共读防剧透底线，仅缓存服务端已合法下发给当前读者的正文与公开/匿名舞台署名，绝不越权预拉未解锁章节；
  - 新增 `/offline` 离线书架页与内置素纸阅读器（支持 `A-` / `A+` 字号调节与昼夜素纸），在 Capacitor APP 内同步镜像写入 `Directory.Data/offline-library/`，确保**彻底断网冷启动也能在本地离线中心直接翻阅全部已缓存篇目**。

### 弱网体验与连接优化

- **交互式原生离线中心与线路切换**：重写 `apps/mobile/scripts/build-shell.mjs` 生成的 `offline.html`，提供实时连通测速（7 秒超时诊断与耗时反馈）、错误原因解析、自定义 HTTPS 镜像地址持久化切换（`MainActivity` 单域安全放行）以及内嵌离线书架阅读器。
- **安全静态资源 Service Worker（`/sw.js`）**：严格仅缓存 `/fonts/*`、`/_next/static/*`、`/brand/*`、`/plates/*`、`/textures/*` 及 manifest 等公开静态资源，大幅降低弱网下中文字体分片重复下载耗时；绝不缓存 `/api/*`、私密路由、登录态或含动态 CSP Nonce 的 HTML。
- **弱网视觉反馈**：新增顶部 `2px` 朱砂路由加载进度丝线（语义化 `<progress>`，尊重 `prefers-reduced-motion`）以及非阻塞断网/切网状态横幅（监听浏览器事件与 Capacitor `Network` 插件）。
- **iOS 防白屏打磨**：`SceneDelegate.swift` 为 `WKWebView` 补齐昼/夜原生底色，消除深色模式下冷启动白闪。

### 文档与仓库主页

- 同步更新 GitHub 仓库描述与 Topics，重写 `README.md` 展示最新 V6.0+ 项目进度，并建立本 `CHANGELOG.md`。

---

## [2026-12-18] 移动客户端首版 `app-v0.1.0` — Android / iOS 容器封装与自动化发布

- 新增 `apps/mobile/`（Capacitor 8.7.1 + 官方 9 项插件），生成 Android SDK 36 与 iOS 15+ Swift Package Manager 原生工程。
- 新增 `apps/web/src/app/manifest.ts`、`viewport-fit=cover`、全站 `--safe-area-*` 令牌与仅在 APP / PWA 独立模式呈现的 5 项素纸底部导览栏（`AppBottomNav`）。
- 补齐四案素纸 × 昼夜系统状态栏同步、Android 预测性返回、iOS 边缘右滑返回、外链系统内嵌浏览器隔离，以及 D88 书摘图与空房间明信片的原生系统分享/存相册能力。
- 新增基于 `brand-mark.svg` 与 `sharp` 的全平台图标与昼夜启动屏自动生成脚本（PWA、Android 13+ Adaptive/Monochrome、iOS 18 昼/夜/着色图标）。
- 新增 `.github/workflows/mobile-release.yml` 并配置专用 Android 4096-bit Release 签名密钥，实现 `app-v*` 标签自动云端编译并上传 GitHub Releases（`38ed6ec`、`47f0f1e`）。

---

## [2026-12-17 – 2026-12-18] 时光机 `/past` 复古 WordPress 档案馆

- 新增门廊时光机触发器与 `/past` 复古 WordPress 档案路由（含按年月归档、分类树、旧文阅读与隐私页），保留 2017–2021 破晓早期历史档案风貌（`2479fd1`）。
- 升级 B1 扇形图标、编年跃迁转轮、R1 复古主题、H1 锚点聚焦，并修复返回门廊时的 `Activity` 过渡遮罩问题（`a769103`）。

---

## [2026-12-17] V6 现网基线对齐与 `D87–D91` 综合落地

- **共读多本并行与流式拆章（`D87`）**：`/reading` 主栏并列展示全部「共读中」与「报名中」书目；后台 `/desk/admin/reading` 支持 `.epub` / `.txt` / `.md` 流式拆章（含嵌套 NCX/NAV 解析、编码自动探测与章节校对面板），并加固防跨书覆写（`61e639a`、`1dcd4f0`）。
- **书摘图分享与共读最新批注（`D88`）**：共读室与原创阅读页上线微信读书风格 4 套破晓版式 2× DPR 书摘图弹窗（素纸刊页 / 朱砂批笺 / 墨砚夜读 / 竖排诗笺），书目页展示最新同读共享批注并做服务端防剧透折遮。
- **活动收稿与评议开关全局生效（`D89`）**：前台投稿与写评入口对全员严格执行 `intake_open` / `review_open`，当期页新增直达预选活动的「前往投稿」入口。
- **FOLIOS 长篇分章一体化创作（`D90`）**：`/desk/editor` 完善多章节侧栏、自动初始化首章防丢稿、章节管理与单事务原子发布。
- **多轮常规活动合并归档与转轮校准（`D91`）**：支持 `parent_event_id` 归并多轮活动并在全系列结束后合并呈现「轮次 → 组别」与晋级 `<Stamp>`，校准当期 `CycleWheel` 紧凑顶对齐。

---

## [2026-12-14] 独立提问箱、多级回复、可视化文案图谱与移动端打磨

- **独立提问箱 `/askbox`（`D86`）**：上线账号级投递、同意与可见性控制、站内信提醒、提问箱阅读器与发信器，并将公开信件投影至文化备份（`0d1a015`–`ec158da`）。
- **全站解除单层回复限制**：作品评论、共读气泡、展厅回复与评议附言全面支持多级回复树（`a801388`）。
- **工作台与社区体验增强**：分离 `/desk/works` 与 `/desk/bookshelf`；上线认领撤销与未使用笔名清理、管理员作品管理面板、编辑器吸顶工具栏、FOLIOS 个人合集、文学时钟、可视化全站文案图谱（`/desk/admin/copy`）以及移动端排版与签名精修（`39551dd`、`c967640`、`9e01bc7`）。
- **自定义活动赛道与转轮精修**：支持策划者录入并复用自定义赛道分类，打磨当期转轮焦点、轮次编号与响应式布局（`3067e2d`–`8021613`、`01772ad`–`8365597`）。
- **存储与 EPUB 健壮性**：R2 预签名 URL 统一路径风格对齐 CSP；从 ZIP 中央目录精确探测 EPUB/OOXML MIME（`118c64f`、`bde13c9`）。

---

## [2026-12-13] V6 现网修订（`D76–D85`）与文案/评议收束

- 落地 `D76–D85` 优先修订：活动五态自由切换、逐篇公开/揭名、不可降级超管 + `user_grants` 权限（51 表架构）、自由笔名与一稿多投、每账号唯一 `/authors/<主页名>` 与月窗双环圆头像、按批代收稿、展厅 `/salon/folios` 首栏化、风羽丝线评议与自由署名强隔离。
- 清理退役旧版评议长度分档与排名列、接入全站实时文案覆盖校验并完善空房间移动端触控控件（`bd21a19`–`6ceb56e`）。
