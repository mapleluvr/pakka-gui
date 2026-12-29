import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
import { observeConversation } from "../../integrations/pakka/observation.js";

export function useConversationHistory(
  ui: UiContext,
  connection: PakkaConnection,
  reference: ConversationReference,
  before: string | undefined,
  revision: number,
) {
  const scope = useMemo(
    () => ({ ui, connection, reference, before }),
    [ui, connection, reference, before],
  );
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
    "reading" | "live" | "recovering" | "stopped" | "saved"
  >("reading");
  const active = useRef<AbortController | null>(null);
  const withdraw = useCallback(() => {
    active.current?.abort();
    setHistory(null);
    setResolution(null);
    setLoading(false);
    setObservation("stopped");
    setError("当前身份无权继续阅读。请核对权限后刷新对话记录。");
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    active.current = controller;
    const signal = AbortSignal.any([controller.signal, requestSignal(ui.signal, connection)]);
    let dispose: (() => void) | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let attempts = 0;
    const clear = () => {
      dispose?.();
      dispose = undefined;
      clearTimeout(timer);
    };
    const failed = (reason: unknown) => {
      if (signal.aborted) return;
      clear();
      setHistory(null);
      setResolution(null);
      setError(describeFailure(reason, "read"));
      setLoading(false);
      setObservation("stopped");
    };
    const load = async () => {
      clear();
      if (signal.aborted) return;
      setLoading(true);
      setError(null);
      // A fresh public handshake detects server restarts before interpreting the former binding.
      await connection.workbench.request({ op: "hello" }, { signal });
      const { resolution: next } = await connection.services.request(
        { op: "resource.resolve", reference },
        { signal },
      );
      if (signal.aborted) return;
      setResolution((prior) =>
        prior?.scope === scope && JSON.stringify(prior.value) === JSON.stringify(next)
          ? prior
          : { scope, value: next },
      );
      if (next.status !== "loaded" && next.status !== "unloaded") {
        setHistory(null);
        setLoading(false);
        setObservation("stopped");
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
      if (signal.aborted) return;
      setHistory({ scope, value: content.history });
      setLoading(false);
      if (content.history.status !== "loaded" || before) {
        setObservation("saved");
        return;
      }
      setObservation("reading");
      const gap = () => {
        clear();
        if (signal.aborted) return;
        setHistory(null);
        setLoading(true);
        setObservation("recovering");
        if (++attempts > 3) {
          failed(
            new Error(
              "实时更新已断开。请点击“刷新对话记录”重新连接；发送状态待确认的消息可在发送区查询。",
            ),
          );
          return;
        }
        timer = setTimeout(() => {
          void load().catch(failed);
        }, 500 * attempts);
      };
      dispose = observeConversation(
        connection,
        content.history.snapshot.ref,
        signal,
        (value) => {
          clearTimeout(timer);
          if (signal.aborted) return;
          setHistory({
            scope,
            value: { status: "loaded", snapshot: value.snapshot },
          });
          setObservation("live");
          setLoading(false);
        },
        gap,
      );
      timer = setTimeout(gap, 15000);
    };
    // Keep this reader mounted during an explicit refresh; a new read scope has no visible old data.
    setHistory((prior) => (prior?.scope === scope ? prior : null));
    setObservation("reading");
    void load().catch(failed);
    signal.addEventListener("abort", clear, { once: true });
    return () => {
      controller.abort();
      clear();
      signal.removeEventListener("abort", clear);
    };
  }, [ui, connection, reference, before, revision, scope]);
  return {
    resolution:
      resolution?.scope.ui === ui &&
      resolution.scope.connection === connection &&
      resolution.scope.reference === reference
        ? resolution.value
        : null,
    withdraw,
    history: history?.scope === scope ? history.value : null,
    error,
    loading,
    observation,
  };
}
