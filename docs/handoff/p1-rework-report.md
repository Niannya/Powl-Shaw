# P1 返修完成报告（交 Sol 复审）

- 日期：2026-12-03
- 工作树：`E:\Tzimtzum\powlshaw-core`
- 分支：`feat/core`（未提交，等待复审后再决定是否封板）
- 锁定测试基线：`64c19697c38a450c1b54ad71fdb661c96893731f`
- 返修来源：[`docs/handoff/sol-rework-ticket.md`](./sol-rework-ticket.md)

## 0. 结论

返修单的 6 个阻塞项全部关闭，冻结测试与夹具零差异：

- `pnpm verify`：exit 0，21 个测试文件 / 350 个用例全部通过；`db:fk-check` 输出 50 张表、FTS5 可用、0 条 FK 违例、integrity ok。
- `pnpm build`：exit 0，Next.js 16.4.6 Turbopack + Cache Components，11 个 API 路由全部编译。
- 冻结差异：`git diff --exit-code 64c19697c38a450c1b54ad71fdb661c96893731f -- tests/sol-redteam tests/fixtures/sol-redteam-p1.json` 为空。
- 当前工作树：38 个已跟踪文件修改，13 个新增未跟踪文件（含本报告）；未创建 commit，未推送。

本报告只声明已经实际执行并观察到的结果。涉及真实 Cloudflare R2、成都冷备节点和外部 `age` 二进制的部分，仍以“未在云端实跑”标注，详见第 8 节。

## 1. 生产构建失败（已关闭）

**根因**

- 11 个 Route Handler 仍声明 `export const dynamic = "force-dynamic"` / `export const runtime = "nodejs"`，与 Next 16 Cache Components 的段配置规则不兼容。
- `packages/db/src/index.ts`、`client.ts`、`fts.ts` 及 8 个 schema 文件使用 `.js` 后缀导入 TS 源文件，Turbopack 无法解析。
- FTS 表重建迁移需要和 ledger 记录原子提交，否则失败重跑会在“表已重建、迁移未登记”之间不一致。

**改动**

- 11 个路由移除不兼容的段配置，Node 运行时保持默认；路由仍全部为动态请求路径：
  - 上传：[`presign`](../../apps/web/src/app/api/desk/uploads/presign/route.ts)、[`commit`](../../apps/web/src/app/api/desk/uploads/commit/route.ts)、[`[jobId]`](../../apps/web/src/app/api/desk/uploads/[jobId]/route.ts)
  - 健康与运维：[`health`](../../apps/web/src/app/api/health/route.ts)、[`cleanup-expired`](../../apps/web/src/app/api/internal/cleanup-expired/route.ts)、[`local-r2`](../../apps/web/src/app/api/internal/local-r2/[bucket]/[...key]/route.ts)、[`revalidate`](../../apps/web/src/app/api/internal/revalidate/route.ts)
  - 媒体：[`lore`](../../apps/web/src/app/api/media/lore/[universeId]/[file]/route.ts)、[`works`](../../apps/web/src/app/api/media/works/[workRef]/[file]/route.ts)、[`books`](../../apps/web/src/app/api/private/media/books/[bookId]/[file]/route.ts)、[`drawer`](../../apps/web/src/app/api/private/media/drawer/[userId]/[file]/route.ts)
- DB 入口改为无扩展名 TS 解析：[`packages/db/src/index.ts`](../../packages/db/src/index.ts)、[`client.ts`](../../packages/db/src/client.ts)、[`fts.ts`](../../packages/db/src/fts.ts) 及 schema 导入链；Node CLI 的 `ts-run.mjs` 解析保留。
- 迁移目录改为 `dirname(fileURLToPath(import.meta.url)) + "migrations"`，避免 Turbopack 静态追踪迁移目录：[`packages/db/src/migrate.ts:7-9`](../../packages/db/src/migrate.ts#L7-L9)。
- 迁移 runner 识别 `-- powlshaw:atomic` 头部，将表重建语句与 ledger 写入放进同一个 `client.batch([...], "write")`：[`packages/db/src/migrate.ts:44-63`](../../packages/db/src/migrate.ts#L44-L63)。
- 未修改 `package.json`、`pnpm-lock.yaml`、`next.config.ts` 或冻结配置。

**验证**

- `pnpm build`：exit 0。Turbopack 编译 1262ms，TypeScript 4.4s；`next build && node scripts/phase0-csp.mjs` 完成。
- 用生产构建做 HTTP 冒烟（`INTERNAL_REWRITE_SECRET` 显式注入，否则生产缺 secret 按设计返回 503）：
  - `GET /api/health` → `200`，`{"status":"ok","checks":{"database":"ok","foreignKeys":"ok","segmenter":"ok"}}`
  - `GET /api/media/works/does-not-exist/file.png` → `404`，`{"error":"not_found"}`，带 `x-ps-gate: 1`
- CLI 由第 5 节日志备份/恢复演练覆盖。

**残留**

- 构建仍打印 3 条既有的 Turbopack “dynamic filesystem access” 警告（`apps/web/src/server/storage/local-storage.ts` 两处、`packages/db/src/migrate.ts` 一处），不阻塞构建；本次未扩大范围处理。

## 2. P0 上传资源级授权 + staging 租约（已关闭）

**改动**

- 新增按 purpose 的服务端授权矩阵：[`apps/web/src/server/uploads/authorize.ts:35-93`](../../apps/web/src/server/uploads/authorize.ts#L35-L93)。
  - `work_docx` / `work_pdf` / `work_media`：目标 `works` 行必须存在；admin 放行，否则必须是已认领作者（`work_authors JOIN authors.claimed_by_user_id`）。
  - `lore_media`：目标词条必须存在；admin / curator 放行，否则仅 `edit_policy = 'all_members'` 放行。
  - `reading_book`：目标书必须存在；admin 放行，否则仅 `uploaded_by_id` 本人放行。
  - `reviews_xlsx`：目标 event 必须存在；admin / curator 或该 event 的 judge 放行。
  - 不存在目标与无权限严格区分：`target_not_found` / `forbidden` / `target_required`。
- presign 与 commit 都调用同一授权函数；错误映射 400 / 404 / 403：
  [`presign/route.ts:29-41`](../../apps/web/src/app/api/desk/uploads/presign/route.ts#L29-L41)、
  [`commit/route.ts:29-48`](../../apps/web/src/app/api/desk/uploads/commit/route.ts#L29-L48)。
- 租约声明改为单条条件 UPDATE + `RETURNING attempt_count`：[`uploads/lease.ts:19-67`](../../apps/web/src/server/uploads/lease.ts#L19-L67)。
  - 获得租约必须满足 `attempt_count < MAX_UPLOAD_ATTEMPTS`。
  - 过期租约若已耗尽次数，则将该行 CAS 为 `failed / attempts_exhausted`，返回终态而不是 `lease_active`。
  - attempt token 来自 claim 语句本身，不再二次查询可能已被其他 worker 改写的行。
- 失败清理只允许赢得终态 CAS 的 worker 删除 staging：[`uploads/pipeline.ts:173-185`](../../apps/web/src/server/uploads/pipeline.ts#L173-L185)。被 fence 掉的 worker 不再删除新 worker 的输入对象。

**验证**

- 独立授权矩阵与 staging 接管测试：[`tests/p1-upload-auth.test.ts`](../../tests/p1-upload-auth.test.ts)，8 个用例全过。
  - 所有 purpose 缺 target 返回 `target_required`；缺失行与越权分别覆盖。
  - work 作者、lore `edit_policy` / curator、reading_book 上传者、event judge 四条授权链。
  - 被 fence 的失败 worker 不清理新 worker 的 staging / media。
- 既有上传测试：[`tests/flash-p1-upload.test.ts`](../../tests/flash-p1-upload.test.ts) 通过。

## 3. 私有字节缓存策略（已关闭）

**改动**

- R2 presign GET 对 `media` 桶固定签入 `ResponseCacheControl = PRIVATE_MEDIA_CACHE_CONTROL`；调用方不能 weaken；`range` 作为可签名 header 一并签入：
  [`r2-storage.ts:145-163`](../../apps/web/src/server/storage/r2-storage.ts#L145-L163)。
- 本地 R2 兼容端校验 `response-cache-control` 与 `range` 的签名覆盖，并按 range 返回 `206` + `Content-Range`，最终字节响应仍带 `private, no-store`：
  [`local-r2/[...key]/route.ts:113-168`](../../apps/web/src/app/api/internal/local-r2/[bucket]/[...key]/route.ts#L113-L168)。
- 307 不再承担唯一缓存语义；最终 GET 字节响应本身带策略。

**验证**

- [`tests/p1-media-cache.test.ts`](../../tests/p1-media-cache.test.ts)，8 个用例全过：
  - media GET 签入 `response-cache-control=private, no-store`；
  - range 覆盖后策略不丢失；
  - 调用方传入更弱策略会被拒绝/覆盖；
  - 本地兼容端 200 / 206 / 416，range 头和 `Content-Range` 正确；
  - 307 跳转后的最终字节仍带签名策略；
  - 篡改 `response-cache-control` 返回 403。
- 既有 [`tests/flash-p1-media-routes.test.ts`](../../tests/flash-p1-media-routes.test.ts) 通过。

**残留**

- 测试使用隔离的本地 R2 兼容端，没有对真实 Cloudflare R2 执行签名请求；签名参数构造与最终响应契约已覆盖，真实桶的 HTTP 行为仍建议在部署前做一次只读 smoke。

## 4. 单字 / 纯符号 LIKE 检索（已关闭）

**改动**

- 新增带 ACL 的字面量查询层：[`apps/web/src/lib/server/search-literal.ts`](../../apps/web/src/lib/server/search-literal.ts)。
  - `normalizeLiteralQuery`：NFKC + trim。
  - `isShortLiteralQuery`：恰好 1 个 code point，或不含任何 `\p{L}` / `\p{N}` 的纯符号查询。
  - `escapeLikePattern`：转义 `\\`、`%`、`_`，SQL 使用 `LIKE ? ESCAPE '\\'`；用户文本全部走绑定参数。
  - work / author / lore 三条语句：work 过滤 `visibility`；author 强制 `work_authors.is_revealed = 1` 且其作品可见；lore 按 `lore.mode` 与 staff 角色过滤。
  - 返回顺序：完全相等 → 前缀 → 包含，再按发布时间 / 名称 / id 稳定排序。
- FTS DDL helper 同步 tokenizer：`tokenize = 'unicode61 tokenchars ''_'''`，保证 `_s_` 哨兵不会被 unicode61 吞掉：[`packages/db/src/fts.ts:10-19`](../../packages/db/src/fts.ts#L10-L19)。
- 新增 0002 原子迁移：[`packages/db/src/migrations/0002_preserve_fts_sentence_token.sql`](../../packages/db/src/migrations/0002_preserve_fts_sentence_token.sql)。迁移重建 FTS 表并回填全部行，由第 1 节的原子 runner 保证“重建 + ledger”同批提交。

**验证**

- [`tests/p1-search-literal.test.ts`](../../tests/p1-search-literal.test.ts)，8 个用例全过，全部对真实 libSQL 内存库执行：
  - 单字中文命中作品标题；
  - `%` / `_` 按普通字符匹配，不被当通配符；
  - 未发布作品对游客隐藏，`members_only` 对登录成员可见；
  - author 仅返回 `is_revealed = 1` 的作品作者；
  - lore 按 `lore.mode` 与 staff 角色过滤；
  - 绑定参数断言：用户文本不进入 SQL 字符串。
- 既有 [`tests/flash-p1-search-segmenter.test.ts`](../../tests/flash-p1-search-segmenter.test.ts) 与 [`tests/flash-p1-schema.test.ts`](../../tests/flash-p1-schema.test.ts) 通过；后者覆盖 0002 迁移与 `_s_` 保留。

**需要 Sol 判断的边界**

- P1 当前没有 `/api/search` Route Handler，本次交付的是查询层函数与真实 SQL/ACL 测试，没有新增搜索 HTTP 路由；后续主检索接入时应直接复用 `buildLiteralSearchStatements` / `executeLiteralSearch`，不要复制 ACL 条件。

## 5. 加密灾备与恢复完整性（已关闭）

**改动**

- 备份工件完全在 Node 内生成，不依赖外部 `tar` / `zstd` / `age` CLI：
  - 纯 TS tar 打包/解包，含路径逃逸防护：[`backup/archive.ts:76-136`](../../apps/web/src/server/backup/archive.ts#L76-L136)。
  - Node 24 `zlib.zstdCompressSync` / `zstdDecompressSync`，level 19：[`archive.ts:143-159`](../../apps/web/src/server/backup/archive.ts#L143-L159)。
  - 纯 Node age v1（X25519 + ChaCha20-Poly1305 + HKDF）加解密：[`backup/crypto.ts`](../../apps/web/src/server/backup/crypto.ts)。
- 每日 CLI：
  - `writeDisasterBundle` 在单个读事务中导出数据库，写 `database.json` + SHA-256；收集 DB 引用的媒体到 bundle：[`bundle.ts:221-269`](../../apps/web/src/server/backup/bundle.ts#L221-L269)。
  - `materializeCasPool` 对每个唯一 `casKey` 只加密一次，校验明文大小 + SHA-256，拒绝 HMAC 键碰撞，写 `cas/<64hex>.age`：[`bundle.ts:282-316`](../../apps/web/src/server/backup/bundle.ts#L282-L316)。
  - `writeEncryptedArtifact` 生成 `disaster-YYYYMMDD.tar.zst.age` 并写 manifest：[`archive.ts:143-159`](../../apps/web/src/server/backup/archive.ts#L143-L159)、[`backup-disaster.ts`](../../apps/web/scripts/backup-disaster.ts)。
- 恢复 CLI/函数：
  - 由 `--artifact` 解密解包，由 `--cas-dir` 解密 CAS 媒体；恢复前校验 manifest 格式、数据库字节数和 SHA-256，导入后 50 表计数、FK、FTS MATCH：[`restore-verify.ts`](../../apps/web/scripts/restore-verify.ts)、[`bundle.ts:330-490`](../../apps/web/src/server/backup/bundle.ts#L330-L490)。
  - 媒体按 `media_assets` 引用逐项校验大小 + SHA-256；目标路径有 containment guard：[`resolveRestoreMediaTarget`](../../apps/web/src/server/backup/bundle.ts#L89-L97)。
- 清理门闩：
  - manifest 必须存在，artifact 必须被 manifest 记录且存在。
  - 无论大小，artifact 都通过 `hashObject` 流式哈希（无 `hashObject` 的 provider 回退到 `getObject`），校验字节数与 SHA-256；同时计算并返回 `manifestSha256` 作为证据：[`bundle.ts:497-656`](../../apps/web/src/server/backup/bundle.ts#L497-L656)。
  - 删除 5 MiB 哈希上限；6 MiB artifact 回归用例覆盖。
  - CAS 与媒体路径拒绝 `../`、嵌套 `cas/nested/...`、错误前缀，返回 `unsafe`：[`bundle.ts:78-97`](../../apps/web/src/server/backup/bundle.ts#L78-L97)。
- 部署链路：
  - 工作流在每日 03:00（Asia/Shanghai）产包后，将 `manifest-YYYYMMDD.json`、`disaster-YYYYMMDD.tar.zst.age` 和增量 `cas/*.age` 上传到备份桶：[`.github/workflows/disaster-backup.yml:51-72`](../../.github/workflows/disaster-backup.yml#L51-L72)。
  - 成都冷备脚本同步当日 manifest/artifact + 共享 CAS，按 manifest 的 `casKey` 校验每个对象存在且非零，并写 `verified.json`：[`deploy/chengdu-cold-backup/pull.sh:15-59`](../../deploy/chengdu-cold-backup/pull.sh#L15-L59)；运维文档同步更新：[`README.md`](../../deploy/chengdu-cold-backup/README.md)。

**验证**

- [`tests/p1-backup-encrypted.test.ts`](../../tests/p1-backup-encrypted.test.ts)，6 个用例全过：
  - age v1 各种 chunk 边界 roundtrip；
  - 错误 identity / 篡改 payload / 篡改 header MAC 均 fail closed；
  - tar + zstd 嵌套文件 roundtrip；
  - CLI 端到端演练：播种 1 个 work、1 个 active media、1 条 FTS 行 → `backup-disaster.ts` 产出 50 表 / 1 media / 1 CAS 对象 → 删除 bundle 明文媒体 → `restore-verify.ts --artifact ... --cas-dir ...` 恢复 → 断言 50 表、0 FK、mediaVerified 1、正文、media SHA-256、FTS 命中 1；最后篡改 artifact，恢复必须非零退出。
- [`tests/flash-p1-backup.test.ts`](../../tests/flash-p1-backup.test.ts)，8 个用例全过：
  - 明文媒体目录删除后仍可从加密 CAS 恢复；
  - manifest 路径 / CAS key 穿越被拒绝；
  - 6 MiB artifact 被完整哈希，`artifactSha256` 与 `manifestSha256` 正确；
  - artifact 缺失、大小不符、校验和不符都拒绝清理；
  - 成功清理只删除过期行和 staged 媒体。
- `bash -n deploy/chengdu-cold-backup/pull.sh` 通过。

**残留**

- manifest 仍未做非对称签名；当前 `manifestSha256` 是“我读到的 manifest 的摘要”，不是来源认证。它能证明桶内 manifest 未被替换而不自知，但不能替代签名。这是已知非阻塞残留，建议 P7 前补。
- 没有在真实 R2 桶或成都节点上执行；工作流与 `pull.sh` 只做了静态/语法检查。真实 `rclone` 凭据、Bucket Lock 与 systemd timer 需要在部署环境验收。
- 自实现 age v1 已通过本实现自己的 roundtrip / tamper 测试，但没有与官方 `age` CLI 做交叉兼容测试；如果 Sol 要求“外部 age 工具可解密”，需要再加一组 interop fixture。

## 6. Windows 校验清理（已关闭）

**改动**

- `db-fk-check` 现在统一登记所有 libSQL client，检查结束或异常路径都先关闭再删临时目录：[`packages/db/src/scripts/db-fk-check.ts:87-155`](../../packages/db/src/scripts/db-fk-check.ts#L87-L155)。
- 删除临时目录前请求一次 V8 GC，让 libSQL 的 native 句柄 finalizer 尽快释放；随后对 `EBUSY` / `EPERM` / `ENOTEMPTY` 做有上限退避重试：[`db-fk-check.ts:158-210`](../../packages/db/src/scripts/db-fk-check.ts#L158-L210)。
- 清理失败不再被 `console.warn` 吞掉：单独发生清理失败会让命令失败；约束检查失败仍是主错误。
- 未屏蔽任何 FK / integrity 断言。

**验证**

- [`tests/p1-db-fk-check.test.ts`](../../tests/p1-db-fk-check.test.ts)，4 个用例全过：
  - 默认运行迁移、50 表、FTS5、0 FK、删除 temp dir，且 stderr 为空；
  - 不带 `--print-temp-dir` 时 stdout 与旧输出逐字一致；
  - `--keep` 保留数据库；
  - 人工注入 FK 违例时非零退出并报告违例。
- `pnpm verify` 中的 `db:fk-check` 输出：`50 tables, FTS5 ok, 0 FK violation(s), integrity ok`，无清理警告。

## 7. 验收命令与结果

| 命令 | 结果 |
| --- | --- |
| `pnpm verify` | exit 0；21 files / 350 tests；db:fk-check 50 tables / FTS5 ok / 0 FK / integrity ok |
| `pnpm build` | exit 0；Next.js 16.4.6 Turbopack；11 API routes + 静态路由 |
| `git diff --exit-code 64c1969... -- tests/sol-redteam tests/fixtures/sol-redteam-p1.json` | exit 0，无输出 |
| `bash -n deploy/chengdu-cold-backup/pull.sh` | exit 0 |
| HTTP smoke：`/api/health` | 200，database / foreignKeys / segmenter 均 ok |
| HTTP smoke：`/api/media/works/does-not-exist/file.png` | 404，`x-ps-gate: 1`，证明生产构建下媒体路由可达 |

全量测试文件中与本返修直接相关的新增/修改文件：

- [`tests/p1-upload-auth.test.ts`](../../tests/p1-upload-auth.test.ts)：8
- [`tests/p1-media-cache.test.ts`](../../tests/p1-media-cache.test.ts)：8
- [`tests/p1-search-literal.test.ts`](../../tests/p1-search-literal.test.ts)：8
- [`tests/p1-backup-encrypted.test.ts`](../../tests/p1-backup-encrypted.test.ts)：6
- [`tests/p1-db-fk-check.test.ts`](../../tests/p1-db-fk-check.test.ts)：4
- [`tests/flash-p1-backup.test.ts`](../../tests/flash-p1-backup.test.ts)：8（含 3 个 CAS / traversal / large artifact 回归）
- [`tests/flash-p1-upload.test.ts`](../../tests/flash-p1-upload.test.ts)、[`tests/flash-p1-schema.test.ts`](../../tests/flash-p1-schema.test.ts)、[`tests/flash-p1-search-segmenter.test.ts`](../../tests/flash-p1-search-segmenter.test.ts)、[`tests/flash-p1-media-routes.test.ts`](../../tests/flash-p1-media-routes.test.ts)：通过

## 8. 请 Sol 重点复核的残留

以下均不阻塞本次 6 项关闭，但会影响封板判断：

1. **manifest 未签名**：`manifestSha256` 只是桶内摘要证据，不提供来源认证；若攻击者能同时替换 manifest 和 artifact，清理门闩无法识别。
2. **自实现 age v1 的互操作性**：本实现只用自己的加解密器做了 roundtrip / tamper；没有用官方 `age` CLI 解密生产工件。若规格要求“标准 age 工具可恢复”，需要加 interop 测试或改用官方实现。
3. **真实云环境未跑**：R2 签名、Bucket Lock、成都 `rclone`、systemd timer 都只做了本地契约测试 / 语法检查；没有真实凭据下的端到端执行。
4. **P1 无搜索 HTTP 路由**：单字 LIKE 以查询层函数交付，真实 SQL 与 ACL 已有测试；若 Sol 认为必须在某个路由上可达，需要明确该路由的归属阶段。
5. **构建警告**：3 条 Turbopack dynamic filesystem tracing 警告仍在，构建成功但会让 tracing 范围偏大；建议后续收敛 `process.cwd()` 读取路径。
6. **Windows GC 释放**：`db-fk-check` 为避免 libSQL native 句柄锁目录，运行时会请求一次 V8 GC 并退避重试；测试已覆盖，但这是针对 Windows/libSQL 的 workaround，不是通用清理方案。

## 9. 变更清单

已跟踪修改 38 个文件，新增未跟踪 13 个文件（含本报告）。核心新增/修改路径：

- 上传与授权：`apps/web/src/server/uploads/{authorize,lease,pipeline}.ts`、`apps/web/src/app/api/desk/uploads/**`
- 存储与媒体：`apps/web/src/server/storage/{r2-storage,local-storage,types}.ts`、`apps/web/src/app/api/internal/local-r2/**`、`apps/web/src/app/api/media/**`、`apps/web/src/app/api/private/media/**`
- 检索：`apps/web/src/lib/server/search-literal.ts`、`packages/db/src/fts.ts`、`packages/db/src/migrations/0002_preserve_fts_sentence_token.sql`
- 灾备：`apps/web/src/server/backup/{bundle,archive,crypto}.ts`、`apps/web/scripts/{backup-disaster,restore-verify}.ts`
- DB / 构建：`packages/db/src/{index,client,migrate}.ts`、`packages/db/src/schema/*.ts`、`packages/db/src/scripts/db-fk-check.ts`
- 部署：`.github/workflows/disaster-backup.yml`、`deploy/chengdu-cold-backup/{pull.sh,README.md}`
- 测试：`tests/p1-*.test.ts`、`tests/flash-p1-*.test.ts`

未提交是刻意保留的操作状态：等 Sol 复审通过后再统一 commit / 封板，避免返修过程中产生不可回滚的中间提交。
