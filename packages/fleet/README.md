# @pakka/gui-fleet

`FleetConnectionManager` 供受信 GUI 宿主使用。通过 `nodeId` 操作连接，后台节点与当前焦点各自保留工作区。插件只接收宿主为它绑定的能力。宿主私有的 manager、vault、配对 URI 和原始签发响应应留在宿主边界内。

```ts
import {
  EndpointRegistry,
  FleetConnectionManager,
  MemoryTokenVault,
  ModpackNegotiator,
} from "@pakka/gui-fleet";

const registry = new EndpointRegistry({ fetch, subtle: crypto.subtle, concurrency: 4 });
const fleet = new FleetConnectionManager(registry, new MemoryTokenVault(fetch), fetch);
await fleet.pair(uri); // 消费一次性码，签发凭据进入 vault
const route = await fleet.connect(nodeId);
const manifest = await fleet.modpack(nodeId);
const result = new ModpackNegotiator().negotiate(manifest, route.ping.protocol);
```

- 从未配对的节点可用 `registry.register({ nodeId, alias, endpoints })` 登记并探测。首次信任检查公钥派生的 `nodeId`。扫码或恢复持久记录时传入 `pinnedFingerprint`。宿主可从 `registry.list()` 读取当前端点与指纹，另行保存。`approveFingerprintRotation` 是显式人工授权，绑定同一逻辑节点与新指纹。换钥后须重新取得匹配指纹的凭据。
- `connect` 校验签名并按 RTT 选路。选路及发送配对码或会话令牌进行交换前，签名时间戳与本地时间的偏差须在 `maxAgeMs` 内（默认 300000 毫秒，可注入 `now`）。每个节点维护有界的已退役 `bootId` 历史，仅淘汰已跨过双向时钟偏差窗口的记录；容量与满载行为见 [tofu.ts](src/tofu.ts) 和 [connection-regressions.test.ts](test/connection-regressions.test.ts)。`get` 在收到完整响应前发生传输错误时重新选路一次。有限响应默认上限 32 MiB，清单及插件资源使用更小的专属上限。`text/event-stream` 保持流式读取。`mutate` 发送原 `requestId`，传输错误保留 `unknown` 回执。宿主查询服务端原回执后调用 `workspaces.resolveReceipt(key, requestId)`。`workspaces.set` 仅更新草稿、标签及滚动位置。保存含旧回执的快照也不会改变待核对状态。收件箱的 `markRead(target, id)` 和 `dismiss(target, id)` 使用事件的节点、会话、对话定位目标。节点级事件可简写为 `nodeId`。
- `TokenVault.storeToken` 的第五个参数 `personId` 来自已核对身份的签发响应，须与凭据一起保存。`fetchAuthorized` 校验节点和指纹并从同一凭据记录注入 `Authorization` 和 `X-Pakka-Person`。Fleet 为请求设置当前路由的 `X-Pakka-Server` 和 `X-Pakka-Node`。原生宿主应在原生边界完成授权头注入。浏览器内存实现使用 `credentials: "omit"` 与 `redirect: "error"`。v1 的签名覆盖身份、启动 ID 和时间戳。Bearer 传输的机密性及对主动转发的防护依赖 HTTPS 或受保护的网络通道。
- 同一个 `ContentAddressedBundleStore` 可以跨节点复用。`load(asset, fleet.assetSource(...))` 核验下载及存储命中字节。通过 `BundleStorage` 接入 IndexedDB 或原生存储。`materialize(facet, source, blobHost)` 生成入口及样式 URL，挂载结束调用返回值的 `dispose()`。JS 的相对字面量导入仅能指向清单内资源，裸包名与子路径交给 Import Map。循环 Blob 模块图和计算式动态导入会产生显式错误。CSS 的相对 `@import` 和 `url(...)` 按所在样式表的目录解析，递归核验清单内的样式和资源，再转换为 Blob URL。纯片段引用（如 `#local`）保持原样，清单内资源的片段随 Blob URL 保留；HTTP(S)、协议相对、data、blob URL 及根路径引用均以 `external-asset-reference` 拒绝。

资源物化先并行下载并核验、解析依赖图，检测循环并形成拓扑顺序后，再自底向上创建 Blob。共享依赖复用同一图节点；下载/解析失败会等待已启动分支收尾，发布阶段失败会回收已经创建的 URL，成功后的资源由 `dispose()` 释放。

在仓库根目录运行 `tsc -p packages/fleet/tsconfig.json` 后执行 `node --test packages/fleet/test/*.test.ts`。用例通过公开包入口加载编译产物，并以临时回环端口模拟独立 Pakka 节点及同一节点的多个网络路径。
