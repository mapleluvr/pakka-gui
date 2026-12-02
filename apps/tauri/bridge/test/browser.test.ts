import { createHash, generateKeyPairSync, sign } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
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
