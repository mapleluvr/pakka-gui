import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { PocketRemoteError, type AgentRef, type PocketInputReceipt } from "@pakka/client/pocket";
import {
  decodeOriginalConversationInput,
  type ConversationInputHistory,
  type OriginalConversationInput,
} from "@pakka/protocol/webui";
import { storageHost } from "../../../integrations/pakka/workspace.js";
import { requestSignal } from "../../../integrations/pakka/connection.js";
import type { ContentBindings } from "../TextContent.js";
import { useWithdraw } from "../ReadingState.js";
import { readDenied, recheckReading } from "../answer-read.js";
import type { Attempt } from "./progress.js";
import type { Quiz } from "./declarations.js";

type Host = ContentBindings & {
  target?: AgentRef;
  ready: boolean;
  inputs: ConversationInputHistory | null;
};
export const ReplyHost = createContext<Host | null>(null);
type Known = { status: PocketInputReceipt["status"]; text?: string; receiptId: string };
type Status = {
  phase: "checking" | "available" | "blocked" | "sending" | "uncertain" | "refused";
  known?: Known;
};
type Ticket = { requestId: string; storage: string };
function matches(a: AgentRef, b: AgentRef) {
  return (
    a.sessionId === b.sessionId &&
    a.conversationId === b.conversationId &&
    a.profile === b.profile &&
    a.key === b.key &&
    a.incarnation === b.incarnation
  );
}
async function ticket(key: string, quiz: string, round: number): Promise<Ticket> {
  const [device, ...binding] = JSON.parse(key);
  // Device address and ephemeral host/login generation are admission checks,
  // never inputs to cross-device or post-restart idempotence.
  const bytes = new TextEncoder().encode(
    JSON.stringify(["pakka.answer", 1, ...binding, quiz, round]),
  );
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  const requestId = "iui.1." + Array.from(hash, (x) => x.toString(16).padStart(2, "0")).join("");
  return { requestId, storage: JSON.stringify(["pakka.answer.delivery", device, requestId]) };
}
function summary(key: string, quiz: Quiz, { picks, round }: Attempt) {
  const entry = JSON.parse(key)[5];
  const letter = (n: number) => String.fromCharCode(65 + n);
  const body = quiz.items.map(
    (q, i) => `第 ${i + 1} 题：我选 ${letter(picks[i]!)}，判定为 ${letter(q.correct)}。`,
  );
  return [
    `练习作答（记录 ${entry} · ${quiz.id} · 第 ${round} 轮，选项按顺序从 A 起）`,
    ...body,
  ].join("\n");
}
function reservation(t: Ticket): OriginalConversationInput | null {
  const raw = localStorage.getItem(t.storage);
  if (raw === null) return null;
  const original = decodeOriginalConversationInput(JSON.parse(raw));
  if (original.input.requestId !== t.requestId || original.input.mode !== "prompt")
    throw Error("原请求不匹配");
  return original;
}
function check(
  receipt: PocketInputReceipt,
  t: Ticket,
  host: Host,
  target: AgentRef,
  text?: string,
): Known {
  if (
    !matches(receipt.target, target) ||
    receipt.actorId !== host.connection.person.id ||
    receipt.requestId !== t.requestId ||
    !receipt.id
  )
    throw Error("原请求身份未确认");
  return { status: receipt.status, receiptId: receipt.id, text };
}
async function lookup(
  t: Ticket,
  host: Host,
  target: AgentRef,
  signal: AbortSignal,
): Promise<Status> {
  const original = reservation(t);
  const client = host.connection.services;
  if (original) {
    if (
      original.target.sessionId !== target.sessionId ||
      original.target.conversationId !== target.conversationId
    )
      throw Error("作答的目标已变化");
    try {
      const value = await client.request({ op: "input.lookup", original }, { signal });
      signal.throwIfAborted();
      if (
        value.receipt &&
        value.requestId === t.requestId &&
        matches(value.target, original.target)
      ) {
        const known = check(value.receipt, t, host, original.target, original.input.text);
        if (known.status !== "unknown") return { phase: "available", known };
      }
    } catch (error) {
      if (readDenied(error) || signal.aborted) throw error;
      // Another device may have submitted different picks first. Look for its
      // actual accepted preview rather than attributing our local picks to it.
    }
  }
  let cursor: string | undefined;
  for (let i = 0; i < 8; i++) {
    const result = await client.request(
      { op: "input.history", target, ...(cursor ? { cursor } : {}) },
      { signal },
    );
    signal.throwIfAborted();
    if (!matches(result.target, target)) throw Error("输入历史身份改变");
    const hit = result.page.items.find((item) => item.receipt.requestId === t.requestId);
    if (hit) {
      if (hit.mode !== "prompt") throw Error("输入类型改变");
      const known = check(hit.receipt, t, host, target, hit.truncated ? undefined : hit.preview);
      return { phase: known.status === "unknown" ? "uncertain" : "available", known };
    }
    cursor = result.page.nextCursor;
    if (!cursor) return { phase: original ? "uncertain" : "available" };
  }
  return { phase: original ? "uncertain" : "blocked" };
}
const disabled: Status = { phase: "blocked" };
const checking: Status = { phase: "checking" };
export function useReply(key: string | undefined, quiz: Quiz, attempt: Attempt, saved: boolean) {
  const host = useContext(ReplyHost);
  const withdraw = useWithdraw();
  const target = host?.target;
  const round = attempt.round;
  const binding =
    key && quiz.mode !== "local" && target && host
      ? (JSON.parse(key) as [unknown, string, string, string, string, string])
      : null;
  const scope = useMemo(() => {
    if (
      !host ||
      !target ||
      !binding ||
      !key ||
      JSON.stringify(binding[0]) !== JSON.stringify(storageHost(host.connection)) ||
      binding[1] !== host.connection.person.id ||
      binding[2] !== target.sessionId ||
      binding[3] !== target.conversationId ||
      binding[4] !== binding[3] ||
      !/^[\w.-]{1,128}$/.test(binding[5])
    )
      return null;
    return { host, target, identity: ticket(key, quiz.id, round) };
  }, [host?.connection, host?.ui, target, key, quiz.id, quiz.mode, round]);
  const [state, change] = useState<{ scope: typeof scope; value: Status }>();
  const value = !scope ? disabled : state?.scope === scope ? state.value : checking;
  const busy = useRef(false);
  const controller = useRef<AbortController | null>(null);
  const ready = !!(scope && host?.ready && saved);
  // A momentary loss of admission invalidates even a pending preflight.
  // Returning to the page or going idle again cannot revive the gesture.
  const epoch = useRef(0);
  useLayoutEffect(() => {
    function invalidate() {
      epoch.current++;
    }
    const stop = host?.ui.subscribeLocation(invalidate);
    document.addEventListener("visibilitychange", invalidate);
    return () => {
      invalidate();
      stop?.();
      document.removeEventListener("visibilitychange", invalidate);
    };
  }, [scope, ready, host?.ui]);
  function update(value: Status) {
    change({ scope, value });
  }
  async function inspect() {
    if (!scope || busy.current) return;
    const { host, target } = scope;
    const c = new AbortController();
    controller.current?.abort();
    controller.current = c;
    const signal = AbortSignal.any([c.signal, requestSignal(host.ui.signal, host.connection)]);
    update(checking);
    try {
      const result = await lookup(
        await scope.identity,
        host,
        target,
        AbortSignal.any([signal, AbortSignal.timeout(10000)]),
      );
      if (!signal.aborted) update(result);
    } catch (error) {
      if (signal.aborted) return;
      if (readDenied(error)) void recheckReading(host, signal, withdraw);
      try {
        const retained = reservation(await scope.identity);
        if (!signal.aborted) update({ phase: retained ? "uncertain" : "blocked" });
      } catch {
        if (!signal.aborted) update({ phase: "uncertain" });
      }
    }
  }
  useEffect(() => {
    if (scope) void inspect();
    return () => {
      controller.current?.abort();
      busy.current = false;
    };
  }, [scope]);
  useEffect(() => {
    // A fresh receipt observed on this page may settle an earlier accepted
    // operation. Only update the very same receipt; never downgrade a final one.
    const known = value.known;
    if (!host || !scope || !known || !["placed", "queued"].includes(known.status)) return;
    const observed = host.inputs?.items.find((item) => item.receipt.id === known.receiptId);
    if (
      !observed ||
      observed.mode !== "prompt" ||
      !["done", "unanswered"].includes(observed.receipt.status)
    )
      return;
    let closed = false;
    void scope.identity.then((t) => {
      if (closed) return;
      try {
        const latest = check(
          observed.receipt,
          t,
          host,
          scope.target,
          observed.truncated ? known.text : observed.preview,
        );
        update({ phase: "available", known: latest });
      } catch {
        /* The confirmed earlier receipt remains usable. */
      }
    });
    return () => {
      closed = true;
    };
  }, [scope, host?.inputs, value.known]);
  const canSend = ready && value.phase === "available" && !value.known;
  const text = key ? summary(key, quiz, attempt) : "";
  async function send(event: React.MouseEvent<HTMLButtonElement>) {
    if (
      !scope ||
      !canSend ||
      busy.current ||
      !event.isTrusted ||
      !attempt.picks.every((p) => p >= 0)
    )
      return;
    const { host, target } = scope;
    const { ui, connection } = host;
    const root = event.currentTarget.closest(".answer-quiz");
    const c = new AbortController();
    controller.current?.abort();
    controller.current = c;
    const signal = AbortSignal.any([c.signal, requestSignal(ui.signal, connection)]);
    const generation = epoch.current;
    const admission = () =>
      !signal.aborted &&
      generation === epoch.current &&
      !connection.isStopping?.() &&
      !document.hidden &&
      root?.getClientRects().length &&
      ui.getLocation()?.instanceId === ui.instanceId;
    busy.current = true;
    update({ phase: "sending" });
    let reserved: Ticket | undefined;
    try {
      const t = await scope.identity;
      if (!admission()) throw Error("目标已变化");
      const checkSignal = AbortSignal.any([signal, AbortSignal.timeout(8000)]);
      const before = await lookup(t, host, target, checkSignal);
      if (before.phase !== "available" || before.known) {
        if (!signal.aborted) update(before);
        return;
      }
      const { resolution } = await connection.services.request(
        { op: "resource.resolve", reference: host.conversation },
        { signal: checkSignal },
      );
      signal.throwIfAborted();
      if (resolution.status === "forbidden" || resolution.status === "identity-mismatch")
        withdraw?.();
      if (
        !admission() ||
        checkSignal.aborted ||
        resolution.status !== "loaded" ||
        !matches(resolution.target, target) ||
        text.length > 1024
      )
        throw Error("当前无法发送");
      if (reservation(t)) {
        update({ phase: "uncertain" });
        return;
      }
      const input = { requestId: t.requestId, text, mode: "prompt" as const };
      const original = { target, input };
      localStorage.setItem(t.storage, JSON.stringify(original));
      reserved = t;
      const held = reservation(t);
      if (!held || held.input.text !== text || !matches(held.target, target))
        throw Error("另一页已处理本轮");
      // Only this trusted button handler may submit. Inspection and mount effects
      // can read receipts, never issue or retry a mutation.
      const answer = await connection.workbench.request(
        { op: "submit", target, input },
        { signal, requestId: t.requestId },
      );
      if (signal.aborted) return;
      if (answer.kind !== "receipt") throw Error("回执未确认");
      const known = check(answer.receipt, t, host, target, text);
      update({ phase: known.status === "unknown" ? "uncertain" : "available", known });
    } catch (error) {
      if (signal.aborted) return;
      if (readDenied(error)) void recheckReading(host, signal, withdraw);
      if (reserved && error instanceof PocketRemoteError && error.outcome === "denied") {
        try {
          if (reservation(reserved)?.input.text === text) localStorage.removeItem(reserved.storage);
        } catch {
          /* Keep the uncertainty barrier. */
        }
        update({ phase: "refused" });
      } else update({ phase: reserved ? "uncertain" : "blocked" });
    } finally {
      if (controller.current === c) busy.current = false;
    }
  }
  return { value, canSend, send, inspect, text };
}
