# 模型目录与跨分类搜字段验证

2026-12-13，Windows x64，WebView2 125%，Node.js 24.15.0，Rust 1.89.0。基线 `4a207ae`，加入本记录前的 Git tree 为 `b8b54c81e53bd3a6d7f89af2f0da37adb985579a`。操作见[查找模型与字段](../design/GUI-EXPERIENCE.md#查找模型与字段)。

- 内置 `pakka-gui-ctl` 驱动隔离 Native 窗口。alpha16 窄窗复现输入框两层边框、路径与下一条字段名重叠。alpha17 复验多条、单条、空结果与 Enter 跳转；298 × 468 CSS 像素回归检查文字在行内、搜索框位置固定、目标输入框中心可点击。
- 对照原 0.2.0 和单独补齐 OpenAI 聊天目录的 0.2.0（发行 ID `5058d68e75b77a0b2b8d99c499775a3a1d2fefee8771e37043f5b99e6dc279c5`）。隔离 CLI 升级、原测试 Session 重开后，Native 连接该实例，在提供商页和会话内搜索完整 ID；两次在线列表查询均为模拟 403，仍可选中 `openai/gpt-6.3-astra`，草稿保留。使用合成 OAuth、隔离目录刷新，模型调用 0 次。真实账号的列表响应及推理权益未核实。
- `npm run check`、`npm test`（150 项）、Rust workspace（41 项）、驱动（5 项）、改动前端与驱动文件格式检查通过。早期两次隔离启动器检查未收到预期的端口占用提示，随后单跑和完整回归通过，原因未确定。
- `npm run tauri:windows` 通过；EXE、NSIS 的 ProductVersion 为 `0.1.1-alpha17`，MSI 为 `0.1.17`。实际窗口验证使用 dev-driver，未安装 NSIS 或 MSI。

本机联合证据包 `openai-catalog-field-search.zip`（2,191,765 字节），SHA-256：`3F332E4D62F0AF1EE8AC730152606F95729D10D3D88CC89128BCCAC80C1FBDA9`。
