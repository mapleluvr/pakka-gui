import { useEffect, useRef, useState } from "react";
import { PocketRemoteError } from "@pakka/client/pocket";
import type { UiContext } from "@pakka/webui-sdk";
import { useOutcomeRecovery } from "../../integrations/pakka/useOutcomeRecovery.js";
import { claimPending, clearPending, readPending } from "../../integrations/pakka/pending.js";
import {
  describeFailure,
  requestSignal,
  type PakkaConnection,
} from "../../integrations/pakka/connection.js";

type Request = Readonly<{ requestId: string }>;
const pendingSlots = new EventTarget();
const admittedSlots = new Set<string>();
export function profileKey(connection: PakkaConnection, ...parts: string[]) {
  return JSON.stringify([
    "pakka-profile",
    connection.nodeId ?? connection.origin,
    connection.person.id,
    ...parts,
  ]);
}

/** Confirmed remote outcomes clear exactly the request occupying this local slot. */
export function useProfileMutation<T extends Request>(
  key: string,
  ui: UiContext,
  connection: PakkaConnection,
  decode: (raw: unknown) => T,
  write: (original: T, signal: AbortSignal) => Promise<boolean>,
  lookup: (original: T, signal: AbortSignal) => Promise<boolean>,
  recovered?: (original: T) => void,
) {
  const [pending, setPending] = useState(() => readPending(key, decode));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const handlers = useRef({ decode, recovered });
  handlers.current = { decode, recovered };
  useEffect(() => {
    const refresh = (event?: Event) => {
      setPending(readPending(key, handlers.current.decode));
      if (
        event instanceof CustomEvent &&
        event.detail.signal === connection.signal &&
        !ui.signal.aborted
      ) {
        handlers.current.recovered?.(handlers.current.decode(event.detail.original));
      }
    };
    pendingSlots.addEventListener(key, refresh);
    refresh();
    return () => pendingSlots.removeEventListener(key, refresh);
  }, [key, connection.signal, ui.signal]);
  async function run(request?: T, recoverySignal?: AbortSignal) {
    if (admittedSlots.has(key) || connection.signal.aborted || ui.signal.aborted) return false;
    admittedSlots.add(key);
    const signal = AbortSignal.any([
      requestSignal(ui.signal, connection),
      ...(recoverySignal ? [recoverySignal] : []),
    ]);
    setBusy(true);
    setError("");
    try {
      const original = request ? claimPending(key, request, decode) : readPending(key, decode);
      if (request) pendingSlots.dispatchEvent(new Event(key));
      else setPending(original);
      if (!original || original === "unreadable") return false;
      if (request && request.requestId !== original.requestId) {
        setError("已有原请求待核对。");
        return false;
      }
      const confirmed = await (request ? write(original, signal) : lookup(original, signal));
      if (signal.aborted) return false;
      if (!confirmed) {
        setError("暂时无法确认保存结果，修改已保留。");
        return false;
      }
      const remaining = clearPending(key, original.requestId, decode);
      if (remaining) return false;
      pendingSlots.dispatchEvent(
        request
          ? new Event(key)
          : new CustomEvent(key, {
              detail: { signal: connection.signal, original },
            }),
      );
      return true;
    } catch (reason) {
      if (request && reason instanceof PocketRemoteError && reason.outcome === "denied") {
        try {
          clearPending(key, request.requestId, decode);
          pendingSlots.dispatchEvent(new Event(key));
        } catch {
          // Retain the original if the acknowledgement cannot be persisted locally.
        }
      }
      if (!signal.aborted) setError(describeFailure(reason));
      return false;
    } finally {
      admittedSlots.delete(key);
      if (!ui.signal.aborted && !connection.signal.aborted) setBusy(false);
    }
  }
  const recovery = useOutcomeRecovery({
    ui,
    connection,
    identity: pending && pending !== "unreadable" ? JSON.stringify([key, pending.requestId]) : null,
    blocked: () => admittedSlots.has(key),
    lookup: (signal) => run(undefined, signal),
  });
  return { pending, busy, error, run, recovery };
}

export function readProfileDraft<T>(key: string, decode: (value: unknown) => T): T | null {
  const value = readPending(key, decode);
  return value === "unreadable" ? null : value;
}
export function storeProfileDraft(key: string, data: unknown) {
  try {
    if (data === null) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, JSON.stringify(data));
  } catch {
    // The mounted editor still retains its draft when browser storage is unavailable.
  }
}
