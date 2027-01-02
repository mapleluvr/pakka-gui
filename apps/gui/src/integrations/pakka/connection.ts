import { startEvent } from "./diagnostics.js";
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
  fingerprint?: string;
  nodeId: string;
  nodeName: string;
  activeEndpoint: string;
  host: GuiNativeHost;
  bundles?: ContentAddressedBundleStore;
  protocol?: Ping["protocol"];
  isStopping?(): boolean;
  onModpackUpdate?(snap: NodeModpackReport | null): void;
}

export interface PakkaConnection {
  readonly hostId?: string;
  readonly fingerprint?: string;
  readonly detached?: boolean;
  readonly bundles?: ContentAddressedBundleStore;
  readonly protocol?: Ping["protocol"];
  readonly modpack?: NodeModpackReport;
  onModpackUpdate?(snap: NodeModpackReport | null): void;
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
  /** Per-reader operation lifetime. The workspace remains usable while suspended. */
  readonly operationSignal?: AbortSignal;
  /** Views share their connection's local catalogues, never its operation lifetime. */
  readonly catalogueKey?: object;
  readonly workbench: PocketClient;
  readonly services: WebUiServiceClient;
  readonly extensions: ExtensionClient;
  /** Each live extension scope owns its declaration and admission caches. */
  createExtensionScope?(): ExtensionClient;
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
  expired: (message?: string, replacement?: boolean) => void,
  node?: FleetConnectionOptions,
): Promise<PakkaConnection> {
  let identity: { nodeId: string; personId?: string; serverId?: string } | undefined = node && {
    nodeId: node.nodeId,
  };
  let modpack: NodeModpackReport | undefined;
  const origin = node ? new URL(node.activeEndpoint).origin : sameOrigin;
  const hostFetch: typeof fetch = async (input, init) => hostRequest(input, init, false);
  const rpcFetch: typeof fetch = async (input, init) => hostRequest(input, init, true);
  async function hostRequest(
    input: RequestInfo | URL,
    init: RequestInit | undefined,
    rpc: boolean,
  ) {
    const request = new Request(input, init);
    const url = new URL(request.url);
    if (!node || url.origin !== origin || !url.pathname.startsWith("/pakka-webui/"))
      throw Error("请求与节点端点不符。");
    const active = AbortSignal.any([request.signal, signal]);
    const body = request.body ? await request.text() : undefined;
    active.throwIfAborted();
    // The host cannot cancel dispatched IPC. Let Client check the caller,
    // deadline, response identity and read adoption. Racing caller abort here
    // discards even a qualified write receipt. Non-RPC fetch keeps its race.
    const stop = rpc ? signal : active;
    let abort!: () => void;
    const cancelled = new Promise<never>((_, reject) => {
      abort = () => reject(stop.reason);
      stop.addEventListener("abort", abort, { once: true });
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
      stop.removeEventListener("abort", abort);
    }
  }
  const transport = node ? { externalAuth: true, fetch: rpcFetch } : { csrf };
  const workbench = createPocketClient({
    endpoint: `${origin}/pakka-webui/rpc`,
    ...transport,
  });
  const probe = () => createPocketClient({ endpoint: `${origin}/pakka-webui/rpc`, ...transport });
  const opening = startEvent(signal, undefined, "handshake", "open");
  const hello = await workbench.request({ op: "hello" }, { signal }).catch((error) => {
    opening.fail(error);
    throw error;
  });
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
  ]).catch((error) => {
    opening.fail(error);
    throw error;
  });
  if (
    capabilities.capabilities.workbench !== POCKET_VERSION ||
    capabilities.capabilities.extensions !== 3
  )
    throw new Error("前端与 Pakka 服务版本不兼容，请使用配对的版本。");
  signal.throwIfAborted();
  opening.mark("ok");
  async function guarded<T>(operation: () => Promise<T>, caller?: AbortSignal): Promise<T> {
    const event = startEvent(signal, undefined, "request");
    try {
      const value = await operation();
      event.mark("returned");
      return value;
    } catch (reason) {
      event.fail(reason);
      if (
        !signal.aborted &&
        !caller?.aborted &&
        reason instanceof PocketRemoteError &&
        reason.code === "UNAUTHORIZED" &&
        (!reason.diagnostic || reason.diagnostic.correlation === "matched")
      ) {
        event.mark("expired");
        expired();
      }
      throw reason;
    }
  }
  function checkServer<T extends { readonly serverId: string }>(result: T): T {
    if (!signal.aborted && result.serverId !== hello.serverId) {
      startEvent(signal, undefined, "owner").mark("replacement");
      expired("Pakka 已重新启动，请重新连接以核对当前身份。", true);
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
    const result = await client.request({ op: "hello" }, options);
    signal.throwIfAborted();
    options?.signal?.throwIfAborted();
    if (
      result.kind !== "hello" ||
      result.person.id !== helloPerson ||
      result.nodeId !== helloNode ||
      result.sessionId !== helloSession ||
      result.fingerprint !== helloFingerprint
    ) {
      startEvent(signal, undefined, "owner").mark("expired");
      expired("UNAUTHENTICATED");
      throw new Error("登录身份已变化。");
    }
    return checkServer(result);
  }
  const helloPerson = hello.person.id;
  const helloNode = hello.nodeId,
    helloSession = hello.sessionId,
    helloFingerprint = hello.fingerprint;
  function createExtensionScope(): ExtensionClient {
    const extensions = createExtensionClient({
      ...binding,
      endpoint: `${origin}/pakka-webui/extensions/rpc`,
    });
    const admission = extensions.admission;
    const materials = extensions.materials;
    return {
      ...(materials &&
        capabilities.capabilities.features.includes("materialApi:1") && {
          materials: {
            head: (input, options) =>
              guarded(() => materials.head(input, options), options?.signal),
            publish: (input, options) =>
              guarded(() => materials.publish(input, options), options?.signal),
            lookup: (input, options) =>
              guarded(() => materials.lookup(input, options), options?.signal),
            read: (handle, options) =>
              guarded(() => materials.read(handle, options), options?.signal),
            check: (handle, options) =>
              guarded(() => materials.check(handle, options), options?.signal),
            chunk: (handle, range, options) =>
              guarded(() => materials.chunk(handle, range, options), options?.signal),
            revoke: (input, options) =>
              guarded(() => materials.revoke(input, options), options?.signal),
          },
        }),
      ...(admission && {
        admission: (target, offers, options) =>
          guarded(() => admission(target, offers, options), options?.signal),
      }),
      assetUrl: extensions.assetUrl,
      list: (target, options) => guarded(() => extensions.list(target, options), options?.signal),
      call: (call, options) => guarded(() => extensions.call(call, options), options?.signal),
      operation: (id, options) => guarded(() => extensions.operation(id, options), options?.signal),
      operationByRequest: (request, options) =>
        guarded(() => extensions.operationByRequest(request, options), options?.signal),
      control: (change, options) =>
        guarded(() => extensions.control(change, options), options?.signal),
      controlByRequest: (original, options) =>
        guarded(() => extensions.controlByRequest(original, options), options?.signal),
    };
  }
  const protectedServices: WebUiServiceClient = {
    request: (command, options) =>
      guarded(() => services.request(command, options), options?.signal),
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
    hostId: hello.nodeId,
    fingerprint: node?.fingerprint ?? hello.fingerprint,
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
      onModpackUpdate(snap: NodeModpackReport | null) {
        if (!signal.aborted) {
          modpack = snap ?? undefined;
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
        }, options?.signal),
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
        }, options?.signal),
    },
    services: protectedServices,
    extensions: createExtensionScope(),
    createExtensionScope,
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
  return AbortSignal.any([ui, connection.operationSignal ?? connection.signal]);
}
// The older form and content helpers throw plain Errors. Only fixed local
// instructions can cross this boundary; arbitrary exception bodies may contain
// credentials, paths, or plugin output, even when written in the UI language.
const localInstructions = new Set([
  "登录凭据已失效，请取得新的凭据。",
  "登录未得到确认，请检查 Pakka 连接后重试身份验证。",
  "请输入完整模型身份，例如 /model openai/gpt-4o。",
  "图片原文不完整或超过展开上限，请下载核对。",
  "当前浏览器无法复制，请下载原文。",
  "此原文超过复制上限，请下载完整原文。",
  "请输入 1–512 个字符，按原样区分大小写搜索。",
  "此原 Conversation 当前不可用于通知设置，请先核对读取权限与加载状态。",
  "命令读取未确认，可重新读取；原稿已保留。",
  "命令结果尚未确认，请核对原请求。",
  "请先核对已有命令原请求。",
  "请在发起命令的 Conversation 中核对已有命令原请求。",
  "原输入仍是未知结果，请核对回执。",
  "此对象已有未确认请求，请查询原回执。",
  "尚未找到回执，保留原请求，不会重发。",
  "原生配置校验未通过，请检查端点、协议与模型参数。",
  "原控制回执参数不符，继续保留待核对请求。",
  "启用上限时请填写正整数。",
  "预算原请求与回执不匹配，继续保留待核对状态。",
]);

export function describeFailure(error: unknown, operation: "read" | "change" = "change"): string {
  const unknown =
    operation === "read"
      ? "这次读取未得到确认。可在当前连接重新读取。"
      : "未收到完整结果。请重新连接后核对原操作，避免重复提交。";
  if (error instanceof PocketRemoteError) {
    // A permission error during publication does not prove that the write failed.
    if (operation === "change" && error.outcome === "unknown") return unknown;
    const d = error.diagnostic;
    if (d && d.reason !== "service") {
      if (operation === "change" && !d.handedOff && d.reason === "cancelled")
        return "操作在提交前已取消。";
      if (operation === "read") {
        if (d.reason === "cancelled") return "本次读取已取消。";
        if (d.reason === "deadline") return "等待读取结果超时，请重新读取。";
        if (d.reason === "binding" || d.reason === "identity")
          return "本次读取的服务身份未核实，请核对当前连接。";
        if (d.reason === "request" || d.reason === "result")
          return "回复与本次读取不符，未采用。请重新读取。";
        if (d.httpStatus && d.httpStatus >= 400)
          return `收到 HTTP ${d.httpStatus}，未确认本次读取结果。请核对访问条件后重新读取。`;
        if (d.reason === "invalid-response") return "回复格式不符，本次未采用。请重新读取。";
        if (d.reason === "body") return "未能读完回复，请重新读取。";
        if (d.reason === "transport") return "读取时传输中断，请重新读取。";
      }
    }
    const messages: Record<PocketErrorCode, string> = {
      UNAUTHORIZED: "登录已失效。请重新登录或配对当前主机。",
      FORBIDDEN: "当前身份没有此操作的权限。",
      VERSION_MISMATCH: "客户端和主机版本不兼容。请在「设置」→「Pakka 版本与运行」核对更新。",
      CONFLICT: "配置已经变化，请重新读取后再编辑。",
      CONVERSATION_UNAVAILABLE:
        "无法打开原对话。请在「管理 Session 与对话」核对原会话状态和访问权限。",
      CAPACITY: "服务正忙，请稍后读取状态。",
      UNSUPPORTED: "当前主机未提供此能力。请在「设置」→「Pakka 版本与运行」检查可用更新。",
      INVALID_REQUEST: "请求未通过校验，请检查输入。",
      UNKNOWN: unknown,
    };
    return messages[error.code] ?? "操作未能完成。";
  }
  if (error instanceof Error && error.name === "AbortError")
    return operation === "read" ? "读取已取消，可重新读取。" : unknown;
  const code = error instanceof Error ? error.message : error;
  if (operation === "read" && (code === "HTTP_401" || code === "HTTP_403"))
    return "读取时访问受限，请核对当前权限后重新读取。";
  if (code === "UNAUTHENTICATED" || code === "HTTP_401")
    return "登录已失效。请重新登录或配对当前主机。";
  if (code === "FINGERPRINT_MISMATCH" || code === "INVALID_PING")
    return "主机身份无法确认。请在「主机与连接」核对地址和指纹。";
  if (code === "PAYLOAD_TOO_LARGE") return "内容过大。请缩小读取范围或选择更小的文件。";
  if (code === "HTTP_403" || code === "FORBIDDEN")
    return "当前身份没有访问权限，请核对设备和会话授权。";
  if (code === "HTTP_429" && operation === "read") return "主机请求过多，请稍后重新读取。";
  if (code === "Pakka 服务身份已变化，原请求仍需核对。" || code === "登录身份已变化。")
    return operation === "read"
      ? "主机或登录身份已变化，请重新连接后再读取。"
      : "主机或登录身份已变化，请重新连接并核对原请求，避免重复提交。";
  if (typeof code === "string" && localInstructions.has(code)) return code;
  if (code === "当前对话暂未加载。" || code === "原 Conversation 当前未加载。")
    return "对话尚未加载。请在「管理 Session 与对话」打开原会话后重新读取。";
  if (code === "模型目录当前不可得。")
    return "模型目录不可用。请在「提供商与模型」核对连接，再重新读取。";
  if (code === "原文字符游标已失效。") return "上次阅读的位置已失效。请重新打开原文。";
  if (typeof code === "string" && /^下载失败 \(HTTP [1-5]\d{2}\)$/.test(code))
    return code + "。请核对原文是否仍可访问。";
  if (
    typeof code === "string" &&
    code.startsWith("未找到完整模型身份 ") &&
    code.endsWith("；请检查提供商与 model ID。")
  )
    return "模型目录中找不到指定的模型。请核对提供商与完整 model ID。";
  return unknown;
}
