import { useEffect, useRef, useState } from "react";
import { PocketRemoteError } from "@pakka/client/pocket";
import {
  decodeModelConfigurationChange,
  type ModelConfigurationChange,
  type ModelConfigurationEdit,
  type ModelConfigurationReceipt,
  type ModelConfigurationView,
} from "@pakka/protocol/webui";
import type { UiContext } from "@pakka/webui-sdk";
import {
  describeFailure,
  requestSignal,
  type PakkaConnection,
} from "../../integrations/pakka/connection.js";
import { readPending, claimPending, clearPending } from "../../integrations/pakka/pending.js";

import { useOutcomeRecovery } from "../../integrations/pakka/useOutcomeRecovery.js";
import { setModelStatus } from "./modelStatusStore.js";
export function useModelConnections(ui: UiContext, connection: PakkaConnection) {
  const key = JSON.stringify([
    connection.nodeId ?? location.origin,
    connection.person.id,
    "model-connections",
  ]);
  const restore = () => readPending(key, decodeModelConfigurationChange);
  const [view, setView] = useState<ModelConfigurationView | null>(null);
  const [pending, setPending] = useState(restore);
  const [receipt, setReceipt] = useState<ModelConfigurationReceipt | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [pageFeedback, setPageFeedback] = useState(true);
  const [busy, setBusy] = useState(false);
  const [epoch, setEpoch] = useState(0);
  useEffect(() => {
    setModelStatus(connection, { hasPending: !!pending });
  }, [connection, pending]);
  const admission = useRef(false);
  function clearFeedback() {
    setMessage(null);
    setError(null);
  }
  const alive = () => !ui.signal.aborted && !connection.signal.aborted;
  const signal = () => requestSignal(ui.signal, connection);
  async function read(readSignal = signal()) {
    const result = await connection.services.request(
      { op: "model-connections.read" },
      { signal: readSignal },
    );
    if (!readSignal.aborted) {
      setView(result.configuration);
      setEpoch((n) => n + 1);
    }
  }
  useEffect(() => {
    const controller = new AbortController();
    void read(AbortSignal.any([controller.signal, signal()])).catch((reason) => {
      if (!controller.signal.aborted && alive()) setError(describeFailure(reason, "read"));
    });
    return () => controller.abort();
  }, [ui, connection]);
  function release(requestId: string) {
    const remaining = clearPending(key, requestId, decodeModelConfigurationChange);
    if (alive()) setPending(remaining);
  }
  async function accept(result: ModelConfigurationReceipt, original: ModelConfigurationChange) {
    if (result.requestId !== original.requestId || result.actorId !== connection.person.id)
      throw new Error("原配置请求身份未得到确认。");
    if (alive()) setReceipt(result);
    if (result.state === "saved") {
      release(original.requestId);
      const target = original.edits[0]?.path[1] ?? "配置";
      if (alive())
        setMessage(
          result.reload === "ready"
            ? `已保存 ${target}；保存时主机已加载该版本。`
            : `已保存 ${target}；保存时尚未确认主机加载该版本。`,
        );
      try {
        await read();
      } catch (reason) {
        if (alive()) setError(`保存已确认，读取当前配置失败。${describeFailure(reason, "read")}`);
      }
    }
  }
  async function save(
    expectedVersion: string,
    edits: readonly ModelConfigurationEdit[],
    validateOnly = false,
    onReserved?: (id: string) => void,
  ) {
    if (admission.current || !view || !alive()) return;
    setPageFeedback(false);
    const existing = restore();
    if (existing) {
      setPending(existing);
      setError("有原请求尚未确认，请先核对。");
      return;
    }
    admission.current = true;
    setBusy(true);
    setError(null);
    setMessage(null);
    setReceipt(null);
    let sent: ModelConfigurationChange | null = null;
    try {
      const change = decodeModelConfigurationChange({
        requestId: crypto.randomUUID(),
        expectedVersion,
        edits,
      });
      const validation = await connection.services.request(
        { op: "model-connections.validate", change },
        { signal: signal() },
      );
      if (!validation.valid) throw new Error("原生配置校验未通过，请检查端点、协议与模型参数。");
      if (validateOnly) {
        if (alive()) setMessage("原生配置校验通过，尚未保存。");
        return;
      }
      const reserved = claimPending(key, change, decodeModelConfigurationChange);
      if (alive()) setPending(reserved);
      if (reserved === "unreadable" || reserved.requestId !== change.requestId) {
        if (alive()) setError("另一个界面有原请求尚未确认，请先核对；本次修改未提交。");
        return;
      }
      onReserved?.(change.requestId);
      sent = change;
      const result = await connection.services.request(
        { op: "model-connections.write", change },
        { signal: signal() },
      );
      await accept(result.receipt, change);
    } catch (reason) {
      if (sent && reason instanceof PocketRemoteError && reason.outcome === "denied") {
        try {
          release(sent.requestId);
        } catch {
          /* Preserve uncertainty if browser storage is unavailable. */
        }
      }
      if (alive()) setError(sent
        ? describeFailure(reason)
        : "尚未提交保存。" + describeFailure(reason, "read"));
    } finally {
      admission.current = false;
      if (alive()) setBusy(false);
    }
  }
  async function lookup(readSignal = signal()) {
    if (admission.current || !alive()) return;
    setPageFeedback(true);
    const original = restore();
    setPending(original);
    if (!original || original === "unreadable") return;
    admission.current = true;
    setBusy(true);
    setError(null);
    try {
      const result = await connection.services.request(
        { op: "model-connections.lookup", original },
        { signal: readSignal },
      );
      readSignal.throwIfAborted();
      if (result.receipt) await accept(result.receipt, original);
      else if (alive()) setMessage(null);
    } catch (reason) {
      if (alive()) setError("仍需核对原保存请求。" + describeFailure(reason, "read"));
    } finally {
      admission.current = false;
      if (alive()) setBusy(false);
    }
  }
  async function refresh(reload: boolean) {
    if (admission.current || !alive()) return;
    setPageFeedback(true);
    setMessage(null);
    admission.current = true;
    setBusy(true);
    setError(null);
    let loading = reload;
    try {
      if (reload) {
        const result = await connection.services.request(
          { op: "model-connections.reload" },
          { signal: signal() },
        );
        if (alive())
          setMessage(
            result.load === "ready"
              ? "主机已完成重新加载。"
              : "主机尚未加载成功，已保存的设置仍保留。",
          );
      }
      loading = false;
      await read();
    } catch (reason) {
      if (alive())
        setError(
          (loading ? "重载失败，已保存的配置仍保留。" : "读取当前配置失败。") +
            describeFailure(reason, loading ? "change" : "read"),
        );
    } finally {
      admission.current = false;
      if (alive()) setBusy(false);
    }
  }
  const recovery = useOutcomeRecovery({
    ui,
    connection,
    identity: pending && pending !== "unreadable" ? JSON.stringify([key, pending.requestId]) : null,
    blocked: () => admission.current,
    lookup,
  });
  return {
    recovery,
    pageFeedback,
    clearFeedback,
    epoch,
    view,
    pending,
    receipt,
    error,
    message,
    busy,
    save,
    lookup,
    refresh,
  };
}
