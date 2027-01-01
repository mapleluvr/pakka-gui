import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { UiContext } from "@pakka/webui-sdk";
import type { PakkaConnection } from "./connection.js";

/** Scheduling only. Each adapter verifies identity and decides whether an outcome is final.
 * Exhausting this budget never releases a pending operation or resends a mutation.
 */
const retryDelays = [800, 1600, 3200, 6400] as const;

export function useOutcomeRecovery({
  ui,
  connection,
  identity,
  blocked,
  lookup,
}: {
  ui: UiContext;
  connection: PakkaConnection;
  identity: string | null;
  blocked: () => boolean;
  lookup: (signal: AbortSignal) => Promise<unknown>;
}) {
  const current = useRef({ identity, blocked, lookup });
  current.current = { identity, blocked, lookup };
  const viewSignal = ui.signal;
  const connectionSignal = connection.operationSignal ?? connection.signal;
  const active = useSyncExternalStore(
    (notify) => (viewSignal.aborted ? () => {} : ui.subscribeLocation(notify)),
    () => !viewSignal.aborted && ui.getLocation()?.instanceId === ui.instanceId,
  );
  const [cycle, setCycle] = useState(0);
  const [state, setState] = useState<"idle" | "checking" | "paused">("idle");
  useEffect(() => {
    const resume = () => setCycle((value) => value + 1);
    window.addEventListener("online", resume);
    return () => window.removeEventListener("online", resume);
  }, []);
  useEffect(() => {
    if (!active || !identity || viewSignal.aborted || connectionSignal.aborted) {
      setState("idle");
      return;
    }
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, viewSignal, connectionSignal]);
    let attempt = 0;
    let timer: ReturnType<typeof setTimeout>;
    const deadline = performance.now() + 30000;
    const schedule = (delay: number) => {
      timer = setTimeout(tick, delay);
    };
    async function tick() {
      if (
        signal.aborted ||
        current.current.identity !== identity ||
        ui.getLocation()?.instanceId !== ui.instanceId
      )
        return;
      if (
        navigator.onLine === false ||
        performance.now() >= deadline ||
        attempt >= retryDelays.length
      ) {
        setState("paused");
        return;
      }
      if (current.current.blocked()) {
        schedule(250);
        return;
      }
      attempt++;
      try {
        await current.current.lookup(
          AbortSignal.any([
            signal,
            AbortSignal.timeout(
              Math.min(5000, Math.max(1, Math.ceil(deadline - performance.now()))),
            ),
          ]),
        );
      } catch {
        // The adapter owns error presentation; uncertainty survives transport failures.
      }
      if (!signal.aborted) schedule(retryDelays[attempt] ?? 0);
    }
    setState("checking");
    schedule(retryDelays[0]);
    const stop = () => clearTimeout(timer);
    signal.addEventListener("abort", stop, { once: true });
    return () => {
      controller.abort();
      signal.removeEventListener("abort", stop);
    };
  }, [ui, active, viewSignal, connectionSignal, identity, cycle]);
  return state;
}
