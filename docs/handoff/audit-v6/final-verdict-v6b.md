# t43 · v3h 复核 v6b：PASS（放行 docs）
> **已被 v7b 取代（2026-12-09 19:52）**：v6 裁决仅覆盖 `23b7442`；最终裁决见 `final-verdict-v7b.md`。

- 任务：t43 — 复核 v6b 报告修正
- 复核对象：`/tmp/powlshaw-audit-final-report-v6.md`（118 行）与同名 `.sha256` sidecar
- attempt：`27734e18-6902-43dd-834c-3b4b6147a399`
- 结论：**PASS，放行 v6 终态 docs 更新与 frozen-pre-a 收口**

四阻断项 F-1/F-2/F-3/F-4 均已按验收修正；patch、clean SHA、代码与门禁证据零变化。仅报告在 `/tmp` 修改，未改源码/docs。

## 1. 逐项核验

### 1.1 sidecar 与报告完整性
- 报告 sha256（实测）：`3140596d1da70ab5835b2fce7805c1e62d32d21d9040fdd4bcd18f4779115786`。
- sidecar `/tmp/powlshaw-audit-final-report-v6.md.sha256` 内容：`3140596d…  powlshaw-audit-final-report-v6.md`，与实测完全一致；118 行，mtime 19:16:35。
- F-3：§1:6 记录前一版实际 sha `fc8abacc…`、t41 上报的 `f6008410…` 为写入完成前草案；v6b 自身 sha 只放 sidecar，无自引用。链条可核：旧版实际 `fc8abacc`（t42 实测）→ v6b `3140596d`（sidecar），无循环。

### 1.2 F-1 P6 三项
§6.1（:71-75）恢复：
- `queries/salon.ts:320` `hasAnthologyBundle: cards.length >= 3` 与契约 `referencedWorks.length >= 3` 口径差异，锚点 `/tmp/powlshaw-audit-fix-r6.md`。
- `server/salon/write.ts` create/update/delete 缺 `revalidateSalonTags`，锚点同上。
- `queries/salon.ts:921/:936/:954` 为 `'use cache'` 无 `cacheLife("minutes")`。
HEAD 对照：`salon.ts:320` 仍为 `cards.length >= 3`；`:921/:936/:954` 均 `use cache` 且文件无 `cacheLife`；`write.ts` grep 无 `revalidateSalonTags`。P6 三项真实且已列出。

### 1.3 F-2 UI 16 条与软 404
§6.2（:77-100）给出 16 条精确清单：`/_specimen`、`/about`、`/login`、`/register`、`/reset-password`、`/specimen`、`/specimen/wheel/1…10`，与 `state-core.md:37-55` 逐行一致；注明 hash-only、PENDING_UI_HANDOFF fail-closed、不是已修复；软 404 保留在 :100。

### 1.4 F-4 BUILD_ID 证据标签
§3:32-33 改为「日志未单列 BUILD_ID」「build-2.log/build-3.log 仅记退出码，未记 BUILD_ID」；§8:118 标签为 `build-2.log`（exit 0）、`build-3.log`（exit 0；两者均未记 BUILD_ID）。日志实测 `build-2.log:140 BUILD2_EXIT:0`、`build-3.log:140 BUILD3_EXIT:0`，无伪造 BUILD_ID。

## 2. patch / HEAD / 代码不变性
- Patch sha256：`b990a05bf32ac5ccb76b521a57540c7d27f5aad7a94291e29ec4a380aec38974`，19012 B，4 files；与 t41/t42 完全一致。
- core 与 clean-t28b HEAD 均 `23b74424e059a66eb5d149e63237f16917ca9c32`。
- clean 与 core `git apply --cached --check` 均 exit 0。
- 4 个 audit 文件 sha 不变：write `49bb2794…`、p6 test `89cb0cb1…`、csp `e3953965…`、r3b `4db50024…`。
- v6b 只改 `/tmp` 报告与 sidecar；docs/handoff/audit-v6/ 文件 mtime 未变（audit.patch 17:00、frozen-pre-a 18:38）。

## 3. 门禁证据仍成立（未重跑）
- `/tmp/powlshaw-verify-t41/` 日志未变：verify×2 `VERIFY1/2_EXIT:0`（2086/31）、CSP 31/31、R3B 8/8、db:fk 5/50/0、清洁库 5+69、build-2/3 `BUILD2/3_EXIT:0`。
- v6b 报告 §3 的门禁表与上述日志一致；本任务按要求不重跑。

## 4. 非阻断备注（请 docs 更新时顺手修正）
`docs/handoff/audit-v6/audit.patch` 实测 sha256 已是 `b990a05b…`（v4，19012 B），并非报告 §6.3:105 所写「仍为 v3c（dc443444…），待 captain 换 v4」。这不影响 v6b 四项验收，但 docs 更新时应把该行改为「audit.patch 已为 v4；final-report/final-verdict/frozen-pre-a 仍待更新」，避免重复替换。

## 5. acceptance 对照

| # | 验收项 | 结果 | 证据 |
|---|---|---|---|
| 1 | v6b 报告 sha 与 sidecar 一致；§6 含 P6 三项、16 条 PENDING 清单及软 404；§8 不再伪造 BUILD_ID | passed | sha 3140596d == sidecar；§6.1 三项、§6.2 16 条与 state-core 一致、§6.2 软 404；§8 build-2/3 仅 exit 0，日志 BUILD2/3_EXIT:0 |
| 2 | patch b990a05b… 未变、clean SHA 23b7442 与门禁结果仍成立，v6b 只改文档不改代码 | passed | patch sha/19012/4 同前；HEAD/clean 23b7442；两树 apply-check 0；4 文件 sha 不变；仅 /tmp 报告与 sidecar 变化 |
| 3 | F-3 解释可核（fc8abac→v6b 新 sha，无自引用），F-4 已改为退出码证据 | passed | §1:6 fc8abacc→3140596d（sidecar），无自引用；§8 改 exit 0 且日志有 BUILD2/3_EXIT:0 |
| 4 | pass 后放行 docs 更新与 frozen-pre-a 收口 | passed | verdict=PASS；docs 未由本轮改动，待 captain 按放行更新 |

## 6. 放行
F-1/F-2/F-3/F-4 全部 closed；v6b 报告可作为 v6 终态报告放行。允许更新 `docs/handoff/audit-v6/` 的 final-report/final-verdict/audit.patch 状态与 `frozen-pre-a.md` 收口；建议同时修正 §6.3 的 docs patch 过期表述。
