import type { PeopleSettings } from "@pakka/protocol/webui";
import { POCKET_VERSION, type PocketErrorCode } from "@pakka/protocol/pocket";
import {
  createPocketClient,
  PocketRemoteError,
  type PocketClient,
  type PocketPerson,
} from "@pakka/client/pocket";
import { createWebUiServiceClient, type WebUiServiceClient } from "@pakka/client/webui";
import { createExtensionClient, type ExtensionClient } from "@pakka/client/extensions";

import type { GuiNativeHost } from "@pakka/gui-tauri-bridge";

import type { ContentAddressedBundleStore } from "@pakka/gui-fleet";
import type { NodeModpackReport } from "./modpack.js";
import type { Ping } from "@pakka/gui-tauri-bridge";

export interface FleetConnectionOptions {
  nodeId: string;
  nodeName: string;
  activeEndpoint: string;
  host: GuiNativeHost;
  bundles?: ContentAddressedBundleStore;
  protocol?: Ping["protocol"];
  isStopping?(): boolean;
  onModpackUpdate?(snap: NodeModpackReport): void;
}

export interface PakkaConnection {
  readonly bundles?: ContentAddressedBundleStore;
  readonly protocol?: Ping["protocol"];
  readonly modpack?: NodeModpackReport;
  onModpackUpdate?(snap: NodeModpackReport): void;
  readonly nodeId?: string;
  readonly nodeName?: string;
  readonly activeEndpoint?: string;
  readonly hostBridge?: GuiNativeHost;
  readonly providerAccountFetch?: typeof fetch;
  readonly identity: string;
  readonly origin: string;
  readonly person: PocketPerson;
  readonly serverId: string;
  readonly sessionId: string;
  readonly signal: AbortSignal;
  readonly workbench: PocketClient;
  readonly services: WebUiServiceClient;
  readonly extensions: ExtensionClient;
  readonly peopleSettings: PeopleSettings;
  readonly serviceFeatures: readonly string[];
  isStopping?(): boolean;
  refreshPeopleSettings(): Promise<PeopleSettings>;
  subscribePeopleSettings(listener: () => void): () => void;
}

export function csrf(): string | null {
  return (
    document.cookie
      .split(";")
      .map((value) => value.trim())
      .find((value) => value.startsWith("pakka_csrf="))
      ?.slice("pakka_csrf=".length) ?? null
  );
}

/** Explicit application connection, with one immutable handshake identity per lifetime. */
export async function connectPakka(
  sameOrigin: string,
  signal: AbortSignal,
  expired: (message?: string) => void,
  node?: FleetConnectionOptions,
): Promise<PakkaConnection> {
  let identity: { nodeId: string; personId?: string; serverId?: string } | undefined = node && {
    nodeId: node.nodeId,
  };
  let modpack: NodeModpackReport | undefined;
  const origin = node ? new URL(node.activeEndpoint).origin : sameOrigin;
  const hostFetch: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    if (!node || url.origin !== origin || !url.pathname.startsWith("/pakka-webui/"))
      throw Error("请求与节点端点不符。");
    const active = AbortSignal.any([request.signal, signal]);
    const body = request.body ? await request.text() : undefined;
    active.throwIfAborted();
    let abort!: () => void;
    const cancelled = new Promise<never>((_, reject) => {
      abort = () => reject(active.reason);
      active.addEventListener("abort", abort, { once: true });
    });
    try {
      const reply = await Promise.race([
        cancelled,
        node.host.request(node.nodeId, request.method, url.pathname + url.search, body, identity),
      ]);
      return new Response([204, 205, 304].includes(reply.status) ? null : reply.bytes.slice(), {
        status: reply.status,
        headers: { "content-type": "application/json; charset=utf-8" },
      });
    } catch (error) {
      const code = error instanceof Error ? error.message : String(error);
      if (
        !active.aborted &&
        ["UNAUTHENTICATED", "FINGERPRINT_MISMATCH", "INVALID_PING"].includes(code)
      )
        expired(code);
      throw error;
    } finally {
      active.removeEventListener("abort", abort);
    }
  };
  const transport = node ? { externalAuth: true, fetch: hostFetch } : { csrf };
  const workbench = createPocketClient({
    endpoint: `${origin}/pakka-webui/rpc`,
    ...transport,
  });
  const probe = () => createPocketClient({ endpoint: `${origin}/pakka-webui/rpc`, ...transport });
  const hello = await workbench.request({ op: "hello" }, { signal });
  if (hello.kind !== "hello") throw new Error("Pakka 身份握手未得到确认。");
  if (node) {
    if (hello.nodeId && hello.nodeId !== node.nodeId) throw Error("FINGERPRINT_MISMATCH");
    identity = { nodeId: node.nodeId, personId: hello.person.id, serverId: hello.serverId };
  }
  const binding = {
    ...transport,
    personId: () => hello.person.id,
    serverId: () => hello.serverId,
  };
  const services = createWebUiServiceClient({
    ...binding,
    endpoint: `${origin}/pakka-webui/services`,
  });
  const [capabilities, initialPeopleSettings] = await Promise.all([
    services.request({ op: "capabilities" }, { signal }),
    services.request({ op: "people.settings" }, { signal }),
  ]);
  if (
    capabilities.capabilities.workbench !== POCKET_VERSION ||
    capabilities.capabilities.extensions !== 3
  )
    throw new Error("前端与 Pakka 服务版本不兼容，请使用配对的版本。");
  signal.throwIfAborted();
  async function guarded<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation();
    } catch (reason) {
      if (!signal.aborted && reason instanceof PocketRemoteError && reason.code === "UNAUTHORIZED")
        expired();
      throw reason;
    }
  }
  function checkServer<T extends { readonly serverId: string }>(result: T): T {
    if (result.serverId !== hello.serverId) {
      expired("Pakka 已重新启动，请重新连接以核对当前身份。");
      throw new Error("Pakka 服务身份已变化，原请求仍需核对。");
    }
    return result;
  }
  // A view can verify its connection while other panels are reading or saving.
  // hello advances a PocketClient's binding generation, so probe on an independent client.
  async function verifyProbe(
    client: PocketClient,
    options?: Parameters<PocketClient["request"]>[1],
  ) {
    const result = checkServer(await client.request({ op: "hello" }, options));
    if (result.kind !== "hello" || result.person.id !== helloPerson) {
      expired("登录身份已变化，请重新连接。");
      throw new Error("登录身份已变化。");
    }
    return result;
  }
  const helloPerson = hello.person.id;
  const extensions = createExtensionClient({
    ...binding,
    endpoint: `${origin}/pakka-webui/extensions/rpc`,
  });
  const protectedServices: WebUiServiceClient = {
    request: (command, options) => guarded(() => services.request(command, options)),
  };
  let peopleSettings = initialPeopleSettings.settings;
  let inflightList: Promise<Awaited<ReturnType<PocketClient["request"]>>> | null = null;
  function awaitWithSignal<T>(promise: Promise<T>, callerSignal?: AbortSignal): Promise<T> {
    if (!callerSignal) return promise;
    if (callerSignal.aborted) return Promise.reject(callerSignal.reason);
    return new Promise<T>((resolve, reject) => {
      const onAbort = () => reject(callerSignal.reason);
      callerSignal.addEventListener("abort", onAbort, { once: true });
      promise.then(
        (value) => {
          callerSignal.removeEventListener("abort", onAbort);
          resolve(value);
        },
        (error) => {
          callerSignal.removeEventListener("abort", onAbort);
          reject(error);
        },
      );
    });
  }
  const settingsListeners = new Set<() => void>();
  async function refreshPeopleSettings() {
    const result = await guarded(() => services.request({ op: "people.settings" }, { signal }));
    signal.throwIfAborted();
    if (result.settings.version >= peopleSettings.version) {
      peopleSettings = result.settings;
      for (const listener of settingsListeners) listener();
    }
    return peopleSettings;
  }
  const refreshMode = () => {
    if (!signal.aborted && document.visibilityState === "visible")
      void refreshPeopleSettings().catch(() => {});
  };
  const modeTimer = window.setInterval(refreshMode, 30000);
  window.addEventListener("focus", refreshMode);
  signal.addEventListener(
    "abort",
    () => {
      window.clearInterval(modeTimer);
      window.removeEventListener("focus", refreshMode);
      settingsListeners.clear();
    },
    { once: true },
  );
  return Object.freeze<PakkaConnection>({
    get peopleSettings() {
      return peopleSettings;
    },
    refreshPeopleSettings,
    subscribePeopleSettings(listener) {
      settingsListeners.add(listener);
      return () => {
        settingsListeners.delete(listener);
      };
    },
    serviceFeatures: capabilities.capabilities.features,
    identity: JSON.stringify([...(node ? [node.nodeId] : []), hello.serverId, hello.person.id]),
    ...(node && {
      nodeId: node.nodeId,
      nodeName: node.nodeName,
      activeEndpoint: origin,
      hostBridge: node.host,
      providerAccountFetch: hostFetch,
      bundles: node.bundles,
      protocol: node.protocol,
      isStopping: node.isStopping,
      onModpackUpdate(snap: NodeModpackReport) {
        if (!signal.aborted) {
          modpack = snap;
          node.onModpackUpdate?.(snap);
        }
      },
    }),
    get modpack() {
      return modpack;
    },
    origin,
    person: hello.person,
    serverId: hello.serverId,
    sessionId: hello.sessionId,
    signal,
    workbench: {
      request: (command, options) =>
        guarded(async () => {
          if (command.op === "hello") return verifyProbe(probe(), options);
          if (command.op === "list") {
            let pending = inflightList;
            if (!pending) {
              pending = workbench
                .request(command, { signal })
                .then((res) => checkServer(res))
                .finally(() => {
                  if (inflightList === pending) inflightList = null;
                });
              inflightList = pending;
            }
            return awaitWithSignal(pending, options?.signal);
          }
          const result = checkServer(await workbench.request(command, options));
          if (
            !signal.aborted &&
            ([
              "navigation.updated",
              "metadata",
              "reference",
              "session.state",
              "managed.session",
            ].includes(result.kind) ||
              (result.kind === "navigation.operation" && result.receipt) ||
              (result.kind === "conversation.operation" && result.result))
          )
            window.dispatchEvent(
              new CustomEvent("pakka-workspace-changed", {
                detail: hello.person.id,
              }),
            );
          return result;
        }),
      reconnect: (options) =>
        guarded(async () => {
          const client = probe();
          await verifyProbe(client, options);
          const list = checkServer(await client.request({ op: "list" }, options));
          if (
            list.kind !== "list" ||
            new Set(list.conversations.map((r) => JSON.stringify([r.sessionId, r.conversationId])))
              .size !== list.conversations.length
          )
            throw new Error("对话列表未得到确认。");
          return list;
        }),
    },
    services: protectedServices,
    extensions: {
      assetUrl: extensions.assetUrl,
      list: (target, options) => guarded(() => extensions.list(target, options)),
      call: (call, options) => guarded(() => extensions.call(call, options)),
      operation: (id, options) => guarded(() => extensions.operation(id, options)),
      operationByRequest: (request, options) =>
        guarded(() => extensions.operationByRequest(request, options)),
      control: (change, options) => guarded(() => extensions.control(change, options)),
      controlByRequest: (original, options) =>
        guarded(() => extensions.controlByRequest(original, options)),
    },
  });
}

/** This exchanges a human Pakka credential; provider authentication has a separate roadmap. */
export async function exchangeCredential(
  origin: string,
  input: { kind: "session" | "invite"; token: string; name?: string },
  signal: AbortSignal,
) {
  const response = await fetch(`${origin}/pakka-webui/exchange`, {
    method: "POST",
    credentials: "same-origin",
    redirect: "error",
    cache: "no-store",
    signal,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!response.ok)
    throw new Error(
      response.status === 401
        ? "登录凭据已失效，请取得新的凭据。"
        : "登录未得到确认，请检查 Pakka 连接后重试身份验证。",
    );
  // The authoritative identity comes from a fresh public handshake, not the exchange body.
}

export function requestSignal(ui: AbortSignal, connection: PakkaConnection) {
  return AbortSignal.any([ui, connection.signal]);
}
export function describeFailure(error: unknown): string {
  if (error instanceof PocketRemoteError) {
    const messages: Record<PocketErrorCode, string> = {
      UNAUTHORIZED: "尚未登录或登录已过期。",
      FORBIDDEN: "当前身份没有此操作的权限。",
      VERSION_MISMATCH: "前端与服务版本不兼容。",
      CONFLICT: "配置已经变化，请重新读取后再编辑。",
      CONVERSATION_UNAVAILABLE: "原 Conversation 当前不可得。",
      CAPACITY: "服务正忙，请稍后读取状态。",
      UNSUPPORTED: "当前服务不支持此能力。",
      INVALID_REQUEST: "请求未通过校验，请检查输入。",
      UNKNOWN: "暂时无法确认服务状态。请检查连接；如果刚刚提交了更改，请勿重复提交。",
    };
    return messages[error.code] ?? "操作未能完成。";
  }
  if (error instanceof Error && error.name === "AbortError") return "界面读取已结束。";
  return error instanceof Error ? error.message : "操作未能完成。";
}
