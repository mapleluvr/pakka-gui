import { memo, useEffect, useLayoutEffect, useRef, useId, type ReactNode } from "react";
import { useUiContext } from "@pakka/webui-sdk/react";
import Markdown from "react-markdown";
import { useLiveInk } from "./useLiveInk.js";
import { useAnswerPart } from "./figures/stream.js";
import { AnswerFigures } from "./figures/AnswerFigures.js";
import { storedKey, type AnswerOrigin } from "./figures/progress.js";
import { CodeSample } from "./CodeSample.js";
import "./answer.css";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math-extended";
import { mathNotation, MathSpan } from "./MathNotation.js";
import { Button } from "@astryxdesign/core/Button";
import { IconButton } from "@astryxdesign/core/IconButton";
import { createPortal } from "react-dom";
import { UiIcon } from "@pakka/webui-sdk/icons";
import { OriginalIcon } from "./ReadingIcons.js";
import type { PocketContentReference } from "@pakka/protocol/pocket";
import type { UiContext } from "@pakka/webui-sdk";
import { OriginalContent } from "./OriginalContent.js";
import type { ContentSource } from "../../integrations/pakka/content.js";
import { useAnswerText } from "./answer-read.js";
import { useOriginalDisclosure, useReadingControls, useRegisterSource } from "./ReadingState.js";

export type ContentBindings = Omit<ContentSource, "reference"> & {
  ui: UiContext;
};

function CopyButton({
  text,
  label = "复制显示内容",
  compact = false,
  confirmation,
}: {
  text: () => string;
  label?: string;
  compact?: boolean;
  confirmation?: string;
}) {
  const ui = useUiContext();
  const key = useId();
  const report = (tone: "success" | "error", message: string) => {
    if (active.current && !ui.signal.aborted) ui.notice({ key, tone, message });
  };
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const feedback = compact ? "已复制消息预览" : "已复制显示内容";
  const copy = () => {
    if (!navigator.clipboard) {
      report("error", "当前浏览器无法复制，请选择文字后复制");
      return;
    }
    void navigator.clipboard.writeText(text()).then(
      () => {
        report("success", confirmation ?? feedback);
      },
      () => {
        report("error", "未能复制，请检查浏览器权限");
      },
    );
  };
  return (
    <div className="copy-action">
      {compact ? (
        <IconButton
          label={label}
          tooltip={label}
          icon={<UiIcon name="copy" />}
          variant="ghost"
          onClick={copy}
        />
      ) : (
        <Button label={label} variant="ghost" onClick={copy} />
      )}
    </div>
  );
}
function AnswerTable({ children }: { children?: ReactNode }) {
  const table = useRef<HTMLTableElement>(null);
  function read() {
    // Read the rendered cell grid rather than splitting Markdown delimiters.
    return Array.from(table.current?.rows ?? [], (row) =>
      Array.from(row.cells, (cell) => {
        const content = cell.cloneNode(true) as HTMLElement;
        for (const math of content.querySelectorAll(".katex"))
          math.replaceWith(math.querySelector("annotation")?.textContent ?? math.textContent);
        return content.textContent.replace(/[\t\r\n]+/g, " ").trim();
      }).join("\t"),
    ).join("\n");
  }
  return (
    <div className="answer-table">
      <div className="markdown-table" tabIndex={0} role="region" aria-label="表格">
        <table ref={table}>{children}</table>
      </div>
      <div className="table-copy">
        <CopyButton compact label="复制表格" text={read} confirmation="已复制表格（制表符分隔）" />
      </div>
    </div>
  );
}
const markdownComponents = {
  pre: CodeSample,
  span: MathSpan,
  a: ({ href, children }: { href?: string; children?: ReactNode }) =>
    href ? (
      <a href={href} target="_blank" rel="noopener noreferrer">
        {children}
      </a>
    ) : (
      <span>{children}</span>
    ),
  // Remote image markup remains a user-activated link, not an automatic external request.
  img: ({ src, alt }: { src?: string; alt?: string }) =>
    src ? (
      <a href={src} target="_blank" rel="noopener noreferrer">
        图片：{alt || "打开图片链接"}
      </a>
    ) : (
      <span>{alt || "图片链接不可用"}</span>
    ),
  table: AnswerTable,
};

export function ContentHeading({
  heading,
  children,
}: {
  heading: ReactNode;
  children?: ReactNode;
}) {
  return (
    <header className="message-heading">
      <span className="message-label">{heading}</span>
      <div className="message-actions">{children}</div>
    </header>
  );
}

function Frame({ title, children }: { title?: string; children: ReactNode }) {
  if (title)
    return (
      <section className="content-body tool-panel" aria-label={title}>
        {children}
      </section>
    );
  return <div className="content-body flow compact">{children}</div>;
}
export const ContentPreview = memo(function ContentPreview({
  text,
  format,
}: {
  text: string;
  format: "markdown" | "json" | "text";
}) {
  if (format === "markdown")
    return (
      <div className="markdown-body">
        <Markdown
          skipHtml
          remarkPlugins={[remarkGfm, remarkMath, mathNotation]}
          components={markdownComponents}
        >
          {text}
        </Markdown>
      </div>
    );
  if (format === "json") return <pre>{text}</pre>;
  return <p className="message-text">{text}</p>;
});
export function TextContent({
  answerOrigin,
  text,
  reference,
  format = "text",
  panel,
  preview,
  heading,
  extraActions,
  compact,
  ...bindings
}: ContentBindings & {
  heading?: ReactNode;
  extraActions?: ReactNode;
  compact?: boolean;
  text: string;
  reference?: PocketContentReference;
  format?: "markdown" | "text" | "json";
  answerOrigin?: AnswerOrigin;
  panel?: { title: string; originalTitle?: string };
  preview?: ReactNode;
}) {
  const [open, setOpen] = useOriginalDisclosure(
    `text:${JSON.stringify([bindings.conversation, reference])}`,
  );
  const original = reference?.source === "entry" && reference.encoding !== "base64";
  const originalView = useRef<HTMLDivElement>(null);
  const originalToggle = useRef<HTMLButtonElement>(null);
  const controls = useReadingControls();
  const reveal = useRef(false);
  useLayoutEffect(() => {
    if (!open || !original || !reveal.current) return;
    reveal.current = false;
    originalView.current?.focus({ preventScroll: true });
    originalView.current?.scrollIntoView({ block: "start", inline: "nearest" });
    // Short windows may show less than the original-content toolbar. Reveal
    // its search field while keeping focus off editable controls.
    originalView.current
      ?.querySelector("input")
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [open, original]);
  function closeOriginal() {
    setOpen(false);
    requestAnimationFrame(() => originalToggle.current?.focus());
  }
  function toggleOriginal() {
    reveal.current = !open;
    if (open) closeOriginal();
    else setOpen(true);
  }
  const region = useRef<HTMLDivElement>(null);
  const part = useAnswerPart(answerOrigin);
  const answer = useAnswerText(
    bindings,
    reference,
    region,
    format === "markdown" && !panel && !preview && !open,
    !!answerOrigin &&
      (!!part?.prior || text.includes("<!--pakka-ui:") || text.includes("pakka-image:")),
  );
  const clipped = reference?.previewComplete === false && answer.body === undefined;
  const blocked = clipped && answer.stage === "blocked";
  // Fragment boundaries are untrusted. Hide reserved record lines in this
  // literal preview only; do not join fragments or interpret them as markup.
  const rendered =
    part?.live?.text ??
    answer.body ??
    (clipped && answerOrigin
      ? text
          .split("\n")
          .map((line) =>
            line.startsWith("<!--pakka-ui:") || (line.endsWith("-->") && line.includes('"}'))
              ? "…"
              : line,
          )
          .join("\n")
      : text);
  useLiveInk(
    region,
    answerOrigin?.isLive && !clipped && !part?.live && !open && !preview && format === "markdown"
      ? rendered
      : undefined,
  );
  const semantic = useRef<(() => string) | null>(null);
  const key =
    answerOrigin &&
    !clipped &&
    !blocked &&
    format === "markdown" &&
    (rendered.includes("<!--pakka-ui:") || rendered.includes("pakka-image:"))
      ? storedKey(bindings, answerOrigin, reference)
      : undefined;
  const register = useRegisterSource();
  const sourceKey =
    key && !open ? "read:" + JSON.stringify([bindings.conversation, reference]) : undefined;
  useLayoutEffect(() => {
    if (register && sourceKey && semantic.current) return register(sourceKey, semantic.current());
  }, [register, sourceKey, rendered]);
  const prior = part?.prior && rendered.startsWith(part.prior.text) ? part.prior.state : undefined;
  const originalTitle = panel?.originalTitle ?? panel?.title ?? "";
  const originalLabel = open ? "收起原文" : `${originalTitle}原文与搜索`;
  const actions = (
    <>
      {!(open && original) && !blocked && (
        <CopyButton
          text={() => semantic.current?.() ?? rendered}
          compact={Boolean(compact || heading || panel)}
          label={
            panel
              ? `复制${panel.title}预览`
              : answer.body !== undefined
                ? "复制完整回答"
                : undefined
          }
          confirmation={
            panel
              ? `已复制${panel.title}预览`
              : answer.body !== undefined
                ? "已复制完整回答"
                : undefined
          }
        />
      )}
      {original &&
        !blocked &&
        (heading || panel || compact ? (
          <IconButton
            ref={originalToggle}
            label={originalLabel}
            tooltip={originalLabel}
            aria-expanded={open}
            icon={panel ? <UiIcon name="expand" /> : <OriginalIcon />}
            variant="ghost"
            onClick={toggleOriginal}
          />
        ) : (
          <Button
            ref={originalToggle}
            label={open ? "收起原文" : "原文与搜索"}
            variant="ghost"
            onClick={toggleOriginal}
          />
        ))}
      {extraActions}
    </>
  );
  return (
    <Frame title={panel?.title}>
      {open &&
        original &&
        controls &&
        createPortal(
          <Button
            className="original-back-control"
            label="返回消息预览"
            variant="ghost"
            onClick={closeOriginal}
          />,
          controls,
        )}
      {panel ? (
        <header className="tool-panel-heading">
          <h4>{open && original ? `${originalTitle}原文` : panel.title}</h4>
          <div className="tool-panel-actions">{actions}</div>
        </header>
      ) : (
        heading && (
          <ContentHeading heading={heading}>{open && original ? actions : null}</ContentHeading>
        )
      )}
      {!(open && original) && (
        <div ref={region} className="answer-render">
          {!blocked &&
            (preview ??
              (key || part?.live ? (
                <AnswerFigures
                  key={key ?? part?.key}
                  origin={answerOrigin!}
                  connection={bindings.connection}
                  original={key}
                  session={part?.live?.state}
                  prior={prior}
                  text={rendered}
                  copy={semantic}
                  components={markdownComponents}
                  plugins={[remarkGfm, remarkMath, mathNotation]}
                />
              ) : (
                <ContentPreview
                  text={rendered}
                  format={panel ? "json" : clipped ? "text" : format}
                />
              )))}
          {part?.incomplete && (
            <div className="preview-notice" role="status">
              仅显示已核对的部分，等待更新。
            </div>
          )}
          {clipped && (
            <div className="preview-notice" role="status">
              {blocked
                ? "当前无权阅读此内容。"
                : !original
                  ? "活动预览 · 归档后可核对正文"
                  : answer.stage === "failed"
                    ? "未能补齐回答，保留片段。"
                    : answer.stage === "pending"
                      ? "正在补齐回答 · 当前为片段"
                      : bindings.connection.operationSignal?.aborted
                        ? "这段记录尚未载入，显示已收到的片段。"
                        : "仅显示片段，可在原文中分段阅读或搜索。"}
              {answer.stage === "failed" && (
                <Button
                  className="answer-retry"
                  label="重试"
                  variant="ghost"
                  onClick={answer.retry}
                />
              )}
            </div>
          )}
        </div>
      )}
      {!panel && !(open && original) && (
        <div className={heading || compact ? "message-actions response-end" : "actions"}>
          {actions}
        </div>
      )}
      {!heading && !panel && open && original && <div className="actions">{actions}</div>}
      {open && original && (
        <div className="original-view" ref={originalView} tabIndex={-1}>
          <OriginalContent
            key={JSON.stringify(reference)}
            ui={bindings.ui}
            source={{
              connection: bindings.connection,
              conversation: bindings.conversation,
              reference,
            }}
          />
        </div>
      )}
    </Frame>
  );
}
