import test from "node:test";
import assert from "node:assert/strict";
import * as fleet from "@pakka/gui-fleet";
import { entry, identity, secret, server } from "./fixtures.ts";

test("pair authenticates selected endpoint before spending code; remote uiApi 99 is isolated from core and sibling", async (t) => {
  const node = identity(),
    attacker = identity(),
    session = secret(),
    code = secret();
  let spoofed = true,
    exchangeCount = 0;
  const endpoint = await server(t, (req, res) => {
    if (req.url === "/pakka-webui/ping") {
      res.end(JSON.stringify(spoofed ? attacker.ping(node.nodeId) : node.ping()));
      return;
    }
    if (req.url === "/pakka-webui/token-exchange") {
      exchangeCount++;
      let body = "";
      req.on("data", (part) => (body += part));
      req.on("end", () => {
        assert.deepEqual(JSON.parse(body), { kind: "pair", token: code });
        res.end(
          JSON.stringify({
            kind: "pakka.token.issued",
            sessionToken: session,
            expiresAt: Date.now() + 60000,
            nodeId: node.nodeId,
            bootId: node.bootId,
            serverId: node.bootId,
            fingerprint: node.fingerprint,
            person: { id: "owner", name: "Owner", role: "admin", active: true, resources: "*" },
          }),
        );
      });
      return;
    }
    assert.equal(req.url, "/pakka-webui/modpack");
    assert.equal(req.headers.authorization, `Bearer ${session}`);
    res.end(
      JSON.stringify({
        kind: "pakka.node.modpack",
        schema: 1,
        nodeId: node.nodeId,
        bootId: node.bootId,
        serverId: node.bootId,
        extensions: [entry(), { ...entry(99), id: "future" }],
      }),
    );
  });
  const registry = new fleet.EndpointRegistry(),
    manager = new fleet.FleetConnectionManager(registry, new fleet.MemoryTokenVault());
  const uri = fleet.serializePairUri({ ...node, token: code, endpoints: [endpoint] });
  await assert.rejects(manager.pair(uri), { code: "fingerprint-mismatch" });
  assert.equal(exchangeCount, 0);
  spoofed = false;
  await manager.pair(uri);
  assert.equal(exchangeCount, 1);
  const m = await manager.modpack(node.nodeId);
  const result = new fleet.ModpackNegotiator().negotiate(m, node.ping().protocol);
  assert.equal(result.core.version, 3);
  assert.deepEqual(
    result.extensions.map((e) => e.verdict),
    ["compatible", "degraded-ui-unsupported"],
  );
  assert.equal(manager.focusedNodeId, node.nodeId);
});

test("changing a disconnected node key requires new credentials before any Bearer request", async (t) => {
  const a = identity(),
    b = identity(),
    token = secret();
  let rotated = false,
    authorized = 0;
  const endpoint = await server(t, (req, res) => {
    if (req.url === "/pakka-webui/ping") {
      res.end(JSON.stringify(rotated ? b.ping(a.nodeId) : a.ping()));
      return;
    }
    if (req.headers.authorization) authorized++;
    res.end("ok");
  });
  const registry = new fleet.EndpointRegistry(),
    vault = new fleet.MemoryTokenVault();
  registry.register({ nodeId: a.nodeId, alias: "node", endpoints: [endpoint] });
  const manager = new fleet.FleetConnectionManager(registry, vault);
  await manager.connect(a.nodeId);
  await vault.storeToken(a.nodeId, token, Date.now() + 60000, a.fingerprint, "owner");
  manager.disconnect(a.nodeId);
  rotated = true;
  registry.approveFingerprintRotation(a.nodeId, b.fingerprint);
  await manager.connect(a.nodeId);
  await assert.rejects(manager.get(a.nodeId, "/pakka-webui/resource"), { code: "auth-expired" });
  assert.equal(authorized, 0);
});
