# 领域文档

破晓使用单一领域文档布局。探索代码前，先查阅根目录 `AGENTS.md`（含 `D76–D96`、2026-12-23 `v0.2.12+` 现网实态与全站去盲审/去剧透锁/无加密离线规则）、`docs/superpowers/specs/v6/00-master.md` 及相关模块规格（现网移动端 V1 参见 `docs/specs/mobile-app/spec.md`，已拍板的本地优先移动阅读器 V2 参见 `docs/specs/mobile-reader-v2/`）。

- 全仓术语表位于根目录 `GLOSSARY.md`（移动阅读器 V2 直白术语总表见 `docs/specs/mobile-reader-v2/design.md §2`）。工单、测试和设计提案沿用其中的术语，避免已弃用的同义词（如盲审封存、防剧透折遮、本地 SQLCipher 加密等）。遇到缺失概念时先核对现有用语，确有缺口再交由 `domain-modeling` 处理。
- 架构决策记录统一放在 `docs/adr/`。阅读与当前任务有关的记录。提案与已有决策冲突时，明确列出决策编号、冲突内容及重新讨论的理由。
- 术语表或决策目录尚未建立时直接继续。等术语或决策确定后再按需记录。
