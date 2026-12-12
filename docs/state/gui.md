# Pakka GUI 当前契约状态

仓库根目录执行 `npm ci` 和 `npm run build` 可生成 `apps/gui/dist/index.html`。静态站点和 Tauri 壳共用该目录。`@pakka/gui-sdk` 与 `@pakka/webui-sdk` 的根入口、`/react` 和 `/icons` 分别解析到同一共享模块。

Pakka GUI native 应用和前端应用共用 [apps/gui/package.json](../../apps/gui/package.json) 中的产品版本。Windows 原生包通过 `npm run tauri:windows` 生成，预发布命名与 PR 编译要求见 [仓库规范](../../AGENTS.md#2-native-版本与-pr-编译)。

Fleet 入口为 `apps/gui/src/features/fleet/FleetContext.tsx` 的 `FleetProvider` 和 `useFleet()`。节点名册使用 `pakka.gui.fleet.v1` 保存显示信息、端点和 TOFU 指纹。工作区草稿与待核对回执分开管理。消息、Profile、模型连接、通知和 Session 预算的未确认写入，可在绑定有效时按原请求有界自动查询。查询不重发写操作；未获确认时保留原请求及写入锁，提供手动查询。历史回执只说明原操作结果，当前设置另行读取。节点连接使用公开客户端的 `externalAuth` 和宿主管道传输 RPC、SSE、模组资源与原文下载。浏览器同源模式继续通过 Cookie 连接。

启动时优先检查已批准的连接路径。唯一端点的瞬时连通性错误允许一次只读 ping 重试；配对、停机、发送和设置写入保持原请求身份。原生实例启动和 Fleet 工作台握手分别结算，失败后自动复读本机状态，旧快照标明时效。进程号在用时提示可能复用，依据实例状态引导连接或等待核对。异常退出后的写入占用通过[本机维护契约](../architecture/NATIVE-HOST.md#42-启动失败与原会话恢复)逐份核对并独立确认。真实窗口和故障回归见[启动与恢复验证](../verification/CONNECTION-RECOVERY.md)。

跨层资源预算分别为 JSON 8 MiB、原生资产 relay 64 MiB、Fleet 单资源缓存准入 32 MiB；进入 Fleet 缓存的资源须满足其准入条件。权威实现见 [原生传输](../../apps/tauri/crates/host-core/src/transport.rs) 与 [资源缓存](../../packages/fleet/src/bundle-store.ts)。模型批量写入上限见下文。

浏览器宿主在加载插件前捕获配对 URI 解析、字符码检查、响应属性读取、流读取、字节复制、UTF-8 解码、JSON 解析和私有 Map 操作，避免插件替换这些原型方法后观察配对码或会话令牌。配对码通过 ASCII base64url 校验后直接组成 JSON 字符串，不向 `toJSON` 钩子传递含令牌的对象；会话响应必须具有自身字段，会话令牌仍遵循 43 字符协议约束。原型攻击回归在独立 JS realm 中运行桥与插件，以保留浏览器原生 Web API 的边界，避免把 Node/Undici 内部对 Node 原型的依赖当作浏览器行为。浏览器与 Rust 宿主的 ping 响应体读取失败保留已有凭据，允许 Fleet 尝试其他已批准端点；签名或节点身份校验失败仍撤销会话。

原生异步请求绑定发起时的登录身份，网络等待后复核原 binding，再取凭据或改状态；晚到请求不能采用重新配对后的授权。插件资源先并发装载和解析、检环，再按依赖顺序创建 Blob；任一失败须等待并发分支收尾并释放资源。设置页与移动端辅助栏按需加载，已挂载视图继续保留编辑现场。实现边界见 [原生宿主](../architecture/NATIVE-HOST.md) 与 [Fleet](../../packages/fleet/README.md)。

应用级扩展写命令在发送请求前保留应用锁和 Conversation 原请求。第二次存储写入失败时撤销尚未发送请求的应用锁；无 `composer` 的旧应用回执由首个接续 Conversation 同步登记所有权，迁移失败时保留原应用回执，不留下 Conversation 副本。

Session 与对话目录提供直接创建 Session、创建对话与分状态空入口；首页和侧栏统一指向「管理 Session 与对话」。界面 Typography、Fleet 控件尺寸、菜单面板和配对/模组/插件空状态遵循 [GUI 交互与视觉契约](../design/GUI-EXPERIENCE.md)。验收范围与实际结果见 [交互整备验证](../verification/INTERACTION-POLISH.md)。

cwd 选择器的「新建文件夹」在当前显示的主机目录内创建一个子目录，创建后进入新目录，由「选择此目录」回填原表单。创建立即写入磁盘；取消选择保留目录。同名冲突保留名称，结果未知时要求刷新核对并禁止自动重发。窄屏选择器支持内部滚动以访问完整表单和底部操作。使用 `@pakka/protocol` / `@pakka/client` 的公开目录创建能力，完整权限由目标 Pakka 主机核验。实际验收见 [目录创建验证](../verification/CWD-DIRECTORY-CREATION.md)。

在「提供商与模型」中选定提供商后，「获取提供商模型列表」请求该节点读取已配置的提供商端点。发现结果独立预览；自定义提供商支持预填新增模型或在无草稿、无待核对回执且已配置默认协议时批量追加，单次最多 64 项。批量操作仍执行原生校验、原请求登记、写入与回执核对。传输失败后结果保持未知，写入锁定，直到查到原请求结果；不会自动重发。旧节点通过能力协商提示需要升级。

统一顶栏承载真实节点状态、延迟、Mods 与最近资源页返回入口。对话阅读时顶栏无边界，只有活跃视图可以挂载标题及工具栏；宽屏单排，窄屏双排且工具栏保持单行。桌面侧栏内容可收起并保留分区 icon rail。已打开页面仅收录资源工作页与临时页；设置与固定工作台继续挂载并保留编辑现场。设置分为本客户端与当前主机，模型配置草稿/待核对标记按连接隔离。

对话输入区就地显示发送和排队回执，最终答复状态在「我的输入」核对。运行中使用默认发送方式时，Enter 在草稿里换行，用户可以明确选择「调整当前工作」或「本轮结束后执行」。空对话提示首条消息的发送方式。窄屏将用量与刷新收进「对话操作」，搜索本页预览时为命中消息留出独立阅读区。搜索期间临时缩短长草稿预览，关闭时恢复高度。原生实测见 [对话工作台验证](../verification/CONVERSATION-WORKBENCH.md)。

会话[模型选择器](../design/GUI-EXPERIENCE.md#会话模型选择器)分别消费模型目录、当前对话配置和个人新对话默认。目录读取绑定当前连接、页面作用域和本次查询；翻页携带目录版本，重试从当前搜索条件的首页开始。加载时保留上一页作为参照，只有本次返回的结果可操作。切换对话模型后重读配置和匹配的模型能力，在同一身份的历史刷新中保留已确认的一对结果。其他节点、登录、对话或新身份重新读取。个人默认写入使用独立的原请求和版本，确认后重读当前值。原生走查见[模型选择器验证](../verification/CONVERSATION-MODEL-PICKER.md)。

模型配置采用提供商目录与配置双视图；进入具体模型时隐藏提供商栏，通过八类字段检查台、跨分类 `/` 速跳、原生字段与参考元数据编辑。草稿显示字段 Diff 与撤销，按需显示保存 Dock；受保护字段继续由宿主管理。

Agent Presets 与 Conversation Profile 使用节点公布的 `agent-presets`、`conversation-profile` 能力。旧节点继续使用已有的基础对话配置。全局目录和 Conversation 使用独立的写入回执与草稿，分别绑定当前节点登录和节点、登录、Session、Conversation。传输中断后保留原请求并锁定重复写入。便携文件使用公开 `pakka.agent-preset.v1` 结构。视觉与交互见 [Agent Presets 与 Conversation Profile](../design/GUI-EXPERIENCE.md#agent-presets-与-conversation-profile)。

Windows GUI 使用当前 Windows 用户的 DPAPI（Data Protection API）加密保存按节点签发的登录授权。重开后首次连接会核验节点签名、指纹、已批准端点和到期时间，再复用原授权。原生退出登录、忘记节点、指纹失配和节点 RPC 返回的未授权响应会清除相应本地凭据。其他平台的原生 GUI 及浏览器回退仍使用内存凭据。「设备与访问」中的「我的登录授权」列出当前身份尚未到期、尚未撤销的登录，当前登录位于首行。同一台电脑上的桌面应用、浏览器及再次配对可以各自取得授权。

本机版本管理从缺能力任务保留节点、Person、Session 和原返回位置，预览可信固定发行并取得目标绑定的原生确认，调用维护 CLI 完成正常停机、冷备份、离线检查与选择入口。原更新按发行及 Session 查询，启动后核对原 Session 和实际运行发行。任务提示随维护阶段变化；只有当前连接确认所需能力且原维护核对完成才提供继续原任务，返回时清理任务标记。主动维护入口持续可达。运行发行、下一启动选择与候选各有来源，停止与版本未知分别表达。

Fleet 的「版本与运行」在业务 Runtime 停止后仍可打开目标管理通道。首次接入核对目标 OS 已登记的管理地址、Session 与 TLS 证书；管理凭据从具体登录派生并保存在原生凭据库，Windows 使用独立 DPAPI 域。登录撤销/过期影响该份派生权限；其他独立有效登录等权。重新接入使用当前有效业务登录并重新经 OS 确认。页面存储只保存原操作 ID 与目标绑定，响应中断后查询原操作，更新路径只接受目标批准的固定发行。

版本页和未接入管理弹窗提供可展开的目标 OS 接入步骤：固定 CLI、原 HOME/Session、TLS 叶证书、批准发行及 enroll/serve。grant 404 与当前连接的 `host-management.enrollment` 声明共同证明当前通道未装配；没有声明时保留旧版本/未登记未知，不由 404 单独推定未登记。旧 CLI 缺少命令时引导先更新。

本目录记录已落地的模块能力边界：

- 节点发现、配对与模组协商契约见 [../architecture/MODPACK-PROTOCOL.md](../architecture/MODPACK-PROTOCOL.md)。
- 原生宿主（Tauri v2）传输与安全存储契约见 [../architecture/NATIVE-HOST.md](../architecture/NATIVE-HOST.md)。
