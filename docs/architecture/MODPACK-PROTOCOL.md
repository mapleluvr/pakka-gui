# Pakka Node 远端连接与 Modpack 握手协议规范

本文说明 `pakka`（Node 服务端与客户端 SDK）与 `pakka-gui`（Fleet 引擎与原生宿主）之间的连接、认证与模组协商边界。线协议类型以公开包 `@pakka/protocol/gui` 为准，消费版本由 [package.json](../../package.json) 与锁文件固定；GUI 运行时解码见 [protocol.ts](../../packages/fleet/src/protocol.ts)，对应回归见 [protocol-endpoints.test.ts](../../packages/fleet/test/protocol-endpoints.test.ts)。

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
- **签名原文**：UTF-8 字节串 `pakka-ping-v1\n${nodeId}\n${bootId}\n${timestamp}`，使用节点 Ed25519 私钥签名，输出 `base64url` 字符串 `signature`。
- **响应结构**：HTTP 200，使用 `@pakka/protocol/gui` 的 `GuiNodePingResponse`。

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

- **请求与响应**：使用 `@pakka/protocol/gui` 的 `GuiTokenExchangeRequest` 与 `GuiTokenExchangeResponse`；成功响应为 HTTP 200，不写 Set-Cookie。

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
- **响应结构**：HTTP 200，使用 `@pakka/protocol/gui` 的 `GuiModpackManifest`；插件、WebUI facet 与资源分别由 `GuiModpackEntry`、`GuiModpackWebUiFacet` 和 `GuiModpackAsset` 描述。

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

## 5. 登录、界面与原工作的校对

「首页 → Modpack 模组对齐」说明当前连接是否支持联机校对。独立 Fleet 客户端同时报告清单、兼容判断与实际加载结果。浏览器从当前站点直接登录时，界面由该站点提供；缺少配对清单仍可核对对话。站点的 Content Security Policy（CSP，内容安全策略）若限制 Blob 脚本或样式，配对可成功而界面未加载：按条目检查异常，从原站点直接登录，或在支持该交付方式的独立客户端打开。

「对话操作 → 模组校对」只对当前登录、当前对话作答，独立于插件入口。界面未发布时仍可查看获准披露的操作、Session 存储要求和写入归属。已持有 Session 写入权、某个契约可写、本次操作获准是三个判断。只有存在未结工作时才显示该项续行支持。这里展示运行中服务的结果；关闭、接管与恢复前的检查由主机维护入口执行。

- 身份握手后的 `capabilities.features` 声明 `modAdmissionApi:1` 时，宿主按作用域创建独立的公开 `ExtensionClient`。先以 `admission(target, [])` 读取适用要求，再从该扩展实际发布的 `modOffers`、就绪 Backend 的代际与操作版本中选择交集。只在有匹配时发起带选择的第二轮。当前服务明确未提供校对与版本未知、请求失败分开呈现。
- 回答必须匹配服务器、本人、Session、Conversation、Agent key、profile 和 incarnation。选取前后修订不同、请求过期或迟到均不算通过。校对证明由 Client 持有，调用仍由服务端按当时版本、授权和目标裁定。原请求查询不要求取得新的写入资格。
- 同一登录、同一对话的两个入口各自校对。Client 在校对和有证明的调用中自动携带该实例的 `channel`。对话页重新核对不会替换独立页的选择；空选择只收回当前实例后续调用的资格。已进入处理器的保存可以跨过正常轮询，提交仍须通过实际授权与版本检查。宿主和作者都不复制证明、不拼装 `channel`。固定同批 Client 和 Protocol；旧服务不接受新协商时，保留获准的读取与原回执查询，禁止绕开校对重试受限写入。
- 进入目标、重读装配及可见窗口恢复焦点时核对，可见期间定期复核。重新校对只读取状态。撤权隐藏受限信息；换连接、换目标、卸载或关闭时清除相应观察。校对不可用时保留已加载的界面和仍获授权的读取、查询；发现本身失败时停止使用该作用域的发布，其他目标独立核对。

### 插件发现与挂载

同一身份的可见窗口定期核对。某次清单或列表未返回时，受影响的作用域暂停发布，每轮故障提示一次；成功后撤下该轮提示。任一来源已证实撤回、停用、换代、不兼容或身份不符时，释放对应发布、界面及其绑定。另一个来源暂缺也不能恢复该项。其余节点和目标按各自的结果工作。

- 只贡献 page、settings、custom 视图且没有常驻、材料交接、跨插件选择动作或回答图形出口的发布，可在原挂载上暂停。宿主隐藏视图并阻止焦点进入，撤回入口与路由，暂停宿主动作和服务调用（包括衍生目标）。取消原查询的采用；已交出的写入仍按原回执结算。暂停期间没有排队待补发的动作。
- 两侧清单重新就绪后，同一连接、目标和发布代次可恢复原挂载。需校对的调用继续由当前校对证明与主机逐次授权。其他类型的发布还绑定独立出口或浮层，按发布整体退场。
- 宿主管理自己的渲染容器、入口与公开调用端口。可信插件与宿主共享进程，宿主没有暂停第三方计时器、独立 Portal、外部网络或私有存储的能力。私稿由作者管理；原挂载保留不承诺在关闭页面、失权、插件自毁、重启或换代后恢复。

## 6. 同一份原生画布，两种入口

从 Git 检出构建作者 SDK 时，在仓库根依次运行 `npm ci`、`npm run build:sdk` 和 `npm pack ./packages/sdk --offline --ignore-scripts --pack-destination <已有的输出目录>`。使用目录参数确保归档含编译后的 `dist/`，检查 `./dom` 导出的 JS 和声明文件均存在。交付时核对归档本身的 SHA-256；归档包含源码，检出时应保留仓库规定的行尾。

API 2 的 `app` 和 `conversation` 可以指向同一组件。工作台从已发布的入口打开；对话从「对话操作 → 本对话插件功能」打开，也可固定常用入口。应用作用域只拿自己的绑定；对话页面始终使用服务绑定的精确 `target`。页面独立持有挂载，切到别页保留现场，关闭和换代按实例释放。

```ts
import { defineDomView } from "@pakka/gui-sdk/dom";
import type { UiAdmissionBinding } from "@pakka/gui-sdk";
import type { ExtensionServiceBinding } from "@pakka/client/extensions";

// 只声明这份 UI 实际支持的协议。缺省、空数组或无效声明不提供版本。
export const modOffers = [{ key: "drawing/mark", versions: [2] }];

export const Drawing = defineDomView<ExtensionServiceBinding & UiAdmissionBinding>(
  (root, { bindings, signal }) => {
    const canvas = root.ownerDocument.createElement("canvas");
    root.append(canvas);
    const update = () => {
      const state = bindings.admission?.getSnapshot();
      const ready = bindings.target && state?.phase === "checked" &&
        state.actions.some(a => a.action === "mark" && a.version === 2 && a.allowed);
      canvas.dataset.editable = ready ? "yes" : "no";
    };
    const off = bindings.admission?.subscribe(update);
    update();
    canvas.addEventListener("focus", update, { signal });
    return () => off?.();
  },
);
```

把 `@pakka/gui-sdk/dom` 打入作者自己的入口，`react` 保持 external。宿主共享运行时继续提供现有根模块、`/react` 和 `/icons`；将整个 SDK 设为 external 的构建器需要单独解析 `/dom`。挂载同步接收空根元素和 `{ ui, bindings, input, signal }`，监听与读取使用该 signal，订阅等同步返回清理函数。插件只观察自身操作的只读快照。丢失阅读资格时清除受限内容；写入前记下原目标与请求 ID，结果不明时通过绑定的 `operationByRequest` 查询。释放 UI 只结束挂载生命周期，已接纳操作仍以服务端回执为准。

每次新提交单独关联目标、输入与请求 ID。只有此次新请求的直接 `call` 收到明确的 `outcome: "denied"`，才能解除这一次的待核对状态。版本冲突（`CONFLICT`）应保留输入，提示用户刷新后再决定；用户选择重新提交时使用新 ID。超时、中止、丢回包、`unknown` 或查询未找到、查询被拒，都不能证明原提交未生效。重开后凭原编号核对，在当前权限内继续其他工作；不得把查询失败变成自动重发。

## 7. 草稿交接与本地选区动作

用户从 Composer 的「输入方式 → 从…取材」出发时，GUI 绑定这份草稿，打开已挂载的来源页。离开该页另选对话，原选择不跟过去。工作台里的「分享到草稿」始终先选已打开的接收对话。两条路共用同一张宿主预览：对象与选区、说明、版本、本人、目的主机、目标和副本或引用。颜色分析单独确认，既不需要接收对话，也不会把材料上传给主机。

### 7.1 选择和贡献

使用 GUI API 2、`scope: "app"`、`slot: "page"`。以下示例在来源 webui 入口导出声明；`view` 是自己的已注册页面 id。API 为可选，旧版宿主仍可使用独立编辑。将 `/handoff`、`/receiver` 这类构建时子路径打进消费方，沿用第 6 节的共享运行时。

```ts
import type { UiHandoffBinding, UiMaterial } from "@pakka/gui-sdk";
import { defineDomView } from "@pakka/gui-sdk/dom";
import { mountSelectionControls } from "@pakka/gui-sdk/handoff";

export const materialSource = { version: 1, view: "studio" } as const;
export const Studio = defineDomView<{ handoff?: UiHandoffBinding }>(
  (root, { bindings, ui, signal }) => {
    const selection = bindings.handoff?.selection(ui, signal);
    if (!selection) return; // 独立编辑和查看仍可用
    const controls = document.createElement("div");
    root.append(controls);
    const release = mountSelectionControls(controls, selection);
    // 接入作者自己的异步裁切：开工先清空，完成后只投递最后仍有效的局部。
    let turn = 0;
    async function changed(crop: () => Promise<UiMaterial>) {
      const version = ++turn;
      selection.replace(null);
      const material = await crop();
      if (!signal.aborted && turn === version) selection.replace(material);
    }
    // 将 changed 接到编辑器的选区、说明和版次事件。
    return release;
  },
);
```

自绘控件用 `getSnapshot()` 的 `ready / picking / actions` 和 `subscribe`，分别调用 `open()` 或 `open(id)`。两者都只向宿主请求审阅。可用材料为已裁 PNG（`region` 是原图像素 x、y、width、height，宽高与裁图一致）或 UTF-8 纯文字（无 region）。每项最多 192 KiB；说明不超过 512 个 UTF-16 码元。resource 稳定，revision 随图、范围和说明变化更新，改回原样仍分配新版；两者为 1–128 位字母、数字和 `.:_-`。宿主只接收局部的独立副本，不用工作路径或原图 URL。

独立动作入口导出 `selectionActions`（`readonly UiSelectionAction[]`），每项给出 `version:1, id, title, order?, accepts:"image/png", result:"swatches"`。按 order 和稳定身份呈现。动作收到 `run({bytes,region,signal})`，只含授权的局部、范围和生命周期，返回一至十二个 `#RRGGBB` 色块组成的 `{swatches}`。调用前后复核两端当前 webui 代和身份；撤回、换选区、旧结果迟到都不覆盖当前画面。没有可用动作仍能分享。只装配受信代码；窄接口不提供同源代码沙箱。

### 7.2 接收与查证

- **用户决定前。** 宿主在服务宣告 `materialApi:1` 后使用公开 Client。只以精确目标和来源标识取得 `materials.head` 的不透明比较值，本机预览不传内容。由宿主从实际发布和挂载绑定 extension、generation 与视图生命周期。旧服务、无写入协调能力、条件过期时不进入上传。
- **用户决定后。** `@pakka/gui-sdk/receiver` 的 `createReceiptReview({signal,submit})` 由受信接收者构造，`choose(mode)` 和一次性的 `confirm()` 可接到不同视图。完整面板和原像素接收板订阅同一状态，未确认、关闭后均不重试。此对象不交给来源或动作。主机先在本设备记录交接号和独立发布号，以原 head 条件发布；分段读取、核对 SHA-256、长度、版次、范围与权限，再按原草稿作一次条件接收。切换视图、改后又改回、跨窗口竞写均需重新预览。
- **本设备。** 节点、本人、原生 Session、Conversation、key、profile 与 incarnation 隔离一份记录；另核对编辑器实例、编辑修订与共享存储版本。使用 Web Locks 串行更新，单次替换一条本机存储值提交材料和回执。确认保存的草稿含本机明文；移除最后一项仍可重开原文，后续编辑或确认送达结束原文同步，回执保留。可证无材料时，缺锁、初次存储配额不足只影响交接；状态不可读或冲突时仍可编辑和核对，禁止盲发。发送待核、已送达但未作答、同文新稿的保护仍归原 Composer。
- **持有与发送。** 快照按接收域权限独立读取。引用仅留定位、说明及核对信息；每次打开重新获准。可见面板每十秒及焦点恢复时按同一编辑器共享一次目标核对，逐个引用核对原句柄和来源代；同版有效时保留已解码内容。隐藏或关闭即释放预览，过期、来源退出发布或核对失败时只收回受影响内容。新核对取代旧结果，不能延长未确认的展示期限。关闭来源页不撤回已接收的引用。失权、换代、资源更新、新登录、重启或发布后最长十分钟都可能使引用不可读。材料仍在时，Enter、发送、Steering、Follow-up 和命令都不暗中忽略材料；移除后才可另行提交文字。分享、接收与读取不授权发送给模型。
- **原操作。** 直接发布收到明确拒绝，仅结束此次尝试。失联、版本冲突的后续查询、未知或没有回执都不能通过重发解决。「查原交接」按原目标核对接收及当前是否仍有材料，必要时只查原发布。Client 按原 requestId、目标和当前登录查询，GUI 复核主体、服务与精确目标。引用过期停止取用内容；服务仍能按当前读权披露发布记录时，可确认「主机已收到材料，本机尚无接收回执」。失权、换登录、服务重启或查不到原记录时保持未知。核对不读取内容、不补做接收。已移除的内容不因核对而恢复。
