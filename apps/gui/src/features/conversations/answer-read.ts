import { useContext, useLayoutEffect, useMemo, useState, type RefObject } from "react";
import type { PocketContentReference } from "@pakka/protocol/pocket";
import { readContent, type ContentSource } from "../../integrations/pakka/content.js";
import { requestSignal } from "../../integrations/pakka/connection.js";
import { BodySettled, useDelivered, useRegisterSource, useWithdraw } from "./ReadingState.js";
import type { ContentBindings } from "./TextContent.js";

// Rendering is deliberately smaller than the original viewer's download/copy budget.
const budget = 96 * 1024;
// A bounded extra range for a declared answer; the server's original remains
// authoritative even when the preview contains a complete-looking record.
const illustratedBudget = 128 * 1024;
type Result = { body: string } | { unavailable: "blocked" | "failed" | "large" };
const queues = new WeakMap<object, Set<() => void>>();
function schedule(source: ContentSource, signal: AbortSignal, action: () => Promise<void>) {
  const key = source.connection.catalogueKey ?? source.connection;
  let queue = queues.get(key);
  if (!queue) queues.set(key, (queue = new Set()));
  const pending = queue;
  let started = false;
  function run() {
    if (started || signal.aborted) return;
    started = true;
    void action().finally(done);
  }
  function done() {
    signal.removeEventListener("abort", done);
    if (!pending.delete(run)) return;
    let slots = 2;
    for (const item of pending) {
      item();
      if (!--slots) break;
    }
  }
  if (signal.aborted) return;
  signal.addEventListener("abort", done, { once: true });
  pending.add(run);
  if (pending.size <= 2) run();
}
export function readDenied(reason: unknown) {
  const code = (reason as { code?: string } | null)?.code;
  return (
    !!code &&
    ["UNAUTHORIZED", "UNAUTHENTICATED", "FORBIDDEN", "HTTP_401", "HTTP_403"].includes(code)
  );
}

// A narrower service (e.g. an input ledger or image) can become unavailable
// while conversation text remains readable. Recheck authority without replay.
export async function recheckReading(
  { connection, conversation }: ContentBindings,
  signal: AbortSignal,
  withdraw?: () => void,
) {
  if (signal.aborted || !withdraw) return;
  try {
    const { resolution } = await connection.services.request(
      { op: "resource.resolve", reference: conversation },
      { signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]) },
    );
    if (signal.aborted) return;
    if (
      resolution.status === "loaded" &&
      resolution.target.sessionId === conversation.sessionId &&
      resolution.target.conversationId === conversation.conversationId
    )
      return;
    if (resolution.status === "unloaded" && resolution.history === "readable") return;
    if (resolution.status === "unavailable" && resolution.reason !== "invalid-source") return;
  } catch (reason) {
    if (!readDenied(reason)) return;
  }
  if (!signal.aborted) withdraw();
}
async function readAnswer(source: ContentSource, signal: AbortSignal): Promise<Result> {
  let offset = 0;

  let body = "";
  // No retries, inferred delimiters or cross-revision joins. Escapes can make the
  // archive longer than the decoded text; advance only by the server's offset.
  for (let ranges = 0; ranges < 4; ranges++) {
    const chunk = await readContent(source, offset, signal);
    body += chunk.text;
    if (body.length > illustratedBudget) return { unavailable: "large" };
    if (chunk.complete) return { body };
    offset = chunk.nextOffset;
  }
  throw Error("未能完整读取这一版回答");
}

/** Ready text lives only in its mounted row. Unmounted, superseded and hidden
 * views cannot deliver reads back into another transcript or render version. */
export function useAnswerText(
  { connection, ui, conversation }: ContentBindings,
  reference: PocketContentReference | undefined,
  node: RefObject<HTMLDivElement | null>,
  enabled: boolean,
  illustrated = false,
) {
  const withdraw = useWithdraw();
  const key =
    reference &&
    enabled &&
    reference.source === "entry" &&
    reference.encoding === "text" &&
    !reference.previewComplete &&
    reference.byteLength > 0 &&
    reference.byteLength <= (illustrated ? illustratedBudget : budget)
      ? JSON.stringify([conversation, reference])
      : null;
  const register = useRegisterSource();
  const retained = useDelivered();
  const local = key ? retained?.get().get(key) : undefined;
  const [result, set] = useState<{ id: object; value: Result }>();
  const [attempt, retry] = useState(0);
  const id = useMemo(() => ({}), [connection, ui, key, attempt]);
  useLayoutEffect(() => {
    const el = node.current;
    if (!key || !reference || !el || local !== undefined) return;
    let closed = false;
    const lifetime = requestSignal(ui.signal, connection);
    const source = { connection, conversation, reference };
    let intersecting = false;
    let settled = false;
    let work: AbortController | undefined;
    let timer: number | undefined;
    function stop() {
      work?.abort();
      work = undefined;
      window.clearTimeout(timer);
    }
    function clear() {
      stop();
      if (connection.operationSignal?.aborted && !connection.signal.aborted && !ui.signal.aborted)
        return;
      settled = false;
      set(undefined);
    }
    function run() {
      if (document.hidden || lifetime.aborted) {
        clear();
        return;
      }
      if (!intersecting) {
        stop();
        return;
      }
      if (settled || work) return;
      work = new AbortController();
      const current = work.signal;
      timer = window.setTimeout(
        () =>
          schedule(source, current, async () => {
            const deadline = AbortSignal.timeout(12000);
            let value: Result;
            try {
              value = await readAnswer(source, AbortSignal.any([current, deadline]));
            } catch (cause) {
              value = { unavailable: readDenied(cause) ? "blocked" : "failed" };
            }
            if (
              current.aborted ||
              closed ||
              lifetime.aborted ||
              document.hidden ||
              !el?.getClientRects().length
            )
              return;
            if ("unavailable" in value && value.unavailable === "blocked" && withdraw) {
              withdraw();
              return;
            }
            settled = true;

            set({ id, value });
          }),
        80,
      );
    }
    const observer = new IntersectionObserver(
      ([entry]) => {
        intersecting = !!entry?.isIntersecting;
        if (!el.getClientRects().length) clear();
        else run();
      },
      { root: el.closest(".conversation-reading"), rootMargin: "120px 0px" },
    );
    observer.observe(el);
    document.addEventListener("visibilitychange", run);
    lifetime.addEventListener("abort", clear, { once: true });
    return () => {
      closed = true;
      stop();
      observer.disconnect();
      document.removeEventListener("visibilitychange", run);
      lifetime.removeEventListener("abort", clear);
    };
  }, [id, withdraw, local]);
  const value = result?.id === id ? result.value : undefined;
  const body = value && "body" in value ? value.body : local;
  const settled = useContext(BodySettled);
  useLayoutEffect(() => {
    if (body !== undefined) settled?.();
  }, [body, settled]);
  useLayoutEffect(() => {
    if (register && key && body !== undefined) return register(key, body);
  }, [register, key, body]);
  return {
    body,
    stage:
      value && "unavailable" in value
        ? value.unavailable
        : key && !connection.operationSignal?.aborted
          ? "pending"
          : "manual",
    retry: () => retry((n) => n + 1),
  };
}
