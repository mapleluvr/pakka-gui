import { createContext, useContext, useLayoutEffect, useMemo, useSyncExternalStore } from "react";
import type { PocketSnapshot } from "@pakka/protocol/pocket";
import { requestSignal } from "../../../integrations/pakka/connection.js";
import { readDenied } from "../answer-read.js";
import type { ContentBindings } from "../TextContent.js";
import { progress, type AnswerOrigin, type Progress } from "./progress.js";

type Part = { index: number; text: string; state: Progress };
type Active = { id: string; parts: Map<number, Part>; incomplete?: boolean };
type Stored = Active & { entryId: string; messageIndex: number };
type Transcript = { active?: Active; stored: Stored[] };
const empty: Transcript = { stored: [] };
export const AnswerStream = createContext<Transcript>(empty);
export function useAnswerPart(origin?: AnswerOrigin) {
  const { active, stored } = useContext(AnswerStream);
  if (!origin) return;
  const index = origin.firstPart ?? 0;
  if (origin.isLive) {
    const part = active?.parts.get(index);
    if (active && part)
      return { live: part, key: JSON.stringify([active.id, index]), incomplete: active.incomplete };
  } else {
    const record = stored.find(
      (s) => s.entryId === origin.entryId && s.messageIndex === origin.messageIndex,
    );
    const part = record?.parts.get(index);
    if (part) return { prior: part };
  }
}

// The preview is only a wakeup. Never pass any of its characters or offsets
// into the authoritative reader. One outstanding request per conversation.
function stream({ connection, conversation: reference, ui }: ContentBindings) {
  let current = empty;
  const listeners = new Set<() => void>();
  let queued = false,
    reading = false;
  let lifetime: AbortSignal | undefined;
  let visible = false;
  let onDenied = () => {};
  function publish(next: Transcript) {
    current = next;
    listeners.forEach((fn) => fn());
  }
  async function sync(signal: AbortSignal) {
    const read = async (sourceId?: string, partIndex?: number, offset = 0) => {
      const args = sourceId ? { sourceId, partIndex, offset } : {};
      const result = await connection.services.request(
        { op: "resource.assistant-text", reference, ...args },
        { signal },
      );
      signal.throwIfAborted();
      if (
        result.kind !== "resource-assistant-text" ||
        result.reference.sessionId !== reference.sessionId ||
        result.reference.conversationId !== reference.conversationId ||
        (result.status !== "absent" && sourceId && result.sourceId !== sourceId)
      )
        throw Error("来源已改变");
      return result;
    };
    let active = current.active;
    const tail = active && Array.from(active.parts.values()).at(-1);
    let packet = tail ? await read(active!.id, tail.index, tail.text.length) : await read();
    if (active && packet.status !== "live") {
      const stored =
        packet.status === "stored"
          ? [
              { ...active, entryId: packet.entryId, messageIndex: packet.messageIndex },
              ...current.stored,
            ].slice(0, 4)
          : current.stored;
      publish({ stored });
      if (!visible) return;
      active = undefined;
      packet = await read();
    }
    if (packet.status !== "live" || !packet.sourceId) return;
    const id = packet.sourceId;
    const parts = new Map(active?.parts);
    let used = 0;
    for (const p of parts.values()) used += p.text.length;
    for (let count = 0; count < 24; count++) {
      if (packet.status !== "live") throw Error("来源正在归档");
      const { sourceId, partIndex: index, offset, text, nextOffset, nextPartIndex, more } = packet;
      if (
        id !== sourceId ||
        (count === 0 && tail && active && index !== tail.index) ||
        index === undefined ||
        !Number.isSafeInteger(index) ||
        index < 0 ||
        typeof text !== "string" ||
        nextOffset === undefined ||
        offset === undefined ||
        nextOffset !== offset + text.length ||
        (more && !text.length)
      )
        throw Error("读取中断");
      const previous = parts.get(index);
      if (offset !== (previous?.text.length ?? 0)) throw Error("回答缺段");
      used += text.length;
      if (used > 131072 || (parts.size >= 16 && !previous)) break;
      parts.set(index, {
        index,
        text: (previous?.text ?? "") + text,
        state: previous?.state ?? progress(),
      });
      if (!more && nextPartIndex === undefined) {
        publish({ active: { id, parts }, stored: current.stored });
        return;
      }
      const next = more ? index : nextPartIndex!;
      if (!more && next <= index) throw Error("段号无效");
      packet = await read(id, next, more ? nextOffset : 0);
      if (packet.status === "live" && packet.partIndex !== next) throw Error("段号不符");
    }
    publish({ active: { id, parts, incomplete: true }, stored: current.stored });
  }
  async function pump() {
    if (reading) return;
    reading = true;
    try {
      while (queued && lifetime && !lifetime.aborted) {
        queued = false;
        const scope = lifetime;
        try {
          await sync(AbortSignal.any([scope, AbortSignal.timeout(8000)]));
        } catch (error) {
          if (scope.aborted) continue;
          if (readDenied(error)) {
            publish(empty);
            onDenied();
            return;
          }
          const active = current.active;
          if (active) publish({ ...current, active: { ...active, incomplete: true } });
        }
      }
    } finally {
      reading = false;
    }
  }
  return {
    get: () => current,
    subscribe(fn: () => void) {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    start(denied: () => void) {
      const stop = new AbortController();
      lifetime = AbortSignal.any([stop.signal, requestSignal(ui.signal, connection)]);
      onDenied = denied;
      return () => stop.abort();
    },
    wake(live: PocketSnapshot["live"]) {
      const message = live.message;
      const content = message?.role === "assistant" ? message.content : undefined;
      const marked = (s: string) => s.includes("<!--pakka-ui:") || s.includes("pakka-image:");
      visible =
        !!content &&
        (typeof content === "string"
          ? marked(content)
          : content.some((part) => part.type === "text" && marked(part.text)));
      if (!visible && !current.active && !reading) return;
      queued = true;
      void pump();
    },
  };
}

export function useAnswerStream(
  { connection, conversation, ui }: ContentBindings,
  live: PocketSnapshot["live"] | undefined,
  withdraw: () => void,
) {
  const reader = useMemo(
    () => stream({ connection, conversation, ui }),
    [connection, conversation, ui],
  );
  const value = useSyncExternalStore(reader.subscribe, reader.get);
  const enabled = connection.serviceFeatures.includes("resource.assistant-text");
  useLayoutEffect(() => {
    if (enabled) return reader.start(withdraw);
  }, [reader, enabled, withdraw]);
  useLayoutEffect(() => {
    if (enabled && live) reader.wake(live);
  }, [reader, enabled, live]);
  return enabled && live ? value : empty;
}
