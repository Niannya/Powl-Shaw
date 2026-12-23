Status: approved (2026-12-18 · 2026-12-23 同步至现网 app-v0.2.12，下一代本地优先阅读器架构见 mobile-reader-v2)

# 破晓（PowlShaw）跨平台移动端 APP 封装与适配技术规格（V1 现网基线：`v0.1.0–v0.2.12`）

> **演进提示（2026-12-23）**：本文档记录**当前线上正在运行的 V1 跨端客户端（`v0.1.0–v0.2.12`，远程主站封装 + 双轨离线书架）**的实现规格与发版基线。面向下一代**本地优先原生分页阅读器 + 个人书架 + 无加密整书离线 + 个人云盘 BYOS + 全应用直白文案 + 全站去剧透锁**的 V2 方案已拍板收口于 [**`docs/specs/mobile-reader-v2/`**](../mobile-reader-v2/README.md)（`design.md` 已批准、`spec.md` 与 `optimization-backlog-and-next-steps.md` 已完成四轮 Codex 终审）。

> 本规格基于与主创逐项确认的决策以及 V6.0+ 现网基线（`AGENTS.md`、`docs/superpowers/specs/v6/02-design-system.md`、`D76–D96`）制定，并严格遵循 `modern-web-guidance`（`form-factor-adaptation`、`navbar`）、Android 15/16 Edge-to-Edge & Predictive Back 规范、Apple HIG / iOS 隐私清单（`PrivacyInfo.xcprivacy`）规范。

---

## 1. 目标与边界

- **应用标识**：
  - 应用名：`破晓`（英文 / 国际化展示：`PowlShaw`）
  - 包名（Android `applicationId` / iOS `CFBundleIdentifier`）：`com.powlshaw.app`
  - 线上主服务地址：默认 `https://powlshaw.com`（原 `v0.1.0–v0.2.3` 默认 `https://powlshaw.vercel.app`，自 `v0.2.4` 起切换并自动清理旧缓存配置），构建与 CI 均支持通过 `POWLSHAW_APP_URL` 环境变量覆盖为自定义生产域名，且与 `www.powlshaw.com` 对等留内跳转。
- **封装架构**：
  - 采用 **Capacitor 8.7.1 + 官方 v8 插件集**（位于本仓 `apps/mobile/`）作为原生容器：
    - 线上实时加载生产站点（100% 复用 Next.js 16.4.5 SSR、Server Actions、`proxy.ts` 同源鉴权、53 表 Turso DB、Cloudflare R2 与 D76–D91 全量能力，零后端/数据库改造、零第三方云账号）；
    - 同源直连保持 `ps_session`（`SameSite=Lax; HttpOnly; Secure`）与 `requestOriginDecision` 天然一致，不引入跨源 Cookie 丢失；
    - `apps/mobile/dist/` 内置纯素纸风格的**本地启动与离线/弱网重试兜底页**（作为 Capacitor `webDir` 与 Android/iOS `errorPath` / 启动兜底），断网时不再呈现系统白屏或生硬错误页。
  - 选用 **Capacitor 8.7.1**（而非 9.x）的工程原因：
    1. 原生自带核心 `SystemBars` 与 Android 15/16 Edge-to-Edge `--safe-area-inset-*` 注入（含 8.6.1+ 键盘安全区修正）；
    2. iOS 默认采用 **Swift Package Manager (SPM)**（规避 CocoaPods trunk 只读退场风险），同时最低支持 **iOS 15.0+** 且兼容 Xcode 16/26/27；
    3. Android 使用成熟的 AGP 8 / JDK 21 工具链，在 GitHub Actions `ubuntu-latest` 与 `macos-15-intel`（含 `macos-15` 兜底）上编译稳定。
- **分发格式与 PWA 兜底**：
  - **Android**：GitHub Actions（`ubuntu-latest`）编译正式签名 Release `.apk` 与 `.aab`（使用写入 GitHub Secrets 的专用 Release Keystore，支持后续无缝覆盖升级；未配置 Secrets 时自动降级输出可直装 `-debug.apk`）；
  - **iOS**：GitHub Actions（默认 `macos-15-intel`，失败自动回退 `macos-15`）通过 SPM + `xcodebuild` 编译未签名 `.ipa`（供 AltStore / SideStore / Sideloadly / TrollStore / LiveContainer 侧载），支持 `workflow_dispatch` 按 `platform=ios` 单独补传并自动合并既有 Release 产物与校验和，并预留 iOS 证书/描述文件 Secrets 入口以便日后一键切换正式签名；
  - **Web / 普通 iOS 兜底**：`apps/web` 同步补全标准 Web App Manifest（`/manifest.webmanifest`）、Apple Web App 元标签与全尺寸品牌图标，普通 iOS 用户可通过 Safari「添加到主屏幕」以独立模式使用。
- **严格隔离与不变量**：
  - 移动端容器自身零数据库 Schema 变动（与主站 53 表及 `db:fk-check` 保持一致）；
  - 零 CSP 弱化（不向 `apps/web` 添加任何 `'unsafe-inline'`，不改写冻结内联脚本哈希）；
  - 零违背 V6 Layer 0–2（正文 `>= 4.5:1`、控件 `>= 3.0:1`、夜间 `#9E3E37` 禁作交互边框、全 `color-mix(in oklab, ...)`、零裸 `lucide-react`、零硬编码界面文案、零 `md:`/`768px` 断点、`D73` 实验室零越界）。

---

## 2. `apps/web` 移动端与原生适配（Web 端）

### 2.1 Viewport、Manifest 与安全区基座

1. `apps/web/src/app/layout.tsx` 导出 Next.js 16 静态 `viewport: Viewport`：
   - `width: "device-width"`, `initialScale: 1`, `viewportFit: "cover"`, `interactiveWidget: "resizes-content"`；
   - `themeColor` 双态数组：`light` → `#F9F8F5`（默认暖白浅底），`dark` → `#141311`（默认深底）；
   - `metadata` 补全 `applicationName`、`appleWebApp: { capable: true, title: "破晓", statusBarStyle: "default" }`、`manifest: "/manifest.webmanifest"` 与 `/brand/icon-192.png`、`/brand/icon-512.png`。
2. `apps/web/src/app/manifest.ts`：
   - 声明 `name: "破晓 · PowlShaw"`、`short_name: "破晓"`、`start_url: "/home"`、`scope: "/"`、`display: "standalone"`、`background_color: "#F9F8F5"`、`theme_color: "#F9F8F5"`、`lang: "zh-CN"`、`icons`（192/512 any + 512 maskable）。
3. `apps/web/src/proxy.ts` matcher 放行 `manifest.webmanifest`（静态元数据不触发门禁查询），`/brand/*` 已在放行列表。
4. `apps/web/src/styles/tokens.css` & `globals.css` 统一定义安全区令牌：
   - `--safe-area-top: var(--safe-area-inset-top, env(safe-area-inset-top, 0px))`
   - `--safe-area-bottom: var(--safe-area-inset-bottom, env(safe-area-inset-bottom, 0px))`
   - `--safe-area-left: var(--safe-area-inset-left, env(safe-area-inset-left, 0px))`
   - `--safe-area-right: var(--safe-area-inset-right, env(safe-area-inset-right, 0px))`
   - 顶栏 `EditorialHeader` 与内书眉栏 `BookShellFrame` 顶部叠加 `var(--safe-area-top)`，并同步纳入 `--shell-total-h` 与 `scroll-padding-top` / `scroll-padding-bottom`（遵循 `modern-web-guidance` WCAG 2.4.11 防焦点遮挡）。
   - `PaperDrawer` 顶/底/左右内边距避让安全区，移动端触控热区维持 `>= 44×44px`。

### 2.2 APP / 独立模式专属克制底部导览栏（`AppBottomNav`）

- **可见条件**：仅在 **Capacitor 原生容器（`html[data-ps-native-app="1"]`）或 PWA 独立模式（`@media (display-mode: standalone)`）** 且视口 `< 1024px` 时渲染呈现；普通手机浏览器与桌面端完全不显示，零视觉干扰。
- **自动隐退路由**：扉页 `/`、内书阅读页 `/works/*`、共读阅读室 `/reading/*/*`、编辑器 `/desk/editor*`、时光机 `/past*` 自动隐藏，确保沉浸阅读与写作画布不被挤占。
- **5 项入口**（严格沿用 V6 素纸底色 `--bg-header-frost`、`1px` 顶丝线 `--border-hair`、`1.35px` `<Icon />`、`12px --font-ui 500` 中文标签与双编码激活态〔底部细线 + 主题墨色 + `aria-current="page"`〕）：
  1. `首页`（`/home`，图标 `compass`）
  2. `共读`（`/reading`，图标 `book-open`）
  3. `评议`（`/reviews`，图标 `feather`）
  4. `展厅`（`/salon`，图标 `layers`）
  5. `目录`（触发 `ps-open-mobile-drawer` 自定义事件唤起现有 `PaperDrawer`，图标 `menu`）
- **防遮挡**：底部导览栏激活时在 `html` 上同步暴露 `--app-bottom-nav-h: calc(56px + var(--safe-area-bottom))`，`(editorial)` 主区底部留白、悬浮回到顶部按钮 `BackToTopButton` 与 `scroll-padding-bottom` 均自动避让。

### 2.3 原生运行时桥接（`apps/web/src/lib/ui/native-bridge.ts` + `<NativeAppBridge />`）

- **无外部依赖侵入 `apps/web`**：不向 `apps/web/package.json` 强绑原生 SDK，通过运行时检测 Capacitor 注入到 `window.Capacitor`（`isNativePlatform()`）及 `PowlShawApp/` User-Agent 渐进增强，网页端零包体积膨胀、零 SSR 报错。
- **五大桥接能力**：
  1. **状态栏与系统栏主题同步**：监听 `APPEARANCE_EVENT`（四案素纸 × 昼夜）与 `prefers-color-scheme`，同步更新 `<meta name="theme-color">` 并调用 Capacitor `StatusBar` / `SystemBars` 设置明暗图标与底色；
  2. **Android 返回键 & 预测性返回接管**：监听 `App.addListener("backButton")`，按「关闭顶层 `<dialog open>` / `:popover-open` → 关闭移动抽屉 → 路由回退（`window.history.back()`）→ 根页（`/home` 或 `/`）2 秒内再次按返回退出/最小化并弹出无障碍轻提示」顺序处理；
  3. **书摘图原生分享与保存（D88 `ExcerptShareDialog` 增强）**：在原生容器中拦截 `blob:` 下载失效问题，将 2× DPR PNG 写入 Capacitor `Filesystem` 临时缓存并调起系统原生 `Share` 面板（支持直接存入相册、转发微信/QQ/系统备忘录）；非原生移动端浏览器优先尝试 Web Share API (`navigator.share({ files })`)，桌面端保持原下载行为；
  4. **外链系统内嵌浏览器隔离**：捕获指向非本站 `http(s):` 源的 `<a>` 点击（排除 `download` 与站内路由），调用 Capacitor `Browser.open({ url, presentationStyle: "popover" })` 打开 Chrome Custom Tabs / SFSafariViewController；
  5. **轻触感反馈（Haptics）与下拉刷新**：在非 `prefers-reduced-motion: reduce` 环境下，为底部导览切换与书摘导出提供 `ImpactStyle.Light` 轻触感；在 `(editorial)` 列表页顶部支持轻量下拉刷新（阅读室、编辑器与打开弹窗/抽屉时自动禁用防误触）。

---

## 3. `apps/mobile/` 原生容器工程与视觉资产

- **目录布局**：
  - `apps/mobile/package.json`：锁定 `@capacitor/core@8.7.1`、`@capacitor/cli@8.7.1`、`@capacitor/android@8.7.1`、`@capacitor/ios@8.7.1` 及官方 v8 插件（`app`、`browser`、`filesystem`、`haptics`、`keyboard`、`network`、`share`、`splash-screen`、`status-bar`）。
  - `apps/mobile/capacitor.config.ts`：读取 `POWLSHAW_APP_URL`（默认 `https://powlshaw.com`），配置 `appId: "com.powlshaw.app"`、`appName: "破晓"`、`webDir: "dist"`、`appendUserAgent: "PowlShawApp/1"`、`server.errorPath: "offline.html"`、`server.allowNavigation`（含 `powlshaw.com` 与 `www.powlshaw.com` 对等放行）、以及 `SplashScreen` / `SystemBars` / `Keyboard` 参数（已移除与 `SystemBars` 冲突的 `Keyboard.resizeOnFullScreen`）。
  - `apps/mobile/www/` + `apps/mobile/scripts/build-shell.mjs`：生成 `dist/index.html`（冷启动素纸过场）与 `dist/offline.html`（破晓素纸风格离线/弱网诊断与一键重连页，完整支持昼夜自动切换，零外链字体/脚本依赖）。
  - `apps/mobile/scripts/generate-assets.mjs`：使用仓库已安装的 `sharp`，基于 `apps/web/public/brand-mark.svg` 一次性生成：
    - Web/PWA 图标：`apps/web/public/brand/icon-192.png`、`icon-512.png`、`icon-maskable-512.png`，并刷新 `apps/web/public/apple-touch-icon.png`（180×180）；
    - Android 图标：全密度 `mipmap-*` 图标 + Android 13+ Adaptive Icon（`108dp` 前景 66% 安全区 + `#F9F8F5` 底色 + Monochrome 单色主题层）+ Android 12+ Splash Screen 昼夜双态图标；
    - iOS 图标与启动屏：`AppIcon.appiconset`（1024×1024 不透明宣白浅色 + iOS 18 深色 `#141311` 变体 + Tinted 变体）+ `Splash.imageset` 昼夜双态图 + `PrivacyInfo.xcprivacy` 隐私清单 + `CFBundleDisplayName` 简体中文「破晓」本地化。
  - `apps/mobile/android/` 与 `apps/mobile/ios/`：纳入版本控制（排除构建产物与 `.gradle`/DerivedData），确保 GitHub Actions 可重复、零漂移构建。

---

## 4. 签名安全与 GitHub Actions 发布流水线

- **Android 签名策略**：
  - 使用本地 JDK `keytool` 生成 2048/4096-bit RSA 专用 Release Keystore（存放于 `.gitignore` 已忽略的 `.local-data/mobile-signing/powlshaw-release.jks`，**绝不提交进 Git**）；
  - 通过 `gh secret set` 写入仓库 Secrets：`ANDROID_KEYSTORE_BASE64`、`ANDROID_KEYSTORE_PASSWORD`、`ANDROID_KEY_ALIAS`、`ANDROID_KEY_PASSWORD`；
  - `apps/mobile/android/app/build.gradle` 读取环境变量配置 `signingConfigs.release`；未配置 Secrets 时工作流自动降级构建可直装 `assembleDebug` 并在 Release 说明中标明。
- **iOS 构建策略**：
  - 默认采用 `macos-15-intel` Runner（并配 `build-ios-fallback` 自动回退 `macos-15`，规避 `macos-latest` 队列拥堵），通过 SPM 解析依赖并用 `xcodebuild archive` 编译无签名归档（`CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO CODE_SIGN_IDENTITY=""`），封装标准 `Payload/App.app` → `PowlShaw-<version>-ios-unsigned.ipa`；
  - 若未来配置了 `IOS_CERTIFICATE_P12_BASE64` 与 `IOS_PROVISIONING_PROFILE_BASE64` Secrets，工作流预留分支可直接导出正式签名 `.ipa`。
- **工作流 `.github/workflows/mobile-release.yml`**：
  - 触发方式：推送 `app-v*` 标签（如 `app-v0.1.0`）或手动 `workflow_dispatch`（支持自定义版本与 `server_url` 覆盖）；
  - 产物清单：
    - `PowlShaw-<version>-android-release.apk`（正式签名直装包）
    - `PowlShaw-<version>-android-release.aab`（可选 Google Play Bundle）
    - `PowlShaw-<version>-ios-unsigned.ipa`（侧载包）
    - `SHA256SUMS.txt`（完整性校验）
  - Release 说明自动附带 Android 安装步骤、iOS 侧载指南（AltStore / SideStore / Sideloadly / LiveContainer）及普通 iOS 用户 Safari「添加到主屏幕」指引。
- **与现有工作流隔离**：
  - `.github/workflows/ci.yml` 保持只验证 Web/Monorepo 核心门禁（`pnpm verify` + `pnpm build`），不拖慢日常提交；
  - `eslint.config.mjs`、`.prettierignore`、`.gitignore` 明确忽略 `apps/mobile/{android,ios,dist}` 原生工程生成文件。

---

## 5. v0.2.0 可靠性、双轨离线阅读与弱网架构升级（2026-12-18）

- **原生监听兼容与根错误隔离**：
  - `apps/web/src/lib/ui/native-bridge.ts` 提供 `addCapacitorListener`，通过 `Promise.resolve(...)` 兼容 Capacitor Android/iOS 原生注入（`JSExport` / `native-bridge.js`）同步返回 `{ remove }` 句柄与 JS 代理返回 `Promise` 两种形态，根治 `RootLayout` 触发 `global-error.tsx` 死循环；
  - `NativeAppBridge` 外层包裹独立 `NativeBridgeErrorBoundary`，禁止任何插件/WebView 异常外溢至主应用。
- **错误边界与原生拦截精准化**：
  - `global-error.tsx` 与 `error.tsx` 按钮点击即刻反馈加载状态并附 550ms 硬刷新兜底，补全安全区、昼夜配色、离线书架与线路切换入口；
  - Android `MainActivity.java` 定制 `BridgeWebViewClient`，仅在真实网络层故障（忽略 `ERROR_UNKNOWN`）与上游 `502–504` 网关异常时跳往 `offline.html?reason=...&code=...`，保留站点自身 `403`/`404`/`500` 页面；同时记住用户从 `offline.html` 显式保存的单个自定义 HTTPS 镜像域名，不放开通配符 `*`。
- **双轨离线阅读缓存与离线书架**：
  - `apps/web/src/lib/ui/offline-cache.ts` 实现 IndexedDB（`powlshaw-offline-reading-v1`）+ Capacitor `Filesystem`（`Directory.Data/offline-library/`）双向镜像；
  - 自动留存近期 30 篇已展卷公开作品/共读章（可开关与清空），阅读眉栏与移动工具抽屉提供一键「离线保存」钉选；严守 `draft`/`members_only`、`taken_down` 与 `opaqueAccountScope` 隔离红线（`D92` 已于 `v0.2.10` 全仓移除盲审规则；`D93/D95` 已拍板在 V2 全站取消自动剧透锁并支持整书无限期无加密离线）；
  - 站内 `/offline` 与原生 `offline.html` 内置离线书架与素纸阅读器，彻底断网冷启动亦可直接阅读。
- **弱网优化**：
  - `apps/web/public/sw.js` 严格仅缓存公开静态资源（`/fonts/*`、`/_next/static/*`、`/brand/*`、`/plates/*`、`/textures/*` 及 manifest），零缓存任何动态 HTML、私密 API 与 `Set-Cookie` 响应；
  - 全局挂载 `2px` 朱砂语义化 `<progress>` 路由加载进度丝线与非阻塞网络状态横幅。

---

## 6. `v0.2.1–v0.2.4` 现网演进记录（2026-12-18 – 2026-12-19）

- **`v0.2.1`（独立阅读纸色同步）**：`apps/mobile/scripts/build-shell.mjs` 原生离线阅读器同步接入 5 昼 + 5 夜独立阅读纸色选择条，与主站阅读器共享昼夜独立持久化偏好键。
- **`v0.2.2`（在线检查更新与低眩光色板对齐）**：
  - 新增 `GET /api/app/version`、`AppUpdateDialog` 与 `getNativeAppVersion()`，在目录抽屉、页脚 `Colophon` 与原生离线中心提供实时检查更新与 GitHub Releases 入口；
  - 离线阅读器同步对齐方案 A 低眩光 10 套护眼纸色；登出时自动清理本地共读离线缓存（`kind === "reading"`）。
- **`v0.2.3`（双端原生壳深度精修、SW `v2` 与实时 Release 检测）**：
  - **Android**：移除 `styles.xml` 中 `AppTheme.NoActionBarLaunch` 的 `android:background="@drawable/splash"`，彻底根治系统选词浮窗与 `<select>` 下拉项继承启动图背景问题；补齐 `colors.xml` 主题色、移除与 `SystemBars` 冲突的 `Keyboard.resizeOnFullScreen`，并加固 `MainActivity` 返回键与自定义镜像持久化；
  - **iOS**：`SceneDelegate.swift` 补齐动态深浅底色、`-999` 取消容错、502–504 网关离线切换与自定义镜像代理；
  - **离线中心与 SW `v2`**：修复 `offline.html` 反射型 XSS；PWA `sw.js` 升至 `v2` 并为非哈希静态资源启用后台更新；
  - **版本接口与发布流水线**：`GET /api/app/version` 支持 `?fresh=1` 绕过缓存、Semver 选最新正式版、更长更新亮点摘要与免限流 `releases.atom` 实时兜底；`mobile-release.yml` 切换至 `macos-15-intel` + `macos-15` 兜底与分平台合并上传。
- **`v0.2.4`（独立主域名 `powlshaw.com` 迁移与无感覆盖升级）**：
  - 默认线上地址全面切换至 `https://powlshaw.com`（接入 Cloudflare `Full (strict)` 国内免代理直连），`allowNavigation` 与 `NativeAppBridge` 对等放行 `www.powlshaw.com`；
  - 原生离线中心 `getActiveServerUrl()` 自动识别并清理历史默认地址 `https://powlshaw.vercel.app`，确保老版本覆盖升级后免手动重置直接连通新主站。

---

## 7. `v0.2.5` 国内直连专项优化、跨账号离线隔离与发版门禁加固（2026-12-20）

- **同源国内直连安装包下载通道（免代理更新）**：
  - 新增 `GET/HEAD /api/app/download/[tag]/[platform]`（共用 `apps/web/src/lib/server/app-release.ts`）：仅接受 `latest`（307 跳至带标签不可变路径）或严格 `^app-v\d+\.\d+\.\d+$` 与 `android | ios`，强校官方 GitHub Release 资产 URL 与二进制 MIME 白名单，支持 `Range` / `206` 断点续传（带 `Content-Range` 校验与 `Vary: Range`），仅对完整 `200` 二进制下发边缘不可变缓存（`s-maxage=604800, immutable`），异常统一 `502 + no-store`；
  - `GET /api/app/version` 增补 `directAndroidApkUrl` / `directIosIpaUrl`（非刷新成功响应附 `s-maxage=60, stale-while-revalidate=300`），并发检查去重且双失败明确返回 `fallback` 不续期旧缓存、不触发 24h 节流；
  - `AppUpdateDialog`（含页脚 `Colophon` `<AppDownloadIconTrigger>` 与目录抽屉触发）默认优先走破晓国内直连通道下载 APK/IPA（桌面浏览器同时展示 Android + iOS 直连按钮），保留 GitHub Releases 备用入口，并将自动更新检查降为低优先级（`priority: "low"`）加超时保护。
- **零库轻量连通探测与原生离线中心升级**：
  - 新增零数据库查询的 `GET/HEAD /api/ping`（仅对 Capacitor 本地壳源 `https://localhost` 与 `capacitor://localhost` 反射 CORS）；`proxy.ts` matcher 放行 `/api/ping`、`/api/app/download`、`/audio`、`/brand-mark.svg`、`/offline-shell.*`，`next.config.ts` 为 manifest/图标/离线壳补齐边缘缓存头；
  - `apps/mobile/scripts/build-shell.mjs` 重构离线中心：改用真 CORS `/api/ping` 校验 HTTP 200（阻断 `no-cors` 误把 502/503/522/524 当畅通导致的死循环）、安全保留 `?from=` 原阅读页路径（防 `//` 协议相对开放重定向并二次校验 `origin`）、映射 Android/iOS 国内网络错误码（DNS/超时/连接重置/TLS）、联网恢复自动轻探，并内置国内直连下载新版按钮；
  - `apps/mobile/capacitor.config.ts` 将 `SplashScreen.launchShowDuration` 调优为 `3000ms`（首帧渲染即由 `NativeAppBridge` / `offline.html` 立即隐退），消除国内弱网冷启时的短暂白屏；`NativeAppBridge` 改探 `/api/ping` 并在路由加载超 4.5s 时展示克制纸面慢网提示与 `/offline` 入口。
- **跨账号离线隔离、原子安装 SW `v4` 与双端发布门禁**：
  - 离线书架（Web IndexedDB + 原生 `Directory.Data/offline-library/session.json`）、离线进度队列与草稿统一按不可逆 `opaqueAccountScope` 强隔离，登录/注册/登出实时同步并清理受限条目，原生端精确识别 `OS-PLUG-FILE-0008` 并在读错时停止覆盖且提供重试；
  - PWA `/sw.js` 升级至 `v4`：严守零 `/api/`、零动态 HTML 缓存红线，新增 `/audio/` 缓存、提升上限至 260、淘汰策略优先保留 `/fonts/` 防止核心中文字体被 FIFO 驱逐，并在 `install` 阶段强制要求 `/offline-shell.html` 与 `/offline-shell.js`（零内联脚本满足严格 CSP）同时缓存成功才允许 `skipWaiting()`；
  - `.github/workflows/mobile-release.yml` 强制 Android 正式签名校验、`platform=all` 双端成功门禁与 `POWLSHAW_VERSION_NAME` 壳版本一致，统一共享发布说明 `apps/web/src/config/mobile-releases/0.2.5.json`。

---

## 8. `v0.2.6–v0.2.12` 现网持续演进记录（2026-12-20 – 2026-12-23）

- **`v0.2.6`（R2 指纹镜像直连与 Android 系统浏览器交接）**：
  - `/api/app/download/[tag]/[platform]` 接入 R2 `media` 桶指纹镜像预签名 `307`（经 MIME/字节数/`PK\x03\x04` 校验，保留真实 `Content-Length` 与原生 `Range` 断点续传，307 响应 `private, no-store`，中转回退仅限响应头超时并支持 `?resolve=1`/`?relay=1`）；
  - Android 原生端先同源解析 R2 地址再触发 `Intent.ACTION_VIEW` 交由系统完整浏览器下载，根治 Chrome Custom Tab `DownloadInterstitial` 100% 卡死；`MainActivity.java` 拦截 `/api/app/download/` 与 `setDownloadListener`，`*.vercel.app` 自动收敛至 `https://powlshaw.com`。
- **`v0.2.7`（双轨共读续读同步）**：配合迁移 `0013` 落地共读室双轨进度记忆与同页签账号隔离本地兜底。
- **`v0.2.8`（跨端原生图片剪贴板与三档阅读顶栏）**：Android 新增 `PowlShawClipboardPlugin.java`、iOS 在 `SceneDelegate.swift` 内置 `PowlShawClipboardPlugin`（`UIPasteboard` PNG），打通 QQ/微信书摘图片复制；配合三档响应式阅读顶栏（外置 `^`/`v` 隐藏钮）与跨段选区书摘分享。
- **`v0.2.9`（PR #1 安全加固、原生离线阅读器与 8 字体/本地字体双向同步）**：
  - **离线阅读器与外观双向同步**：离线正文经 `<template>` DOM 净化 + SHA-256 哈希锁入 CSP；支持三档行距（`1.68 / 1.92 / 2.16`）、8 组阅读字体键（含光学缩放）与纯本地 IndexedDB 导入（`.ttf/.otf/.woff2` ≤ 30 MB、零上传、零 CSP 弱化）、可收起浮层顶栏、按段落+比例续读与同书上下章导航；`offline-library/appearance.json` 增补 `readingFont` 与 `updatedAt` 实现主站与离线中心双向同步。
  - **Android 原生加固**：`onReceivedError` 携带 `ERR_*` 错误名、`onRenderProcessGone` 渲染进程 30 秒连续崩溃停在离线中心、进程回收恢复最后阅读页、关闭国产 ROM 强行反色、`FileProvider` 收紧至 `clipboard/` 与 `shares/`、`PowlShawClipboardPlugin` 移入后台 I/O 线程、新增 4 项桌面长按快捷方式、软键盘弹出自动隐藏 `AppBottomNav`、轻触当前页签平滑回顶与 `onRouterTransitionStart` 导航进度线。R8 暂不启用（启用指南见 `apps/mobile/android/app/proguard-rules.pro`）。
- **`v0.2.10`（Android 10+ 单槽 `MediaStore` 图片剪贴板、时光机安全区与去盲审）**：
  - `PowlShawClipboardPlugin.java` 在 Android 10+ 改用单槽 `Pictures/PowlShaw` 公共 `MediaStore` URI（严格校验 `update == 1`、串行提交与 5s 超时防误删、仅清自有旧槽位）+ `AndroidManifest.xml` `<queries>` 显式授权 QQ/微信/输入法及 `FileProvider` 降级；
  - `/past` 时光机补齐 `var(--safe-area-top)` 解决 Android 状态栏压字；全仓彻底移除盲审规则（`D92`）。
- **`v0.2.11`（S3-A/N1 纸阶同步与 5 分钟合批阅读时长）**：原生启动底色与离线中心同步日间 S3-A / 夜间 N1 色板；共读网络写库合批为 5 分钟活跃批/切章/离页 `sendBeacon`。
- **`v0.2.12`（纯黑 `DK2` 深色大修、离线壳同步与 SW `v5`）**：全面同步纯黑 `DK2` 纸阶（`#0B0B0C / #1D1D21 / #28282E`）、独立面板与纯黑遮罩至离线中心与双端原生底色，`/sw.js` 升级至 **`powlshaw-static-v5`**，全仓对比度门禁升至 **1,118 项** 0 违规。

---

## 9. 下一代演进：向 `mobile-reader-v2` 过渡

后续针对移动端 APP 的本地书架、沉浸式分页阅读核（`foliate-js` MIT 补丁版）、漫画专精模式、取消本地加密与离线租约、全站取消剧透折遮与个人云盘 BYOS 同步的架构与施工规格，统一由 [**`docs/specs/mobile-reader-v2/`**](../mobile-reader-v2/README.md) 管辖（保留 Capacitor `8.7.1` 与 `v0.2.12 → V2` 三源无损覆盖迁移路径，无需发布过渡包）。
