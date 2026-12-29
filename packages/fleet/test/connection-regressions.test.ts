import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import * as f from "@pakka/gui-fleet";
import { identity, secret, server } from "./fixtures.ts";

const time = 1_800_000_000_000;
for (const offset of [-300_001, 300_001]) {
  test(`signed ping with ${offset} ms skew cannot authorize pairing`, async (t) => {
    const id = identity(),
      registry = new f.EndpointRegistry({ now: () => time });
    const manager = new f.FleetConnectionManager(registry, new f.MemoryTokenVault());
    let exchanges = 0;
    const ep = await server(t, (req, res) => {
      if (req.url === "/pakka-webui/ping")
        res.end(JSON.stringify(id.ping(id.nodeId, time + offset)));
      else {
        exchanges++;
        res.end("{}");
      }
    });
    await assert.rejects(
      manager.pair(f.serializePairUri({ ...id, token: secret(), endpoints: [ep] })),
    );
    assert.equal(exchanges, 0);
    assert.deepEqual(manager.connectedNodes(), []);
  });
}

test("cached route freshness is rechecked before sending exchange credentials", async (t) => {
  const id = identity();
  let now = time,
    exchanges = 0;
  const registry = new f.EndpointRegistry({ now: () => now, maxAgeMs: 100 });
  const ep = await server(t, (req, res) => {
    if (req.url === "/pakka-webui/ping") res.end(JSON.stringify(id.ping(id.nodeId, time)));
    else {
      exchanges++;
      res.end("{}");
    }
  });
  registry.register({ ...id, alias: "home", endpoints: [ep] });
  const manager = new f.FleetConnectionManager(registry, new f.MemoryTokenVault());
  await manager.connect(id.nodeId);
  now += 101;
  await assert.rejects(manager.exchange(id.nodeId, { kind: "session", token: secret() }), {
    code: "stale-ping",
  });
  assert.equal(exchanges, 0);
});

for (const change of ["restart", "serverId only"] as const) {
  test(`independent registry probe (${change}) invalidates cached RPC headers`, async (t) => {
    const id = identity(),
      registry = new f.EndpointRegistry(),
      vault = new f.MemoryTokenVault(),
      manager = new f.FleetConnectionManager(registry, vault);
    let serverId = "first-server";
    const headers: unknown[] = [];
    const ep = await server(t, (req, res) => {
      if (req.url === "/pakka-webui/ping") res.end(JSON.stringify({ ...id.ping(), serverId }));
      else {
        headers.push([req.method, req.headers["x-pakka-server"]]);
        res.end();
      }
    });
    registry.register({ ...id, alias: "home", endpoints: [ep] });
    await manager.connect(id.nodeId);
    await vault.storeToken(id.nodeId, secret(), Date.now() + 60_000, id.fingerprint, "owner");
    if (change === "restart") id.bootId = randomUUID();
    serverId = "second-server";
    await registry.probe(id.nodeId);
    const key = { nodeId: id.nodeId, sessionId: "s", conversationId: "c" };
    const results = await Promise.allSettled([
      manager.get(id.nodeId, "/pakka-webui/read"),
      manager.mutate(key, "r", "/pakka-webui/rpc", {}),
    ]);
    assert.deepEqual(headers, []);
    for (const result of results) {
      assert.equal(result.status, "rejected");
      assert.equal(result.reason.code, "stale-route");
    }
    assert.deepEqual(manager.workspaces.get(key).pendingReceipts, []);
  });
}

for (const restart of [true, false]) {
  test(`late probe cannot restore the old serverId (${restart ? "restart" : "same boot"})`, async (t) => {
    const id = identity(),
      primary = "https://primary.example",
      backup = "https://backup.example";
    const first = { ...id.ping(id.nodeId, time), serverId: "first-server" };
    let release!: (response: Response) => void;
    const delayed = new Promise<Response>((resolve) => {
      release = resolve;
    });
    let holdPrimary = false;
    const registry = new f.EndpointRegistry({
      now: () => time,
      fetch: async (url) => {
        if (url === `${primary}/pakka-webui/ping`)
          return holdPrimary ? delayed : Response.json(first);
        assert.equal(url, `${backup}/pakka-webui/ping`);
        return Response.json({ ...id.ping(id.nodeId, time), serverId: "second-server" });
      },
    });
    const vault = new f.MemoryTokenVault(async () => new Response());
    const transport = t.mock.method(vault, "fetchAuthorized");
    const manager = new f.FleetConnectionManager(registry, vault);
    registry.register({ ...id, alias: "home", endpoints: [primary, backup] });
    await manager.connect(id.nodeId, backup);
    await vault.storeToken(id.nodeId, secret(), Date.now() + 60_000, id.fingerprint, "owner");

    holdPrimary = true;
    const late = registry.probe(id.nodeId, backup);
    if (restart) id.bootId = randomUUID();
    const current = await registry.probe(id.nodeId, primary);
    assert.equal(current.ping.serverId, "second-server");
    assert.equal(current.ping.bootId, id.bootId);
    release(Response.json(first));
    const [lateResult] = await Promise.allSettled([late]);

    registry.assertCurrentRoute(id.nodeId, current);
    const key = { nodeId: id.nodeId, sessionId: "s", conversationId: "c" };
    await assert.rejects(manager.get(id.nodeId, "/pakka-webui/read"), { code: "stale-route" });
    await assert.rejects(manager.mutate(key, "r", "/pakka-webui/rpc", {}), { code: "stale-route" });
    assert.equal(transport.mock.callCount(), 0);
    assert.deepEqual(manager.workspaces.get(key).pendingReceipts, []);
    assert.equal(lateResult.status, "rejected");
    assert.equal(lateResult.reason.code, "probe-superseded");
  });
}

test("an unseen boot with an older signed timestamp cannot replace a newer boot", async () => {
  const id = identity();
  const unseen = id.ping(id.nodeId, time - 1);
  id.bootId = randomUUID();
  let ping = id.ping(id.nodeId, time);
  const registry = new f.EndpointRegistry({
    now: () => time,
    fetch: async () => Response.json(ping),
  });
  registry.register({ ...id, alias: "home", endpoints: ["https://primary.example"] });
  const current = await registry.probe(id.nodeId);
  ping = unseen;
  await assert.rejects(
    registry.probe(id.nodeId),
    (error) =>
      error instanceof f.ProbeError &&
      error.failures.some((failure) => failure.code === "stale-ping"),
  );
  registry.assertCurrentRoute(id.nodeId, current);
});

for (const restart of [false, true]) {
  test(`exchange crossing ping age limit with ${restart ? "a new" : "the same"} boot`, async (t) => {
    const id = identity(),
      token = secret(),
      expiresAt = Date.now() + 60_000;
    let now = time + 299_999;
    const registry = new f.EndpointRegistry({
      now: () => now,
      fetch: async () => Response.json(id.ping(id.nodeId, time)),
    });
    const vault = new f.MemoryTokenVault();
    const stores = t.mock.method(vault, "storeToken");
    const manager = new f.FleetConnectionManager(registry, vault, async (url, init) => {
      assert.equal(url, "http://localhost/pakka-webui/token-exchange");
      assert.equal(init?.method, "POST");
      if (restart) {
        id.bootId = randomUUID();
        await manager.connect(id.nodeId);
      }
      now = time + 300_001;
      return Response.json({
        kind: "pakka.token.issued",
        nodeId: id.nodeId,
        fingerprint: id.fingerprint,
        bootId: id.bootId,
        serverId: id.bootId,
        sessionToken: token,
        expiresAt,
        person: { id: "owner", name: "Owner", role: "admin", active: true, resources: "*" },
      });
    });
    registry.register({ ...id, alias: "home", endpoints: ["http://localhost"] });
    await manager.connect(id.nodeId);
    const exchange = manager.exchange(id.nodeId, { kind: "pair", token: secret() });
    if (restart) {
      await assert.rejects(exchange, { code: "stale-route" });
      assert.equal(stores.mock.callCount(), 0);
    } else {
      await exchange;
      assert.deepEqual(
        stores.mock.calls.map((call) => call.arguments),
        [[id.nodeId, token, expiresAt, id.fingerprint, "owner"]],
      );
    }
  });
}

test("a signed ping inspected before restart cannot revive a retired boot", async () => {
  const id = identity(),
    verifier = new f.TofuVerifier(),
    original = id.ping();
  await verifier.verify(id.nodeId, original);
  const late = await verifier.inspect(id.nodeId, original);
  id.bootId = randomUUID();
  assert.equal(await verifier.verify(id.nodeId, id.ping()), "verified-restart");
  assert.throws(() => late.commit(), { code: "retired-boot" });
  await assert.rejects(verifier.verify(id.nodeId, original), { code: "retired-boot" });
  assert.equal(await verifier.verify(id.nodeId, id.ping()), "verified");
  // Reconfirming the same fingerprint must preserve boot history.
  verifier.approveFingerprintRotation(id.nodeId, id.fingerprint);
  await assert.rejects(verifier.verify(id.nodeId, original), { code: "retired-boot" });
});

test("freshness window includes both boundaries and rechecks the signed timestamp at commit", async () => {
  let now = time;
  const id = identity(),
    verifier = new f.TofuVerifier(undefined, { now: () => now, maxAgeMs: 100 });
  const candidate = await verifier.inspect(id.nodeId, id.ping(id.nodeId, time - 100));
  assert.equal(candidate.commit(), "pinned");
  assert.equal(await verifier.verify(id.nodeId, id.ping(id.nodeId, time + 100)), "verified");
  now++;
  assert.throws(() => candidate.commit(), { code: "stale-ping" });
});

test("boot history stays bounded without evicting a still-replayable boot on rapid restarts", async () => {
  let now = time;
  const id = identity(),
    verifier = new f.TofuVerifier(undefined, { now: () => now, maxAgeMs: 100 });
  const ping = () => id.ping(id.nodeId, now);
  const original = ping();
  await verifier.verify(id.nodeId, original);
  for (let i = 0; i < 64; i++) {
    id.bootId = randomUUID();
    assert.equal(await verifier.verify(id.nodeId, ping()), "verified-restart");
  }
  id.bootId = randomUUID();
  await assert.rejects(verifier.verify(id.nodeId, ping()), { code: "boot-history-full" });
  await assert.rejects(verifier.verify(id.nodeId, original), { code: "retired-boot" });
  now += 201;
  assert.equal(await verifier.verify(id.nodeId, ping()), "verified-restart");
});

test("authenticated loopback read and mutation bind exchange person and current route identity", async (t) => {
  const id = identity(),
    token = secret(),
    personId = randomUUID();
  const manager = new f.FleetConnectionManager(new f.EndpointRegistry(), new f.MemoryTokenVault());
  const seen: string[] = [];
  const endpoint = await server(t, (req, res) => {
    if (req.url === "/pakka-webui/ping") return res.end(JSON.stringify(id.ping()));
    if (req.url === "/pakka-webui/token-exchange")
      return res.end(
        JSON.stringify({
          kind: "pakka.token.issued",
          nodeId: id.nodeId,
          bootId: id.bootId,
          serverId: id.bootId,
          sessionToken: token,
          expiresAt: Date.now() + 60_000,
          fingerprint: id.fingerprint,
          person: { id: personId, active: true, role: "admin", resources: "*", name: "Test" },
        }),
      );
    seen.push(req.method!);
    const h = req.headers;
    res.statusCode =
      h["x-pakka-person"] === personId &&
      h["x-pakka-server"] === id.bootId &&
      h["x-pakka-node"] === id.nodeId &&
      h.authorization === `Bearer ${token}`
        ? 200
        : 403;
    res.end();
  });
  await manager.pair(f.serializePairUri({ ...id, token: secret(), endpoints: [endpoint] }));
  id.bootId = randomUUID();
  await manager.connect(id.nodeId);
  const key = { nodeId: id.nodeId, sessionId: "s", conversationId: "c" };
  const read = await manager.get(id.nodeId, "/pakka-webui/read");
  const write = await manager.mutate(key, "r", "/pakka-webui/rpc", {});
  assert.deepEqual(seen, ["GET", "POST"]);
  assert.deepEqual([read.status, write.status], [200, 200]);
});

test("stale workspace save cannot release or resurrect an unknown receipt", async (t) => {
  const id = identity(),
    vault = new f.MemoryTokenVault(),
    registry = new f.EndpointRegistry();
  let posts = 0;
  const ep = await server(t, (req, res) => {
    if (req.method === "POST") {
      posts++;
      res.destroy();
    } else res.end(JSON.stringify(id.ping()));
  });
  registry.register({ ...id, alias: "one", endpoints: [ep] });
  const manager = new f.FleetConnectionManager(registry, vault);
  await manager.connect(id.nodeId);
  await vault.storeToken(id.nodeId, secret(), Date.now() + 60_000, id.fingerprint, "owner");
  const key = { nodeId: id.nodeId, sessionId: "s", conversationId: "c" };
  const send = () => manager.mutate(key, "r", "/pakka-webui/rpc", {});
  const stale = manager.workspaces.get(key);
  await assert.rejects(send(), { code: "unknown" });
  await assert.rejects(send(), { code: "receipt-unresolved" });
  manager.workspaces.set(key, { ...stale, draft: "after drop" });
  await assert.rejects(send(), { code: "receipt-unresolved" });
  assert.equal(posts, 1);
  const withReceipt = manager.workspaces.get(key);
  manager.workspaces.resolveReceipt(key, "r");
  manager.workspaces.set(key, withReceipt);
  assert.deepEqual(manager.workspaces.get(key).pendingReceipts, []);
});

test("truncated HTTP response after headers fails over on GET only", async (t) => {
  const id = identity(),
    registry = new f.EndpointRegistry(),
    vault = new f.MemoryTokenVault();
  const requests: string[] = [];
  const lane = (primary: boolean) =>
    server(t, (req, res) => {
      if (req.url === "/pakka-webui/ping") {
        res.end(JSON.stringify(id.ping()));
        return;
      }
      requests.push(`${primary ? "primary" : "backup"}/${req.method}`);
      if (primary) {
        res.writeHead(200, { "Content-Length": 512 });
        res.write("incomplete", () => setTimeout(() => res.destroy(), 30));
      } else res.end("complete");
    });
  const primary = await lane(true),
    backup = await lane(false);
  registry.register({ ...id, alias: "one", endpoints: [primary, backup] });
  const manager = new f.FleetConnectionManager(registry, vault);
  await manager.connect(id.nodeId, backup);
  await vault.storeToken(id.nodeId, secret(), Date.now() + 60_000, id.fingerprint, "owner");
  const path = "/pakka-webui/rpc";
  const recovered = await manager.get(id.nodeId, path);
  assert.equal(await recovered.text(), "complete");
  assert.equal(recovered.url, backup + path);
  await manager.connect(id.nodeId, backup);
  const key = { nodeId: id.nodeId, sessionId: "s", conversationId: "c" };
  await assert.rejects(manager.mutate(key, "r", path, {}), { code: "unknown" });
  await assert.rejects(manager.mutate(key, "r", path, {}), { code: "receipt-unresolved" });
  assert.deepEqual(requests, ["primary/GET", "backup/GET", "primary/POST"]);
});

test("same event ID is independent per session and conversation, including node-wide notices", () => {
  const inbox = new f.GlobalAttentionInbox();
  const targets = [
    { nodeId: "n" },
    { nodeId: "n", sessionId: "s", conversationId: "1" },
    { nodeId: "n", sessionId: "s", conversationId: "2" },
    { nodeId: "n", sessionId: "t", conversationId: "1" },
  ];
  const publish = (target: f.AttentionTarget) =>
    inbox.publish({ target, id: "dup", title: "Report", kind: "plugin-report" });
  for (const target of targets) publish(target);
  assert.equal(inbox.unreadCount("n"), 4);
  inbox.markRead(targets[1]!, "dup");
  publish(targets[1]!);
  inbox.dismiss(targets[2]!, "dup");
  assert.deepEqual(
    inbox
      .items()
      .filter((i) => i.read)
      .map((i) => i.target),
    [targets[1]],
  );
  assert.deepEqual(
    inbox
      .items()
      .filter((i) => !i.read)
      .map((i) => i.target),
    [targets[3], targets[0]],
  );
});
