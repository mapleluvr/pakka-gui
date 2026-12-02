# Pakka GUI 当前契约状态

仓库根目录执行 `npm ci` 和 `npm run build` 可生成 `apps/gui/dist/index.html`。静态站点和 Tauri 壳共用该目录。`@pakka/gui-sdk` 与 `@pakka/webui-sdk` 的根入口、`/react` 和 `/icons` 分别解析到同一共享模块。

Fleet 入口为 `apps/gui/src/features/fleet/FleetContext.tsx` 的 `FleetProvider` 和 `useFleet()`。节点名册使用 `pakka.gui.fleet.v1` 保存显示信息、端点和 TOFU 指纹。工作区草稿与待核对回执分开管理。节点连接使用公开客户端的 `externalAuth` 和宿主管道传输 RPC、SSE、模组资源与原文下载。浏览器同源模式继续通过 Cookie 连接。

浏览器宿主在加载插件前捕获 UTF-8 解码、JSON 解析/序列化和私有 Map 操作，避免插件替换这些方法后观察配对码或会话令牌。浏览器与 Rust 宿主的 ping 响应体读取失败保留已有凭据，允许 Fleet 尝试其他已批准端点；签名或节点身份校验失败仍撤销会话。

应用级扩展写命令在发送请求前保留应用锁和 Conversation 原请求。第二次存储写入失败时撤销尚未发送请求的应用锁；无 `composer` 的旧应用回执由首个接续 Conversation 同步登记所有权，迁移失败时保留原应用回执，不留下 Conversation 副本。

本目录记录已落地的模块能力边界：

- 节点发现、配对与模组协商契约见 [../architecture/MODPACK-PROTOCOL.md](../architecture/MODPACK-PROTOCOL.md)。
- 原生宿主（Tauri v2）传输与安全存储契约见 [../architecture/NATIVE-HOST.md](../architecture/NATIVE-HOST.md)。
