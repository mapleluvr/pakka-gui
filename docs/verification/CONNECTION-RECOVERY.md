# 本机连接与原会话恢复验证

Windows x64，Node.js 24.15.0，Rust 1.89.0。产品 0.1.1-alpha12，基于 `dev` 的 `f74b576`。加入本记录前的 Git tree：`88c3a0d2bdbb6b847fc9ff199e1f8fa28f415161`。配套 Pakka CLI 的验证候选 tree：`75c9a694ebdd4b8ad2f01f823c1f8658ea3de558`。

- 用 `tools/pakka-gui-ctl` 操作真实 Tauri WebView2 的 dev-driver 窗口。隔离 Runtime 意外退出后，在窄窗取消恢复，原占用摘要不变、未产生备份；另行确认后保全一份，副本与原占用 SHA-256 一致，新进程重开同一 Session，能进入原对话。检查了分次日志、停止、重开窗口、手动重连和本机管理入口；重连探测没有启动已停止的主机。旧 CLI 另在前一轮窗口核对终端指引。
- `npm run check`、`npm test`（134 项）、`cargo test --workspace --locked`（39 项）、Rust 格式检查通过。覆盖瞬断、授权和身份变化、握手、配对、分享草稿、读写结果区分与过期恢复确认。中间一次浏览器测试等待 recoveryProbe 超时，单文件及后续全测通过，未确定首次超时根因。日志分隔测试修正了固定启动次数与正文包含分隔符的预期，复测通过。
- `npm run tauri:windows` 通过。读取 EXE、NSIS 的 ProductVersion 均为 0.1.1-alpha12，MSI 为 0.1.12。未覆盖安装现用客户端；窗口验证使用调试构建，系统确认经驱动应答，不覆盖安装后启动和系统对话框视觉验收。

本地证据包 `gui-connection-recovery-alpha12.zip`（698995 字节），SHA-256：`80ffccf1bf190ff0cd900c47873d73d33d6a411792d03dc6f035c1a7df2b4330`。

## 0.1.1-alpha13 · 进程号复用

同环境，更新验证记录前的 Git tree：`19aba668159a365e2a0cdef2270cce8276fe3116`，配套 CLI tree：`9bd86edfad6c55afa5f0f1c551152a71338a0c63`。隔离原生窗口用仍在运行的其他程序模拟同号占用，窄窗提示分开处理运行与停止状态，未提供释放确认。通过驱动正常重开窗口，使同号进程退出；占用字节未改，另行确认后只备份一份，摘要相符，原 Session 重开。优雅停止后端口及写入占用均已释放。

`npm run check`、`npm test`（134 项）、Windows 打包通过，EXE / NSIS 为 0.1.1-alpha13，MSI 为 0.1.13。Rust 39 项通过，随后仅调整前端排版并重建、复测。提示源码格式通过，测试脚本仍有与基线逐项相同的 9 处格式差异。窗口使用 dev-driver，未覆盖安装。

本地证据包 `gui-connection-recovery-alpha13.zip`（194838 字节），SHA-256：`3943871007aa2de6ccc7aebf27b76c46ae58e4e6a3181d3a8ee01eef062534d1`。
