# PowlShaw App V2（V2.3 统合终审版）施工任务单（`tasks.md`）

> 对应已批准规格：`docs/specs/mobile-reader-v2/{README,visual-system,design,spec,optimization-backlog-and-next-steps}.md`（`Status: approved (2026-12-24)`）
> 分支：`feat/mobile-reader-v2`（切自 `main@b4c84d8`）
> 本轮里程碑：**Track 0 + Track 1 前置 + Track 1（黄金阅读原型 & `P0-B` Android 36 16 KiB 模拟器竞速）**，完成双向交叉核验并交付全部截屏证据。

---

## Track 0 · 独立依赖安全微补丁

- [x] **T-0**：升级 `apps/web` `fflate` `0.8.3 → 0.8.4`（修 `CVE-2026-142183`）
  - **负责方**：Codex（`gpt-6.3-astra` High + Fast）执行，主脑审计提交
  - **Owned Files**：`apps/web/package.json`、`pnpm-lock.yaml`
  - **验证**：`verify-tokens-contrast.mjs`（1,118 项 0 违规）+ `pnpm lint` + `pnpm typecheck` + `pnpm test`（2,596 通过）+ `pnpm db:fk-check` + `pnpm build` 全绿

---

## Track 1 前置 · 脚手架、随包字体核验、矢量资产、`404` 组色彩门禁与 `A–G / A+–F+` 样稿

- [x] **T-1**：搭建 `apps/mobile` 轻量 `Vite + React 19 + Tailwind CSS v4 + TypeScript` 工程并安装 `spec.md §2` 批准依赖（保持 `offline.html` 兼容，零破坏）
  - **FR/DP**：DP-11 / DP-6 底座
  - **前置**：T-0
  - **负责方**：主脑（Gemini）
  - **Owned Files**：`apps/mobile/package.json`、`pnpm-lock.yaml`、`apps/mobile/vite.config.ts`、`apps/mobile/tsconfig.json`、`apps/mobile/index.html`、`apps/mobile/src/styles/**`、`apps/mobile/src/main.tsx`
  - **验证**：`pnpm --filter @powlshaw/mobile typecheck && pnpm --filter @powlshaw/mobile build`
- [x] **T-2**：6 款随包 SIL OFL 字体与 `PS-CJK-Punct-*` / `Newsreader` 字表核验 + 扩展 `verify-tokens-contrast.mjs` 覆盖新增 **`404` 组移动端色彩矩阵**（`>= 2,670` 次断言 0 违规 + 无伪 `small-caps` / 无 `--washi-grain-image` 消费静态断言）
  - **FR/DP**：V-02 / V-07 / V-13 / V-26
  - **前置**：T-1
  - **负责方**：Codex（`gpt-6.3-astra` High + Fast）
  - **Owned Files**：`apps/web/scripts/verify-tokens-contrast.mjs`、`apps/mobile/scripts/verify-mobile-fonts.mjs`
  - **验证**：`node apps/web/scripts/verify-tokens-contrast.mjs && node apps/mobile/scripts/verify-mobile-fonts.mjs`
- [x] **T-3**：重构 `apps/mobile/scripts/generate-assets.mjs` 并新增纯只读 `apps/mobile/scripts/verify-mobile-assets.mjs`（Android `0.50` 飞鸟安全圆、iOS 动态底色 + Auto Layout `Newsreader` 转曲 SVG 启动屏、iOS 18 Dark 透明底图标、清旧色与孤儿图）
  - **FR/DP**：V-03 / DP-11
  - **前置**：T-1
  - **负责方**：Codex（`gpt-6.3-astra` High + Fast）
  - **Owned Files**：`apps/mobile/scripts/generate-assets.mjs`、`apps/mobile/scripts/verify-mobile-assets.mjs`、`apps/mobile/android/app/src/main/res/**`、`apps/mobile/ios/App/App/Assets.xcassets/**`、`apps/mobile/ios/App/App/Base.lproj/LaunchScreen.storyboard`、`apps/web/public/brand/**`、`apps/web/public/apple-touch-icon.png`
  - **验证**：`node apps/mobile/scripts/generate-assets.mjs && node apps/mobile/scripts/verify-mobile-assets.mjs`
- [x] **T-4**：实现 V2.3 核心视觉/排印/装帧生产组件及 dev-only 工程样稿 `A–G` 与审美盲测画板 `A+–F+`（含 1/4 缩略、纯灰度、隐 Logo 三步检查器），并通过内置 `browser` 子代理实景截屏验收 + Codex 反向交叉审阅
  - **FR/DP**：V-01–V-28 / DP-6
  - **前置**：T-1（并行于 T-2 / T-3）
  - **负责方**：主脑（Gemini）开发与看图盲测，Codex（`xhigh`）独立反向代码审阅
  - **Owned Files**：`apps/mobile/src/components/**`、`apps/mobile/src/specimens/**`、`apps/mobile/src/shell/**`
  - **验证**：`browser` 子代理多视口（`360×800` / `844×390` / `780×840` / `1024×768` + `DK2` 纯黑 + `1.25×` 大字 + 1/4/灰度/隐标三步）真实截图 + `verify-tokens-contrast.mjs` + Codex 审查 0 P0/P1

---

## Track 1 · `DP-1` 契约核、标准原生 SQLite、补丁版 `foliate-js`、黄金阅读原型与 `P0-B` 真机竞速

- [x] **T-5**：落地 `DP-1` 共享契约与纯算法核（`TextLocator`、`wander-text-v1`、`fnv1a32 paperIndex`、角色感知 OKLab 极暗求解器 + 纯函数主题派生、单调漫画半页槽与 `ComicLocator`、`ReaderEnvelope`、20 步 `JumpHistory`、`excerpt-card-export.ts` 末行单字平衡回拉、直白+同源词典 + 全量 Vitest 单元测试）
  - **FR/DP**：FR-1 / DP-1
  - **前置**：T-4
  - **负责方**：Codex（`gpt-6.3-astra` High + Fast）
  - **Owned Files**：`packages/contracts/src/mobile/**`、`packages/contracts/src/algorithms/wander-text.ts`、`packages/contracts/src/index.ts`、`apps/web/src/lib/ui/excerpt-card-export.ts`、`tests/mobile-contracts.test.ts`
  - **验证**：`pnpm test tests/mobile-contracts.test.ts && pnpm typecheck`
- [x] **T-6**：vendored 并打安全/流式补丁于 `johnfactotum/foliate-js`（MIT，锁 Commit + `LICENSE`、去 PDF/旧 `fflate`/`BlobReader`、禁 `allow-scripts`、接 `@zip.js/zip.js` 偏移流式读取、提取纯数据 `footnoteTap.runs`）+ `100+` 恶意 EPUB 生成与沙箱压测套件
  - **FR/DP**：FR-4 / DP-4
  - **前置**：T-5
  - **负责方**：Codex（`gpt-6.3-astra` High + Fast）
  - **Owned Files**：`apps/mobile/vendor/foliate-js/**`、`apps/mobile/src/formats/**`、`apps/mobile/src/reader/protocol.ts`、`apps/mobile/src/reader/sandbox-runtime.ts`、`tests/mobile-foliate-security.test.ts`
  - **验证**：`pnpm test tests/mobile-foliate-security.test.ts` + `epubcheck` 样本校验
- [x] **T-7**：落地 Android 原生层（`androidx.sqlite:sqlite-bundled` 标准 SQLite `>=3.46` 无 SQLCipher 16 KiB 页对齐 + FTS5 `secure-delete=1` + 短会话流式资源服务 + 禁 `CapacitorCookies`/`CapacitorHttp` 全局 JS 桥 + `ReaderHostPort` 方案 C 跨源 AssetLoader / 方案 A′ 保底桥）及 iOS Swift 对应原生桥代码
  - **FR/DP**：FR-2 / DP-2
  - **前置**：T-5
  - **负责方**：Codex（`gpt-6.3-astra` High + Fast）
  - **Owned Files**：`apps/mobile/capacitor.config.ts`、`apps/mobile/android/app/build.gradle`、`apps/mobile/android/app/src/main/java/**`、`apps/mobile/ios/App/App/NativeIO/**`、`apps/mobile/src/native/**`
  - **验证**：`pnpm --filter @powlshaw/mobile sync:android && gradlew.bat assembleDebug` + APK 全 `.so` 16 KiB ELF 对齐校验
- [x] **T-8**：在 `apps/mobile` 集成黄金阅读原型闭环（原地幽灵导书封 → 单版案头笺 → 单层纸幕开卷 → 左齐错落章首与纯数据脚注笺 → 夹页划词坞 `120ms` 落墨与非破坏撤销 → 置顶本书备忘 → `<=56dvh` 两级排版盘与角色感知极暗 → 同词出场回溯与 3 步返回 → 章末 `Fleuron` 三连环 → 持久续读），并在 **Android API 36（16 KiB 页）模拟器**真机跑通 `P0-B` 竞速（方案 C 胜出 `35ms/25.1ms/17.2ms/16.7ms rAF`，方案 A′ 保底就绪，SQLite 3.50.1 FTS5 `secure-delete=1` `1→0` + 强杀飞行模式持久化 + 实机截屏）与 Codex `xhigh` 双向复审
  - **FR/DP**：FR-5 / FR-6 / `P0-B`
  - **前置**：T-5、T-6、T-7
  - **负责方**：主脑（Gemini）集成与真机/浏览器全链路验证，Codex（`xhigh`）做最终跨轨道深度反向审阅
  - **验证**：`node apps/web/scripts/verify-tokens-contrast.mjs` + `node apps/mobile/scripts/verify-mobile-assets.mjs` + `node apps/mobile/scripts/verify-mobile-fonts.mjs` + `pnpm verify` + `pnpm build` + Android 36 16 KiB 模拟器 `P0-B` 实测与截图取证
