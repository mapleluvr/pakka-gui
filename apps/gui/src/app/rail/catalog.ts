import type { PocketClientResult } from "@pakka/client/pocket";
import type { PocketPersonalNavigation, PocketManagedSession } from "@pakka/protocol/pocket";
import type { ViewTarget } from "@pakka/webui-sdk";
import type { OpenView, RegistrySnapshot } from "../../host/registry.js";
import { viewHref } from "../../host/links.js";
import { conversationResource, conversationReference } from "../../integrations/pakka/resources.js";
export type ConversationRow = NonNullable<
  Extract<PocketClientResult, { kind: "list" }>["navigation"]
>[number];
export type Zone = "library" | "opened" | "bench" | "settings";
export const labels: Record<Zone, string> = {
  library: "已加载对话",
  opened: "已打开页面",
  bench: "工作台",
  settings: "设置",
};
export type Mode = "work" | "folder" | "session";
export type Entry = {
  run?: () => Promise<void>;
  key: string;
  address: string;
  organizationKey?: string;
  title: string;
  hint?: string;
  icon: "chat" | "file" | "settings";
  session?: string;
  folder?: string;
  row?: ConversationRow;
  instance?: OpenView;
  source?: string;
  plugin: string;
};
export type Directory = {
  rows: readonly ConversationRow[];
  personal?: PocketPersonalNavigation;
  sessions: readonly PocketManagedSession[];
};
export type Group = { key: string; title: string; entries: Entry[] };
export type WorkGroups = { names: string[]; assignments: [string, string][] };
export const defaults = (): WorkGroups => ({
  names: ["正在跟进", "稍后继续"],
  assignments: [],
});
export function loadWork(key: string): WorkGroups {
  try {
    const data = JSON.parse(localStorage.getItem(key) ?? "null");
    if (
      data &&
      Array.isArray(data.names) &&
      data.names.length <= 64 &&
      data.names.every((n: unknown) => typeof n === "string" && !!n.trim() && n.length <= 64) &&
      Array.isArray(data.assignments) &&
      data.assignments.length <= 512 &&
      data.assignments.every(
        (v: unknown) =>
          Array.isArray(v) &&
          v.length === 2 &&
          typeof v[0] === "string" &&
          data.names.includes(v[1]),
      )
    )
      return { names: data.names, assignments: data.assignments };
  } catch {
    /* Optional device preference; invalid or unavailable storage uses defaults. */
  }
  return defaults();
}
export const workspaceTarget = { plugin: "conversations", view: "workspace" };
export function isOpenedWorkView(
  view: Pick<OpenView, "placement" | "plugin" | "view" | "ui">,
  navigation: RegistrySnapshot["navigation"],
): boolean {
  return (
    view.placement === "page" &&
    (!!view.ui.resource ||
      !navigation.some((item) => item.plugin === view.plugin && item.view === view.view))
  );
}
export function catalog(state: RegistrySnapshot, d: Directory) {
  const byId = new Map(d.rows.map((row) => [conversationResource(row.ref).id, row]));
  const scope = (target: ViewTarget) => {
    const r = target.resource;
    if (r?.source !== "pakka") return {};
    if (r.type === "session") return { session: r.id };
    if (r.type !== "conversation") return {};
    try {
      const ref = conversationReference(r),
        row = byId.get(r.id);
      return {
        row,
        session: ref.sessionId,
        folder: row?.resourceId ? d.personal?.assignments[row.resourceId] : undefined,
      };
    } catch {
      return {};
    }
  };
  const library: Entry[] = d.rows
    .filter((r) => !r.archived)
    .map((row) => {
      const target = {
          plugin: "conversations",
          view: "history",
          resource: conversationResource(row.ref),
        },
        address = viewHref(target);
      return {
        key: address,
        address,
        title: row.name,
        plugin: target.plugin,
        icon: "chat",
        ...scope(target),
      };
    });
  const opened: Entry[] = state.instances
    .filter((v) => isOpenedWorkView(v, state.navigation))
    .map((v) => {
      const target = {
          plugin: v.plugin,
          view: v.view,
          resource: v.ui.resource,
        },
        owner = scope(target),
        history = v.plugin === "conversations" && v.view === "history";
      let title = v.title;
      if (history) title = owner.row?.name ?? v.title;
      else if (owner.row) title = `${v.publishedTitle} · ${owner.row.name}`;
      let icon: Entry["icon"] = "file";
      if (history) icon = "chat";
      else if (v.placement === "settings") icon = "settings";
      return {
        key: v.id,
        address: viewHref(target),
        organizationKey: viewHref({ ...target, plugin: v.organizationId }),
        title,
        icon,
        instance: v,
        plugin: v.plugin,
        ...owner,
      };
    });
  function contributions(placement: "settings" | "page"): Entry[] {
    return state.navigation
      .filter((v) => v.placement === placement)
      .map((v) => ({
        key: viewHref(v),
        address: viewHref(v),
        title: v.title,
        icon: placement === "settings" ? "settings" : "file",
        source: v.sourceTitle,
        plugin: v.plugin,
      }));
  }
  return {
    opened,
    library,
    bench: [
      ...contributions("page"),
      ...state.entries
        .filter((entry) => entry.location === "workbench")
        .map((entry) => ({
          key: JSON.stringify([entry.plugin, entry.id]),
          address: "",
          title: entry.title,
          icon: "file" as const,
          source: entry.sourceTitle,
          plugin: entry.plugin,
          run: entry.run,
        })),
    ],
    settings: contributions("settings"),
  };
}
export function organize(
  zone: Zone,
  rows: Entry[],
  mode: Mode,
  d: Directory,
  work: WorkGroups,
): Group[] {
  const groups = new Map<string, Group>();
  function add(k: string, t: string, e?: Entry) {
    let g = groups.get(k);
    if (!g) {
      g = { key: k, title: t, entries: [] };
      groups.set(k, g);
    }
    if (e) g.entries.push(e);
  }
  if (zone === "opened" && mode === "work")
    for (const name of work.names) add(`work:${name}`, name);
  const assigned = new Map(work.assignments),
    folders = new Map(d.personal?.folders.map((x) => [x.id, x.name])),
    sessions = new Map(d.sessions.map((x) => [x.id, x.name]));
  for (const e of rows) {
    if (zone === "bench") add(e.plugin, e.source ?? e.plugin, e);
    else if (zone === "settings") {
      const client = e.plugin === "appearance-settings";
      add(client ? "client" : "host", client ? "本客户端" : "当前主机", e);
    } else if (mode === "work") {
      const group = assigned.get(e.organizationKey ?? e.address);
      if (group && work.names.includes(group)) add(`work:${group}`, group, e);
      else if (e.session) add("other", "其他对话", e);
      else add("tools", "工作页", e);
    } else if (!e.session) add("tools", "工作页", e);
    else if (mode === "session")
      add(`session:${e.session}`, sessions.get(e.session) ?? e.session, e);
    else if (e.folder && folders.has(e.folder))
      add(`folder:${e.folder}`, folders.get(e.folder)!, e);
    else add("none", "未分类", e);
  }
  return [...groups.values()]
    .filter((g) => g.entries.length)
    .sort((a, b) =>
      zone === "settings" ? Number(b.key === "client") - Number(a.key === "client") : 0,
    );
}
