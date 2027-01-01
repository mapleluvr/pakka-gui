import { useLayoutEffect, useSyncExternalStore } from "react";
import type { PocketContentReference } from "@pakka/protocol/pocket";
import { storageHost } from "../../../integrations/pakka/workspace.js";
import type { ContentBindings } from "../TextContent.js";
import { inRange, type Quiz, type Range } from "./declarations.js";

export type AnswerOrigin = {
  source: string;
  isLive?: boolean;
  entryId?: string;
  messageIndex?: number;
  firstPart?: number;
};
export function storedKey(
  { connection, conversation }: ContentBindings,
  origin: AnswerOrigin,
  reference: PocketContentReference | undefined,
) {
  if (
    !origin.entryId ||
    origin.messageIndex === undefined ||
    !reference ||
    reference.source !== "entry" ||
    reference.entryId !== origin.entryId ||
    reference.encoding !== "text" ||
    (reference.sourceConversationId ?? conversation.conversationId) !== origin.source ||
    !reference.revision ||
    !reference.id ||
    !reference.path
  )
    return;
  return JSON.stringify([
    storageHost(connection),
    connection.person.id,
    conversation.sessionId,
    conversation.conversationId,
    origin.source,
    origin.entryId,
    origin.messageIndex,
    origin.firstPart ?? 0,
    reference.path,
    reference.id,
    reference.revision,
  ]);
}
export type Attempt = { round: number; picks: number[]; graded: boolean; automatic?: boolean };
export function fresh(quiz: Quiz, round = 1): Attempt {
  return { round, picks: quiz.items.map(() => -1), graded: false };
}
function restore(definition: Range | Quiz, data: unknown) {
  if (definition.type === "range") return inRange(definition, data) ? data : definition.value;
  const value = data as Partial<Attempt> | null;
  const picks = value?.picks;
  if (
    value &&
    typeof value.round === "number" &&
    Number.isSafeInteger(value.round) &&
    value.round > 0 &&
    typeof value.graded === "boolean" &&
    Array.isArray(picks) &&
    picks.length === definition.items.length &&
    picks.every(
      (p, i) =>
        Number.isInteger(p) &&
        p >= (value.graded ? 0 : -1) &&
        p < definition.items[i]!.options.length,
    )
  )
    return { round: value.round, picks, graded: value.graded };
  return fresh(definition);
}
type Value = number | Attempt;
function cell(definition: Range | Quiz, key?: string, previous?: Value) {
  let persistent = !!key;
  let value: Value;
  const listeners = new Set<() => void>();
  try {
    value = restore(
      definition,
      (key && JSON.parse(localStorage.getItem(key) ?? "null")) ?? previous,
    );
  } catch {
    persistent = false;
    value = restore(definition, previous);
  }
  const write = (next: Value) => {
    value = next;
    if (key) {
      try {
        localStorage.setItem(key, JSON.stringify(next));
        persistent = true;
      } catch {
        persistent = false;
      }
    }
    listeners.forEach((listener) => listener());
  };
  let promote = previous !== undefined && !!key;
  return {
    get: () => value,
    write,
    saved: () => persistent,
    promote() {
      if (promote) {
        promote = false;
        write(value);
      }
    },
    subscribe: (notify: () => void) => {
      listeners.add(notify);
      return () => {
        listeners.delete(notify);
      };
    },
  };
}
// Store only bounded numeric state under the authority of the original. Live
// changes are provisional until promoted by an independently verified mapping.
export function progress(
  key?: string,
  prior?: { read(definition: Range | Quiz): Value | undefined },
) {
  const records = new Map<string, { version: string; record: ReturnType<typeof cell> }>();
  return {
    key,
    read(definition: Range | Quiz) {
      const current = records.get(definition.id);
      return current?.version === JSON.stringify(definition) ? current.record.get() : undefined;
    },
    get(definition: Range | Quiz) {
      const version = JSON.stringify(definition);
      const old = records.get(definition.id);
      if (old?.version === version) return old.record;
      const record = cell(
        definition,
        key && "pakka.answer.1:" + key + ":" + definition.id,
        prior?.read(definition),
      );
      records.set(definition.id, { version, record });
      return record;
    },
  };
}
export type Progress = ReturnType<typeof progress>;
export function useProgress<T extends Range | Quiz>(state: Progress, definition: T) {
  const record = state.get(definition);
  useLayoutEffect(() => record.promote(), [record]);
  const value = useSyncExternalStore(record.subscribe, record.get);
  type Current = T extends Range ? number : Attempt;
  return [value as Current, record.write as (next: Current) => void, record.saved()] as const;
}
