import { checkedIdentity, type IdentityBinding } from "./identity.ts";
import type { GuiNativeHost, Ping, PinStatus } from "./index.ts";

// Capture the transport before loading any shared-realm extension code.
const NativeURL = URL,
  NativeHeaders = Headers,
  NativeRequest = Request;
const setHeader = Function.prototype.call.bind(NativeHeaders.prototype.set) as (
  headers: Headers,
  name: string,
  value: string,
) => void;
const requestHeaders = Function.prototype.call.bind(
  Object.getOwnPropertyDescriptor(NativeRequest.prototype, "headers")!.get!,
) as (request: Request) => Headers;
// These operations handle URI text, response bytes or objects that contain secrets.
// Capture accessors as well as methods: their receivers can reveal the same secrets.
const stringCharCodeAt = Function.prototype.call.bind(String.prototype.charCodeAt) as (
  value: string,
  index: number,
) => number;
const stringStartsWith = Function.prototype.call.bind(String.prototype.startsWith) as (
  value: string,
  prefix: string,
) => boolean;
const stringIncludes = Function.prototype.call.bind(String.prototype.includes) as (
  value: string,
  search: string,
) => boolean;
const urlSearchParams = Function.prototype.call.bind(
  Object.getOwnPropertyDescriptor(NativeURL.prototype, "searchParams")!.get!,
) as (url: URL) => URLSearchParams;
const paramsGet = Function.prototype.call.bind(URLSearchParams.prototype.get) as (
  params: URLSearchParams,
  key: string,
) => string | null;
const paramsGetAll = Function.prototype.call.bind(URLSearchParams.prototype.getAll) as (
  params: URLSearchParams,
  key: string,
) => string[];
const paramsKeys = Function.prototype.call.bind(URLSearchParams.prototype.keys) as (
  params: URLSearchParams,
) => URLSearchParamsIterator<string>;
const paramsNext = Function.prototype.call.bind(
  Object.getPrototypeOf(new URLSearchParams().keys()).next,
) as (iterator: URLSearchParamsIterator<string>) => IteratorResult<string>;
const getHeader = Function.prototype.call.bind(NativeHeaders.prototype.get) as (
  headers: Headers,
  name: string,
) => string | null;
const responseHeaders = Function.prototype.call.bind(
  Object.getOwnPropertyDescriptor(Response.prototype, "headers")!.get!,
) as (response: Response) => Headers;
const responseBody = Function.prototype.call.bind(
  Object.getOwnPropertyDescriptor(Response.prototype, "body")!.get!,
) as (response: Response) => ReadableStream<Uint8Array> | null;
const responseOk = Function.prototype.call.bind(
  Object.getOwnPropertyDescriptor(Response.prototype, "ok")!.get!,
) as (response: Response) => boolean;
const responseStatus = Function.prototype.call.bind(
  Object.getOwnPropertyDescriptor(Response.prototype, "status")!.get!,
) as (response: Response) => number;
const streamReader = Function.prototype.call.bind(ReadableStream.prototype.getReader) as (
  stream: ReadableStream<Uint8Array>,
) => ReadableStreamDefaultReader<Uint8Array>;
const streamCancel = Function.prototype.call.bind(ReadableStream.prototype.cancel) as (
  stream: ReadableStream<Uint8Array>,
) => Promise<void>;
const readerRead = Function.prototype.call.bind(ReadableStreamDefaultReader.prototype.read) as (
  reader: ReadableStreamDefaultReader<Uint8Array>,
) => Promise<ReadableStreamReadResult<Uint8Array>>;
const readerCancel = Function.prototype.call.bind(ReadableStreamDefaultReader.prototype.cancel) as (
  reader: ReadableStreamDefaultReader<Uint8Array>,
) => Promise<void>;
const readerRelease = Function.prototype.call.bind(
  ReadableStreamDefaultReader.prototype.releaseLock,
) as (reader: ReadableStreamDefaultReader<Uint8Array>) => void;
const NativeUint8Array = Uint8Array;
const typedArrayPrototype = Object.getPrototypeOf(NativeUint8Array.prototype);
const bytesSet = Function.prototype.call.bind(typedArrayPrototype.set) as (
  target: Uint8Array,
  source: Uint8Array,
  offset: number,
) => void;
const bytesSubarray = Function.prototype.call.bind(typedArrayPrototype.subarray) as (
  source: Uint8Array,
  start: number,
  end?: number,
) => Uint8Array;
const bytesLength = Function.prototype.call.bind(
  Object.getOwnPropertyDescriptor(typedArrayPrototype, "length")!.get!,
) as (bytes: Uint8Array) => number;
const hasOwn = Object.hasOwn;
const defaultFetch = globalThis.fetch.bind(globalThis);
const sharedDecoder = new globalThis.TextDecoder();
const decodeUtf8 = Function.prototype.call.bind(TextDecoder.prototype.decode, sharedDecoder) as (
  bytes: Uint8Array,
) => string;
const jsonParse = globalThis.JSON.parse;
const jsonStringify = globalThis.JSON.stringify;
const NativeMap = globalThis.Map;
const mapGet = Function.prototype.call.bind(NativeMap.prototype.get) as <K, V>(
  map: Map<K, V>,
  key: K,
) => V | undefined;
const mapSet = Function.prototype.call.bind(NativeMap.prototype.set) as <K, V>(
  map: Map<K, V>,
  key: K,
  value: V,
) => void;
const mapHas = Function.prototype.call.bind(NativeMap.prototype.has) as <K, V>(
  map: Map<K, V>,
  key: K,
) => boolean;
const mapDelete = Function.prototype.call.bind(NativeMap.prototype.delete) as <K, V>(
  map: Map<K, V>,
  key: K,
) => boolean;
const mapKeys = Function.prototype.call.bind(NativeMap.prototype.keys) as <K, V>(
  map: Map<K, V>,
) => MapIterator<K>;
const mapValues = Function.prototype.call.bind(NativeMap.prototype.values) as <K, V>(
  map: Map<K, V>,
) => MapIterator<V>;
const mapEntries = Function.prototype.call.bind(NativeMap.prototype.entries) as <K, V>(
  map: Map<K, V>,
) => MapIterator<[K, V]>;
const mapSize = Function.prototype.call.bind(
  Object.getOwnPropertyDescriptor(NativeMap.prototype, "size")!.get!,
) as (map: Map<unknown, unknown>) => number;
// Keep the backing Map private: even a hook that inspects its receiver must not see secrets.
function privateMap<K, V>() {
  const map = new NativeMap<K, V>();
  return {
    __proto__: null,
    get: (key: K) => mapGet(map, key),
    set: (key: K, value: V) => mapSet(map, key, value),
    has: (key: K) => mapHas(map, key),
    delete: (key: K) => mapDelete(map, key),
    keys: () => mapKeys(map),
    values: () => mapValues(map),
    entries: () => mapEntries(map),
    get size() {
      return mapSize(map);
    },
  };
}
const JSON_CAP = 8 << 20,
  ASSET_CAP = 64 << 20;
const invalid = () => Error("INVALID_INPUT");
const mismatch = () => Error("FINGERPRINT_MISMATCH");
const encoder = new TextEncoder();
const fpPattern = /^ed25519-sha256:[0-9a-f]{64}$/;
function control(s: string) {
  for (let i = 0; i < s.length; i++) {
    const code = stringCharCodeAt(s, i);
    if (code <= 31 || (code >= 127 && code <= 159)) return true;
  }
  return false;
}
function validToken(value: string) {
  if (value.length < 16 || value.length > 256) return false;
  for (let i = 0; i < value.length; i++) {
    const code = stringCharCodeAt(value, i);
    if (
      !(code >= 65 && code <= 90) &&
      !(code >= 97 && code <= 122) &&
      !(code >= 48 && code <= 57) &&
      code !== 95 &&
      code !== 45
    )
      return false;
  }
  return true;
}
function httpFailure(res: Response) {
  return Error(`HTTP_${responseStatus(res)}`);
}
function origin(input: string) {
  if (input.length > 2048 || control(input) || /[\s\\]/u.test(input)) throw invalid();
  const url = new NativeURL(input);
  if (
    !["https:", "http:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.href.includes("?") ||
    url.href.includes("#")
  )
    throw invalid();
  return url.origin;
}
function decodedSegment(raw: string) {
  let segment: string;
  try {
    segment = decodeURIComponent(raw);
  } catch {
    throw invalid();
  }
  if (control(segment) || /[/%\\?#]/u.test(segment)) throw invalid();
  return segment;
}
function pathAt(endpoint: string, path: string) {
  let url: URL;
  try {
    url = new NativeURL(path, endpoint);
  } catch {
    throw invalid();
  }
  if (
    url.origin !== endpoint ||
    !path.startsWith("/") ||
    path.startsWith("//") ||
    control(path) ||
    /[\\#]/u.test(path)
  )
    throw invalid();
  // WHATWG parsing erases encoded dot segments. Disallow them in the source too.
  for (const raw of path.split("?")[0]!.split("/")) {
    const segment = decodedSegment(raw);
    if (segment !== raw && (segment === "." || segment === "..")) throw invalid();
  }
  const decoded = url.pathname.split("/").map(decodedSegment).join("/").replace(/\/+$/, "");
  if (
    url.pathname.includes("//") ||
    decoded === "/pakka-webui/token-exchange" ||
    decoded === "/pakka-webui/exchange"
  )
    throw invalid();
  return url;
}
function pairUri(raw: string) {
  if (
    raw.length > 8192 ||
    !stringStartsWith(raw, "pakka://pair?") ||
    control(raw) ||
    stringIncludes(raw, "#")
  )
    throw invalid();
  const fields = urlSearchParams(new NativeURL(raw));
  const keys = paramsKeys(fields);
  for (let part = paramsNext(keys); !part.done; part = paramsNext(keys)) {
    const key = part.value;
    if (
      key !== "ep" &&
      (!["v", "node", "fp", "token", "name"].includes(key) ||
        paramsGetAll(fields, key).length !== 1)
    )
      throw invalid();
  }
  const nodeId = paramsGet(fields, "node") ?? "",
    fingerprint = paramsGet(fields, "fp") ?? "",
    token = paramsGet(fields, "token") ?? "",
    name = paramsGet(fields, "name");
  const candidates = paramsGetAll(fields, "ep");
  if (
    paramsGet(fields, "v") !== "1" ||
    !/^node_[A-Za-z0-9_-]{21}[AQgw]$/.test(nodeId) ||
    !fpPattern.test(fingerprint) ||
    !validToken(token) ||
    !candidates.length ||
    candidates.length > 8 ||
    (name !== null &&
      (encoder.encode(name).length > 256 || control(name) || name.includes("\ufffd")))
  )
    throw invalid();
  return {
    preview: {
      id: crypto.randomUUID(),
      nodeId,
      fingerprint,
      name,
      endpoints: [...new Set(candidates.map(origin))],
    },
    token,
  };
}
function object(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}
function parse(bytes: Uint8Array): Record<string, unknown> {
  try {
    const decoded: unknown = jsonParse(decodeUtf8(bytes));
    if (object(decoded)) return decoded;
  } catch {
    /* Malformed response. */
  }
  throw invalid();
}
function decode64(s: string) {
  return Uint8Array.from(atob(s.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0));
}
function uint(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 0xffffffff;
}
function protocol(value: unknown): value is Ping["protocol"] {
  return (
    object(value) &&
    uint(value.pocketVersion) &&
    uint(value.pocketMin) &&
    uint(value.pocketMax) &&
    uint(value.webuiServiceApi) &&
    uint(value.extensionRpcApi) &&
    Array.isArray(value.uiApiSupported) &&
    value.uiApiSupported.every(uint)
  );
}
function summary(value: unknown): value is Ping["summary"] {
  return object(value) && typeof value.personalMode === "boolean" && uint(value.extensionCount);
}
async function verified(value: unknown, nowMs: number): Promise<Ping> {
  if (
    !object(value) ||
    value.kind !== "pakka.node.ping" ||
    value.schema !== 1 ||
    typeof value.nodeId !== "string" ||
    typeof value.bootId !== "string" ||
    !value.bootId ||
    value.bootId.length > 128 ||
    control(value.bootId) ||
    typeof value.publicKey !== "string" ||
    typeof value.signature !== "string" ||
    typeof value.timestamp !== "number" ||
    !Number.isSafeInteger(value.timestamp) ||
    value.timestamp < 0 ||
    Math.abs(value.timestamp - nowMs) > 300_000 ||
    typeof value.serverId !== "string" ||
    typeof value.displayName !== "string" ||
    !protocol(value.protocol) ||
    !summary(value.summary)
  )
    throw Error("INVALID_PING");
  const der = decode64(value.publicKey);
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", der));
  const fp = `ed25519-sha256:${Array.from(hash, (b) => b.toString(16).padStart(2, "0")).join("")}`;
  const id = `node_${btoa(String.fromCharCode(...bytesSubarray(hash, 0, 16)))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "")}`;
  if (value.nodeId !== id || value.fingerprint !== fp) throw mismatch();
  const key = await crypto.subtle.importKey("spki", der, "Ed25519", false, ["verify"]);
  if (
    !(await crypto.subtle.verify(
      "Ed25519",
      key,
      decode64(value.signature),
      encoder.encode(["pakka-ping-v1", id, value.bootId, value.timestamp].join("\n")),
    ))
  )
    throw Error("INVALID_PING");
  return {
    kind: value.kind,
    schema: value.schema,
    nodeId: id,
    bootId: value.bootId,
    publicKey: value.publicKey,
    signature: value.signature,
    timestamp: value.timestamp,
    fingerprint: fp,
    serverId: value.serverId,
    displayName: value.displayName,
    protocol: value.protocol,
    summary: value.summary,
  };
}
async function bounded(response: Response, cap: number) {
  const body = responseBody(response);
  if (Number(getHeader(responseHeaders(response), "content-length")) > cap) {
    if (body) await streamCancel(body);
    throw Error("PAYLOAD_TOO_LARGE");
  }
  const reader = body ? streamReader(body) : null;
  // No Array prototype calls or iterators may receive secret-bearing chunks.
  const chunks: Record<number, Uint8Array> & { __proto__: null } = { __proto__: null };
  let size = 0,
    count = 0;
  if (reader) {
    try {
      while (true) {
        const part = await readerRead(reader);
        if (part.done) break;
        size += bytesLength(part.value);
        if (size > cap) {
          await readerCancel(reader);
          throw Error("PAYLOAD_TOO_LARGE");
        }
        chunks[count++] = part.value;
      }
    } finally {
      readerRelease(reader);
    }
  }
  const bytes = new NativeUint8Array(size);
  let offset = 0;
  for (let i = 0; i < count; i++) {
    const chunk = chunks[i]!;
    bytesSet(bytes, chunk, offset);
    offset += bytesLength(chunk);
  }
  return { status: responseStatus(response), bytes };
}
export interface BrowserOptions {
  fetch?: typeof fetch;
  now?: () => number;
  confirmEndpoint?: (nodeId: string, endpoint: string) => boolean;
}
export function createBrowserFallbackHost(options: BrowserOptions = {}): GuiNativeHost {
  const fetcher = options.fetch ?? defaultFetch,
    now = options.now ?? Date.now;
  const confirm = typeof window === "undefined" ? undefined : window.confirm?.bind(window);
  const confirmEndpoint =
    options.confirmEndpoint ??
    ((id: string, ep: string) =>
      confirm?.(`允许向以下端点发送节点 ${id} 的设备凭据？\n\n${ep}`) === true);
  const sessions = privateMap<
    string,
    { token: string; expiresAt: number; endpoint: string; cancel: AbortController }
  >();
  const pins = privateMap<string, { fingerprint: string; bootId: string }>(),
    origins = privateMap<string, string>();
  const approved = privateMap<string, Set<string>>();
  const pending = privateMap<string, ReturnType<typeof pairUri>>();
  const issuing = privateMap<string, symbol>();
  function revoke(id: string) {
    issuing.delete(id);
    sessions.get(id)?.cancel.abort();
    sessions.delete(id);
  }
  async function send(url: string | URL, init: RequestInit, token?: string) {
    try {
      const request = new NativeRequest(url, {
        ...init,
        credentials: "omit",
        redirect: "error",
        cache: "no-store",
        referrerPolicy: "no-referrer",
      });
      if (token !== undefined)
        setHeader(requestHeaders(request), "authorization", `Bearer ${token}`);
      return await fetcher(request);
    } catch {
      throw Error("TRANSPORT_OUTCOME_UNKNOWN");
    }
  }
  const readPing = async (ep: string) => {
    const res = await send(`${ep}/pakka-webui/ping`, { signal: AbortSignal.timeout(30000) });
    if (!responseOk(res)) throw httpFailure(res);
    // An incomplete body is a transport failure, not evidence of identity tampering.
    const { bytes } = await bounded(res, 16 << 10);
    try {
      return await verified(parse(bytes), now());
    } catch (e) {
      const id = origins.get(ep) ?? [...approved.entries()].find(([, eps]) => eps.has(ep))?.[0];
      if (id) revoke(id);
      throw e;
    }
  };
  function observe(ep: string, p: Ping): PinStatus {
    const prior = pins.get(p.nodeId),
      owner = origins.get(ep);
    const approvedOwner = [...approved.entries()].find(([, endpoints]) => endpoints.has(ep))?.[0];
    if (approvedOwner && approvedOwner !== p.nodeId) {
      revoke(approvedOwner);
      throw mismatch();
    }
    if ((owner && owner !== p.nodeId) || (prior && prior.fingerprint !== p.fingerprint)) {
      if (owner) revoke(owner);
      throw mismatch();
    }
    pins.set(p.nodeId, { fingerprint: p.fingerprint, bootId: p.bootId });
    origins.set(ep, p.nodeId);
    if (!prior) return "FirstPin";
    return prior.bootId === p.bootId ? "VerifiedMatch" : "VerifiedReboot";
  }
  async function authorized(
    id: string,
    path: string,
    init: RequestInit,
    identity?: IdentityBinding,
    stream = false,
  ) {
    const binding = checkedIdentity(identity, id);
    const session = sessions.get(id);
    if (!session || session.expiresAt <= now()) throw Error("UNAUTHENTICATED");
    const url = pathAt(session.endpoint, path);
    observe(session.endpoint, await readPing(session.endpoint));
    if (sessions.get(id) !== session || session.expiresAt <= now()) throw Error("UNAUTHENTICATED");
    const signals = [session.cancel.signal];
    if (init.signal) signals.push(init.signal);
    if (!stream) signals.push(AbortSignal.timeout(30000));
    const headers = new NativeHeaders(init.headers);
    setHeader(headers, "X-Pakka-Node", id);
    if (binding?.personId) setHeader(headers, "X-Pakka-Person", binding.personId);
    if (binding?.serverId) setHeader(headers, "X-Pakka-Server", binding.serverId);
    return send(url, { ...init, headers, signal: AbortSignal.any(signals) }, session.token);
  }
  return {
    async ping(endpoint, nodeId) {
      const ep = origin(endpoint),
        p = await readPing(ep);
      const status = observe(ep, p);
      if (nodeId !== undefined && p.nodeId !== nodeId) {
        revoke(nodeId);
        throw mismatch();
      }
      const session = sessions.get(p.nodeId);
      if (nodeId !== undefined) {
        if (!session || session.expiresAt <= now()) throw Error("UNAUTHENTICATED");
        if (!approved.get(nodeId)?.has(ep)) throw Error("ENDPOINT_NOT_APPROVED");
      }
      if (session && session.expiresAt > now() && approved.get(p.nodeId)?.has(ep))
        session.endpoint = ep;
      return [p, status];
    },
    async approveEndpoint(id, endpoint) {
      const ep = origin(endpoint),
        pin = pins.get(id),
        origins = approved.get(id);
      if (
        !pin ||
        !origins ||
        (!origins.has(ep) && (origins.size >= 64 || !confirmEndpoint(id, ep)))
      )
        throw invalid();
      const p = await readPing(ep);
      if (p.nodeId !== id || p.fingerprint !== pin.fingerprint) {
        revoke(id);
        throw mismatch();
      }
      if (origins !== approved.get(id)) throw invalid();
      observe(ep, p);
      origins.add(ep);
    },
    async parsePairUri(uri) {
      const item = pairUri(uri);
      if (pending.size >= 32) pending.delete(pending.keys().next().value!);
      pending.set(item.preview.id, item);
      return structuredClone(item.preview);
    },
    async previewCapture(id) {
      const item = pending.get(id);
      if (!item) throw invalid();
      return structuredClone(item.preview);
    },
    async exchange(id, endpoint) {
      const item = pending.get(id);
      pending.delete(id);
      if (!item) throw invalid();
      const ep = origin(endpoint);
      if (!item.preview.endpoints.includes(ep)) throw invalid();
      const node = item.preview.nodeId;
      const attempt = Symbol();
      issuing.set(node, attempt);
      const stillCurrent = () => {
        if (issuing.get(node) !== attempt) throw Error("UNAUTHENTICATED");
      };
      try {
        const p = await readPing(ep);
        stillCurrent();
        if (p.nodeId !== item.preview.nodeId || p.fingerprint !== item.preview.fingerprint)
          throw mismatch();
        observe(ep, p);
        const res = await send(`${ep}/pakka-webui/token-exchange`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          // token is validated ASCII base64url; interpolate it without any toJSON dispatch.
          // JSON.stringify on the optional primitive name preserves JSON escaping.
          body: `{"kind":"pair","token":"${item.token}"${item.preview.name === null ? "" : `,"name":${jsonStringify(item.preview.name)}`}}`,
          signal: AbortSignal.timeout(30000),
        });
        if (!responseOk(res)) throw httpFailure(res);
        const v = parse((await bounded(res, JSON_CAP)).bytes);
        if (
          !hasOwn(v, "kind") ||
          !hasOwn(v, "nodeId") ||
          !hasOwn(v, "fingerprint") ||
          !hasOwn(v, "sessionToken") ||
          !hasOwn(v, "expiresAt") ||
          v.kind !== "pakka.token.issued" ||
          v.nodeId !== p.nodeId ||
          v.fingerprint !== p.fingerprint ||
          typeof v.sessionToken !== "string" ||
          v.sessionToken.length !== 43 ||
          !validToken(v.sessionToken) ||
          typeof v.expiresAt !== "number" ||
          !Number.isSafeInteger(v.expiresAt) ||
          v.expiresAt <= now()
        )
          throw invalid();
        stillCurrent();
        revoke(p.nodeId);
        approved.set(node, new Set([ep]));
        sessions.set(p.nodeId, {
          endpoint: ep,
          token: v.sessionToken,
          expiresAt: v.expiresAt,
          cancel: new AbortController(),
        });
      } finally {
        if (issuing.get(node) === attempt) issuing.delete(node);
      }
    },
    async request(id, method, path, body, identity) {
      if (!["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"].includes(method)) throw invalid();
      if (body !== undefined && encoder.encode(body).length > JSON_CAP)
        throw Error("PAYLOAD_TOO_LARGE");
      return bounded(
        await authorized(
          id,
          path,
          {
            method,
            ...(body === undefined
              ? {}
              : { headers: { "content-type": "application/json" }, body }),
          },
          identity,
        ),
        JSON_CAP,
      );
    },
    async fetchAsset(id, path, identity) {
      return bounded(await authorized(id, path, {}, identity), ASSET_CAP);
    },
    async stream(id, path, onBytes, signal, identity) {
      const session = sessions.get(id);
      if (!session || session.expiresAt <= now()) throw Error("UNAUTHENTICATED");
      const expiry = new AbortController();
      let expiryTimer: ReturnType<typeof setTimeout> | undefined;
      function scheduleExpiry(expiresAt: number) {
        const remaining = expiresAt - now();
        if (remaining <= 0) expiry.abort(Error("UNAUTHENTICATED"));
        else
          expiryTimer = setTimeout(
            () => scheduleExpiry(expiresAt),
            Math.min(remaining, 0x7fffffff),
          );
      }
      scheduleExpiry(session.expiresAt);
      const idle = new AbortController();
      let timer = setTimeout(() => idle.abort(), 30000);
      try {
        const res = await authorized(
          id,
          path,
          {
            signal: AbortSignal.any([idle.signal, expiry.signal, signal]),
            headers: { accept: "text/event-stream" },
          },
          identity,
          true,
        );
        if (!responseOk(res)) throw httpFailure(res);
        if (
          getHeader(responseHeaders(res), "content-type")?.split(";")[0]?.trim().toLowerCase() !==
          "text/event-stream"
        )
          throw invalid();
        const body = responseBody(res);
        const reader = body ? streamReader(body) : null;
        if (!reader) return;
        try {
          while (true) {
            clearTimeout(timer);
            timer = setTimeout(() => idle.abort(), 30000);
            const part = await readerRead(reader);
            if (session.expiresAt <= now()) throw Error("UNAUTHENTICATED");
            if (part.done) break;
            onBytes(part.value);
          }
        } finally {
          readerRelease(reader);
        }
      } catch (error) {
        expiry.signal.throwIfAborted();
        throw error;
      } finally {
        clearTimeout(expiryTimer);
        clearTimeout(timer);
        idle.abort();
      }
    },
    async shareDrain() {
      return [];
    },
    async shareAck(id) {
      pending.delete(id);
    },
    async revoke(id) {
      revoke(id);
    },
    async approveRotation(id, expected) {
      if (pins.get(id)?.fingerprint !== expected) throw mismatch();
      revoke(id);
      pins.delete(id);
      approved.delete(id);
      for (const [ep, owner] of origins.entries()) if (owner === id) origins.delete(ep);
    },
  };
}
