# Pakka GUI 原生宿主契约（Tauri v2 & Native Bridge）

本文档定义 `apps/tauri/` 中 Rust 原生宿主（`pakka-gui-native`）与 TypeScript 桥接层（`@pakka/gui-tauri-bridge`）的能力边界与接口规范。

## 1. 设计目标

1. **跨网段无障碍直连**：在桌面（Windows / macOS / Linux）与移动端（Android / iOS）通过 Rust 原生 HTTP/SSE 客户端直连本机、局域网或 EasyTier P2P（如 `http://10.144.x.x:8854`）节点，绕过浏览器 WebView 的 CORS、HTTPS Mixed Content 与 Private Network Access 限制。
2. **TOFU（Trust On First Use）节点公钥指纹锁定**：首次配对或连接某 `nodeId` 时锁定其 `ed25519-sha256:<hex>` 指纹，并在 Rust 层直接用 Ed25519 公钥校验 `/pakka-webui/ping` 签名；若同一 `nodeId` 后续返回不同公钥指纹，立即硬阻断请求并要求用户显式人工复核。
3. **凭据零进入页面存储**：各节点的 `sessionToken`（Bearer 令牌）仅保存在原生安全凭据仓（支持加密持久化后端与内存隔离测试后端），前端 JS 仅以 `nodeId` 引用已授信会话，由原生层在出站请求自动注入 `Authorization: Bearer <token>`。本机托管自动配对的控制密钥与一次性 `pairToken` 全程驻留原生内存；远程节点手动粘贴 `pakka://pair` 链接时经闭合 ShadowRoot 组件一次性送入原生桥接并在换牌后立即擦除，`localStorage` / `sessionStorage` 零令牌留存。
4. **配对 URI 与系统分享队列**：解析 `pakka://pair?...` 深度链接与移动端系统 Share Sheet 投递载荷（文本、URL、文件引用），供 GUI 前台消费。

## 2. Rust 核心模块划分（`apps/tauri/src-tauri` 或 `apps/tauri/crates/host-core`）

为保证无 GUI 窗口环境下也能通过 `cargo test` 100% 验证核心逻辑，将纯宿主能力抽离为独立 Rust 库 crate `pakka-gui-host-core`，再由 Tauri 壳层薄封装为 `#[tauri::command]`：

1. `pairing`：严格解析与校验 `pakka://pair?v=1&...` URI（校验 `nodeId` 格式、`ed25519-sha256` 指纹格式、候选 `http/https` URL 规范性、一次性 `token` 长度边界）。
2. `tofu`：管理 `nodeId -> PinnedNode { nodeId, fingerprint, publicKeySpkiBase64, pinnedAt, alias, endpoints }`，并实现 `verify_ping_signature(ping_payload, expected_fingerprint)`（使用 `ed25519-dalek` + `sha2` + `base64` 完整校验 SPKI 公钥哈希与 `pakka-ping-v1\n...` 签名！）。
3. `vault`：定义 `CredentialVault` trait（提供 `MemoryVault` 与基于文件锁/系统凭据的受保护实现），支持 `store_token(node_id, token, expires_at)`、`get_valid_token(node_id, now_ms)`、`revoke_token(node_id)`；令牌绝不序列化进普通日志或 Debug 输出（实现自定义 `Debug` 脱敏，释放时自动零化）。文件持久化实现在共享读锁下读取有界密文并用 `SHA-256(ciphertext)` 匹配单条已验证解密缓存，未命中时直接解密同一份字节，保留磁盘改动/损坏的实时可见性、读取时的当前时间到期校验以及独占写锁协调。
4. `transport`：基于 `reqwest`（`rustls-tls`）实现有界 HTTP JSON/Binary 请求与分块 SSE 转发，自动从 `vault` 注入 `Authorization: Bearer <token>`，限制最大响应体积（默认 JSON 8 MiB、插件资产 relay 64 MiB）与连接超时。
5. `share_inbox`：有界 FIFO 队列，暂存来自系统 Share Sheet 或 Deep Link 的待投递项，支持幂等消费确认。容量与载荷形状由 [share_inbox.rs](../../apps/tauri/crates/host-core/src/share_inbox.rs) 和 [contracts.rs](../../apps/tauri/crates/host-core/tests/contracts.rs) 维护。

原生请求在网络等待前绑定当前登录身份，等待期间释放共享状态锁；返回后在修改状态或取得凭据前复核原 binding。撤销、忘记及重新配对会使旧操作失效，迟到的 ping 或 401 不得更新、撤销新登录，也不得借用其 token。此边界覆盖 RPC、资产与流准备；已发送请求继续遵循现有未知结果和原请求核对语义。

## 3. TypeScript 桥接包（`apps/tauri/bridge` — `@pakka/gui-tauri-bridge`）

提供运行时无关的 `GuiNativeHost` 接口及两种适配器：

- `createTauriNativeHost(ipc)`：对接 Tauri v2 IPC。
- `createBrowserFallbackHost(options)`：在纯浏览器 / PWA 开发预览下仅使用内存 `Map` 保管当次会话令牌（不写 `localStorage`），通过标准 `fetch` 工作，使 `apps/gui` 在浏览器与原生 App 中共享完全一致的调用代码。

原生客户端在用户退出登录时，以当前节点绑定调用 `session.logout`。节点确认后释放该节点的本机凭据。Windows 原生壳以当前用户的 DPAPI 加密持久化授权，正常关闭和重开后核验节点身份、已批准端点与到期时间，再复用授权；其他平台原生壳和浏览器回退使用内存凭据。服务端的其他有效授权各自保有独立 ID 和到期时间。

### 3.1 提供商登录交接

可选 `GuiNativeHost.openProviderLink` 引用当前节点、用户与服务器绑定、登录 ID、提供商、认证方式、通知类型与位置、可选子链接序号及原始地址的 SHA-256。原生命令 `gui_open_provider_link` 只接收这些引用。Rust 使用绑定中的会话向同一节点读取 `auth.state`，核对响应身份、原登录、活动阶段、通知位置、后续授权通知与地址摘要，交接前再次检查绑定。只允许有主机且无用户信息的绝对 HTTPS 地址。系统选择处理程序；WebView 没有通用 opener 权限，也不接管普通链接。

客户端只对本人刚启动的内置 OpenAI / Codex 浏览器流程、预期授权路径与回调目标发起一次自动请求。其他有效地址由用户核对域名后主动打开。交接成功只说明系统收到请求；登录结果由原主机确认。核对失败时停用该地址的复制，手动重试需重新核对。缺少交接能力的旧原生壳可手动复制，Web 端以隔离来源的新页打开。Windows debug `dev-driver` 只模拟接受或拒绝，回执仅报告 origin。

## 4. 桌面端本机实例托管器（Local Node Supervisor）

在桌面端 Tauri（Windows / macOS / Linux，`#[cfg(desktop)]`）中，原生宿主提供多 `PAKKA_HOME` 本机实例的发现、后台拉起、运行态接管（Attach）、优雅停机与零粘贴自动配对；移动端（Android / iOS）与静态浏览器回退层对本机进程控制返回 `supported: false` / `UNSUPPORTED`。

### 4.1 核心约束与边界

1. **统一 Fleet 身份模型**：本机 Pakka 启动或接管后，同样通过 `nodeId + Ed25519 TOFU + Vault Bearer + Modpack` 接入 Fleet，与远端节点共享一致的权限、草稿隔离与模组对齐契约。
2. **后台独立驻留（Detached Daemon）**：拉起本机 Pakka 时使用 `--no-open` 独立后台进程（Windows `CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP`），标准输入置空，日志追加写入 `PAKKA_HOME/logs/gui-host.log`。关闭或重启 `pakka-gui` 窗口不会中断本机正在运行的 Durable Session。
3. **Attach-First 与恢复门禁保护**：
   - 启动前先探测目标 `PAKKA_HOME` 是否已在运行（优先经 `data/pair-control/active.json` 请求 `GET /pakka-webui/local-status`，兼容回退 `data/launcher-state.json` + `/pakka-webui/ping`）；若已在运行则直接接管，禁止重复拉起或触碰 SQLite writer 锁。
   - 若未运行，离线检查 `pakka-product-maintenance.json`、`pakka-restored-hold.json`、残留 `launcher-state.json`（`phase: "opening"`）以及停机异常保留的 `pair-control/active.json`（`phase: "shutdown_unconfirmed"`）；命中任一门禁时立即返回结构化阻断状态（`blocked_maintenance` / `blocked_recovery_hold` / `blocked_unconfirmed_startup` / `blocked_unconfirmed_shutdown`），禁止自动清锁或附加 `--recover`。
   - 确认拉起（`ConfirmSpawn`）在等待就绪期间核验运行实例 `pid` 与子进程一致，避免外部并发启动的实例抢占当前启动确认与自动配对。
   - 显式停机仅通过本机私密控制通道 `POST /pakka-webui/local-stop` 请求优雅关闭，并将确认绑定到目标实例身份（`origin + nodeId + bootId + control_digest`）；遇到尚未支持该路由的旧版运行实例时返回 `LOCAL_STOP_UNSUPPORTED`，停机过程中服务或存储关闭失败时保留控制记录并返回 `TRANSPORT_OUTCOME_UNKNOWN`，禁止误报已停止或强制终止进程。
4. **原生内存内零粘贴自动配对**：当目标本机实例尚未绑定有效 Vault 令牌或新端口尚未进入 `approved_endpoints` 时，Rust 原生层校验 `data/pair-control/active.json` 的普通路径与当前用户私有权限后，调用回环 `POST /pakka-webui/pair-codes` 获取一次性 `pakka://pair` 载荷，直接在 Rust `Sessions::exchange` 内完成 TOFU 指纹校验与 `/pakka-webui/token-exchange` 入库；控制密钥与一次性 `pairToken` 全程驻留原生内存，绝不跨 IPC 暴露给前端 JS。
5. **可执行入口确定性解析**：使用本机已安装的 Node.js（支持显式覆盖 `nodePath`），按以下顺序解析目标 `PAKKA_HOME` 的启动入口：
   - 若 `PAKKA_HOME/active-release.json` 存在，启动执行路径（`resolve_entry`）每次都实时校验 `active-release.json`、入口普通路径及目标 `entry` 文件实际字节的 `sha256`，一致后直接以 `node <entry>` 启动并注入 `PAKKA_RELEASE_ID`；固定发行无效时失败关闭，不回退到全局 CLI。UI 列表展示路径（`LocalProfileSnapshot`）可短时复用带 `releaseVerification: "verified" | "cached"` 与 `releaseObservedAtMs` 标记的观察快照，且绝不作为执行凭据。入口校验范围限定于 `active-release.json` 与所选入口文件本身，不覆盖同级依赖文件或 OS open-to-exec TOCTOU。
   - 否则使用显式配置的 `cliEntryPath` 或自动探测的全局 `@pakka/cli/dist/main.js`。

### 4.2 启动失败与原会话恢复

每次创建进程前在追加日志写入分隔行，保留读取句柄、偏移和本次标记。子进程提前退出后仅识别本段末行的已知 CLI 代码；跨段、超长或无法核验时给出保守提示。日志只用于诊断，不能提供恢复身份或命令参数。列表状态和连接握手分别核实。

1. 对已停止且可精确定位的原实例，启动确认同时告知失败时的只读检查。原生层绑定 HOME、Node 路径、所选 CLI 入口及摘要、发行 ID、启动定位文件摘要、Session 与存储目录。仅本次进程退出且报告启动未确认或 writer 占用时，复查实例仍停止，使用绑定的 CLI 执行 `recover writer`。GUI 不打开数据库。
2. 进程号仍在用、无法确认退出、旧 CLI 缺少绑定摘要时，只给出处理路径。进程号可能被其他程序复用；按刷新后的实例状态引导连接或等待同号程序正常退出，再核对占用。原进程已退出且预览可核对时，独立系统确认列出目标、进程号、保全及启动范围。同进程号的其他 Session 仅提示逐份核对，取消保留原记录。页面无法直接调用释放操作，预览中的 nonce 与摘要留在原生侧。
3. 确认后在实例锁内重查停止状态、启动目标和完整预览，由同一 CLI 用原 Session ID 和 `--expect-claim` 保全并核对后释放。核对回执中的原存储、进程、Session 和保全路径，只再发起一次获准的原实例启动。结果未知先查状态，禁止递归恢复、重发中断的任务或切到其他 Session。

### 4.3 固定发行与原 Session 预检

选择清单后，系统确认明确说明会暂存可信发行并执行其程序。维护入口须声明 `supportsBoundRelease` 和 `reopenProtocol: 1`；先用 `upgrade --to` 取得固定身份，再用 `upgrade --preflight <manifest> --release-id <id>` 核对候选。原生层验证两次响应中的发行与主 Session、核对单的协议和绑定值，以及主 Session 在内的每个 Session 的重开结论。仅 `compatible` 可继续。权限详情和绑定值留在原生侧，GUI 不代为批准新权限。旧入口请先在「运行环境路径」指定支持该协议的可信维护 CLI。

切换确认只对原计划生效。停机前再次核对 HOME、入口、清单路径、目标和绑定值；重验失败返回 `LOCAL_UPGRADE_BEFORE_STOP`，清掉本次未执行的预留并重新预览。停机后再重验一次，随后由 Runtime 完成备份、检查和激活。已进入停机或效果未知时，保留原更新引用，按发行与 Session 查询。
