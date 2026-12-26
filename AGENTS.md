# pakka-gui 开发规范

本仓实现 **Pakka GUI**——独立于单个 Pakka Runtime 实例、支持跨多节点（如本机、局域网与 EasyTier P2P 虚拟内网）端点切换与模组（Extension）动态协商对齐的桌面与移动端图形客户端。

## 1. 核心架构与边界（provide-as-is）

- **单向消费关系**：`pakka-gui` 仅通过公开协议包 `@pakka/protocol` 与客户端包 `@pakka/client` 连接任意远程或本机 Pakka Node，不引入 `@pakka/agent`、Node SQLite 存储或任何特定下游领域包（`dynamite / memo / rsi / mas-devpack`）。
- **Meta StyleX + Astryx 共享 UI ABI**：延续并兼容 `runtime: "react19-astryx0.7.15"` 与 `uiApi: 1 | 2`。各节点已安装的领域 UI 插件按内容寻址哈希（SHA-256）缓存校验后挂载到共享 React 19 + StyleX + Astryx 运行时。
- **凭据零落盘页面存储**：各节点的访问令牌（Bearer Device Session Token）必须存放在宿主安全凭据库（Tauri 原生系统钥匙串或内存会话桥），严禁写入浏览器 `localStorage`、`sessionStorage`、URL 历史记录或暴露给远端下发的插件脚本。
- **复合身份隔离**：客户端内一切会话状态、未发送草稿、打开标签页、待核对原请求回执（pending receipts）与插件挂载作用域均以 `(nodeId, sessionId, conversationId)` 复合键隔离，切换节点零串台、零丢失。

## 1.1 Astryx 与 UI/UX 设计

界面设计、开发与 Review 遵循[用 Astryx 设计 Pakka GUI](docs/design/ASTRYX.md)和[交互与视觉契约](docs/design/GUI-EXPERIENCE.md)。先找已采用的同类任务和锁定版本 Astryx 的现成能力，优先组合；需要自绘或覆盖时说明能力缺口与作用域。对照真实页面检查组合效果、交互状态和例外。重复问题回到共同来源修复，新增可复用做法同步更新模式索引。

## 2. Native 版本与 PR 编译

- Pakka GUI 的预发布版本采用 `<major>.<minor>.<bugfix>-<alpha|beta|rc><nn>`，序号为两位，从 `01` 起。同一阶段的小改动递增尾号，例如 `0.1.1-alpha01` → `0.1.1-alpha02`。切换阶段或 bugfix 版本时从相应的 `01` 开始。
- 产品版本维护在 `apps/gui/package.json`，Tauri 直接读取该值。同步更新根 workspace、原生应用 crate 及其锁文件。MSI 的三段数字 ProductVersion 与 Android 的整数 versionCode 均须高于上一发行候选，以区分同一 bugfix 下的多个预发布包。
- 每次创建 Pakka GUI PR 前，从待提交的候选实际运行 `npm run tauri:windows`，生成 Windows 原生 EXE、NSIS 和 MSI。PR 更新后发布新候选时重新编译。在 PR 的 Verification 中写明产品版本、编译结果和可供取用的产物位置，并核对 EXE 的 ProductVersion 与安装包版本。

## 3. 目录结构

- `packages/sdk/`：`@pakka/gui-sdk`（兼容 `@pakka/webui-sdk` 插件契约、共享图标与 React 上下文）。
- `packages/fleet/`：`@pakka/gui-fleet`（纯 TypeScript 多节点核心引擎：`EndpointRegistry`、多路径并发测速、TOFU 节点指纹核验、`ModpackNegotiator`、`ContentAddressedBundleStore`、`FleetConnectionManager` 与跨节点 `GlobalAttentionInbox`）。
- `apps/gui/`：`@pakka/gui-app`（基于 Meta StyleX + Astryx 的桌面端 Fleet Workbench 与移动端 Mobile Companion 界面）。
- `apps/tauri/`：`pakka-gui-native`（Tauri v2 Rust 原生宿主与 `@pakka/gui-tauri-bridge`：原生 HTTP/SSE 跨网段直连、Ed25519 TOFU 指纹库、系统安全钥匙串、`pakka://pair` 链接配对与移动端系统分享接收器）。
- `docs/architecture/`：顶层规划（`MASTER-PLAN.md`）、模组握手协议（`MODPACK-PROTOCOL.md`）与原生宿主契约（`NATIVE-HOST.md`）。
