# t46 / v3j — v7b 报告修正复核

复核时间：2026-12-09 19:51 (+08:00)
复核人：spec-reviewer（t46 attempt2 `608538f2-14e9-4f1d-bbd9-378481efffd0`）
对象：`/tmp/powlshaw-audit-final-report-v7.md`（98 行）+ `.sha256`
结论：**PASS — 五 finding 已按事实修正；放行 v7 docs。v7b 不再冒充三路 smoke 全通过。**

## 1. 文件与基准

- 报告 sha256 `ff3565f347a32dcd0ce945e950df4892245ccaa76699bdfd54d0494a3c848fcf`，与 `.sha256` 完全一致；v7 初版已作废。
- HEAD：core/clean 均 `68647cf46a1bcfb72c6192147f80f1081905c083`；代码基准 `af74fb7`。
- patch `/tmp/powlshaw-audit-v4.patch` sha256 `b990a05bf32ac5ccb76b521a57540c7d27f5aad7a94291e29ec4a380aec38974`、19012 B、4 文件 +324/−24；本窗口未变。
- 干净树 @68647cf 仍为 3 M + 1 new（write/csp/r3b + p6 new）；audit 4 文件 sha 与 t41 一致；门禁日志 mtime 19:30–19:33 未变，verify×2 EXIT 0、build-1 EXIT 1（SQLITE_BUSY_RECOVERY）、build-2/3 EXIT 0。

## 2. 逐项复核

### F-1 字节相同 → 已修正
- 报告 §1:4 明确「不逐字节等于 v6」；§3.1:55 列出三页真实 sha256 差异：`dcf9bd65…`→`4dfab271…`（4153 B）、`49432dd2…`→`0a8c0b43…`（3445 B）、`59faf709…`→`ec5cbccd…`（110 B）；§3.1:50 记录首条工作行「陨星骑士/legacy-1-28acee90」→「推荐死法/legacy-1-5dec06dd」。
- §4:61 明确 49 个保留稿 ID 互换、147 行 reviews.submission_id 改挂；§4:62 以「计数+22/22+storage+预期 ID 差异」替代字节等价。
- 全文无「字节完全相同/页面字节相同」；通过。

### F-2 P6 三项 + 16 条清单 → 已恢复
- §5.1:68-70 恢复 P6 三项：`queries/salon.ts:320` `cards.length>=3`、`salon/write.ts` 缺 `revalidateSalonTags`、`salon.ts:921/:936/:954` `'use cache'` 无 `cacheLife`。
- §5.2:72-79 恢复 16 条 `PENDING_UI_HANDOFF`：`/_specimen /about /login /register /reset-password /specimen` + `/specimen/wheel/1 … /specimen/wheel/10`（6+10=16）；与 `state-core.md:37-55`、final-report-v6 §6.2 一致。
- 备注：wheel 采用 1…10 区间写法，语义完整；docs 版可展开逐条，不影响本次通过。

### F-3 /events 软 404 → 已如实标记
- §3.1:52 `/events/legacy-1` 记 `200/60630`，body 为 `__next_error__`、4×404、title「历年活动」，判定 **FAIL：200 软 404 壳，不是有效活动页**；`:53` `/events/nonexistent` 同类 **FAIL**。
- §1:4 明说「页面 smoke 不是三路全通过」「不得按三路 smoke 通过表述」；§5.3:81/88 将其列为 UI/路由 gate 残余，需单独修 redirect/状态码。
- 通过：不再冒充 smoke 全通过；/events 软 404 已作为残余 handoff 披露。

### F-4/F-5 → 已修正
- §1:13 `af74fb7` 记为 **+30/−19（49 行变更）**，与 `git show --numstat`（30 19 tools/legacy-migration/src/bundle.ts）一致。
- §2:28 写 attempt1 exit 1、attempt2 exit 0 且「attempt2 日志未记录 BUILD_ID」；§2:29 只记录本轮 `.next/BUILD_ID`=`EVBvHndJeHLYaTlJ9ZJb1`；全文无伪造的 `-rcBw…`。通过。

## 3. 放行

- v7b 已满足 t45 的 F-1..F-5 修正与「不冒充 smoke 全通过」要求；patch/HEAD/门禁证据未变。
- **放行 v7 docs 更新**；v6 可标 superseded。docs 更新时必须：①以 v7b 取代 v6 的「字节相同」表述；②保留 P6 三项与 16 条清单；③把 `/events/legacy-1`、`/events/nonexistent` 的 200 软 404 列入 UI 残余 handoff（不得写成 smoke 通过）。

## 4. 复核命令（节选）

```
sha256sum /tmp/powlshaw-audit-final-report-v7.md   # ff3565f3… == .sha256
git rev-parse HEAD                                  # 68647cf（core/clean）
sha256sum /tmp/powlshaw-audit-v4.patch              # b990a05b… 19012 B
grep -n '字节相同\|+30/−19\|BUILD_ID\|软 404\|三路 smoke' /tmp/powlshaw-audit-final-report-v7.md
```
