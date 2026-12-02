import { extensionId, publicPath } from "@pakka/protocol/extensions";
import { EndpointRegistry, type VerifiedRoute } from "./endpoints.js";
import {
  decodeGuiTokenExchangeRequest,
  decodeGuiTokenExchangeResponse,
  decodeGuiModpackManifest,
  decodeSessionToken,
  decodeFingerprint,
  parsePairUri,
  type GuiTokenExchangeRequest,
} from "./protocol.js";
import { FleetError, completeResponse, readJson, safeRequest } from "./transport.js";
import { GlobalAttentionInbox } from "./attention-inbox.js";
import { WorkspaceStore, type WorkspaceKey } from "./workspaces.js";
import type { AssetSource } from "./bundle-store.js";

/** Privileged host boundary. A native implementation can attach authorization entirely in IPC. */
export interface TokenVault {
  storeToken(
    nodeId: string,
    token: string,
    expiresAt: number,
    fingerprint: string,
    personId: string,
  ): Promise<void>;
  revokeToken(nodeId: string): Promise<void>;
  fetchAuthorized(
    nodeId: string,
    url: string,
    init: RequestInit,
    fingerprint: string,
  ): Promise<Response>;
}
export class MemoryTokenVault implements TokenVault {
  readonly #tokens = new Map<
    string,
    { token: string; expiresAt: number; fingerprint: string; personId: string }
  >();
  readonly #fetch: typeof fetch;
  constructor(fetcher = globalThis.fetch) {
    this.#fetch = fetcher;
  }
  async storeToken(
    nodeId: string,
    token: string,
    expiresAt: number,
    fingerprint: string,
    personId: string,
  ) {
    decodeSessionToken(token);
    if (!Number.isSafeInteger(expiresAt) || expiresAt <= Date.now())
      throw new FleetError("auth-expired");
    if (!personId || new Headers({ "X-Pakka-Person": personId }).get("X-Pakka-Person") !== personId)
      throw new FleetError("invalid-person");
    this.#tokens.set(nodeId, {
      token,
      expiresAt,
      personId,
      fingerprint: decodeFingerprint(fingerprint),
    });
  }
  async revokeToken(nodeId: string) {
    this.#tokens.delete(nodeId);
  }
  async fetchAuthorized(nodeId: string, url: string, init: RequestInit, fingerprint: string) {
    const credential = this.#tokens.get(nodeId);
    if (
      !credential ||
      credential.fingerprint !== fingerprint ||
      credential.expiresAt <= Date.now()
    ) {
      this.#tokens.delete(nodeId);
      throw new FleetError("auth-expired");
    }
    const headers = new Headers(init.headers);
    headers.set("X-Pakka-Person", credential.personId);
    headers.set("Authorization", `Bearer ${credential.token}`);
    return this.#fetch(url, { ...init, ...safeRequest, headers });
  }
}
function checkedUrl(endpoint: string, path: string) {
  if (!path.startsWith("/pakka-webui/") || /[\\?#\s]/u.test(path))
    throw new FleetError("invalid-request-path");
  const url = new URL(path, endpoint);
  if (url.pathname !== path || url.origin !== endpoint)
    throw new FleetError("invalid-request-path");
  return url.href;
}
function segment(id: string) {
  if (!id || id === "." || id === "..") throw new FleetError("invalid-asset-reference");
  return encodeURIComponent(id);
}
export class FleetConnectionManager {
  readonly #routes = new Map<string, VerifiedRoute>();
  readonly #registry: EndpointRegistry;
  readonly #vault: TokenVault;
  readonly #fetch: typeof fetch;
  #focused: string | null = null;
  readonly workspaces = new WorkspaceStore();
  readonly inbox = new GlobalAttentionInbox();
  constructor(registry: EndpointRegistry, vault: TokenVault, fetcher = globalThis.fetch) {
    this.#registry = registry;
    this.#vault = vault;
    this.#fetch = fetcher;
  }
  get focusedNodeId() {
    return this.#focused;
  }
  connectedNodes() {
    return [...this.#routes.keys()];
  }
  focus(nodeId: string) {
    this.#route(nodeId);
    this.#focused = nodeId;
  }
  disconnect(nodeId: string) {
    this.#routes.delete(nodeId);
    if (this.#focused === nodeId) this.#focused = this.connectedNodes()[0] ?? null;
  }
  async connect(nodeId: string, skipEndpoint?: string) {
    try {
      const route = await this.#registry.probe(nodeId, skipEndpoint);
      const previous = this.#routes.get(nodeId);
      if (previous && previous.ping.fingerprint !== route.ping.fingerprint)
        await this.#vault.revokeToken(nodeId);
      this.#routes.set(nodeId, route);
      this.#focused ??= nodeId;
      if (route.trust === "verified-restart")
        this.inbox.publish({
          id: `restart/${route.ping.bootId}`,
          kind: "node-restarted",
          title: route.ping.displayName,
          target: { nodeId },
        });
      return structuredClone(route);
    } catch (error) {
      this.disconnect(nodeId);
      throw error;
    }
  }
  #route(nodeId: string) {
    const route = this.#routes.get(nodeId);
    if (!route) throw new FleetError("node-disconnected");
    const current = this.#registry.get(nodeId);
    if (
      current.pinnedFingerprint !== route.ping.fingerprint ||
      !current.endpoints.includes(route.endpoint)
    )
      throw new FleetError("stale-route");
    return route;
  }
  async pair(uri: string) {
    const pair = parsePairUri(uri);
    this.#registry.register({
      nodeId: pair.nodeId,
      endpoints: pair.endpoints,
      alias: pair.name ?? pair.nodeId,
      pinnedFingerprint: pair.fingerprint,
    });
    await this.connect(pair.nodeId);
    return this.exchange(pair.nodeId, { kind: "pair", token: pair.token });
  }
  async exchange(nodeId: string, input: GuiTokenExchangeRequest) {
    const route = this.#route(nodeId);
    this.#registry.assertExchangeRoute(route);
    const body = JSON.stringify(decodeGuiTokenExchangeRequest(input));
    const response = await this.#fetch(`${route.endpoint}/pakka-webui/token-exchange`, {
      ...safeRequest,
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
      signal: AbortSignal.timeout(10000),
    });
    const result = decodeGuiTokenExchangeResponse(await readJson(response, 64 * 1024));
    const current = this.#route(nodeId);
    this.#registry.assertExchangeRoute(current);
    if (
      result.nodeId !== nodeId ||
      result.fingerprint !== current.ping.fingerprint ||
      result.bootId !== current.ping.bootId ||
      result.serverId !== current.ping.serverId
    )
      throw new FleetError("exchange-identity-mismatch");
    if (result.expiresAt <= Date.now()) throw new FleetError("auth-expired");
    await this.#vault.storeToken(
      nodeId,
      result.sessionToken,
      result.expiresAt,
      result.fingerprint,
      result.person.id,
    );
    this.inbox.dismiss(nodeId, "auth-expired");
    return result.person;
  }
  #authExpired(nodeId: string) {
    this.inbox.publish({
      id: "auth-expired",
      kind: "auth-expired",
      title: "auth-expired",
      target: { nodeId },
    });
  }
  async #request(nodeId: string, path: string, init: RequestInit) {
    const route = this.#route(nodeId),
      url = checkedUrl(route.endpoint, path);
    const headers = new Headers(init.headers);
    headers.set("X-Pakka-Node", nodeId);
    headers.set("X-Pakka-Server", route.ping.serverId);
    try {
      const response = await this.#vault.fetchAuthorized(
        nodeId,
        url,
        {
          ...init,
          ...safeRequest,
          headers,
          signal: AbortSignal.timeout(10000),
        },
        route.ping.fingerprint,
      );
      if (response.status === 401) {
        this.#authExpired(nodeId);
      }
      return response;
    } catch (error) {
      if (error instanceof FleetError && error.code === "auth-expired") this.#authExpired(nodeId);
      throw error;
    }
  }
  async get(nodeId: string, path: string, limit = 32 * 1024 * 1024) {
    const failedRoute = this.#route(nodeId);
    const read = async () => {
      const response = await this.#request(nodeId, path, { method: "GET" });
      // An event stream has no final body. Reconnection requires its own event cursor.
      if (/^text\/event-stream\s*(?:;|$)/iu.test(response.headers.get("content-type") ?? ""))
        return response;
      return completeResponse(response, limit);
    };
    try {
      return await read();
    } catch (error) {
      if (error instanceof FleetError) throw error;
      const hasAlternate = this.#registry.get(nodeId).endpoints.length > 1;
      await this.connect(nodeId, hasAlternate ? failedRoute.endpoint : undefined);
      return read();
    }
  }
  async modpack(nodeId: string) {
    const response = await this.get(nodeId, "/pakka-webui/modpack", 8 * 1024 * 1024);
    const manifest = decodeGuiModpackManifest(await readJson(response, 8 * 1024 * 1024));
    const { ping } = this.#route(nodeId);
    if (
      manifest.nodeId !== nodeId ||
      manifest.bootId !== ping.bootId ||
      manifest.serverId !== ping.serverId
    )
      throw new FleetError("manifest-identity-mismatch");
    return manifest;
  }
  assetSource(
    nodeId: string,
    id: string,
    generation: string,
    target?: Pick<WorkspaceKey, "sessionId" | "conversationId">,
  ): AssetSource {
    if (!extensionId(id)) throw new FleetError("invalid-extension-id");
    const scope = target
      ? `conversation/${segment(target.sessionId)}/${segment(target.conversationId)}`
      : "app";
    const prefix = `/pakka-webui/extensions/assets/${id}/webui/${segment(generation)}/${scope}/`;
    return (path, limit) => {
      if (!publicPath(path)) throw new FleetError("invalid-asset-path");
      return this.get(nodeId, prefix + path, limit);
    };
  }
  /** Pending until the caller reconciles the original request via its protocol-specific receipt. */
  async mutate(
    key: WorkspaceKey,
    requestId: string,
    path: string,
    payload: Readonly<Record<string, unknown>>,
  ) {
    const route = this.#route(key.nodeId);
    checkedUrl(route.endpoint, path);
    const body = JSON.stringify({ ...payload, requestId });
    if (
      !requestId ||
      this.workspaces.get(key).pendingReceipts.some((r) => r.requestId === requestId)
    )
      throw new FleetError("receipt-unresolved");
    this.workspaces.record(key, { requestId, outcome: "pending" });
    try {
      const response = await this.#request(key.nodeId, path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body,
      });
      return await completeResponse(response, 32 * 1024 * 1024);
    } catch {
      this.workspaces.record(key, { requestId, outcome: "unknown" });
      throw new FleetError("unknown");
    }
  }
}
