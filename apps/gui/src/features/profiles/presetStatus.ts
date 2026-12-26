import { useSyncExternalStore } from "react";
import type { PakkaConnection } from "../../integrations/pakka/connection.js";

type Status = Readonly<{ hasDraft: boolean; hasPending: boolean }>;
const empty: Status = Object.freeze({ hasDraft: false, hasPending: false });
const states = new WeakMap<PakkaConnection, Status>();
const listeners = new Set<() => void>();
const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
};
export function setPresetStatus(connection: PakkaConnection, status: Status) {
  const previous = states.get(connection) ?? empty;
  if (
    connection.signal.aborted ||
    (status.hasDraft === previous.hasDraft && status.hasPending === previous.hasPending)
  )
    return;
  states.set(connection, Object.freeze(status));
  for (const listener of listeners) listener();
}
export function usePresetStatus(connection: PakkaConnection | null) {
  return useSyncExternalStore(subscribe, () =>
    connection && !connection.signal.aborted ? (states.get(connection) ?? empty) : empty,
  );
}
