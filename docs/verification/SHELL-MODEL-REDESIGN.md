# 统一顶栏壳层、工作页导航与模型配置检查台验证

Pakka GUI `0.1.1-alpha03` 在 Windows x64 上通过隔离 Chromium 实渲染回归、全工作区构建/类型检查、Rust 宿主机测试与原生 Windows 打包编译完成验收。验收期间未连接本机 `127.0.0.1:7940` 实例或修改任何用户配置。

- **统一顶栏与对话阅读态**：`ShellTopBar` 作为单一主机入口承载真实节点名称、RTT 与 Mods 状态，并提供最近资源页返回入口。活跃对话挂载时顶栏进入无底线阅读态，通过独占 Portal 承接标题与全部 8 个右上角工具入口；后台实例保持挂载且无法抢占槽位。宽屏单排、窄屏（`<= 1039px`）双排且工具栏维持单行与 `>= 44×44px` 触控区。桌面收起侧栏在挂载 `.divider-sidebar` 时将主网格收缩至 `48px`，主内容区回收完整空间。
- **纯净「已打开页面」与设置导航**：`isOpenedWorkView` 仅收录资源工作页与临时页，排除 7 个公共设置页及固定工作台入口，同时保留后台挂载实例以延续草稿与现场。侧栏「提供商与模型」项按连接隔离显示 `草稿` 与 `待核对` 状态角标。
- **提供商与模型检查台**：提供商双视图（「模型目录」与「提供商配置」）在中等宽度（含 `300px` 侧栏下的 `900px`、`861px`）及窄屏均无整页横向溢出。进入模型检查台时自动收起提供商栏，提供八类字段、保留字面量（`0`、`false`、`null`、负采样值）、有效继承与 Thinking 冲突检测（含目录继承 `thinkingLevelMap` 搭配本地 `reasoning: false`）、忽略 IME composition 的 `/` 跨分类字段速跳、逐字段 Diff 与单项撤销，以及传输未知锁定后的原请求回执核对与最多 64 项端点发现安全批量合并。
- **自动化回归与原生编译**：4 个 workspace `npm run check` 与 `npm run build` 全部通过；自动化测试合计 `135/135` 通过且零跳过（`@pakka/gui-fleet` 39、`@pakka/gui-app` 43、`@pakka/gui-tauri-bridge` 23、Rust `cargo test` 30）。Windows `npm run tauri:windows` 编译通过：`pakka-gui-native.exe` 与 `Pakka GUI_0.1.1-alpha03_x64-setup.exe` 的 `ProductVersion` 为 `0.1.1-alpha03`，`Pakka GUI_0.1.1-alpha03_x64_en-US.msi` 的 `ProductVersion` 为 `0.1.3`；安装包已归档至本机 `artifacts/0.1.1-alpha03/`。Android APK 本轮未重建。

本地证据包 `shell-model-redesign-alpha03.zip`（105,516 字节）的整体 SHA-256 为 `a9a15079ed9bb5ef72e669c1d3c8ba11e83c9bc5b89a48745e79d6b64aa92e81`。
