# RevocationHub 接入说明

B0 原型 2 通过一个名为 `global-v3` 的 SQLite Durable Object 处理撤书和恢复。只有 Worker 持有 DO 绑定。客户端只收取书目状态，收到 `restored` 后仍须向主站确认阅读权限。

## 服务端

- 在 Worker 和主站分别配置同一对独立密钥 `SUBSCRIPTION_SECRET`、`PUSH_SECRET`。各自至少使用 32 字节随机值，以相同的文本编码保存。Worker 端用 Wrangler secret 管理，密钥不得放入客户端或 `wrangler.jsonc`。
- 主站批量核验阅读权限后调用 [signSubscription](src/token.ts)，传入订阅密钥和 `{sub, scope, books, exp}`。使用不透明标识，`books` 按响应顺序给出 1–100 个互异的 bookRef，`exp` 为 Unix 秒，最长 300 秒。载荷上限 64 KiB。签名不隐藏载荷。
- 主站事务提交后，将 `{bookRef, status, revision}` 序列化一次，用 [signPush](src/token.ts) 对原始 JSON 字符串签名。通过 HTTPS 向 `POST /internal/revoke` 发送相同的 UTF-8 正文，头 `X-Revocation-Signature` 传签名函数返回的完整字符串。正文上限 4096 字节，允许时差 60 秒。超时重试时重新签名，保持相同 revision。
- `status` 仅接受 `taken_down` 或 `restored`。同一本书的每次变更必须增加 revision。HTTP 200 中 `applied: false` 表示已存有相同或更新的版本。确认成功只表示 Hub 处理了事件，不保证每台设备已经收取。
- `GET /health` 只检查 Worker 存活，不唤醒 DO。

## 原生客户端

通过支持自定义请求头的原生 WebSocket 发起 `GET /ws` 升级。用 `Authorization: Bearer <ticket>` 传票据，避免放入 URL。可选头 `X-Book-Cursors` 为 JSON 整数数组，顺序与票据中的 books 一致。例如 `[7,3]` 表示两本书分别只补推高于 7、3 的最新状态。省略时补推所有已存状态。

票据只在建连时校验，连接保持期间无须定时续票。退出、切换账号或订阅集合变化时关闭旧连接。重连时向主站批量对账并取得新票据。客户端按书忽略已处理版本。通道单向下发，客户端应用消息会触发关闭。

## 验证边界

[本地测试](../../tests/revocation-hub-v3.test.ts) 使用内存 SQLite、模拟的 WebSocket 和跨实例保留的标签、附件。每档 10 轮广播，计时覆盖签名、Worker 验签、DO 写入和本地接收。公网往返、真实休眠唤醒和设备停读耗时须在部署后另测。

预算假定每月 31 天、每天 1,000 名读者、每人 4 次对账及建连、阅读 30 分钟按 5 分钟合批、每天 20 次状态变更。其他站点流量和已有存储另计。核算依据见 [Turso](https://turso.tech/pricing)、[Vercel Hobby](https://vercel.com/docs/plans/hobby)、[Workers](https://developers.cloudflare.com/workers/platform/limits/) 和 [Durable Objects](https://developers.cloudflare.com/durable-objects/platform/pricing/)。
