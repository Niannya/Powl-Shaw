> **V2.3 历史档案**　本页记录 `v0.3.0` 发布时的基线（迁移 `0015`，63 张表）。当前 `main` 基线（迁移 `0016`，65 张表）请参阅 [AGENTS.md](../../../AGENTS.md) 和 [V3 客户端规格](../client-v3/)。

# PowlShaw App V2（`v0.3.0` / Build `300`）发布检查清单（`release-checklist.md`）

> 本清单配合 `.github/workflows/mobile-release.yml` 与 `.github/workflows/disaster-backup.yml` 使用，严格区分发版前全仓门禁、生产库 `0015` 五步安全上线与双端 CI 验签。
>
> 第 1–5 节仅勾选有完整证据的项目，未勾选项含可选配置及未完整复核的组合步骤。本次实际执行结果见第 6 节。

## 1. 自动化门禁（发版前必绿）

- [x] `node apps/web/scripts/verify-tokens-contrast.mjs`（现网 `1,118` Web + 移动端 `404` 组 / `1,732` 矩阵 + `20` 天头地脚 + `30` 调色板 = **`2,900` 次断言 0 违规**）
- [x] `node apps/mobile/scripts/verify-mobile-fonts.mjs`（6 族 46 份 WOFF2 + 9 个 `PS-CJK-Punct-*` 专片 + 8 份 OFL 许可 0 违规）
- [x] `node apps/mobile/scripts/verify-mobile-assets.mjs`（Android `<= 72.73dp` 安全圆、iOS 18 Dark 透明底、`Newsreader 500` 转曲启动屏、0 孤儿 / 0 旧色）
- [x] `pnpm --filter @powlshaw/mobile typecheck && pnpm --filter @powlshaw/mobile build`
- [x] `pnpm verify`（`format:check` + `lint` + `typecheck` + `test` + `db:fk-check` 63 表 0 FK 违规）
- [x] `pnpm build`（Next.js 16 Turbopack + `cacheComponents: true` + `phase0-csp.mjs` SHA-256 哈希白名单）
- [x] `R3B_HTTP_E2E=1 pnpm exec vitest run tests/r3b-http-forbidden.test.ts` 与 `CSP_BUILD_CHECK=1 CSP_E2E=1 pnpm exec vitest run tests/flash-csp-nonce.test.ts`
- [ ] `tests/mobile-foliate-security.test.ts`（`105+` 恶意 EPUB 拦截 + 本机 `EPUBCheck 3.4` 0 错 0 警）与 `tests/turso-sql-compatibility.test.ts`

## 2. 服务端迁移 `0015` 与安全上线顺序（生产发版时执行）

- [ ] ① **迁移前 53 表冷备与冻结共读后台软删**：先使用现网 `0014` 兼容版灾备流水线（`gh workflow run disaster-backup.yml --ref main`）完成并验签迁移前 53 表生产加密备份（注意新 63 表 `bundle.ts` 仅适用于 `0015` 迁移后），并暂停后台共读书目可见性变更
- [x] ② **执行迁移 `0015_mobile_reading_and_sync.sql`**（`53 → 63` 表；`deleted_at` / `deleted_from_status` 已由 `0005` 建立，`0015` 新增 `reading_books.content_revision`、`reading_chapters.shared_bubble_count`、`sessions.session_kind/parent_session_id`、重建 `reading_enrollments` 将 `spoiler_lock_enabled` SQL 默认归 `0`、新建 10 张移动同步表与触发器并完成 `shared_bubble_count` 初始回填）
- [ ] ③ **上线完整 `v0.3.0` Web 应用并排空旧实例**：合入并推送 `main`，确认 GitHub `ci.yml` 全绿与 Vercel Production 就绪且旧 `v0.2.12` 实例全部排空
- [x] ④ **执行历史软删修复与全类索引核对**：在旧实例排空后执行 `apps/web/scripts/repair-soft-deleted-reading-books.ts`（先 dry-run，命中 >0 再 `--apply`）与 `apps/web/scripts/repair-search-index.ts --all-types --dry-run`（如有漂移则修复），并核验生产库 `PRAGMA foreign_key_check` = 0 与 `shared_bubble_count`
- [x] ⑤ **更新生产置顶公告并生成迁移后 63 表新冷备**：运行 `apps/web/scripts/sync-changelog-bulletin.ts --apply` 更新 `bulletin-site-changelog`，确认 `apps/web/src/config/mobile-releases/0.3.0.json` 已随新代码生效，并触发新版 63 表灾备核验

## 3. Android Release 校验（CI 自动执行）

- [x] `./gradlew testDebugUnitTest --no-daemon`（含 `MainActivity` 认证/OAuth 路由与 `ReaderSession` 单元测试）通过
- [x] `apksigner verify --print-certs` 签名通过，`jarsigner -verify` 对 `.aab` 通过
- [x] **`zipalign -c -P 16 -v 4`**（16 KiB 页对齐）通过（含 4 个 ABI 的 `libsqliteJni.so`，零 SQLCipher），`aapt dump badging` 确认 `versionCode='300' versionName='0.3.0'`
- [ ] Android API 36（16 KiB 页）模拟器或真机实跑最终提交 APK（启动、书架、D93 开关、阅读器、漫画、月历与预测性返回）

## 4. iOS 无签名侧载 `.ipa` 校验（macOS CI Runner）

- [x] `mobile-release.yml` 在 `macos-15-intel`（或 `macos-15` 兜底）上检测 Xcode 26（若存在优先切换，否则回退 runner 默认 Xcode）并无报错完成 `xcodebuild archive` 与 `PowlShaw-v0.3.0-ios-unsigned.ipa` 打包
- [x] 确认不含桌面 Widget Extension、不含 SQLCipher、不含 PDF `CFBundleDocumentTypes`
- [x] 确认 `PowlShawReaderHostPlugin.swift` 视口安全区与会话续期、`PowlShawDeviceBridgePlugin.swift` 限制型社区副容器与导出、`PrivacyVeilManager.swift` 与 `LaunchScreen.storyboard` 全部编过

## 5. 可选云盘 BYOS 环境变量（GitHub Repository Variables 注入）

- [ ] `VITE_GDRIVE_CLIENT_ID`（已接入 `mobile-release.yml` `vars.VITE_GDRIVE_CLIENT_ID`；未配置时 UI 优雅降级仅使用本地备份）
- [ ] `VITE_ONEDRIVE_CLIENT_ID`（已接入 `mobile-release.yml` `vars.VITE_ONEDRIVE_CLIENT_ID`；未配置时 UI 优雅降级仅使用本地备份）

## 6. 2026-12-25 生产发布记录（北京时间）

- **代码与部署**　`feat/mobile-reader-v2` 合入 `main` 的提交为 `908464f56b9d63e823a7216d35e220c30a41611d`。[CI 51658051715](https://github.com/Tzimtzum414/PowlShaw/actions/runs/51658051715) 成功，主测试 2,946 项通过、32 项跳过，另跑 403 与 CSP 检查分别通过 8 项和 31 项。[Vercel 生产部署](https://vercel.com/zxinyu4040-5020s-projects/powlshaw/GzXRrH4poLSRWqfNay3eekyRat72) `dpl_GzXRrH4poLSRWqfNay3eekyRat72` 为 READY（`sin1`）。
- **迁移与回填**　迁移前本地备份 `.local-backups/pre-0015-20261225/` 已只读复点，53 表、11,132 行。按生产交接记录，Turso 已执行至 `0015_mobile_reading_and_sync.sql`，共 16 次迁移、63 张应用表（含 FTS5 影子表共 69 张）、0 外键违规。共读书目 2 本，10 条报名均未锁定剧透，3 条批注与 `shared_bubble_count` 合计一致。软删修复命中 0 条，全类搜索索引 4,020/4,020、漂移 0，置顶公告 `bulletin-site-changelog` 已更新。
- **迁移后灾备**　[disaster-backup 51658830350](https://github.com/Tzimtzum414/PowlShaw/actions/runs/51658830350) 成功。`gh run view 51658830350 --log` 返回 0，`dateKey=20261225`，63 表、94 项媒体、91 个 CAS 对象（24,050,365 B），`encrypted/signed/published=true`。按 `backup-disaster.ts` 的发布及回读校验流程，R2 清单为 `manifest-20261225.json`，快照 `disaster-20261225.tar.zst.age` 为 21,289,194 B，SHA-256 为 `33d1fa675b7664618329285c87b7f87cb550a701cb440eb9a66a5bb245f3b399`。
- **iOS 修复**　[首轮发布 51658897453](https://github.com/Tzimtzum414/PowlShaw/actions/runs/51658897453) 的 Android 构建通过。Xcode 26.3 归档（作业 `159683349128`）退出 65，`PowlShawInboundImportPlugin` 与 `PowlShawDeviceBridgePlugin` 的 `pluginMethods` 推断为 `[CAPPluginMethod?]`，不满足 `CAPBridgedPlugin`。`9098b2ae8c46b233213a582693f8d414c2c94b9f` 显式指定 `[CAPPluginMethod]` 并补充回归断言。`vitest run tests/mobile-native-bridges.test.ts` 从 1 项失败变为 31 项通过，`pnpm verify`、`pnpm build`、移动端类型检查、构建、对比度、字体及资产门禁均返回 0。
- **重新发版**　原备用作业 `159690908893` 因托管运行器容量不足未能启动，备用与发布作业均取消，原运行结论为 `cancelled`（`gh run watch 51658897453 --exit-status` 返回 1）。确认尚无 Release，[修复 CI 51661902856](https://github.com/Tzimtzum414/PowlShaw/actions/runs/51661902856) 成功且 Vercel `dpl_DJpUXcPEAgVaDmqkfqQjFrfW6c3Z` READY 后，以 `--force-with-lease` 将注释标签 `app-v0.3.0` 从 `908464f` 移至 `9098b2a`。
- **正式发布**　[mobile-release 51663512787](https://github.com/Tzimtzum414/PowlShaw/actions/runs/51663512787)（`gh run watch 51663512787 --exit-status` 返回 0）的 prepare、v2-gates、build-android、build-ios（Xcode 26.3）和 release 全部成功，build-ios-fallback 按条件跳过。[app-v0.3.0](https://github.com/Tzimtzum414/PowlShaw/releases/tag/app-v0.3.0) 为正式版，非草稿、非预发布。

### 发布文件

`gh release view app-v0.3.0 --json tagName,name,url,isDraft,isPrerelease,assets` 和 `gh release download app-v0.3.0`（分模式下载至仓外）均返回 0。四个文件的实测字节数与 SHA-256 均符合 GitHub 元数据。APK 23,920,408 B，AAB 21,432,228 B，IPA 16,698,610 B，`SHA256SUMS.txt` 303 B（SHA-256 为 `1dbaf3bc3c6b2e0aad9db2ee926d9cc7922a1f3d2e82170df935bfcbbdab0d8f`）。清单原文如下。

```text
bf33c218d49740edf7662470ec045107bb24e0d0e1bded69f11181fbb9dbc160  PowlShaw-v0.3.0-android-release.apk
e44645d54aa71cbd6feda242a25364dd7472a98d9d0367ea46ad2794c04cc1e9  PowlShaw-v0.3.0-android-release.aab
8cb6deb6f287abe855df412b240d64ba527db93a9e35d623df7019a18a4d6ff0  PowlShaw-v0.3.0-ios-unsigned.ipa
```

- Android 的 `apksigner verify --print-certs`、`zipalign -c -P 16 -v 4`、`aapt dump badging` 和 `jarsigner -verify` 均返回 0。APK 为 0.3.0（300），最低 API 24。针对 AAB 自签名证书链、无时间戳、文件属性和流式读取警告，另用 JDK 21 `JarFile` 完整读取 561 个载荷条目，签名证书均与 APK 一致。
- IPA 的 `Info.plist` 为 0.3.0（300），未声明 PDF 文档类型。包内未发现 `.appex` 或 SQLCipher 文件，主程序未检出 SQLCipher 字符串。未执行 iOS 真机签名安装。

### 生产验收

在 [powlshaw.com](https://powlshaw.com) 用 `curl.exe` 复测，以下请求均正常完成（进程退出码 0）。

- GET `/api/ping`、`/`、`/home`、`/reading`、`/bulletins`、`/search`、`/past`、`/wander` 均为 200，公告含 `0.3.0`。
- GET `/api/app/version` 返回 200，`latestVersion=0.3.0`、`tagName=app-v0.3.0`、`source=github`。两个 GitHub 资产地址跟随跳转后 HEAD 均为 200。
- GET 和 HEAD `/api/app/download/app-v0.3.0/android` 与 `/api/app/download/app-v0.3.0/ios` 均先返回 307。分别访问签名目标 `*.r2.cloudflarestorage.com` 均返回 200，`Content-Length` 依次为 23,920,408 和 16,698,610，与版本接口一致。GET 全量内容与 GitHub 文件逐字节相同。
- 未登录 GET `/api/mobile/reading/sync` 为 405、`/api/mobile/circle/feed` 为 401、`/api/mobile/reading/book?slug=nonexistent` 为 405。上述探测无 404 或 500。
