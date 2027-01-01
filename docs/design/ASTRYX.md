# 用 Astryx 设计 Pakka GUI

设计一个界面时，先回答用户会把它当作哪一种已有操作。**同一种任务应让人认出同一种做法；换入口、换主题或变窄后，用户仍可沿用上次学会的操作。** 优先复用任务的交互与视觉，再决定组件和布局。Pakka 的特色值得花在阅读、工作对象、操控方式和信息密度上。

## 在现有工作里做三次判断

1. **提出前，找参照。** 在[界面设计过程](GUI-EXPERIENCE.md#新页面与实质改版)的能力映射里，用一句话写清「从哪里来 → 此刻要判断或做什么 → 完成或取消后回哪里」。找一个已采用的真实页面和当前 Astryx 的候选能力。指明继承哪些行为、外观和状态，哪些差异由任务决定。用户给过具体参考时先还原那个状态。入口归属靠任务判断，例如属于当前对话的协作操作放在对话操作中，正文优先承载消息。
2. **实现时，先组合，后补差异。** 先看未加业务样式的 Astryx 组合。用公开 props、variant、尺寸、主题 token 和已有布局解决问题。出现差异时，先查实际渲染元素、父级 CSS、焦点、滚动容器和宿主挂载位置。把两种页面共用的视觉决定放到同一个可修改的地方；键盘语义、对象身份和业务状态分别由各自所有者负责。新页面不复制一份主题。
3. **Review 时，复走任务，再决定修到哪一层。** 将真实参照和候选调到同一状态、主题、窗口和缩放，对照观察；再选一个最容易露出差异的条件，例如窄窗、长名称、切换配色、键盘或数据未到。改共享模式，同时抽查一个其他消费者和一个不该变化的例外。用真实 GUI 操作与截图判断；稳定的行为和尺寸关系补成测试。PR 沿用现有 Mechanism / Verification，写明复用来源、必要偏差和实际检查，原始证据留本机。

日常修订只展开涉及的判断。无需独立表格。一个可用的说明：「插件目录沿用模型编辑『常规与端点』的选中态；保留多行说明和按钮语义。悬停另一行仍能认出当前项；键盘焦点可以和选中项分离。」

## 从任务找到实现

先在本仓查用例，再按需求词查锁定版本随包提供的组件文档，最后核对公开入口和实际共享 Runtime。下面的 PowerShell 在仓库根目录运行；前两步只需完成标准安装，最后一步使用本次 `npm run build:runtime` 或完整构建产物。

```powershell
rg -n '放弃修改|AlertDialog|settings-action-row' apps/gui/src
rg --no-ignore -il 'discarding unsaved|destructive action' node_modules/@astryxdesign/core/src -g '*.doc.mjs'
node -e "const m=require('./apps/gui/dist/assets/runtime/asset-manifest.json'); console.log(m.runtime.id, Object.keys(m.imports).filter(s=>/\/(AlertDialog|Collapsible|ScrollableArea)$/.test(s)))"
```

按需阅读命中的 `*.doc.mjs` 中的 usage、示例、props、注意事项，以及对应类型声明。比如 `AlertDialog` 的文档直接列出丢弃草稿、默认焦点和窄屏行为。也可用 Astryx 官方组件目录发现候选。文档中的示例可能对应其他版本；只从项目支持的公开入口导入，不依赖包内源码、生成类名或另一份 React / Astryx。共享 Runtime 升级需另核兼容性。

### 常用模式索引

| 用户任务 | 复用起点与适用范围 | 现场检查 |
| --- | --- | --- |
| 选主机后再选对话 | [快速投递](../../apps/gui/src/features/fleet/FleetExperience.tsx) 的两级 adaptive `Selector`；上级切换实际工作主机，下级只消费当前连接的清单 | 换主机、换账号、空清单与断连分别走一次；保留正文，不能投到旧目标 |
| 从预设改为自定义 ID | [ProtocolField](../../apps/gui/src/features/settings/ProtocolField.tsx) 先用 `Selector`，手填期间使用 `TextInput` 和明确的应用、取消操作 | 区分「查看兼容项」与「应用到草稿」；Esc 退出手填，焦点回入口 |
| 在连接配置里设置密钥或请求头 | [ProviderCredentials](../../apps/gui/src/features/settings/ProviderCredentials.tsx) 以 Astryx `TextInput` 编辑头名，`Button` 明确替换、移除、撤销。沿用账户表单的原生密码输入，只同步当前 DOM 属性，避免在序列化标记中保留新值 | 先确认主机和提供商；逐字段对照仅列操作与名称。旧值不回填，撤销与移除分开。按保存区实际高度为焦点留位置，行内撤销回原动作。丢回执后按原请求核对，不再次发送密钥 |
| 新建对话时指定目录与预设 | [WorkspaceEditor](../../apps/gui/src/features/conversations/WorkspaceEditor.tsx) 的 `Collapsible` 组合 [DirectoryField](../../apps/gui/src/ui/DirectoryField.tsx) 和 `Selector`；草稿交给表单保管 | 选目录、换预设、收起再展开；键盘能回到展开按钮，短窗能读到路径末段；收起不创建对话 |
| 读回答、定位原句 | [RecordSearch](../../apps/gui/src/features/conversations/RecordSearch.tsx) 组合 ConversationPanel、OverlaySearch、Button，结果为含时间与高亮摘录的原生按钮；正文使用 GFM 语义表格和代码区，块操作复用 IconButton | 核对本地与整段覆盖、原工具组、折行与复制对象、虚拟行回填；折行键用专用图形表达当前换行方向 |
| 边读边调参、作答 | [回答内图解与练习](../../apps/gui/src/features/conversations/figures/AnswerFigures.tsx) 组合 Slider、RadioList、Button；共用主题表面把参数和比较图放在一起。业务几何用 SVG，另给方向、符号和数值 | 滑块先到、比较项后到；零点、整行触控和改选都在原位。判题后焦点落在结果，保留卷尾得分和去向。核对键盘、短窗与归档后的同一控件 |
| 一边输入一边跟进回复 | [输入区](../../apps/gui/src/features/conversations/Composer.tsx) 回执与阅读导航各自占位；[消息历史](../../apps/gui/src/features/conversations/HistoryBody.tsx) 让活动条承载工具当前输出和可展开的重试摘要，正文沿阅读方向排版 | 首条与后续分别核对发送、工具、归档和失联；减弱动效、搜索旧段、暂停跟随时不把旧正文指成生成中 |
| 从系统浏览器返回原账户 | [ProviderLoginLink](../../apps/gui/src/features/settings/ProviderLoginLink.tsx) 用 Astryx `Button` 区分打开与复制，域名单列；回填沿用账户表单的密码输入和原生折叠区 | 同一登录只自动请求一次；核对短屏上的回填错误、当前来源与取消回执。切换授权目标时清退旧输入 |
| 保存前对照并撤销单项 | [配置保存区](../../apps/gui/src/features/settings/ModelConnectionsView.tsx) 的 `Collapsible` 只展开明细；仅有一个控件时如[设备链接有效期](../../apps/gui/src/features/identity/InvitationForm.tsx)，直接显示该控件 | 展开不写入，撤销后可继续核对，末项移除后回到编辑区 |
| 对照身份与维护步骤 | [版本与运行](../../apps/gui/src/features/settings/HostVersionView.tsx) 的 Astryx `CollapsibleGroup`，可并列展开；[接入说明](../../apps/gui/src/features/fleet/HostEnrollmentHelp.tsx) 共用内容 | 两组同时展开还能对照原 Session；长路径能折行；某字段未知仍可读其他字段 |
| 在目录或分组中认出当前项 | [插件](../../apps/gui/src/features/settings/PluginManager.tsx)、[提供商目录](../../apps/gui/src/features/settings/ModelConnectionsView.tsx)与[模型字段](../../apps/gui/src/features/settings/FieldInspector.tsx) 共用 [`settings-rail-option`](../../apps/gui/src/features/settings/settings-patterns.css)；区分按钮和 tab | 对照底色、起边、粗细、行尾分隔线；hover 当前行时选中标记保留，键盘焦点可区分，切换不跳动 |
| 在同一行输入并执行操作 | [模型目录](../../apps/gui/src/features/settings/ProviderOverview.tsx) 的 `TextInput` + `Button`，用 [`settings-action-row`](../../apps/gui/src/features/settings/settings-patterns.css) 共享局部触控尺寸 | 量可见输入框外沿与相邻动作的高度、基线，排除标签和内部文字框；变窄后允许整项换行 |
| 丢弃当前编辑再返回或切换 | [模型编辑器](../../apps/gui/src/features/settings/ModelConnectionsView.tsx) 统一处理会丢草稿的导航，Astryx `AlertDialog` 承接决定 | 从直接放弃、返回、选另一对象和以当前内容新建进入；先聚焦保留，Esc / 取消保留草稿并回焦，危险动作与取消可辨，确认只影响说明中的对象，待核对写入受保护 |
| 看设置、编辑字段、滚动长内容 | [设置与原生滚动](../../apps/gui/src/app/style.css)：内容分组用间距和表面层次，字段保留轮廓。新滚动区域先查 `ScrollableArea`，已有原生滚动区沿用主题滑块色和透明轨道 | 对照「模型与 Thinking」和选择框；保留焦点、命中范围、滚动机制及触摸与强制色回退。无界只针对内容外框和轨道底色 |
| 从本人回执核对一项工作 | [InputActivity](../../apps/gui/src/features/conversations/InputActivity.tsx) 复用 ConversationPanel，宽屏并列清单和 [工作记录](../../apps/gui/src/features/conversations/WorkInspection.tsx)，窄屏单列返回。沿用阅读区 `details`、`reader-action`、工具原文定位和 Astryx Button | 后来的答复不覆盖前条未决；工具回执与成功分列。Esc 退回原行，再退回工具入口；同文恢复稿先保留再明确发送。见[交互契约](GUI-EXPERIENCE.md#从发送状态核对工作) |
| 在阅读中打开协作 | [对话操作](../../apps/gui/src/features/conversations/ConversationView.tsx) 安排位置，[协作](../../apps/gui/src/features/conversations/Collaboration.tsx) 持有草稿和核对入口 | 收起不挤占正文；菜单内同类动作对齐；把可拖动的驻留入口移到动作下，检查展开时能点到动作、收起后原处能点到插件；关闭回到触发位置，有未决工作仍能找到，个人模式不新增入口 |

### 浮层反向登记

从任务找到使用方，再沿承载面追到样式来源。下列路径相对 `apps/gui/src/`。宿主卡面的表面、弱黑影、遮罩和强制色回退由 [app/overlays.css](../../apps/gui/src/app/overlays.css) 提供。登记是影响范围，实际验收另列场景。

| 承载面 / 样式入口 | 消费者 | 局部契约 |
| --- | --- | --- |
| Astryx `Dialog` / `AlertDialog` 的公开 `className="gui-modal"` | 身份与成员：IdentityControls、PeopleView、PersonEditor；设置：AppearanceView、ExtensionSettingsView、ModelConnectionsView、ModelReferenceSearch、PluginManager；编辑：AgentPresetsView、ConversationProfileView、PresetFileDialog、DirectoryField；对话：Composer、ConversationSettings、Dictation、ForkConversation、ModelPicker、WorkspaceDialog、ConversationExtensions、ModChecks；插件宿主：InstanceView | 复用 Astryx 的阻断、焦点管理和关闭机制。自定义仅作用于宿主选定的卡面；插件内容沿用自身契约。放弃草稿仍先聚焦「继续编辑」。 |
| 本对话插件功能与校对 / integrations/pakka/plugin-entries.css | ConversationExtensions、ModChecks | 菜单项复用相同触控布局。菜单收起时焦点交还摘要，Dialog 独立挂载；标题和重查保留，正文单独滚动。 |
| 回答插图 / features/conversations/figures/figures.css | AnswerFigures、Illustration | 复用 Dialog、Button 放大原图。大图使用可聚焦的局部双向滚动，关闭返回触发位置。正文图注和来源说明保留，失效时不展示旧图。 |
| 草稿交接 / features/materials/materials.css | Composer 输入方式 MoreMenu、MaterialReview、Attachments | Dialog 共用标题、可滚动正文与操作栏，长图和原像素各自滚动；把目标与主机留在确认处。标准接收面沿用 Button；画板需要按原像素平移，用原生 Canvas、模式按钮与同一接收操作。同一展示期内授权和版本核对通过时保留原图像节点；隐藏、关闭或失权时释放对应局部图与 URL。单次选区结果和监听随作用域释放。 |
| `RailDialog`、`.rail-drawer` / app/rail/sidebar.css | WorkspaceNavigation 账户、搜索、移动抽屉；Organize 文件夹与工作分组；ModelFieldJumpModal | 抽屉保持贴边；基础按钮 reset 低于选中规则，表单规则避开 Astryx 输入框内部。 |
| `ModalShell` / features/fleet/fleet-experience.css | FleetExperience 名册、配对、指纹冲突、Modpack、收件箱及投递；LocalHostModal、RemoteHostModal | 页脚操作独立于滚动区。指纹冲突保留显式决定，外点和 Esc 均不能跳过。 |
| `.native-sheet` / features/settings/model-connections.css | AdvancedModelFields | 保留编辑现场和长内容滚动。 |
| `ConversationPanel` / conversation-panels.css；`details` / floating-composer.css、shell-top.css | RecordSearch 对话搜索、InputActivity、NotebookTool；ReadingWidth 与对话操作 | 非模态，无遮罩。只处理工具条临时浮层；正文内的展开项维持自身行为。 |
| `.notice` / app/notices.css；Astryx 菜单与选择器 / 锁定版主题 | NoticeViewport；ActivityStrip、Composer、工作区目录、PersonalOrganization、ThinkingPicker、ProfileFields 等 | 通知与驻留按钮分开；菜单、选择器沿用组件的弹出和窄屏适配。 |

**选择器与搜索。** [OverlaySearch](../../apps/gui/src/ui/OverlaySearch.tsx) 组合 Astryx `TextInput`、搜索图标与清空，供搜字段、搜索对话和模型选择复用。搜索控件占一层轮廓；每个消费者保留自己的过滤、键盘导航与回焦。

- [ModelPicker](../../apps/gui/src/features/conversations/ModelPicker.tsx) 有三个直接调用点、四个业务入口。ConversationModelPicker 对接对话模型，个人默认动作单独装配；ModelDefaultsView 选默认模型；ProfileFields 供 Conversation Profile 与 Agent Presets 两个编辑器使用，只回填草稿。ModelReferenceSearch 挑参考字段，ProviderOverview 管理供应商目录。
- [ProfileFields](../../apps/gui/src/features/profiles/ProfileFields.tsx) 用 Astryx `Selector` 的 adaptive 展示 Thinking；[DirectoryField](../../apps/gui/src/ui/DirectoryField.tsx) 同时供 ProfileFields、WorkspaceEditor 和兼容 ConversationSettings 选目录。按[触控矩阵](GUI-EXPERIENCE.md#手机端验收)打开选择器，检查取消、回填和底栏可达性。
- 增加宿主浮层时，用 `rg 'gui-modal|<Dialog|<AlertDialog|<dialog|<RailDialog|<ModalShell|<ConversationPanel' apps/gui/src` 回查同类入口，同步本表。核对普通卡片、贴边抽屉、字段与高风险确认各自的视觉边界，避免全局替换 Astryx shadow token。

### 怎样判断过度自绘

先做一个可反驳的检查：**拿掉这层定制，会失去哪项用户能力？** 对功能近似的 Astryx 组件，具体试一次所需状态、键盘、触摸或承载方式。原生语义元素、业务布局与已有兼容路径可以保留。给新控件重写焦点、弹层、滚动、选中反馈，或用整页的 `button` / `input` 选择器重涂后代时，说明现有方案缺什么、影响范围和退出条件。能靠移除覆盖恢复标准行为，优先删除覆盖。

尤其检查「看似复用」：导入相同组件，祖先规则仍可能把按钮抬高、把危险与取消涂成同色；复制高亮值会让同类页面下次各改一遍。可用同一主题下隔离组合与实际页面对照定位。遇到遮挡，检查祖先堆叠上下文和重叠点实际接收事件的元素；同一坐标在展开和收起时应分别命中对应对象。尺寸和交互关系的回归示例见[真实编辑器与 Shell 测试](../../apps/gui/scripts/test-model-connections-redesign.mjs)。

## 让每次反馈改进下一次开发

| 找到的原因 | 本次收口 | 谁会直接受益 |
| --- | --- | --- |
| 现成能力没被找到，或调用方式和页面样式抵消了已有行为 | 修用法、删干扰，补充可搜的任务词和真实入口 | 下一位做相同操作的人 |
| 两个地方需要相同视觉规则，业务语义不同 | 同批迁走重复决定；共用 token、局部样式或布局，分别保留状态和无障碍语义 | 已有的两处及下一处 |
| 同一交互需要完整复用 | 在拥有该任务的最窄公共层维护组合和回归；仅有视觉相似时保持轻量 | 同类任务的全部入口 |
| 最小 Astryx 组合中仍能复现通用缺陷或能力缺口 | 在现有任务记录锁定版本、最小组合、预期与实测、临时适配位置和撤除条件，交给 Design System 维护者评估；能力进入项目版本后回验并移除适配 | 不同产品和插件的使用者 |

**把第二次采用算作一次设计系统交付。** 例如，插件目录对照模型字段复用选中态时，再检查提供商目录。三处共用起边和选中反馈后，只需在一处解决 hover 抹掉选中标记的问题。把这条交互写进模式索引和两个真实消费者的对照测试，后续页面可以直接采用。反之，若只有同一个按钮的字重相似，沿用 Astryx 的 variant 即可。

发现第二个真实消费者时，由本次改动者检查能否一起消除分叉。跨仓改动分开授权；已有公开能力不够时，以通用场景向上游反馈。共享改进与页面功能同等纳入交付，哪怕结果只删了一层 CSS。Review 时问两个问题：**再做第三处，需要重新决定什么？下次调整这处视觉或行为，要改几个地方？** 复盘看后续真实页面有没有直接采用、相同问题有没有复发、临时覆盖有没有退掉。组件 import 数、CSS 行数和新建抽象数量都不能单独回答这些问题。

**给 Design System 留出可完成的工作。** Review 发现通用缺口时，由发现者在原任务留下最小复现及受影响的调用点，明确由谁核对上游、什么版本或事件触发回验。影响操作安全或键盘可用性的缺口优先；其余按实际受影响的任务、出现频次和下一处采用机会排序。补一个难以发现的使用示例、修一个默认值、验证一个版本升级并删除适配，都可以独立完成。以首个真实消费者验证改进，有第二处时再核对迁移成本。
