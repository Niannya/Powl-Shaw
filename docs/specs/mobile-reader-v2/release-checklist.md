# PowlShaw App V2（V2.3 统合终审版）发布检查清单（`release-checklist.md`）

> 本清单配合 `.github/workflows/mobile-release.yml` 使用。本次分支施工保持纯本地原子提交，**不触碰线上 Turso / R2 / Vercel，不执行 `git push` 或合并 `main`**。

## 1. 自动化门禁（发版前必绿）

- [ ] `node apps/web/scripts/verify-tokens-contrast.mjs`（现网 `1,118` + 移动端 `404` 组 = **`2,900` 次断言 0 违规**）
- [ ] `node apps/mobile/scripts/verify-mobile-fonts.mjs`（6 族 46 份 WOFF2 + 9 个 `PS-CJK-Punct-*` 专片 + 8 份 OFL 许可 0 违规）
- [ ] `node apps/mobile/scripts/verify-mobile-assets.mjs`（Android `<= 72.73dp` 安全圆、iOS 18 Dark 透明底、`Newsreader 500` 转曲启动屏、0 孤儿 / 0 旧色）
- [ ] `pnpm verify`（`format:check` + `lint` + `typecheck` + `test` + `db:fk-check` 63 表 0 FK 违规）
- [ ] `pnpm build`（Next.js 16 Turbopack + `cacheComponents: true` + `phase0-csp.mjs` SHA-256 哈希白名单）
- [ ] `tests/mobile-foliate-security.test.ts`（`105+` 恶意 EPUB 拦截 + 本机 `EPUBCheck 3.4` 0 错 0 警）
- [ ] `tests/turso-sql-compatibility.test.ts`（零聚合函数内 `ORDER BY`）

## 2. 服务端迁移 `0015` 与分阶段上线顺序（生产发版时执行）

- [ ] ① **阶段 A（仅兼容旧库结构的 D94 修复）**：确认生产库尚未执行 `0015` 前，不发布引用 `session_kind` / `deleted_at` / `shared_bubble_count` 等新列的代码；若需停机窗口最小化，先执行数据库冷备（`pnpm db:backup` / Turso 快照）
- [ ] ② **执行迁移 `0015_mobile_reading_and_sync.sql`**（`53 → 63` 表，新增 `deleted_at` / `deleted_from_status` / `shared_bubble_count` / `session_kind` 等列与 10 张移动同步表；SQL 迁移自身已完成 `shared_bubble_count` 初始回填并排除已撤回占位批注）
- [ ] ③ **运行历史软删修复脚本**：执行 `apps/web/scripts/repair-soft-deleted-reading-books.ts`（先 dry-run 核对行数，再 `--apply`）区分历史普通软删与版权下架
- [ ] ④ **上线完整 V2.3 应用代码**：发布包含五类准入谓词（`L/P/E/A`）、D93 按书批注开关、`device` 会话隔离与全部 `/api/mobile/*` 接口的新版 Vercel 部署，确认旧实例全部退出并刷新缓存
- [ ] ⑤ **重建搜索索引与计数核对**：运行搜索索引重建并抽检 `shared_bubble_count` 与 `db:fk-check`（63 表 0 外键违规）
- [ ] 同步修订 `bulletins` 表 `bulletin-site-changelog` 置顶日志及 `apps/web/src/config/mobile-releases/<version>.json`

## 3. Android Release 校验（CI 自动执行）

- [ ] `apksigner verify --print-certs` 签名通过
- [ ] **`zipalign -c -P 16 -v 4`**（16 KiB 页对齐 + 4 字节位置参数）通过（含 4 个 ABI 的 `libsqliteJni.so`，零 SQLCipher）
- [ ] Android API 36（16 KiB 页）模拟器或真机实跑启动屏、书架、D93 按书批注开关、阅读器、漫画、月历与预测性返回

## 4. iOS 无签名侧载 `.ipa` 校验（macOS CI Runner）

- [ ] 确认 `PowlShawInboundImportPlugin.swift`、`PowlShawDeviceBridgePlugin.swift`、`PrivacyVeilManager.swift`、`SceneDelegate.swift` 与 `LaunchScreen.storyboard` 全部无警告编过
- [ ] 确认不含桌面 Widget Extension、不含 SQLCipher、不含 PDF `CFBundleDocumentTypes`
- [ ] 验证 `sceneWillResignActive` 同步盖弦月遮罩并脱敏动态快捷方式书名

## 5. 可选云盘 BYOS 环境变量（客户端构建时注入）

- [ ] `VITE_GDRIVE_CLIENT_ID`（Google Drive `drive.file` PKCE；未填时 UI 自动优雅提示仅使用本地备份）
- [ ] `VITE_ONEDRIVE_CLIENT_ID`（OneDrive `Files.ReadWrite.AppFolder` PKCE；未填时 UI 自动优雅提示仅使用本地备份）
