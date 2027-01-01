import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Button } from "@astryxdesign/core/Button";
import { OverlaySearch } from "../../ui/OverlaySearch.js";
import { ConversationPanel, useConversationPanelTrigger } from "./ConversationPanel.js";
import { ComposerIcon } from "./ComposerIcons.js";
import { useMountedSources, useWithdraw } from "./ReadingState.js";
import { readDenied } from "./answer-read.js";
import type { ContentBindings } from "./TextContent.js";
import {
  dateLabel,
  timeLabel,
  readRecord,
  rowTime,
  type SearchResult,
  type Mark,
  type HistoryHit,
  type Match,
} from "./record-pages.js";
import type { useRecordPages } from "./useRecordPages.js";
import { preview, type TranscriptRow } from "./transcript.js";
import { readContent } from "../../integrations/pakka/content.js";
import { requestSignal } from "../../integrations/pakka/connection.js";

type Records = ReturnType<typeof useRecordPages>;
const fieldLabels = {
  text: "正文",
  thinking: "思考摘要",
  arguments: "工具参数",
  toolName: "工具名",
  toolCallId: "工具调用",
  error: "错误",
  display: "记录",
  stopReason: "停止原因",
};
function localText(
  row: TranscriptRow,
  bindings: ContentBindings,
  sources: ReadonlyMap<string, string>,
) {
  if (row.kind === "message" && row.message.role === "assistant" && sources.size) {
    const { content, contentReference } = row.message;
    const loaded = (ref: unknown, text: string) => {
      if (!ref) return text;
      const key = JSON.stringify([bindings.conversation, ref]);
      return sources.get("read:" + key) ?? sources.get(key) ?? text;
    };
    return typeof content === "string"
      ? loaded(contentReference, content)
      : content
          .map((p) =>
            p.type === "text"
              ? loaded(p.contentReference, p.text)
              : p.type === "image"
                ? p.mimeType
                : "",
          )
          .join("\n");
  }
  if (row.kind === "activity") return [row.label, ...row.items.map(preview)].join("\n");
  if (row.kind === "replyIssue") return row.occurrences.map(preview).join("\n");
  return preview(row);
}
function localTitle(row: TranscriptRow) {
  switch (row.kind) {
    case "message":
      return row.message.role === "assistant"
        ? "助手"
        : row.message.role === "user"
          ? "用户"
          : "工具结果";
    case "display":
      return "记录";
    case "activity":
      return "工具与思考";
    case "replyIssue":
      return "回复异常";
  }
}
function localResults(
  records: Records,
  query: string,
  bindings: ContentBindings,
  sources: ReadonlyMap<string, string>,
) {
  const matches: Mark[] = [];
  const needle = query.toLocaleLowerCase();
  for (const row of records.rows) {
    const value = localText(row, bindings, sources);
    if (!value) continue;
    const index = value.toLocaleLowerCase().indexOf(needle);
    if (index < 0) continue;
    const head = Math.max(0, index - 40);
    matches.push({
      key: row.key,
      title: localTitle(row),
      timestamp: rowTime(row, records.page.times),
      snippet: value.slice(head, index + query.length + 60),
      start: index - head,
      end: index - head + query.length,
    });
  }
  return matches.reverse();
}
// A hit can start in the middle of a serialized declaration. Never decode it
// into controls. Quote just the matching text when field delimiters intrude;
// retain the immutable server hit and its byte offset for opening the original.
function excerpt(item: Match) {
  if (item.title !== "正文" && item.title !== "助手") return item;
  const { snippet, start, end } = item;
  const syntax =
    /<!--pakka-ui:|-->|"(?:items|question|options|correct|explanation|svg|alt|props|group|input|label|id|title|type|version|ref|mode)"\s*:|",\s*"\w+"\s*:/;
  if (!syntax.test(snippet)) return item;
  const left = snippet.slice(0, start);
  const right = snippet.slice(end);
  const opening = Math.max(left.lastIndexOf('"'), left.lastIndexOf("\n"));
  const closing = right.search(/["\r\n]/);
  const begin = opening < 0 ? 0 : opening + 1;
  const stop = closing < 0 ? snippet.length : end + closing;
  return { ...item, snippet: snippet.slice(begin, stop), start: start - begin, end: end - begin };
}
function Snippet({ item: original }: { item: Match }) {
  const item = excerpt(original);
  const before = Array.from(item.snippet.slice(0, item.start).replace(/\s+/g, " "));
  const after = Array.from(item.snippet.slice(item.end).replace(/\s+/g, " "));
  return (
    <span className="record-snippet">
      {before.length > 24 && "…"}
      {before.slice(-24).join("")}
      <mark>{item.snippet.slice(item.start, item.end)}</mark>
      {after.slice(0, 36).join("")}
      {after.length > 36 && "…"}
    </span>
  );
}
export function FocusQuote({ item, bindings }: { item: Mark; bindings: ContentBindings }) {
  const hit = item.hit;
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const controller = useRef<AbortController>(null);
  const excerpt = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (text) excerpt.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [text]);
  const withdraw = useWithdraw();
  useEffect(() => () => controller.current?.abort(), [item]);
  async function original() {
    if (controller.current) {
      controller.current.abort();
      controller.current = null;
      setBusy(false);
      return;
    }
    if (!hit?.content) return;
    const c = new AbortController();
    controller.current = c;
    setBusy(true);
    const signal = AbortSignal.any([
      requestSignal(bindings.ui.signal, bindings.connection),
      c.signal,
      AbortSignal.timeout(15000),
    ]);
    try {
      const chunk = await readContent({ ...bindings, reference: hit.content }, hit.offset, signal);
      if (!signal.aborted)
        setText(chunk.text.slice(0, 600) + (chunk.text.length > 600 || !chunk.complete ? "…" : ""));
    } catch (err) {
      if (!c.signal.aborted) {
        if (readDenied(err)) withdraw?.();
        else setText("暂时无法核对该处原文。");
      }
    } finally {
      if (!c.signal.aborted) {
        controller.current = null;
        setBusy(false);
      }
    }
  }
  return (
    <aside className="record-focus" aria-label="搜索命中">
      <small>
        {item.title}
        {hit?.callId && " · " + hit.callId}
      </small>
      <Snippet item={item} />
      {hit?.content && (
        <Button
          variant="ghost"
          label={busy ? "取消读取" : text ? "收起片段" : "从命中处看原文"}
          onClick={() => (text ? setText("") : void original())}
        />
      )}
      {text && (
        <div
          ref={excerpt}
          tabIndex={0}
          className="record-excerpt"
          role="region"
          aria-label="命中处原文"
        >
          {text}
        </div>
      )}
    </aside>
  );
}
export function RecordSearch({
  records,
  bindings,
  searchTarget,
  open,
  toggle,
}: {
  records: Records;
  bindings: ContentBindings;
  searchTarget: HTMLElement;
  open: boolean;
  toggle(value: boolean): void;
}) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [result, setResult] = useState<SearchResult>();
  const [notice, setNotice] = useState("");
  const [limit, setLimit] = useState(20);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<number>();
  const task = useRef<AbortController>(null);
  const withdraw = useWithdraw();
  const { connection, conversation, ui } = bindings;
  const paused = !!connection.operationSignal?.aborted;
  const supported = !paused && connection.serviceFeatures.includes("resource.search");
  const remote = !!result;
  function cancel() {
    task.current?.abort();
    task.current = null;
    setProgress(undefined);
    setBusy(false);
  }
  function clear() {
    cancel();
    setResult(undefined);
    setNotice("");
    setLimit(20);
  }
  function close() {
    clear();
    setQuery("");
    toggle(false);
  }
  const button = useConversationPanelTrigger(
    "search",
    open,
    () => {
      records.beginSearch();
      toggle(true);
    },
    close,
  );
  useLayoutEffect(() => {
    if (!open) close();
    else cancel();
    return () => task.current?.abort();
  }, [open, connection, conversation, ui, paused]);
  const valid = !!query.trim();
  const sources = useMountedSources(open && !remote);
  const matches = useMemo(
    () =>
      result
        ? result.hits.map((h) => ({
            ...h,
            title: h.callId && h.field === "text" ? "工具结果" : fieldLabels[h.field],
            hit: h,
          }))
        : valid && open
          ? localResults(records, query, bindings, sources)
          : [],
    [records.rows, records.page.times, result, query, open, valid, sources, conversation],
  );
  async function run(action: (signal: AbortSignal) => Promise<void>) {
    if (task.current) return;
    const c = new AbortController();
    task.current = c;
    setBusy(true);
    setNotice("");
    const signal = AbortSignal.any([requestSignal(ui.signal, connection), c.signal]);
    try {
      await action(signal);
    } catch (err) {
      if (!signal.aborted) {
        if (readDenied(err)) withdraw?.();
        else setNotice("暂时无法读取。当前结果仍可查看，请稍后重试。");
      }
    } finally {
      if (task.current === c) {
        task.current = null;
        setBusy(false);
        setProgress(undefined);
      }
    }
  }
  function search(prior?: SearchResult) {
    if (!prior) {
      setResult(undefined);
      setLimit(20);
    }
    void run(async (signal) => {
      const started = performance.now();
      let page = prior;
      for (let i = 0; i < 8; i++) {
        setProgress(page?.scanned ?? 0);
        const next = await readRecord(
          bindings,
          {
            op: "resource.search",
            reference: conversation,
            query,
            limit: 16,
            ...(page?.next ? { cursor: page.next } : {}),
          },
          signal,
        );
        signal.throwIfAborted();
        if (next.coverage === "changed" || (page && next.version !== page.version)) {
          setResult(undefined);
          setNotice("记录已变化，请重新搜索。");
          return;
        }
        const gaps = (page?.gaps ?? 0) + next.gaps;
        const hits = [...(page?.hits ?? []), ...next.hits];
        const scanned = (page?.scanned ?? 0) + next.scanned;
        page = { ...next, hits, gaps, scanned };
        setResult(page);
        setLimit(hits.length);
        if (!next.next || next.hits.length || performance.now() - started >= 1000) break;
      }
    });
  }
  function select(match: Mark | (HistoryHit & Match & { hit: HistoryHit })) {
    if ("key" in match) {
      records.focus(match);
      close();
      return;
    }
    if (!result) return;
    void run(async (signal) => {
      const error = await records.locate(match, result.version, signal);
      if (signal.aborted) return;
      if (error) {
        setNotice(error);
        setResult(undefined);
      } else close();
    });
  }
  const coverage = result
    ? "已保存 · " +
      (result.next
        ? "尚未查完"
        : result.gaps || result.coverage !== "complete"
          ? "有缺口"
          : "已查完") +
      " · " +
      result.scanned +
      " 条 · " +
      matches.length +
      " 处" +
      (result.next && result.gaps ? " · 有缺口" : "")
    : "已载入 · " + (valid ? matches.length + " 段匹配" : records.rows.length + " 段");
  return (
    <>
      {createPortal(
        <button
          type="button"
          className="reader-action"
          aria-label="搜索对话"
          title="搜索对话"
          ref={trigger}
          aria-controls={open ? id : undefined}
          {...button}
        >
          <ComposerIcon name="search" />
        </button>,
        searchTarget,
      )}
      {open && (
        <ConversationPanel
          kind="search"
          id={id}
          title="搜索对话"
          trigger={trigger}
          initialFocus={input}
          onClose={close}
        >
          <div className="record-search">
            <OverlaySearch
              ref={input}
              label="搜索已载入的记录"
              placeholder="搜索已载入的记录"
              value={query}
              onChange={(v) => {
                clear();
                setQuery(v);
              }}
            />
            <div className="record-toolbar">
              <span role="status" className="record-coverage">
                {busy
                  ? progress !== undefined
                    ? "已保存 · 已查 " + progress + " 条…"
                    : "正在定位…"
                  : coverage}
              </span>
              {busy ? (
                <Button
                  label="取消"
                  variant="ghost"
                  onClick={() => {
                    cancel();
                    setNotice("已停止读取。");
                  }}
                />
              ) : (
                supported &&
                (remote ? (
                  <Button label="改查已载入" variant="ghost" onClick={clear} />
                ) : (
                  <Button
                    className="record-remote"
                    label="搜全对话"
                    variant="ghost"
                    isDisabled={!valid || query.length > 128}
                    onClick={() => search()}
                  />
                ))
              )}
            </div>
            {notice && (
              <p role="status" className="record-note">
                {notice}
              </p>
            )}
            {!remote && (
              <p className="record-note">
                当前查找已载入的预览和保留的回答。
                {connection.operationSignal?.aborted
                  ? "连接恢复后可查更多。"
                  : !supported
                    ? "此主机不支持全对话搜索。"
                    : query.length > 128
                      ? "全对话关键词限 128 个字符。"
                      : "“搜全对话”查找主机已保存的文字。"}
              </p>
            )}
            {paused && result && (
              <p className="record-note">上次检索结果 · 恢复连接后可定位或继续查找。</p>
            )}
            {remote && result?.gaps !== 0 && (
              <p className="record-note">有 {result?.gaps} 条记录无法完整核对。</p>
            )}
            {matches.slice(0, limit).map((item, i) => (
              <button
                className="record-hit"
                type="button"
                key={i}
                disabled={busy || (paused && !!result)}
                onClick={() => select(item)}
              >
                <small>
                  {item.title}
                  {item.timestamp != null &&
                    " · " + dateLabel(item.timestamp) + " " + timeLabel(item.timestamp)}
                </small>
                <Snippet item={item} />
              </button>
            ))}
            {!result && matches.length > limit && (
              <Button label="显示更多" variant="ghost" onClick={() => setLimit((n) => n + 20)} />
            )}
            {result?.next &&
              (matches.length < 256 ? (
                <Button
                  className="record-next"
                  label="继续搜索"
                  variant="ghost"
                  isDisabled={busy || paused}
                  onClick={() => search(result)}
                />
              ) : (
                <p>已到结果上限，请缩小搜索范围。</p>
              ))}
          </div>
        </ConversationPanel>
      )}
    </>
  );
}
