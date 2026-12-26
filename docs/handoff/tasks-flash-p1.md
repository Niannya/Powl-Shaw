# Flash P1 Tasks — 50 表底座 / FTS5 / 首字节门禁 / 双模三桶 / 三层灾备

> Owner: ds4.1flash · Branch: feat/core · 状态机: 每任务先测后写，绿一组再推进。
> 状态: **P1 + V6 增量全部完成** · `pnpm verify` EXIT 0 · vitest 339 passed / 22 files · db:fk-check 4 migrations / 50 表 / 0 违规 · `pnpm build` EXIT 0。
> 单一真源: `docs/handoff/DS41FLASH-EXECUTION-SPEC.md` §3【P1】、`docs/superpowers/specs/v5/00–09`。

- [x] **T-1.1 50 表 Drizzle Schema + 连接工厂 + FK 检查 + 本地种子**
  - Owned: `packages/db/**`, `packages/db/src/scripts/db-fk-check.ts`, `apps/web/scripts/seed-local.ts`
  - Verify: `pnpm vitest run tests/flash-p1-schema.test.ts` → `pnpm typecheck`
- [x] **T-1.2 双列保序 FTS5 分词器 + `/api/health`**
  - Owned: `apps/web/src/lib/server/search-segmenter.ts`, `packages/db/src/fts.ts`, `apps/web/src/server/health.ts`, `apps/web/src/app/api/health/route.ts`
  - Verify: `pnpm vitest run tests/flash-p1-search-segmenter.test.ts tests/flash-p1-health.test.ts` → `pnpm typecheck`
- [x] **T-1.3 双模三桶存储 + upload_jobs 租约/Fencing + 4 条验权媒体路由**
  - Owned: `apps/web/src/server/storage/**`, `apps/web/src/server/uploads/**`, `apps/web/src/app/api/desk/uploads/**`, `apps/web/src/app/api/media/**`, `apps/web/src/app/api/private/media/**`, `apps/web/src/app/api/internal/local-r2/**`
  - Verify: `pnpm vitest run tests/flash-p1-upload.test.ts tests/flash-p1-media-routes.test.ts` → `pnpm typecheck`
- [x] **T-1.4 `src/proxy.ts` 首字节门禁 + HMAC + revalidate 补偿**
  - Owned: `apps/web/src/proxy.ts`, `apps/web/src/server/proxy/**`, `apps/web/src/server/auth/session.ts`, `apps/web/src/server/cache/pending-tags.ts`, `apps/web/src/app/api/internal/revalidate/route.ts`
  - Verify: `pnpm vitest run tests/flash-p1-proxy.test.ts` → `pnpm typecheck`
- [x] **T-1.5 三层灾备 + 分权清理 + 冷备/CI**
  - Owned: `apps/web/src/server/backup/**`, `apps/web/scripts/backup-disaster.ts`, `backup-sovereign.ts`, `restore-verify.ts`, `cleanup-expired.ts`, `apps/web/src/app/api/internal/cleanup-expired/route.ts`, `deploy/chengdu-cold-backup/**`, `.github/workflows/{ci,disaster-backup}.yml`
  - Verify: `pnpm vitest run tests/flash-p1-backup.test.ts` → `pnpm typecheck`
- [x] **T-1.6 堆量测试网收口（≥ 90 用例）**
  - Owned: `tests/fixtures/flash-p1-*.json`, `tests/flash-p1-*.test.ts`
  - Verify: `pnpm test`（全量）
- [x] **T-1.7 全仓门禁 + 十二铁律自检 + 提交 + 交接单**
  - Verify: `pnpm verify`；`docs/handoff/relay-flash-to-sol.md`

## 依赖顺序
T-1.1 → T-1.2 → T-1.3 → T-1.4 → T-1.5 → T-1.6 → T-1.7（共享 `packages/db/src/index.ts`、`server/**/index.ts` 串行收口）。

## V6 增量（2026-12-05，P1 对齐 V6.0 契约）
- [x] **T-1.8 `0003_v6_delta.sql` + Drizzle Schema 同步**
  - Owned: `packages/db/src/migrations/0003_v6_delta.sql`, `packages/db/src/schema/{works,events,reviews,salon-lore,discovery}.ts`
  - 内容: `works.motif_tag`；`event_tracks.track_variant='literary'`；`reviews` 重建（`judge_id` 可空 SET NULL、`judge_display_name`、`reviewer_user_id`、部分唯一索引补 `judge_id IS NOT NULL`、新增 `uniq_reviews_submission_vote`）；`salon_posts` 重建（`prefix_tag` 可空、`channel`、`referenced_work_ids_json`、`idx_salon_posts_channel_act`）；`bulletins.detail_markdown/detail_html`。
  - Verify: `pnpm vitest run tests/flash-p1-schema.test.ts tests/p1-db-fk-check.test.ts`
- [x] **T-1.9 `proxy.ts` / `gate.ts` V6 边界**
  - Owned: `apps/web/src/proxy.ts`, `apps/web/src/server/proxy/{v6-redirects,gate,internal-signature}.ts`
  - 内容: 静态 308（`/archive`、`/archive/print`、`/events/:slug/reviews`、`/lore*`）；`/lab/*` 404；`/_lore-teaser` 404 且不触 DB；删除 `lore.mode` / `gateLore` / `LORE_TEASER_TARGET`。
  - Verify: `pnpm vitest run tests/flash-p1-proxy.test.ts`
- [x] **T-1.10 D73 活跃分支清零**
  - Owned: `apps/web/src/server/{media/access,uploads/authorize,uploads/jobs,uploads/pipeline,uploads/validation}.ts`, `apps/web/src/lib/server/search-literal.ts`, `packages/db/src/scripts/seed-local.ts`, `apps/web/src/app/api/media/lore/**`
  - 删除 `/api/media/lore/**`、`resolveLoreMedia`、`lore_media` 上传策略与检索 kind；保留休眠枚举/表与 `/lab` 静态文案。
- [x] **T-1.11 `GET /api/media/prologue/audio`**
  - Owned: `apps/web/src/server/media/prologue-audio.ts`, `apps/web/src/app/api/media/prologue/audio/route.ts`
  - 120s 签名（支持 Range）、同源 `/...` 307、not_found 404 / unavailable 503。
- [x] **T-1.12 主权归档脱敏（D54）**
  - Owned: `apps/web/src/server/backup/bundle.ts`, `apps/web/scripts/backup-sovereign.ts`, `tests/p1-backup-sovereign.test.ts`
  - 剥离 `sessions`、`private_drawer` 媒体、`users.password_hash`、`authors.claimed_by_user_id`、`reviews.reviewer_user_id`、`event_match_votes.voter_user_id`；写 `sovereign-<dateKey>.json` + sha256。
- [x] **T-1.13 测试网补强 + 双门禁**
  - Owned: `tests/**`（不含 `tests/sol-redteam/**`）
  - Verify: `pnpm verify` EXIT 0（339 tests / 22 files）与 `pnpm build` EXIT 0。

V6 依赖：T-1.8 → T-1.9/T-1.10 → T-1.11/T-1.12 → T-1.13。
