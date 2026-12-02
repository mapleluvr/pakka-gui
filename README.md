# Pakka GUI

独立于单个 Pakka Runtime 的多节点桌面与移动端图形客户端（Desktop Fleet Workbench & Mobile Companion）。

## 核心能力

- **多节点与多路径直连（Multi-Host & EasyTier P2P）**：管理多台 Pakka 主机，支持同一节点登记局域网、本机回环与 EasyTier 虚拟内网等多个候选端点并自动并发选路。
- **Minecraft 模组服务器式 Extension 对齐**：连接握手自动探测远端节点的 Modpack 清单，按 `(uiApi, runtime)` 逐插件协商兼容性（不兼容插件单点优雅降级，核心会话照常可用），并按 `SHA-256` 内容寻址缓存远端插件资源实现毫秒级切服。
- **Meta StyleX + Astryx 统一视觉基座**：100% 复用 `react19-astryx0.7.15` 共享运行时，无缝运行 `dynamite`、`memo`、`rsi`、`mas-devpack` 等领域 UI 插件。
- **Tauri v2 原生桌面与移动体验**：提供原生网络通道（绕过浏览器 Mixed Content / PNA 限制）、Ed25519 TOFU 节点指纹锁定、系统钥匙串凭据存储、`pakka pair` 扫码秒配对及移动端巡检/分享流。

详细架构与分阶段计划见 [MASTER-PLAN.md](docs/architecture/MASTER-PLAN.md)、[MODPACK-PROTOCOL.md](docs/architecture/MODPACK-PROTOCOL.md) 与 [NATIVE-HOST.md](docs/architecture/NATIVE-HOST.md)。
