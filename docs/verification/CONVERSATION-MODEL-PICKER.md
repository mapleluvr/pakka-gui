# 会话模型选择器验证

## 0.1.1-alpha15 · 登录方式与模型范围

基于 `961ecab`，补充本节前的 Git tree 为 `6ff17a96a18e629826203464fb83d644f8a8b079`。Windows x64，WebView2 125%，Node.js 24.15.0，Rust 1.89.0。使用内置 `pakka-gui-ctl` 驱动 Tauri dev-driver，隔离运行已安装的 Pakka 0.2.0；凭据与提供商列表为合成数据。

- 原管理目录搜索 `openai` 返回 299 项，首个目标提供商在第 64 项。新选择器的 113 个已配置候选可直接搜索，`openai/` 独立列出 41 个本地聊天候选。手动核对时 OAuth 与独立 Key 各匹配 3、4 个模型，重合 2 个。核对同名对照、个人默认、切换连接后输入区来源、焦点、草稿和 Thinking；覆盖 319、394 和 1010 CSS px 宽度。
- 外部更换登录方式或退出后，旧选项与旧图钉操作被阻止。核对列表拒绝、空列表与搜索无匹配有不同反馈。最终窗口共 5 次模拟列表请求，模型调用 0 次。未使用真实账号核验权限或计费，未验收安装后启动及触屏。
- `npm run check`、构建、`npm test`（143 项）、Rust workspace（39 项）及 `npm run tauri:windows` 通过。首次测试中 Fleet 使用了 Node Fetch 拒绝的随机端口 6665–6669；回环对照复现，原命令重跑通过。首次 Rust 编译与前端清空 dist 重叠，待前端构建完成后通过。全仓工作副本格式检查报告 278 项，本 PR 涉及两处 CRLF；Git 内容检查 21 个适用文件通过。EXE、NSIS 的 ProductVersion 均为 `0.1.1-alpha15`，MSI 为 `0.1.15`。

本地证据包 `selector-alpha15.zip`（857,519 字节），SHA-256：`6E861B62DED9D1131A6C52AC62EC26704DB40569659CDB63DE567CBD5213B443`。

## 0.1.1-alpha14 · 搜索与切换

Pakka GUI `0.1.1-alpha14`，基于 `dev` 的 `757b261`，加入本记录前的 Git tree 为 `0349948bf4c6b5131e0d088b29272940179ce4d1`。Windows x64，WebView2，系统缩放 125%，Node.js 24.15.0，Rust 1.89.0。

- 用仓库内置 `pakka-gui-ctl` 操作 Tauri dev-driver 窗口，对照 alpha13。同一隔离主机返回 1,758 项模型，含 57 项测试模型。桌面从 5 项筛到 1 项，搜索框顶部坐标从 170 → 295 → 218 变为始终 92；窄窗从 40 项筛到空，从 168 → 301 → 289 变为始终 79（CSS px）。394 × 635 的相同首屏完整可见 1 → 6 行。5 项搜索结果的 16 组尺寸与缩放组合未报告布局问题。
- 实操图钉更新新对话默认，当前模型保持不变；切换同名模型的提供商后重开，默认标记仍指向原先设置的模型。另切不同 ID，草稿与 Thinking 保留，焦点回到输入框。核对翻页、长 ID、无结果与认证提示。短窗探针曾报滚出视口的首行被裁切，截图与双向导航确认首末行均能访问。回环模型调用 0 次。
- `npm run check`、`npm test`（139 项）、Rust workspace 测试（39 项）通过。浏览器用例覆盖乱序读取、旧结果禁选、重试、Thinking 不兼容确认、回执丢失核对及配置刷新。全仓 `format:check` 在 Windows 工作副本报告 283 个文件；其中本次涉及的 6 个文件有 CRLF 行尾，提交内容按 LF 单独检查通过。
- `npm run tauri:windows` 通过，EXE、NSIS 的 ProductVersion 均为 `0.1.1-alpha14`，MSI 为 `0.1.14`。未覆盖现用客户端，未验收安装后启动、触屏实机或软键盘。

本地证据包 `selector-alpha14.zip`（2,149,209 字节），SHA-256：`C652A1DFAF2C95EEFC5B5C986D5EF194FB39F9010A77667C1C5EBE799524A48E`。
