# GUI 交互整备验收

日期：2026-12-04。候选基线：`origin/dev` `4e65ebbb03f44bc9465fc548636d068275ac739c`；分支 `gui/interaction-polish`。

## 范围与结果

- 先通过 cu 重现原生目录菜单缩成 44×44 滚动框、零 Session 时缺少可见创建入口。移除三处 Astryx MoreMenu 面板误用的图标按钮样式，在顶部和分状态空态提供 Session 创建，并统一首页和侧栏的目录入口。
- ego 使用独立 `127.0.0.2`、独立 Runtime 数据和确定性 fixture：创建 Session → 自动选中 → 创建并打开 Conversation；创建个人文件夹；筛选无匹配 → 清除筛选恢复。创建请求成功，原用户数据未参与写入验收。
- 1440、390、320px 检查首页、目录、对话、导航与设置入口。目录/对话行/文件夹菜单均可读；七个设置页无横向溢出。Fleet 配对、主机、模组、收件箱与分享弹窗验证窄屏呈现和空态导航。无主机时快速投递禁用输入与提交，并可直接前往配对。
- Typography 统一界面字体、标题/正文继承、正文行高与弹窗文字层级；Fleet 增大控件点击区域；空态内容居中。配对入口与实际链接能力一致，移除装饰性二维码和冗余技术说明；插件空态避免重复提示。
- Windows 实际 EXE 的 cu 检查确认完整菜单、可达的 Session 创建表单与工作目录；原生创建表单取消，未在用户 Runtime 创建测试 Session。本机管理按正常确认流程接管原运行实例，原 PID 与 Session 保留。

## 自动检查与交付

`npm run build`、`npm run check`、`npm test`、Windows Tauri release/NSIS/MSI 构建通过。最终测试 Fleet 39、GUI 33（含 Chromium 和4个目录状态测试）、Bridge 23，共 **95/95**。变更 TS/TSX 的主动 LSP 检查无错误，`git diff --check` 通过。

一次重跑在随机回环端口 3659 上失败；独立对照确认 Node Fetch 的 `bad port` 拒绝，原代码串行重跑通过。首轮重编因验收 EXE 仍开着而无法覆盖，正常关闭后重编通过。原生 Rust 未修改，本轮未重复 cargo test。

Windows 产物在本地 `artifacts/m3-releases/` 更新；正式 NSIS 安装已更新。安装 EXE 与 standalone 仅有 Tauri bundle type 的3字节标记差异（NSS/UNK）。Android APK 本轮未重建，移动范围为浏览器窄屏验收。模型设置采用无真实提供商的隔离环境进行入口/布局检查；本轮未执行真实模型调用、外部主机配对或凭据保存。

preview、隔离 Runtime 与 ego Task Space 已回收。原始证据仅在本机 `.backups/2026-12-04-gui-interaction/gui-interaction-evidence.zip` 保留，整体 SHA-256：`7d763a9db50a456ed1fb87554c25c8d61b9549687963141c1acf779e9c320612`。不上传截图、日志或证据包。
