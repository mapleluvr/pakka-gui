import {
  applyPocketObservation,
  type AgentRef,
  type PocketObservedSnapshot,
} from "@pakka/client/pocket";
import {
  decodePocketEvent,
  POCKET_MAX_BYTES,
  type PocketCollaborationView,
} from "@pakka/protocol/pocket";
import { startEvent } from "./diagnostics.js";
import type { PakkaConnection } from "./connection.js";

/** Accumulate bytes up to one frame, including comments and unterminated lines. */
export function pocketFrames(receive: (value: unknown) => void) {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let frame = new Uint8Array(1024),
    length = 0,
    lineStart = 0;
  return (chunk: Uint8Array) => {
    for (const byte of chunk) {
      if (length === POCKET_MAX_BYTES) throw Error("观察帧超过容量。");
      if (length === frame.length) {
        const next = new Uint8Array(Math.min(length * 2, POCKET_MAX_BYTES));
        next.set(frame);
        frame = next;
      }
      frame[length++] = byte;
      if (byte !== 10) continue;
      const end = frame[length - 2] === 13 ? length - 2 : length - 1;
      if (lineStart === end) {
        let event = "";
        const data: string[] = [];
        for (const line of decoder.decode(frame.subarray(0, lineStart)).split(/\r?\n/)) {
          const colon = line.indexOf(":");
          const field = colon < 0 ? line : line.slice(0, colon);
          const value = colon < 0 ? "" : line.slice(colon + 1).replace(/^ /, "");
          if (field === "event") event = value;
          if (field === "data") data.push(value);
        }
        length = 0;
        if (event === "pocket" && data.length) receive(JSON.parse(data.join("\n")));
      }
      lineStart = length;
    }
  };
}

/** Transport only: each consumer validates its own bounded event and original resource. */
function previewStream(
  connection: PakkaConnection,
  target: AgentRef,
  signal: AbortSignal,
  receive: (value: unknown) => void,
  lost: (reason?: unknown) => void,
  reset: () => void,
): () => void {
  signal.throwIfAborted();
  const url = new URL("/pakka-webui/events", connection.origin);
  url.searchParams.set("mode", "preview");
  url.searchParams.set("sessionId", target.sessionId);
  url.searchParams.set("conversationId", target.conversationId);
  url.searchParams.set("expectedPersonId", connection.person.id);
  url.searchParams.set("expectedServerId", connection.serverId);
  if (connection.hostBridge && connection.nodeId) {
    const lifetime = new AbortController();
    const close = () => {
      signal.removeEventListener("abort", close);
      lifetime.abort();
      reset();
    };
    const gap = (reason?: unknown) => {
      if (lifetime.signal.aborted) return;
      close();
      lost(reason);
    };
    const feed = pocketFrames(receive);
    signal.addEventListener("abort", close, { once: true });
    void connection.hostBridge
      .stream(
        connection.nodeId,
        url.pathname + url.search,
        (chunk) => {
          if (lifetime.signal.aborted) return;
          try {
            feed(chunk);
          } catch (error) {
            gap(error);
          }
        },
        lifetime.signal,
        {
          nodeId: connection.nodeId,
          personId: connection.person.id,
          serverId: connection.serverId,
        },
      )
      .then(gap, gap);
    return close;
  }
  if (url.origin !== location.origin) throw new Error("观察要求同源连接。");
  const source = new EventSource(url);
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    source.close();
    reset();
    signal.removeEventListener("abort", close);
  };
  const gap = (reason?: unknown) => {
    if (closed || signal.aborted) return;
    close();
    lost(reason);
  };
  source.addEventListener("pocket", (event) => {
    if (closed || signal.aborted) return;
    try {
      const data = (event as MessageEvent<string>).data;
      if (new TextEncoder().encode(data).byteLength > POCKET_MAX_BYTES)
        throw new Error("观察帧超过容量。");
      receive(JSON.parse(data));
    } catch (error) {
      gap(error);
    }
  });
  source.onerror = () => gap();
  signal.addEventListener("abort", close, { once: true });
  if (signal.aborted) close();
  return close;
}

/** Lost bases require a new authorization/snapshot cycle. */
export function observeConversation(
  connection: PakkaConnection,
  target: AgentRef,
  signal: AbortSignal,
  changed: (value: PocketObservedSnapshot, sameEntries: boolean) => void,
  lost: (reason?: unknown) => void,
): () => void {
  let previous: PocketObservedSnapshot | undefined;
  const event = startEvent(connection.signal, target, "stream");
  event.mark("opening");
  let applying = false,
    peer = false;
  return previewStream(
    connection,
    target,
    signal,
    (value) => {
      applying = true;
      peer =
        typeof value === "object" &&
        value !== null &&
        "serverId" in value &&
        value.serverId !== connection.serverId;
      const next = applyPocketObservation(previous, value, {
        serverId: connection.serverId,
        target,
      });
      applying = false;
      if (next && next !== previous) {
        event.frame();
        // Only a successfully applied patch can attest that the saved slice
        // was untouched. A snapshot (including a new stream) is a fresh base.
        const frame = value as { kind: string; patch?: object };
        const sameEntries =
          frame.kind === "conversation.patch" &&
          !!frame.patch &&
          !("entries" in frame.patch) &&
          !("entryIds" in frame.patch);
        previous = next;
        changed(next, sameEntries);
      }
    },
    (reason) => {
      event.mark(
        applying ? (peer ? "peer" : "frame") : reason instanceof SyntaxError ? "decode" : "gap",
        reason,
      );
      lost(reason);
    },
    () => {
      if (signal.aborted) event.mark("closed");
      previous = undefined;
    },
  );
}

export function observeCollaboration(
  connection: PakkaConnection,
  target: AgentRef,
  signal: AbortSignal,
  changed: (value: PocketCollaborationView) => void,
  lost: () => void,
): () => void {
  return previewStream(
    connection,
    target,
    signal,
    (value) => {
      const event = decodePocketEvent(value);
      if (event.serverId !== connection.serverId) throw new Error("协作观察的服务身份不符。");
      if (event.kind !== "collaboration") return;
      const snapshot = event.snapshot;
      if (
        snapshot.conversationId !== target.conversationId ||
        (snapshot.sessionId ?? connection.sessionId) !== target.sessionId
      )
        throw new Error("协作观察的原资源身份不符。");
      changed(snapshot);
    },
    lost,
    () => {},
  );
}
