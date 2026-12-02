import { createHash, generateKeyPairSync, sign } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { createBrowserFallbackHost } from "../src/index.ts";

function identity() {
  const keys = generateKeyPairSync("ed25519");
  const der = keys.publicKey.export({ type: "spki", format: "der" }),
    hash = createHash("sha256").update(der).digest();
  const nodeId = `node_${hash.subarray(0, 16).toString("base64url")}`,
    bootId = crypto.randomUUID(),
    timestamp = 1000;
  return {
    kind: "pakka.node.ping",
    schema: 1,
    nodeId,
    bootId,
    timestamp,
    displayName: "Fixture",
    serverId: bootId,
    protocol: {},
    summary: {},
    fingerprint: `ed25519-sha256:${hash.toString("hex")}`,
    publicKey: der.toString("base64"),
    signature: sign(
      null,
      Buffer.from(["pakka-ping-v1", nodeId, bootId, timestamp].join("\n")),
      keys.privateKey,
    ).toString("base64url"),
  };
}
function fixture(beforeIssue?: () => Promise<void>) {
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
    fetch: async (input, init) => {
      const path = new URL(String(input)).pathname;
      assert.equal(init?.credentials, "omit");
      assert.equal(init?.redirect, "error");
      const auth = new Headers(init?.headers).get("authorization");
      if (path === "/pakka-webui/ping") {
        assert.equal(auth, null);
        return Response.json(current);
      }
      if (path === "/pakka-webui/token-exchange") {
        assert.equal(auth, null);
        assert.equal(JSON.parse(String(init?.body)).token, code);
        await beforeIssue?.();
        return Response.json({
          kind: "pakka.token.issued",
          sessionToken,
          expiresAt: 2000,
          ...{ nodeId: ping.nodeId, fingerprint: ping.fingerprint },
        });
      }
      assert.equal(auth, `Bearer ${sessionToken}`);
      bearerRequests++;
      return new Response("ok", { status: 201 });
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
    replaceKey() {
      current = identity();
    },
    bearerCount: () => bearerRequests,
  };
}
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
