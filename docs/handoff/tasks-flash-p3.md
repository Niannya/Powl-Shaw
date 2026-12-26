# Flash P3 微任务详单 — 816 份历史迁移、门廊/首页/空房间、`/search`（吸收 `/archive`）与动态 OG

- 阶段：**P3**｜执行体：DSH × `ds4.1flash`｜基线：`feat/core`（P2 返工已本地清零）
- 规格真源：`docs/superpowers/specs/v6/10-legacy-migration.md`、`09-home-archive-discovery.md`、`docs/handoff/DS41FLASH-EXECUTION-SPEC.md`【P3】
- 写权红线：仅 `packages/db/**`、`apps/web/src/{proxy.ts,server/**,lib/server/**,app/api/**}`、`apps/web/scripts/{import-bundle,verify-migration}.ts`、`tools/legacy-migration/**`、`tests/**`、`docs/handoff/{tasks-flash-*,relay-flash-to-sol}.md`。**严禁触碰 UI 路由组/组件/样式/词典/契约/锁文件，源目录 100% 只读。**
- 每完成 1 项：`pnpm test <target>` + `pnpm typecheck` 绿灯后再推进；全部完成后 `pnpm verify` + `pnpm build`。

## 依赖与接口冻结（主控先行，子任务只读）

### 迁移 bundle 契约（`tools/legacy-migration/src/types.ts`，主控冻结）

```ts
export interface BundleManifest {
  version: 1;
  generatedAt: string;              // 固定由 SOURCE_DATE_EPOCH 或首次扫描时间派生，重跑确定性
  sourceRootHash: string;           // 文件路径+大小+sha256 清单的 sha256
  inventory: InventoryEntry[];      // 830 份（含跳过项），skipReason 可空
  events: BundleEvent[];            // 第 1–10 届活动骨架 + tracks
  authors: BundleAuthor[];          // 每届佚名/官方，is_claimable=0
  works: BundleWork[];              // 历史作品；motif_tag=''；visibility='published'
  workAuthors: BundleWorkAuthor[];  // is_revealed=1
  submissions: BundleSubmission[];  // event_submissions + 第 10 届 track_variant='literary'
  comments: BundleComment[];        // 网站残骸.xml 拍平旧评（缺文件时为空）
  salonPosts: BundleSalonPost[];    // 独存公告 → channel='threads', referenced_work_ids_json='[]'
  redirects: BundleRedirect[];      // 301 归一化路径（含 ?p=<id>）
  media: BundleMedia[];             // media_assets(status='active', is_bright)
  skipped: { sourceId: string; reason: SkipReason }[];
  literaryClock: LiteraryClockEntry[];
  pii: { highRiskFindings: number; lowRiskMasked: number };
}
export interface BundleWork {
  id: string;                       // 确定性 26 字符 Crockford Base32
  legacySourceId: string;           // 相对源根路径
  slug: string;                     // legacy-<edition>-<hash8>
  title: string; subtitleHook: string; contentHtmlPath: string;
  wordCount: number; layoutPreset: LayoutPreset; mediaSourceIds: string[];
}
```

- 确定性 ID：`sha256("powlshaw:legacy:v1:"+entityType+":"+legacySourceId).slice(0,16)` → 26 字符 Crockford Base32（2 个前置零位 + 128 bit，首字符必为 `0–7`）。
- Bundle 落盘目录：`.local-data/migration-bundle/`（git 忽略）；`manifest.json` + `html/<workId>.html` + `media/<sha256>.<ext>`。
- `apps/web/scripts/import-bundle.ts --phase=works`：读 bundle → 幂等 upsert（`ON CONFLICT DO NOTHING`/存在跳过）→ events、event_tracks、authors、works、work_authors、event_submissions、comments、salon_posts、legacy_redirects、media_assets（local/R2 storage）。
- `apps/web/scripts/verify-migration.ts`：manifest 100% 对账、`PRAGMA foreign_key_check` 空、work_authors 全 `is_revealed=1`、佚名 `is_claimable=0`、第 10 届 `literary`、8 份词频表 0 导入、媒体 100% 注册 + storage HEAD、literary-clock workId 100% 有效、高危 PII === 0、二次导入 0 新增。

### 查询接口（`apps/web/src/server/queries/**`）

| 文件 | 导出 | 说明 |
| --- | --- | --- |
| `prologue.ts` | `loadPrologueData(client)` / `getPrologueCachedData()` | 仅 `{epigraphPool, audioAssetKey}`；无随机、无总篇数（I-04） |
| `home.ts` | `loadHomePageData(client, nowMs?)` / `getHomePageData()` | `HomePageViewDto`：cover、近 12 篇（含 `motif_tag`）、历年、公告（`detail_html`）、colophon |
| `wander.ts` | `loadWanderFragments(client)` / `getWanderPoolData()` | 仅 `published` + `is_revealed=1` 纯文字摘句，`fragmentId` 稳定 |
| `search-directory.ts` | `searchDirectoryWorks(client, filter)` / `getSearchDirectoryWorks(filter)` | `SearchFilterQueryDto` → `SearchPageViewDto`；include/exclude 全维度；**exclude author 强制 NOT EXISTS+is_revealed**；`?track=` 兼容 |
| `search.ts` | `searchPublicGroups(client, actor, query)` | 6 公开组 + `my_bubbles`，无 lore；ACL/剧透/隔离马甲过滤 |
| `literary-clock.ts` | `loadLiteraryClock(client, hhmm)` | 读 `apps/web/src/lib/server/literary-clock.json`，过滤 excluded + published，冷启动静态兜底 |
| `anthology.ts` | `loadAnthologyBundle(client, slugs)` | 委托 `lib/server/anthology-normalizer.ts` |

### API 路由（`apps/web/src/app/api/**`）

- `GET /api/search`：`?q=` + filter query；guest 返回 6 组；登录返回 +`myBubbles`；成员 `private, no-store`；guest `public, s-maxage=30, stale-while-revalidate=120`；无 `lore`。
- `GET /api/literary-clock`：`?hhmm=0930`（校验 0–23/0–59），`s-maxage=60, stale-while-revalidate=300`；返回 `{quotes: LiteraryClockQuoteDto[]}`（3 条）。
- `GET /api/og`：`?type=work&slug=...`；`public` 作品 → `1200×630` PNG，`#F9F8F5` + 4px 顶栏 + 眉题 + 大标题 + 48px 朱印；私密/封存/缺失 → 通用素笺 + `withPrivateNoStore()`；冷僻字越界或渲染异常 → 通用兜底，绝不 500。
- `GET /api/feed/{works,salon,authors/[slug]}`：`application/rss+xml`，XML 转义，`cacheTag('feed')`，零 `members_only`/未揭面/私有。
- `getSitemapEntries()`：D05 五路径 + `allow_robots_index=1` 的公开作品/作者主页。

## 微任务

- [x] **T3.1 确定性扫描、目录语义与 bundle 骨架**（`tools/legacy-migration/src/{types,ids,scan,catalog,bundle}.ts`）：830 文件只读清单、sha256、`~$` 锁文件跳过、9 届 8 份词频表 + D73 规则/地图表跳过、第 10 届 `literary`、按目录推导届次/轮次/赛道、bundle 写入。验证：`pnpm test tests/flash-p3-migration-scan.test.ts` + `pnpm typecheck`。
- [x] **T3.2 转换器：DOCX/OOXML 深扫、DOC/RTF、XLSX、RAR、PDF/TXT、PII 分级**（`tools/legacy-migration/src/convert/*.ts`、`pii.ts`）：`w:txbxContent`/`m:oMath`/脚注抽取 + mammoth；`docProps/core.xml` 真名丢弃；外文段 `lang`；xlsx 转置评议表/匿名评议槽；node-unrar-js 内存解包；PII 高危（QQ/手机号）脱敏、低危折叠。验证：`pnpm test tests/flash-p3-migration-convert.test.ts`。
- [x] **T3.3 WXR 归一化、literary-clock 语料与 bundle CLI**（`tools/legacy-migration/src/{wxr,literary-clock,cli}.ts`）：`网站残骸.xml` 301 路径（含 `?p=`）归一、旧评拍平 `@原评论者`、独存公告入 `salon_posts(channel='threads')`；`literary-clock.json` 确定性 workId；CLI `--stage=scan|convert|export`。验证：`pnpm test tests/flash-p3-migration-wxr.test.ts`。
- [x] **T3.4 幂等导入与验收脚本**（`apps/web/scripts/import-bundle.ts`、`verify-migration.ts`）：两轮幂等、FK 安全、媒体注册 + storage HEAD、PII 清零、`.local-data/local.db` 连跑两轮全绿。验证：`node --import ./scripts/ts-run.mjs apps/web/scripts/import-bundle.ts --phase=works` ×2 + `verify-migration.ts`。
- [x] **T3.5 门廊/首页/空房间/检索目录查询**（`apps/web/src/server/queries/{prologue,home,wander,search-directory}.ts`）：I-04、detail_html、motif_tag、published+revealed、include/exclude + motifTag + NOT EXISTS 防隐名差值。验证：`pnpm test tests/flash-p3-discovery-queries.test.ts`。
- [x] **T3.6 6+1 检索、文学时钟、RSS、Sitemap 与配置 Actions**（`queries/{search,literary-clock}.ts`、`actions/site-config.ts`、`seo/sitemap.ts`、`feed.ts`）：无 lore、剧透/马甲过滤、`s-maxage`、D05、文案/短句池/音轨/公告保存。验证：`pnpm test tests/flash-p3-search-api.test.ts tests/flash-p3-feed.test.ts`。
- [x] **T3.7 `/api/search`、`/api/literary-clock`、`/api/og`、`/api/feed/*` 路由**（`apps/web/src/app/api/{search,literary-clock,og,feed}/**`）：6+1 分组、缓存头、OG 1200×630 PNG 与私有素笺。验证：`pnpm test tests/flash-p3-routes.test.ts`。
- [x] **T3.8 合订本归一化**（`apps/web/src/lib/server/anthology-normalizer.ts` + `queries/anthology.ts`）：仅 `published`、剥自由 CSS、`quiet_poetry` 竖排→居中横排、插图安全源、50 篇上限。验证：`pnpm test tests/flash-p3-anthology.test.ts`。
- [x] **T3.9 堆量测试网扩充（≥85 条）与 P3 自审**：normal/边界/畸形/权限矩阵 + 两轮幂等 + PII 零 + NOT EXISTS 反推 + 6+1 + wander 零泄露 + OG + 合订本；逐条核对 I-01~I-12。
- [x] **T3.10 双门禁、提交与交接单**：`pnpm verify` + `pnpm build`；`git commit -m "feat(core): P3 flash full build, exhaustive tests & self-audit"`；按 §4 模板覆写 `relay-flash-to-sol.md`。

## 执行回执（ds4.1flash，2026-12-08）

- **P3 测试**：11 个 `tests/flash-p3-*.test.ts`，共 **189 例**全绿（合订本 24、目录 37、RSS 19、导入 6、bundle 2、转换 16、扫描 8、OG 17、路由 13、检索 32、配置 15）。
- **真实迁移**：`E:/Tzimtzum/通向无地/破晓相关` 830 文件只读扫描 → 685 作品 / 693 作者 / 10 届 / 24 媒体（9 张亮图）/ 800 条文学时钟；跳过 139（含 9 届 8 份词频表、D73 规则表、锁文件、重复包）。PDF 经 `pdftotext` 抽取纯文本（14 篇，最长 52,285 字）进入 FTS；图片经 `sharp` 去 EXIF 并计算 `is_bright`；`long_gallery` 图片指向 `/api/media/works/<slug>/<file>` 可路由地址；导入 HTML 统一过 `sanitizeWorkHtml`，公告过白名单。
- **两轮幂等**：`POWLSHAW_DB_URL=file:.local-data/p3-hardened.db` 连续两轮 `--phase=works`，第二轮 inserted 全 0；`verify-migration` **13/13 PASS**（manifest 对账、FK、published/noindex/motif_tag、作者不可认领、第 10 届 literary、8 词频表排除、媒体 storage 摘要、PII 高危 0、时钟 800、slug 唯一、FTS 685/685、D73 休眠表空）。
- **双门禁**：`pnpm verify` PASS（45 files / 1108 tests，50 tables / 0 FK）；`pnpm build` PASS（首次运行 Windows 0xC0000005 崩溃，原样重跑 exit 0，与 P2 观测一致）。
- **偏差/解释**：① 源目录无 `网站残骸.xml` 与 yaml 目录，WXR 三表本次为 0（解析器与测试已就绪）；② “公开标签”取 `work_marks.tags_json(is_public=1)`，`works.motif_tag` 继续作为风物轻签独立维度（Schema 无 `works.tags_json`）；③ 私密/封存 OG 使用通用素笺；冷僻字二级兜底需新增 CJK 字体资产，留待 UI/字体任务；④ R2 媒体验收改为下载后 sha256 对账（比 HEAD 更强），本地演练用 LocalStorageProvider。
