import type { PakkaConnection } from "./connection.js";

// Device-local records can outlive a login. Scope them to the attested
// host, keeping both the local device and rotating login out of request IDs.
export function storageHost(c: PakkaConnection) {
  return c.nodeId
    ? ["paired", c.nodeId, c.fingerprint]
    : ["cookie", c.origin, c.hostId, c.fingerprint];
}

// Never use serverId (one HTTP process) alone, a display name or a URL
// alone as the identity of an open workspace.
export function workspaceOwner(c: PakkaConnection) {
  return JSON.stringify([
    c.nodeId ? storageHost(c) : [...storageHost(c), c.sessionId],
    c.person.id,
  ]);
}

// WorkspaceStore uses this value as an opaque local node key. Native
// shares must address exactly the same verified workspace as the composer.
export function pairedDraftNode(nodeId: string, fingerprint?: string) {
  return fingerprint ? JSON.stringify([nodeId, fingerprint]) : nodeId;
}

// No credentials, plugin clients, subscriptions or references to the old
// transport survive in this projection. All online entry points fail closed.
const disconnected = () => Promise.reject(new DOMException("尚未连接", "AbortError"));
export function detachedWorkspace(c: PakkaConnection): PakkaConnection {
  const {
    nodeId,
    origin,
    person,
    hostId,
    sessionId,
    serverId,
    identity,
    fingerprint,
    peopleSettings,
  } = c;
  return {
    identity,
    nodeId,
    origin,
    person,
    hostId,
    sessionId,
    serverId,
    fingerprint,
    peopleSettings,
    signal: new AbortController().signal,
    operationSignal: AbortSignal.abort(),
    detached: true,
    serviceFeatures: c.serviceFeatures,
    workbench: { request: disconnected, reconnect: disconnected },
    services: { request: disconnected },
    extensions: {
      list: disconnected,
      call: disconnected,
      operation: disconnected,
      operationByRequest: disconnected,
      control: disconnected,
      controlByRequest: disconnected,
      assetUrl() {
        throw new DOMException("插件已断开", "AbortError");
      },
    },
    subscribePeopleSettings: () => () => {},
    refreshPeopleSettings: disconnected,
  };
}
