import type { IssueItem } from "../transcript.js";
import { useContext, useEffect, useState, type ReactNode } from "react";
import { Button } from "@astryxdesign/core/Button";
import { UiIcon } from "@pakka/webui-sdk/icons";
import type { AgentRef } from "@pakka/client/pocket";
import type {
  GenerationRetryItem as Item,
  GenerationRetryReason as Reason,
} from "@pakka/protocol/webui";
import { ReviewOriginal, useRetryWrite, type RetryHost, type RetryView } from "./service.js";
import "./retry.css";

const reasons: Record<Reason, string> = {
  overload: "模型服务暂时繁忙",
  "rate-limit": "请求过于频繁",
  quota: "可用额度不足",
  context: "上下文已满",
  auth: "身份验证失败",
  rejected: "请求被拒绝",
  interrupted: "生成中断",
  stopped: "已停止生成",
  unknown: "上次请求结果未知",
  unavailable: "模型服务暂时不可用",
};
export const generationState = {
  waiting: "等待中",
  running: "正在生成",
  failed: "失败",
  stopped: "已停止",
  exhausted: "已用完自动次数",
  unknown: "结果待核对",
  done: "已完成",
};
const trigger = { initial: "本轮首次请求", automatic: "自动重试", manual: "手动重试" };
const result = { started: "已开始", failed: "失败", unknown: "结果未知", done: "已完成" };
export function RetryTrace({
  item,
  diagnostics = [],
  work,
  render,
}: {
  item: Item;
  work?: (attemptId: string) => string;
  diagnostics?: IssueItem[];
  render?: (i: IssueItem) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const lastError = item.attempts
    .slice()
    .reverse()
    .find((a) => a.state === "failed");
  const http =
    lastError?.entryId && diagnostics.find((i) => i.entryId === lastError.entryId)?.issue.http;
  const cause = lastError?.reason && reasons[lastError.reason];
  const last = item.attempts.at(-1);
  const label = last && last.trigger !== "initial" ? trigger[last.trigger] : "请求记录";
  // Work inspection already has a disclosure. In the transcript, mount the
  // per-attempt diagnostics only when the reader opens this summary.
  const body = () => (
    <>
      {item.truncated && <p>只列出最近 {item.attempts.length} 次。总次数依主机记录。</p>}
      <ol>
        {item.attempts.map((a) => {
          const issues = diagnostics.filter((i) => i.entryId === a.entryId);
          const http = issues[0]?.issue.http;
          const text = [
            trigger[a.trigger],
            http ? "HTTP " + http : result[a.state],
            a.reason && reasons[a.reason],
            work?.(a.attemptId),
          ]
            .filter(Boolean)
            .join(" · ");
          return (
            <li key={a.attemptId}>
              {issues.length && render ? (
                <details className="retry-diagnostic">
                  <summary>{text}</summary>
                  {issues.map((issue) => (
                    <div key={issue.key}>{render(issue)}</div>
                  ))}
                </details>
              ) : (
                text
              )}
            </li>
          );
        })}
      </ol>
      <details className="retry-identities">
        <summary>技术详情</summary>
        <small className="identifier">
          生成 {item.generationId} · 工作 {item.workId}
        </small>
        {item.attempts.map((a) => (
          <small className="identifier" key={a.attemptId}>
            尝试 {a.attemptId}
            {a.entryId !== null && " · 记录 " + a.entryId}
          </small>
        ))}
      </details>
    </>
  );
  if (!render)
    return (
      <section className="retry-trace">
        <strong>生成尝试 · {generationState[item.state]}</strong>
        {body()}
      </section>
    );
  return (
    <details className="retry-trace" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>
        <UiIcon name="chevron" className="activity-chevron" />
        {[http && `HTTP ${http}`, cause, item.retries > 1 ? `最近一次${label}` : label]
          .filter(Boolean)
          .join(" · ")}
      </summary>
      {open && body()}
    </details>
  );
}
function left(deadline: number | null | undefined, view: RetryView) {
  return deadline == null
    ? null
    : Math.max(0, Math.ceil((deadline - view.snapshot.clock - performance.now()) / 1000));
}
export function RetryControls({
  item,
  target,
  view,
  ...host
}: RetryHost & { item: Item; target: AgentRef; view: RetryView }) {
  const { request, pending, busy, status } = useRetryWrite(
    host,
    { kind: "conversation", target },
    item.generationId,
  );
  const inspect = useContext(ReviewOriginal)(item);
  const current = view.snapshot.current === item;
  const [, tick] = useState(0);
  const seconds = left(item.dueAt, view),
    manual = left(item.manualAt, view);
  useEffect(() => {
    if (!current || (!seconds && !manual) || view.stale) return;
    const t = setTimeout(() => tick((n) => n + 1), 1000);
    return () => clearTimeout(t);
  }, [current, seconds, manual, view.stale]);
  // A dispatched request already has an activity strip. Keep the separate
  // control surface only while it carries a decision, warning or receipt.
  if (
    !pending &&
    !busy &&
    (item.state === "done" ||
      (item.state === "running" &&
        !view.stale &&
        !item.actions.length &&
        status !== "rejected" &&
        status !== "blocked"))
  )
    return null;
  const waiting = item.state === "waiting",
    expired = waiting && seconds === 0;
  const actionable = view.available && current && !expired && !pending && !busy;
  function act(action: "now" | "stop") {
    if (
      !actionable ||
      !item.actions.includes(action) ||
      left(item.dueAt, view) === 0 ||
      (action === "now" && manual !== null)
    )
      return;
    void request({
      kind: "action",
      target,
      workId: item.workId,
      generationId: item.generationId,
      revision: item.revision,
      action,
      requestId: crypto.randomUUID(),
    }).then(view.refresh);
  }
  const reason =
    item.reason && item.reason !== "stopped" && item.reason !== "unknown"
      ? reasons[item.reason]
      : null;
  const phase = view.stale
    ? "上次记录 · 正待核对"
    : waiting
      ? expired
        ? "等待主机确认"
        : seconds + " 秒后第 " + (item.automatic + 1) + "/" + item.limit + " 次"
      : item.state === "exhausted"
        ? "自动重试已用完"
        : item.state === "stopped"
          ? "重试已停止"
          : item.state === "unknown"
            ? "本次生成未完成。模型服务是否处理或计费，主机记录尚不能确认。"
            : null;
  return (
    <div className="retry-state">
      {item.state !== "done" && (item.state !== "running" || view.stale) && (
        <div className="retry-description">
          {[phase, reason, !phase && !reason ? "本次生成未完成" : null].filter(Boolean).join(" · ")}
        </div>
      )}
      {(item.state === "unknown" || item.state === "failed" || item.state === "exhausted") &&
        inspect && <Button label="核对原工作" variant="ghost" onClick={inspect} />}
      {item.state === "unknown" && (
        <>
          {!inspect &&
            item.receiptId &&
            host.connection.serviceFeatures.includes("primary-work.read") && (
              <small>可从「我的输入」查找本人原回执。</small>
            )}
          <small>核对只查主机记录，不会重新发送。</small>
        </>
      )}
      {current && !view.stale && manual !== null && (
        <small>
          {manual
            ? manual + " 秒后核对能否手动重试"
            : view.checking
              ? "正在核对手动重试资格"
              : "手动重试资格待核对"}
        </small>
      )}
      {current && !view.stale && item.reason === "interrupted" && item.actions.includes("now") && (
        <small>上次请求可能已经处理或计费。重试将发起新请求，可能再次计费。</small>
      )}
      {busy ? (
        <span role="status">正在核对主机决定…</span>
      ) : pending ? (
        <div className="retry-actions" role="status">
          {pending === "unreadable" ? (
            "本页重试原请求不可读，无法确认。"
          ) : (
            <>
              <span>
                {pending.kind === "action" && pending.action === "stop"
                  ? "尚未确认停止，主机可能仍会尝试。"
                  : "重试结果待核对，不会重复操作。"}
              </span>
              <Button
                label="核对重试结果"
                variant="ghost"
                onClick={() => void request().then(view.refresh)}
              />
            </>
          )}
        </div>
      ) : (
        <>
          {status === "rejected" && <span role="status">这次操作未获主机接纳。</span>}
          {status === "blocked" && <span role="status">无法保留原请求，未提交。</span>}
          {current && !view.stale && !expired && item.actions.length > 0 && (
            <div key={item.revision} className="retry-actions">
              {manual === null && item.actions.includes("now") && (
                <Button
                  label={waiting ? "立即重试" : "重试"}
                  isDisabled={!actionable}
                  onClick={(e) => {
                    if (e.isTrusted && e.detail <= 1) act("now");
                  }}
                />
              )}
              {item.actions.includes("stop") && (
                <Button
                  label="停止重试"
                  variant="ghost"
                  isDisabled={!actionable}
                  onClick={(e) => {
                    if (e.isTrusted && e.detail <= 1) act("stop");
                  }}
                />
              )}
            </div>
          )}
          {((current && (expired || manual === 0 || view.stale)) || item.state === "unknown") && (
            <Button
              label="核对重试状态"
              variant="ghost"
              isDisabled={view.checking}
              onClick={view.refresh}
            />
          )}
        </>
      )}
    </div>
  );
}
