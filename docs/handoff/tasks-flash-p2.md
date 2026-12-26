# P2 微任务详单（ds4.1flash · V6.0 · 03 身份鉴权 + 04 作品工作台）

> 依据：`docs/handoff/DS41FLASH-EXECUTION-SPEC.md` §0/§2/§3、【P2】详单；
> `docs/superpowers/specs/v6/03-identity-authors.md`、`04-works-studio.md`；
> 冻结契约：`packages/contracts/**`（只读）。每个任务完成即跑目标测试 + `pnpm typecheck`。

## 基础设施

- [x] T2.0 `server/http` 私密响应助手（复用 `applyPrivateNoStore`）、`tests/helpers/p2-db.ts` 内存库夹具。
- [x] T2.1 `server/auth/password.ts`：Node 原生 scrypt（`scrypt$N$r$p$salt$hash`，参数上界防 DoS、常量时间比较）。
- [x] T2.2 `server/auth/tokens.ts`：URL-safe 令牌、12 位一次性口令（15 分钟）、SHA-256 摘要、IP 摘要。
- [x] T2.3 `server/auth/rate-limit.ts`：`auth_rate_limits` 双层（user_ip 5/15min 锁 15min；ip 20/15min 锁 15min）+ `action_rate_limits` 通用原子限流。
- [x] T2.4 `server/auth/session-store.ts`：30 天会话、24h 续期节流、建/吊销/全吊销、双 Cookie 签发与 `Max-Age=0` 双清。

## 03 身份鉴权

- [x] T2.5 `server/auth/identity.ts` + `server/auth/claims.ts`：邀请码原子核销注册、登录、改密、15m 重置口令、封禁/退社软注销一事务、历史笔名认领核准。
- [x] T2.6 `server/auth/author-profile.ts`：个人主页无状态聚合（严滤 `reviews.judge_id IS NOT NULL`、未揭面作品、`answered_public`、`is_public` 点格子）；13 平面关联只走 `public_grouped`。
- [x] T2.7 路由：`/api/auth/{register,login,logout,reset-password,change-password}`、`/api/private/author-ownership/[slug]`、`/api/desk/claims`、`/api/admin/claims/[id]`、`/api/admin/invites`、`/api/admin/users/[id]/status`。
- [x] T2.8 `tests/flash-p2-auth.test.ts` + `tests/flash-p2-authors.test.ts`：并发邀请码、双层限流、封禁双清 Cookie/软注销、重置口令 15m、自由署名不挂主页、13 平面隔离、认领核准原子性。

## 04 作品工作台

- [x] T2.9 `lib/server/workskin-sandbox.ts`：PostCSS `ws-` 双向重写、作用域、at-rule/属性/值沙盒、keyframes 前缀 + reduced-motion 冻结。
- [x] T2.10 `lib/server/html-sanitizer.ts` + `docx-importer.ts`：作品/评论 HTML 消毒（禁内联 style、白名单 data-*、heimu 派生）、mammoth `.docx` 幂等导入。
- [x] T2.11 `server/works/drafts.ts` + `publish.ts`：`work_drafts` 乐观锁、发布/合并 `version` CAS（409）、slug 首次发布后锁死、修订 30 条保留、motif_tag/typography.shareCustomCssSource。
- [x] T2.12 `server/works/withdraw.ts` + `takedown.ts`：15 分钟自助撤稿、零外部互动/未绑活动校验；D22 六步原子下架 + cacheTag 收拢。
- [x] T2.13 `server/works/reading.ts` + `backlinks.ts` + `adjacent.ts` + `preview.ts` + `viewer-state.ts`：阅读视图（多章取当前章正文）、四向回链（guest 严滤 `members_only`）、`SHA256(event_id+work_id)` 盲审邻篇、单层预览脱敏、`toPublicCustomCssSource` 门禁、私有 viewer state。
- [x] T2.14 `server/works/marks.ts` + `comments.ts`：`work_marks` upsert/公开摘要、单层评论、显式 `(作者)` 徽标、软删占位。
- [x] T2.15 路由：`GET /api/works/[slug]/preview`、`/api/private/work-state/[slug]`、`/api/works/[slug]/{marks,comments}`、`/api/desk/works/[id]/{draft,publish,withdraw}`、`/api/admin/works/[slug]/take-down`。
- [x] T2.16 `apps/web/scripts/seed-local.ts`：本地幂等种子（管理员、邀请码、笔名、公开/成员作品、分章、评议、讨论室、点格子、评论）。
- [x] T2.17 `tests/flash-p2-workskin.test.ts`（206 向量 + 16 docx）+ `tests/flash-p2-works-write.test.ts` + `tests/flash-p2-works-read.test.ts` + `tests/flash-p2-works-marks.test.ts`：沙盒绕过、并发 409、15m 撤稿、D22 级联、四向防泄露、预览脱敏、哈希乱序、marks/comments、private work-state。

## 收尾

- [x] T2.18 `pnpm verify` 与 `pnpm build` 双绿；十二铁律二轮自检；提交并覆写 `docs/handoff/relay-flash-to-sol.md`（不触碰 `state-core.md`）。
