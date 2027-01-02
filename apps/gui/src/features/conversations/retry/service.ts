import { createContext, useCallback, useEffect, useRef, useState } from "react";
import type { AgentRef } from "@pakka/client/pocket";
import {
  checkGenerationRetryChange,
  type GenerationRetryChange as Change,
  type GenerationRetryItem as Item,
  type GenerationRetryScope as Scope,
} from "@pakka/protocol/webui";
import { requestSignal, type PakkaConnection } from "../../../integrations/pakka/connection.js";
import { readPending, claimPending, clearPending } from "../../../integrations/pakka/pending.js";
import { readDenied, recheckReading } from "../answer-read.js";
import { useWithdraw } from "../ReadingState.js";
import { storageHost } from "../../../integrations/pakka/workspace.js";
import type { ContentBindings } from "../TextContent.js";

/** The input ledger, not a retry summary, owns the original target and receipt. */
export const ReviewOriginal = createContext<(item: Item) => (() => void) | undefined>(
  () => undefined,
);
export type RetryHost = Pick<ContentBindings, "connection" | "ui">;
export function supported(connection: PakkaConnection) {
  return connection.serviceFeatures.includes("generation-retry.read");
}
export function sameTarget(a: AgentRef, b: AgentRef) {
  return (
    a.sessionId === b.sessionId &&
    a.conversationId === b.conversationId &&
    a.key === b.key &&
    a.profile === b.profile &&
    a.incarnation === b.incarnation
  );
}
export function sameScope(a: Scope, b: Scope) {
  return a.kind === "personal"
    ? b.kind === "personal"
    : b.kind === "conversation" && sameTarget(a.target, b.target);
}
function original(data: unknown) {
  checkGenerationRetryChange(data);
  return data;
}
function sameChange(a: Change, b: Change) {
  if (a.requestId !== b.requestId || a.revision !== b.revision) return false;
  if (a.kind === "action")
    return (
      b.kind === "action" &&
      a.action === b.action &&
      a.workId === b.workId &&
      a.generationId === b.generationId &&
      sameTarget(a.target, b.target)
    );
  return (
    b.kind === "policy" &&
    sameScope(a.scope, b.scope) &&
    a.policy.mode === b.policy.mode &&
    a.policy.fixedSeconds === b.policy.fixedSeconds &&
    a.policy.fixedAttempts === b.policy.fixedAttempts &&
    a.policy.exponentialAttempts === b.policy.exponentialAttempts
  );
}

// The key outlives an instance binding; the request contains the exact original
// binding. Only a lookup can resolve a surviving reservation.
export function useRetryWrite({ connection, ui }: RetryHost, scope: Scope, generation?: string) {
  const target = scope.kind === "conversation" ? scope.target : undefined;
  const key = JSON.stringify([
    "pakka.retry.1",
    storageHost(connection),
    connection.person.id,
    target?.sessionId,
    target?.conversationId,
    generation,
  ]);
  const [pending, setPending] = useState(() => readPending(key, original));
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<"accepted" | "rejected" | "unknown" | "blocked">();
  const active = useRef<AbortController | null>(null);
  useEffect(() => {
    setPending(readPending(key, original));
    setBusy(false);
    setStatus(undefined);
    return () => {
      active.current?.abort();
      active.current = null;
    };
  }, [key, connection, ui]);
  async function request(change?: Change) {
    if (active.current || ui.signal.aborted || connection.signal.aborted || document.hidden) return;
    const c = new AbortController();
    active.current = c;
    const signal = AbortSignal.any([
      c.signal,
      requestSignal(ui.signal, connection),
      AbortSignal.timeout(12000),
    ]);
    let claimed = false;
    try {
      const previous = readPending(key, original);
      if (previous === "unreadable" || (previous && change) || (!previous && !change)) {
        setPending(previous);
        return;
      }
      const value = change ? claimPending(key, original(change), original) : previous;
      if (!value || value === "unreadable" || (change && value !== change)) {
        setPending(value);
        return;
      }
      const saved =
        value.kind === "action"
          ? value.target
          : value.scope.kind === "conversation"
            ? value.scope.target
            : undefined;
      if (
        saved?.sessionId !== target?.sessionId ||
        saved?.conversationId !== target?.conversationId ||
        (value.kind === "action" ? value.generationId : undefined) !== generation
      ) {
        setPending("unreadable");
        return;
      }
      claimed = true;
      setBusy(true);
      setPending(value);
      setStatus(undefined);
      const receipt = await connection.services.request(
        { op: change ? "generation-retry.write" : "generation-retry.lookup", change: value },
        { signal },
      );
      signal.throwIfAborted();
      if (!sameChange(value, receipt.change) || receipt.status === "unknown")
        throw Error("Unconfirmed retry");
      setPending(clearPending(key, value.requestId, original));
      setStatus(receipt.status);
      return receipt.status;
    } catch {
      if (!c.signal.aborted) {
        setStatus(claimed ? "unknown" : "blocked");
        setPending(readPending(key, original));
      }
    } finally {
      if (active.current === c) {
        active.current = null;
        setBusy(false);
      }
    }
  }
  return { pending, busy, status, request };
}

export type RetrySnapshot = {
  items: readonly Item[];
  current?: Item;
  clock: number;
  partial: boolean;
};
const empty: RetrySnapshot = { items: [], clock: 0, partial: false };
type Result = { scope: string; value: RetrySnapshot; stale?: boolean };

export function useRetries(
  bindings: ContentBindings,
  target: AgentRef | undefined,
  ids: readonly string[],
  activity: string,
  allowed: boolean,
) {
  const { connection, ui, conversation } = bindings;
  const withdraw = useWithdraw();
  const [stamp, refresh] = useState(0);
  const [page, setPage] = useState<Result>();
  const [checking, setChecking] = useState(false);
  const round = useRef(0);
  const scope =
    supported(connection) && target
      ? JSON.stringify([connection.identity, connection.nodeId, connection.person.id, target])
      : "";
  const key = JSON.stringify(ids);
  const retry = useCallback(() => {
    round.current = 0;
    refresh((x) => x + 1);
  }, []);
  useEffect(() => {
    if (!scope || !target) return;
    function wake() {
      if (!document.hidden) retry();
    }
    window.addEventListener("focus", wake);
    document.addEventListener("visibilitychange", wake);
    return () => {
      window.removeEventListener("focus", wake);
      document.removeEventListener("visibilitychange", wake);
    };
  }, [scope, retry]);
  useEffect(() => {
    if (!scope || !target) return;
    const c = new AbortController();
    const lifetime = AbortSignal.any([c.signal, requestSignal(ui.signal, connection)]);
    const chunks: string[][] = [];
    const names: string[] = JSON.parse(key);
    for (let n = names.length; n > 0; n -= 64) chunks.push(names.slice(Math.max(0, n - 64), n));
    let timer: ReturnType<typeof setTimeout>;
    async function read(ref: AgentRef) {
      if (document.hidden) {
        setChecking(false);
        return;
      }
      setChecking(true);
      const signal = AbortSignal.any([lifetime, AbortSignal.timeout(8000)]);
      const generations = new Map<string, Item>();
      let partial = false;
      let current: Item | undefined;
      let clock = 0;
      try {
        for (let i = 0; i < Math.max(1, chunks.length); i++) {
          const entries = chunks[i];
          let result;
          try {
            result = await connection.services.request(
              {
                op: "generation-retry.read",
                target: ref,
                ...(entries ? { entryIds: entries } : {}),
              },
              { signal },
            );
            signal.throwIfAborted();
            if (!sameTarget(result.target, ref)) throw Error("Wrong conversation");
          } catch (error) {
            if (!i || readDenied(error) || lifetime.aborted) throw error;
            // A gap in an older chunk must not erase the verified live tail.
            partial = true;
            break;
          }
          if (i === 0) {
            clock = result.now - performance.now();
            current = result.current ?? undefined;
            if (current) generations.set(current.generationId, current);
          }
          partial ||= result.truncated;
          for (const item of result.items)
            if (!generations.has(item.generationId)) generations.set(item.generationId, item);
        }
        setPage({ scope, value: { items: [...generations.values()], current, clock, partial } });
        // Both deadlines wake a read. Only the host can grant an action.
        const deadlines = [current?.dueAt, current?.manualAt].filter((n): n is number => n != null);
        const now = clock + performance.now();
        const future = deadlines.filter((n) => n > now);
        const remaining = future.length ? Math.min(...future) - now : deadlines.length ? 0 : null;
        if (remaining !== null && remaining > 0) {
          round.current = 0;
          timer = setTimeout(() => refresh((n) => n + 1), Math.min(remaining + 40, 2147483600));
        } else if ((remaining !== null || current?.state === "running") && round.current < 5) {
          timer = setTimeout(
            () => refresh((n) => n + 1),
            Math.min(450 * 2 ** round.current++, 4000),
          );
        } else if (remaining === null && current?.state !== "running") round.current = 0;
      } catch (error) {
        if (lifetime.aborted) return;
        if (readDenied(error)) await recheckReading(bindings, lifetime, withdraw);
        if (!lifetime.aborted)
          setPage((prev) => ({
            scope,
            value: readDenied(error) || prev?.scope !== scope ? empty : prev.value,
            stale: true,
          }));
      } finally {
        if (!lifetime.aborted) setChecking(false);
      }
    }
    void read(target);
    return () => {
      c.abort();
      clearTimeout(timer);
    };
  }, [scope, connection, ui, conversation, activity, key, stamp, withdraw, allowed]);
  const shown = scope && page?.scope === scope ? page : undefined;
  return {
    snapshot: shown?.value ?? empty,
    stale: !!shown?.stale,
    available: !!shown && !shown.stale && allowed && !checking,
    checking: !!scope && checking,
    refresh: retry,
  };
}
export type RetryView = ReturnType<typeof useRetries>;
