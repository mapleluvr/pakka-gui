# 提供商登录验证

## 0.1.1-alpha16 · 系统浏览器交接

基线 `4a05d12`，加入本记录前的 Git tree 为 `4567a3eb697da6e8f125af37b0b5e2ac738d0451`。Windows x64，WebView2 125%，Node.js 24.15.0，Rust 1.89.0。使用仓库内置 `pakka-gui-ctl` 和隔离的 Pakka 0.2.0。

- alpha15 等待时未访问测试地址，点击链接后的两次回环连接均来自 GUI 的 WebView2。开发中用测试地址确认 Windows 交给了已安装的默认浏览器；浏览器继承了测试环境，额外初始化临时配置并检查更新。此后 Windows `dev-driver` 在系统交接处模拟接受与拒绝，只报告 origin。
- 交付候选由固定发行的 OpenAI 实现生成授权通知，回调监听替换为隔离随机端口，阻止外部请求。自动交接一次，轮询未重复打开；点击「重新打开」后仍只启动一次登录。取消后监听关闭，主机返回 `unconfirmed`，390 × 611 窗口可同时看到账户状态与停止提示。未再启动外部浏览器。成功、回填、错误登录身份、剪贴板拒绝和 Codex 另用合成数据验证。未使用真实账号、交换令牌、调用模型或验收安装后启动。
- `npm run check`、`npm test`（150 项）、Rust workspace（41 项）、带驱动的原生库（17 项，含重叠用例）、外部驱动（5 项）与 `npm run tauri:windows` 通过。EXE 和 NSIS 的 ProductVersion 为 `0.1.1-alpha16`，MSI 为 `0.1.16`。
- 早期一次隔离启动器测试未读到子进程路径，独跑及后续全量通过；一次测试与重建重叠时缺少前端 manifest，串行通过。另一次驱动重启中断，核实未发起登录并关闭测试环境，使用新窗口复验。Windows 工作副本 `format:check` 报 293 项，本次涉及的 8 个文件为 CRLF，暂存内容按 LF 及改动的 Rust 源文件分别检查通过。

本地证据包 `provider-login-alpha16.zip`（3497211 字节），SHA-256：`B2375FA67DBEBE0B07265E079D92382DBB168B5E1027F6D7F612A23658FC21BA`。
