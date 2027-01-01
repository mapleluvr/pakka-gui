# 回答内图解、练习与扩展

读者可以在回答中调整一个参数，比较结果，接着完成练习。作者应先用普通 Markdown 交代结论与必要出处。正文、控件表现、本机选项和发给模型的输入分别保存；读取旧回答只恢复表现和已知状态。交互见[在回答中调参和作答](../design/GUI-EXPERIENCE.md#在回答中调参和作答)。

## 从正文到界面

一条声明占一个顶层 HTML 注释块，独占一行、前后留空行。例如：

```md
每份成本固定，份数加倍时合计也加倍。

<!--pakka-ui:1 {"type":"range","id":"n","label":"份数","min":1,"max":20,"step":1,"value":4}-->

<!--pakka-ui:1 {"type":"metric","id":"cost","input":"n","group":"price","label":"合计","scale":2.5,"offset":0,"digits":2,"unit":"元"}-->
```

- [编译器](../../apps/gui/src/features/conversations/figures/compile.ts)沿用 Markdown 解析树。只取受权助手正文的根块；用户输入、引用、代码、工具与思考保持原语义。原始 HTML 仍跳过。JSON 内的 `<`、`>`、连续双连字符须转义。每正文段最多 128 条、合计 64 KiB，单条最多 16 KiB。连续前缀须收到行尾或有最终原件。前文已有的声明先保留；重复同名只采用第一份。未识别的版本或缺少依赖时降为说明，原文入口仍保留。
- 字段和闭集检查见 [declarations.ts](../../apps/gui/src/features/conversations/figures/declarations.ts)。声明 ID 在正文段内按 `^[a-z][a-z0-9-]{0,31}$` 命名。`range` 是整数格；`metric` 与 `vector` 引用前面的范围，通过 `scale × input + offset` 算值。相邻、同类、同组且同输入的比较项共享布局。有向量用首项的端点定尺，超界给文字提示。`quiz` 为 1–12 道单选题，2–8 个选项，`correct` 从零起。判定来自题卷，只作学习反馈。
- [实时正文](../../apps/gui/src/features/conversations/figures/stream.ts)依赖可选的 `resource.assistant-text`。Pocket 观察唤醒读取，以来源身份、段号和连续 UTF-16 位置接续。每个 Conversation 单飞；每轮最多 24 次读取，暂存最多 16 段、131072 个码元。未对齐保留已核部分。旧端仍按原阅读路径使用预览和归档。历史从对应 `contentReference` 取文，按服务返回的 `nextOffset` 续读，不使用实时字符位置。对已有声明线索或同源交接的归档段，自动读取上限 128 KiB；更长时可手动阅读原文。
- 宿主将同一实时来源明确指向原条目和消息，段号、前缀与声明版本仍一致时，才转接临时选项。当前阅读位置和可恢复的控件焦点随相同来源交接。临时来源丢失时不按文字或相邻顺序借用进度。正式状态用本机存储，范围包括[已核主机](../../apps/gui/src/integrations/pakka/workspace.ts)、本人、Session、当前及来源 Conversation、条目、消息与段、原文路径、ID、修订及声明 ID。配对连接按节点与指纹区分，同源 Web 按来源及握手提供的节点和指纹区分。主机重启后仍沿用同一来源；指纹或主机标识变化时重新开始，不自动迁移缺少绑定的试用版进度与作答原件。设备未保留原状态时，仍可阅读和查回本人已经送达的输入。
- 本地搜索和显示内容复制采用可读文字。主机搜索保留版本、原命中和字节位置，摘录仅展示匹配文本及附近可读部分。摘录本身不实例化组件。原文可单独读取和复制。

## 绘制与图片来源

`svg` 的 `title` 和 `alt` 独立可读。宿主按[静态几何子集](../../apps/gui/src/features/conversations/figures/geometry.ts)重建节点，根为带 `viewBox` 的 `svg`。支持分组、矩形、圆、椭圆、线、折线、多边形、路径和文字，允许受限变换及 `#rrggbb`、`currentColor`、`none` 等局部值。上限 384 个元素、根下 10 层、4096 个点坐标或路径记号合计。脚本、事件、页面样式、链接和外部资源不在子集内。无效图保留图注。

同一轮更早的成功工具结果可提供一张已有 PNG。两个 part 依次为短文本和图片，索引文本格式为 `pakka-image:1 img-<摘要前28位> <完整摘要> <来源短题>`，摘要取 PNG 字节的 SHA-256 小写十六进制。正文用独占一段的 `![图注](pakka-image:img-…)`；声明用 `image` 的 `ref`、`title` 和 `alt`。两者共用[来源读取器](../../apps/gui/src/features/conversations/figures/pictures.tsx)：

1. 从当前已载入窗口向前查本轮记录，遇到用户、缺口或异源停止。按工具调用、条目、消息、两个原引用路径和版本核对；查不到唯一来源就保留说明。
2. 用原引用按授权读取并核对摘要。每张至多 1 MiB，长宽各不超过 4096，最多 800 万像素；同一阅读作用域缓存至多 12 个请求，失败可手动重新核对。组件卸载释放显示 URL。
3. 显示已交付副本和工具来源。收到副本不代表模型看过图片。普通外链仍只在用户主动操作时打开。

## 已批准的表现扩展

在已获准、具有有效应用入口的 UI API 2 模块中额外导出 `answerFigures`。根类型出口是 `@pakka/gui-sdk` 的 `UiAnswerFigure`。保留[插件协商](MODPACK-PROTOCOL.md)和发布流程。宿主按连接、扩展 ID、本地 ID 与正整数版本选择唯一实现；作用域结束即撤下。缺席、重名、绘制失败或输出超出几何子集时保留作者的 `alt`。

```ts
import type { UiAnswerFigure } from "@pakka/gui-sdk";

export const answerFigures: readonly UiAnswerFigure[] = [
  {
    id: "bar",
    version: 1,
    draw({ filled }) {
      if (typeof filled !== "number" || !Number.isInteger(filled) || filled < 0 || filled > 10)
        return null;
      return {
        title: "进度",
        svg: `<svg viewBox="0 0 100 16"><rect width="${filled * 10}" height="16" fill="currentColor"/></svg>`,
      };
    },
  },
];
```

若扩展 ID 为 `measure`，选择它的声明为：

```md
<!--pakka-ui:1 {"type":"extension","id":"fraction","name":"measure/bar","version":1,"props":{"filled":6},"alt":"已完成十分之六。"}-->
```

每模块最多 16 个定义。宿主只传冻结的浅字典，至多 16 个有限数字或短字符串；实现自行验证所需字段。绘制是纯函数，可能重复调用；不读授权、不拉取资源、不写入。此处约束传入数据和可显示结果，插件代码仍须满足原有信任条件。

## 一轮作答与一次投递

`local` 只判题；`manual` 在查看结果后另行发送；`auto` 在作答前说明，答齐后由本人按「完成并发送作答」。未就绪时保留本地判题。切换作用域、中途忙碌、失联或目标变化均不能将先前的意图延后执行。派生界面不提交 Composer 中的草稿。

[投递与核对](../../apps/gui/src/features/conversations/figures/reply.ts)依赖原回答、本人的输入历史和当前受权目标。发起前核对活动页、身份、目标实例和本轮记录；以 `prompt` 投递可读编号、选择与判定，不附作者解释或草稿。本机按已核主机和本轮请求号保留完整目标与作答输入，未知时只按原请求查回。同一人、同一原题与同一轮次在不同设备上生成相同请求号；核对先使用本机同源原件，再按当前主机的本人回执确认。读到同一请求下另一页获接纳的不同选择时，分开展示本页结果和实际送达记录。主机已收到但未回答仍标明已送达。

同一持久主机和 Session 范围内，`requestId` 是 `iui.1.` 加下列数组经 `JSON.stringify`、UTF-8 编码后 SHA-256 的小写十六进制。轮次从 1 开始，主动重做才推进。选项、设备、临时 `serverId` 和可变运行绑定不参与派生；发起和查询仍核对本次连接及对应原操作的完整绑定。

```text
["pakka.answer", 1, personId, sessionId, conversationId, sourceConversationId,
 entryId, messageIndex, partIndex, reference.path, reference.id,
 reference.revision, quiz.id, round]
```

跨分支仅保留本地练习，不继承发送资格。与当前阅读权分开处理输入账本不可用；若访问被拒，重新核对对话读权，无法证实时收起记录。单独恢复权限、查找、挂载或查看原文都不会发起投递。
