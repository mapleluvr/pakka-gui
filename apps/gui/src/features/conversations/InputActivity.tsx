import { startEvent, type Trigger } from "../../integrations/pakka/diagnostics.js";
import {
  type Ref,
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { PocketSnapshot } from "@pakka/protocol/pocket";
import type { EntryRef } from "./notebook/source-actions.js";
import { readDenied } from "./answer-read.js";
import { WorkInspection } from "./WorkInspection.js";
import { Button } from "@astryxdesign/core/Button";
import {
  ConversationPanel,
  useConversationPanelTrigger,
  usePanelContext,
} from "./ConversationPanel.js";
import { InputReceiptRow } from "./InputReceiptRow.js";
import { createPortal } from "react-dom";
import { ComposerIcon } from "./ComposerIcons.js";
import { PocketRemoteError, type AgentRef } from "@pakka/client/pocket";
import { decodeTarget } from "@pakka/protocol/extension-rpc";
import type { ConversationInputHistory } from "@pakka/protocol/webui";
import type { UiContext } from "@pakka/webui-sdk";
import { claimPending, clearPending, readPending } from "../../integrations/pakka/pending.js";
import {
  describeFailure,
  requestSignal,
  type PakkaConnection,
} from "../../integrations/pakka/connection.js";

import { ReadingIcon } from "./ReadingIcons.js";
import { inputStatus } from "./input-labels.js";

type Control = {
  requestId: string;
  target: AgentRef;
  op: "abort" | "withdraw";
  id?: string;
};
function decodeControl(value: unknown): Control {
  if (
    !value ||
    typeof value !== "object" ||
    !("requestId" in value) ||
    typeof value.requestId !== "string" ||
    !("target" in value) ||
    !("op" in value) ||
    !["abort", "withdraw"].includes(String(value.op))
  )
    throw new Error("原控制请求不可读。");
  decodeTarget(value.target);
  if (value.op === "withdraw" && (!("id" in value) || typeof value.id !== "string" || !value.id))
    throw new Error("原回执不可读。");
  return value as Control;
}

/** Server-owned receipts; a lost mutation response only leads to observation. */
export function InputActivity({
  openWork,
  ui,
  connection,
  target,
  running,
  revision,
  page,
  entries,
  locate,
  setPage,
  disabled,
  live,
  stopTarget,
}: {
  openWork?: Ref<(id: string) => void>;
  stopTarget: HTMLElement | null;
  ui: UiContext;
  connection: PakkaConnection;
  target: AgentRef;
  running: boolean;
  revision: number;
  page: ConversationInputHistory | null;
  entries: PocketSnapshot["entries"];
  locate(source: EntryRef): void;
  setPage(page: ConversationInputHistory | null): void;
  disabled: boolean;
  live: boolean;
}) {
  const key = JSON.stringify([
    "pakka-input-control",
    connection.nodeId ?? connection.origin,
    connection.person.id,
    target.sessionId,
    target.conversationId,
  ]);
  const [pending, setPending] = useState<Control | "unreadable" | null>(() =>
    readPending(key, decodeControl),
  );
  const [cursor, setCursor] = useState<string | undefined>();
  const [displayedCursor, setDisplayedCursor] = useState<string | undefined>();
  const cause = useRef<Trigger>("open");
  function readPage(next?: string) {
    cause.current = "manual";
    setCursor(next);
    setRefresh((n) => n + 1);
  }
  const [refresh, setRefresh] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [reading, setReading] = useState(false);
  const [expanded, setExpanded] = useState(() => pending !== null);
  const [selected, select] = useState<string>();
  const [revoked, setRevoked] = useState(false);
  const from = useRef<HTMLButtonElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  const supportsWork = connection.serviceFeatures.includes("primary-work.read");
  const visible = !disabled && !revoked && !ui.signal.aborted && !connection.signal.aborted;
  const rows =
    visible && page
      ? page.items.filter(
          ({ receipt }) =>
            receipt.actorId === connection.person.id &&
            receipt.target.sessionId === target.sessionId &&
            receipt.target.conversationId === target.conversationId,
        )
      : [];
  const { activate } = usePanelContext();
  useImperativeHandle(openWork, () => (id) => {
    if (!supportsWork || !rows.some((row) => row.receipt.id === id)) return;
    activate("history");
    setExpanded(true);
    select(id);
  });
  const inspected =
    expanded && supportsWork && selected
      ? rows.find(({ receipt }) => receipt.id === selected)
      : undefined;
  useLayoutEffect(() => {
    if (inspected) back.current?.focus({ preventScroll: true });
    else if (selected) select(undefined);
    else if (expanded && from.current) {
      (from.current.isConnected ? from.current : trigger.current)?.focus({ preventScroll: true });
      from.current = null;
    } else if (!expanded) from.current = null;
  }, [selected, inspected?.receipt.id, expanded]);
  useEffect(() => {
    const signal = requestSignal(ui.signal, connection);
    function revoke() {
      setRevoked(true);
      // Receipt evidence belongs to the reader. Revoking the operations
      // channel closes live controls without erasing confirmed attribution.
      setExpanded(false);
    }
    if (signal.aborted) revoke();
    else {
      setRevoked(false);
      signal.addEventListener("abort", revoke, { once: true });
    }
    return () => signal.removeEventListener("abort", revoke);
  }, [ui, connection, setPage]);
  const detailsId = useId();
  const historyTrigger = useConversationPanelTrigger(
    "history",
    expanded,
    () => {
      if (readError && !reading && !disabled) readPage(cursor);
      setExpanded(true);
    },
    () => setExpanded(false),
  );
  useEffect(() => {
    if (!busy && (pending || error)) setExpanded(true);
  }, [pending, error, busy]);
  const admission = useRef(false);
  const alive = () => !ui.signal.aborted && !connection.signal.aborted;
  useEffect(() => {
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, requestSignal(ui.signal, connection)]);
    let timer: ReturnType<typeof setTimeout> | undefined;
    if (disabled) {
      setReading(false);
      setReadError(null);
      return () => controller.abort();
    }
    const read = async (source: Trigger) => {
      const event = startEvent(connection.signal, target, "inputs", source);
      setReading(true);
      setReadError(null);
      try {
        const value = await connection.services.request(
          { op: "input.history", target, ...(cursor ? { cursor } : {}) },
          { signal },
        );
        if (signal.aborted) {
          event.mark("discarded");
          return;
        }
        event.mark("ok");
        setDisplayedCursor(cursor);
        setPage(value.page);
        if (
          running ||
          value.page.items.some(
            ({ receipt }) => receipt.status === "queued" || receipt.status === "placed",
          )
        )
          timer = setTimeout(() => {
            void read("timer");
          }, 1500);
      } catch (reason) {
        event.mark(signal.aborted ? "discarded" : readDenied(reason) ? "denied" : "failed", reason);
        if (!signal.aborted) {
          if (readDenied(reason)) {
            setPage(null);
            setDisplayedCursor(undefined);
          }
          setReadError(describeFailure(reason, "read"));
        }
      } finally {
        if (!signal.aborted) setReading(false);
      }
    };
    void read(cause.current);
    cause.current = "revision";
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [ui, connection, target, running, revision, refresh, cursor, disabled, setPage]);
  async function control(op: Control["op"], id?: string) {
    if (admission.current || !alive() || disabled || !live) return;
    const original: Control = {
      requestId: crypto.randomUUID(),
      target,
      op,
      ...(id ? { id } : {}),
    };
    admission.current = true;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const reserved = claimPending(key, original, decodeControl);
      setPending(reserved);
      if (reserved === "unreadable" || reserved.requestId !== original.requestId) return;
      const command =
        op === "abort" ? { op, target } : { op, id: id!, sessionId: target.sessionId };
      const result = await connection.workbench.request(command, {
        signal: requestSignal(ui.signal, connection),
        requestId: original.requestId,
      });
      if (op === "abort" && result.kind !== "updated") throw new Error("停止结果未得到确认。");
      if (op === "withdraw") {
        if (result.kind !== "receipt" || result.receipt.id !== id)
          throw new Error("撤回结果未得到确认。");
        if (result.receipt.status === "unknown")
          throw new Error("原输入仍是未知结果，请核对回执。");
      }
      const remaining = clearPending(key, original.requestId, decodeControl);
      if (alive()) {
        setPending(remaining);
        setNotice(
          op === "abort" ? "停止操作已返回；请核对活动和各输入回执。" : "已取得原输入的最新回执。",
        );
        setRefresh((value) => value + 1);
      }
    } catch (reason) {
      if (reason instanceof PocketRemoteError && reason.outcome === "denied")
        try {
          const remaining = clearPending(key, original.requestId, decodeControl);
          if (alive()) setPending(remaining);
        } catch {
          /* Preserve the original. */
        }
      if (alive()) setError(describeFailure(reason));
    } finally {
      admission.current = false;
      if (alive()) setBusy(false);
    }
  }
  async function check() {
    const original = readPending(key, decodeControl);
    setPending(original);
    if (!original || original === "unreadable" || admission.current || !alive()) return;
    admission.current = true;
    setBusy(true);
    setError(null);
    try {
      if (original.op === "withdraw" && original.id) {
        const result = await connection.workbench.request(
          {
            op: "receipt",
            id: original.id,
            sessionId: original.target.sessionId,
          },
          { signal: requestSignal(ui.signal, connection) },
        );
        if (result.kind !== "receipt") throw new Error("未收到原回执。");
        if (result.receipt.status === "done" || result.receipt.status === "unanswered") {
          const remaining = clearPending(key, original.requestId, decodeControl);
          if (alive()) {
            setPending(remaining);
            setNotice(`原输入已结束：${inputStatus[result.receipt.status]}。未重复撤回。`);
          }
        } else if (alive())
          setNotice(`原输入为${inputStatus[result.receipt.status]}，控制结果仍需核对。`);
      } else if (alive())
        setNotice("停止请求的结果仍未知；当前活动与输入回执仅供观察，不确认此前停止的效果。");
      if (alive()) setRefresh((value) => value + 1);
    } catch (reason) {
      if (alive()) setError(describeFailure(reason, "read"));
    } finally {
      admission.current = false;
      if (alive()) setBusy(false);
    }
  }
  return (
    <section className="input-activity" aria-label="我的输入回执">
      {running &&
        stopTarget &&
        createPortal(
          <button
            type="button"
            className="composer-primary"
            aria-label="停止当前工作"
            title="停止当前工作"
            disabled={!live || disabled || busy || !!pending || connection.person.role !== "admin"}
            onClick={(event) => {
              // Send and Stop share a target. The second tap of a double-click
              // may land after handoff. Keep keyboard (0) and fresh clicks (1).
              if (event.detail > 1) return;
              void control("abort");
            }}
          >
            <ComposerIcon name="stop" />
          </button>,
          stopTarget,
        )}
      <button
        type="button"
        className="input-summary"
        ref={trigger}
        aria-label="我的输入"
        aria-description={readError ? "上次读取失败，打开后重新核对。" : undefined}
        title={
          pending
            ? "我的输入 · 控制请求待核对"
            : readError
              ? "我的输入 · 上次读取失败，打开后重新核对"
              : "我的输入"
        }
        aria-controls={expanded ? detailsId : undefined}
        {...historyTrigger}
      >
        <ComposerIcon name="history" />
      </button>
      {expanded && !revoked && (
        <ConversationPanel
          kind="history"
          id={detailsId}
          title="我的输入"
          trigger={trigger}
          onClose={() => setExpanded(false)}
          onBack={inspected ? () => select(undefined) : undefined}
          detail={
            inspected && (
              <WorkInspection
                key={JSON.stringify([
                  inspected.receipt.id,
                  inspected.receipt.requestId,
                  inspected.receipt.target.sessionId,
                  inspected.receipt.target.conversationId,
                  inspected.receipt.target.profile,
                  inspected.receipt.target.key,
                  inspected.receipt.target.incarnation,
                ])}
                ui={ui}
                connection={connection}
                item={inspected}
                entries={entries}
                locate={(source) => {
                  if (!alive()) return;
                  setExpanded(false);
                  locate(source);
                }}
              />
            )
          }
          actions={
            inspected ? (
              <button
                type="button"
                className="reader-action work-back"
                ref={back}
                aria-label="返回我的输入"
                onClick={() => select(undefined)}
              >
                返回
              </button>
            ) : (
              <button
                type="button"
                className="reader-action input-refresh"
                aria-label="刷新输入状态"
                aria-busy={reading}
                aria-disabled={reading || disabled}
                title={reading ? "正在刷新输入清单…" : "刷新输入状态"}
                onClick={() => {
                  if (!reading && !disabled) readPage(cursor);
                }}
              >
                <ReadingIcon name={reading ? "processing" : "refresh"} />
              </button>
            )
          }
          footer={
            !inspected &&
            (displayedCursor || cursor || page?.nextCursor) && (
              <>
                {(displayedCursor || cursor) && (
                  <Button
                    label="最近输入"
                    variant="ghost"
                    isDisabled={reading || disabled}
                    onClick={() => readPage()}
                  />
                )}
                {page?.nextCursor && (
                  <Button
                    label="更早输入"
                    variant="ghost"
                    isDisabled={reading || disabled}
                    onClick={() => readPage(page.nextCursor)}
                  />
                )}
              </>
            )
          }
        >
          {error && (
            <p role="alert" className="error-text">
              {error}
            </p>
          )}
          {notice && <p role="status">{notice}</p>}
          {pending && (
            <div className="input-pending-control">
              <p>
                {pending === "unreadable"
                  ? "本地控制记录不可读；请保留原记录。"
                  : "原控制请求仍待核对，请勿重复操作。"}
              </p>
              {pending !== "unreadable" && (
                <details className="panel-details">
                  <summary>控制请求详情</summary>
                  <dl>
                    <dt>操作</dt>
                    <dd>{pending.op === "abort" ? "停止当前工作" : "撤回此输入"}</dd>
                    <dt>原请求</dt>
                    <dd>{pending.requestId}</dd>
                    {pending.id && (
                      <>
                        <dt>输入回执</dt>
                        <dd>{pending.id}</dd>
                      </>
                    )}
                  </dl>
                </details>
              )}
              <Button
                label="核对控制结果"
                variant="ghost"
                isDisabled={busy || pending === "unreadable" || disabled}
                onClick={() => {
                  void check();
                }}
              />
            </div>
          )}
          {readError && (
            <p role="alert" className="error-text">
              {page
                ? displayedCursor === cursor
                  ? "仍显示上次读取的输入。"
                  : "仍显示上一页，可再次翻页。"
                : ""}
              输入清单读取失败：{readError}
            </p>
          )}
          {!page && !readError && (
            <p className="input-list-state">
              {disabled ? "当前无法读取输入清单。" : "正在读取输入清单…"}
            </p>
          )}
          {page && reading && <span className="visually-hidden">正在刷新输入清单…</span>}
          {page && visible && !supportsWork && (
            <p className="muted">当前主机不支持查看工作，仍可核对输入回执。</p>
          )}
          {page && visible && !rows.length && (
            <p className="input-list-state">当前没有你的已接纳输入。</p>
          )}
          {rows.length > 0 && (
            <ol className="input-receipts" aria-label="输入记录">
              {rows.map((item) => (
                <InputReceiptRow
                  key={item.receipt.id}
                  item={item}
                  selected={inspected?.receipt.id === item.receipt.id}
                  onInspect={
                    supportsWork
                      ? (button) => {
                          from.current = button;
                          select(item.receipt.id);
                        }
                      : undefined
                  }
                  disabled={!live || disabled || busy || !!pending}
                  onWithdraw={
                    item.receipt.status === "queued" && connection.person.role !== "viewer"
                      ? () => {
                          void control("withdraw", item.receipt.id);
                        }
                      : undefined
                  }
                />
              ))}
            </ol>
          )}
        </ConversationPanel>
      )}
    </section>
  );
}
