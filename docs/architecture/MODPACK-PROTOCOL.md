# Pakka Node 远端连接与 Modpack 握手协议规范

本文档定义 `pakka`（Node 服务端与客户端 SDK）与 `pakka-gui`（Fleet 引擎与原生宿主）之间的精确线协议契约。

## 1. 持久节点身份（Node Identity）

每个 Pakka Node 数据目录在首次启动时生成并持久化 Ed25519 密钥对（使用 Node 内置 `node:crypto`，存储于私有权限文件，不包含模型或用户凭据）：

- `publicKey`：SPKI DER 的标准 Base64 编码字符串。
- `fingerprint`：`"ed25519-sha256:" + sha256Hex(spkiDerBytes)`（64 位小写十六进制）。
- `nodeId`：`"node_" + base64url(sha256(spkiDerBytes).subarray(0, 16))`（确定性派生自公钥，重装前跨重启恒定）。
- `bootId`：每次进程启动随机生成的 UUID（对应单次进程生命周期）。
- `serverId`：保留现有字段（可等于 `bootId`）以兼容既有 v1 调用方；`PocketHelloResponse` 在保留既有字段的同时新增可选或正式字段 `nodeId`、`bootId`、`fingerprint`、`displayName`。

## 2. 节点探针与签名验真（Server List Ping）

### `GET /pakka-webui/ping`

- **认证**：免登录只读探针；单响应体上限 16 KiB；`Cache-Control: no-store`。
- **CORS**：返回 `Access-Control-Allow-Origin: *`（不附带 `Access-Control-Allow-Credentials`），支持独立 GUI 与健康探测并发测速。
- **签名原文**：UTF-8 字节串 ``pakka-ping-v1\n${nodeId}\n${bootId}\n${timestamp}``，使用节点 Ed25519 私钥签名，输出 `base64url` 字符串 `signature`。
- **响应结构（`GuiNodePingResponse`，HTTP 200）**：

```ts
export interface GuiNodePingResponse {
  readonly kind: "pakka.node.ping";
  readonly schema: 1;
  readonly nodeId: string;
  readonly bootId: string;
  readonly serverId: string;
  readonly displayName: string;
  readonly fingerprint: string;
  readonly publicKey: string;
  readonly timestamp: number;
  readonly signature: string;
  readonly protocol: {
    readonly pocketVersion: number;
    readonly pocketMin: number;
    readonly pocketMax: number;
    readonly webuiServiceApi: number;
    readonly extensionRpcApi: number;
    readonly uiApiSupported: readonly number[];
  };
  readonly summary: {
    readonly personalMode: boolean;
    readonly extensionCount: number;
  };
}
```

## 3. 免 Cookie 设备会话通道与配对（Bearer Transport & Pairing）

### 3.1 双栈认证规则（`apps/webui/src/http.ts`）

1. **Bearer 模式（独立 GUI / Tauri 原生客户端）**：
   - 请求携带 `Authorization: Bearer <secret>`（43 字符 `base64url` 会话令牌），且不依赖 `Cookie` 头认证。
   - 服务端调用 `people.authenticate(secret)` 验证会话权限。
   - 因 `Authorization` 头不会由浏览器跨站自动夹带，Bearer 请求免除 `pakka_csrf` Cookie 双重提交检查与同源 `sentOrigin === origin` 限制；当请求含 `Origin` 头时，服务端回显 `Access-Control-Allow-Origin: <Origin>`、`Vary: Origin`（严禁返回 `Access-Control-Allow-Credentials: true`），并处理 `OPTIONS` 预检（允许 `Authorization, Content-Type, X-Pakka-Person, X-Pakka-Server, X-Pakka-Node`）。
   - SSE 观察流（`/pakka-webui/events` 等）、资源/内容下载与插件静态资源读取均同样支持 `Authorization: Bearer <secret>`。
2. **Cookie 模式（节点内置同源网页兜底）**：
   - 未携带 `Authorization` 头时，严格保持现有 `pakka_pocket`（`HttpOnly; SameSite=Strict`）+ `pakka_csrf` + `boundary()` 同源 `Origin` / `Sec-Fetch-Site` 校验，行为零退化。

### 3.2 令牌签发端点 `POST /pakka-webui/token-exchange`

- **请求体（`GuiTokenExchangeRequest`）**：

```ts
export interface GuiTokenExchangeRequest {
  readonly kind: "session" | "invite" | "pair";
  readonly token: string;
  readonly name?: string;
  readonly deviceName?: string;
}
```

- **响应体（`GuiTokenExchangeResponse`，HTTP 200，不写 Set-Cookie）**：

```ts
export interface GuiTokenExchangeResponse {
  readonly kind: "pakka.token.issued";
  readonly sessionToken: string;
  readonly expiresAt: number;
  readonly nodeId: string;
  readonly bootId: string;
  readonly serverId: string;
  readonly fingerprint: string;
  readonly person: PocketPerson;
}
```

- 无效、过期或已消费的一次性配对码返回 HTTP `401`（`UNAUTHORIZED`）。

### 3.3 配对码生成与 CLI `pakka pair`

- **配对 URI 标准格式**：
  `pakka://pair?v=1&node=<nodeId>&fp=<fingerprint>&token=<pairToken>&ep=<encodedUrl1>&ep=<encodedUrl2>&name=<encodedDisplayName>`
- **一次性配对码约束**：默认有效期 300 秒（5 分钟，可配置范围 30s–900s），单次原子消费后立即失效，单节点并发待消费配对码上限为 8 个。
- **服务端能力**：Owner 身份可通过 RPC / 管理接口签发配对信息（含 `uri`、`pairToken`、`expiresAt`、自动探测的候选端点列表与 PNG `data:image/png;base64,...` 二维码）。
- **CLI 命令 `pakka pair`（由 `apps/webui/src/launcher.ts` 承接）**：
  - 连接或读取目标实例，枚举本机回环、局域网 IPv4 与虚拟网卡（如 EasyTier `10.x.x.x` / Tailscale `100.x.x.x`）可达地址，在终端输出 UTF-8 二维码图形、可复制的 `pakka://pair?...` URI 与结构化 JSON（支持 `--json` 标志便于自动化测试验证）。

## 4. Modpack 清单与逐插件 ABI 协商

### 4.1 `GET /pakka-webui/modpack`

- **认证**：需有效 `Bearer` 或同源 `Cookie` 会话（任意已登录成员可读实例级模组清单，具体 Conversation 调用仍在执行时做资源级 `people.check`）。
- **响应结构（`GuiModpackManifest`，HTTP 200）**：

```ts
export interface GuiModpackAsset {
  readonly path: string;
  readonly sha256: string;
  readonly bytes: number;
  readonly contentType: string;
}

export interface GuiModpackWebUiFacet {
  readonly uiApi: number;
  readonly runtime: string;
  readonly entryAsset: string;
  readonly styleAssets: readonly string[];
  readonly bundleSha256: string;
  readonly assets: readonly GuiModpackAsset[];
}

export interface GuiModpackEntry {
  readonly id: string;
  readonly version: string;
  readonly generation: string;
  readonly enabled: boolean;
  readonly state: "loading" | "ready" | "unknown" | "disabled";
  readonly facets: {
    readonly backend: boolean;
    readonly agent: boolean;
    readonly client: boolean;
    readonly webui: GuiModpackWebUiFacet | null;
  };
  readonly metadata?: ExtensionMetadata;
  readonly interfaces: readonly ExtensionInterface[];
}

export interface GuiModpackManifest {
  readonly kind: "pakka.node.modpack";
  readonly schema: 1;
  readonly nodeId: string;
  readonly bootId: string;
  readonly serverId: string;
  readonly extensions: readonly GuiModpackEntry[];
}
```

### 4.2 客户端协商分类规则（`ModpackNegotiator`）

针对 `GuiModpackManifest.extensions` 中的每一项，客户端结合自身宿主能力（`supportedUiApis = [1, 2]`, `supportedRuntimes = ["react19-astryx0.7.15"]`）判定：

1. `disabled`：`!entry.enabled || entry.state === "disabled"`。
2. `server-only`：`entry.facets.webui === null`（仅提供后端/Agent 能力，无需装载前端 bundle，状态视为完全正常）。
3. `compatible`：`entry.facets.webui !== null` 且 `uiApi` 与 `runtime` 均在客户端支持集合内。
4. `degraded-ui-unsupported`：`entry.facets.webui !== null` 但 `uiApi` 或 `runtime` 不匹配——**仅隔离降级该插件的 UI 装载**，在模组面板明确标注不兼容原因（如 `requires uiApi 3`），绝不阻断整台节点的连接、核心会话或其他兼容插件！

### 4.3 内容寻址插件缓存（`ContentAddressedBundleStore`）

- 客户端以每个静态资源的 `sha256`（64 位小写 hex）作为唯一缓存键。
- 下载任意插件 JS/CSS 字节后，必须重新计算 `SHA-256` 并与 `GuiModpackAsset.sha256` 比对一致后方可入库或执行；摘要不匹配立即拒绝装载并记录安全告警。
- 实例化前端模块时，将同插件已校验通过的相对资源映射为受控 `Blob` URL，而裸模块说明符（`react`、`@astryxdesign/core`、`@stylexjs/stylex`、`@pakka/webui-sdk`、`@pakka/gui-sdk`）直接解析至宿主 Import Map 单例。
