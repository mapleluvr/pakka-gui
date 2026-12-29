# Pakka GUI 原生宿主

从仓库根目录运行以下检查。Cargo workspace 默认测试 `pakka-gui-host-core` 和 `pakka-gui-native`，需要对应平台的 Tauri v2 工具链。

```powershell
npm ci
npm run build
cargo test --manifest-path apps/tauri/Cargo.toml --locked
cargo test --manifest-path apps/tauri/src-tauri/Cargo.toml --lib --locked
cargo build --manifest-path apps/tauri/src-tauri/Cargo.toml --features custom-protocol --locked
npm run check -w @pakka/gui-tauri-bridge
npm test -w @pakka/gui-tauri-bridge
```

## Windows 开发验收

[原生验收驱动](../../tools/pakka-gui-ctl/README.md) 使用隔离的 Debug WebView2 实例进行页面操作、截图和宿主确认。默认构建使用系统弹窗，`dev-driver` 需要显式启用，Release 编译会拒绝该 feature。真实系统弹窗、系统 DPI 切换和正式安装入口按发行验收流程检查。[Windows 驱动验证记录](../../docs/verification/WINDOWS-DEV-DRIVER.md)

## GUI 接入

宿主通过 `frontendDist: "../../gui/dist"` 嵌入独立构建的 GUI。IPC capability 绑定本地 `main` 窗口。

```ts
import { createAutoGuiHost } from "@pakka/gui-tauri-bridge";

const { kind, host } = createAutoGuiHost();
```

1. `ping(endpoint)` 返回已验签的节点和 `FirstPin | VerifiedMatch | VerifiedReboot`。指纹取 SHA-256(SPKI DER)，节点 ID 取同一摘要前 16 个字节。宿主将 pin 原子保存到应用数据目录。
2. `parsePairUri(uri)` 返回限量、一次性句柄和供用户确认的节点、指纹及候选 origin。`exchange(id, endpoint)` 在选定 origin 校验 ping，交换配对码，校验签发响应的身份并将会话交给凭据仓。系统投递的配对链接通过 `shareDrain()` 获取条目，再用 `previewCapture(item.id)` 查看配对信息。
3. `request(nodeId, method, path, body?, identity?)` 和 `fetchAsset(nodeId, path, identity?)` 在绑定的 origin 上验签并注入 Bearer，返回 `{ status, bytes }`。调用方保留自己的 requestId 和回执，传输失败按未知结果核对。`stream(nodeId, path, onBytes, signal, identity?)` 逐块转发 SSE 原始字节。`identity` 可选，接受 `personId`、`serverId` 及与命令参数一致的 `nodeId`。这两项与会话的 `nodeId` 对应三个 `X-Pakka-*` 身份请求头。令牌过期会终止活动 SSE。
4. `revoke(nodeId)` 删除本机会话。`approveRotation(nodeId, oldFingerprint)` 以旧指纹作条件，撤销会话并解除旧 pin。新密钥对应新的 nodeId，须使用新配对码重新核验。
5. 浏览器使用 `createBrowserFallbackHost()`。每个实例拥有独立的内存凭据、pin 和配对句柄。签名校验依赖支持 Ed25519 的 Web Crypto；跨源访问遵循浏览器网络策略。

配对时确认的候选 origin 保存在 pin 的 `approvedEndpoints`。持有有效会话时，宿主只会将绑定切换至该集合内验签成功的同一节点。普通探针的观察记录独立保留。手工添加 origin 调用 `approveEndpoint(nodeId, endpoint)`，原生宿主显示操作系统确认框，再核验该节点身份。

Windows 原生壳使用当前 Windows 用户的 DPAPI（Data Protection API）加密保存登录授权，重开后核验节点身份、已批准端点和到期时间，再复用原授权。其他平台的原生壳仍使用内存会话仓，退出后需重新配对。核心的 `EncryptedFileVault::new(path, key)` 另支持有外部密钥提供者的宿主，使用 XChaCha20-Poly1305、随机 nonce、独立文件锁和同目录原子替换；调用方负责提供受保护的 32 字节密钥。

HTTP 局域网模式假设链路受信，适用于有加密保护的 P2P 隧道。签名覆盖协议定义的 ping 字段，Bearer 请求及响应的传输保密性依赖 TLS 或隧道。原生 relay 禁止重定向和自动重试。JSON 上限 8 MiB，资产 relay 上限 64 MiB，ping 上限 16 KiB。连接超时 5 秒，普通请求总超时和 SSE 读取空闲超时均为 30 秒。

## 桌面本机实例

原生桥的可选 `host.local` 提供环境检查、多 `PAKKA_HOME` 档案、启动并配对、优雅停机、日志尾部读取与系统目录选择。浏览器回退不提供该属性；移动端 IPC 的环境检查返回 `supported: false`，档案列表为空，目录选择返回空值，其余操作返回 `LOCAL_HOST_UNSUPPORTED`。

档案与 Node/CLI 覆盖配置原子保存到应用本地数据目录的 `local-host-v1.json`。首次启动发现用户目录的 `.pakka`、独立的 `PAKKA_HOME`，以及 Windows 上存在的 `%LOCALAPPDATA%/Pakka/E2E`。移除内置档案保存隐藏标记，移除普通档案仅删除登记；实例目录与 Session 数据始终保留。

启动先查本机私密控制通道与已签名 ping，已运行则接管。未运行时检查默认与配置指向的全部 dataDir，维护门禁、恢复 hold 与未确认的 opening 状态都会阻断启动。固定发行版优先校验 `active-release.json` 的入口 SHA-256，失败不回退到全局 CLI。首次初始化要求已存在的工作目录，并通过进程 cwd 传递；实际参数只有 `--no-open`。Windows 使用独立进程组与隐藏窗口，Unix 使用新 Session；输出追加到 `logs/gui-host.log`，关闭 GUI 不结束后台实例。

私密控制请求固定使用 `X-Pakka-Pair-Control`，只连接 `127.0.0.1`，禁用代理与重定向。控制文件拒绝 symlink/reparse 路径、超限文件及非当前用户私有权限（Windows 检查 owner 与 DACL，Unix 检查 uid/mode/link count）。配对 URI 与控制密钥在 Rust 内处理，`Sessions::exchange` 验签后将 Bearer 放入宿主凭据仓（Windows 使用 DPAPI 持久化，其他平台使用内存仓）；前端只收到档案和 Fleet 身份。

旧版控制服务的 `local-status` 可能返回 403 或 404，此时通过 launcher 端口的签名 ping 接管并标记无法优雅停机。`local-stop` 的 403/404 返回 `LOCAL_STOP_UNSUPPORTED`，不会终止进程。启动等待最多 25 秒，停机等待最多 15 秒；超时返回 `TRANSPORT_OUTCOME_UNKNOWN`，需重新探测原实例。每个档案串行处理启动和停机，进程等待期间不持有全局 Sessions 锁。

回归使用临时目录与系统分配的回环端口运行 Node mock daemon，覆盖签名、自动配对、授权 relay、端口变化重新授信、旧版 403/404、残留控制文件选择与优雅停机。不会连接用户正在运行的实例。

## 深度链接和系统分享

- 桌面和移动宿主均注册 `pakka://`，冷启动和运行中都可接收链接。文件引用通过可重复的 `file=<编码后的 content:// URI>` 参数传递，文本、标题和 URL 通过 `pakka://share?text=…&title=…&url=…` 的 URL 编码查询字段投递。应用收到系统输入后只入队，分享目标由用户确认。
- `shareDrain()` 按接收顺序返回快照，`receivedAt` 为 Unix 毫秒，有文件时 `files` 按分享顺序列出 URI。消费完成后调用 `shareAck(id)`。队列有界保留最近条目，重复确认同一项安全；容量与消费回归见 [contracts.rs](crates/host-core/tests/contracts.rs)。
- Android 在 Tauri 生成项目中注册 支持 `ACTION_SEND` 和 `ACTION_SEND_MULTIPLE` 的 Activity，将分享转换为限定本包的 VIEW intent。iOS 通过自定义 scheme 接收。可在系统「快捷指令」中启用分享表单，接收文本或 URL，对输入执行 URL 编码，拼成 `pakka://share?text=<编码后的输入>` 后执行「打开 URL」。iOS 独立 Share Extension、移动端签名安装和设备验收属于发行装配。
