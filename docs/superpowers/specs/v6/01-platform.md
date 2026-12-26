# 01 平台底座与云端基础设施（V6.0+ · 2026-12-23 基线）

> **2026-12-23 现网实态与 `v0.2.12+` / `D92–D95` 基线同步**：
> - **独立主域与免费额度运行基线**：主站运行于 `https://powlshaw.com`（`www.powlshaw.com` 308 跳转），经 Cloudflare `Full (strict)` 国内免代理直连 → Vercel `sin1`（Node 24 LTS）+ Turso Free（5 亿读 / 1,000 万写）+ Cloudflare R2 Free 三私有桶；`server/auth/tokens.ts` 内置 `isCloudflareProxyIp()` 官方 IPv4/IPv6 回源 CIDR 校验，防直连伪造 `cf-connecting-ip`。
> - **53 表架构（迁移 `0000`–`0014`）与 Turso SQL 治理**：全库 **53 张表**（45 活跃 + 8 张 `D73` 休眠表），已同步迁移 `0012`（20 项热路径索引）、`0013`（展厅置顶/合集与双轨续读）与 `0014`（共读阅读时长与部分索引），完成全站读/写行深度治理（文学时钟小时缓存、4 处 `json_each` 修正、策展台 `WITH vote_stats` 等）并增设 `tests/turso-sql-compatibility.test.ts` 禁止聚合内 `ORDER BY` 及参数错配；双 worktree 阶段已退役，统一 `main` 单主线协作，`pnpm-workspace.yaml` 启用 `verifyDepsBeforeRun: error` 禁止跨树软链复用 `node_modules`。
> - **国内直连下载（R2 镜像 307）与 SW `v5`**：`GET/HEAD /api/app/download/[tag]/[platform]` 升级为 R2 `media` 桶指纹镜像预签名 `307`（保留真实 `Content-Length` 与原生 `Range` 断点续传，307 响应 `private, no-store`，中转回退仅限响应头超时并兼容 `?resolve=1`/`?relay=1`）；新增 `GET/HEAD /api/ping` 零库 CORS 探测、`next.config.ts` `outputFileTracingExcludes` 排除 `./scripts/migrations/**`；`/sw.js` 升级至 **`powlshaw-static-v5`**（对齐 `DK2` 纯黑离线壳，严守零 `/api/`、零动态 HTML 红线）。
> - **去盲审、去自动剧透锁与 V2 迁移 `0015` 演进**：
>   - **`D92`（已上线 `v0.2.10`）**：全仓已彻底移除盲审查询拦截、`conflicts.ts` 利益冲突锁与匿名评论（保留 `draft`/`pending_review`/`members_only`、历史 `submitted_sealed` 非公开不可被非作者管理员覆盖、永久 `slug`、`has_heimu_spoiler` 与 `D85` `reviewer_user_id` 零暴露）。
>   - **`D93–D95`（已拍板待 `mobile-reader-v2` Track 4 施工）**：全站取消自动章节剧透锁与长评强制折遮框，解耦共读三态五谓词（`taken_down` / `deleted_at` / `concluded`）；计划迁移 `0015_mobile_reading_and_sync.sql`（`53 → 63` 表），施工时**必须同步修复 `server/backup/bundle.ts:227` 对 `WITHOUT ROWID` 新表的 `SELECT rowid` 崩溃**与恢复期触发器暂停/游标失效。
> - **跨账号隔离、隐形字符与灾备护栏**：`packages/contracts/src/text-validation.ts` 拦截不可见/控制/Bidi 覆写字符；`opaqueAccountScope` 强隔离本地存储；`server/backup/bundle.ts` 原子化单事务 `client.migrate()` 回放、目标库非空校验与主权公开归档深度脱敏。

> 2026-12-13 已批准修订。以 [总纲 D76–D96](./00-master.md#renewal-v2) 优先，以下旧条款与修订冲突的部分失效。

> 状态：终审定稿待实施 ｜ 取代：`../v5/01-platform.md`（V5.10.1）
> 阶段：P1 ｜ 依赖：无 ｜ 关联决策：D03、D05、D06、D10、D13、D16、D17、D22、D25–D28、D46、D51–D56、D61、D66–D75

---

## 1. 目标与范围

本规格定义破晓（PowlShaw）全站共享的工程底座：单仓结构、**Vercel + Turso Cloud (`libSQL`) + Cloudflare R2** 唯一生产架构（及本地零云依赖开发适配）、数据库短事务与 50 张表外键级联契约、R2 三桶物理隔离与 `upload_jobs` 幂等上传状态机、会话与双层防 DoS 限流、`src/proxy.ts` 首字节权威门禁与真 HTTP `403` 控制、伴生表 + 保序 CJK Bigram 中文全文检索基础设施，以及三层异地加密灾备与分权清理。

**相对 V5.10.1 的核心 V6 变更**（其余所有安全、盲审、防剧透、上传、限流与灾备红线 100% 完整继承）：
1. **CSP 放行扉页音轨**：`media-src 'none'` 更新为 `media-src 'self' https://<r2-media-endpoint>`，放行门廊 `/` 隐藏背景曲《白鸟过河滩》静态/R2 音频流；
2. **新旧路由对齐 `proxy.ts` 与重定向字典**：废除 `/archive`（`308` 跳转 `/search`）、`/events/[slug]/reviews`（`308` 跳转 `/reviews/[eventSlug]`）、`/lore` 与 `/lore/*`（依 `D73` 统一 `308` 跳转 `/lab`）；保留 `/powlshaw` 与 `/wander`；增补 `/reviews`、`/search`、`/lab`（实验室静态总厅）路由与 `cacheTag`；
3. **50 表外键矩阵同步 V6 增量列与 8 张休眠表**：补列 `works.motif_tag`、`reviews.judge_display_name` / `reviewer_user_id`（`judge_id` 转为 `NULLABLE`）、`salon_posts.channel` / `referenced_work_ids_json`、`bulletins.detail_markdown` / `detail_html`；明确标注 `lore_*` 4 表与特活 4 表休眠保留；
4. **`site_settings` 注册表与目录结构同步**：新增 `apps/web/src/config/zone-tokens.ts`（5 色区）与 `prologue.audio_asset_key`（移除 `lore.mode` 活跃配置与退役的 `wander.etching_pool`）；静态指纹产物目录由 `/etchings/*` 升级为 `/plates/*`（5 档红调完整东京塔预烘焙 WebP）；修正 App Router 内部 403 重写目录为 URL 编码 `app/%5Fforbidden/`，并将 `/authors`、`/desk`、`/inbox` 统一归入 `(editorial)`；全站 CSS 色彩运算强制锁定 `color-mix(in oklab, ...)` 规避低彩度色相归零缺陷。

**不在本模块范围**：业务领域规则归 `03`–`09`；离线历史档案清洗管线归 `10`；视觉设计系统与组件归 `02`。

---

## 2. 使用场景

1. 作为独立开发者，我要在同一套代码下使用本地 `file:local.db` 与本地目录模拟适配器零云依赖启动开发与快速单测，并在真实独立 Preview Turso + R2 环境执行预生产门禁验收。
2. 作为站点运维者，我要将生产环境唯一运行在 Vercel + Turso (`libSQL`) + R2 三私有桶上（Vercel 函数与 Turso 主库同区），不再维护境外 Docker Compose 双生产栈。
3. 作为管理员，我要通过「Turso PITR + 每日海外 `age` 加密完整灾备包（媒体按 SHA-256 去重增量、独立 `manifest`）+ 成都轻量服务器只读 `rclone` 拉取验校 + 低频脱敏主权归档」获得可验证的时间点灾备，能在空库空桶中完整还原全站账号、马甲与私密资产。
4. 作为平台架构师，我要把作品下架、盲审封存、共读防剧透与私密访问做成「首字节权威可见性门禁」而非依赖缓存刷新，确保私有稿件、草稿媒体、共读章节、私密抽屉与隔离马甲关联永不进入共享缓存或他人的搜索结果。

---

## 3. 界面与系统级端点

本模块不提供独立业务前台视图（仅提供内部 `/_forbidden` 外刊纸墨 403 渲染路由〔物理落位于 URL 编码目录 `src/app/%5Fforbidden/`，规避 Next.js 下划线私有文件夹不可路由限制〕供 `proxy.ts` 首字节重写；**严禁公网直接访问——公网请求缺少有效、路径匹配且在 5 秒防重放窗口内的内部 HMAC 签名头时一律返回 `404`，D52**；原 `/_lore-teaser` 随 `D73` 移除），并暴露以下系统级端点：

- `GET /api/health`：健康检查，校验数据库连接、`PRAGMA foreign_keys` 开启状态、ICU 中文分词能力与存储连通性，返回脱敏 JSON 状态。
- `GET /robots.txt`：动态生成爬虫协议，限制已知 AI 训练爬虫。
- `GET /api/media/works/[workRef]/[file]`：作品媒体逻辑端点，以**不可变 `works.slug` 作为唯一对外 `[workRef]`**（首次发布后 `slug` 不可变，`<file>` 统一采用纯随机 UUIDv4/nanoid），经 `media_assets` O(1) 实时查权威可见性（含 `scope = 'draft_only'`、`draft`/`pending_review`/`members_only` 及历史 `submitted_sealed` 非公开保护；`D92` 已取消新投稿盲审与参赛管理员利益冲突锁）后签发 `120s` R2 Presigned GET `307`。
- `GET /api/media/prologue/audio`（或静态指纹音频 `/audio/prologue-bird.<hash>.mp3`）：门廊 `/` 角落隐藏音轨《白鸟过河滩》只读音频流端点（支持 HTTP `Range`），受 CSP `media-src` 白名单保护，默认不预加载（`preload="none"`），仅在用户显式点击羽毛图样后按需拉取。
- `GET /api/works/[slug]/preview`：单层轻悬停作品片段预览只读端点（`D75`），仅接受不可变 `works.slug`（拒收 ULID）；公开作品输出脱敏 `WorkHoverPreviewDto`，`members_only` 仅登录可见并附 `withPrivateNoStore()`，无权/草稿不泄露任何元数据。
- `GET /api/private/media/books/[bookId]/[file]`：共读书籍插图鉴权端点，经 `media_assets` O(1) 实时校验 `reading_books.status <> 'taken_down'` 及成员报名/结营只读准入后签发附带 `response-cache-control=private, no-store` 的 `120s` R2 Presigned GET `307`（注：`D93/D94` 已拍板在 Track 4 移除自动章节级防剧透进度锁并分离 `deleted_at` 老成员准入）；私密抽屉附件走 `GET /api/private/media/drawer/[userId]/[file]`（仅本人放行）。
- `POST /api/desk/uploads/presign`、`POST /api/desk/uploads/commit` 与 `GET /api/desk/uploads/[jobId]`：基于 `upload_jobs` 的临时桶预签名直传、事务外幂等校验提交（异步 `after()` + `maxDuration = 300` + Fencing Token）及解析进度轮询端点。
- `POST /api/internal/revalidate`：进程外缓存刷新端点，校验 `Authorization: Bearer ${REVALIDATE_SECRET}`，接收 `{ tags: string[] }` 执行 `revalidateTag(tag, { expire: 0 })` 并排空 `site_settings['cache.pending_tags']`。
- `GET /api/internal/cron/events-tick`：Vercel Cron 定时任务端点（遵循 Vercel Cron `GET` 契约 + `Authorization: Bearer ${CRON_SECRET}`），负责活动截稿/截票软提醒与 `works.needs_search_reindex = 1` 检索回写兜底重试。
- `POST /api/internal/cleanup-expired`：受控过期数据清理端点（校验 `Authorization: Bearer ${CLEANUP_SECRET}`），由**服务端持独立只读凭据查验 R2 `powlshaw-backups` 当日备份存在性与校验和**后更新 `backup.last_verified_at`，再按 `LIMIT 500` 分批清理过期会话、限流记录、过期通知与 7 天孤儿 `'staged'` 媒体对象。

### 3.1 全局安全响应头规范（V6.0 更新）

所有页面与 API 响应由 `next.config.ts` `headers()` 与 `src/proxy.ts` 统一注入最小权限安全响应头：

| 响应头 | 规范值 | 说明 |
| --- | --- | --- |
| `Content-Security-Policy` | `default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https://<r2-media-endpoint>; font-src 'self'; connect-src 'self' https://<r2-staging-endpoint> https://<r2-media-endpoint>; worker-src 'self' blob:; media-src 'self' https://<r2-media-endpoint>; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'; upgrade-insecure-requests` | **V6 变更**：`media-src` 由 `'none'` 放宽为 `'self' https://<r2-media-endpoint>` 支撑门廊隐藏音轨；其余继续兼容自托管 WOFF2 字体、单篇消毒内联 `<style>`、R2 预签名直传、合订本与空房间 PNG 导出前端拉图；保留静态壳预渲染时采用构建期脚本哈希替代 per-request `nonce`；`frame-ancestors 'none'` 防点击劫持 |
| `X-Content-Type-Options` | `nosniff` | 禁止浏览器 MIME 嗅探，配合魔数校验与禁传 SVG 阻断上传 XSS |
| `Referrer-Policy` | `strict-origin-when-cross-origin` | 站内完整传递、跨站仅传 Origin |
| `Permissions-Policy` | `camera=(), microphone=(), geolocation=(), interest-cohort=()` | 关闭站点无需使用的敏感浏览器传感器与追踪能力 |
| `Strict-Transport-Security` | `max-age=63072000; includeSubDomains`（仅生产 HTTPS） | 强制全站 HTTPS 传输 |

### 3.2 冻结环境变量与密钥总表

严禁运行期混用跨职责凭据：

| 变量名 | 权限边界 / 用途 | 部署作用域 | 备注 |
| --- | --- | --- | --- |
| `NEXT_PUBLIC_SITE_URL` | 站点规范公网 Origin（绝对 URL、RSS、OG、CORS 与 Origin 白名单校验） | Vercel Prod / Preview / Local | 非密钥 |
| `TURSO_DATABASE_URL` | Turso Cloud (`libSQL`) 主库连接串（本地为 `file:local.db`） | Vercel / GH Actions / Local | 须与 Vercel 函数同区（`hkg1`/`sin1`） |
| `TURSO_AUTH_TOKEN` | Turso 主库读写令牌（仅应用运行时与 `/cleanup-expired`） | Vercel Prod / Preview | 严禁注入每日只读备份作业 |
| `TURSO_READONLY_AUTH_TOKEN` | Turso 主库**只读令牌**（仅用于每日只读逻辑导出与验校） | GH Actions (`disaster-backup.yml`) | 物理隔离写权限 |
| `TURSO_PITR_OPS_TOKEN` | （可选）独立受限 Turso Platform API 凭据，仅限 PITR 临时分支创建/销毁 | 独立运维密钥库 | 与业务读写令牌分离 |
| `R2_ACCOUNT_ID` / `R2_ENDPOINT` | Cloudflare R2 账户与 S3 兼容端点 | Vercel / GH Actions / 成都节点 | 非密钥 |
| `R2_STAGING_*` | `powlshaw-staging` 临时桶专用读写与预签名 `PUT` 凭据 | Vercel Prod / Preview | 对 `media`/`backups` 零权限 |
| `R2_MEDIA_*` | `powlshaw-media` 正式私有媒体桶读写与预签名 `GET` 凭据 | Vercel Prod / Preview | 灾备仅持只读副本令牌（`R2_MEDIA_RO_*`） |
| `R2_BACKUPS_WRITE_*` | `powlshaw-backups` 锁定备份桶写入与清单核验凭据 | GH Actions (`disaster-backup.yml`) | Web 运行时不持有 |
| `R2_BACKUPS_READONLY_*` | `powlshaw-backups` 桶 `Object Read Only` 只读凭据 | 成都轻量节点 + Vercel `/cleanup-expired` | 严禁具删除/覆盖权限 |
| `INTERNAL_REWRITE_SECRET` | `x-ps-internal-rewrite` 与 `x-ps-internal-user` HMAC-SHA256 签名密钥（`>= 32` 字节） | Vercel Prod / Preview | 防公网伪造内部头与重放 |
| `REVALIDATE_SECRET` | `POST /api/internal/revalidate` Bearer 鉴权密钥 | Vercel / 离线迁移 CLI | 进程外触发即时失效 |
| `CLEANUP_SECRET` | `POST /api/internal/cleanup-expired` Bearer 鉴权密钥 | Vercel / GH Actions | 触发受控分批清理 |
| `CRON_SECRET` | `GET /api/internal/cron/events-tick` Bearer 鉴权密钥 | Vercel Prod | 防外部伪造 Cron |
| `BACKUP_CAS_HMAC_KEY` | 灾备 `cas/<hmac_sha256>.age` 对象键加盐 HMAC 密钥 | GH Actions + **离线冷存** | 成都节点不持有 |
| `AGE_PUBLIC_KEY` | 每日全密文灾备包与增量 `cas/*.age` 的 `age` 加密公钥 | GH Actions | 私钥仅离线冷存 |
| `OPS_ALERT_WEBHOOK_URL` | 运维故障告警 Webhook（备份失败或成都校验异常推送） | GH Actions / 成都节点 | 仅用于故障运维通知 |

---

## 4. 交互与业务规则

### R1 单仓目录与双 `git worktree` 边界

```text
powlshaw/
├── AGENTS.md                       # 根目录双 worktree 写权红线与门禁命令
├── .github/workflows/
│   ├── ci.yml                      # pnpm verify（format/lint/typecheck/Vitest/Playwright/culori）
│   └── disaster-backup.yml         # 每日一致时点加密灾备、增量媒体归档与受限过期清理
├── packages/
│   ├── contracts/                  # 冻结共享契约：Drizzle 类型、Zod Schema、API DTO、cacheTag、CopyOverrideKey
│   └── db/                         # Drizzle 50 表 Schema、libSQL 客户端工厂、迁移与 FTS5 辅助
├── apps/web/
│   ├── assets/                     # fonts-source/、tower/（4× 昼夜母版 + tower-plates.manifest.json）、brand/、CREDITS.md
│   ├── public/                     # 带指纹构建产物：fonts/、plates/、textures/、brand/、audio/
│   ├── scripts/                    # 资产构建（UI 侧）与运维脚本（Core 侧）
│   └── src/
│       ├── app/
│       │   ├── (prologue)/         # / 门廊扉页路由组
│       │   ├── (editorial)/        # /home、/powlshaw、/events、/reviews、/reading（总厅与书页）、/salon、/lab、/wander、/search、/authors、/desk（editor 子布局隐顶栏）、/inbox、/about
│       │   ├── (book)/             # 沉浸内书层：仅 /works/[slug]* 与 /reading/[slug]/[chapter]
│       │   ├── bindery/print/      # 纯打印层
│       │   ├── api/                # Route Handlers
│       │   └── %5Fforbidden/       # 内部 /_forbidden 403 壳层（URL 编码规避下划线私有目录）
│       ├── config/
│       │   ├── site-copy.ts        # D67 全站集中文案词典与默认短句池
│       │   └── zone-tokens.ts      # D68/D74 Layer 2 五色区白名单与组件许可注册表
│       ├── components/             # editorial/、book/、studio/、bricks/
│       ├── styles/                 # tokens.css（四案素纸 + @theme inline）、globals.css
│       ├── lib/
│       │   ├── server/             # 纯服务端逻辑：workskin-sandbox、search-segmenter、xlsx-bridge
│       │   └── ui/                 # 纯客户端逻辑：bookbuilder、empty-room-codec、view-transition 降级桥接
│       ├── server/                 # storage/、auth/、queries/、actions/、cache/
│       └── proxy.ts                # Next.js 16.4 首字节门禁、权威可见性预检与私有头注入
├── deploy/chengdu-cold-backup/     # 成都只读冷备 systemd timer + rclone 验校脚本
├── tools/legacy-migration/         # 本地离线迁移 CLI（不进入线上部署包）
└── docs/superpowers/specs/v6/      # 本套 V6.0 终审规格（v5/ 保留只读归档）
```

- 全链路锁定 **Node 24 LTS**（D25）；废弃旧仓 Hono 代理与 Docker Compose 生产编排（D03、D06）。
- 对带内容指纹的 `/fonts/*`、`/plates/*`、`/textures/*`、`/audio/*` 注入 `Cache-Control: public, max-age=31536000, immutable`。

### R2 云端单一生产架构与区域选型（D06）

| 职责层 | 生产唯一组件 | 本地开发 / 快速单测模拟 | 架构硬约束 |
| --- | --- | --- | --- |
| 应用与鉴权计算 | **Vercel Functions**（Node 24 LTS / Fluid Compute） | `next dev` / Vitest | 请求体/非流式响应体受限于 **4.5 MB** |
| 权威关系与全文库 | **Turso Cloud (`libSQL`)** 单主区 | 本地 `file:local.db` | 锁定 `libSQL` 引擎；开启 PITR（`>= 10` 天窗口） |
| 对象存储 | **Cloudflare R2** 三私有桶（`staging` / `media` / `backups`） | 本地 `.local-storage/` 模拟同契约 | 100% 关闭公网直连与 R2.dev 域名 |
| 异地冷备节点 | **成都轻量服务器**（纯出站运维节点） | 本地恢复演练目录 | 仅持 `backups` 桶只读令牌单向拉取密文验校；零入站 Web 端口 |

- P1 实测香港 `hkg1` / 新加坡 `sin1` 后将 Vercel 函数与 Turso 主库固定在同一区域。

### R3 数据库连接、短事务与全库 50 张表外键级联矩阵

- 统一使用 Drizzle ORM（`drizzle-orm/libsql`）与 `@libsql/client`。主键为 26 位 ULID（`search_documents` 为对齐 FTS5 的整型 `rowid`），时间为 UTC ISO 8601 字符串，JSON 写入前经 Zod 校验。
- 本地 `file:local.db` 启用 `WAL`、`busy_timeout = 5000`、`foreign_keys = ON`；远程 Turso 通过 `/api/health` 实查 `PRAGMA foreign_keys;` 返回 `1` 与违规写入单测双向验证。
- **短写事务铁律**：解压解析、R2 上传下载与外部重试必须在数据库写事务外完成。
- **草稿物理删除与媒体孤儿降级**：全站仅 `works.visibility = 'draft'` 允许作者物理删除，且须同事务原子执行 `UPDATE media_assets SET status = 'staged', updated_at = :now WHERE owner_type = 'work' AND owner_id = :workId AND status = 'active'` 交由 7 天孤儿回收队列安全清理。

| 所属模块 | 表名（共 50 张） | 外键列与显式 `ON DELETE` 策略 | V6 增量与说明 |
| --- | --- | --- | --- |
| 01 平台（8） | `site_settings` | `updated_by_id → users.id` (`SET NULL`) | 增 `prologue.audio_asset_key`（9 项活跃键；退役 `wander.etching_pool`） |
| 01 平台 | `legacy_redirects` | 无外键 | 含 V6 路径变更 308 规则与旧站 301 |
| 01 平台 | `auth_rate_limits` | 无外键 | 双层防 DoS 登录限流 |
| 01 平台 | `action_rate_limits` | 无外键 | 全站 UGC 写接口限流 |
| 01 平台 | `upload_jobs` | `uploader_user_id → users.id` (`SET NULL`) | 保留上传审计与孤儿回收上下文 |
| 01 平台 | `media_assets` | `uploaded_by_user_id → users.id` (`SET NULL`) | 多态 O(1) 鉴权与 `is_bright` 亮度标记 |
| 01 平台 | `search_documents` | 无外键 | 逻辑关联 `entity_id` / `related_work_id` |
| 01 平台 | `search_documents_fts` | 无外键 | FTS5 虚拟表，与 `search_documents.rowid` 一一对齐 |
| 03 身份（6） | `users` | 无外键 | 封禁/退社走 `status`（`suspended`/`deactivated`），严禁物理删 |
| 03 身份 | `sessions` | `user_id → users.id` (`CASCADE`) | 随账号清除 |
| 03 身份 | `invite_codes` | `created_by_id → users.id` (`RESTRICT`) | 保留签发审计 |
| 03 身份 | `authors` | `claimed_by_user_id → users.id` (`SET NULL`) | 笔名档案独立保留 |
| 03 身份 | `pen_name_claims` | `user_id → users.id` (`CASCADE`)；`author_id → authors.id` (`CASCADE`)；`reviewed_by_id → users.id` (`SET NULL`) | 历史笔名认领申请 |
| 03 身份 | `notifications` | `recipient_user_id → users.id` (`CASCADE`)；`recipient_author_id → authors.id` (`SET NULL`) | 站内信箱通知 |
| 04 作品（8） | `works` | `lore_universe_id → lore_universes.id` (`SET NULL`) | **V6 新增可选 `motif_tag TEXT`**；`lore_universe_id` 休眠恒 `NULL`；仅 `draft` 可物理删 |
| 04 作品 | `work_authors` | `work_id → works.id` (`CASCADE`)；`author_id → authors.id` (`RESTRICT`) | 保护已有署名作品笔名 |
| 04 作品 | `work_chapters` | `work_id → works.id` (`CASCADE`) | 长篇分章 |
| 04 作品 | `work_drafts` | `work_id → works.id` (`CASCADE`)；`chapter_id → work_chapters.id` (`CASCADE`)；`editor_user_id → users.id` (`CASCADE`) | 已发布作品独立草稿副本 |
| 04 作品 | `work_revisions` | `work_id → works.id` (`CASCADE`)；`chapter_id → work_chapters.id` (`SET NULL`)；`editor_user_id → users.id` (`RESTRICT`) | 修订快照 |
| 04 作品 | `work_relations` | `event_id → events.id` (`SET NULL`)；`source_work_id → works.id` (`CASCADE`)；`derived_work_id → works.id` (`CASCADE`) | 双稿对照关联 |
| 04 作品 | `work_marks` | `user_id → users.id` (`CASCADE`)；`author_id → authors.id` (`SET NULL`) | 文末标记与个人主页点格子（多态 `work`/`reading_book`） |
| 04 作品 | `comments` | `work_id → works.id` (`CASCADE`)；`user_id → users.id` (`NULLABLE SET NULL`)；`author_id → authors.id` (`SET NULL`)；`parent_comment_id → comments.id` (`SET NULL`) | 有回复走 `deleted_at` 软删 |
| 05 活动（8） | `events` | `parent_event_id → events.id` (`RESTRICT`)；`active_rule_snapshot_id → rule_snapshots.id`（弱引用 / `SET NULL`） | 父子轮次；`active_rule_snapshot_id` 休眠恒 `NULL` |
| 05 活动 | `event_tracks` | `event_id → events.id` (`CASCADE`) | **V6 `track_variant` 新增 `'literary'`** |
| 05 活动 | `event_judges` | `event_id → events.id` (`CASCADE`)；`user_id → users.id` (`NULLABLE SET NULL`)；`author_id → authors.id` (`SET NULL`) | 兼容历史/匿名评委与部分唯一索引 |
| 05 活动 | `event_submissions` | `event_id → events.id` (`RESTRICT`)；`track_id → event_tracks.id` (`RESTRICT`)；`match_group_id → event_match_groups.id` (`SET NULL`)；`work_id → works.id` (`RESTRICT`)；`decided_by_id → users.id` (`SET NULL`)；`pinned_rule_snapshot_id → rule_snapshots.id` (`RESTRICT`) | 严禁误删已投稿关联（特活外键列休眠恒 `NULL`） |
| 05 活动 | `event_participations` | `event_id → events.id` (`CASCADE`)；`user_id → users.id` (`SET NULL`)；`author_id → authors.id` (`SET NULL`) | **休眠保留（`D73`，V6.0 零读写入口）** |
| 05 活动 | `rule_snapshots` | `event_id → events.id` (`RESTRICT`)；`base_cloned_from_id → rule_snapshots.id` (`SET NULL`) | **休眠保留（`D73`，V6.0 零读写入口）** |
| 05 活动 | `event_match_groups` | `event_id → events.id` (`CASCADE`) | **休眠保留（`D73`，V6.0 零读写入口）** |
| 05 活动 | `event_match_votes` | `event_id → events.id` (`CASCADE`)；`match_group_id → event_match_groups.id` (`CASCADE`)；`submission_id → event_submissions.id` (`CASCADE`)；`voter_user_id → users.id` (`CASCADE`) | **休眠保留（`D73`，V6.0 零读写入口）** |
| 06 评议（6） | `reviews` | `event_id → events.id` (`RESTRICT`)；`track_id → event_tracks.id` (`RESTRICT`)；`submission_id → event_submissions.id` (`SET NULL`)；`judge_id → event_judges.id` (`NULLABLE SET NULL`)；**`reviewer_user_id → users.id` (`NULLABLE SET NULL`)** | **V6 新增 `judge_display_name TEXT NOT NULL` 与静默 `reviewer_user_id` 解耦自由署名；对外 DTO 严禁泄露 `reviewer_user_id`** |
| 06 评议 | `review_seconds` | `review_id → reviews.id` (`CASCADE`)；`judge_id → event_judges.id` (`CASCADE`) | 具名附议独立表 |
| 06 评议 | `review_citations` | `from_review_id → reviews.id` (`CASCADE`)；`to_review_id → reviews.id` (`SET NULL`) | 原评删后降级占位 |
| 06 评议 | `review_postscripts` | `review_id → reviews.id` (`CASCADE`)；`user_id → users.id` (`NULLABLE SET NULL`)；`author_id → authors.id` (`SET NULL`) | 物理单层附言 |
| 06 评议 | `askbox_items` | `target_event_id → events.id` (`SET NULL`)；`target_author_id → authors.id` (`SET NULL`)；`target_work_id → works.id` (`SET NULL`)；`sender_user_id → users.id` (`RESTRICT`)；`answered_by_id → users.id` (`SET NULL`) | 提问箱记录 |
| 06 评议 | `askbox_mutes` | `author_id → authors.id` (`CASCADE`)；`muted_user_id → users.id` (`CASCADE`) | 匿名静默拉黑 |
| 07 共读（7） | `margin_bubbles` | `user_id → users.id` (`RESTRICT`)；`author_id → authors.id` (`SET NULL`) | `target_type` 覆 `'work' \| 'work_chapter' \| 'book_chapter'` |
| 07 共读 | `margin_bubble_replies` | `bubble_id → margin_bubbles.id` (`CASCADE`)；`user_id → users.id` (`RESTRICT`)；`author_id → authors.id` (`SET NULL`) | 独立单层回复表 |
| 07 共读 | `margin_bubble_reactions` | `bubble_id → margin_bubbles.id` (`CASCADE`)；`user_id → users.id` (`CASCADE`) | 幂等轻表态 |
| 07 共读 | `reading_books` | `uploaded_by_id → users.id` (`RESTRICT`) | 版权撤书走 `status = 'taken_down'` |
| 07 共读 | `reading_chapters` | `book_id → reading_books.id` (`CASCADE`) | 书籍分章 |
| 07 共读 | `reading_enrollments` | `book_id → reading_books.id` (`CASCADE`)；`user_id → users.id` (`CASCADE`)；`author_id → authors.id` (`SET NULL`) | 报名与防剧透进度锁 |
| 07 共读 | `reading_essays` | `book_id → reading_books.id` (`CASCADE`)；`author_id → authors.id` (`RESTRICT`) | 长篇书评 |
| 08 客厅（6） | `salon_posts` | `user_id → users.id` (`RESTRICT`)；`author_id → authors.id` (`SET NULL`)；`source_work_id → works.id` (`SET NULL`) | **V6 新增 `channel` (`'notes' \| 'threads'`) 与 `referenced_work_ids_json`** |
| 08 客厅 | `salon_replies` | `post_id → salon_posts.id` (`CASCADE`)；`user_id → users.id` (`RESTRICT`)；`author_id → authors.id` (`SET NULL`) | 物理单层楼层回复 |
| 08 客厅 | `lore_universes` | 无外键 | **休眠保留（`D73`，V6.0 零读写入口）** |
| 08 客厅 | `lore_entries` | `universe_id → lore_universes.id` (`RESTRICT`)；`parent_id → lore_entries.id` (`RESTRICT`) | **休眠保留（`D73`，V6.0 零读写入口）** |
| 08 客厅 | `lore_revisions` | `entry_id → lore_entries.id` (`CASCADE`)；`editor_user_id → users.id` (`RESTRICT`) | **休眠保留（`D73`，V6.0 零读写入口）** |
| 08 客厅 | `work_lore_links` | `entry_id → lore_entries.id` (`CASCADE`)；`work_id → works.id` (`CASCADE`) | **休眠保留（`D73`，V6.0 零读写入口）** |
| 09 发现（1） | `bulletins` | `author_user_id → users.id` (`RESTRICT`) | **V6 新增可选 `detail_markdown` / `detail_html` 支撑手风琴展开** |

### R4 R2 三桶物理隔离、`upload_jobs` 幂等上传与短签名媒体鉴权（D46、D51、D53）

完整继承 V5.10.1 全部安全与高可靠机制：
1. **三桶物理分离**：`powlshaw-staging`（`15min` 预签名 `PUT` + 24h 生命周期自动清理）、`powlshaw-media`（不可变键 `<prefix>/<ownerId>/<randomUuid>.<ext>`，纯随机 UUIDv4/nanoid 杜绝盲审时间侧信道，只读 CORS 白名单供前端合订本与空房间明信片导出安全拉图）、`powlshaw-backups`（固定 `90 天` Bucket Lock 保留策略）。
2. **`upload_jobs` 两阶段异步状态机 + `330s` 租约与 Fencing Token**：
   - `/presign` 强锁精确 `ContentLength`（单图 `<= 15 MB`、文档/工作簿 `<= 20 MB`、共读 `.epub` 默认 `<= 25 MB`〔Vercel Pro + `maxDuration = 300` 可至 `50 MB`〕，严禁 `image/svg+xml`），`> 5 MB` 支持 R2 Multipart 分片直传与 3 次退避重试；
   - `/commit` 异步 `after()` 执行（返回 `202` + `GET /api/desk/uploads/[jobId]` 轮询），抢占条件 `WHERE id = ? AND (status = 'pending_upload' OR (status = 'processing' AND processing_started_at < now - 330s AND attempt_count < 3))`，递增 `attempt_count` 作 **Fencing Token** 嵌入阶段对象键并在终态短事务 CAS 校验 `attempt_count = :mine`；
   - 事务外校验魔数与 ZIP 膨胀比，所有上传图片经 `sharp`（并发上限 `2`）重编码强剥 EXIF，同步计算 Rec.709 平均亮度与边缘白底占比写入 `media_assets.is_bright`（D61）。
3. **统一 `media_assets` O(1) 鉴权与 `120s` 预签名 `307`**：
   - `/api/media/works/[workRef]/[file]`（不可变 `works.slug`）先查 `scope = 'draft_only'`（仅作者/`admin`），再查 `works.visibility`（`submitted_sealed` 严格执行参赛 `admin` 利益冲突锁）；
   - `/api/private/media/books/[bookId]/[file]` 查 `status <> 'taken_down'` 与 `07` 双分支防剧透 SQL + `media_assets.chapter_index` 章节级进度锁；
   - 所有非公开/草稿/共读私有媒体预签名 URL 强制注入 `response-cache-control=private, no-store`，超 7 天未绑定的 `'staged'` 孤儿对象由 `/api/internal/cleanup-expired` 按批回收。

### R5 会话、鉴权、双层防 DoS 限流与防御纵深（D27、D52、D55）

- 自研服务端会话（`ps_session` `HttpOnly; SameSite=Lax; Path=/` + 生产 `Secure`，SHA-256 哈希存库，`30 天`有效期 + `24 小时`续期节流，Node 原生 `scrypt` 密码哈希）；登录成功同步签发非 `HttpOnly` 存在标志 Cookie **`ps_logged_in=1`**（供顶栏 `个人ID▾` 与个人主页私密抽屉以 `useSyncExternalStore` 零匿名请求判定），登出/过期/封禁清除 `ps_session` 时必须同步 `Max-Age=0` 清除 `ps_logged_in`。
- 账号封禁（`suspended`）与退社软注销（`deactivated`）均在同事务内踢出全部 `sessions`、清空 `reset_token_hash` 与 RSS 令牌并驳回全部 `pending` 认领，严禁物理删除 `users`；仅发布 `<= 15 分钟`、零外部互动、未绑活动的非活动稿允许作者一次性自助误发撤回至 `draft`。
- **`auth_rate_limits` 双层防 DoS**：`user_ip:<username>:<ip_sha256>`（15min 5 次锁 15min）+ `ip:<ip_sha256>`（15min 20 次锁 15min），IP 仅取 Vercel 可信注入头 `x-vercel-forwarded-for` / `x-real-ip`；纯 `user:` 仅记告警不误锁真实管理员。
- **`action_rate_limits` 全站 UGC 限流**：覆盖提问箱、评论、评议（自由署名评议同样按后台 `session.user_id` 限流防刷）、附言、共读气泡/回应、讨论室（`NOTES`/`THREADS`）、作品保存、上传预签名、点格子、投票与举报。
- **防御纵深铁律**：`proxy.ts` 仅作入口分流与只读 `<Suspense>` 上下文透传，**所有 Server Actions 与写 Route Handlers 必须直调 `getSession()` 验库**，严禁仅凭 `x-ps-internal-user` 放行任何写操作。

### R6 `src/proxy.ts` 首字节门禁、真 HTTP `403` 与权威 `cacheTag` 注册表（D05、D22、D26、D70）

- **入口安全清洗与 Fail-Closed**：
  1. 无条件剥离公网传入的一切 `x-ps-internal-*` 请求头；`x-ps-internal-rewrite` 由 `INTERNAL_REWRITE_SECRET` 对 `<targetPath>:<unixSeconds>` 签发（5 秒防重放窗口），公网无有效签名直访 `/_forbidden` 一律返回 `404`；
  2. `config.matcher` 排除静态指纹资产；Turso 连接异常时对私有/受限路径严格 Fail-Closed 返回 HTTP `503` + `withPrivateNoStore()`；
  3. 携带过期/封禁 `ps_session` 时立即清除双 Cookie（`ps_session` & `ps_logged_in`）并降级按 `guest` 处理；
  4. **登录态 HTTP 边缘缓存与 `'use cache'` 解耦**：凡携带有效 `ps_session` 的响应一律注入 `Cache-Control: private, no-store, no-cache, must-revalidate, max-age=0`、`Pragma: no-cache`、`Vary: Cookie`，不影响服务端内部 `'use cache'` 公开数据复用；5 个白名单公开索引页及显式开启收录的公开作品/主页剥离 `X-Robots-Tag: noindex`。
- **V6 路由门禁与重定向**：
  - 静态旧路由 `308` 永久重定向（零 DB 查表）：`/archive` → `/search`、`/archive/print` → `/bindery/print`、`/events/:slug/reviews` → `/reviews/:slug`、`/lore` → `/lab`、`/lore/:path*` → `/lab`（`D73`）；
  - `/desk/:path*` 与 `/inbox/:path*`：未登录 `307` 跳 `/login?next=<encodedPath>`（正则 `^\/(?!\/|\\)` 校验，非法回退 `/home`）；角色不符首字节 `rewrite('/_forbidden', { status: 403 })`；
  - `/works/:slug`（含分章）、`/reading/:slug/:chapter+`：无状态单点权威查库，无权或 `taken_down` 首字节返真 `403`；
  - `/reviews*` 与 `/salon*`：静态壳 + 等高 `<Suspense>` 隔离，登录态注入 `private, no-store` 直出含 `members_only` 完整 SSR（零 CLS）。
- **全站权威 `cacheTag` 注册表（V6.0 更新）**：

| `cacheTag` 键名模式 | `cacheLife` 档位 | 作用域 | 典型失效触发源 |
| --- | --- | --- | --- |
| `'prologue'` | `'hours'` | `/` 门廊短句池数组（静态壳 SSR 直出 `pool[0]` + 首帧前同步内联脚本随机替换）与音频配置 | `prologue.epigraph_pool`、`prologue.audio_asset_key` 更新 |
| `'site-copy'`（及 `:prologue \| :chrome \| :pages`） | `'days'` | 全站双层可调文案词典（D67） | `/desk/admin` 保存 `site.copy_overrides` |
| `'home'` | `'minutes'` | `/home` 排印封面、关键词、近期新作、历年破晓、公告 | 作品发布/下架、揭面、主推活动或公告变更 |
| `'about'` | `'days'` | `/about` 关于破晓与《破晓旧制》 | `about.charter_md` 更新 |
| `'search-facets'` | `'minutes'` | `/search`（吸收原 `/archive` 筛选面与计数） | 作品发布/编辑/D22 下架、揭面翻牌 |
| `'wander'` | `'hours'` | `/wander` 纯文字白立方空房间抽取候选池 | 作品发布/D22 下架、揭面结算 |
| `'feed'` | `'minutes'` | 全站与分栏 RSS / Atom | 作品发布/D22 下架、公开书评发布 |
| `'events-index'` | `'hours'` | `/powlshaw` 与 `/events` 循环转轮目录 | 活动创建、状态切换 |
| `'reviews-index'` | `'minutes'` | `/reviews` 一级评议总览索引 | 新评议轮次开启/评议提交/软删 |
| `'reviews:' + eventId` | `'minutes'` | `/reviews/[eventSlug]` 单场评议星丝展卷与读本 | 评议提交/编辑/软删、附议、附言、关联作品下架 |
| `'salon'`（及 `'salon:notes'` / `'salon:threads'`） | `'minutes'` | `/salon` 门廊及 `NOTES` / `THREADS` 公开流 | 讨论帖发布/编辑/删除、关联作品 D22 下架 |
| `'lab'` | `'days'` | `/lab` 实验室静态总厅与 7 项企划编目文案 | `/desk/admin` 更新 `site.copy_overrides` 实验室文案 |
| `'legacy-redirects'` | `'days'` | 旧站 301 重定向缓存字典（仅 `not-found` 时查） | 历史迁移导入或管理员修改 `legacy_redirects` |
| `'work:' + slug` | `'hours'` | 单篇公开作品页正文与装帧 CSS | 作品编辑、分章更新、装帧变更、D22 下架 |
| `'author:' + slug` | `'hours'` | 个人主页公开面与作品聚合 | 笔名编辑、认领通过、马甲可见性切换、作品发布/下架/揭面 |
| `'event:' + slug` | `'minutes'` | 正赛届次页 / 活动单页连卷 | 活动配置、交稿、入围确认、揭面结算 |
| `'reading-index'` | `'minutes'` | 顶栏「共读」下拉与目录抽屉的当期共读/招募中书目动态导航（`v0.2.9`） | 共读书目创建、编辑、结营、下架、软删或恢复 |
| `'reading:' + slug` | `'hours'` | 共读总厅与书目公开主页及公开书评 | 书籍编辑、公开书评发布/删除、`taken_down` |

### R7 关系伴生表 + 保序 CJK Bigram 中文全文检索基础设施（D28、D55）

完整继承 V5.10.1 全部检索规格：
- 启动与 `/api/health` 强检 `Intl.Segmenter('zh-CN')` 完整 ICU 分词能力；
- `search_documents`（整型 `rowid` 对齐 `search_documents_fts`，含 `related_work_id` 与自然纯文本 `plain_excerpt_text`）收录 `work`、`work_chapter`、`review`、`essay`、`salon`、`book_chapter`（`lore` 依 `D73` 休眠不产出），**不索引他人共读气泡**（登录成员独立查询本人 `margin_bubbles`）；
- `buildSearchTokens(text)` 输出常规分词列（`*_seg_tokens`）与**保序不去重双字元列（`*_bigram_tokens`）**，跨句/标点处插入 `unicode61` 保留词元哨兵 **`_s_`** 防跨句拼出伪短语；中英/数汉混排按脚本边界拆解组合查询；单字查询转义 `%`/`_`/`\` 后走参数化标题/已揭面笔名索引查询；
- 未揭面作品仅索引 `stage_alias_code`；揭面事务置 `works.needs_search_reindex = 1`，提交后由 Next.js `after()` 分批回写 `search_documents_fts` 并由 `GET /api/internal/cron/events-tick` 兜底重试；
- D22 下架单条 SQL `UPDATE search_documents SET visibility_scope = 'members_only' WHERE (doc_type = 'work' AND entity_id = ?) OR related_work_id = ?` 级联收拢作品、分章、评议与讨论室摘句，免重分词；
- 权限层强制校验 `visibility_scope` 及 `07` 双分支防剧透 SQL（`book.status <> 'taken_down'` 且不短路已报名慢读成员）。

### R8 三层异地加密灾备、分权清理与恢复演练（D06、D25、D52）

完整继承 V5.10.1 全部灾备红线：
1. **Turso 原生 PITR**（`>= 10` 天窗口，目标 `RTO <= 4h`）；
2. **每日一致时点全密文灾备包 + 成都只读拉取**（北京时间 `03:00` GH Actions 仅持 `TURSO_READONLY_AUTH_TOKEN` 逻辑导出 50 表 + `cas/<hmac_sha256>.age` 增量全密文媒体 + `zstd` CLI + `age` 公钥加密写入 90 天 Bucket Lock `powlshaw-backups`；`04:00` 成都轻量节点持只读令牌单向 `rclone copy` 验校，故障推 `OPS_ALERT_WEBHOOK_URL`）；
3. **低频脱敏主权文化归档包**（`backup-sovereign.ts`，严格剥离密码哈希、`sessions`、隔离马甲 `claimed_by_user_id`、`reviews.reviewer_user_id`、`event_match_votes.voter_user_id` 与私密抽屉）；
4. **读写分离分权清理**：`POST /api/internal/cleanup-expired` 独立验核 R2 当日备份对象真实存在与校验和后更新 `backup.last_verified_at`，再按 `LIMIT 500` 分批清理过期会话、限流、通知（已读 `> 180d`、单用户 `> 1000` 条、未读 `> 365d`）与超 7 天 `'staged'` 孤儿媒体；
5. **空库空桶恢复演练硬判据**：P1 与 P7 实测 `restore-verify.ts` 解密还原后，`PRAGMA foreign_key_check` 零违例、50 表计数与全部媒体 SHA-256 100% 对齐。

---

## 5. 数据表定义（平台 8 张表对象）

### 5.1 `site_settings`（全站权威配置注册表，V6 更新）

字段：`key TEXT PK`、`value_json TEXT NOT NULL`、`updated_by_id TEXT NULLABLE FK → users.id ON DELETE SET NULL`、`updated_at TEXT NOT NULL`。

| 键名 (`key`) | JSON 值结构 | 默认值 | 归属与用途 |
| --- | --- | --- | --- |
| `home.featured_event_id` | `string \| null` | `null` | `09` 首页排印封面指定主推活动 ID |
| `cache.pending_tags` | `string[]` | `[]` | `01` D22 下架待补偿刷新的 `cacheTag` 队列 |
| `clock.excluded_work_ids` | `string[]` | `[]` | `09` / `01` 首页文学时钟剔除的作品 ID |
| `about.charter_md` | `string` | 预置《破晓旧制》 | `09` `/about` 可编辑正文 |
| `backup.last_verified_at` | `string \| null` | `null` | `01` 清理门闩时间戳 |
| `migration.frozen_phases` | `Array<"works" \| "reviews">` | `[]` | `10` 已冻结迁移阶段防覆盖锁（`D73` 取消 `"events"` 阶段） |
| `prologue.epigraph_pool` | `string[]` | 预置 12 句 `「哦，对了，」` 短句池 | `09` 门廊 `/` 随机短句库 |
| `prologue.audio_asset_key` | `string \| null` | 默认《白鸟过河滩》资源键 | **V6 新增**：`09` 门廊角落隐藏音轨资源键 |
| `site.copy_overrides` | `Record<string, string>` | `{}` | `01`/`09` 全站文案运行时热覆写（白名单校验） |

### 5.2–5.7 其余 7 张平台底座表

`legacy_redirects`、`auth_rate_limits`、`upload_jobs`（含 `declared_bytes`、`processing_started_at`、`attempt_count` Fencing Token、`progress_json`、`staged_media_keys_json`）、`search_documents` + `search_documents_fts`（双列保序 Bigram + `_s_` 哨兵 + `related_work_id` + `plain_excerpt_text`）、`media_assets`（含 `file_name` 纯随机 UUIDv4/nanoid、`scope`、`chapter_index`、`is_bright`、`status`）与 `action_rate_limits` 字段定义、索引与约束 **100% 沿用 V5.10.1 终审结构**（外键策略见 §4 R3 全库 50 表矩阵）。

---

## 6. 验收标准

- [ ] P1 真实 Preview 环境跑通五闭环（外键/FTS5/短事务、三桶直传与 ZIP 炸弹拦截、热缓存 D22 0 秒撤权、海外 `age+zstd` 产包 + 成都只读拉取验校、空库空桶完整恢复演练）并实测锁定 `hkg1`/`sin1` 同区。
- [ ] 全站响应头校验通过：CSP `media-src` 正确放行门廊音轨且阻断非白名单域；`X-Content-Type-Options: nosniff`、`frame-ancestors 'none'` 全路由覆盖。
- [ ] 旧路由 `308`（`/archive` → `/search`、`/archive/print` → `/bindery/print`、`/events/:slug/reviews` → `/reviews/:slug`、`/lore*` → `/lab`）全部准确跳转；`/powlshaw` 与 `/wander` 原路径直达。
- [ ] Playwright 验证无权访问私有作品、`submitted_sealed`（含参赛 `admin`）与共读章节均由 `proxy.ts` 首字节返真 HTTP `403` + `withPrivateNoStore()`；公网直访 `/_forbidden` 返 `404`；有效 `ps_session` 访问公开页附 `private, no-store` + `Vary: Cookie`；D05 仅 5 个白名单索引页与显式开启收录的作品/主页输出 `index`。
- [ ] 全站 `reviews.reviewer_user_id` 与 `users` 敏感字段（含休眠表敏感列）在所有公开 DTO、编务 `.xlsx` 与主权文化归档中零泄露。
- [ ] `restore-verify.ts` 还原 50 张表后 `PRAGMA foreign_key_check` 零违例、全部正式媒体 SHA-256 100% 一致。
