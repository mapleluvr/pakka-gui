import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import type { PocketSnapshot } from "@pakka/protocol/pocket";
import type { EntryRef } from "./notebook/source-actions.js";
import { PocketRemoteError } from "@pakka/client/pocket";
import { supported, sameTarget } from "./retry/service.js";
import { RetryTrace, generationState } from "./retry/RetryControls.js";
import type {
  ConversationInputHistory,
  WebUiResults,
  GenerationRetryItem,
} from "@pakka/protocol/webui";
import type { UiContext } from "@pakka/webui-sdk";
import {
  describeFailure,
  requestSignal,
  type PakkaConnection,
} from "../../integrations/pakka/connection.js";
import { inputStatus } from "./input-labels.js";
import { ReadingIcon } from "./ReadingIcons.js";
import { codeEnvelope } from "./codemode-preview.js";

type Row = ConversationInputHistory["items"][number];
type Result = WebUiResults["primary-work.read"];
type Found = Extract<Result["inspection"], { status: "found" }>;
type Attempt = Found["attempts"][number];
type Query = { workId?: string; cursor?: Result["cursor"] };
type Load = { page: Found } | { message: string };

const attemptState: Record<Attempt["status"], string> = {
  preparing: "准备中",
  "local-refusal": "本地未发",
  "possible-send": "可能已发出",
  response: "有响应记录",
  "provider-refusal": "服务方拒绝",
  unknown: "结果未知",
};
const reasons: Record<NonNullable<Attempt["reason"]>, string> = {
  projection: "材料准备",
  budget: "预算",
  authority: "执行权限",
  source: "来源",
  capacity: "容量",
  protocol: "协议",
  unavailable: "服务不可用",
  "input-limit": "输入超限",
  "joint-limit": "输入与输出合计超限",
  inconsistent: "记录不一致",
  transport: "传输异常",
};
const conditions: Record<Found["eligibility"]["reason"], string> = {
  "local-refusal": "主机在发送前拒绝了这次尝试。",
  "input-limit": "输入超限，当前不能直接继续。",
  "route-changed": "模型路由已变化。",
  unresolved: "有尝试仍缺少结算证据，后续回复不会改变这条记录。",
  queue: "对话中有输入在排队，未指明是哪条输入。",
  active: "对话中有工作正在进行，未指明是哪项工作。",
  stale: "工作位置已变化。",
  incomplete: "工作记录不完整。",
  settled: "本次工作已结束。",
  unavailable: "主机暂时无法判断。",
};
function stopPoint(attempt: Attempt, inGeneration = false) {
  const label = inGeneration
    ? `整项工作第 ${attempt.position} 次请求`
    : `第 ${attempt.position} 次`;
  const outcome =
    inGeneration && attempt.status === "unknown" ? "上游处理未确认" : attemptState[attempt.status];
  return `${label} · ${outcome}${attempt.reason ? " · " + reasons[attempt.reason] : ""}`;
}

// The host authorizes the original receipt. The currently loaded incarnation can be different.
function matches(result: Result, { receipt }: Row, query: Query) {
  const original = receipt.target,
    actual = result.target;
  const a = result.cursor,
    b = query.cursor;
  return (
    result.actorId === receipt.actorId &&
    result.receiptId === receipt.id &&
    original.key === actual.key &&
    original.profile === actual.profile &&
    original.sessionId === actual.sessionId &&
    original.conversationId === actual.conversationId &&
    original.incarnation === actual.incarnation &&
    a?.revision === b?.revision &&
    a?.workId === b?.workId &&
    a?.beforeAttempt === b?.beforeAttempt &&
    a?.beforeGroup === b?.beforeGroup &&
    (result.inspection.status !== "found" ||
      ((!query.workId || query.workId === result.inspection.workId) &&
        (!b || b.revision === result.inspection.revision) &&
        (!receipt.entryId || receipt.entryId === result.inspection.entryId)))
  );
}

type Location = { entries: PocketSnapshot["entries"]; locate(source: EntryRef): void };
export function WorkInspection({
  ui,
  connection,
  item,
  entries,
  locate,
}: Location & {
  ui: UiContext;
  connection: PakkaConnection;
  item: Row;
}) {
  const stamp = JSON.stringify([item.receipt.status, item.receipt.entryId]);
  const [{ stamp: observed, query, loaded }, setView] = useState<{
    stamp: string;
    query: Query;
    loaded?: Load;
  }>({ stamp, query: {} });
  const region = useRef<HTMLElement>(null);
  const page = loaded && "page" in loaded ? loaded.page : null;
  const workId = page?.workId ?? query.workId;
  // A receipt can move from queued to placed to answered without changing its ID.
  // Discard the old page before painting the new status, but retain a known work.
  if (stamp !== observed) setView({ stamp, query: workId ? { workId } : {} });

  const read = useEffectEvent(
    async (current: Query, signal: AbortSignal): Promise<Load | "restart"> => {
      const { id, target } = item.receipt;
      const result = await connection.services.request(
        { op: "primary-work.read", target, receiptId: id, ...current },
        { signal },
      );
      if (!matches(result, item, current))
        return { message: "工作记录与原输入或查看范围不符。请返回输入清单重新核对。" };
      const next = result.inspection;
      switch (next.status) {
        case "found":
          return { page: next };
        case "stale":
          // At most one restart. Never mix a stale page with the new history.
          return current.cursor
            ? "restart"
            : { message: "原工作记录已变化，请返回输入清单重新核对。" };
        case "unlinked":
          return { message: "尚未找到关联工作。输入可能仍在排队，或原记录缺少关联。" };
        case "unavailable":
          return { message: "当前来源无法核对这条输入的工作。仍可查看输入回执。" };
      }
    },
  );
  useEffect(() => {
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, requestSignal(ui.signal, connection)]);
    function finish(result: Load | "restart") {
      if (signal.aborted) return;
      setView((current) => {
        if (current.query !== query) return current;
        return result === "restart"
          ? { stamp: current.stamp, query: { workId: query.workId } }
          : { ...current, loaded: result };
      });
    }
    if (region.current) region.current.scrollTop = 0;
    void read(query, signal).then(finish, (error) =>
      finish({
        message:
          error instanceof PocketRemoteError && error.code === "UNSUPPORTED"
            ? "当前主机不支持查看工作。仍可查看输入回执。"
            : describeFailure(error, "read"),
      }),
    );
    return () => controller.abort();
  }, [ui, connection, query]);
  function request(cursor?: Result["cursor"]) {
    if (!loaded) return;
    region.current?.focus({ preventScroll: true });
    setView({ stamp, query: workId ? { workId, ...(cursor ? { cursor } : {}) } : {} });
  }
  return (
    <section className="work-inspection" aria-label="工作记录" ref={region} tabIndex={-1}>
      <header>
        <strong>工作记录 · 原回执：{inputStatus[item.receipt.status]}</strong>
        <button
          type="button"
          className="reader-action input-refresh"
          aria-label="重新核对工作"
          title="重新核对工作"
          disabled={!loaded}
          onClick={() => request()}
        >
          <ReadingIcon name={loaded ? "refresh" : "processing"} />
        </button>
      </header>
      <p className="input-preview">
        {Array.from(item.preview).slice(0, 80).join("")}
        {item.truncated || Array.from(item.preview).length > 80 ? "…" : ""}
      </p>
      {!loaded && (
        <p className="muted" role="status">
          正在核对这条输入的工作…
        </p>
      )}
      {loaded && "message" in loaded && <p role="status">{loaded.message}</p>}
      {page && (
        <>
          {supported(connection) && (
            <WorkRetries ui={ui} connection={connection} page={page} item={item} />
          )}
          <WorkEvidence
            page={page}
            status={item.receipt.status}
            earlier={!!query.cursor}
            entries={entries}
            locate={locate}
            target={item.receipt.target}
          />
          <div className="work-pages">
            {query.cursor && (
              <button type="button" className="reader-action" onClick={() => request()}>
                回到最近
              </button>
            )}
            {page.nextCursor && (
              <button
                type="button"
                className="reader-action"
                onClick={() => request(page.nextCursor)}
              >
                更早记录
              </button>
            )}
          </div>
        </>
      )}
    </section>
  );
}

// Work inspection is anchored by the original receipt. Retry records are read
// through today's binding, then joined only on the same input, work and owner.
function WorkRetries({
  ui,
  connection,
  item,
  page,
}: {
  ui: UiContext;
  connection: PakkaConnection;
  item: Row;
  page: Found;
}) {
  const [data, setData] = useState<
    { items: readonly GenerationRetryItem[]; partial: boolean } | "failed"
  >();
  const { receipt } = item;
  useEffect(() => {
    const c = new AbortController();
    const signal = AbortSignal.any([
      c.signal,
      requestSignal(ui.signal, connection),
      AbortSignal.timeout(8000),
    ]);
    const { sessionId, conversationId } = receipt.target;
    async function read() {
      const { resolution } = await connection.services.request(
        { op: "resource.resolve", reference: { kind: "conversation", sessionId, conversationId } },
        { signal },
      );
      if (
        resolution.status !== "loaded" ||
        resolution.target.sessionId !== sessionId ||
        resolution.target.conversationId !== conversationId
      )
        throw Error("Unavailable");
      const result = await connection.services.request(
        { op: "generation-retry.read", target: resolution.target, entryIds: [page.entryId] },
        { signal },
      );
      signal.throwIfAborted();
      if (!sameTarget(result.target, resolution.target)) throw Error("Wrong conversation");
      setData({
        items: result.items.filter(
          (g) =>
            g.workId === page.workId &&
            g.inputEntryId === page.entryId &&
            g.receiptId === receipt.id,
        ),
        partial: result.truncated,
      });
    }
    void read().catch(() => {
      if (!c.signal.aborted) setData("failed");
    });
    return () => c.abort();
  }, [connection, ui, receipt.id, receipt.target.sessionId, receipt.target.conversationId, page]);
  if (!data) return null;
  if (data === "failed") return <p className="muted">暂时无法核对生成重试。仍可查看原工作记录。</p>;
  if (!data.items.length && !data.partial) return null;
  const count = data.items.reduce((n, i) => n + i.retries, 0);
  return (
    <details className="panel-details work-retries">
      <summary>
        生成记录{count ? " · 重试 " + count + " 次" : ""}
        {data.partial ? "（部分）" : ""}
        {data.items.length === 1 && " · " + generationState[data.items[0]!.state]}
      </summary>
      {data.items.map((item) => (
        <RetryTrace
          key={item.generationId}
          item={item}
          work={(attemptId) => {
            const matching = page.attempts.filter((a) => a.attemptId === attemptId);
            return matching.length === 1
              ? stopPoint(matching[0]!, true)
              : "本页未匹配到唯一的原尝试";
          }}
        />
      ))}
    </details>
  );
}

type Target = Row["receipt"]["target"];

// Work groups identify the *call* entry; the reader needs a separately authorized
// result. Never guess by adjacency or use a same-named call from a fork.
function resultLocations(entries: Location["entries"], target: Target) {
  const { sessionId, conversationId } = target;
  const calls = new Map<string, string | null>();
  const results = new Map<
    string,
    {
      id: string;
      name: string;
      failed: boolean;
      parts: { title: boolean; source?: EntryRef }[];
    } | null
  >();
  for (const entry of entries) {
    if (
      entry.conversationId !== conversationId ||
      (entry.sourceConversationId ?? conversationId) !== conversationId
    )
      continue;
    for (const message of entry.messages) {
      if (message.role === "assistant" && typeof message.content !== "string") {
        for (const part of message.content)
          if (part.type === "toolCall") calls.set(part.id, calls.has(part.id) ? null : entry.id);
      }
      if (message.role !== "toolResult" || !message.toolCallId) continue;
      const id = message.toolCallId;
      if (!calls.get(id) || results.has(id)) {
        results.set(id, null);
        continue;
      }
      const name = message.toolName ?? "工具";
      const failed = Boolean(message.isError);
      const parts =
        typeof message.content === "string"
          ? [
              {
                type: "text" as const,
                text: message.content,
                contentReference: message.contentReference,
              },
            ]
          : message.content;
      const titled = name === "codemode" && !!codeEnvelope(parts, failed);
      results.set(id, {
        id,
        name,
        failed,
        parts: parts.map((part, index) => {
          const title = titled && index === 0;
          const ref = part.contentReference;
          if (
            part.type !== "text" ||
            ref?.source !== "entry" ||
            ref.encoding !== "text" ||
            ref.entryId !== entry.id ||
            ref.callId !== id ||
            (ref.sourceConversationId ?? conversationId) !== conversationId
          )
            return { title };
          return {
            title,
            source: { kind: "tool-result", sessionId, conversationId, content: ref },
          };
        }),
      });
    }
  }
  return (entryId: string) =>
    Array.from(results).flatMap(([id, r]) => (r && calls.get(id) === entryId ? [r] : []));
}

function WorkEvidence({
  page,
  earlier,
  entries,
  target,
  status,
  locate,
}: Location & { page: Found; earlier: boolean; target: Target; status: Row["receipt"]["status"] }) {
  const locations = useMemo(() => resultLocations(entries, target), [entries, target]);
  const last = page.attempts.at(-1);
  const groups = page.toolGroups;
  const reason = page.eligibility.reason;
  const conversationLimit = reason === "active" || reason === "queue";
  return (
    <>
      <div className="work-summary" role="status">
        <strong>
          {page.unresolved
            ? "工作记录中有尝试结果未决"
            : conversationLimit
              ? "原输入回执 · " + inputStatus[status]
              : conditions[reason]}
        </strong>
        {page.unresolved && (
          <p>{conversationLimit ? conditions.unresolved : conditions[reason]} 请勿据此重复发送。</p>
        )}
        {conversationLimit && <p>{conditions[reason]}</p>}
        <p>
          共 {page.attemptCount} 次尝试 · {page.groupCount} 组工具
        </p>
        {page.unresolved && (
          <p>工作记录无法确认全部请求的处理或计费情况。工具回执仅说明收到了结果。</p>
        )}
        {last && (
          <p>
            {earlier ? "本页最后：" : ""}
            {stopPoint(last)}
          </p>
        )}
      </div>
      <p className="muted">这里只核对记录，不会继续执行。尝试次数不代表请求已发出。</p>
      <details className="panel-details">
        <summary>工具回执 · 本页 {groups.reduce((n, g) => n + g.resultCount, 0)} 条</summary>
        <p>「已配对」表示调用均有回执。请查看原结果确认是否成功。</p>
        <ol>
          {groups.map((g) => {
            const receipts = locations(g.entryId);
            return (
              <li key={g.position}>
                第 {g.position} 组 · {g.resultCount} 条回执 · {g.complete ? "已配对" : "配对不全"}
                <small className="identifier">调用位置 {g.entryId}</small>
                {receipts.length <= g.resultCount &&
                  receipts.map(({ id, name, failed, parts }) => (
                    <div key={id} className="work-result-parts">
                      {failed && <small>{name} 报告失败</small>}
                      {!parts.length && <small>当前历史页没有结果片段。</small>}
                      {parts.length === 1 && parts[0]?.title && (
                        <small>只有标题，未见输出正文。</small>
                      )}
                      {parts.map(({ source, title }, index) => {
                        const label = title
                          ? "标题"
                          : parts.length === 1
                            ? "结果"
                            : "第 " + (index + 1) + " 段";
                        return source ? (
                          <button
                            key={index}
                            type="button"
                            className="reader-action work-result"
                            aria-label={`查看 ${name} ${label} · 第 ${g.position} 组 · ${id}`}
                            onClick={() => locate(source)}
                          >
                            查看 {name} {label}
                          </button>
                        ) : (
                          <small key={index}>
                            {name} {label} · 当前页无法定位原文。
                          </small>
                        );
                      })}
                    </div>
                  ))}
                {receipts.length !== g.resultCount && <small>当前历史页无法定位全部结果。</small>}
              </li>
            );
          })}
        </ol>
      </details>
      <details className="panel-details">
        <summary>尝试记录 · 本页 {page.attempts.length} 次</summary>
        <p>
          未采集 HTTP 状态码与响应流覆盖。以下为 token
          估量、额度和拒绝时的报告，不能用来计费。「—」表示未记录。
        </p>
        <ol>
          {page.attempts.map((a) => (
            <li key={a.attemptId}>
              {stopPoint(a)}
              <small>
                输入估量 {a.inputTokens ?? "—"} · 输出额度 {a.outputTokens ?? "—"} ·
                拒绝时报告的输入 {a.providerInputTokens ?? "—"}
              </small>
              <small className="identifier">
                尝试 ID {a.attemptId}
                {a.retryOf && " · 重试自 " + a.retryOf}
              </small>
            </li>
          ))}
        </ol>
      </details>
      <details className="panel-details">
        <summary>工作详情</summary>
        <dl>
          <dt>工作</dt>
          <dd>{page.workId}</dd>
          <dt>版本</dt>
          <dd>{page.revision}</dd>
          <dt>输入位置</dt>
          <dd>{page.entryId}</dd>
          <dt>主机条件 · 不代表操作权限</dt>
          <dd>
            {page.eligibility.status === "continue"
              ? "符合续行条件"
              : page.eligibility.status === "cut"
                ? "需要另行裁切"
                : "不可续行"}
          </dd>
        </dl>
      </details>
    </>
  );
}
