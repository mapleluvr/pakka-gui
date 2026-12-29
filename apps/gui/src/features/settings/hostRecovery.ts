import type { ViewTarget } from "@pakka/webui-sdk";
import type { PakkaConnection } from "../../integrations/pakka/connection.js";
import { parseViewHref, viewHref } from "../../host/links.js";

type Identity = Pick<PakkaConnection, "nodeId" | "origin" | "person" | "sessionId">;
type Storage = Pick<globalThis.Storage, "getItem" | "setItem">;
export interface HostRecovery {
  feature: string;
  label: string;
  returnTo: ViewTarget;
}
const changes = new EventTarget();
export function subscribeHostRecovery(connection: Identity, listener: () => void) {
  const identity = key(connection);
  changes.addEventListener(identity, listener);
  return () => changes.removeEventListener(identity, listener);
}
function key(connection: Identity) {
  return JSON.stringify([
    "pakka-host-recovery",
    connection.nodeId ?? connection.origin,
    connection.person.id,
    connection.sessionId,
  ]);
}
function decode(value: unknown): HostRecovery {
  if (!value || typeof value !== "object") throw Error("原任务上下文无法读取。");
  const task = value as HostRecovery;
  if (
    typeof task.feature !== "string" ||
    !/^[a-z][a-z0-9-]{0,95}$/.test(task.feature) ||
    typeof task.label !== "string" ||
    !task.label ||
    task.label.length > 160 ||
    !task.returnTo
  )
    throw Error("原任务上下文无法读取。");
  const target = parseViewHref(viewHref(task.returnTo));
  if (!target) throw Error("原任务上下文无法读取。");
  return { feature: task.feature, label: task.label, returnTo: target };
}
export function saveHostRecovery(
  connection: Identity,
  task: HostRecovery,
  storage: Storage = localStorage,
) {
  storage.setItem(key(connection), JSON.stringify(decode(task)));
  changes.dispatchEvent(new Event(key(connection)));
}
export function readHostRecovery(
  connection: Identity,
  storage: Storage = localStorage,
): HostRecovery | null {
  const raw = storage.getItem(key(connection));
  return raw ? decode(JSON.parse(raw)) : null;
}
export function clearHostRecovery(connection: Identity, storage: Storage = localStorage) {
  storage.setItem(key(connection), "");
  changes.dispatchEvent(new Event(key(connection)));
}
