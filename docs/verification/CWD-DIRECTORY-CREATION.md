# cwd 选择器新建文件夹验收

日期：2026-12-04。候选：`gui/cwd-create-folder`，基于 `3642ae8984b67047afc0afefa44faf37cfba4743`；配对 Pakka 候选基于 `40af01ec`。协议固定包来源和 SHA-256 见 [vendor 配对](../../vendor/CWD-CREATION.md)。

- GUI 四 workspace build/check 通过；Fleet 39、GUI App 33、Bridge 23，共 95/95 通过。
- ego-browser + 隔离真实 Runtime：1440px 创建中文文件夹、自动进入、显式选择回填；390px 重名冲突保留名称；320px 新建表单及底部操作可滚动访问。创建会立即写入主机，取消选择保留已创建目录。
- cu + 正式 Windows GUI：原 Session 重开并连接，临时目录实际创建并回填。首轮实屏暴露桌面缩放下的新建表单裁切；最终包将选择器纵向滚动应用于全部宽度，复验表单完整和底部操作可达。
- Windows EXE、NSIS、MSI 构建完成，正式安装已刷新。独立 EXE SHA-256：`28cd3674bcc3ba0ecbd4350d4d6ee66486c4aa13d1787707a01339c88b8600f6`；NSIS 安装后 EXE 为 `c3d791176b0ced101de36dcc84008eda20c7658391ac4be7369a96a27b553256`。逐字节比较仅 3 字节安装类型标记不同（Tauri `UNK` → `NSS`），其余字节相同。Runtime 保持运行；隔离 Runtime、preview 与 ego task space 已回收。真实实例没有新增测试 Session 或 provider 配置改动。

本轮未修改 Rust，未重跑 cargo test；移动端覆盖浏览器窄屏，未重新构建 Android APK。结果未知时 GUI 要求刷新核对并禁止自动重发；服务端执行当前权限及目录范围检查。

完整本地证据包 `cwd-creation-evidence.zip` 的整体 SHA-256：`66ee86e38a238123fc8bf7dd3b8e6c1f3ce9f1be94f4a83e864951c54a68d5d6`。日志、截图、TAP 和安装产物未纳入 Git。
