import { useEffect, useRef, useState } from "react";
import { PocketRemoteError } from "@pakka/client/pocket";
import {
  decodeModelConfigurationChange,
  decodeModelConfigurationOriginal,
  type ModelConfigurationOriginal,
  type ModelCredentialChange,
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
export const unknownProvider = "无法从核对记录确定原提供商，请以重新读取的配置为准。";

function credentialAccess({ person, serviceFeatures, signal }: PakkaConnection) {
  return (
    !signal.aborted &&
    person.active &&
    person.role === "admin" &&
    person.resources === "*" &&
    serviceFeatures.includes("model-connections.credentials")
  );
}

export function useModelConnections(ui: UiContext, connection: PakkaConnection) {
  const key = JSON.stringify([
    connection.nodeId ?? location.origin,
    connection.person.id,
    "model-connections",
  ]);
  const restore = () => readPending(key, decodeModelConfigurationOriginal);
  const [view, setView] = useState<ModelConfigurationView | null>(null);
  const [credentialRead, setCredentialRead] = useState(false);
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
  // A mount read may still be in flight after recovery has confirmed a write.
  // Its binding and AbortSignal can both still be valid.
  const readRound = useRef(0);
  async function read(readSignal = signal()) {
    const round = ++readRound.current;
    const current = () => round === readRound.current && !readSignal.aborted && alive();
    let enhanced = credentialAccess(connection);
    const fetchView = (withCredentials: boolean) =>
      connection.services.request(
        {
          op: "model-connections.read",
          ...(withCredentials ? { credentials: true as const } : {}),
        },
        { signal: readSignal },
      );
    let result;
    try {
      result = await fetchView(enhanced);
    } catch (reason) {
      if (!current()) return;
      setCredentialRead(false);
      const denied = reason instanceof PocketRemoteError && reason.outcome === "denied";
      if (
        !enhanced ||
        (denied && reason.code !== "UNSUPPORTED" && reason.code !== "INVALID_REQUEST")
      )
        throw reason;
      // A mixed-version host can still support ordinary reads. Never infer write
      // support from the fallback response, even if it happens to include statuses.
      enhanced = false;
      try {
        result = await fetchView(false);
      } catch (fallbackError) {
        if (current()) throw fallbackError;
        return;
      }
    }
    if (current()) {
      setCredentialRead(enhanced && Array.isArray(result.configuration.credentials));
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
    const remaining = clearPending(key, requestId, decodeModelConfigurationOriginal);
    if (alive()) setPending(remaining);
  }
  async function accept(
    result: ModelConfigurationReceipt,
    original: ModelConfigurationOriginal,
    provider?: string,
  ) {
    if (result.requestId !== original.requestId || result.actorId !== connection.person.id)
      throw new Error("原配置请求身份未得到确认。");
    if (alive()) setReceipt(result);
    if (result.state === "saved") {
      release(original.requestId);
      const target =
        provider ?? ("edits" in original ? original.edits[0]?.path[1] : undefined) ?? "连接配置";
      if (alive() && "lookupProof" in original) setCredentialRead(false);
      if (alive()) {
        const load = result.reload === "ready" ? "主机已加载该版本" : "尚未确认主机加载该版本";
        const notice = !provider && "lookupProof" in original ? " " + unknownProvider : "";
        setMessage(`已保存 ${target}；保存时${load}。${notice}`);
      }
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
    credentials?: ModelCredentialChange,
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
    let sent: ModelConfigurationOriginal | null = null;
    try {
      if (credentials && (!credentialRead || !credentialAccess(connection))) throw Error();
      const change = decodeModelConfigurationChange({
        requestId: crypto.randomUUID(),
        expectedVersion,
        edits,
        ...(credentials ? { credentials } : {}),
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
      if (!alive()) return;
      // The validated request can contain live credentials. Never pass it to browser storage.
      const original = decodeModelConfigurationOriginal(
        credentials ? { requestId: change.requestId, lookupProof: validation.lookupProof } : change,
      );
      if (credentials && !credentialAccess(connection)) throw Error();
      const reserved = claimPending(key, original, decodeModelConfigurationOriginal);
      if (alive()) setPending(reserved);
      if (reserved === "unreadable" || reserved.requestId !== change.requestId) {
        if (alive()) setError("另一个界面有原请求尚未确认，请先核对；本次修改未提交。");
        return;
      }
      onReserved?.(change.requestId);
      sent = original;
      const result = await connection.services.request(
        { op: "model-connections.write", change },
        { signal: signal() },
      );
      await accept(result.receipt, original, credentials?.provider);
    } catch (reason) {
      if (sent && reason instanceof PocketRemoteError && reason.outcome === "denied") {
        try {
          release(sent.requestId);
        } catch {
          /* Preserve uncertainty if browser storage is unavailable. */
        }
      }
      if (alive() && credentials) {
        // A transport or host error may echo the request body.
        const denied = reason instanceof PocketRemoteError && reason.outcome === "denied";
        if (denied && (reason.code === "FORBIDDEN" || reason.code === "UNAUTHORIZED"))
          setCredentialRead(false);
        setError(
          sent && !denied
            ? "保存结果待核对，请勿再次提交。"
            : (sent ? "保存被拒绝。" : "尚未提交保存。") +
                (denied && reason.code === "CONFLICT"
                  ? "配置版本已变化，请重新读取后核对。"
                  : denied && reason.code === "FORBIDDEN"
                    ? "请重新读取并核对权限。更换地址或协议时请使用独立提供商，避免沿用原凭据。"
                    : "请检查连接、密钥和请求头，并确认主机支持凭据写入。"),
        );
      } else if (alive())
        setError(
          sent ? describeFailure(reason) : "尚未提交保存。" + describeFailure(reason, "read"),
        );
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
    credentialRead: credentialRead && credentialAccess(connection),
    receipt,
    error,
    message,
    busy,
    save,
    lookup,
    refresh,
  };
}
