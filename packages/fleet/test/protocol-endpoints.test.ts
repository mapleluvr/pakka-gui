import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID, webcrypto } from "node:crypto";
import * as f from "@pakka/gui-fleet";
import { identity, secret, server, entry, manifest } from "./fixtures.ts";

test("pair URI round trip preserves ordered endpoints and Unicode, rejects ambiguous or unsafe authority", () => {
  const { nodeId, fingerprint } = identity();
  const pair = {
    nodeId,
    fingerprint,
    token: secret(),
    endpoints: ["http://127.0.0.1:9555", "https://nas.example"],
    name: "测试 & NAS",
  };
  const uri = f.serializePairUri(pair);
  assert.deepEqual(f.parsePairUri(uri), pair);
  for (const bad of [
    uri + "&v=1",
    uri + "#secret",
    uri.replace("v=1", "v=2"),
    uri.replace("://pair", "://u@pair"),
    uri.replace("node_", "fake_"),
    uri.replace("ed25519", "x"),
    uri.replace(pair.token, "x"),
    uri + "&ep=file%3A%2F%2Fx",
    uri + "&ep=https%3A%2F%2Fu%40x",
    uri.replace("ep=", "token="),
  ])
    assert.throws(() => f.parsePairUri(bad));
});
test("wire decoders reject malformed nested protocol fields, person, capability and asset declarations", () => {
  const ping = identity().ping();
  assert.deepEqual(f.decodeGuiNodePingResponse(ping), ping);
  for (const patch of [
    { signature: "x" },
    { publicKey: "!" },
    { timestamp: -1 },
    { bootId: "bad" },
    { protocol: { ...ping.protocol, uiApiSupported: [null] } },
    { summary: { personalMode: 1, extensionCount: 0 } },
  ])
    assert.throws(() => f.decodeGuiNodePingResponse({ ...ping, ...patch }));
  const req = { kind: "pair", token: secret(), deviceName: "desk" };
  assert.deepEqual(f.decodeGuiTokenExchangeRequest(req), req);
  assert.throws(() => f.decodeGuiTokenExchangeRequest({ ...req, kind: "cookie" }));
  assert.throws(() => f.decodeGuiTokenExchangeRequest({ ...req, name: {} }));
  const res = {
    kind: "pakka.token.issued",
    sessionToken: secret(),
    expiresAt: Date.now() + 60000,
    nodeId: ping.nodeId,
    bootId: ping.bootId,
    serverId: ping.serverId,
    fingerprint: ping.fingerprint,
    person: { id: "owner", name: "Owner", role: "admin", resources: "*", active: true },
  };
  assert.deepEqual(f.decodeGuiTokenExchangeResponse(res), res);
  for (const patch of [
    { person: { ...res.person, role: "other" } },
    { sessionToken: "bad" },
    { person: { ...res.person, resources: [{}] } },
  ])
    assert.throws(() => f.decodeGuiTokenExchangeResponse({ ...res, ...patch }));
  const e = entry();
  const m = manifest([e]);
  assert.deepEqual(f.decodeGuiModpackManifest(m), m);
  for (const ext of [
    { ...e, state: "other" },
    { ...e, interfaces: [{ id: "ui" }] },
    { ...e, metadata: {} },
    { ...e, facets: { ...e.facets, webui: { ...e.facets.webui, assets: [] } } },
    { ...e, facets: { ...e.facets, webui: { ...e.facets.webui, bundleSha256: "bad" } } },
  ])
    assert.throws(() => f.decodeGuiModpackManifest({ ...m, extensions: [ext] }));
});
test("self-certifying first contact, real signature, restart, and explicit rotation", async () => {
  const a = identity(),
    b = identity(),
    v = new f.TofuVerifier(webcrypto.subtle);
  const ping = a.ping();
  await assert.rejects(v.verify(a.nodeId, { ...ping, timestamp: ping.timestamp - 1 }), {
    code: "invalid-signature",
  });
  await assert.rejects(v.verify(a.nodeId, b.ping(a.nodeId)), { code: "node-id-mismatch" });
  assert.equal(await v.verify(a.nodeId, ping), "pinned");
  assert.equal(await v.verify(a.nodeId, a.ping()), "verified");
  a.bootId = randomUUID();
  assert.equal(await v.verify(a.nodeId, a.ping()), "verified-restart");
  await assert.rejects(v.verify(a.nodeId, b.ping(a.nodeId)), { code: "fingerprint-mismatch" });
  v.approveFingerprintRotation(a.nodeId, b.fingerprint);
  assert.equal(await v.verify(a.nodeId, b.ping(a.nodeId)), "pinned");
  await assert.rejects(v.verify(a.nodeId, a.ping()), { code: "fingerprint-mismatch" });
});
test("parallel path probes select low RTT then fail over, isolate spoof, enforce concurrency/timeout/body limits", async (t) => {
  const a = identity(),
    spoof = identity();
  let down = false,
    active = 0,
    peak = 0;
  const lane = async (delay: number, which: string) =>
    server(t, (req, res) => {
      assert.equal(req.url, "/pakka-webui/ping");
      assert.equal(req.headers.authorization, undefined);
      active++;
      peak = Math.max(peak, active);
      res.once("close", () => active--);
      if (which === "oversize") {
        res.write(" ".repeat(17 * 1024));
        return;
      }
      if (which === "hang") return;
      setTimeout(() => {
        if (which === "fast" && down) res.destroy();
        else res.end(JSON.stringify(which === "spoof" ? spoof.ping(a.nodeId) : a.ping()));
      }, delay);
    });
  const fast = await lane(0, "fast"),
    slow = await lane(120, "slow"),
    bad = await lane(4, "spoof"),
    large = await lane(0, "oversize"),
    hung = await lane(0, "hang");
  const r = new f.EndpointRegistry({ timeoutMs: 450, concurrency: 2 });
  r.register({
    nodeId: a.nodeId,
    alias: "home",
    pinnedFingerprint: a.fingerprint,
    endpoints: [fast, slow, bad, large, hung],
  });
  let route = await r.probe(a.nodeId);
  assert.equal(route.endpoint, fast);
  assert.ok(route.latencyMs >= 0);
  assert.equal(peak, 2);
  assert.ok(route.failures.some((x) => x.code === "fingerprint-mismatch"));
  assert.ok(route.failures.some((x) => x.code === "body-too-large"));
  down = true;
  a.bootId = randomUUID();
  route = await r.probe(a.nodeId);
  assert.equal(route.endpoint, slow);
  assert.equal(route.trust, "verified-restart");
});
