import { useEffect, useRef, useState } from "react";
import { PocketRemoteError } from "@pakka/client/pocket";
import type { UiContext } from "@pakka/webui-sdk";
import { claimPending, clearPending, readPending } from "../../integrations/pakka/pending.js";
import {
  describeFailure,
  requestSignal,
  type PakkaConnection,
} from "../../integrations/pakka/connection.js";

type Request = Readonly<{ requestId: string }>;
const pendingSlots = new EventTarget();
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
) {
  const [pending, setPending] = useState(() => readPending(key, decode));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const admitted = useRef(false);
  const decodeRef = useRef(decode);
  decodeRef.current = decode;
  useEffect(() => {
    const refresh = () => setPending(readPending(key, decodeRef.current));
    pendingSlots.addEventListener(key, refresh);
    refresh();
    return () => pendingSlots.removeEventListener(key, refresh);
  }, [key]);
  async function run(request?: T) {
    if (admitted.current || connection.signal.aborted || ui.signal.aborted) return false;
    admitted.current = true;
    const signal = requestSignal(ui.signal, connection);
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
      if (!confirmed) {
        setError("节点尚未确认原请求的结果。可以稍后继续核对。");
        return false;
      }
      clearPending(key, original.requestId, decode);
      pendingSlots.dispatchEvent(new Event(key));
      return !signal.aborted;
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
      admitted.current = false;
      if (!signal.aborted) setBusy(false);
    }
  }
  return { pending, busy, error, run };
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
