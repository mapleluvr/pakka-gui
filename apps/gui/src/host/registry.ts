import { createElement, type ReactNode } from "react";
import {
  defineUiPlugin,
  type ResourceReference,
  type ResourceResolution,
  type SurfacePlacement,
  type UiLocation,
  type UiEntry,
  type UiContext,
  type UiNotice,
  type UiPlugin,
  type UiValue,
  type ViewTarget,
} from "@pakka/webui-sdk";
import { createUiFacet } from "./facet.js";
import type { UiPorts } from "./lifetime.js";

export interface NavigationItem {
  readonly plugin: string;
  readonly view: string;
  readonly title: string;
  readonly placement: SurfacePlacement;
  readonly sourceTitle: string;
}
export interface EntryItem {
  readonly plugin: string;
  readonly id: string;
  readonly title: string;
  readonly sourceTitle: string;
  readonly location: UiEntry["location"];
  run(): Promise<void>;
}
export interface OpenView extends NavigationItem {
  readonly publishedTitle: string;
  readonly paused?: boolean;
  readonly organizationId: string;
  readonly id: string;
  readonly ui: UiContext;
  readonly render: () => ReactNode;
}
interface Publication {
  readonly rediscoverable: boolean;
  readonly organizationId: string;
  readonly title: string;
  readonly generation: string;
  readonly facet: ReturnType<typeof createUiFacet>;
  readonly entries: readonly EntryItem[];
  readonly navigation: readonly NavigationItem[];
  readonly views: ReadonlyMap<
    string,
    {
      readonly title: string;
      readonly placement: SurfacePlacement;
      render(ui: UiContext, input?: UiValue): ReactNode;
    }
  >;
  readonly commands: ReadonlyMap<
    string,
    (ui: UiContext, text: string) => void | Promise<void>
  >;
  readonly release?: () => void;
}
export interface VisibleNotice extends UiNotice {
  readonly id: string;
  readonly event: string;
  readonly count: number;
  readonly owners: readonly string[];
}
export interface RegistrySnapshot {
  readonly entries: readonly EntryItem[];
  readonly navigation: readonly NavigationItem[];
  readonly instances: readonly OpenView[];
  readonly notices: readonly VisibleNotice[];
  readonly announcement?: VisibleNotice;
}

/** UI-only publication registry. Service discovery, authority and URLs are injected by the caller. */
export function createUiRegistry(options: {
  resolve(
    reference: ResourceReference,
    signal: AbortSignal,
  ): Promise<ResourceResolution>;
  title?(target: ViewTarget, fallback: string): string;
}) {
  const publications = new Map<string, Publication>();
  const paused = new Set<string>();
  const available = (id: string) => (paused.has(id) ? undefined : publications.get(id));
  const visiblePublications = () => [...publications.keys()].flatMap((id) => available(id) ?? []);
  const instances = new Map<
    string,
    { view: OpenView; target: ViewTarget; dispose(): void }
  >();
  const invocations = new Map<
    string,
    ReturnType<ReturnType<typeof createUiFacet>["create"]> & {
      owners: readonly string[];
    }
  >();
  const cleanupFailures = new Map<string, unknown>();
  const listeners = new Set<() => void>();
  const closeListeners = new Set<(view: OpenView) => void>();
  let latestNoticeEvent: string | undefined;
  let capacity = 3;
  let notices: RegistrySnapshot["notices"] = [];
  let location: UiLocation | null = null;
  const locationListeners = new Set<() => void>();
  let snapshot: RegistrySnapshot = {
    entries: [],
    navigation: [],
    instances: [],
    notices,
  };
  function changed(publicationChanged = false) {
    snapshot = Object.freeze({
      entries: publicationChanged
        ? Object.freeze(visiblePublications().flatMap((value) => value.entries))
        : snapshot.entries,
      navigation: publicationChanged
        ? Object.freeze(visiblePublications().flatMap((value) => value.navigation))
        : snapshot.navigation,
      instances: Object.freeze([...instances.values()].map((value) => value.view)),
      notices,
      announcement: notices.at(-1)?.event === latestNoticeEvent ? notices.at(-1) : undefined,
    });
    for (const listener of listeners) listener();
  }
  function notice(value: UiNotice, owners: readonly string[] = []) {
    const previous = notices.find(
      (item) =>
        item.owners.at(-1) === owners.at(-1) &&
        item.tone === value.tone &&
        item.message === value.message &&
        item.key === value.key,
    );
    const event = crypto.randomUUID();
    latestNoticeEvent = event;
    const entry = Object.freeze({
      ...value,
      owners,
      event,
      id: previous?.id ?? event,
      count: (previous?.count ?? 0) + 1,
    });
    notices = Object.freeze(
      [...notices.filter((item) => item !== previous), entry].slice(-capacity),
    );
    changed();
    // Cleanup handles identify a publication event, not the reusable visual row.
    return event;
  }
  function ownerPath(owner: string): readonly string[] {
    const path = invocations.get(owner)?.owners;
    if (path) return path;
    const view = instances.get(owner)?.view;
    if (!view) throw new Error("UI instance is no longer available");
    return [`plugin:${view.plugin}`, owner];
  }
  function removeOwned(owner: string) {
    notices = notices.filter((item) => !item.owners.includes(owner));
  }
  function active(owner: string, signal: AbortSignal) {
    if (
      signal.aborted ||
      instances.get(owner)?.view.paused ||
      (!instances.has(owner) && !invocations.has(owner))
    )
      throw new Error("UI instance is no longer available");
  }
  function close(id: string) {
    const closed = instances.get(id)?.view;
    const instance = instances.get(id) ?? invocations.get(id);
    if (!instance) return;
    try {
      instance.dispose();
    } catch {
      notice({
        key: id,
        tone: "error",
        message: "界面已关闭，但部分清理未能确认。",
      });
    } finally {
      removeOwned(id);
      instances.delete(id);
      invocations.delete(id);
      changed();
      if (closed)
        for (const listener of closeListeners) {
          try {
            listener(closed);
          } catch {
            notice({
              key: id,
              tone: "error",
              message: "界面关闭后的清理未能确认。",
            });
          }
        }
    }
  }
  function open(
    target: ViewTarget,
    placement?: SurfacePlacement,
    before?: string,
  ): string {
    const publication = available(target.plugin);
    const view = publication?.views.get(target.view);
    if (!publication || !view)
      throw new Error("UI contribution is unavailable");
    const title = options.title?.(target, view.title) ?? view.title;
    const id = crypto.randomUUID();
    const instance = publication.facet.create({
      instanceId: id,
      resource: target.resource,
    });
    const opened: OpenView = Object.freeze({
      id,
      plugin: target.plugin,
      view: target.view,
      sourceTitle: publication.title,
      organizationId: publication.organizationId,
      publishedTitle: view.title,
      title,
      placement: placement ?? view.placement,
      ui: instance.context,
      render: () => view.render(instance.context, target.input),
    });
    instances.set(id, { view: opened, target, dispose: instance.dispose });
    if (before && instances.has(before)) {
      const entries = [...instances];
      for (const [key, value] of entries.slice(
        entries.findIndex(([key]) => key === before),
      )) {
        if (key === id) continue;
        instances.delete(key);
        instances.set(key, value);
      }
    }
    changed();
    return id;
  }
  function setTitle(id: string, title: string) {
    const instance = instances.get(id);
    const label = title.trim().slice(0, 256);
    if (!instance || !label || instance.view.title === label) return;
    instance.view = Object.freeze({ ...instance.view, title: label });
    changed();
  }
  const ports: UiPorts = {
    getLocation: () => location,
    subscribeLocation(listener) {
      locationListeners.add(listener);
      return () => {
        locationListeners.delete(listener);
      };
    },
    notice: (value, owner) => notice(value, ownerPath(owner)),
    close,
    open: async (target, placement, owner, signal) => {
      active(owner, signal);
      return open(target, placement);
    },
    navigate: async (reference, owner, signal) => {
      active(owner, signal);
      const result = await options.resolve(reference, signal);
      active(owner, signal);
      if (
        (result.status === "ready" || result.status === "unloaded") &&
        result.view
      )
        open(result.view);
      return result;
    },
    dispatch: async (target, text, owner, signal) => {
      active(owner, signal);
      const publication = available(target.plugin),
        command = publication?.commands.get(target.command);
      if (!publication || !command)
        throw new Error("UI command is unavailable");
      const id = crypto.randomUUID();
      const instance = publication.facet.create({ instanceId: id });
      invocations.set(id, {
        ...instance,
        owners: [...ownerPath(owner), `plugin:${target.plugin}`, id],
      });
      const abort = () => close(id);
      signal.addEventListener("abort", abort, { once: true });
      instance.context.onDispose(() =>
        signal.removeEventListener("abort", abort),
      );
      try {
        await command(instance.context, text);
        active(owner, signal);
      } catch (error) {
        removeOwned(id);
        changed();
        throw error;
      } finally {
        invocations.delete(id);
        instance.dispose();
      }
    },
  };
  function remove(id: string) {
    if (cleanupFailures.has(id)) throw cleanupFailures.get(id);
    const publication = publications.get(id);
    if (!publication) return;
    paused.delete(id);
    const failures: unknown[] = [];
    try {
      publication.facet.dispose();
    } catch (error) {
      failures.push(error);
    }
    try {
      publication.release?.();
    } catch (error) {
      failures.push(error);
    }
    removeOwned(`plugin:${id}`);
    publications.delete(id);
    for (const [key, instance] of instances)
      if (instance.view.plugin === id) instances.delete(key);
    for (const [key, instance] of invocations)
      if (instance.context.pluginId === id) invocations.delete(key);
    changed(true);
    if (failures.length) {
      const failure = new AggregateError(
        failures,
        "UI publication cleanup is unconfirmed",
      );
      cleanupFailures.set(id, failure);
      notice({
        key: id,
        tone: "error",
        message: "插件已停止接纳界面，清理结果尚未确认。",
      });
      throw failure;
    }
  }
  return Object.freeze({
    getSnapshot: () => snapshot,
    setLocation(id: string | null) {
      const view = id ? instances.get(id)?.view : undefined;
      const next = view
        ? Object.freeze({
            instanceId: view.id,
            plugin: view.plugin,
            view: view.view,
            title: view.title,
            resource: view.ui.resource,
          })
        : null;
      if (JSON.stringify(location) === JSON.stringify(next)) return;
      location = next;
      for (const listener of locationListeners) listener();
    },
    hasView: (target: ViewTarget) => available(target.plugin)?.views.has(target.view) ?? false,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    /** Explicit instance close; publication replacement has its own lifetime. */
    onClose(listener: (view: OpenView) => void) {
      closeListeners.add(listener);
      return () => {
        closeListeners.delete(listener);
      };
    },
    publish<Bindings>(input: {
      plugin: UiPlugin<Bindings>;
      generation: string;
      organizationId?: string;
      rediscoverable?: boolean;
      resource?: ResourceReference;
      bindings: Bindings;
      release?: () => void;
    }) {
      const plugin = defineUiPlugin(input.plugin);
      if (cleanupFailures.has(plugin.id)) throw cleanupFailures.get(plugin.id);
      if (publications.get(plugin.id)?.generation === input.generation) return;
      remove(plugin.id);
      const residentViews = (plugin.residents ?? []).map((resident) => ({
        ...resident,
        id: `resident:${resident.id}`,
        placement: "custom" as const,
      }));
      if (residentViews.some((resident) => plugin.views.some((view) => view.id === resident.id)))
        throw new Error("Resident and view identities collide");
      const views: Publication["views"] = new Map(
        [...plugin.views, ...residentViews].map((view) => [
          view.id,
          {
            title: view.title,
            placement: view.placement,
            render: (ui: UiContext, value?: UiValue) =>
              createElement(view.render, {
                ui,
                input: value,
                bindings: input.bindings,
              }),
          },
        ]),
      );
      const commands: Publication["commands"] = new Map(
        (plugin.commands ?? []).map((command) => [
          command.id,
          (ui: UiContext, text: string) => command.run({ ui, bindings: input.bindings }, text),
        ]),
      );
      const facet = createUiFacet(
        { pluginId: plugin.id, generation: input.generation },
        {
          ...ports,
          getLocation: () => (paused.has(plugin.id) ? null : location),
          subscribeLocation: (listener) =>
            ports.subscribeLocation!(() => {
              if (!paused.has(plugin.id)) listener();
            }),
          notice: (value, owner) => {
            if (!paused.has(plugin.id)) ports.notice(value, owner);
          },
          close: (owner) => {
            if (!paused.has(plugin.id)) close(owner);
          },
        },
      );
      const entries: EntryItem[] = (plugin.entries ?? []).map((entry) =>
        Object.freeze({
          plugin: plugin.id,
          id: entry.id,
          title: entry.title,
          sourceTitle: plugin.title,
          location: entry.location,
          async run() {
            if (available(plugin.id)?.facet !== facet)
              throw new Error("UI entry is no longer available");
            const id = crypto.randomUUID();
            const instance = facet.create({
              instanceId: id,
              resource: input.resource,
            });
            invocations.set(id, {
              ...instance,
              owners: [`plugin:${plugin.id}`, id],
            });
            try {
              await entry.run({
                ui: instance.context,
                bindings: input.bindings,
              });
              instance.context.signal.throwIfAborted();
            } catch (error) {
              removeOwned(id);
              changed();
              throw error;
            } finally {
              invocations.delete(id);
              instance.dispose();
            }
          },
        }),
      );
      publications.set(plugin.id, {
        title: plugin.title,
        organizationId: input.organizationId ?? plugin.id,
        rediscoverable: input.rediscoverable === true,
        generation: input.generation,
        facet,
        entries,
        navigation: plugin.views
          .filter((view) => plugin.api === 1 && view.navigation)
          .map((view) => ({
            plugin: plugin.id,
            sourceTitle: plugin.title,
            view: view.id,
            title: view.title,
            placement: view.placement,
          })),
        views,
        commands,
        release: input.release,
      });
      for (const resident of residentViews)
        open({
          plugin: plugin.id,
          view: resident.id,
          resource: input.resource,
        });
      changed(true);
    },
    remove,
    open,
    // Pausing is reversible only on this exact publication. Never reuse a
    // closed invocation or an entry from a superseded facet.
    pause(id: string, value: boolean) {
      if (!publications.has(id) || paused.has(id) === value) return;
      if (value) paused.add(id);
      else paused.delete(id);
      for (const instance of instances.values())
        if (instance.view.plugin === id)
          instance.view = Object.freeze({ ...instance.view, paused: value });
      if (value)
        for (const [key, item] of invocations) if (item.context.pluginId === id) close(key);
      changed(true);
    },
    /** Undo recreates a UI instance. Released addressable scopes require fresh discovery of the same generation. */
    reopenTicket(id: string) {
      const instance = instances.get(id);
      if (!instance || instance.view.paused) return null;
      const {
          target,
          view: { placement },
        } = instance,
        publication = publications.get(target.plugin);
      const keys = [...instances.keys()],
        next = keys[keys.indexOf(id) + 1];
      const available = () =>
        !!publication &&
        !paused.has(target.plugin) &&
        publications.get(target.plugin) === publication;
      return {
        id,
        target,
        available,
        rediscoverable: !!publication?.rediscoverable,
        restore: () => {
          const current = publications.get(target.plugin);
          if (
            !available() &&
            !(
              publication?.rediscoverable &&
              current?.rediscoverable &&
              current.generation === publication.generation
            )
          )
            return null;
          return open(target, placement, next);
        },
      };
    },
    close,
    setTitle,
    notice,
    setNoticeCapacity(value: 1 | 3) {
      capacity = value;
      if (notices.length <= capacity) return;
      notices = notices.slice(-capacity);
      changed();
    },
    clearNotices() {
      if (!notices.length) return;
      notices = [];
      changed();
    },
    dismiss(event: string) {
      if (!notices.some((item) => item.event === event)) return;
      notices = notices.filter((item) => item.event !== event);
      changed();
    },
    dispose() {
      const failures: unknown[] = [...cleanupFailures.values()];
      for (const id of [...publications.keys()])
        try {
          remove(id);
        } catch (error) {
          failures.push(error);
        }
      notices = [];
      changed();
      if (failures.length) throw new AggregateError(failures, "UI registry cleanup is unconfirmed");
    },
  });
}
export type UiRegistry = ReturnType<typeof createUiRegistry>;
