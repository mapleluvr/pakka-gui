# 主机维护候选验证

首轮 alpha09 验证以 GUI `b611735` 和 Runtime `f97c5c6` 加主机维护补丁为候选。环境为 Windows 与 Node 24.15.0。PR 重编和对应产物见末节。

父会话 R1 原实证：旧业务登录拒绝但旧维护 grant 可接纳，恢复 token 拒绝。本轮同探针结果 oldBusinessActive=false、oldBusinessAccepted=false、oldMaintenanceAccepted=false、recoveryAccepted=true、providerRequests=0。实际 CLI recover login 与恢复备份消费共同 authority；补充提交前后中断、原恢复重入不续期/不重新发布、同 Session、备份后签发 grant 失效验证。R2 实际未登记目标返回 grant HTTP 404 并声明 host-management.enrollment；GUI 渐进披露 OS 接入说明，未知保留。R3 受控占用、无 GUI 假进程第二次 spawn 失败、逐进程身份登记及最终 CheckOnly 通过。

本轮所选自动门禁：Runtime build/check/check:boundaries、core 19 文件 71/71、授权/维护 focused 29/29、最后补充 recovery 重入和 TLS 实际 CLI 启停 4/4、OpenSpec strict；GUI check、最终 npm test fleet/app/bridge 44/53/23、Rust workspace 38、Windows EXE/NSIS/MSI 构建。未运行全 release 集；失败的初次脚本测试与工具参数纠正保留在本地证据，最终门禁通过。未将前轮原生实屏和中断安装当成本轮重验。

Windows 产物目录 artifacts/alpha09-host-management/：EXE SHA-256 20d0df0813af45f7a5465bb57e9858faa4d124b9fefd6086e07a64b2569db25b；NSIS acd2d176b62537b6e961228495b88e838e5fc2d0cd31702c9ba3a5c1dbf88bed；MSI 3d93171e000ff8896ac3827c9c5cd0dbbbf529395cab999aa3fc75db7d88f6ae。读取 EXE ProductVersion/FileVersion 均为 0.1.1-alpha09；读取 MSI 数据库 ProductVersion 为 0.1.9。

配套 Runtime 本地 artifacts/host-management-runtime-alpha09/release.json，0.2.0，releaseId 0be6f64e245b8b775e2394e6ef8be03738ab079ff759ef56ade3d063ac90eee8，清单文件 SHA-256 98ef7cde5ca8a8cbdac9dcb988998318c4fea6c9ff1c92141d5fe381f900a64b。独立安装使用 offline / ignore-scripts；固定 CLI 摘要 22d21505254dcb6b9ab7540b041590a3c6df92af929f9c8de5069cd1a7f483df。新隔离目标经固定入口初始化、正常停止与 enrollment；原 Session 保持。手工脚本先检查所有目标再启动，每次 spawn 即登记身份。

原始验证仅本地保存：artifacts/alpha09-host-management/evidence-review-fixes-2026-12-07.zip，整体 SHA-256 BAEFB80AA976132EDFDA3CC1994CC55ECFDD673A2BE93CDCC19A49E2C23EC122。alpha08 原产物及证据不覆盖；其证据 ZIP 重算仍为 4B8365D3C224DD6ADCBC6B275B50DAC9A887756ABA816ABF7CCDC45A47CE77EB。原始日志、截图、归档均不提交或上传。

限制：用户执行 alpha09 最终实屏（旧/匹配端、能力恢复返回、未接入帮助、窄屏/长名/低高度）；父会话对 R1/R2/R3 的独立复审已完成：原反例通过，独立重跑真实 CLI/恢复备份/未登记边界 13/13 和启动失败脚本 1/1，固定 GUI 与 Runtime 产物摘要一致；本次复审未执行最终 cu。历史 TRANSPORT_OUTCOME_UNKNOWN 未复现，首失败调用仍未知。两次准备探针因 fetch 的 sec-fetch header 被私密接口拒绝，退出后原 claim 原样保留；成功准备使用 node:http 并正常停机。没有强杀真实 Runtime 或删除 claim。pi-lens 自动提示忽略；本轮未宣称全静态扫描 clean。完整人工步骤与进程身份在唯一工作稿 docs/.temp/host-page-walkthrough.md；接续见 host-assembly-continuation.md。

## PR 重编

Windows `npm run tauri:windows` 生成 `artifacts/alpha09-host-management-pr/` 下的 EXE、NSIS、MSI。EXE 的 ProductVersion 为 `0.1.1-alpha09`，MSI 数据库的 ProductVersion 为 `0.1.9`。同目录 `hashes.json` 记录三个重编文件的 SHA-256。首轮 alpha09 产物保存在原目录。配套 Runtime 在 `pakka-startup-opt/artifacts/host-management-runtime-alpha09-pr-final/` 重编，七份归档和清单与首轮逐字节一致。

`npm run check` 通过；Fleet 44/44、GUI 53/53、Bridge 23/23、Rust 38/38、构建内置 standalone 2/2 通过。启动脚本受控失败回归 1/1，重编包单独预检通过。隔离目标方向的预检检测到先前的本机目标占用记录并停止；最终 Windows 实屏仍由用户验收。

重编验证证据保存在本地 `alpha09-pr-windows.zip`（11,560 字节），整体 SHA-256 `ACEAF6023AD6E53D5D77DA0A4FDFC846BB0D90FF5809616A52D43E8F3E492BD0`。
