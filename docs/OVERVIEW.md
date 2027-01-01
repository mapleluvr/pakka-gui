# Pakka GUI 总览

Pakka GUI 是独立于单个 Runtime、共享前端内核的多节点桌面与移动客户端。

当前契约见 [state/gui.md](state/gui.md)。跨主机 P2P/EasyTier 联调待专项调研对齐；已完成的平台验收与限制见 [M3 验证记录](verification/M3-PACKAGING.md)。

- [顶层架构](architecture/MASTER-PLAN.md) · [节点与模组协议](architecture/MODPACK-PROTOCOL.md)
- [原生宿主契约](architecture/NATIVE-HOST.md) · [界面与交互](design/GUI-EXPERIENCE.md) · [Astryx 设计与模式索引](design/ASTRYX.md)
- [图解、练习与回答内扩展](architecture/ANSWER-FIGURES.md) · [从生成失败处继续](design/GUI-EXPERIENCE.md#从生成失败处继续)
- [长任务阅读与断线接续](design/GUI-EXPERIENCE.md#断线后继续阅读和编辑) · [alpha31 配套验证](verification/ALPHA31.md)
- [PR 确定性门禁与自动合并](development/PR-GATE.md)

主机维护候选、验证范围与人工验收入口见 [主机维护验证](verification/HOST-MANAGEMENT.md) · [更新未切换与原操作核对](verification/HOST-UPDATE-RESULT.md)。

本地策略：

```yaml
验证底座: npm run check、npm test、npm run build、npm run format:check；Rust 见 apps/tauri/README.md
压缩键与活前提判据: 按模块归并；保留未编码约束与已证伪路线依据，固定验收留 verification
临时区退场边界: 收尾时核对独有改动与活前提后直删过程痕迹；固定证据包保留
```
