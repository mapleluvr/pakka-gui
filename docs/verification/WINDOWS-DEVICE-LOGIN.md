# Windows GUI 重开复用登录授权

在 Windows x64 上核对 `gui/persist-device-login`，基线为 `655a17f5`。旧版原生宿主完成配对后，重建宿主即丢失有效登录，重开测试在原绑定缺失处失败。节点返回的列表包含当前身份仍然有效的登录授权，包含每条授权的独立 ID、当前标记和到期时间。

- 修复后，隔离节点首次配对 1 次。重建宿主、接管同一进程并发起已认证请求后，配对计数仍为 1。受信端点与节点身份继续核验，撤销后的凭据在重开后不可用。
- Windows 当前用户的 DPAPI 文件测试覆盖重开、到期、重复撤销、无明文令牌及篡改拒绝。Rust workspace 29 项通过，扩展后的凭据与协议定向套件 11 项通过，其中 1 项为新增的 Windows 用例。
- TypeScript 工作区检查通过，Fleet 39 项、GUI App 33 项、Bridge 23 项通过。Windows 原生 Release、NSIS 与 MSI 构建成功。
- 本次持久化验收范围为 Windows 原生宿主。使用临时授权与隔离进程执行重连和撤销测试。

完整本地证据包 `windows-device-login-evidence.zip` 的 SHA-256 为 `4b958d76016ef3fb06c8bf496a0a44f9980b13046be7b4c7d7c3562202dac936`。
