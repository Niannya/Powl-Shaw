# 破晓 V3 Rust 核心

在本目录运行 Cargo，以加载四个 Android 目标的 16 KiB 链接参数。工作区不包含 Tauri 命令或原生插件。

```powershell
cargo fmt --all -- --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
```

## 壳层接入顺序

1. 独占打开旧库前，分别对已发现的 `personal/library.sqlite` 与 `accounts/<scope>/account.sqlite` 调用 `ps_migration::migrate`。传入 `device` 或 `acct:<scope>`。迁移期间保持旧写入器关闭。每个分区的同卷 `migration/` 暂存快照、阶段回执和切换库。读取失败时保留原库，禁止用空库代替。切换成功后在凭据回调中调用 `ps_keystore::transfer`。回调返回 `Ok(false)` 记录需重登，返回错误可重试。
2. 未登录时用 `Partition::open` 打开个人库。登录后用 `Library::open` 加载指定账号。只向 UI 返回书架投影。封面字段 `cover:<assetId>` 由壳层解析为对应分区的缩略图资源，不向前端发送原书路径。
3. 在阻塞任务中执行导入、文件夹扫描、SQLite 清理、HTTP 与同步。导入时按原书字节计算身份，章节和全文索引在同一个事务提交。扫描针对指定文件夹的直接子文件。单本最多 512 MiB，ZIP 单项最多 32 MiB，解压总量最多 512 MiB。仅处理未加密的 Kindle 文本。桌面文件监听、移动文件授权和系统安全存储桥由原生层提供。
4. 每个账号独立创建 `ReaderHost` 与 `Reconciler`。共读会话使用边缘事件中的 `bookRef` 作为撤销键。启动、开书、回前台和断线重连使用 `ApiClient::status` 对账。收到 WebSocket 文本帧时调用 `frame`，恢复通知需重新对账。壳层同时关闭已显示的阅读视图并清空前端缓存。会话资源使用不透明键，页面沙箱仅允许 `allow-same-origin`。
5. `Journal::open` 仅用于个人库。设备写入者用 `Segment::new` 生成按摘要命名的对象，按顺序上传并保存前段摘要。下载端用 `replay` 校验，重复段幂等，缺段拒绝。用 `versions` 读取保留的各版记录，交给业务层处理选版。云盘目录创建、OAuth、调度和断网重试由调用方负责。WebDAV 与 S3 的根 URL 需包含目标目录或桶。
6. `Journal::export` 将个人记录和显式选择的原书写入流，使用 `restore_library` 恢复并从原书重建章节和 FTS。未附原书的条目等待重新关联。恢复按记录事务和逐书导入分步完成。设备路径和授权不进入归档。

## 契约测试

`ps_migration/tests/v2.json.gz` 是从旧版 `golden-store.ts` 冻结的三组测试输入，仅集成测试读取。生产匹配器只引用摘要。`legacy.sql` 来自旧版 `schemaStatements("device")`。更新共享契约时同步核对 `ps_migration/src/digests.rs`、`ps_api_client/src/routes.rs` 和前端端口类型。
