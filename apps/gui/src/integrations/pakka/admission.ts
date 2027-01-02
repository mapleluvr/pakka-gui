import type { UiAdmission, UiAdmissionSnapshot } from "@pakka/gui-sdk";
import type { ExtensionClient, ModAdmission, ModOffer } from "@pakka/client/extensions";
import { decodeOffers } from "@pakka/protocol/extension-rpc";
import type { ExtensionRegistration } from "@pakka/protocol/extensions";
import type { AgentRef } from "@pakka/protocol/pocket";
import type { PakkaConnection } from "./connection.js";

export interface CheckState {
  readonly phase: UiAdmissionSnapshot["phase"];
  readonly report?: ModAdmission;
  readonly published: readonly string[];
  readonly invalidOffers: readonly string[];
}

import { startEvent } from "./diagnostics.js";
/** Authenticated capabilities distinguish an older service from a failed check. */
export function admissionMode(connection: Pick<PakkaConnection, "serviceFeatures" | "protocol">) {
  const features = connection.serviceFeatures;
  if (features?.includes("modAdmissionApi:1")) return "current";
  if (
    !features ||
    features.some((f) => f.startsWith("modAdmissionApi:")) ||
    (connection.protocol && "modAdmissionApi" in connection.protocol)
  )
    return "unknown";
  return "legacy";
}

function sameTarget(a: AgentRef, b: AgentRef) {
  return (
    a.sessionId === b.sessionId &&
    a.conversationId === b.conversationId &&
    a.key === b.key &&
    a.incarnation === b.incarnation &&
    a.profile === b.profile
  );
}

type Result = ModAdmission["actions"][number];
type Implementation = { offers: readonly ModOffer[]; valid: boolean };

function supports(row: Result, backend: ReadonlyMap<string, ExtensionRegistration>) {
  const current = backend.get(row.extension);
  return (
    current?.phase === "ready" &&
    current.generation === row.generation &&
    current.manifest.actions.some(
      (action) =>
        action.scope === "conversation" &&
        action.id === row.action &&
        action.version === row.version,
    )
  );
}

/** Only announce capabilities from the loaded owner of this exact action. */
function selectOffers(
  report: ModAdmission,
  modules: ReadonlyMap<string, Implementation>,
  backend: ReadonlyMap<string, ExtensionRegistration>,
) {
  const selected = new Map<string, Set<number>>();
  for (const row of report.actions) {
    if (!row.requires || !supports(row, backend)) continue;
    const { key, versions } = row.requires;
    const local = modules.get(row.extension)?.offers.find((item) => item.key === key);
    if (!local) continue;
    for (const version of versions)
      if (local.versions.includes(version)) {
        if (!selected.has(key)) selected.set(key, new Set());
        selected.get(key)!.add(version);
      }
  }
  return [...selected].map(([key, versions]) => ({ key, versions: [...versions] }));
}

function failurePhase(error: unknown) {
  const code = error && typeof error === "object" && "code" in error ? error.code : null;
  return code === "FORBIDDEN" || code === "UNAUTHORIZED" ? "forbidden" : "unknown";
}

function notify(listeners: Set<() => void>) {
  for (const fn of [...listeners]) {
    try {
      fn();
    } catch {
      /* A failing UI observer cannot invalidate another view's check. */
    }
  }
}

/** One live Conversation publication scope. No shared proofs between tabs, nodes or logins. */
export function createConversationChecks(
  connection: PakkaConnection,
  target: AgentRef,
  client: ExtensionClient,
  signal: AbortSignal,
  backend: () => ReadonlyMap<string, ExtensionRegistration>,
) {
  const modules = new Map<string, Implementation>();
  const listeners = new Set<() => void>();
  const mode = admissionMode(connection);
  let round: AbortController | undefined;
  let state: CheckState = {
    phase: mode === "current" ? "checking" : mode,
    published: [],
    invalidOffers: [],
  };
  function publish(phase: CheckState["phase"], report?: ModAdmission) {
    state = {
      phase,
      report,
      published: [...modules.keys()],
      invalidOffers: [...modules].filter(([, v]) => !v.valid).map(([id]) => id),
    };
    notify(listeners);
  }
  function invalidate(error?: unknown) {
    round?.abort();
    round = undefined;
    // Discovery is being replaced or withdrawn. Do not present the outgoing
    // publication list as current, even if a module's cleanup subsequently fails.
    state = { phase: failurePhase(error), published: [], invalidOffers: [] };
    notify(listeners);
  }
  signal.addEventListener(
    "abort",
    () => {
      modules.clear();
      invalidate();
      listeners.clear();
    },
    { once: true },
  );

  async function refresh() {
    if (signal.aborted) return;
    const event = startEvent(connection.signal, target, "admission");
    round?.abort();
    const turn = (round = new AbortController());
    if (mode !== "current") return publish(mode);
    if (!client.admission) return publish("unknown");
    const active = AbortSignal.any([signal, turn.signal]);
    publish("checking");
    try {
      const check = async (offers: readonly ModOffer[]) => {
        active.throwIfAborted();
        const result = await client.admission!(target, offers, { signal: active });
        active.throwIfAborted();
        if (
          result.serverId !== connection.serverId ||
          result.actorId !== connection.person.id ||
          !sameTarget(result.target, target) ||
          result.session.sessionId !== target.sessionId
        )
          throw Error("Unrelated admission");
        return result;
      };
      const table = await check([]);
      const local = backend();
      const offers = selectOffers(table, modules, local);
      const answer = offers.length ? await check(offers) : table;
      active.throwIfAborted();
      if (answer.revision !== table.revision || local !== backend()) throw Error("Stale admission");
      publish("checked", {
        ...answer,
        actions: answer.actions.map((row) => {
          if (!row.allowed) return row;
          const chosen =
            !row.requires ||
            modules
              .get(row.extension)
              ?.offers.some(
                (o) =>
                  o.key === row.requires!.key &&
                  row.selected !== null &&
                  o.versions.includes(row.selected),
              );
          return chosen && supports(row, local)
            ? row
            : { ...row, allowed: false, reason: "unavailable" as const };
        }),
      });
      event.mark("ok");
    } catch (error) {
      event.mark(active.aborted ? "discarded" : "failed", error);
      if (active.aborted) return;
      publish(failurePhase(error));
    }
  }

  function bind(id: string, raw: unknown, active: AbortSignal): UiAdmission {
    let item: Implementation;
    try {
      item = { offers: decodeOffers(raw === undefined ? [] : raw), valid: true };
    } catch {
      item = { offers: [], valid: false };
    }
    modules.set(id, item);
    const subscribers = new Set<() => void>();
    function project(): UiAdmissionSnapshot {
      if (active.aborted) return { phase: "unknown", actions: [] };
      const actions = (state.report?.actions ?? [])
        .filter((a) => a.extension === id)
        .map(({ action, version, allowed, reason, selected, requires }) =>
          Object.freeze({
            action,
            version,
            allowed,
            reason,
            selected,
            ...(requires && {
              requires: Object.freeze({
                key: requires.key,
                versions: Object.freeze([...requires.versions]),
              }),
            }),
          }),
        );
      return Object.freeze({ phase: state.phase, actions: Object.freeze(actions) });
    }
    let snapshot = project();
    const update = () => {
      snapshot = project();
      notify(subscribers);
    };
    listeners.add(update);
    active.addEventListener(
      "abort",
      () => {
        listeners.delete(update);
        if (modules.get(id) === item) modules.delete(id);
        update();
        subscribers.clear();
      },
      { once: true },
    );
    return Object.freeze({
      getSnapshot: () => snapshot,
      subscribe(listener: () => void) {
        if (!active.aborted) subscribers.add(listener);
        return () => {
          subscribers.delete(listener);
        };
      },
      refresh: () => (active.aborted ? Promise.resolve() : refresh()),
    });
  }
  return {
    bind,
    refresh,
    invalidate,
    getSnapshot: () => state,
    subscribe(fn: () => void) {
      if (!signal.aborted) listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
  };
}
export type ConversationChecks = ReturnType<typeof createConversationChecks>;
