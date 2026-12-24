# PowlShaw App V2（`v0.3.0` / Build `300`）发布检查清单（`release-checklist.md`）

> 本清单配合 `.github/workflows/mobile-release.yml` 与 `.github/workflows/disaster-backup.yml` 使用，严格区分发版前全仓门禁、生产库 `0015` 五步安全上线与双端 CI 验签。

## 1. 自动化门禁（发版前必绿）

- [ ] `node apps/web/scripts/verify-tokens-contrast.mjs`（现网 `1,118` Web + 移动端 `404` 组 / `1,732` 矩阵 + `20` 天头地脚 + `30` 调色板 = **`2,900` 次断言 0 违规**）
- [ ] `node apps/mobile/scripts/verify-mobile-fonts.mjs`（6 族 46 份 WOFF2 + 9 个 `PS-CJK-Punct-*` 专片 + 8 份 OFL 许可 0 违规）
- [ ] `node apps/mobile/scripts/verify-mobile-assets.mjs`（Android `<= 72.73dp` 安全圆、iOS 18 Dark 透明底、`Newsreader 500` 转曲启动屏、0 孤儿 / 0 旧色）
- [ ] `pnpm --filter @powlshaw/mobile typecheck && pnpm --filter @powlshaw/mobile build`
- [ ] `pnpm verify`（`format:check` + `lint` + `typecheck` + `test` + `db:fk-check` 63 表 0 FK 违规）
- [ ] `pnpm build`（Next.js 16 Turbopack + `cacheComponents: true` + `phase0-csp.mjs` SHA-256 哈希白名单）
- [ ] `R3B_HTTP_E2E=1 pnpm exec vitest run tests/r3b-http-forbidden.test.ts` 与 `CSP_BUILD_CHECK=1 CSP_E2E=1 pnpm exec vitest run tests/flash-csp-nonce.test.ts`
- [ ] `tests/mobile-foliate-security.test.ts`（`105+` 恶意 EPUB 拦截 + 本机 `EPUBCheck 3.4` 0 错 0 警）与 `tests/turso-sql-compatibility.test.ts`

## 2. 服务端迁移 `0015` 与安全上线顺序（生产发版时执行）

- [ ] ① **迁移前 53 表冷备与冻结共读后台软删**：先使用现网 `0014` 兼容版灾备流水线（`gh workflow run disaster-backup.yml --ref main`）完成并验签迁移前 53 表生产加密备份（注意新 63 表 `bundle.ts` 仅适用于 `0015` 迁移后），并暂停后台共读书目可见性变更
- [ ] ② **执行迁移 `0015_mobile_reading_and_sync.sql`**（`53 → 63` 表；`deleted_at` / `deleted_from_status` 已由 `0005` 建立，`0015` 新增 `reading_books.content_revision`、`reading_chapters.shared_bubble_count`、`sessions.session_kind/parent_session_id`、重建 `reading_enrollments` 将 `spoiler_lock_enabled` SQL 默认归 `0`、新建 10 张移动同步表与触发器并完成 `shared_bubble_count` 初始回填）
- [ ] ③ **上线完整 `v0.3.0` Web 应用并排空旧实例**：合入并推送 `main`，确认 GitHub `ci.yml` 全绿与 Vercel Production 就绪且旧 `v0.2.12` 实例全部排空
- [ ] ④ **执行历史软删修复与全类索引核对**：在旧实例排空后执行 `apps/web/scripts/repair-soft-deleted-reading-books.ts`（先 dry-run，命中 >0 再 `--apply`）与 `apps/web/scripts/repair-search-index.ts --all-types --dry-run`（如有漂移则修复），并核验生产库 `PRAGMA foreign_key_check` = 0 与 `shared_bubble_count`
- [ ] ⑤ **更新生产置顶公告并生成迁移后 63 表新冷备**：运行 `apps/web/scripts/sync-changelog-bulletin.ts --apply` 更新 `bulletin-site-changelog`，确认 `apps/web/src/config/mobile-releases/0.3.0.json` 已随新代码生效，并触发新版 63 表灾备核验

## 3. Android Release 校验（CI 自动执行）

- [ ] `./gradlew testDebugUnitTest --no-daemon`（含 `MainActivity` 认证/OAuth 路由与 `ReaderSession` 单元测试）通过
- [ ] `apksigner verify --print-certs` 签名通过，`jarsigner -verify` 对 `.aab` 通过
- [ ] **`zipalign -c -P 16 -v 4`**（16 KiB 页对齐）通过（含 4 个 ABI 的 `libsqliteJni.so`，零 SQLCipher），`aapt dump badging` 确认 `versionCode='300' versionName='0.3.0'`
- [ ] Android API 36（16 KiB 页）模拟器或真机实跑最终提交 APK（启动、书架、D93 开关、阅读器、漫画、月历与预测性返回）

## 4. iOS 无签名侧载 `.ipa` 校验（macOS CI Runner）

- [ ] `mobile-release.yml` 在 `macos-15-intel`（或 `macos-15` 兜底）上检测 Xcode 26（若存在优先切换，否则回退 runner 默认 Xcode）并无报错完成 `xcodebuild archive` 与 `PowlShaw-v0.3.0-ios-unsigned.ipa` 打包
- [ ] 确认不含桌面 Widget Extension、不含 SQLCipher、不含 PDF `CFBundleDocumentTypes`
- [ ] 确认 `PowlShawReaderHostPlugin.swift` 视口安全区与会话续期、`PowlShawDeviceBridgePlugin.swift` 限制型社区副容器与导出、`PrivacyVeilManager.swift` 与 `LaunchScreen.storyboard` 全部编过

## 5. 可选云盘 BYOS 环境变量（GitHub Repository Variables 注入）

- [ ] `VITE_GDRIVE_CLIENT_ID`（已接入 `mobile-release.yml` `vars.VITE_GDRIVE_CLIENT_ID`；未配置时 UI 优雅降级仅使用本地备份）
- [ ] `VITE_ONEDRIVE_CLIENT_ID`（已接入 `mobile-release.yml` `vars.VITE_ONEDRIVE_CLIENT_ID`；未配置时 UI 优雅降级仅使用本地备份）
