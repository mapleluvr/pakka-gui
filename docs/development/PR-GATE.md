# PR gate

Pakka GUI 的试运行范围是 `mapleluvr` 在本仓创建的非 Draft、目标为 `dev` 的 PR。当前采用确定性检查，**没有启用 LLM 语义 Review**，不会自动批准 Review，也不会自动处理 `dev → main` 或发布 Release。

## 执行与合并

默认分支 main 中的薄入口 `pr-gate.yml` 固定引用一个已经验证的控制程序提交；`pr-gate-engine.yml` 从该 SHA 读取实现。它固定 PR HEAD、dev SHA 和 GitHub 合并候选，调用无写权限的 Windows 验证 job；候选代码与具有合并权限的控制 job 分离，不向验证 job 传入 secrets，不保留 checkout 凭据，也不共享候选产生的执行程序或缓存。更新控制程序需要重新审查入口固定的 SHA，不能随普通 PR 自行替换。

GitHub 当前的 `pull_request_target` 从默认分支运行，因此入口需经独立的 main PR 人工把关。该 PR 只接入 workflow，不提升 dev 的产品代码。

验证涵盖依赖安装、前端 build/check/test、外置驱动测试、Rust 测试，以及 Windows EXE、NSIS、MSI 构建。它不宣称完成真实系统弹窗、安装后入口或视觉验收。现有本机 PR 原生编译与必要人工验收继续适用。

完成后重读 PR、标签、人工 Review 和 dev。只有同一候选、所有验证通过、无 `gate:hold` 与 Changes requested，且文件范围允许自动处理时，才调用普通 merge。工作流、门禁、验证脚本、依赖/构建清单及已识别的权限和维护路径变更留给人工合并；这些 PR 仍执行验证。

dev 必须设置 strict required status `pakka-gui/pr-gate`（来源 GitHub Actions）、禁止 force push 与删除，并对管理员生效。若 dev 在验证期间前进，结果保持 pending；维护者更新源分支后重新验证。第一版不自动解决冲突或替用户修改源分支。远端合并返回未知时查询原 PR，不再次发起 merge。

## 开关与初次安装

1. 初次 PR 通过 `pr-verification.yml` 的只读 `pull_request` 路径验证，并由维护者合入 dev。
2. 人工审查并合入 main 的薄入口 PR，配置 dev 分支保护后，将 repository variable `PAKKA_GATE_ENABLED` 设为 `true`。之后 `pull_request` 的安装验证入口跳过，由 `pull_request_target` 驱动固定候选验证。
3. 对普通 PR 添加 `gate:hold` 即暂停自动处理；移除会重新评估。将全局变量改为 `false` 后取消已有 gate runs，可完整暂停服务。重新启用时，通过 PR 更新、标签事件或重跑触发。
4. 已有人工 Changes requested 会阻止 bot 合并。解决后用标签事件重评估；不把已关闭的评论线程当作人工批准。

首轮要验证成功 PR 的实际合并、hold、失败检查、更新 HEAD、dev 前进与 main 排除。状态失败时从 Actions 的阶段摘要定位。runner 故障与检查失败都阻断；不会用缓存结果、跳过或取消来补成功。

## 输出与证据

GitHub 只保存检查摘要和来源 SHA。原始命令输出重定向到执行器临时目录，不上传截图、TAP、日志或证据 ZIP。Hosted runner 退出后该临时目录会回收，因此它不提供长期原始证据；需要保留完整验收证据的发行或故障复核，仍在本地按仓库证据规则运行、打包保存。该远端确定性检查是额外门禁，不替代本地固定版本验收记录。

## 后续 Agent Review

新增独立只读 Review job，读取固定 diff、必要源码与项目契约，通过用户提供的 LLM API 请求结构化发现、证据和覆盖限制。它不取得合并 token。结果必须绑定 HEAD、base、策略与模型配置；请求失败、输出不完整和过期结论阻断该项检查。

接入需要明确 API base URL、模型 ID、认证方式和使用额度；密钥通过 GitHub Secret 或专用 broker 提供。初次以只报告模式核对误报和覆盖，再决定是否作为 required gate。当前部署不需要 LLM API，也没有占位的“Agent 已批准”状态。
