# Pakka GUI 当前契约状态

仓库根目录执行 `npm ci` 和 `npm run build` 可生成 `apps/gui/dist/index.html`。静态站点和 Tauri 壳共用该目录。`@pakka/gui-sdk` 与 `@pakka/webui-sdk` 的根入口、`/react` 和 `/icons` 分别解析到同一共享模块。

本目录记录已落地的模块能力边界：

- 节点发现、配对与模组协商契约见 [../architecture/MODPACK-PROTOCOL.md](../architecture/MODPACK-PROTOCOL.md)。
- 原生宿主（Tauri v2）传输与安全存储契约见 [../architecture/NATIVE-HOST.md](../architecture/NATIVE-HOST.md)。
