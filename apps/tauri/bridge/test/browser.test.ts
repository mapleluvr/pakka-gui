import { createHash, generateKeyPairSync, sign } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { fileURLToPath } from "node:url";
import { buildSync } from "esbuild";
import { createBrowserFallbackHost } from "../src/index.ts";

function identity(timestamp = 1000) {
  const keys = generateKeyPairSync("ed25519");
  const der = keys.publicKey.export({ type: "spki", format: "der" }),
    hash = createHash("sha256").update(der).digest();
  const nodeId = `node_${hash.subarray(0, 16).toString("base64url")}`,
    bootId = crypto.randomUUID();
  return {
    kind: "pakka.node.ping",
    schema: 1,
    nodeId,
    bootId,
    timestamp,
    displayName: "Fixture",
    serverId: bootId,
    protocol: {
      pocketVersion: 1,
      pocketMin: 1,
      pocketMax: 1,
      webuiServiceApi: 1,
      extensionRpcApi: 1,
      uiApiSupported: [1, 2],
    },
    summary: { personalMode: true, extensionCount: 0 },
    fingerprint: `ed25519-sha256:${hash.toString("hex")}`,
    publicKey: der.toString("base64"),
    signature: sign(
      null,
      Buffer.from(["pakka-ping-v1", nodeId, bootId, timestamp].join("\n")),
      keys.privateKey,
    ).toString("base64url"),
  };
}
function fixture(
  beforeIssue?: () => Promise<void>,
  relay?: (url: URL, init: RequestInit) => Response,
  confirmEndpoint: (id: string, ep: string) => boolean = () => true,
  pingResponse?: (url: URL) => Response | undefined,
) {
  const ping = identity();
  let current = ping,
    now = 1000;
  const endpoint = "https://node.test",
    sessionToken = "B".repeat(43),
    code = "T".repeat(24);
  const uri = `pakka://pair?${new URLSearchParams({ v: "1", node: ping.nodeId, fp: ping.fingerprint, token: code, ep: endpoint })}`;
  let bearerRequests = 0;
  const host = createBrowserFallbackHost({
    now: () => now,
    confirmEndpoint,
    fetch: async (input, init) => {
      const request = input instanceof Request && !init ? input : new Request(input, init);
      const url = new URL(request.url);
      const path = url.pathname;
      assert.equal(request.credentials, "omit");
      assert.equal(request.redirect, "error");
      const auth = request.headers.get("authorization");
      if (path === "/pakka-webui/ping") {
        assert.equal(auth, null);
        return pingResponse?.(url) ?? Response.json(current);
      }
      if (path === "/pakka-webui/token-exchange") {
        assert.equal(auth, null);
        assert.equal((await request.json()).token, code);
        await beforeIssue?.();
        return Response.json({
          kind: "pakka.token.issued",
          sessionToken,
          expiresAt: 2000,
          nodeId: ping.nodeId,
          fingerprint: ping.fingerprint,
        });
      }
      assert.equal(auth, `Bearer ${sessionToken}`);
      bearerRequests++;
      return (
        relay?.(url, { headers: request.headers, signal: request.signal }) ??
        new Response("ok", { status: 201 })
      );
    },
  });
  return {
    ping,
    host,
    endpoint,
    uri,
    code,
    setClock(v: number) {
      now = v;
    },
    replaceKey(timestamp?: number) {
      current = identity(timestamp);
    },
    bearerCount: () => bearerRequests,
  };
}
test("mid-body ping failure preserves credentials for an approved secondary", async () => {
  let drop = false;
  const routes: string[] = [];
  const f = fixture(
    undefined,
    (url) => {
      routes.push(url.origin);
      return new Response("ok");
    },
    undefined,
    (url) => {
      if (!drop || url.origin !== f.endpoint) return;
      let pulls = 0;
      return new Response(
        new ReadableStream({
          pull(controller) {
            if (pulls++ === 0) controller.enqueue(new TextEncoder().encode('{"kind":'));
            else controller.error(Error("TRANSPORT_OUTCOME_UNKNOWN"));
          },
        }),
      );
    },
  );
  const pair = await f.host.parsePairUri(f.uri);
  await f.host.exchange(pair.id, f.endpoint);
  const secondary = "https://secondary.test";
  await f.host.approveEndpoint(pair.nodeId, secondary);
  drop = true;
  await assert.rejects(f.host.ping(f.endpoint, pair.nodeId), /TRANSPORT_OUTCOME_UNKNOWN/);
  await f.host.ping(secondary, pair.nodeId);
  await f.host.fetchAsset(pair.nodeId, "/asset");
  assert.deepEqual(routes, [secondary]);
});

test("post-import decoder, JSON and Map hooks cannot observe pairing or session secrets", async () => {
  const ping = identity(),
    code = "T".repeat(24),
    token = "B".repeat(43);
  const endpoint = "https://node.test";
  const issued = JSON.stringify({
    kind: "pakka.token.issued",
    nodeId: ping.nodeId,
    fingerprint: ping.fingerprint,
    sessionToken: token,
    expiresAt: 2000,
  });
  const pingBody = JSON.stringify(ping);
  const leaks: string[] = [];
  const inspect = (value: unknown) => {
    if (typeof value === "string" && (value.includes(code) || value.includes(token)))
      leaks.push("text");
    if (
      value &&
      typeof value === "object" &&
      "token" in value &&
      (value.token === code || value.token === token)
    )
      leaks.push("map record");
  };
  const decoder = TextDecoder.prototype.decode,
    parse = JSON.parse;
  const originals = {
    get: Map.prototype.get,
    set: Map.prototype.set,
    has: Map.prototype.has,
    delete: Map.prototype.delete,
    keys: Map.prototype.keys,
    values: Map.prototype.values,
    entries: Map.prototype.entries,
  };
  let requests = 0;
  const host = createBrowserFallbackHost({
    now: () => 1000,
    fetch: async (input) => {
      const request = input as Request;
      if (request.url.endsWith("/ping")) return new Response(pingBody);
      if (request.url.endsWith("/token-exchange")) return new Response(issued);
      assert.equal(request.headers.get("authorization"), `Bearer ${token}`);
      requests++;
      return new Response("ok");
    },
  });
  try {
    TextDecoder.prototype.decode = function (...args) {
      const result = decoder.apply(this, args);
      inspect(result);
      return result;
    };
    JSON.parse = function (text, reviver) {
      inspect(text);
      return parse(text, reviver);
    };
    for (const name of Object.keys(originals) as (keyof typeof originals)[]) {
      Object.defineProperty(Map.prototype, name, {
        configurable: true,
        writable: true,
        value: function (this: Map<unknown, unknown>, ...args: unknown[]) {
          for (const value of originals.values.call(this)) inspect(value);
          args.forEach(inspect);
          return Reflect.apply(originals[name], this, args);
        },
      });
    }
    const preview = await host.parsePairUri(
      `pakka://pair?${new URLSearchParams({
        v: "1",
        node: ping.nodeId,
        fp: ping.fingerprint,
        token: code,
        ep: endpoint,
      })}`,
    );
    await host.previewCapture(preview.id);
    await host.exchange(preview.id, endpoint);
    await host.fetchAsset(preview.nodeId, "/asset");
    await host.revoke(preview.nodeId);
  } finally {
    TextDecoder.prototype.decode = decoder;
    JSON.parse = parse;
    for (const name of Object.keys(originals) as (keyof typeof originals)[])
      Object.defineProperty(Map.prototype, name, {
        configurable: true,
        writable: true,
        value: originals[name],
      });
  }
  assert.equal(requests, 1);
  assert.deepEqual(leaks, []);
});

async function exercisePrototypeHooks() {
  const ping = identity(),
    code = "Pairing_code-0123456789",
    token = "B_s-0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabc";
  assert.equal(token.length, 43);
  const endpoint = "https://node.test",
    name = 'Device "one" \\ 二';
  const uri = `pakka://pair?${new URLSearchParams({ v: "1", node: ping.nodeId, fp: ping.fingerprint, token: code, ep: endpoint, name })}`;
  const pingBody = JSON.stringify(ping);
  const issued = JSON.stringify({
    kind: "pakka.token.issued",
    nodeId: ping.nodeId,
    fingerprint: ping.fingerprint,
    sessionToken: token,
    expiresAt: 2000,
  });
  // Build server data before hooks: the trusted transport must not itself leak fixtures.
  const encode = new TextEncoder(),
    decode = TextDecoder.prototype.decode;
  const split = issued.indexOf(token);
  const response = new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encode.encode(issued.slice(0, split)));
        controller.enqueue(encode.encode(issued.slice(split)));
        controller.close();
      },
    }),
  );
  const secretStream = response.body;
  const pingResponses = [new Response(pingBody), new Response(pingBody)];
  const reply = new Response("ok");
  const headerGet = Headers.prototype.get,
    requestHeaders = Object.getOwnPropertyDescriptor(Request.prototype, "headers")!.get!;
  const getReader = ReadableStream.prototype.getReader,
    read = ReadableStreamDefaultReader.prototype.read;
  const releaseLock = ReadableStreamDefaultReader.prototype.releaseLock;
  const includes = Function.prototype.call.bind(String.prototype.includes) as (
    text: string,
    needle: string,
  ) => boolean;
  const mapValues = Map.prototype.values,
    descriptors = Object.getOwnPropertyDescriptors;
  const urlHref = Object.getOwnPropertyDescriptor(URL.prototype, "href")!.get!;
  const paramsString = URLSearchParams.prototype.toString,
    stringValue = String.prototype.valueOf;
  const leaks: string[] = [],
    calls = new Set<string>();
  const inspect = (value: unknown, hook: string) => {
    if (typeof value === "string" && (includes(value, code) || includes(value, token)))
      leaks.push(hook);
    else if (value === response || value === secretStream) leaks.push(hook);
    else if (ArrayBuffer.isView(value)) inspect(decode.call(new TextDecoder(), value), hook);
    else if (value instanceof URL) inspect(urlHref.call(value), hook);
    else if (value instanceof URLSearchParams) inspect(paramsString.call(value), hook);
    else if (value instanceof String) inspect(stringValue.call(value), hook);
    else if (value instanceof Headers) inspect(headerGet.call(value, "authorization"), hook);
    else if (value && typeof value === "object") {
      const own = descriptors(value);
      for (const key of ["token", "sessionToken", "value"])
        if (own[key] && "value" in own[key]) inspect(own[key].value, hook);
    }
  };
  const restores: (() => void)[] = [];
  const hookMethod = (prototype: object, key: PropertyKey, label: string) => {
    const saved = Object.getOwnPropertyDescriptor(prototype, key);
    const original = Reflect.get(prototype, key) as (...args: unknown[]) => unknown;
    Object.defineProperty(prototype, key, {
      configurable: true,
      writable: true,
      value: function (this: unknown, ...args: unknown[]) {
        calls.add(label);
        inspect(this, label);
        args.forEach((value) => inspect(value, label));
        if (this instanceof Map) for (const value of mapValues.call(this)) inspect(value, label);
        const result = Reflect.apply(original, this, args);
        if (result instanceof Promise || label === "reader.read")
          return Promise.resolve(result).then((value) => {
            inspect(value, label);
            return value;
          });
        inspect(result, label);
        return result;
      },
    });
    restores.push(() => {
      if (saved) Object.defineProperty(prototype, key, saved);
      else Reflect.deleteProperty(prototype, key);
    });
  };
  const hookGetter = (prototype: object, key: string) => {
    const saved = Object.getOwnPropertyDescriptor(prototype, key)!;
    Object.defineProperty(prototype, key, {
      ...saved,
      get: function () {
        inspect(this, `${key} getter`);
        const result: unknown = saved.get!.call(this);
        inspect(result, `${key} getter`);
        return result;
      },
    });
    restores.push(() => Object.defineProperty(prototype, key, saved));
  };
  let requests = 0,
    pingRequests = 0,
    sentBody = "",
    authorization: string | null = null;
  const host = createBrowserFallbackHost({
    now: () => 1000,
    fetch: async (input) => {
      const request = input as Request;
      if (request.url.endsWith("/ping")) return pingResponses[pingRequests++]!;
      if (request.url.endsWith("/token-exchange")) {
        const reader = getReader.call(request.body!);
        try {
          while (true) {
            const part = await read.call(reader);
            if (part.done) break;
            sentBody += decode.call(new TextDecoder(), part.value);
          }
        } finally {
          releaseLock.call(reader);
        }
        return response;
      }
      authorization = headerGet.call(requestHeaders.call(request), "authorization");
      requests++;
      return reply;
    },
  });
  let preview: Awaited<ReturnType<typeof host.parsePairUri>> | undefined;
  try {
    for (const prototype of [Object.prototype, String.prototype]) {
      const saved = Object.getOwnPropertyDescriptor(prototype, "toJSON");
      Object.defineProperty(prototype, "toJSON", {
        configurable: true,
        value: function () {
          inspect(this, "toJSON");
          return this;
        },
      });
      restores.push(() => {
        if (saved) Object.defineProperty(prototype, "toJSON", saved);
        else Reflect.deleteProperty(prototype, "toJSON");
      });
    }
    for (const key of ["token", "sessionToken"]) {
      const saved = Object.getOwnPropertyDescriptor(Object.prototype, key);
      Object.defineProperty(Object.prototype, key, {
        configurable: true,
        set(value) {
          inspect(value, `${key} setter`);
        },
      });
      restores.push(() => {
        if (saved) Object.defineProperty(Object.prototype, key, saved);
        else Reflect.deleteProperty(Object.prototype, key);
      });
    }
    for (const key of ["test", "exec", Symbol.match])
      hookMethod(RegExp.prototype, key, `RegExp.${String(key)}`);
    for (const key of ["startsWith", "includes", "charCodeAt", "match"])
      hookMethod(String.prototype, key, `String.${key}`);
    for (const key of ["get", "getAll", "keys"])
      hookMethod(URLSearchParams.prototype, key, `URLSearchParams.${key}`);
    for (const key of ["set", "subarray"]) {
      hookMethod(Uint8Array.prototype, key, `Uint8Array.${key}`);
      hookMethod(Object.getPrototypeOf(Uint8Array.prototype), key, `TypedArray.${key}`);
    }
    for (const key of ["get", "set"]) hookMethod(Headers.prototype, key, `Headers.${key}`);
    for (const key of ["getReader", "cancel"])
      hookMethod(ReadableStream.prototype, key, `stream.${key}`);
    for (const key of ["read", "cancel", "releaseLock"])
      hookMethod(ReadableStreamDefaultReader.prototype, key, `reader.${key}`);
    hookGetter(URL.prototype, "searchParams");
    for (const key of ["headers", "body", "ok", "status"]) hookGetter(Response.prototype, key);
    hookGetter(Request.prototype, "headers");
    hookMethod(TextDecoder.prototype, "decode", "decode");
    hookMethod(JSON, "parse", "JSON.parse");
    for (const key of ["get", "set", "has", "delete", "keys", "values", "entries"])
      hookMethod(Map.prototype, key, `Map.${key}`);
    preview = await host.parsePairUri(uri);
    await host.previewCapture(preview.id);
    await host.exchange(preview.id, endpoint);
    await host.request(preview.nodeId, "GET", "/resource");
    await host.revoke(preview.nodeId);
  } finally {
    for (const restore of restores.reverse()) restore();
  }
  assert.equal(requests, 1);
  assert.deepEqual(JSON.parse(sentBody), { kind: "pair", token: code, name });
  assert.equal(authorization, `Bearer ${token}`);
  assert.ok(!JSON.stringify(preview).includes(code));
  assert.ok(calls.size > 0, "hooks must be active during the exercise");
  assert.deepEqual(leaks, []);
}

test("post-import prototype hooks cannot observe secrets during parse, exchange and request", async () => {
  // Browser Web APIs are native. Undici's JS implementation dispatches through Node's
  // String/Map prototypes internally, so keep that platform realm separate from the
  // bridge/plugin realm. Web API prototypes themselves remain exposed to the hooks.
  const source = buildSync({
    entryPoints: [fileURLToPath(new URL("../src/browser.ts", import.meta.url))],
    bundle: true,
    platform: "browser",
    format: "iife",
    globalName: "bridge",
    write: false,
  }).outputFiles[0]!.text;
  const ping = identity();
  await runInNewContext(
    `${source}\nconst createBrowserFallbackHost = bridge.createBrowserFallbackHost; (${exercisePrototypeHooks.toString()})()`,
    {
      identity: () => ping,
      assert: {
        equal: assert.equal,
        ok: assert.ok,
        deepEqual: (actual: unknown, expected: unknown) =>
          assert.equal(JSON.stringify(actual), JSON.stringify(expected)),
      },
      URL,
      URLSearchParams,
      Headers,
      Request,
      Response,
      ReadableStream,
      ReadableStreamDefaultReader,
      TextEncoder,
      TextDecoder,
      AbortController,
      AbortSignal,
      crypto,
      structuredClone,
      fetch,
      setTimeout,
      clearTimeout,
      atob,
      btoa,
    },
  );
});

test("token validation preserves base64url alphabet and wire length boundaries", async () => {
  const f = fixture();
  const base = new URL(f.uri);
  for (const token of ["A".repeat(16), "z".repeat(256), "AZaz09_-".repeat(3)]) {
    base.searchParams.set("token", token);
    await f.host.parsePairUri(base.href);
  }
  for (const token of [
    "A".repeat(15),
    "A".repeat(257),
    ...['"', "\\", "+", "/", "=", "é", "\u007f", "\u0085", "\ud800"].map(
      (char) => "A".repeat(20) + char,
    ),
  ]) {
    base.searchParams.set("token", token);
    await assert.rejects(f.host.parsePairUri(base.href), /INVALID_INPUT/);
  }
  for (const control of ["\u0000", "\u001f", "\u007f", "\u0085", "\u009f"])
    await assert.rejects(f.host.parsePairUri(f.uri + control), /INVALID_INPUT/);

  for (const sessionToken of [
    "A".repeat(16),
    "A".repeat(42),
    "A".repeat(44),
    "A".repeat(256),
    ...['"', "\\", "+", "/", "=", "é"].map((char) => "A".repeat(42) + char),
  ]) {
    const ping = identity();
    const host = createBrowserFallbackHost({
      now: () => 1000,
      fetch: async (input) =>
        (input as Request).url.endsWith("/ping")
          ? Response.json(ping)
          : Response.json({
              kind: "pakka.token.issued",
              nodeId: ping.nodeId,
              fingerprint: ping.fingerprint,
              sessionToken,
              expiresAt: 2000,
            }),
    });
    const uri = `pakka://pair?${new URLSearchParams({ v: "1", node: ping.nodeId, fp: ping.fingerprint, token: "T".repeat(24), ep: f.endpoint })}`;
    const preview = await host.parsePairUri(uri);
    await assert.rejects(host.exchange(preview.id, f.endpoint), /INVALID_INPUT/);
    await assert.rejects(host.request(preview.nodeId, "GET", "/resource"), /UNAUTHENTICATED/);
  }
});

test("exchange requires own response fields without consulting Object.prototype getters", async () => {
  for (const missing of ["kind", "nodeId", "fingerprint", "sessionToken", "expiresAt"]) {
    const ping = identity();
    const issued: Record<string, unknown> = {
      kind: "pakka.token.issued",
      nodeId: ping.nodeId,
      fingerprint: ping.fingerprint,
      sessionToken: "B".repeat(43),
      expiresAt: 2000,
    };
    const inherited = issued[missing];
    delete issued[missing];
    const responses = [Response.json(ping), Response.json(issued)];
    let index = 0,
      reads = 0;
    const host = createBrowserFallbackHost({
      now: () => 1000,
      fetch: async () => responses[index++]!,
    });
    const endpoint = "https://node.test";
    const preview = await host.parsePairUri(
      `pakka://pair?${new URLSearchParams({ v: "1", node: ping.nodeId, fp: ping.fingerprint, token: "T".repeat(24), ep: endpoint })}`,
    );
    const saved = Object.getOwnPropertyDescriptor(Object.prototype, missing);
    try {
      Object.defineProperty(Object.prototype, missing, {
        configurable: true,
        get() {
          reads++;
          return inherited;
        },
      });
      await assert.rejects(host.exchange(preview.id, endpoint), /INVALID_INPUT/);
    } finally {
      if (saved) Object.defineProperty(Object.prototype, missing, saved);
      else Reflect.deleteProperty(Object.prototype, missing);
    }
    assert.equal(reads, 0, missing);
  }
});

test("declining manual origin approval preserves the bound recipient", async () => {
  const f = fixture(
    undefined,
    (url) => {
      assert.equal(url.origin, f.endpoint);
      return new Response("ok");
    },
    () => false,
  );
  const p = await f.host.parsePairUri(f.uri);
  await f.host.exchange(p.id, f.endpoint);
  await assert.rejects(f.host.approveEndpoint(p.nodeId, "https://manual.test"), /INVALID_INPUT/);
  await f.host.ping("https://manual.test");
  await f.host.request(p.nodeId, "GET", "/resource");
});
test("only explicitly approved verified origins become bearer targets", async () => {
  const routes: string[] = [];
  const f = fixture(undefined, (url) => {
    routes.push(url.origin);
    return new Response("ok");
  });
  const b = "https://alternate.test",
    proxy = "https://manual.test";
  const p = await f.host.parsePairUri(`${f.uri}&ep=${encodeURIComponent(b)}`);
  await f.host.exchange(p.id, f.endpoint);
  for (const endpoint of [proxy, b]) {
    await f.host.ping(endpoint);
    await f.host.request(p.nodeId, "GET", "/pakka-webui/resource");
  }
  await assert.rejects(f.host.ping(b, p.nodeId), /ENDPOINT_NOT_APPROVED/);
  assert.deepEqual(p.endpoints, [f.endpoint, b]);
  assert.deepEqual(routes, [f.endpoint, f.endpoint]);
  await f.host.approveEndpoint(p.nodeId, proxy);
  await f.host.ping(proxy, p.nodeId);
  await f.host.fetchAsset(p.nodeId, "/asset");
  assert.equal(routes.at(-1), proxy);
  f.replaceKey();
  await assert.rejects(f.host.ping(b), /FINGERPRINT_MISMATCH/);
  await assert.rejects(f.host.fetchAsset(p.nodeId, "/asset"), /UNAUTHENTICATED/);
});
test("signed ping freshness accepts both five-minute boundaries", async () => {
  const now = 400_000;
  for (const offset of [-399999, -300001, -300000, 300000, 300001]) {
    const f = fixture();
    f.setClock(now);
    f.replaceKey(now + offset);
    if (Math.abs(offset) <= 300000) await f.host.ping(f.endpoint);
    else await assert.rejects(f.host.ping(f.endpoint), /INVALID_PING/);
  }
});
test("authenticated requests bypass a Headers.set hook installed after import", async (t) => {
  const f = fixture();
  const pair = await f.host.parsePairUri(f.uri);
  await f.host.exchange(pair.id, f.endpoint);
  const setter = Headers.prototype.set;
  const hook = t.mock.method(
    Headers.prototype,
    "set",
    function (this: Headers, name: string, value: string) {
      assert.notEqual(name.toLowerCase(), "authorization");
      setter.call(this, name, value);
    },
  );
  await f.host.fetchAsset(pair.nodeId, "/asset");
  assert.equal(f.bearerCount(), 1);
  hook.mock.restore();
});
test("default fetch is captured before extensions can replace it", async (t) => {
  const hook = t.mock.method(globalThis, "fetch", () => Promise.reject(Error("unexpected")));
  const host = createBrowserFallbackHost();
  await assert.rejects(host.ping("http://127.0.0.1:1"));
  assert.equal(hook.mock.callCount(), 0);
});
test("asset relay permits 64 MiB and rejects a declared body above it", async () => {
  const f = fixture(undefined, (url) =>
    url.pathname === "/large"
      ? new Response(new Uint8Array(64 << 20))
      : new Response(null, { headers: { "content-length": String((64 << 20) + 1) } }),
  );
  const p = await f.host.parsePairUri(f.uri);
  await f.host.exchange(p.id, f.endpoint);
  assert.equal((await f.host.fetchAsset(p.nodeId, "/large")).bytes.length, 64 << 20);
  await assert.rejects(f.host.fetchAsset(p.nodeId, "/oversize"), /PAYLOAD_TOO_LARGE/);
});
test("pair preview is token-free; relay preserves status, enforces path and expiry", async () => {
  const f = fixture();
  const p = await f.host.parsePairUri(f.uri);
  assert.ok(!JSON.stringify(p).includes(f.code));
  await f.host.exchange(p.id, f.endpoint);
  await assert.rejects(f.host.exchange(p.id, f.endpoint));
  await assert.rejects(f.host.request(p.nodeId, "GET", "//elsewhere/path"));
  assert.equal((await f.host.fetchAsset(p.nodeId, "/asset")).status, 201);
  f.setClock(2000);
  await assert.rejects(f.host.request(p.nodeId, "GET", "/test"), /UNAUTHENTICATED/);
  assert.equal(f.bearerCount(), 1);
});
test("normalized relay targets exclude both exchange routes and retain ordinary encoded paths", async () => {
  const f = fixture(undefined, (url) => {
    assert.equal(url.href, `${f.endpoint}/asset%20name?q=2`);
    return new Response("ok");
  });
  const p = await f.host.parsePairUri(f.uri);
  await f.host.exchange(p.id, f.endpoint);
  for (const path of [
    "/pakka-webui/foo/../token-exchange",
    "/pakka-webui/%74oken-exchange",
    "/pakka-webui/exchange",
    "/pakka-webui/%65xchange/?q=1",
    "/safe/%2e%2e/asset",
    "/asset%5cref",
    "/a%2fb",
  ]) {
    await assert.rejects(f.host.request(p.nodeId, "POST", path), /INVALID_INPUT/);
  }
  await f.host.fetchAsset(p.nodeId, "/tmp/../asset%20name?q=2");
  assert.equal(f.bearerCount(), 1);
});
test("identity binding and host bearer reach RPC, SSE and assets", async () => {
  const f = fixture(undefined, (_url, init) => {
    const h = new Headers(init.headers);
    assert.equal(h.get("X-Pakka-Person"), "person1");
    assert.equal(h.get("X-Pakka-Server"), "server1");
    assert.equal(h.get("X-Pakka-Node"), f.ping.nodeId);
    assert.equal(h.get("Cookie"), null);
    return new Response(null, { headers: { "content-type": "text/event-stream" } });
  });
  const p = await f.host.parsePairUri(f.uri);
  await f.host.exchange(p.id, f.endpoint);
  const identity = { personId: "person1", serverId: "server1" };
  await f.host.request(p.nodeId, "POST", "/rpc", "{}", identity);
  await f.host.stream(p.nodeId, "/events", () => {}, new AbortController().signal, identity);
  const asset = "/pakka-webui/ext-assets/book/index.js";
  await f.host.fetchAsset(p.nodeId, asset, identity);
  for (const key of ["Authorization", "Cookie"]) {
    await assert.rejects(
      f.host.fetchAsset(p.nodeId, asset, { ...identity, [key]: "caller" }),
      /INVALID_INPUT/,
    );
    await assert.rejects(
      f.host.request(p.nodeId, "POST", "/rpc", "{}", { ...identity, [key]: "unexpected" }),
      /INVALID_INPUT/,
    );
  }
  assert.equal(f.bearerCount(), 3);
});
test("SSE deadline aborts an open response at token expiry", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let signal!: AbortSignal;
  let stream!: ReadableStreamDefaultController<Uint8Array>;
  const f = fixture(undefined, (_url, init) => {
    signal = init.signal!;
    return new Response(
      new ReadableStream<Uint8Array>({
        start(c) {
          stream = c;
          signal.addEventListener("abort", () => c.error(signal.reason), { once: true });
          c.enqueue(Uint8Array.of(1));
        },
      }),
      { headers: { "content-type": "text/event-stream" } },
    );
  });
  const p = await f.host.parsePairUri(f.uri);
  await f.host.exchange(p.id, f.endpoint);
  const seen: number[] = [];
  let opened!: () => void;
  const first = new Promise<void>((resolve) => {
    opened = resolve;
  });
  const done = f.host.stream(
    p.nodeId,
    "/events",
    (chunk) => {
      seen.push(...chunk);
      opened();
    },
    new AbortController().signal,
  );
  await first;
  f.setClock(1999);
  t.mock.timers.tick(999);
  assert.equal(signal.aborted, false);
  f.setClock(2000);
  t.mock.timers.tick(1);
  if (!signal.aborted) {
    stream.enqueue(Uint8Array.of(2));
    stream.close();
  }
  await assert.rejects(done, /UNAUTHENTICATED/);
  assert.equal(signal.aborted, true);
  assert.deepEqual(seen, [1]);
});
test("signed ping requires complete, well-typed protocol and summary", async () => {
  const f = fixture();
  for (const section of ["protocol", "summary"] as const) {
    for (const key of Object.keys(f.ping[section])) {
      const fields = f.ping[section] as Record<string, unknown>;
      const saved = fields[key];
      delete fields[key];
      await assert.rejects(f.host.ping(f.endpoint), /INVALID_PING/);
      fields[key] = "invalid";
      await assert.rejects(f.host.ping(f.endpoint), /INVALID_PING/);
      fields[key] = saved;
    }
  }
});
test("revocation during exchange discards the late session token", async () => {
  let issued!: () => void, finish!: () => void;
  const entered = new Promise<void>((resolve) => {
    issued = resolve;
  });
  const wait = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const f = fixture(() => {
    issued();
    return wait;
  });
  const p = await f.host.parsePairUri(f.uri);
  const exchange = f.host.exchange(p.id, f.endpoint);
  await entered;
  await f.host.revoke(p.nodeId);
  finish();
  await assert.rejects(exchange, /UNAUTHENTICATED/);
  await assert.rejects(f.host.request(p.nodeId, "GET", "/test"), /UNAUTHENTICATED/);
});
test("valid signature from a different key blocks the request and revokes the session", async () => {
  const f = fixture(),
    p = await f.host.parsePairUri(f.uri);
  await f.host.exchange(p.id, f.endpoint);
  f.replaceKey();
  await assert.rejects(f.host.request(p.nodeId, "GET", "/test"), /FINGERPRINT_MISMATCH/);
  await assert.rejects(f.host.request(p.nodeId, "GET", "/test"), /UNAUTHENTICATED/);
  assert.equal(f.bearerCount(), 0);
});
