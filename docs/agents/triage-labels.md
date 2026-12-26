# 分诊标签

工单的 `Status:` 使用下表中的本地状态值。

| 技能角色          | 本地状态值        | 含义                           |
| ----------------- | ----------------- | ------------------------------ |
| `needs-triage`    | `needs-triage`    | 待维护者分诊                   |
| `needs-info`      | `needs-info`      | 等待补充信息                   |
| `ready-for-agent` | `ready-for-agent` | 需求已明确，可交给代理独立完成 |
| `ready-for-human` | `ready-for-human` | 需要人工处理                   |
| `wontfix`         | `wontfix`         | 决定不处理                     |
