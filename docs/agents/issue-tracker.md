# 本地 Markdown 工单

每项功能使用一个 `.scratch/<feature-slug>/` 目录。发布工单时直接写本地文件，读取工单时按路径或功能目录内的编号查找。正式规格仍以 `docs/superpowers/specs/v6/` 为准。

- `spec.md` 记录该功能的需求与验收条件。
- `issues/NN-<slug>.md` 每张工单一个文件，编号从 `01` 开始。
- 在工单开头用 `Status: needs-triage` 记录初始分诊状态。状态值见 [分诊标签](triage-labels.md)。
- 讨论按时间顺序追加到工单末尾的 `## Comments` 下。

## Wayfinder 调研

在 `.scratch/<effort>/map.md` 维护 Notes、Decisions so far 和 Fog。每个问题单独写入 `issues/NN-<slug>.md`，用 `Type:` 标明 `research`、`prototype`、`grilling` 或 `task`。

用 `Blocked by: 01, 02` 记录依赖。所有前置问题标记为 `resolved` 后才能开始。按编号选取首个未解决、无阻塞且未认领的问题，先写入 `Status: claimed`。解决后在 `## Answer` 下追加结论，改为 `Status: resolved`，并在地图的 `Decisions so far` 中补充摘要和问题链接。
