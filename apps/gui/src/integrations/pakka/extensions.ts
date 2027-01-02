import { createElement, type ComponentType } from "react";
import {
  assertUiRuntime,
  defineUiPlugin,
  type UiContext,
  type UiViewProps,
  type ViewTarget,
} from "@pakka/webui-sdk";
import { bindExtensionService, type ExtensionServiceBinding } from "@pakka/client/extensions";
import {
  decodeValue,
  type ExtensionAction,
  type ExtensionCall,
  type ExtensionRegistration,
} from "@pakka/protocol/extensions";
import type { AgentRef } from "@pakka/protocol/pocket";
import { startEvent, type Trigger } from "./diagnostics.js";
import { PocketRemoteError } from "@pakka/client/pocket";
import { viewHref } from "../../host/links.js";
import { presentations } from "../../features/conversations/figures/presentations.js";
import { registryFor } from "../../features/materials/registry.js";
import { createConversationChecks, type ConversationChecks } from "./admission.js";
import type { EntryItem, UiRegistry } from "../../host/registry.js";
import { requestSignal, type PakkaConnection } from "./connection.js";
import { conversationReference, conversationResource } from "./resources.js";

import {
  ModpackReports,
  materializeExtension,
  readModpack,
  type NodeModpackReport,
} from "./modpack.js";
import type { GuiModpackEntry } from "@pakka/gui-fleet";

/** Integration namespace avoids collisions with bundled and GUI-only contributions. */
export const extensionUiId = (id: string) => `extension:${id}`;

function stylesheet(url: string, signal: AbortSignal, links: HTMLLinkElement[]): Promise<void> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = url;
    links.push(link);
    const finish = (error?: unknown) => {
      signal.removeEventListener("abort", abort);
      link.onload = null;
      link.onerror = null;
      if (error) reject(error);
      else resolve();
    };
    const abort = () => finish(signal.reason);
    link.onload = () => finish();
    link.onerror = () => finish(new Error("插件样式未能加载。"));
    signal.addEventListener("abort", abort, { once: true });
    document.head.append(link);
  });
}
async function moduleAt(url: string, signal: AbortSignal): Promise<Record<string, unknown>> {
  signal.throwIfAborted();
  let abort = () => {};
  try {
    return await Promise.race([
      import(url),
      new Promise<never>((_, reject) => {
        abort = () => reject(signal.reason);
        signal.addEventListener("abort", abort, { once: true });
      }),
    ]);
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

interface ConversationExtensionScope {
  readonly target: AgentRef;
  readonly signal: AbortSignal;
  readonly instanceId: string;
  readonly independentPage?: boolean;
  readonly changed?: () => void;
  readonly pageTarget?: PakkaExtensions["pageTarget"];
}
export interface PakkaExtensions {
  readonly checks?: ConversationChecks;
  refresh(): Promise<void>;
  prepare(target: ViewTarget): Promise<void>;
  pageTarget(target: AgentRef, extension: string, view: string): ViewTarget;
  runEntry(target: AgentRef, extension: string, entry: string, signal: AbortSignal): Promise<void>;
  entries(): readonly EntryItem[];
  forConversation(scope: ConversationExtensionScope): PakkaExtensions;
  dispose(): void;
}

// One reversible admission gate per publication, including derived targets.
// Reads in flight lose their adoption signal. Already handed-off writes retain
// their own receipts. No operation is queued for replay on thaw.
function publicationGate() {
  let reads = new AbortController();
  function guard(binding: ExtensionServiceBinding): ExtensionServiceBinding {
    const api: ExtensionServiceBinding = {
      ...binding,
      forConversation: (target, options) => guard(binding.forConversation(target, options)),
      call: (action, value, options) =>
        reads.signal.aborted
          ? Promise.reject(
              new PocketRemoteError(
                "UNSUPPORTED",
                "denied",
                options?.requestId ?? crypto.randomUUID(),
              ),
            )
          : binding.call(action, value, options),
      operation: (id, options) =>
        read((signal) => binding.operation(id, { ...options, signal }), options?.signal),
      operationByRequest: (id, options) =>
        read((signal) => binding.operationByRequest(id, { ...options, signal }), options?.signal),
    };
    return Object.freeze(api);
  }
  async function read<T>(load: (signal: AbortSignal) => Promise<T>, signal?: AbortSignal) {
    const active = signal ? AbortSignal.any([reads.signal, signal]) : reads.signal;
    active.throwIfAborted();
    const result = await load(active);
    active.throwIfAborted();
    return result;
  }
  return {
    guard,
    blocked: () => reads.signal.aborted,
    pause: () => reads.abort(),
    resume: () => {
      if (reads.signal.aborted) reads = new AbortController();
    },
  };
}

/** Authorized app or explicit Conversation contributions. Importing trusted code is not a browser sandbox. */
export function attachPakkaExtensions(
  connection: PakkaConnection,
  registry: UiRegistry,
  scope?: ConversationExtensionScope,
  reports = new ModpackReports((report) => connection.onModpackUpdate?.(report)),
): PakkaExtensions {
  const reportScope = Symbol();
  const reportScopeOwner = scope?.target ?? {};
  const lifetime = new AbortController();
  const signal = requestSignal(
    AbortSignal.any([lifetime.signal, ...(scope ? [scope.signal] : [])]),
    connection,
  );
  const pluginId = (id: string) =>
    scope ? `conversation:${scope.instanceId}:${id}` : extensionUiId(id);
  const publications = new Map<string, string>();
  const gates = new Map<string, ReturnType<typeof publicationGate>>();
  let discoveryEvent: string | undefined;
  let discoveryDenied = false;
  function clearDiscovery() {
    if (discoveryEvent) registry.dismiss(discoveryEvent);
    discoveryEvent = undefined;
    discoveryDenied = false;
  }
  function pauseDiscovery(reason: unknown, source: "模组清单" | "插件列表") {
    if (signal.aborted || connection.isStopping?.()) return;
    const terminal =
      (reason instanceof PocketRemoteError &&
        reason.diagnostic?.stage === "correlate" &&
        (reason.diagnostic.reason === "identity" || reason.diagnostic.reason === "binding")) ||
      [
        "FORBIDDEN",
        "UNAUTHORIZED",
        "UNAUTHENTICATED",
        "CONVERSATION_UNAVAILABLE",
        "HTTP_401",
        "HTTP_403",
      ].includes((reason as { code?: string })?.code ?? "") ||
      (reason instanceof Error &&
        [
          "模组清单身份不符。",
          "UNAUTHENTICATED",
          "FINGERPRINT_MISMATCH",
          "HTTP_401",
          "HTTP_403",
        ].includes(reason.message));
    for (const gate of gates.values()) gate.pause();
    startEvent(connection.signal, reportScopeOwner, "plugins").mark(
      terminal ? "denied" : "paused",
      reason,
    );
    for (const [id, generation] of [...publications]) {
      try {
        if (terminal || !gates.has(id) || !registry.pause) remove(id);
        else registry.pause(pluginId(id), true);
      } catch (cleanup) {
        report(id, generation, cleanup);
      }
    }
    checks?.invalidate(reason);
    reports.release(reportScope);
    if (terminal && !discoveryDenied) {
      clearDiscovery();
      discoveryDenied = true;
    }
    discoveryEvent ??= registry.notice({
      key: JSON.stringify([scope?.instanceId, "discovery"]),
      tone: "warning",
      message:
        "插件发现：" +
        source +
        (terminal
          ? "访问资格或身份未通过核对，已关闭相关页面。"
          : "暂时无法核实，相关插件已暂停。窗口可见时将自动核对。"),
    });
  }
  const children = new Set<PakkaExtensions>();
  const restored = new Map<string, { resource: string; loading: Promise<void>; release(): void }>();
  const failures = new Map<string, string>();
  let backend = new Map<string, ExtensionRegistration>();
  const client = (scope && connection.createExtensionScope?.()) ?? connection.extensions;
  const checks =
    scope && createConversationChecks(connection, scope.target, client, signal, () => backend);
  let refreshing: Promise<void> | null = null;
  function report(id: string, generation: string, reason: unknown) {
    const key = `${id}:${generation}`;
    if (signal.aborted || connection.isStopping?.() || failures.has(key)) return;
    failures.set(
      key,
      registry.notice({
        key: JSON.stringify([scope?.instanceId, id, generation]),
        tone: "warning",
        message: `${id}：${reason instanceof Error ? reason.message : "插件界面未能载入。"}`,
      }),
    );
  }
  function remove(id: string) {
    publications.delete(id);
    gates.delete(id);
    registry.remove(pluginId(id));
  }
  async function publish(
    row: ExtensionRegistration,
    pack?: { report: NodeModpackReport; entry: GuiModpackEntry },
  ) {
    const requirement = row.manifest.facets.webui;
    assertUiRuntime(requirement);
    if (!requirement) throw new Error("UI 声明缺失。");
    const views = row.manifest.interfaces.filter(
      (view) => view.scope === (scope ? "conversation" : "app"),
    );
    const entries = (row.manifest.entries ?? []).filter(
      (entry) => entry.scope === (scope ? "conversation" : "app"),
    );
    const residents = scope?.independentPage
      ? []
      : (row.manifest.residents ?? []).filter(
          (resident) => resident.scope === (scope ? "conversation" : "app"),
        );
    if (!views.length && !entries.length && !residents.length) return;
    const publication = new AbortController();
    const active = AbortSignal.any([signal, publication.signal]);
    const loading = AbortSignal.any([active, AbortSignal.timeout(30000)]);
    const links: HTMLLinkElement[] = [];
    let bundle: Awaited<ReturnType<typeof materializeExtension>> | undefined;
    const release = () => {
      publication.abort();
      bundle?.dispose();
      for (const link of links) link.remove();
    };
    try {
      const url = (path: string) =>
        client.assetUrl(row.manifest.id, "webui", row.generation, path, scope?.target);
      if (pack)
        bundle = await materializeExtension(connection, pack.report, pack.entry, scope?.target);
      loading.throwIfAborted();
      const [module] = await Promise.all([
        moduleAt(bundle?.entryUrl ?? url(requirement.entry), loading),
        Promise.all(
          (bundle?.styleUrls ?? (requirement.styles ?? []).map(url)).map((styleUrl) =>
            stylesheet(styleUrl, loading, links),
          ),
        ),
      ]);
      active.throwIfAborted();
      const id = pluginId(row.manifest.id);
      const renderExport = (name: string) => {
        const component = module[name];
        if (!component || (typeof component !== "function" && typeof component !== "object"))
          throw new Error(`缺少 React 界面出口：${name}`);
        return (props: UiViewProps<ExtensionServiceBinding>) => {
          if (scope && props.ui.resource?.id !== conversationResource(scope.target).id)
            throw new Error("插件资源与服务绑定不符。");
          return createElement(
            component as ComponentType<UiViewProps<ExtensionServiceBinding>>,
            props,
          );
        };
      };
      const openInterface = async (ui: UiContext, viewId: string) => {
        active.throwIfAborted();
        ui.signal.throwIfAborted();
        const view = views.find((view) => view.id === viewId);
        if (!view) throw new Error("插件入口界面不可用。");
        if (view.slot === "page" || view.slot === "settings") {
          location.hash = viewHref(
            scope
              ? (scope.pageTarget ?? pageTarget)(scope.target, row.manifest.id, view.id)
              : { plugin: id, view: view.id },
          );
        } else
          await ui.open({
            plugin: id,
            view: view.id,
            ...(scope ? { resource: conversationResource(scope.target) } : {}),
          });
      };
      const plugin = defineUiPlugin<ExtensionServiceBinding>({
        api: requirement.api,
        runtime: requirement.runtime,
        id,
        version: row.manifest.version,
        title: row.manifest.title,
        metadata: row.manifest.metadata,
        ...(requirement.api === 2
          ? {
              entries: entries.map((entry) => {
                const handler = entry.export ? module[entry.export] : undefined;
                if (entry.export && typeof handler !== "function")
                  throw new Error(`缺少 UI 动作出口：${entry.export}`);
                return {
                  id: entry.id,
                  title: entry.title,
                  location: entry.location,
                  async run(props: UiViewProps<ExtensionServiceBinding>) {
                    active.throwIfAborted();
                    if (entry.interface) await openInterface(props.ui, entry.interface);
                    else
                      await (handler as (props: UiViewProps<ExtensionServiceBinding>) => unknown)(
                        props,
                      );
                    active.throwIfAborted();
                    props.ui.signal.throwIfAborted();
                  },
                };
              }),
              residents: residents.map((resident) => ({
                id: resident.id,
                title: resident.title,
                render: renderExport(resident.export),
              })),
            }
          : {}),
        views: views.map((view) => {
          const component = module[view.export];
          if (!component || (typeof component !== "function" && typeof component !== "object"))
            throw new Error(`缺少 React 界面出口：${view.export}`);
          // The approved module declares the shared React contract. React also accepts memo/forwardRef objects;
          // invalid render values are contained by the instance error boundary, not treated as an authority check.
          return {
            id: view.id,
            title: view.title,
            placement: view.slot,
            navigation: scope ? false : view.navigation,
            render: (props: UiViewProps<ExtensionServiceBinding>) => {
              if (scope) {
                const reference = props.ui.resource && conversationReference(props.ui.resource);
                if (
                  !reference ||
                  reference.sessionId !== scope.target.sessionId ||
                  reference.conversationId !== scope.target.conversationId
                )
                  throw new Error("插件地址与服务绑定的 Conversation 不符。");
              }
              return createElement(
                component as ComponentType<UiViewProps<ExtensionServiceBinding>>,
                props,
              );
            },
          };
        }),
        commands: row.manifest.commands.flatMap((command) => {
          const view = views.find((view) => view.id === command.interface);
          if (!view) return [];
          return [
            {
              id: command.id,
              title: command.title,
              async run({ ui }: UiViewProps<ExtensionServiceBinding>, text: string) {
                if (text.trim()) throw new Error("此界面命令不接受参数。");
                if (view.slot === "page" || view.slot === "settings") {
                  const target = scope?.pageTarget?.(scope.target, row.manifest.id, view.id);
                  if (target || !scope) {
                    location.hash = viewHref(target ?? { plugin: id, view: view.id });
                    return;
                  }
                }
                await ui.open({
                  plugin: id,
                  view: view.id,
                  ...(scope ? { resource: conversationResource(scope.target) } : {}),
                });
              },
            },
          ];
        }),
      });
      const gate = publicationGate();
      const service = gate.guard(
        bindExtensionService(client, {
          extensionId: row.manifest.id,
          personId: connection.person.id,
          serverId: connection.serverId,
          signal: active,
          ...(scope ? { target: scope.target } : {}),
          backend: () => backend.get(row.manifest.id),
        }),
      );
      const admission = checks?.bind(row.manifest.id, module.modOffers, active);
      const bindings = admission
        ? Object.freeze({
            ...service,
            admission: Object.freeze({
              ...admission,
              refresh: () => (gate.blocked() ? Promise.resolve() : admission.refresh()),
            }),
          })
        : service;
      const materialView = (module.materialSource as { view?: unknown } | undefined)?.view;
      const page = views.find((view) => view.slot === "page" && view.id === materialView);
      const handoff =
        !scope && requirement.api === 2
          ? registryFor(connection).register(
              {
                extension: row.manifest.id,
                generation: row.generation,
                plugin: id,
                title: page?.title ?? row.manifest.title,
                view: page?.id ?? "",
                signal: active,
              },
              module,
            )
          : undefined;
      registry.publish({
        plugin,
        bindings: handoff ? Object.freeze({ ...bindings, handoff }) : bindings,
        generation: row.generation,
        organizationId: extensionUiId(row.manifest.id),
        rediscoverable: scope?.independentPage,
        ...(scope ? { resource: conversationResource(scope.target) } : {}),
        release,
      });
      if (!scope && requirement.api === 2) {
        presentations(connection).register(row.manifest.id, module.answerFigures, active);
      }
      publications.set(row.manifest.id, row.generation);
      // Handoff sources, cross-plugin actions and figure drawers also
      // publish to independent registries. Retire those as one unit.
      if (
        !handoff &&
        !module.selectionActions &&
        !module.answerFigures &&
        !residents.length &&
        views.every((v) => v.slot === "page" || v.slot === "settings" || v.slot === "custom")
      )
        gates.set(row.manifest.id, gate);
    } catch (reason) {
      release();
      throw reason;
    }
  }
  async function synchronize(trigger: Trigger) {
    // Stop old handles on the first failed source. Still consume the sibling's
    // definite removals within this round; a failed list cannot mask a disable.
    async function discover<T>(source: "模组清单" | "插件列表", load: () => Promise<T>) {
      const event = startEvent(
        connection.signal,
        reportScopeOwner,
        source === "模组清单" ? "modpack" : "plugins",
        trigger,
      );
      try {
        const result = await load();
        event.mark(signal.aborted ? "discarded" : "returned");
        return result;
      } catch (error) {
        event.mark(signal.aborted ? "discarded" : "failed", error);
        pauseDiscovery(error, source);
        throw error;
      }
    }
    const [manifest, registrations] = await Promise.allSettled([
      connection.hostBridge && connection.nodeId
        ? discover("模组清单", () => readModpack(connection))
        : Promise.resolve(undefined),
      discover("插件列表", () => client.list(scope?.target, { signal })),
    ]);
    signal.throwIfAborted();
    if (manifest.status === "rejected" || registrations.status === "rejected") {
      for (const [id, generation] of [...publications]) {
        const excluded =
          registrations.status === "fulfilled" &&
          !registrations.value.some(
            (r) =>
              r.facet === "webui" &&
              r.manifest.id === id &&
              r.generation === generation &&
              r.phase === "ready",
          );
        const pack = manifest.status === "fulfilled" ? manifest.value : undefined;
        const withdrawn =
          pack &&
          (!pack.manifest.extensions.some((e) => e.id === id && e.generation === generation) ||
            !pack.negotiation.extensions.some((e) => e.id === id && e.verdict === "compatible"));
        if (excluded || withdrawn) remove(id);
      }
      throw manifest.status === "rejected"
        ? manifest.reason
        : registrations.status === "rejected"
          ? registrations.reason
          : Error();
    }
    clearDiscovery();
    const pack = manifest.value,
      rows = registrations.value;
    const compatible = new Map<string, GuiModpackEntry>();
    if (pack) {
      for (const error of pack.errors)
        report(error.id, pack.manifest.bootId, new Error(error.message));
      for (const [index, item] of pack.negotiation.extensions.entries()) {
        const entry = pack.manifest.extensions[index]!;
        if (item.verdict === "compatible") compatible.set(item.id, entry);
        if (item.verdict === "degraded-ui-unsupported") {
          const reason = new Error(`${item.reason.code}: ${item.reason.required}`);
          report(item.id, entry.generation, reason);
          pack.errors.push({ id: item.id, message: reason.message });
        }
      }
      if (!signal.aborted) {
        reports.update(reportScope, pack);
      }
    }
    checks?.invalidate();
    backend = new Map(
      rows.filter((row) => row.facet === "backend").map((row) => [row.manifest.id, row]),
    );
    const webui = new Map(
      rows
        .filter(
          (row) =>
            row.facet === "webui" &&
            (!pack || compatible.get(row.manifest.id)?.generation === row.generation),
        )
        .map((row) => [row.manifest.id, row]),
    );
    for (const [id, generation] of [...publications]) {
      const current = webui.get(id);
      if (!current || current.phase !== "ready" || current.generation !== generation) {
        try {
          remove(id);
        } catch (reason) {
          report(id, generation, reason);
        }
      }
    }
    const toPublish = [...webui.values()].filter(
      (row) => row.phase === "ready" && publications.get(row.manifest.id) !== row.generation,
    );
    if (toPublish.length && !signal.aborted) {
      await Promise.all(
        toPublish.map(async (row) => {
          if (signal.aborted) return;
          try {
            await publish(
              row,
              pack ? { report: pack, entry: compatible.get(row.manifest.id)! } : undefined,
            );
          } catch (reason) {
            report(row.manifest.id, row.generation, reason);
            pack?.errors.push({
              id: row.manifest.id,
              message: reason instanceof Error ? reason.message : "插件加载失败",
            });
          }
        }),
      );
    }
    await checks?.refresh();
    signal.throwIfAborted();
    for (const [id, gate] of gates)
      if (gate.blocked()) {
        gate.resume();
        registry.pause(pluginId(id), false);
        startEvent(connection.signal, reportScopeOwner, "plugins", trigger).mark("resumed");
      }
    if (pack && !signal.aborted) {
      pack.loadedIds = [...publications.keys()];
      reports.update(reportScope, pack);
    }
  }
  function refresh(includeChildren = true, trigger: Trigger = "other") {
    if (signal.aborted) return Promise.resolve();
    // A control may have completed after the active discovery request began.
    // Each caller waits for its own read; older results cannot satisfy that synchronization.
    const current = (refreshing ?? Promise.resolve())
      .catch(() => {
        /* A failed earlier read does not prevent a new authorized attempt. */
      })
      .then(async () => {
        if (!signal.aborted) {
          try {
            await synchronize(trigger);
          } finally {
            scope?.changed?.();
          }
          // Automatic polling is owned by each scope. Only explicit synchronization
          // (e.g. a change of publication) must also wait for its children.
          if (includeChildren) await Promise.all([...children].map((child) => child.refresh()));
        }
      })
      .finally(() => {
        if (refreshing === current) refreshing = null;
      });
    refreshing = current;
    return current;
  }
  const update = (event?: Event) => {
    if (!refreshing && document.visibilityState === "visible" && !connection.isStopping?.())
      void refresh(false, event ? "focus" : "timer").catch(() => {
        /* This scope owns the notice for the failing stage. */
      });
  };
  const timer = window.setInterval(update, 10000);
  window.addEventListener("focus", update);
  function pageTarget(target: AgentRef, extension: string, view: string): ViewTarget {
    // An addressable page owns an independently resolved scope. Closing the conversation tab leaves the page alive.
    const resource = conversationResource(target);
    const owner =
      [...restored].find(([, r]) => r.resource === resource.id)?.[0] ?? crypto.randomUUID();
    return { plugin: `conversation:${owner}:${extension}`, view, resource };
  }
  const api: PakkaExtensions = {
    checks,
    refresh,
    pageTarget,
    async runEntry(target, extension, entry, callerSignal) {
      const destination = pageTarget(target, extension, "__entry");
      const owner = destination.plugin.split(":")[1]!;
      try {
        await api.prepare(destination);
        callerSignal.throwIfAborted();
        signal.throwIfAborted();
        const action = registry
          .getSnapshot()
          .entries.find((item) => item.plugin === destination.plugin && item.id === entry);
        if (!action) throw new Error("插件入口当前不可用。");
        await action.run();
      } finally {
        if (
          !registry
            .getSnapshot()
            .instances.some((item) => item.plugin.startsWith(`conversation:${owner}:`))
        )
          restored.get(owner)?.release();
      }
    },
    async prepare(destination) {
      if (registry.hasView(destination) || scope) return;
      const match = /^conversation:([a-f0-9-]{36}):([a-zA-Z0-9][a-zA-Z0-9._-]*)$/.exec(
        destination.plugin,
      );
      if (!match || !destination.resource) return;
      const reference = conversationReference(destination.resource);
      const resource = JSON.stringify([reference.sessionId, reference.conversationId]);
      const previous = restored.get(match[1]!);
      if (previous) {
        if (previous.resource !== resource) throw new Error("插件地址的 Conversation 身份不符。");
        await previous.loading;
        return;
      }
      let release = () => {};
      const loading = (async () => {
        const { resolution } = await connection.services.request(
          { op: "resource.resolve", reference },
          { signal },
        );
        signal.throwIfAborted();
        if (resolution.status !== "loaded") throw new Error("原 Conversation 当前不可用于此插件。");
        const owner = match[1]!;
        const child = attachPakkaExtensions(
          connection,
          registry,
          {
            target: resolution.target,
            signal,
            instanceId: owner,
            independentPage: true,
            pageTarget,
          },
          reports,
        );
        let unsubscribe = () => {};
        const owned: PakkaExtensions = {
          ...child,
          dispose() {
            unsubscribe();
            restored.delete(owner);
            children.delete(owned);
            child.dispose();
          },
        };
        release = () => owned.dispose();
        const prefix = `conversation:${owner}:`;
        unsubscribe = registry.onClose((view) => {
          if (
            view.plugin.startsWith(prefix) &&
            !registry.getSnapshot().instances.some((item) => item.plugin.startsWith(prefix))
          )
            owned.dispose();
        });
        children.add(owned);
        try {
          await owned.refresh();
        } catch (reason) {
          owned.dispose();
          throw reason;
        }
      })();
      restored.set(match[1]!, { resource, loading, release: () => release() });
      try {
        await loading;
      } catch (reason) {
        restored.delete(match[1]!);
        throw reason;
      }
    },
    forConversation(input) {
      const child = attachPakkaExtensions(
        connection,
        registry,
        {
          ...input,
          pageTarget,
        },
        reports,
      );
      const owned = {
        ...child,
        dispose() {
          children.delete(owned);
          child.dispose();
        },
      };
      children.add(owned);
      return owned;
    },
    entries() {
      return registry
        .getSnapshot()
        .entries.filter((entry) =>
          [...publications.keys()].some((id) => entry.plugin === pluginId(id)),
        );
    },
    dispose() {
      lifetime.abort();
      clearDiscovery();
      reports.release(reportScope);
      for (const event of failures.values()) registry.dismiss(event);
      failures.clear();
      window.clearInterval(timer);
      window.removeEventListener("focus", update);
      const errors: unknown[] = [];
      for (const child of [...children]) {
        try {
          child.dispose();
        } catch (error) {
          errors.push(error);
        }
      }
      for (const id of [...publications.keys()])
        try {
          remove(id);
        } catch (reason) {
          errors.push(reason);
        }
      if (errors.length) throw new AggregateError(errors, "插件界面清理未确认。");
    },
  };
  return api;
}

/** Exact slash aliases only; inactive/ambiguous/unsupported commands never fall through to a model message. */
export async function dispatchExtensionCommand(
  connection: PakkaConnection,
  ui: UiContext,
  text: string,
  target: AgentRef,
  execute: (
    call: Omit<ExtensionCall, "requestId">,
    title: string,
    effect: ExtensionAction["effect"],
  ) => Promise<void>,
): Promise<boolean> {
  const match = /^\/((?:[a-z][a-z0-9-]{0,63}:)?[a-z][a-z0-9-]{0,63})(?:\s+([\s\S]*))?$/.exec(text);
  // Paths and other literal slash text do not depend on command discovery.
  if (!match) return false;
  const rows = await connection.extensions.list(target, {
    signal: requestSignal(ui.signal, connection),
  });
  ui.signal.throwIfAborted();
  connection.signal.throwIfAborted();
  const matches = rows.flatMap((row) =>
    row.manifest.commands
      .filter(
        (command) =>
          match[1] === command.slash || match[1] === `${row.manifest.id}:${command.slash}`,
      )
      .map((command) => ({ row, command })),
  );
  if (!matches.length) return false;
  if (matches.length !== 1) throw new Error("命令存在多个来源，请使用 /扩展ID:命令 的完整名称。");
  const { row, command } = matches[0]!;
  if (row.phase !== "ready") throw new Error("此命令所属 facet 尚未启用。");
  if (command.action) {
    const action = row.manifest.actions.find((action) => action.id === command.action);
    if (row.facet !== "backend" || !action) throw new Error("命令的 Backend action 声明不可用。");
    let input: ReturnType<typeof decodeValue>;
    try {
      input = decodeValue(action.input, JSON.parse(match[2]?.trim() || "{}"));
    } catch {
      throw new Error("命令参数须是符合其声明的 JSON；原稿已保留。");
    }
    await execute(
      {
        extension: row.manifest.id,
        generation: row.generation,
        action: action.id,
        input,
        ...(action.scope === "conversation" ? { target } : {}),
      },
      command.title,
      action.effect,
    );
    return true;
  }
  if (!command.interface) throw new Error("命令入口声明不可用。");
  assertUiRuntime(row.manifest.facets.webui);
  const view = row.manifest.interfaces.find((view) => view.id === command.interface);
  if (!view) throw new Error("命令界面声明不可用。");
  await ui.dispatch(
    {
      plugin:
        view.scope === "conversation"
          ? `conversation:${ui.instanceId}:${row.manifest.id}`
          : extensionUiId(row.manifest.id),
      command: command.id,
    },
    match[2] ?? "",
  );
  return true;
}
