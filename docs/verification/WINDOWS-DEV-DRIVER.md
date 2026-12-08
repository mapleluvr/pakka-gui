# Windows 原生验收驱动验证

候选基于 GUI `dev` 的 `38d38a2cee70`，验证源码树为 `6beb48d478cc`。环境为 Windows 11 x64、WebView2 `158.0.4370.61`、Node.js `24.15.0`，隔离 Runtime 基于 `a372fcc`。驱动使用说明见 [pakka-gui-ctl](../../tools/pakka-gui-ctl/README.md)。

- 两次资格启动均保持前台窗口、鼠标位置和系统剪贴板序列，实测后台截图、可信点击、中文输入、配对输入与 Conversation 的服务器发送事件（SSE）。最终集成实测覆盖目录选择与登记、未预期弹窗拒绝、深链接收件、配对、DPAPI 登录复用和对话打开。部分步骤同时观测到其他应用的桌面操作，采样中隔离 GUI 未取得前台。
- 托管启动后重开 GUI，核对到相同的 Runtime PID 和 Session ID。结束驱动 owner 后，GUI 和 6 个 WebView2 子进程退出，隔离 Runtime 后续正常停机。
- 16 组视口与设备缩放检查均无报告项。320px 的 Conversation Profile 入口在可横向滚动的工具栏内，实际点击可打开 Profile。缩放检查使用 WebView2 设备模拟。
- GUI、Fleet、Bridge 121/121，外置 CLI 5/5，默认 Rust 38/38，驱动启用时 Rust 41/41，standalone 3/3。类型、构建及变更文件格式检查通过。整仓默认格式检查报告既有 CRLF 工作区文件。
- Windows EXE、NSIS `0.1.1-alpha10` 和 MSI `0.1.10` 已编译并核对 SHA-256。提取的安装 EXE 与独立 EXE 逐字节比对，各只有三字节安装类型差异（`UNK` → `NSS` / `MSI`）。三个 EXE 均无驱动身份标记，Release 显式启用 `dev-driver` 会触发编译错误。候选产物位于本地 `artifacts/dev-driver-issue13/`。

真实系统弹窗、系统级 DPI 切换、IME 候选窗和未插桩安装后的系统入口属于正式发行冒烟范围。完整本地证据包 `windows-dev-driver-evidence.zip` 共 2,036,831 字节，SHA-256 `c67d1562b30456f4fc90dfbd6f345cb81103bc9d83b48b4b412149d996c88f51`。
