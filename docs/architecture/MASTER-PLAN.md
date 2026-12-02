# Pakka GUI 顶层架构与实施计划

## 1. 产品定位

`pakka-gui` 是独立于单个 Pakka Runtime 实例的跨主机桌面与移动端图形客户端（与 `pakka-tui` 对称）。客户端可在多台 Pakka Node（本机开发实例、家庭 NAS、远程算力服务器、EasyTier P2P 虚拟内网节点）之间无缝切换与协同巡检，并以类似 Minecraft 模组服务器（Modded Server）的握手协议动态对齐远端节点的 Extension 界面能力。

交付形态采用**一套共享前端内核 + 三种运行目标**：

1. **Tauri v2 原生桌面与移动 App（主力形态）**：覆盖 Windows、macOS、Linux、Android、iOS。通过 Rust 原生网络与安全存储桥绕过浏览器 Mixed Content / PNA 限制，直连 `http://10.144.x.x` 等 EasyTier 内网端点，提供 Ed25519 TOFU 指纹锁定、系统钥匙串凭据隔离、`pakka pair` 扫码秒配对及移动端系统分享接收。
2. **独立静态网页 / PWA（自托管形态）**：面向已配置 HTTPS / Tailscale TLS 的环境，直接使用 Bearer 会话令牌与 CORS 接入多台 Pakka Node。
3. **节点内置同源兜底界面（兼容形态）**：单台 Pakka Node 仍可同源托管编译产物，零安装通过 `127.0.0.1:8854` 访问本机并按需添加其他远端节点。

## 2. 技术基座与共享 UI ABI

- **视觉与组件体系**：完整延续 **React 19 + Meta StyleX (`@stylexjs/stylex`) + Astryx (`@astryxdesign/core`, `@astryxdesign/theme-neutral`)**。
- **插件二进制兼容契约**：宿主固定提供 `runtime: "react19-astryx0.7.15"` 与 `uiApi: 1 | 2`（通过 Import Map 暴露单例 `react`、`react-dom`、`@astryxdesign/core`、`@astryxdesign/theme-neutral`、`@stylexjs/stylex`、`@pakka/webui-sdk` 与 `@pakka/gui-sdk`）。`pakka-dynamite`、`pakka-memo`、`pakka-rsi`、`pakka-mas-devpack` 编写的 UI 插件无需重新编译即可在桌面与移动端挂载。

## 3. 四条并行工程轨道与边界

| 轨道 | 所属仓库 / 分支 | 写入范围 | 核心交付 |
| --- | --- | --- | --- |
| **Lane 1: Node Protocol** | `pakka` / `pakka/gui-node-protocol` | `packages/protocol`, `packages/client`, `apps/webui`, `apps/cli` | 持久 `nodeId` + Ed25519 指纹、Bearer 免 Cookie 会话通道、`/pakka-webui/ping`、`/pakka-webui/modpack`、`pakka pair` 终端二维码配对 |
| **Lane 2: Fleet Core** | `pakka-gui` / `gui/fleet-core` | `packages/fleet/**` | 多节点 `EndpointRegistry`、多路径并发选路测速、TOFU 签名校验、`ModpackNegotiator`、SHA-256 `ContentAddressedBundleStore`、跨节点 `GlobalAttentionInbox` |
| **Lane 3: Tauri Native Host** | `pakka-gui` / `gui/tauri-host` | `apps/tauri/**` | Tauri v2 Rust 原生 HTTP/SSE 转发、TOFU 指纹库、系统安全凭据库接口、`pakka://pair` URI 解析与移动端 Share Sheet 队列 |
| **Lane 4: Visual Design & GUI App** | `pakka-gui` / 主会话 | `docs/design/**`, `apps/gui/**`, `packages/sdk/**` | 桌面 Fleet Workbench、Modpack 协商检视器、扫码配对流、移动端 Companion 巡检首屏的 A/B 试作与正式 UI 装配 |

## 4. 分阶段推进里程碑

1. **Milestone 1（并行基础层）**：完成 Lane 1（Node 协议与配对 CLI）、Lane 2（Fleet 核心引擎）、Lane 3（Tauri 原生桥与安全库）以及全套桌面/移动 A/B 视觉交互试作。
2. **Milestone 2（协议联调与 GUI 装配）**：将 Lane 1 产出的新版 `@pakka/protocol` / `@pakka/client` vendor 归档合入 `pakka-gui`，把 `apps/gui` 从单源 `location.origin` 切换至 `@pakka/gui-fleet` + `@pakka/gui-tauri-bridge`。
3. **Milestone 3（实机与跨端点端到端验收）**：同时启动多个不同端口 / 不同模组组合的隔离 Pakka Node，验证多端点毫秒级切换、模组 SHA-256 缓存命中、单插件版本不兼容降级、草稿与原请求回执按 `(nodeId, sessionId, conversationId)` 严格隔离，以及桌面/390px/320px 响应式布局。
