import { useOutcomeRecovery } from "../../integrations/pakka/useOutcomeRecovery.js";
import { useEffect, useLayoutEffect, useMemo, useState } from "react";
import type { DraftBuffer } from "../fleet/drafts.js";
import { receiptFeedback } from "./input-labels.js";
import { PocketRemoteError, type AgentRef, type PocketInputReceipt } from "@pakka/client/pocket";
import { decodeOriginalConversationInput } from "@pakka/protocol/webui";
import type { UiContext } from "@pakka/webui-sdk";
import { workspaceOwner } from "../../integrations/pakka/workspace.js";
import { readPending, claimPending, clearPending } from "../../integrations/pakka/pending.js";
import {
  describeFailure,
  requestSignal,
  type PakkaConnection,
} from "../../integrations/pakka/connection.js";

export type InputMode = "prompt" | "steer" | "followUp";
type OriginalInput = {
  requestId: string;
  text: string;
  mode: InputMode;
  /** Older local records can lack this field; never infer their original incarnation. */
  target?: AgentRef;
  receiptId?: string;
  source?: string;
};
type Pending = OriginalInput | "unreadable" | null;
function decodeOriginalInput(value: unknown): OriginalInput {
  if (
    !value ||
    typeof value !== "object" ||
    !("requestId" in value) ||
    typeof value.requestId !== "string" ||
    !value.requestId ||
    !("text" in value) ||
    typeof value.text !== "string" ||
    !("mode" in value) ||
    !["prompt", "steer", "followUp"].includes(String(value.mode)) ||
    ("receiptId" in value && (typeof value.receiptId !== "string" || !value.receiptId))
  )
    throw new Error("原输入记录不可读。");
  if ("target" in value) {
    decodeOriginalConversationInput({
      target: value.target,
      input: { requestId: value.requestId, text: value.text, mode: value.mode },
    });
  }
  return value as OriginalInput;
}
/** Transport abort or view cleanup never reissues a message. Unresolved requests remain blocked. */
export function useConversationInput(
  ui: UiContext,
  connection: PakkaConnection,
  target: AgentRef,
  changed: () => void,
  buffer?: DraftBuffer,
) {
  const key = JSON.stringify([
    "pakka-input",
    connection.nodeId ?? location.origin,
    connection.person.id,
    target.sessionId,
    target.conversationId,
  ]);
  const owner = workspaceOwner(connection);
  function decode(value: unknown) {
    const original = decodeOriginalInput(value);
    if (original.source ? original.source !== owner : !connection.nodeId && !!connection.hostId)
      throw Error("原请求来源尚未核实");
    return original;
  }
  function restore(id: string): Pending {
    return readPending(id, decode);
  }
  const [pending, setPending] = useState<Pending>(() => restore(key));

  useLayoutEffect(() => {
    if (pending && pending !== "unreadable") buffer?.observe(pending.requestId);
  }, [buffer, pending]);

  const [activity, setActivity] = useState<"send" | "check" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ message: string } | null>(null);
  // While a just-accepted prompt hands off to the live controls, the send
  // target must not briefly turn into an actionable microphone.
  const [handoff, setHandoff] = useState(false);
  useEffect(() => {
    if (!feedback) return;
    const timer = window.setTimeout(() => setFeedback(null), 2200);
    const unlock = window.setTimeout(() => setHandoff(false), 500);
    return () => {
      window.clearTimeout(timer);
      window.clearTimeout(unlock);
    };
  }, [feedback]);
  // The editor survives a replaced wire; an old lookup may never settle.
  // Re-open only the lookup slot, not the reservation for the effect.
  const admission = useMemo(() => ({ current: false, retired: false }), [connection, key, ui]);
  useLayoutEffect(() => {
    admission.retired = false;
    setPending(restore(key));
    setActivity(null);
    return () => {
      admission.retired = true;
    };
  }, [admission, key]);
  const alive = () =>
    !admission.retired &&
    !ui.signal.aborted &&
    !(connection.operationSignal ?? connection.signal).aborted;
  function release(requestId: string) {
    const remaining = clearPending(key, requestId, decode);
    if (alive()) setPending(remaining);
  }
  function accept(result: PocketInputReceipt, original: OriginalInput) {
    if (
      result.actorId !== connection.person.id ||
      result.requestId !== original.requestId ||
      (original.receiptId && result.id !== original.receiptId) ||
      result.target.sessionId !== target.sessionId ||
      result.target.conversationId !== target.conversationId ||
      (original.target &&
        (result.target.key !== original.target.key ||
          result.target.incarnation !== original.target.incarnation ||
          result.target.profile !== original.target.profile ||
          result.target.sessionId !== original.target.sessionId ||
          result.target.conversationId !== original.target.conversationId))
    )
      throw new Error("原请求身份未得到确认。");
    if (!alive()) return false;
    const existing = restore(key);
    if (!existing || existing === "unreadable" || existing.requestId !== original.requestId) {
      setPending(existing);
      return false;
    }
    if (existing.receiptId && existing.receiptId !== result.id)
      throw new Error("未收到原请求回执。");
    if (result.status === "unknown") {
      sessionStorage.setItem(key, JSON.stringify({ ...original, receiptId: result.id }));
      if (alive()) setPending(restore(key));
      return false;
    }
    release(original.requestId);
    // Delivery is final even when no answer was produced. Only retire its own draft.
    buffer?.accepted(original.requestId, original.text);
    if (alive()) {
      const message = receiptFeedback(result.status, original.mode);
      setHandoff(result.status === "placed" && original.mode === "prompt");
      setFeedback(message ? { message } : null);
      if (result.status === "unanswered")
        ui.notice({
          key: original.requestId,
          tone: "warning",
          message: "这条消息未获作答，可到「我的输入」核对。",
        });
      changed();
    }
    return true;
  }
  async function submit(ref: AgentRef, text: string, mode: InputMode): Promise<boolean> {
    if (admission.current || !alive()) return false;
    const existing = restore(key);
    if (existing) {
      setPending(existing);
      return false;
    }
    admission.current = true;
    setFeedback(null);
    setActivity("send");
    setError(null);
    const original: OriginalInput = {
      requestId: crypto.randomUUID(),
      text,
      mode,
      target: ref,
      source: workspaceOwner(connection),
    };
    try {
      const reserved = claimPending(key, original, decode);
      setPending(reserved);
      if (reserved === "unreadable" || reserved.requestId !== original.requestId) return false;
      buffer?.submitted(original.requestId);
      const result = await connection.workbench.request(
        {
          op: "submit",
          target: ref,
          input: { requestId: original.requestId, text, mode },
        },
        {
          signal: requestSignal(ui.signal, connection),
          requestId: original.requestId,
        },
      );
      if (result.kind !== "receipt") throw new Error("提交回执未得到确认。");
      return accept(result.receipt, original) && alive();
    } catch (reason) {
      if (alive() && reason instanceof PocketRemoteError && reason.outcome === "denied") {
        try {
          release(original.requestId);
        } catch {
          /* Keep the original if local acknowledgement cannot be stored. */
        }
      }
      if (alive()) setError(describeFailure(reason));
      return false;
    } finally {
      admission.current = false;
      if (alive()) setActivity(null);
    }
  }
  async function check(recoverySignal?: AbortSignal) {
    if (admission.current || !alive()) return;
    const original = restore(key);
    setPending(original);
    if (!original || original === "unreadable") return;
    if (!original.receiptId && !original.target) {
      setError("原记录缺少提交时的运行绑定，无法安全查询；请保留原请求。");
      return;
    }
    admission.current = true;
    setActivity("check");
    setError(null);
    try {
      const options = {
        signal: AbortSignal.any([
          requestSignal(ui.signal, connection),
          ...(recoverySignal ? [recoverySignal] : []),
        ]),
      };
      if (original.receiptId) {
        const result = await connection.workbench.request(
          {
            op: "receipt",
            id: original.receiptId,
            sessionId: target.sessionId,
          },
          options,
        );
        options.signal.throwIfAborted();
        if (result.kind !== "receipt") throw new Error("未收到原请求回执。");
        accept(result.receipt, original);
      } else if (original.target) {
        if (
          original.target.sessionId !== target.sessionId ||
          original.target.conversationId !== target.conversationId
        ) {
          setError("当前对话与原请求不符，暂时无法核对。");
          return;
        }
        const result = await connection.services.request(
          {
            op: "input.lookup",
            original: {
              target: original.target,
              input: {
                requestId: original.requestId,
                text: original.text,
                mode: original.mode,
              },
            },
          },
          options,
        );
        options.signal.throwIfAborted();
        if (result.receipt) accept(result.receipt, original);
        else if (alive()) setError("暂时没查到这条消息的回执，可以稍后再查看发送状态。");
      }
    } catch (reason) {
      if (alive()) setError(`没能读取这条消息的发送状态。${describeFailure(reason, "read")}`);
    } finally {
      admission.current = false;
      if (alive()) setActivity(null);
    }
  }
  const recovery = useOutcomeRecovery({
    ui,
    connection,
    identity:
      pending && pending !== "unreadable" && (pending.target || pending.receiptId)
        ? JSON.stringify([key, pending.requestId])
        : null,
    blocked: () => admission.current,
    lookup: check,
  });
  return {
    recovery,
    pending,
    busy: !!activity,
    checking: activity === "check",
    handoff: handoff && !!feedback,
    feedback: activity === "send" ? "正在发送…" : feedback?.message,
    error,
    submit,
    check,
  };
}
