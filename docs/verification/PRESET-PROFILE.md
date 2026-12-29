# Agent Presets 与 Conversation Profile 验证

Pakka GUI `0.1.1-alpha04` 在 Windows x64 构建。隔离 Chromium 的联调节点使用组合版 Runtime `d53240b`，包含独立 Profile 候选 [Pakka #35](https://github.com/mapleluvr/pakka/pull/35) 和提供商模型发现 [Pakka #32](https://github.com/mapleluvr/pakka/pull/32)。旧节点对照使用 Pakka `dev` 的 `ed5abad`。

- **Conversation Profile** 实测保存、追加与 Fork 往返、更新来源、审阅重叠项以及保留局部修改。可选插件缺失时保留期望值，模型不兼容时禁用保存，离线时保留草稿。丢弃主机提交后的响应，核对原请求后恢复保存结果，该请求只写入一次。Runtime 回归另外验证原 Session 重开后实际使用已保存指令与 Skill，并能查询原回执。
- **Agent Presets** 实测 12 项目录、默认省略 cwd 的 JSON 导出、同名导入另存副本以及窄屏目录与详情往返。连接旧节点时，原有「目录与 Agent preset」入口仍可使用。
- **实渲染** 覆盖 18 组视口和色板状态，含 `1024×768` 侧栏双态及 `320×450`。测量范围内零横向溢出、保存区和滚动区无重叠，主控件高度至少 44 CSS px，选中分段文字对比度最低 5.01:1。Profile 和 Preset 页面记录无运行错误，切入前的 Conversation 阅读页记录一次 ResizeObserver 警告。
- **构建与测试** 通过 `npm run check`、`npm run build`、`npm test`、`cargo test --manifest-path apps/tauri/Cargo.toml --workspace` 和 `npm run tauri:windows`。GUI、Fleet、Bridge 和 Rust 合计 137 项通过，构建内置的独立产物检查 2 项通过。EXE 和 NSIS 的 ProductVersion 为 `0.1.1-alpha04`，MSI 为 `0.1.4`。Windows 产物在本地 `artifacts/0.1.1-alpha04/`，移动端验收使用浏览器视口。

本地证据包 `preset-profile-alpha04.zip`（1,717,839 字节）的 SHA-256 为 `ec21a253b791c2a708864f90318766e2a110005dd00d1790f2dd8a196dba1892`。
