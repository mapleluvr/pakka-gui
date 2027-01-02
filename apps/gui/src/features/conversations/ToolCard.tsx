import type { PocketMessage, PocketPart } from "@pakka/protocol/pocket";
import { TextContent, ContentHeading, type ContentBindings } from "./TextContent.js";
import type { ReactNode } from "react";
import { ImageContent } from "./ImageContent.js";
import { useDisclosure } from "./ReadingState.js";
import type { AnswerOrigin } from "./figures/progress.js";
import type { ToolContent } from "./transcript.js";
import { UiIcon } from "@pakka/webui-sdk/icons";
import { ToolDetails } from "./ToolDetails.js";
import { firstLine, toolPresentation, toolProgress } from "./tool-presentation.js";
import { readableThought } from "./transcript.js";

export function Thinking({
  parts,
  identity,
  actions,
  ...bindings
}: ContentBindings & {
  parts: readonly { index: number; part: Extract<PocketPart, { type: "thinking" }> }[];
  identity: string;
  actions?: ReactNode;
}) {
  const [open, setOpen] = useDisclosure(identity);
  const [individual, setIndividual] = useDisclosure(identity + "/parts");
  const first = parts[0];
  if (!first) return null;
  const complete =
    parts.length > 1 &&
    parts.every(({ part }) => !part.contentReference || part.contentReference.previewComplete);
  const originals = () =>
    parts.map(({ part, index }, n) => (
      <TextContent
        key={index}
        panel={{ title: parts.length === 1 ? "思考摘要" : `思考摘要 · 第 ${n + 1} 段` }}
        extraActions={!complete && n === 0 ? actions : undefined}
        text={part.thinking}
        reference={part.contentReference}
        {...bindings}
      />
    ));
  return (
    <details
      className="thought-row"
      data-activity-key={identity}
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="thought-summary">
        <UiIcon name="thought" />
        <span>Thinking</span>
        <span className="thought-excerpt">{firstLine(first.part.thinking)}</span>
        <UiIcon name="chevron" className="activity-chevron" />
      </summary>
      {open &&
        (complete ? (
          <div className="thought-body">
            <TextContent
              compact
              text={parts.map(({ part }) => part.thinking).join("\n\n")}
              extraActions={actions}
              {...bindings}
            />
            {parts.some(({ part }) => part.contentReference?.source === "entry") && (
              <details
                className="thought-parts"
                open={individual}
                onToggle={(e) => setIndividual(e.currentTarget.open)}
              >
                <summary>分段原文与搜索</summary>
                {individual && originals()}
              </details>
            )}
          </div>
        ) : (
          originals()
        ))}
    </details>
  );
}
export function MessageBody({
  origin,
  message,
  identity,
  heading,
  extraActions,
  ...bindings
}: ContentBindings & {
  origin?: AnswerOrigin;
  message: PocketMessage;
  identity: string;
  heading?: ReactNode;
  extraActions?: ReactNode;
}) {
  const format = message.role === "assistant" ? "markdown" : "text";
  const singleText =
    typeof message.content === "string" ||
    (message.content.length === 1 && message.content[0]?.type === "text");
  return (
    <>
      {heading && !singleText && <ContentHeading heading={heading}>{extraActions}</ContentHeading>}
      {typeof message.content === "string" ? (
        <TextContent
          heading={heading}
          extraActions={extraActions}
          answerOrigin={message.role === "assistant" ? origin : undefined}
          text={message.content}
          reference={message.contentReference}
          format={format}
          {...bindings}
        />
      ) : (
        message.content.map((part, index) => {
          const key = `${identity}/${index}/${part.contentReference?.id ?? "inline"}`;
          switch (part.type) {
            case "text":
              return (
                <TextContent
                  key={key}
                  heading={singleText ? heading : undefined}
                  extraActions={singleText ? extraActions : undefined}
                  answerOrigin={
                    message.role === "assistant" && origin
                      ? { ...origin, firstPart: (origin.firstPart ?? 0) + index }
                      : undefined
                  }
                  text={part.text}
                  reference={part.contentReference}
                  format={format}
                  {...bindings}
                />
              );
            case "thinking":
              return readableThought(part) ? (
                <Thinking key={key} identity={key} parts={[{ index, part }]} {...bindings} />
              ) : null;
            case "image":
              return (
                <ImageContent
                  key={key}
                  data={part.data}
                  mimeType={part.mimeType}
                  reference={part.contentReference}
                  {...bindings}
                />
              );
            default:
              return null; // Rendered once by the transcript's source-aware tool index.
          }
        })
      )}
    </>
  );
}
export function ToolCard({
  tool,
  assembling,
  identity,
  source,
  actions,
  ...bindings
}: ContentBindings & {
  tool: ToolContent;
  assembling?: boolean;
  identity: string;
  source: string;
  actions?: ReactNode;
}) {
  const [open, setOpen] = useDisclosure(identity);
  let status = assembling ? "接收参数" : "调用已记录";
  if (tool.result) status = tool.result.isError ? "失败" : "已结束";
  else if (tool.live)
    status = { pending: "待执行", running: "执行中", done: "已结束" }[tool.live.status];
  const presentation = toolPresentation(tool);
  const { excerpt, icon, elapsed } = presentation;
  const progress = !open && (assembling || tool.live) && toolProgress(tool);
  const stale = bindings.connection.operationSignal?.aborted;
  if (stale && !tool.result) status = "上次状态：" + status;
  const running = !stale && !tool.result && tool.live?.status === "running";
  return (
    <details
      className="tool-card"
      data-activity-key={identity}
      open={open}
      data-tool-call-id={tool.callId}
      data-source-conversation={source}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="tool-summary">
        <UiIcon name={icon} />
        <code className="tool-excerpt">{progress || excerpt || tool.name}</code>
        <span className="tool-trailing">
          {(progress || excerpt) && <span className="tool-kind">{tool.name}</span>}
          <span className="tool-status" data-error={tool.result?.isError || undefined}>
            {tool.result && <UiIcon name={tool.result.isError ? "error" : "check"} />}
            {running && <UiIcon className="activity-spinner" name="spinner" />}
            {status}
            {elapsed && ` · ${elapsed}`}
          </span>
        </span>
        <UiIcon name="chevron" className="activity-chevron" />
      </summary>
      {open && (
        <ToolDetails
          tool={tool}
          identity={identity}
          presentation={presentation}
          actions={actions}
          {...bindings}
        />
      )}
    </details>
  );
}
