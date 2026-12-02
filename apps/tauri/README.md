# Pakka GUI 原生宿主

从仓库根目录运行以下检查。Cargo workspace 默认只测试 `pakka-gui-host-core`。壳层单独构建，需要对应平台的 Tauri v2 工具链。

```powershell
cargo test --manifest-path apps/tauri/Cargo.toml --locked
cargo test --manifest-path apps/tauri/src-tauri/Cargo.toml --lib --locked
cargo build --manifest-path apps/tauri/src-tauri/Cargo.toml --features custom-protocol --locked
npm --prefix apps/tauri/bridge ci
npm --prefix apps/tauri/bridge run check
npm --prefix apps/tauri/bridge test
```

## GUI 接入

宿主默认加载 `shell/index.html`，提供可独立构建的壳。集成 Workbench 时将 `frontendDist` 指向按其公开 URL 布局生成的本地页面目录。IPC capability 绑定本地 `main` 窗口。

```ts
import { invoke, Channel } from "@tauri-apps/api/core";
import { createTauriNativeHost } from "@pakka/gui-tauri-bridge";

const host = createTauriNativeHost({
  invoke,
  channel(receive) {
    const channel = new Channel<number[]>();
    channel.onmessage = receive;
    return channel;
  },
});
```

1. `ping(endpoint)` 返回已验签的节点和 `FirstPin | VerifiedMatch | VerifiedReboot`。指纹取 SHA-256(SPKI DER)，节点 ID 取同一摘要前 16 个字节。宿主将 pin 原子保存到应用数据目录。
2. `parsePairUri(uri)` 返回限量、一次性句柄和供用户确认的节点、指纹及候选 origin。`exchange(id, endpoint)` 在选定 origin 校验 ping，交换配对码，校验签发响应的身份并将会话交给凭据仓。系统投递的配对链接通过 `shareDrain()` 获取条目，再用 `previewCapture(item.id)` 查看配对信息。
3. `request(nodeId, method, path, body?, identity?)` 和 `fetchAsset(nodeId, path)` 在绑定的 origin 上验签并注入 Bearer，返回 `{ status, bytes }`。调用方保留自己的 requestId 和回执，传输失败按未知结果核对。`stream(nodeId, path, onBytes, signal, identity?)` 逐块转发 SSE 原始字节。`identity` 可选，仅接受 `personId` 和 `serverId`。这两项与会话的 `nodeId` 对应三个 `X-Pakka-*` 身份请求头。令牌过期会终止活动 SSE。
4. `revoke(nodeId)` 删除本机会话。`approveRotation(nodeId, oldFingerprint)` 以旧指纹作条件，撤销会话并解除旧 pin。新密钥对应新的 nodeId，须使用新配对码重新核验。
5. 浏览器使用 `createBrowserFallbackHost()`。每个实例拥有独立的内存凭据、pin 和配对句柄。签名校验依赖支持 Ed25519 的 Web Crypto；跨源访问遵循浏览器网络策略。

原生壳默认使用内存会话仓，退出后需重新配对。核心的 `EncryptedFileVault::new(path, key)` 支持有外部密钥提供者的宿主。它使用 XChaCha20-Poly1305、随机 nonce、独立文件锁和同目录原子替换。调用方负责从受保护的密钥来源提供 32 字节密钥。

HTTP 局域网模式假设链路受信，适用于有加密保护的 P2P 隧道。签名覆盖协议定义的 ping 字段，Bearer 请求及响应的传输保密性依赖 TLS 或隧道。原生 relay 禁止重定向和自动重试。JSON 上限 8 MiB，资产上限 32 MiB，ping 上限 16 KiB。连接超时 5 秒，普通请求总超时和 SSE 读取空闲超时均为 30 秒。

## 深度链接和系统分享

- 桌面和移动宿主均注册 `pakka://`，冷启动和运行中都可接收链接。文件引用通过可重复的 `file=<编码后的 content:// URI>` 参数传递，文本、标题和 URL 通过 `pakka://share?text=…&title=…&url=…` 的 URL 编码查询字段投递。应用收到系统输入后只入队，分享目标由用户确认。
- `shareDrain()` 按接收顺序返回快照，`receivedAt` 为 Unix 毫秒，有文件时 `files` 按分享顺序列出 URI。消费完成后调用 `shareAck(id)`。队列保存最近 32 项，重复确认同一项安全。
- Android 在 Tauri 生成项目中注册 支持 `ACTION_SEND` 和 `ACTION_SEND_MULTIPLE` 的 Activity，将分享转换为限定本包的 VIEW intent。iOS 通过自定义 scheme 接收。可在系统「快捷指令」中启用分享表单，接收文本或 URL，对输入执行 URL 编码，拼成 `pakka://share?text=<编码后的输入>` 后执行「打开 URL」。iOS 独立 Share Extension、移动端签名安装和设备验收属于发行装配。
