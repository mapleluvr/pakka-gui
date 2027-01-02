import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { UiContext } from "@pakka/webui-sdk";
import type {
  ConversationHistory,
  ConversationReference,
  ConversationResolution,
} from "@pakka/protocol/webui";
import {
  describeFailure,
  requestSignal,
  type PakkaConnection,
} from "../../integrations/pakka/connection.js";
import { sameRecords, type ReadingReturn } from "./retained-history.js";
import { workspaceOwner } from "../../integrations/pakka/workspace.js";
import { lostAuthority, readerPort, verifyOwner } from "./conversation-io.js";
import { startEvent } from "../../integrations/pakka/diagnostics.js";
import { observeConversation } from "../../integrations/pakka/observation.js";

export function useConversationHistory(
  ui: UiContext,
  connection: PakkaConnection,
  reference: ConversationReference,
  before: string | undefined,
  revision: number,
) {
  const owner = workspaceOwner(connection);
  const scope = useMemo(() => ({ ui, owner, reference, before }), [ui, owner, reference, before]);
  const recovery = useMemo<ReadingReturn>(() => ({}), [scope]);
  const [resolution, setResolution] = useState<{
    scope: typeof scope;
    value: ConversationResolution;
  } | null>(null);
  const [history, setHistory] = useState<{
    scope: typeof scope;
    value: ConversationHistory;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [observation, setObservation] = useState<
    "reading" | "baseline" | "live" | "recovering" | "stopped" | "saved"
  >("reading");
  const active = useRef<AbortController | null>(null);
  const demand = useRef(true);
  const reveal = useRef<(() => void) | null>(null);
  const paintTail = useCallback((needed: boolean) => {
    demand.current = needed;
    if (needed) reveal.current?.();
  }, []);

  // A delivered page is independent of the decoder's patch base. A frame
  // queued but not yet committed must not become the last known state.
  const shown = useRef(history);
  useLayoutEffect(() => {
    shown.current = history;
  }, [history]);
  const [channel, setChannel] = useState(() => readerPort(connection));
  const current = useRef(channel);
  if (channel.source !== connection) {
    // Never expose an old port in a render for the new wire.
    setChannel(readerPort(connection, true));
  }
  useLayoutEffect(() => {
    current.current = channel;
    return () => channel.pause();
  }, [channel]);
  const lastUpdate = useRef<number | undefined>(undefined);
  const [pausedAt, setPausedAt] = useState<number>();
  const [restricted, setRestricted] = useState(false);
  const withdraw = useCallback(() => {
    recovery.place = undefined;
    active.current?.abort();
    current.current.pause();
    shown.current = null;
    setHistory(null);
    setResolution(null);
    setRestricted(true);
    setLoading(false);
    setObservation("stopped");
    setError("当前身份无权继续阅读。请核对权限后刷新对话记录。");
  }, [recovery]);
  useEffect(() => {
    const controller = new AbortController();
    active.current = controller;
    const signal = AbortSignal.any([controller.signal, requestSignal(ui.signal, connection)]);
    let dispose: (() => void) | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let steady: ReturnType<typeof setTimeout> | undefined;
    let attempts = 0,
      epoch = 0;
    let nextFrame: number | undefined;
    let lastConfirmed: number | undefined = lastUpdate.current;
    let suspended = !!current.current.port.operationSignal?.aborted;
    if (suspended && shown.current?.scope === scope) recovery.place = recovery.capture?.();
    const cancelPaint = () => {
      if (nextFrame !== undefined) cancelAnimationFrame(nextFrame);
      nextFrame = undefined;
    };
    const clear = () => {
      ++epoch;
      reveal.current = null;
      cancelPaint();
      dispose?.();
      dispose = undefined;
      clearTimeout(timer);
      clearTimeout(steady);
    };
    const authorizeReads = () => {
      lastUpdate.current = lastConfirmed = Date.now();
      if (current.current.port.operationSignal?.aborted) {
        current.current = readerPort(connection);
        setChannel(current.current);
      }
      setRestricted(false);
    };
    const gap = (reason?: unknown) => {
      if (signal.aborted) return;
      if (lostAuthority(reason)) {
        startEvent(connection.signal, reference, "owner", "recovery").mark("denied", reason);
        withdraw();
        return;
      }
      clear();
      current.current.pause();
      const prior = shown.current?.scope === scope ? shown.current : null;
      setHistory(prior);
      recovery.place = recovery.capture?.();
      setPausedAt(lastConfirmed);
      suspended = true;
      startEvent(connection.signal, reference, "stream", "recovery").mark(
        attempts >= 3 ? "stopped" : "paused",
        reason,
      );
      if (++attempts > 3) {
        setLoading(false);
        setObservation("stopped");
        setError(prior ? null : describeFailure(reason, "read"));
        return;
      }
      setLoading(true);
      setObservation("recovering");
      timer = setTimeout(() => void load().catch(gap), 500 * attempts);
    };
    const load = async () => {
      clear();
      if (signal.aborted) return;
      const turn = epoch;
      setLoading(true);
      setError(null);
      await verifyOwner(connection);
      if (signal.aborted || turn !== epoch) return;
      const { resolution: next } = await connection.services.request(
        { op: "resource.resolve", reference },
        { signal },
      );
      if (signal.aborted || turn !== epoch) return;
      if (next.status !== "loaded" && next.status !== "unloaded") {
        if (next.status === "unavailable" && next.reason !== "invalid-source") {
          if (!shown.current) setResolution({ scope, value: next });
          gap();
        } else {
          withdraw();
          setResolution({ scope, value: next });
        }
        return;
      }
      const content = await connection.services.request(
        {
          op: "resource.history",
          reference,
          options: {
            limit: 32,
            maxBytes: 131072,
            ...(before ? { beforeEntryId: before } : {}),
          },
        },
        { signal },
      );
      if (signal.aborted || turn !== epoch) return;
      setResolution((prior) =>
        prior?.scope === scope && JSON.stringify(prior.value) === JSON.stringify(next)
          ? prior
          : { scope, value: next },
      );
      // The resource and its ledger can be readable before live control is safe.
      authorizeReads();
      if (content.history.status !== "loaded" || before) {
        suspended = false;
        setPausedAt(undefined);
        setHistory({ scope, value: content.history });
        setLoading(false);
        setObservation("saved");
        return;
      }
      if (!suspended || !shown.current) {
        lastUpdate.current = lastConfirmed = Date.now();
        setHistory({ scope, value: content.history });
        setObservation("reading");
      } else {
        startEvent(connection.signal, reference, "stream", "recovery").mark("waiting");
        setObservation("baseline");
      }
      // The client has already applied every transport patch in sequence. Merge
      // only paints within the same busy tail. Publish structural changes, the
      // first live data and final records immediately, even in a hidden tab.
      let latest = content.history.snapshot;
      let firstFrame = true;
      let painted: typeof latest | undefined;
      const paint = () => {
        if (signal.aborted || turn !== epoch || latest === painted) return;
        painted = latest;
        setHistory({ scope, value: { status: "loaded", snapshot: latest } });
      };
      reveal.current = () => {
        if (!document.hidden && demand.current && nextFrame === undefined) paint();
      };
      dispose = observeConversation(
        connection,
        content.history.snapshot.ref,
        signal,
        (value, unchanged) => {
          clearTimeout(timer);
          if (signal.aborted || turn !== epoch) return;
          if (firstFrame) {
            // A lone baseline followed by another immediate drop is not health.
            if (suspended) recovery.place = recovery.capture?.() ?? recovery.place;
            steady = setTimeout(() => {
              attempts = 0;
            }, 15000);
            suspended = false;
            setPausedAt(undefined);
          } else {
            attempts = 0;
          }
          lastUpdate.current = lastConfirmed = Date.now();
          const previous = latest;
          const next = value.snapshot;
          latest =
            unchanged || sameRecords(previous.entries, next.entries)
              ? { ...next, entries: previous.entries }
              : next;
          const progress =
            latest.live.busy &&
            previous.live.busy &&
            latest.entries === previous.entries &&
            latest.entriesTruncated === previous.entriesTruncated &&
            latest.olderBeforeId === previous.olderBeforeId &&
            latest.live.message?.stopReason === previous.live.message?.stopReason &&
            latest.live.tools.length === previous.live.tools.length &&
            latest.live.tools.every(
              (t, i) =>
                t.callId === previous.live.tools[i]?.callId &&
                t.status === previous.live.tools[i]?.status,
            );
          // Apply every transport patch. Defer only replaceable progress, never a
          // changed saved entry, retry transition or final state.
          if (
            !firstFrame &&
            progress &&
            (nextFrame !== undefined || !demand.current || document.hidden)
          )
            return;
          firstFrame = false;
          // No frame of extra latency on a normal, spaced-out stream.
          cancelPaint();
          paint();
          if (latest.live.busy && !document.hidden && demand.current) {
            nextFrame = requestAnimationFrame(() => {
              nextFrame = undefined;
              reveal.current?.();
            });
          }
          setObservation("live");
          setLoading(false);
        },
        (reason) => {
          if (turn === epoch) gap(reason);
        },
      );
      timer = setTimeout(gap, 15000);
    };
    const resume = (event: Event) => {
      if (document.hidden || signal.aborted) return;
      if (suspended && attempts > 3) {
        startEvent(
          connection.signal,
          reference,
          "stream",
          event.type === "focus" ? "focus" : event.type === "online" ? "online" : "visible",
        ).mark("resumed");
        attempts = 0;
        setObservation("recovering");
        void load().catch(gap);
      } else reveal.current?.();
    };
    setHistory((prior) => (prior?.scope === scope ? prior : null));
    if (connection.detached) {
      setLoading(false);
      setPausedAt(lastUpdate.current);
      setObservation("stopped");
      return () => controller.abort();
    }
    setObservation(suspended ? "recovering" : "reading");
    void load().catch(gap);
    document.addEventListener("visibilitychange", resume);
    window.addEventListener("online", resume);
    window.addEventListener("focus", resume);
    signal.addEventListener("abort", clear, { once: true });
    return () => {
      document.removeEventListener("visibilitychange", resume);
      window.removeEventListener("online", resume);
      window.removeEventListener("focus", resume);
      controller.abort();
      clear();
      signal.removeEventListener("abort", clear);
    };
  }, [ui, connection, reference, before, revision, scope, withdraw]);
  return {
    bindings: channel.port,
    restricted,
    pausedAt,
    paused: channel.port.operationSignal?.aborted ?? false,
    resolution:
      resolution?.scope.ui === ui &&
      resolution.scope.owner === owner &&
      resolution.scope.reference === reference
        ? resolution.value
        : null,
    withdraw,
    paintTail,
    recovery,
    history: history?.scope === scope ? history.value : null,
    error,
    loading,
    observation,
  };
}
