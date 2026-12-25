# 破晓 V3 原生壳

本目录的根包为 `powlshaw-client`，移动库为 `powlshaw_client_lib`。它与 README 中的七个核心 crate 一起构建。桌面和 Android 的本地打包使用已有的 `../dist`。开发服务地址为 `http://127.0.0.1:1420`。

## 构建与检查

在本目录运行。Windows 需要 Cargo、MSVC、JDK 21、SDK 36、Build Tools 36.0.0、NDK 29，以及 x86_64 和 aarch64 两个 Rust Android 目标。先设置 JAVA_HOME、ANDROID_HOME 和 NDK_HOME。受限环境可将临时目录放在工作区内。

```powershell
New-Item -ItemType Directory -Force target/tmp | Out-Null
$env:TMP = (Resolve-Path target/tmp).Path
$env:TEMP = $env:TMP
$env:TMPDIR = $env:TMP
cargo fmt --all -- --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
cargo build --bin powlshaw-client
pnpm --config.verify-deps-before-run=false --filter @powlshaw/client tauri android build --debug --apk --target x86_64 --target aarch64
.\verify-android.ps1
node ../../../scripts/verify-v3-zero-demo.mjs target/debug/powlshaw-client.exe ../dist
```

- Windows 程序位于 `target/debug/powlshaw-client.exe`。
- Android 双架构包位于 `gen/android/app/build/outputs/apk/universal/debug/app-universal-debug.apk`。校验脚本使用独立的解包目录，检查包名、版本、两种 ABI、每个 LOAD 段、ZIP 对齐、签名和零演示规则。
- Debug 包采用调试签名。覆盖已安装的正式版需要原发布证书。release 构建读取 `POWLSHAW_KEYSTORE_FILE`、`POWLSHAW_KEYSTORE_PASSWORD`、`POWLSHAW_KEY_ALIAS` 和 `POWLSHAW_KEY_PASSWORD`。不可通过卸载旧版验证无损升级。
- iOS 的 Swift Package 由 macOS 上的 build.rs 链接，使用 Tauri 提供的 Swift API。保留旧版 Team、Bundle ID 和 Keychain Access Groups。需在 macOS 上实际编译，确认合并了 `Info.ios.plist` 及状态栏策略。

## 边界与验收

- `src/ipc.rs` 同时生成 AppManifest 和处理器。测试从 client-port.ts 逐项比对命令、顶层参数名和两端授权。新增命令需同步更新 capabilities。系统凭据、文件描述符和绝对路径不属于公开命令。
- 桌面页头有可见窗口按钮时使用自绘标题栏，窄窗和无页头视图恢复系统装饰。按钮适配依赖 AppShell 的三个 aria-label。前端接好自己的窗口事件后，应移除对应的捕获监听。
- Android 沿用 noBackupFilesDir，iOS 沿用 Application Support。先迁移已发现的库再加载分区。登录后只打开相应账号。psreader 仅通过不透明会话令牌提供资源。共读撤销使用独立连接处理，吊销后重新载入前端清空当前视图。
- 服务端 V3 的目录只有作品，没有完整的活动期次、赛道或序号。资料接口没有真实用户名、权限角色或作者主页名。客户端使用不透明账号范围标识，注册时从用户名推导主页名。部分统计和互动信息在上游未提供时显示空值或零。书友圈回复和点赞接口只支持摘录。需结合真实账号验收。
- WebDAV 和 S3 使用用户指定的 HTTPS 地址和系统保管的密钥。可选的原书分块同步只覆盖托管副本。冲突选版目前只对笔记内容提供本地或远端覆盖。Google Drive 和 OneDrive 已接入旧刷新令牌迁移，新授权和云端传输未接通。Android 支持目录选择与持续授权，桌面在读取书架时重扫目录。iOS 目录与持久链接、非 Android 系统查词、生物识别仍需原生适配。
- 还需分别做离线冷启动、同签名旧包覆盖升级、真机键盘与旋转、下架端到端时延、云盘往返和账号切换测试。静态对齐通过无法证明模拟器或真机上的运行表现。
