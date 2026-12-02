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
- `connect` 和 `get` 探测验证签名、按 RTT 选路。`get` 在传输错误后尝试一次重新选路。`mutate` 发送原 `requestId`，传输错误保留 `unknown` 回执。宿主查询服务端原回执后调用 `workspaces.resolveReceipt(key, requestId)`。当前进程内切换节点保留草稿、标签、滚动位置及待核对回执。
- `TokenVault.fetchAuthorized` 负责向经过验证的地址发起请求，并校验凭据绑定的节点和指纹。原生宿主应在原生边界完成授权头注入。浏览器内存实现使用 `credentials: "omit"` 与 `redirect: "error"`。v1 的签名覆盖身份、启动 ID 和时间戳。Bearer 传输的机密性及对主动转发的防护依赖 HTTPS 或受保护的网络通道。
- 同一个 `ContentAddressedBundleStore` 可以跨节点复用。`load(asset, fleet.assetSource(...))` 核验下载及存储命中字节。通过 `BundleStorage` 接入 IndexedDB 或原生存储。`materialize(facet, source, blobHost)` 生成入口及样式 URL，挂载结束调用返回值的 `dispose()`。JS 的相对字面量导入仅能指向清单内资源，裸包名与子路径交给 Import Map。循环 Blob 模块图和计算式动态导入会产生显式错误。样式资源按原始已校验字节提供。

在仓库根目录运行 `tsc -p packages/fleet/tsconfig.json` 后执行 `node --test packages/fleet/test/*.test.ts`。用例通过公开包入口加载编译产物，并以临时回环端口模拟独立 Pakka 节点及同一节点的多个网络路径。
