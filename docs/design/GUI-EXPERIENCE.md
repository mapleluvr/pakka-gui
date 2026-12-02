# Pakka GUI 视觉与交互设计规范（Fleet Workbench & Mobile Companion）

## 1. 桌面端：多节点指挥台（Desktop Fleet Workbench）

在保留已验证的 VS Code 式双栏导航（48px 图标轨 + 分组面板）与 Meta StyleX / Astryx 中性细腻质感的基座上，引入最外层轻量节点维度：

- **节点切换器（Node Switcher Pill / Rail Header）**：位于左轨顶部，展示当前聚焦节点名称、连接路径（如 `EasyTier · 14ms` 或 `Local · 1ms`）与模组对齐状态徽章；点击展开**节点花名册浮层（Server List）**，实时呈现所有已配对节点的在线延迟、活跃 Conversation 数、待批复角标与一键扫码/URI 添加入口。
- **跨节点全局关注收件箱（Global Attention Inbox）**：在左轨提供聚合角标入口，汇总所有后台已连接节点的待决工具审批、插件汇报红点（如 Memo Patchouli 新发现）与异常中断提醒，点击任意条目直接毫秒级切至目标节点的对应 Conversation 或插件面板，且原节点的未发草稿、滚动位置与打开标签页完好保留。
- **Modpack 握手与插件对齐检视器（Modpack Inspector）**：在节点详情与「设置 → 插件」中直观呈现类似 Minecraft 模组列表的三态对齐视图（`已同步挂载` / `纯服务端运行` / `UI 版本不匹配已降级` + 本地 `SHA-256` 缓存命中状态）。

## 2. 移动端：随身巡检与投递终端（Mobile Companion）

针对 `390px` / `320px` 手机视口与原生 App 触控场景优化安全区（Safe Area）与底部单手导航：

- **首屏「跨机巡检流（Triage Feed）」**：打开 App 即见各主机正在运行的任务进度卡片、待批复操作（可直接单手点击批准/拒绝或补发一句 Steer 指令）及近期完成摘要。
- **快速投递面板（Quick Drop / Share Sheet Receiver）**：承接系统分享面板传入的链接、摘录或随手记，一键选择目标节点与目标 Conversation / Memo 投递。
- **扫码秒配对（QR Pair Sheet）**：调用摄像头或粘贴 `pakka://pair?...` 链接，直观核对节点名称、候选内网/EasyTier 地址与 Ed25519 指纹缩略词后一键绑定。
