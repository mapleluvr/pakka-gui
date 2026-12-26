# 目录创建协议配对

GUI 消费 Pakka 的公开 `creation.directory.create` / `directory.create` 操作。包由 `pakka/cwd-create-folder` 基于 `40af01ec` 的候选构建（后续源码交付提交 `e7a8c0d`），并经标准 `npm pack --ignore-scripts` 生成；发行目录整体身份为 `7d1136448979ee14e64e11b90aa3066651b51b0bdca9f3e1d770a8a2aeb2308f`。

| 包 | SHA-256 |
| --- | --- |
| `pakka-protocol-0.1.0-cwd-create-9a5fb04c413d.tgz` | `9a5fb04c413d031887c4ef36dcf6680f83eed1bfbd21bf7727e893979c5c496e` |
| `pakka-client-0.1.0-cwd-create-2d9c57cb11e4.tgz` | `2d9c57cb11e4da76760b3bf6885ab3c4830c7f82548a396d3f563e5fc0e3994f` |

根 package.json 和 package-lock.json 固定上述包。后端源码和验证记录在配对 Pakka PR 中维护；本仓不包含 Runtime/存储实现。
