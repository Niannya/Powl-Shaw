# P2 Core 返修复核 — 保留未结放行项

来源：[Flash 交接](./relay-flash-to-sol.md)及 `9434f49c2e80bdd134fac8f722420492e73a0897` 返修；Sol 按 `695e23d` 基线复核。提交与本地门禁见 [Core 状态](./state-core.md)。

## 本地结论

1. **P1-1 已验收**：[发布](../../apps/web/src/server/works/publish.ts#L682-L699)与[撤回](../../apps/web/src/server/works/withdraw.ts#L157-L224)在业务事务内取署名并登记标签；登记容量或写入失败整体回滚，由路由返回 `503`（`pending_tags_capacity`／`pending_tags_registration_failed`）与 `private, no-store`。
2. **P1-2 应用层已验收，平台仍未结**：[排空](../../apps/web/src/server/cache/pending-tags.ts#L401-L478)首次派发后保留记录，至少 30 秒后同代次再次派发才 CAS 清除；[调度配置](../../.github/workflows/cache-drain.yml#L9-L44)每 5 分钟独立排空，`remaining > 1500` 时告警并失败。不能把 Next `revalidateTag(tag, { expire: 0 })` 返回当作共享缓存后端执行确认。
3. **P1-3 本地已验收**：[D75 读闸](../../apps/web/src/lib/server/workskin-sandbox.ts#L1065-L1090)继续拒绝不合规存量产物；[编译器](../../apps/web/src/lib/server/workskin-sandbox.ts#L1092-L1172)对齐现行规则和声明策略，在编译期剥离不兼容项并复验输出，普通允许样式往返后仍保留。原始 CSS 分享权限不变。提交 `86d3ba1`。
4. **新增 D22 路径已修**：[账号停用](../../apps/web/src/server/auth/identity.ts#L527-L571)和[管理下架](../../apps/web/src/server/works/takedown.ts#L81-L146)同用[事务收窄](../../apps/web/src/server/works/audience-restriction.ts#L61-L155)，同时收拢可见关联数据并登记作品、署名作者、活动等标签；避免重复递增版本，不改草稿或封存稿。提交 `f2e2a8e`。

## 未结放行项与验收

1. **P1 · 共享缓存确认及云上排空（Core／运维）**：[同代次确认](../../apps/web/src/server/cache/pending-tags.ts#L401-L478)与平台实际刷新之间仍有崩溃窗口。上线前在获准的隔离环境实测 Turso 并发、Fluid 多实例、无新写入时的调度恢复及队列告警；需要硬保证时应接入可等待的外部失效确认，在收到确认前保留对应登记。验证 workflow secrets、周期执行和中断告警，不导入 Next 私有 API。应用层回归：`pnpm test tests/flash-p2-cache-queue.test.ts tests/flash-p2-works-write.test.ts`。
2. **P0 放行项 · 基础画布 containment（UI）**：[全局画布规则](../../apps/web/src/styles/globals.css)补 `.work-skin-canvas` 的 `overflow: clip; contain: layout paint`（[规格](../superpowers/specs/v6/04-works-studio.md#L75-L81)）。在 UI 工作树验证有、无定制 CSS 的画布；Core 为合规产物加前缀不替代基础样式，勿在 Core 改 UI。
3. **D22 首字节与揭面（Core／P4 联验）**：[受众收窄](../../apps/web/src/server/works/audience-restriction.ts#L61-L155)已持久化提问箱 `answered_held`；[活动揭面](../superpowers/specs/v6/05-events.md#L69-L72)释放及公开读取必须复核作品仍公开，不能仅凭 `answered_held`。待用实际正文、媒体首字节、回链、检索、提问箱、时钟及适用的公开活动投影验收；D73 的 `event_match_votes` 保持休眠，不以此表补写读入口。Core 回归：`pnpm test tests/sol-redteam/p2.redteam.test.ts tests/flash-p2-works-write.test.ts tests/flash-p1-media-routes.test.ts`。
4. **身份 13 平面隔离（跨阶段联验）**：[认领](../../apps/web/src/server/auth/claims.ts#L363-L385)与[公开笔名 DTO](../../apps/web/src/server/auth/author-profile.ts#L218-L253)的本地边界已核；需验证 `author:<slug>` 在实际缓存消费者中生效，并逐面验收检索、OG、RSS、信箱、HTML／RSC／DOM 等公开出口，不以 DTO 测试代替。Core 回归：`pnpm test tests/flash-p2-authors.test.ts tests/flash-p2-works-read.test.ts`。
5. **D75 存量兼容（Core／运维）**：尚无生产旧编译产物盘点；先在获准环境统计当前读闸拒绝范围，再评估从可信源码重编；不得放宽读取校验或扩大原始样式可见范围。Core 回归：`pnpm test tests/flash-p2-workskin.test.ts tests/flash-p2-works-read.test.ts`。

## 本轮 P2 退回 Flash／UI 的工作

6. **P0 放行项 · 保护系统装帧语义（Flash／UI）**：[作者选择器隔离](../../apps/web/src/lib/server/workskin-sandbox.ts#L238-L319)与[存量 CSS 读闸](../../apps/web/src/lib/server/workskin-sandbox.ts#L1065-L1090)不等于系统组件的级联隔离；[Heimu 样式](../../apps/web/src/styles/globals.css#L389-L405)仍需与最终作品画布联验。依照 V6 保留的沙盒规则，在编译、存量产物重验及 UI 宿主统一划定系统样式保护边界，不能仅靠类名白名单；同时保留合法作者样式及键盘揭示。验收：`pnpm test tests/flash-p2-workskin.test.ts tests/sol-redteam/p2.defensive.test.ts`，另在 UI 工作树验证默认及自定义装帧下 Heimu 隐藏／揭示、焦点与画布裁切。
7. **D75 公共源码抽屉（Flash／UI）**：[阅读装配](../../apps/web/src/server/works/reading.ts#L438-L461)在共享序列化后另加仅本人闸；[冻结规格](../superpowers/specs/v6/04-works-studio.md#L43-L51)描述了显式公开分享。统一正向读取者、UI 源码抽屉及现有 Flash 用例；盲审、未勾选、未公开始终拒绝，不能通过私有预览补发源码。验收：`pnpm test tests/flash-p2-works-read.test.ts tests/sol-redteam/p2.defensive.test.ts`，再验访客对已揭面公开且明确分享的作品能看到只读抽屉，禁止状态和浏览器缓存均不含源码。
8. **更新请求强制携带编辑器版本（Flash／UI）**：[发布写事务](../../apps/web/src/server/works/publish.ts#L425-L445)已拒陈旧版本，但省略 `expectedVersion` 时只用事务内重读版本，不能判断客户端是否基于过期稿。区分新作创建和既有作品编辑，在服务端更新入口要求版本、保持事务内 CAS 与 `409`，同时接通编辑器读写和既有 Flash 夹具；不得改冻结契约或锁定用例。验收：`pnpm test tests/flash-p2-works-write.test.ts tests/sol-redteam/p2.defensive.test.ts`，补齐新建、缺版本更新、双编辑保存和分章／草稿合并的端到端检查。
9. **缓存依赖及部分揭面（Flash／UI／P4）**：[主页作品装配](../../apps/web/src/server/auth/author-profile.ts#L242-L331)对含严格隔离署名的匿名作品等到全员揭面再展示；保留[既有 Flash 回归](../../tests/flash-p2-authors.test.ts#L259-L311)对纯 `public_grouped` 作品的匿名卡片约定，不据此声明半揭面全站策略已验收。按主控冻结口径验全部公开投影及改隔离状态后的合署主页缓存。[D22 收窄](../../apps/web/src/server/works/audience-restriction.ts)刷新目标作品和讨论区，但单帖可提到多篇；实际回链缓存应依赖 `salon` 标签或精确失效所有受影响的作品标签。验收：`pnpm test tests/flash-p2-authors.test.ts tests/flash-p2-works-read.test.ts tests/sol-redteam/p2.defensive.test.ts`，另分别用热缓存验证合署主页和多作品讨论回链。

10. **P1 · D22 高扇出失效（Flash／UI／主控）**：[受影响的笔名标签](../../apps/web/src/server/works/audience-restriction.ts#L115-L157)随公开读者与评议者人数增加；[待失效队列](../../apps/web/src/server/cache/pending-tags.ts#L320-L323)超过 `2,000` 个不同标签时拒写，管理下架与停用事务整体回滚。让实际作者页作品依赖登记过的作品标签，或采用可确认的持久化分批失效，避免不可下架的高扇出场景；不能截断标签或吞掉容量错误。验收：`pnpm test tests/flash-p2-cache-queue.test.ts tests/flash-p2-works-write.test.ts tests/sol-redteam/p2.defensive.test.ts`，另在隔离环境用高扇出且已填充缓存的作品验证原子下架及所涉作者页刷新。若保留读者标签查询，检查按作品定位的执行计划；[现有标记索引](../../packages/db/src/schema/works.ts#L173-L190)以 `user_id` 开头。

11. **跨平面笔名隔离和作者页失效（Flash／UI／P4）**：[认领](../../apps/web/src/server/auth/claims.ts#L363-L378)只登记目标笔名及同账号公开笔名，不登记同作其他账号的笔名；[个人 RSS](../../apps/web/src/server/seo/feed.ts#L249-L269)只检查该笔名的揭面行，尚未使用主页的合署展示判据。[提问箱专栏](../../apps/web/src/server/auth/author-profile.ts#L502-L533)按 `target_author_id` 读取，但 D22 未另登记提问对象的作者页标签。统一各公开投影的署名规则，连同隔离状态变更和下架的依赖一起失效；用真实 UI／RSS 消费者验证读缓存，并复跑 `pnpm test tests/flash-p2-authors.test.ts tests/flash-p3-feed.test.ts tests/sol-redteam/p2.defensive.test.ts`。

12. **P1 · 发布／撤回／揭面应同步失效评议者与读者主页（Flash／UI／P4）**：[作者主页](../../apps/web/src/server/auth/author-profile.ts#L354-L383)的评议摘录随作品可见性变化；[发布](../../apps/web/src/server/works/publish.ts#L653-L662)与[撤回](../../apps/web/src/server/works/withdraw.ts#L213-L220)只向[写入标签助手](../../apps/web/src/server/works/write-cache.ts#L56-L74)传作品署名人。不能把仅有 D22 路径的登记当作全量保证。按 [V6 注册表](../superpowers/specs/v6/01-platform.md#L248-L249)统一进出 `published` 的缓存依赖，与第 10 条一起处理，不能向所有写路径照搬无界标签集合。验收：复跑 `pnpm test tests/flash-p2-works-write.test.ts tests/flash-p2-cache-queue.test.ts tests/sol-redteam/p2.defensive.test.ts`，并验证主页有热缓存时收窄不再显示旧摘录、揭面能见新内容。

以上证据齐备前不作发布封板、不合并、不部署。锁定用例、冻结契约、迁移和 UI 未改。

## 本轮返工清零记录（Core · 2026-12-08）

> 按用户明确指示「不要动 UI 的问题」，`E:\Tzimtzum\powlshaw-ui` 与 `apps/web/src/{app/(editorial),app/(book),components,styles,lib/ui,config}` 未改动；第 2、6 条 UI 项及第 7 条的 UI 抽屉壳层不在本轮 Core 范围。以下为 Core 可落地部分的实现与证据。

1. **P1 共享缓存 / 云排空（应用层清零，平台回执仍待运维）**：`drainPendingTags` 新增 `cache.pending_tags_settled` 代次环；确认提交后崩溃的标签在下一轮排空重放一次，重放失败仍保留。高扇出 D22 新增 `cache.pending_tags_bulk` 持久 overflow（按 500 个标签分块存储，避免单行 JSON 逼近 libSQL 行上限）：超过 2,000 的主队列 tags 原子转入 sidecar；队列满时先移出既有笔名标签，若非笔名标签仍无位可放则整批停入 sidecar，每轮优先提升非笔名标签，既不回滚下架也不截断；`/api/internal/revalidate` 返回 `bulkRemaining`，workflow 告警按 `remaining + bulkRemaining > 1500` 判定。应用层回归：`tests/flash-p2-cache-queue.test.ts`（含 2,060 标签分批排空用例）。真实 Turso／Fluid 多实例、平台缓存回执与 workflow secrets 仍须在获准云环境执行，不能以本地断言替代。
2. **P0 UI 画布 containment**：**未改 UI**（用户指示）。Core 读闸继续为合规产物加 `overflow:clip;contain:layout paint` 前缀，但基础画布规则仍归 UI。
3. **D22 首字节与揭面**：新增 `apps/web/src/server/events/reveal.ts` 的 `revealWorkCreditsInTransaction`：揭面在事务内先重查 `works.visibility`，非 `published` 直接返回 `not_public` 且不改任何行（避免先揭面后发布留下卡住的 held 回答）；可选 `eventId` 复核投稿确属该活动（否则 `not_submitted`）；仅通过后放开 `answered_held`、置 `needs_search_reindex`，并把被释放提问的目标作者笔名纳入失效。读取 DTO 仍复核作品可见性。回归：`tests/flash-p4-reveal.test.ts`（公开揭面、非公开拒绝、活动归属、缺失 not_found）。事件路由按 V6 仍由 P4 接入，本阶段只提供可事务复用的 Core 原语。
4. **身份 13 平面隔离**：`loadAuthorProfile` 的公开作品、评议、标记、提问箱统一只消费已揭面作品；D22／发布／撤回通过作品标签失效。Core 侧回归：`tests/flash-p2-authors.test.ts`、`tests/flash-p2-works-read.test.ts`。HTML／RSC／DOM 等 UI 出口按用户指示未改，真消费者验收留待 UI 工作树。
5. **D75 存量兼容**：`sanitizeCompiledCss` 对存量产物在读时重新解析、剥离注释并强制 containment，解析失败 fail-closed；`tests/flash-p2-workskin.test.ts` 已覆盖注释剥离、非法选择器与前缀。生产旧产物盘点与重编策略属运维，代码不放宽读闸。
6. **P0 系统装帧级联**：**未改 UI**（用户指示）。
7. **D75 公共源码抽屉（Core 正向路径）**：`reading.ts` 移除仅本人闸，统一调用 `toPublicCustomCssSource`；该闸仍要求 `published` + `signed` + 显式 `shareCustomCssSource === true` + 非空，盲审／未勾选／未公开恒为 `null`。`tests/flash-p2-works-read.test.ts` 更新为访客对已公开且明确分享的作品可见源码；UI 抽屉壳层未改。
8. **更新强制编辑器版本**：`POST /api/desk/works/[id]/publish` 对任何 `id !== "new"` 且缺失 `expectedVersion` 的编辑直接返回 400 `expected_version_required`，不做作品存在性查询（避免侧信道）；新建 `id === "new"` 不受影响；事务内 CAS 与 409 保持不变。作者、合著者与管理员编辑一视同仁。回归：`tests/flash-p2-works-write.test.ts` 的新建／缺版本／陈旧版本用例。
9. **缓存依赖与部分揭面**：保留锁定语义——匿名署名含严格隔离未揭面署名时，公开主页等待全员揭面；纯 `public_grouped` 匿名卡片回归保留。D22 继续刷新目标作品与 `salon`，多作品回链依赖 salon 标签，不按单帖猜测扩展。
10. **P1 D22 高扇出**：保留锁定用例要求的评议者／公开读者笔名标签语义，同时用 `cache.pending_tags_bulk` 将超出 2,000 的部分持久化、分批排空；队列已满时先把既有笔名标签原子移入 sidecar，再让本次作品／活动／评议标签进队，`takeDownWork` 与 `updateUserStatus` 不再因读者规模回滚。回归：`tests/flash-p2-works-write.test.ts`「2,100 public readers」与 `tests/flash-p2-cache-queue.test.ts` 分批用例。**残余**：按作品定位 `work_marks` 的读者查询仍无对应索引，而迁移在本轮冻结；本地 2,100 读者用例通过，生产大表执行计划与 V6.1 索引迁移需运维评估。
11. **跨平面笔名隔离与作者页失效**：作者页作品、评议、标记、提问箱均在 `loadAuthorProfile` 内 `cacheTag` 登记对应 `work:` 标签；D22 仍直接登记评议者／读者笔名以保留锁定语义，超出上限时转入 bulk 分批。个人 RSS 仍要求全署名揭面（盲审防侧信道，P3 公开投影用例锁定），不向部分揭面放宽。回归：`tests/flash-p2-authors.test.ts`、`tests/flash-p3-feed.test.ts`、`tests/sol-redteam/p2.defensive.test.ts`。
12. **发布／撤回／揭面失效评议者与读者主页**：上述 `work:` 标签依赖使发布、撤回、揭面、D22 均能失效读者／评议者主页；评议摘录按未过滤的作品 slug 登记依赖，提问箱按未过滤的 `target_work_id` 登记依赖，揭面助手另行返回被释放提问的目标作者笔名标签。回归：`tests/flash-p2-works-write.test.ts`、`tests/flash-p2-cache-queue.test.ts`、`tests/sol-redteam/p2.defensive.test.ts`。

本地门禁：`pnpm verify` 49 个测试文件 / 1,144 用例通过（含 `tests/sol-redteam/{p1,p2,p3}.redteam.test.ts`、`p2.defensive.test.ts` 原样），`pnpm db:fk-check` 50 表 / 0 FK；`pnpm build` Turbopack + `cacheComponents` 通过。未改冻结契约、迁移、锁定用例与 UI。
