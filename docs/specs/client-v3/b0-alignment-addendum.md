# PowlShaw V3 · B0 联合对齐修订纪要（Antigravity × Codex）

> **文档状态**：`Status: approved (2026-12-25)`
> **适用范围**：对 `powlshaw-v3-product-and-visual-design.md` 与 `powlshaw-v3-tauri-architecture-and-roadmap.md` 的 B0 实测修订增补（优于正文旧措辞）

## 1. 旧版演示书三因子指纹与零字面量防自误报规则（`legacy-demo-v1`）

- **规范化内容摘要算法（`legacy-demo-v1`）**：按原始章节序构造 `[[chapterId, [paragraphs...]], ...]`，段落统一 LF、Unicode NFC（不 trim、不折叠空白），紧凑 JSON UTF-8 字节取 SHA-256：
  - `book_glass_tower`: `116f0f6ee3dcc525e83c48238ed020e21cb8f73b0867d0129aa98276c0ad768a`
  - `book_anthology_10`: `066f462ab9a7705fd42336442ecddb7acafb9d58e77ed4a37d583e7bc6fb0325`
  - `book_proces_verbal`: `6a4d0a007e016b9b23588dcf3902de5b73e01ea79763b5b04e0fa2ce2ff3eb76`
- **ID / Identity / 假备忘同步哈希化**：生产二进制（TypeScript 与 Rust）中**禁止出现任何旧演示书明文字面量**（如 `book_glass_tower`、演示书名、假备忘明文或演示词典），迁移匹配一律比对 `SHA-256("legacy-demo-id-v1:" + id)`、`SHA-256("legacy-demo-identity-v1:" + stableIdentity)`、`SHA-256("legacy-demo-memo-v1:" + memo)` 与 `legacy-demo-v1` 内容摘要，避免 CI 正式包零演示扫描器误报迁移器自身。
- **迁移引擎三项实测修正**：
  1. `marks.anchor_state` 在 v0.3.0 schema 中已存在，V3 仅增量补齐 `detached_at / origin_label` 等缺失列；
  2. 兼容仅含元数据、缺少完整章节文件的稀疏镜像（跨 `golden_kv.state_v1`、`books/<id>/golden-*.json` 与同分区记录综合取证；无法满足三因子的孤立记录移入隔离表，绝不物理删除）；
  3. 对 `personal/` 与 `accounts/<scope>/` 分别采用 SQLite Backup API 拍快照（正确处理 WAL），配合统一 `migration_receipts` 阶段日志实现断电可续跑，不假装跨库单事务原子提交。

## 2. 共享阅读包依赖有向无环图

锁定 `apps/client → packages/reader-foliate → packages/reader-core → packages/contracts`：
- `@powlshaw/reader-core`：零 React / DOM / Tauri / Capacitor 依赖的纯 TypeScript 引擎（`TextAnchorV3` 规范纯正文 `T` + 双向 UTF-16 `TextRun`、`O(n log n)` 扫描线重叠划线切片合并、切比雪夫段末外侧气泡聚类、`SelectionDock` 代价函数定位求解器，以及既有纯算法透传）。
- `@powlshaw/reader-foliate`：承接锁死 Commit `78914aef4466eb960965702401634c2cb348e9b1` 的 MIT `foliate-js`（保留 `LICENSE` 与 `UPSTREAM_PIN.json`，锁定 `sandbox="allow-same-origin"` 禁 `allow-scripts`），提供 `TrustedReaderController`（拆分 `SessionLifecycle / RenderVisibility / InputMode`，彻底根除 `display:none` 闪烁与排版变更重建会话）及运行时探测驱动的 WebKit 218086 白名单静态 DOM 兜底。

## 3. 45 路径（48 HTTP 操作）与迁移 `0016_mobile_native_v3.sql`

- 契约登记按 **45 条目标路径 / 48 个 `method + path` 组合**（另保留 `POST /api/mobile/session/logout`）收口于 `packages/contracts/src/mobile/v3/`。
- **设备直签认证**：在 `apps/web/src/server/auth/*` 抽取直连数据库验库签发 `kind: "device"` 会话分支，原生登录/邀请码注册/改密/重置密码直接签发设备 Bearer 令牌，不经 Web Cookie 中转。
- **书单与推荐语闭环**：保持 45 路径不膨胀，通过 `GET/POST /api/mobile/circle/shares` 的判别联合 `kind: "book" | "list"` 统一承载；`0016` 新增 `circle_book_lists` 与 `circle_book_list_items(list_id, share_id, user_id, sort_order, recommendation, added_at)`（`WITHOUT ROWID` + 复合外键绑定 `uniq_local_share_owner(id, user_id)` 杜绝跨账号拼装；全库升级为 65 表、5 张 `WITHOUT ROWID` 表）。
- **Vercel / Turso 省额合并**：`reading/sync` 合并承载阅读进度 + 5 分钟时间区间合批，降低 Vercel Hobby 函数调用频次；`reading/time` 仅用于纯时长补传；`sessions.last_seen_at` 24 小时限写 1 次。

## 4. D94 实时撤书与共读插图 R2 窗口治理（原型 2）

- **边缘实时推送**：采用 `apps/revocation-hub`（Cloudflare Worker Free + 单一 SQLite-backed Durable Object `RevocationHub` + WebSocket Hibernation API）；`apps/web/src/server/reading/admin.ts` 在 `takeDownReadingBook()` 与 `upsertReadingBook()` 恢复路径统一递增 `content_revision` 并写入受控待发送事件，事务提交后签名推送至 Hub 广播 `{ bookRef, status, revision }`；客户端通过 `POST /api/mobile/reading/status` 获取批量状态与短期 HMAC 订阅凭证并在启动/回前台/重连/开书前补偿对账。
- **修复现网 R2 120s 预签名撤书窗口**：`/api/mobile/reading/media` 与共读插图私有通道经 `resolveBookMedia()` 实时验权后代理流式响应 `Cache-Control: private, no-store`，不再返回可缓存重复访问的 120 秒公开 R2 签名链接。
