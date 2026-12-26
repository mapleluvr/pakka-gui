# Pakka GUI 顶层架构

## 1. 产品定位

`pakka-gui` 是独立于单个 Pakka Runtime 实例的跨主机桌面与移动端图形客户端（与 `pakka-tui` 对称）。客户端可在多台 Pakka Node（本机开发实例、家庭 NAS、远程算力服务器、EasyTier P2P 虚拟内网节点）之间无缝切换与协同巡检，并以类似 Minecraft 模组服务器（Modded Server）的握手协议动态对齐远端节点的 Extension 界面能力。

交付形态采用**一套共享前端内核 + 三种运行目标**：

1. **Tauri v2 原生桌面与移动 App（主力形态）**：覆盖 Windows、macOS、Linux、Android、iOS。通过 Rust 原生网络与安全存储桥绕过浏览器 Mixed Content / PNA 限制，直连 `http://10.144.x.x` 等 EasyTier 内网端点，提供 Ed25519 TOFU 指纹锁定、系统钥匙串凭据隔离、`pakka pair` 扫码秒配对及移动端系统分享接收。
2. **独立静态网页 / PWA（自托管形态）**：面向已配置 HTTPS / Tailscale TLS 的环境，直接使用 Bearer 会话令牌与 CORS 接入多台 Pakka Node。
3. **节点内置同源兜底界面（兼容形态）**：单台 Pakka Node 仍可同源托管编译产物，零安装通过 `127.0.0.1:8854` 访问本机并按需添加其他远端节点。

## 2. 技术基座与共享 UI ABI

- **视觉与组件体系**：完整延续 **React 19 + Meta StyleX (`@stylexjs/stylex`) + Astryx (`@astryxdesign/core`, `@astryxdesign/theme-neutral`)**。
- **插件二进制兼容契约**：宿主固定提供 `runtime: "react19-astryx0.7.15"` 与 `uiApi: 1 | 2`（通过 Import Map 暴露单例 `react`、`react-dom`、`@astryxdesign/core`、`@astryxdesign/theme-neutral`、`@stylexjs/stylex`、`@pakka/webui-sdk` 与 `@pakka/gui-sdk`）。`pakka-dynamite`、`pakka-memo`、`pakka-rsi`、`pakka-mas-devpack` 编写的 UI 插件无需重新编译即可在桌面与移动端挂载。
