# 03 成员身份、隔离马甲、个人主页与站内信箱（V6.0+ · 2026-12-23 基线）

> **2026-12-23 现网实态与 `v0.2.12+` / `D92` 基线同步**：
> - **统一主页、查询缓存与去盲审（`D80`、`D92`、`v0.2.10`–`v0.2.12`）**：贯彻 `D80` 单账号 `/authors/<主页名>` + 月窗双环圆头像特许；`v0.2.10` 全仓彻底移除盲审规则（不再存在未揭面拦截与 `answered_held` 新盲审暂存，但严格保留 `claimed_by_user_id IS NOT NULL` 未认领笔名保护、`D85` 临时署名评议隔离与 `strictly_isolated` 隔离笔名保护）；`v0.2.11` 将 `author-profile.ts` 跨表 `OR` 拆为命中索引的 `UNION ALL` 并接入公开主页标签缓存；`v0.2.12` 修复管理台筛选账号沿用旧笔名及禁止自动分配 `strictly_isolated` 独立笔名。
> - **跨账号本地隔离与隐形字符防线**：`POST /api/auth/{login,register}` 返回不可逆 `accountScope`（`opaqueAccountScope(userId)`），客户端登录/注册与登出实时同步并清理本地草稿、进度队列与受限离线书架条目；`text-validation.ts` 阻断 `U+3164`/`U+2800`/`U+200B`/控制符/Bidi 覆写；`approvePenNameClaim` 逐篇记录 transfer ledger 映射支持多篇跨笔名认领精确回滚。
> - **通知、RSS 与检索隐私**：收件箱与个人/单笔名 RSS 仅保留经目标表 `author_id`/`judge_display_name` 确证的署名，其余命中 `users.username` 的历史记录统一脱敏为 `'成员'`；顶栏未读消息采用 60s 新鲜度合并；共读下架同步隐藏收件箱与未读数中的气泡摘要；全站活跃用户主页零公开作品亦可按昵称/主页名/笔名检出且绝不检索 `username`。

> 2026-12-13 已批准修订。以 [总纲 D76–D96](./00-master.md#renewal-v2) 优先，以下旧条款与修订冲突的部分失效。

> 状态：终审定稿待实施 ｜ 取代：`../v5/03-identity-authors.md`（V5.10.1）
> 阶段：账号/笔名/个人主页骨架 P2；私密抽屉与信箱 P5 ｜ 依赖：`01`、`02` ｜ 关联决策：D04、D05、D10、D15、D17、D26、D48、D55、D68–D75

---

## 1. 目标与范围

本模块管理受邀成员的账号生命周期、多笔名与 13 暴露面严格隔离马甲机制、历史笔名认领、**个人主页**（原「个人书房」，`/authors/[slug]`）、本人私密抽屉（`/desk/drawer`）以及站内信箱（`/inbox`）与个人/单笔名隔离通知 RSS。

**相对 V5.10.1 的核心 V6 变更**（全部账号状态机、13 暴露面隔离、邀请码原子核销、自助改密、封禁/退社软注销与 RSS 脱敏 100% 完整保留）：
1. **更名、壳层归属与顶栏融合**：对外统一称「个人主页」（路由仍为 `/authors/[slug]`）与「上传作品」（`/desk`）；个人主页、私密抽屉与站内信箱统一归属 `app/(editorial)` 外刊 `58px` 顶栏壳层（不套内书阅读眉栏，D74）；顶栏右侧 `个人ID▾`（超 8 字单行省略）通过 `useSyncExternalStore` 读取非 `HttpOnly` Cookie `ps_logged_in=1` 实现零匿名请求，展开含 `个人主页 / 上传作品 / 私密抽屉 / 账号与马甲管理 / 退出登录`；
2. **点格子阅读墙与控件视觉精修**：视觉方格精收为 **`28px × 28px`** 活字小格（外层透明内边距保持 `>= 44×44px` 触控热区），撤除实心黑砖改用**柔和纸墨/微朱砂三态**；私密抽屉入口改用 **`12×12` 单色 `1.3px` 矢量 SVG 锁符**（严禁彩色 Emoji）；
3. **提问箱信笺版心收束**：个人主页提问箱收窄至 **`max-w-[560px]`** 从容信笺版心，留白分行呈现「问 / 答」；
4. **评议自由署名隔离联动**：在 `06` 以自由临时署名发表且未绑定公开笔名的评议（`reviews.judge_id IS NULL`），严禁自动聚合进个人主页「评议专栏」，彻底兑现评委任意取名与主号/主页零公开绑定承诺。

**不在本模块范围**：会话 Cookie 与双层防 DoS 限流归 `01`；点格子原始数据归 `04`；提问箱投递与 Shadowban 逻辑归 `06`；共读划线原始数据归 `07`。

---

## 2. 使用场景

1. 作为社团新人，我要凭管理员签发的招新邀请码注册账号，并创建自己的第一个公开笔名。
2. 作为忘记密码的成员，我要向管理员索取 15 分钟一次性重置口令，离线接收后在登录页重设密码。
3. 作为想匿名尝试新文风的作者，我要创建一个「严格隔离」马甲，使其在个人主页、作品、RSS、检索与评议中不与主号产生任何关联暴露。
4. 作为往届老成员，我要在账号台检索历史未认领笔名并发起认领申请（可选认领后直接设为严格隔离），由管理员核准后将旧作归入个人主页。
5. 作为创作者与读者，我要通过顶栏「消息 N」（无红点噪音）进入 `/inbox`，及时查看评议、引述、附言、提问与气泡回应。

---

## 3. 界面

### 3.1 登录、邀请注册与口令重置

- `/login`、`/register`（仅支持携带有效 `invite_codes.code` 注册）、`/reset-password`（输入用户名 + 管理员签发的一次性口令 + 新密码）。采用素纸居中纯净书页排印表单（单底线 `--border-control` 输入框 + `arictia` 十字线框主操作钮，校验错误用全角 `！` + 朱砂墨、成功用 `✓` + 主墨，中文提示与标签强制 `>= 12px` `--font-ui 500`），无第三方 OAuth 入口。`/login?next=` 强制正则 `^\/(?!\/|\\)` 校验防开放重定向，非法回退 `/home`。

### 3.2 个人主页（`/authors/[slug]`）

归属 `app/(editorial)` 外刊壳层（共享 `58px` 单层顶栏，不渲染内书沉浸眉栏或 `[标准纸本]` 角标），采用全站统一四案可切换素纸底 + 居中抬升纯白书页（`#FFFFFF` / 夜间温润墨砚书页，顶部 `2px` 朱砂细线），页面主体及全部四个公开分区保持**纯无状态 `'use cache'`**（服务端渲染阶段绝不读取会话 Cookie）：

- **刊头与按需私密抽屉**：
  - 左侧排印展示宋体笔名、创社/入社年份与简介（Markdown 渲染）；若属 `public_grouped` 且同账号下另有其他公开分组笔名，温和列示「公开关联马甲」链接；若为 `strictly_isolated`，零关联渲染。
  - 右上角私密抽屉入口：客户端挂载后检测轻量非 `HttpOnly` 存在标志 Cookie `ps_logged_in=1`（匿名访客零网络请求），仅已登录用户才按需请求 `GET /api/private/author-ownership/[slug]`（强制 `withPrivateNoStore()`）核验归属后渲染极简无框底线按钮——**`12×12` 单色 `1.3px` 矢量线描 SVG 锁符 + `私密抽屉`**（严禁彩色锁 Emoji 或厚重胶囊框）。
- **无状态 `IndexTab` 五签分栏**：
  - 刊头下沿提供纯客户端无状态切换的五签栏（中文标签 `>= 12px` `--font-ui 500`，移动端透明触控热区 `>= 44px`）：**`总览 ｜ 作品年表 (N) ｜ 评议专栏 (N) ｜ 点格子阅读墙 ｜ 提问箱 (N)`**；默认「总览」态每非空区精选前 `6` 条并附 `展开全部 →`。
- **四个公开分区**（全部查询强制 `works.visibility = 'published'`，提问箱仅 `status = 'answered_public'`；`D92` 已取消新投稿盲审与未揭面拦截）：
  1. **创作与活动履历年表**：倒序陈列公开作品、所属正赛/活动与行尾作者自拟风物轻签（`works.motif_tag`，朱雀仿宋淡墨），并附 `[加入合订本建书篮]` 入口；绝不展示胜率、排名或个人积分（Layer 0）。
  2. **公开评议专栏**：仅聚合该笔名显式关联 `author_id` 公开落款的评议条目（排除 `deleted_at IS NOT NULL` 与 `06` 自由匿名署名且未绑定 `author_id` 的评议）。
  3. **点格子阅读墙（Bangumi 风格 · V6 柔和精修）**：
     - 聚合 `04` `work_marks` 与 `07` `reading_essays`，提供**「方格墙」与「纯文字表」**双视图一键切换；
     - **视觉与触控解耦**：每个方格的视觉活字格精收为 **`28px × 28px`**（内嵌 `var(--font-en)` 等宽衬线序号），外层按钮通过透明内边距撑足 **`min-width: 44px; min-height: 44px`** 触控安全热区；
     - **柔和三态色阶（彻底废除突兀黑砖，统一走 `02 §3.3` `tokens.css` 经 `culori` alpha 合成校验的命名令牌，禁组件硬写 `rgba`）**：**已读（`done`）**= `--surface-mark-done` 淡水墨轻晕 + `--border-mark-done` 细墨边 + 主墨数字、**在读（`reading`）**= `--surface-mark-reading` 微朱砂透晕 + 朱砂/窑红状态细边（昼 `#B2342C` / 夜 `#CC6258`）+ 朱砂文本数字（昼 `#9E2A22` / 夜 `#F09F95`）、**想读（`want`）**= 素白透明底 + 淡细框；点选任一格在下方素纸轻卡片（`max-w-xl`，左 `2px` 朱砂细线）展开书名、状态、1–2 枚阅读印象氛围词（直接复用 `work_marks.tags_json`，上限 5 枚）与随手短评（直接复用 `work_marks.short_memo`，轻引导 80 字内、上限 140 字；本人态支持在轻卡内原位补写随手记，零表结构变更，`D75`）。
  4. **原生提问箱（信笺版式收束）**：版心收窄为从容 **`max-w-[560px]`**，充裕内边距与发丝细线清爽分隔「问」与「答」（顶部右置 `写一封提问 ↗`）；若 `askbox_enabled = 0` 则隐藏投递入口仅留历史已答信笺。
- **空状态规范（`refactoring-ui §8.4`）**：任一分区无数据时以克制虚线框排印占位（如「个人主页尚在整理中，暂无已揭面公开作品与阅读记录」），空态下隐藏多余筛选与视图切换控件。

### 3.3 本人私密抽屉（`/desk/drawer`）与站内信箱（`/inbox`）

均归属 `app/(editorial)` 外刊壳层（共享 `58px` 单层顶栏）：
- **私密抽屉**：仅登录本人可见，收纳未发布草稿（`draft` / `pending_review`）、全站个人划线与共读气泡库（按篇/书与关键词检索）、以及提问箱待答队列（含「暂停接收提问」一键开关、批量归档与静默拉黑操作）。
- **站内信箱（`/inbox`）**：顶栏右侧在有未读时呈现简洁 `消息 3`（无未读仅显 `消息`，绝不渲染红点）；页内提供 `全部 / 未读` 切换、按名下笔名过滤（含隔离马甲分组提示）、`全部标为已读`、列表端截断 50 字摘要（库内上限 `<= 100` 字）及「个人通知 RSS / 单笔名独立 RSS」密钥管理抽屉。

---

## 4. 交互与业务规则

### R1 账号角色、邀请原子核销、改密、封禁与退社软注销

- 三级角色：`member` < `curator` < `admin`；账号状态机 `users.status` 为 `'active' | 'suspended' | 'deactivated'`（同步布尔镜像 `is_active`）。
- **邀请码原子核销**：注册事务内执行单条条件更新 `UPDATE invite_codes SET used_count = used_count + 1 WHERE code = ? AND used_count < max_uses AND (expires_at IS NULL OR expires_at > ?)` 并严格校验 `rowsAffected === 1`。
- **自助改密与口令重置**：自助改密校验原密（失败计入 `01` `auth_rate_limits`），成功后同事务吊销除当前外全部 `sessions`；管理员签发的 12 位一次性重置口令有效期 15 分钟，使用后清空令牌并作废全部既有 `sessions`。
- **封禁（`suspended`）与退社软注销（`deactivated`）**：同一短事务原子置 `status` & `is_active = 0`、删除全部 `sessions`、清空账号及单笔名 `inbox_rss_token_hash`、清空 `reset_token_hash` / `reset_expires_at`、自动驳回全部 `pending` 笔名认领申请；严禁物理 `DELETE users` 破坏历史外键完整，退社匿名化通过清空简介、关闭提问箱、解除 `claimed_by_user_id` 与协商作品转 `members_only` 完成。

### R2 多笔名与严格隔离马甲（13 暴露面零泄露铁律，D48）

当笔名设为 `strictly_isolated` 时，以下 **13 个暴露面** 严禁出现任何与主号或其他笔名的关联痕迹：
1. 个人主页（不列关联马甲）；2. 作品署名与合署；3. 评议马甲与公开评议专栏（自由匿名署名同样不反绑主页）；4. RSS / Atom 订阅（账号级通知 RSS 默认排除隔离马甲，支持单笔名独立令牌）；5. 全文检索（不写 `user_id`）；6. 动态 OG 图；7. 站内信箱通知（`actor_display` 仅写隔离马甲名）；8. 点格子阅读墙（按选定 `author_id` 分离）；9. 共读气泡署名；10. 公开/成员 API 白名单 DTO（禁序列化 `user_id` / `claimed_by_user_id`）；11. HTML / RSC / DOM 属性（禁 `data-user-id`）；12. 服务端缓存按 `author:{slug}` 切分，切换 `link_visibility` 或认领获批时联动失效自身及同账号全部 `public_grouped` 主页缓存；13. `(作者)` 身份徽标严禁按 `session.user_id` 自动推断，仅当显式选用已揭面 `work_authors.author_id` 或未揭面期作者主动勾选以 `#阶段编号` 匿名身份发言时点亮。

### R3 历史笔名自助认领

- 支持成员在 `/desk/claims` 搜索未认领且 `is_claimable = 1` 的老笔名，预选认领后 `requested_link_visibility`（默认 `public_grouped`，可选 `strictly_isolated` 防获批瞬间掉马）；部分唯一索引 `uniq_pen_name_claims_pending (user_id, author_id) WHERE status = 'pending'` 防重复提交。
- 管理员核准执行条件原子更新 `UPDATE authors SET claimed_by_user_id = ?, link_visibility = ? WHERE id = ? AND claimed_by_user_id IS NULL`（校验 `rowsAffected === 1`），并同事务自动驳回同 `author_id` 其余 `pending` 申请、发 `claim_decided` 通知并联动失效关联主页缓存。

### R4 站内信箱与隔离通知 RSS（D10、D17）

- 触发类型：`work_reviewed`、`review_cited`、`postscript_added`、`askbox_question`（实时按 `askbox_mutes` `NOT EXISTS` 过滤）、`bubble_replied`、`comment_replied`、`salon_replied`、`claim_decided`、`event_deadline_reminder`。
- 无 WebSocket：在路由切换、焦点恢复（`visibilitychange`/`focus`）与标为已读后拉取 `/api/private/inbox/summary`；个人/单笔名 RSS 端点 `GET /api/inbox/rss/[token]` 输出前实时剥离 `members_only`、未揭面受限对象及已删对象摘要并附 `withPrivateNoStore()`；过期通知统一由 `01` `POST /api/internal/cleanup-expired` 按 `LIMIT 500` 分批清理。

---

## 5. 数据表（身份 6 张表对象）

完整保留 V5.10.1 全部 6 张表结构、约束与 `ON DELETE` 外键策略：`users`、`sessions`、`invite_codes`、`authors`（含 `is_claimable`、`link_visibility`、`allow_robots_index`、`askbox_enabled`、`askbox_allow_anonymous`、`inbox_rss_token_hash`）、`pen_name_claims`（含 `requested_link_visibility` 与部分唯一索引）与 `notifications`（`excerpt <= 100` 字）。外键策略与 `01` §4 R3 总表严格一致。

---

## 6. 权限、缓存、SEO 与验收标准

- `/authors/[slug]` 公开面走纯无状态 `'use cache'` + `cacheTag('author:' + slug)`，默认 `noindex`（`allow_robots_index = 1` 时放开）；私密抽屉经 `ps_logged_in=1` 按需请求 `/api/private/author-ownership/[slug]`（`withPrivateNoStore()`）。`/desk/*`、`/inbox` 未登录 `307` 跳登录、越权首字节真 `403`。
- **验收标准**：
  - [ ] 并发使用 `max_uses = 1` 邀请码仅一人成功；封禁/退社软注销原子清会话、口令、RSS 令牌并驳回待审认领，零物理删 `users`。
  - [ ] 13 暴露面隔离马甲红队核验零关联泄露；在 `06` 以自由署名发表的未绑定评议不出现在个人主页评议专栏；匿名访客访问 `/authors/[slug]` 零次调用 `/api/private/author-ownership/[slug]`。
  - [ ] 个人主页点格子视觉格 `28×28px` 柔和纸墨/微朱砂三态（无黑砖），透明热区 `>= 44×44px`；私密抽屉使用 `12×12` 单色 SVG 锁符零 Emoji；提问箱版心 `max-w-[560px]`；空态下隐藏多余筛选控件；全页中文小字 `>= 12px` `--font-ui 500`。
