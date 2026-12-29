import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import * as f from "@pakka/gui-fleet";
import { identity, secret, server } from "./fixtures.ts";

test("node switch preserves composite workspaces, same request ID and attention event ID across nodes", async (t) => {
  const registry = new f.EndpointRegistry(),
    vault = new f.MemoryTokenVault(),
    manager = new f.FleetConnectionManager(registry, vault);
  const a = identity(),
    b = identity();
  for (const node of [a, b]) {
    const endpoint = await server(t, (_, res) => res.end(JSON.stringify(node.ping())));
    registry.register({ nodeId: node.nodeId, alias: "home", endpoints: [endpoint] });
    await manager.connect(node.nodeId);
  }
  const key = { nodeId: a.nodeId, sessionId: "session", conversationId: "conv" },
    other = { ...key, nodeId: b.nodeId };
  const state = {
    draft: "私有草稿",
    openTabs: ["preview"],
    scrollAnchor: "item32",
    pendingReceipts: [{ requestId: "r1", outcome: "unknown" as const }],
  };
  manager.workspaces.set(key, state);
  manager.workspaces.record(key, state.pendingReceipts[0]!);
  manager.focus(b.nodeId);
  assert.equal(manager.focusedNodeId, b.nodeId);
  assert.equal(manager.connectedNodes().length, 2);
  assert.equal(manager.workspaces.get(other).draft, "");
  assert.equal(manager.workspaces.get({ ...key, sessionId: "different" }).draft, "");
  manager.workspaces.set(other, { ...state, draft: "B edit" });
  manager.focus(a.nodeId);
  assert.deepEqual(manager.workspaces.get(key), state);
  for (const target of [key, other])
    manager.inbox.publish({ id: "one", kind: "plugin-report", title: "Report", target });
  manager.inbox.markRead(key, "one");
  assert.equal(manager.inbox.unreadCount(a.nodeId), 0);
  assert.equal(manager.inbox.unreadCount(b.nodeId), 1);
  assert.deepEqual(manager.inbox.items(b.nodeId)[0]?.target, other);
  manager.inbox.dismiss(other, "one");
  assert.equal(manager.inbox.items(b.nodeId).length, 0);
  a.bootId = randomUUID();
  await manager.connect(a.nodeId);
  assert.equal(manager.inbox.items(a.nodeId).filter((x) => x.kind === "node-restarted").length, 1);
});
test("workspace drafts and receipts include person, with an empty default for legacy callers", () => {
  const store = new f.WorkspaceStore();
  const key = { nodeId: "n", sessionId: "s", conversationId: "c" };
  store.set(key, { draft: "legacy", openTabs: [], scrollAnchor: null });
  store.record(key, { requestId: "id", outcome: "unknown" });
  const legacy = { ...key, personId: "" };
  assert.deepEqual(store.get(legacy), store.get(key));
  const other = { ...key, personId: "reader" };
  assert.equal(store.get(other).draft, "");
  assert.deepEqual(store.get(other).pendingReceipts, []);
});
test("Bearer path failover retries GET, preserves unknown mutation without replay, emits auth-expired on 401", async (t) => {
  const id = identity(),
    token = secret(),
    registry = new f.EndpointRegistry(),
    vault = new f.MemoryTokenVault(),
    manager = new f.FleetConnectionManager(registry, vault);
  let down = false,
    writes = 0,
    expired = false;
  const lane = async (delay: number) =>
    server(t, (req, res) => {
      if (!delay && down && req.url !== "/pakka-webui/ping") {
        res.destroy();
        return;
      }
      if (req.url === "/pakka-webui/ping") {
        setTimeout(() => res.end(JSON.stringify(id.ping())), delay);
        return;
      }
      if (req.url === "/pakka-webui/token-exchange") {
        assert.equal(req.method, "POST");
        assert.equal(req.headers.authorization, undefined);
        res.end(
          JSON.stringify({
            kind: "pakka.token.issued",
            nodeId: id.nodeId,
            bootId: id.bootId,
            serverId: id.bootId,
            person: { id: "owner", active: true, role: "admin", resources: "*", name: "Owner" },
            sessionToken: token,
            expiresAt: Date.now() + 60000,
            fingerprint: id.fingerprint,
          }),
        );
        return;
      }
      assert.equal(req.headers.authorization, `Bearer ${token}`);
      if (req.method === "POST") {
        writes++;
        down = true;
        res.destroy();
        return;
      }
      res.statusCode = expired ? 401 : 200;
      res.end("read");
    });
  const fast = await lane(0),
    slow = await lane(80);
  registry.register({ nodeId: id.nodeId, alias: "NAS", endpoints: [fast, slow] });
  await manager.connect(id.nodeId);
  const person = await manager.exchange(id.nodeId, { kind: "pair", token: secret() });
  assert.equal(person.id, "owner");
  assert.ok(!JSON.stringify(person).includes(token));
  const key = { nodeId: id.nodeId, sessionId: "s", conversationId: "c" };
  await assert.rejects(manager.mutate(key, "r0", "/pakka-webui/rpc", { op: "send" }), {
    code: "unknown",
  });
  assert.equal(writes, 1);
  assert.deepEqual(manager.workspaces.get(key).pendingReceipts, [
    { requestId: "r0", outcome: "unknown" },
  ]);
  const result = await manager.get(id.nodeId, "/pakka-webui/test");
  assert.equal(await result.text(), "read");
  expired = true;
  assert.equal((await manager.get(id.nodeId, "/pakka-webui/test")).status, 401);
  assert.equal(manager.inbox.items(id.nodeId)[0]?.kind, "auth-expired");
});
