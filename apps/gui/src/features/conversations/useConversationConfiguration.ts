import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  PocketRemoteError,
  type AgentRef,
  type PocketConfigurationChange,
} from "@pakka/client/pocket";
import {
  decodeConversationConfigurationRequest,
  matchesConversationConfigurationReceipt,
  sameConversationConfigurationRequest,
  type ConversationConfigurationReceipt,
  type ConversationConfigurationRequest,
  type ConversationConfigurationSelection,
  type ConversationConfigurationView,
  type ModelCatalogItem,
} from "@pakka/protocol/webui";
import type { UiContext } from "@pakka/webui-sdk";
import { claimPending, clearPending, readPending } from "../../integrations/pakka/pending.js";
import {
  describeFailure,
  requestSignal,
  type PakkaConnection,
} from "../../integrations/pakka/connection.js";
import { storageHost } from "../../integrations/pakka/workspace.js";
import type { DraftBuffer } from "../fleet/drafts.js";
import { exactModel } from "./modelCatalog.js";

function sameTarget(a: AgentRef, b: AgentRef) {
  return (
    a.key === b.key &&
    a.sessionId === b.sessionId &&
    a.conversationId === b.conversationId &&
    a.incarnation === b.incarnation &&
    a.profile === b.profile
  );
}

// A slash command and a text input have independent receipts. Carry
// just the command's identity and edit across reader and editor remounts.
const commands = new WeakMap<DraftBuffer, { requestId: string; version: number }>();

/** The original receipt proves the change; current configuration is read separately. */
export function useConversationConfiguration(
  ui: UiContext,
  connection: PakkaConnection,
  target: AgentRef,
  changed: () => void,
  buffer?: DraftBuffer,
) {
  const resource = [connection.person.id, target.sessionId, target.conversationId];
  const key = JSON.stringify([
    "pakka-conversation-configuration",
    storageHost(connection),
    ...resource,
  ]);
  // Older reservations lack a host fingerprint. Never disclose them to the
  // current host just because its address or roster id happens to match.
  const previousKey = JSON.stringify([
    "pakka-conversation-configuration",
    connection.nodeId ?? connection.origin,
    ...resource,
  ]);
  function retained() {
    return readPending(key, decode) ?? (readPending(previousKey, decode) ? "unreadable" : null);
  }
  function decode(value: unknown) {
    const original = decodeConversationConfigurationRequest(value);
    if (
      original.target.sessionId !== target.sessionId ||
      original.target.conversationId !== target.conversationId
    )
      throw new Error("配置原请求不属于此 Conversation。");
    return original;
  }
  const [loaded, setLoaded] = useState<{
    ui: UiContext;
    connection: PakkaConnection;
    target: AgentRef;
    view: ConversationConfigurationView;
    model: ModelCatalogItem | null;
  } | null>(null);
  // After a write we resolve and read the new binding before history catches up.
  // Keep that pair across this exact handoff; never carry it to another binding.
  const snapshot =
    loaded?.ui === ui &&
    loaded.connection === connection &&
    (loaded.target === target || sameTarget(loaded.view.configuration.ref, target))
      ? loaded
      : null;
  const view = snapshot?.view;
  const current = view?.configuration.ref ?? target;
  const [pending, setPending] = useState(retained);
  const [busy, setBusy] = useState(() => !!pending && pending !== "unreadable");
  const [refreshNeeded, setRefreshNeeded] = useState<"saved" | "read" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const admission = useRef<AbortController | null>(null);
  const handoff = useRef<ConversationConfigurationReceipt | null>(null);
  const settling = useRef<{
    original: ConversationConfigurationRequest;
    result: Promise<boolean>;
  } | null>(null);
  const readRevision = useRef(0);
  async function read(ref: AgentRef, signal: AbortSignal) {
    const revision = ++readRevision.current;
    const result = await connection.services.request(
      { op: "conversation-configuration.read", target: ref },
      { signal },
    );
    signal.throwIfAborted();
    if (revision !== readRevision.current) return;
    if (!sameTarget(result.view.configuration.ref, ref)) throw Error("Wrong configuration");
    setRefreshNeeded(null);
    const next = { ui, connection, target, view: result.view };
    handoff.current = null;
    // The first configuration is useful even if catalog access is slow.
    if (!snapshot) setLoaded({ ...next, model: null });
    const selected = result.view.configuration.current?.model;
    let item: ModelCatalogItem | null = null;
    if (selected) {
      try {
        item = await exactModel(connection, selected, signal);
      } catch {
        /* Configuration remains authoritative when the optional model catalog is unavailable. */
      }
    }
    if (!signal.aborted && revision === readRevision.current) setLoaded({ ...next, model: item });
  }
  useLayoutEffect(() => {
    const old = retained();
    setPending(old);
    setBusy(!!old && old !== "unreadable");
    setError(null);
    return () => {
      admission.current?.abort();
      admission.current = null;
      readRevision.current++;
    };
  }, [connection, ui, key]);
  useEffect(() => {
    const prior = retained();
    if (prior && prior !== "unreadable") void run();
  }, [connection, ui, key]);
  useEffect(() => {
    if (admission.current) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, requestSignal(ui.signal, connection)]);
    const reading = read(target, signal);
    const revision = readRevision.current;
    void reading.catch(() => {
      if (!signal.aborted && revision === readRevision.current) {
        setLoaded(null);
        setRefreshNeeded((v) => v ?? "read");
      }
    });
    return () => controller.abort();
  }, [target, connection, ui]);
  async function refresh(signal: AbortSignal) {
    const { resolution } = await connection.services.request(
      {
        op: "resource.resolve",
        reference: {
          kind: "conversation",
          sessionId: target.sessionId,
          conversationId: target.conversationId,
        },
      },
      { signal },
    );
    if (resolution.status !== "loaded") throw new Error("原 Conversation 当前未加载。");
    if (
      resolution.target.sessionId !== target.sessionId ||
      resolution.target.conversationId !== target.conversationId
    )
      throw Error("Wrong resource");
    await read(resolution.target, signal);
  }
  async function confirm(
    original: ConversationConfigurationRequest,
    write: boolean,
    signal: AbortSignal,
  ) {
    function matches(receipt: ConversationConfigurationReceipt | null) {
      if (
        !receipt ||
        !matchesConversationConfigurationReceipt(receipt, original, connection.person.id)
      )
        return false;
      handoff.current = receipt;
      return true;
    }
    if (write) {
      const result = connection.services
        .request(
          { op: "conversation-configuration.write", change: original },
          {
            signal: AbortSignal.any([ui.signal, connection.signal, AbortSignal.timeout(12000)]),
          },
        )
        .then((r) => !!matches(r.receipt));
      settling.current = { original, result };
    }
    const active = settling.current;
    if (active && sameConversationConfigurationRequest(active.original, original)) {
      try {
        if (await active.result) return true;
      } catch (reason) {
        if (reason instanceof PocketRemoteError && reason.outcome === "denied") throw reason;
      } finally {
        if (settling.current === active) settling.current = null;
      }
    }
    const bounded = AbortSignal.any([signal, AbortSignal.timeout(5000)]);
    for (const delay of [0, 180, 480]) {
      if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
      if (bounded.aborted) break;
      const reservation = retained();
      if (
        !reservation ||
        reservation === "unreadable" ||
        !sameConversationConfigurationRequest(reservation, original)
      )
        break;
      try {
        const result = await connection.services.request(
          { op: "conversation-configuration.lookup", original },
          { signal: bounded },
        );
        if (!bounded.aborted && matches(result.receipt)) return true;
      } catch (reason) {
        if (reason instanceof PocketRemoteError && reason.outcome === "denied") break;
      }
    }
    return false;
  }
  async function run(
    selection?: ConversationConfigurationSelection,
    command?: number,
  ): Promise<boolean> {
    const lifetime = requestSignal(ui.signal, connection);
    if (admission.current || lifetime.aborted) return false;
    if (
      selection &&
      (!view?.configuration.canConfigure || !view.supportsRequests || refreshNeeded)
    ) {
      setError("当前不能修改配置。");
      return false;
    }
    const controller = new AbortController();
    admission.current = controller;
    const signal = AbortSignal.any([lifetime, controller.signal]);
    readRevision.current++;
    setBusy(true);
    setError(null);
    let confirmed = false;
    let writing: ConversationConfigurationRequest | undefined;
    let original: ConversationConfigurationRequest | "unreadable" | null = null;
    try {
      const prior = retained();
      if (selection && !prior)
        writing = decode({ requestId: crypto.randomUUID(), target: current, selection });
      original = writing ? claimPending(key, writing, decode) : prior;
      setPending(original);
      if (original === "unreadable") return false;
      if (original) {
        if (original === writing && buffer && command !== undefined)
          commands.set(buffer, { requestId: original.requestId, version: command });
        confirmed = await confirm(original, original === writing, signal);
        if (confirmed && buffer) {
          const submitted = commands.get(buffer);
          if (submitted?.requestId === original.requestId) {
            commands.delete(buffer);
            if (buffer.version() === submitted.version) buffer.save("");
          }
        }
        const remaining = confirmed ? clearPending(key, original.requestId, decode) : retained();
        if (signal.aborted) return false;
        setPending(remaining);
        if (remaining) return false;
      }
      try {
        await refresh(signal);
        if (!signal.aborted) changed();
      } catch {
        if (!signal.aborted) {
          setLoaded(null);
          setRefreshNeeded((v) => (confirmed ? "saved" : (v ?? "read")));
        }
      }
      return confirmed && original === writing;
    } catch (reason) {
      if (
        original &&
        original !== "unreadable" &&
        reason instanceof PocketRemoteError &&
        reason.outcome === "denied"
      ) {
        try {
          clearPending(key, original.requestId, decode);
        } catch {
          /* Preserve the reservation. */
        }
        if (!signal.aborted) {
          setPending(retained());
          setError(describeFailure(reason));
        }
      } else if (!signal.aborted) {
        setPending(retained());
        setError(confirmed ? "已保存，未能更新本页记录。" : "未能保留配置请求。");
      }
      return false;
    } finally {
      if (admission.current === controller) {
        admission.current = null;
        setBusy(false);
      }
    }
  }
  // The old value is a disabled label during this one handoff, never
  // the authority or the target of a subsequent configuration change.
  const prior = loaded?.view.configuration;
  const carrying =
    !!prior &&
    loaded.ui === ui &&
    loaded.connection.signal === connection.signal &&
    ((busy && pending && pending !== "unreadable" && sameTarget(prior.ref, pending.target)) ||
      (handoff.current &&
        sameTarget(prior.ref, handoff.current.original.target) &&
        sameTarget(target, handoff.current.ref)));
  const display = snapshot ?? (carrying ? loaded : null);
  return {
    display: display?.view.configuration.current,
    displayedLevels: display?.model?.thinkingLevels,
    configuration: view?.configuration ?? null,
    presets: view?.presets ?? [],
    supportsRequests: view?.supportsRequests ?? false,
    model: snapshot?.model ?? null,
    pending,
    busy,
    refreshNeeded,
    unconfirmed: !!pending || refreshNeeded === "saved",
    error,
    configure: (change: PocketConfigurationChange, command?: number) =>
      run({ kind: "agent", change }, command),
    preset: (profile: string) => run({ kind: "profile", profile }),
    reconcile: () => run(),
    currentTarget: () => current,
  };
}
