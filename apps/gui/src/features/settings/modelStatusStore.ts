import { useSyncExternalStore } from "react";
import type { PakkaConnection } from "../../integrations/pakka/connection.js";
export type ModelStatus = Readonly<{ hasDraft: boolean; hasPending: boolean }>;
const empty: ModelStatus = Object.freeze({ hasDraft: false, hasPending: false });
const states = new WeakMap<PakkaConnection, ModelStatus>();
const listeners = new Set<() => void>();
export function readModelStatus(connection: PakkaConnection | null): ModelStatus {
  return connection && !connection.signal.aborted ? (states.get(connection) ?? empty) : empty;
}
export function setModelStatus(connection: PakkaConnection, patch: Partial<ModelStatus>) {
  const previous = readModelStatus(connection),
    next = { ...previous, ...patch };
  if (
    connection.signal.aborted ||
    (previous.hasDraft === next.hasDraft && previous.hasPending === next.hasPending)
  )
    return;
  states.set(connection, Object.freeze(next));
  for (const listener of listeners) listener();
}
const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
};
export function useModelStatus(connection: PakkaConnection | null) {
  return useSyncExternalStore(subscribe, () => readModelStatus(connection));
}
