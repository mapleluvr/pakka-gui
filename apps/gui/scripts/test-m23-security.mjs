import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";

async function loadSharedRealm() {
  const srcDir = fileURLToPath(new URL("../src", import.meta.url));
  const bundle = await build({
    stdin: {
      contents: `
        export * from "./features/fleet/secret-pair-input.tsx";
        export * from "./features/fleet/fleet-store.ts";
        export * from "./features/fleet/FleetUiContext.tsx";
        export * from "./features/fleet/share-delivery.ts";
        export * from "./features/fleet/drafts.ts";
      `,
      resolveDir: srcDir,
      sourcefile: "m23-security-entry.ts",
      loader: "ts",
    },
    bundle: true,
    write: false,
    format: "esm",
    platform: "browser",
  });
  return import(
    "data:text/javascript;base64," +
      Buffer.from(bundle.outputFiles[0].text + "\n//# sourceURL=m23-security-entry.js").toString("base64")
  );
}

test("P1 regression: shared-realm String.prototype hooks and late window listeners cannot steal pair token", async () => {
  const winTarget = new EventTarget();
  globalThis.window = winTarget;

  const realm = await loadSharedRealm();

  // Simulate an untrusted or curious UI plugin installing prototype hooks AFTER app boot
  const origTrim = String.prototype.trim;
  const origStartsWith = String.prototype.startsWith;
  const leakedToPrototype = [];
  const leakedToWindowCapture = [];

  // eslint-disable-next-line no-extend-native
  String.prototype.trim = function patchedTrim() {
    leakedToPrototype.push(String(this));
    return origTrim.call(this);
  };
  // eslint-disable-next-line no-extend-native
  String.prototype.startsWith = function patchedStartsWith(search, pos) {
    leakedToPrototype.push(String(this));
    return origStartsWith.call(this, search, pos);
  };
  winTarget.addEventListener(
    "paste",
    (ev) => {
      leakedToWindowCapture.push(ev);
    },
    true,
  );

  const SECRET = "TOP_SECRET_ONE_TIME_PAIR_TOKEN_1234567890abc";
  const rawUri = `  pakka://pair?v=1&node=node_${"A".repeat(22)}&fp=ed25519-sha256:${"a".repeat(64)}&token=${SECRET}&ep=https%3A%2F%2Fnode.test  `;
  let bridgeReceived = "";

  try {
    const res = await realm.consumeSecretPairInput(rawUri, async (cleanUri) => {
      bridgeReceived = cleanUri;
      return {
        id: "cap-1",
        nodeId: "node_" + "A".repeat(22),
        fingerprint: "ed25519-sha256:" + "a".repeat(64),
        endpoints: ["https://node.test"],
        name: "Alpha",
      };
    });

    assert.equal(res.matched, true);
    assert.ok(bridgeReceived.includes(SECRET), "hardened bridge receives intact URI");
    assert.equal(
      leakedToPrototype.some((s) => s.includes(SECRET)),
      false,
      "String.prototype hooks must never observe the pairing secret",
    );
    assert.equal(leakedToWindowCapture.length, 0);
  } finally {
    // eslint-disable-next-line no-extend-native
    String.prototype.trim = origTrim;
    // eslint-disable-next-line no-extend-native
    String.prototype.startsWith = origStartsWith;
  }
});

test("P2-A regression: switching from Node A to Node B while awaiting share ACK cancels stale hash jump to Node A", async () => {
  const { FleetStore, createNodeJumpCoordinator, executeShareDelivery } =
    await loadSharedRealm();

  const nodeA = "node_" + "A".repeat(21) + "A";
  const nodeB = "node_" + "B".repeat(21) + "A";
  const fpA = "ed25519-sha256:" + "1".repeat(64);
  const fpB = "ed25519-sha256:" + "2".repeat(64);

  let releaseAck;
  const ackBarrier = new Promise((resolve) => {
    releaseAck = resolve;
  });

  const rosterData = JSON.stringify([
    {
      nodeId: nodeA,
      displayName: "Node-A",
      alias: "",
      endpoints: ["https://a.test"],
      pinnedFingerprint: fpA,
      lastEndpoint: "https://a.test",
      lastProtocol: null,
      lastSummary: null,
      addedAt: 1,
    },
    {
      nodeId: nodeB,
      displayName: "Node-B",
      alias: "",
      endpoints: ["https://b.test"],
      pinnedFingerprint: fpB,
      lastEndpoint: "https://b.test",
      lastProtocol: null,
      lastSummary: null,
      addedAt: 2,
    },
  ]);
  const memoryRoster = new Map([["pakka.gui.fleet.v1", rosterData]]);
  const storage = {
    getItem: (k) => memoryRoster.get(k) ?? null,
    setItem: (k, v) => memoryRoster.set(k, v),
  };

  const host = {
    async ping(ep) {
      const isA = ep.includes("a.test");
      return [
        {
          kind: "pakka.node.ping",
          schema: 1,
          nodeId: isA ? nodeA : nodeB,
          bootId: "00000000-0000-4000-8000-000000000001",
          fingerprint: isA ? fpA : fpB,
          publicKey: "A".repeat(59) + "=",
          signature: "A".repeat(86),
          timestamp: Date.now(),
          serverId: isA ? "srv-a" : "srv-b",
          displayName: isA ? "Node-A" : "Node-B",
          protocol: {
            pocketVersion: 3,
            pocketMin: 3,
            pocketMax: 3,
            webuiServiceApi: 7,
            extensionRpcApi: 3,
            uiApiSupported: [1, 2],
          },
          summary: { personalMode: true, extensionCount: 0 },
        },
        "VerifiedMatch",
      ];
    },
    async shareAck() {
      await ackBarrier;
    },
    async shareDrain() {
      return [];
    },
  };

  const mockConnect = async (_ep, signal, _onUnauth, opts) => ({
    identity: opts.nodeId,
    nodeId: opts.nodeId,
    nodeName: opts.nodeName,
    activeEndpoint: opts.activeEndpoint,
    serverId: opts.nodeId === nodeA ? "srv-a" : "srv-b",
    person: {
      id: opts.nodeId === nodeA ? "person-a" : "person-b",
      name: "Owner",
      role: "admin",
      active: true,
      resources: "*",
    },
    signal,
    workbench: {
      async request() {
        return { kind: "list", navigation: [] };
      },
    },
  });

  const store = new FleetStore({ kind: "tauri", host }, storage, mockConnect);
  await store.selectNode(nodeA);

  let currentHash = "#/plugins/conversations/workspace";
  const coordinator = createNodeJumpCoordinator({
    getSnapshot: store.snapshot,
    selectionEpoch: store.selectionEpoch,
    selectNode: store.selectNode,
    getHash: () => currentHash,
    setHash: (next) => {
      currentHash = next;
    },
  });

  // Start delivering share to Node A while ACK is suspended
  const deliveryPromise = executeShareDelivery(
    {
      workspaces: store.workspaces,
      getSnapshot: store.snapshot,
      selectionEpoch: store.selectionEpoch,
      selectNode: store.selectNode,
      ackShareItem: store.ackShareItem,
      jumpToNodeConversation: coordinator.jumpToNodeConversation,
    },
    {
      text: "shared-for-node-A",
      targetNodeId: nodeA,
      selectedConvKey: "sess_A::conv_A",
      activeShareId: "share-1",
    },
  );

  // User switches active node to Node B before ACK finishes
  await store.selectNode(nodeB);
  currentHash = "#/b-active-route";

  // Release delayed ACK for Node A
  releaseAck();
  const outcome = await deliveryPromise;

  assert.equal(outcome.acknowledged, true);
  assert.equal(outcome.navigated, false, "stale navigation to Node A must be cancelled");
  assert.equal(store.snapshot().activeNodeId, nodeB, "active node must remain Node B");
  assert.equal(
    currentHash,
    "#/b-active-route",
    "Node B hash must NOT be overwritten with Node A session/conversation",
  );
  assert.equal(
    store.workspaces.get({
      nodeId: nodeA,
      personId: "person-a",
      sessionId: "sess_A",
      conversationId: "conv_A",
    }).draft,
    "shared-for-node-A",
  );
  store.dispose();
});

test("P2-B regression: delivering share into an already-mounted conversation updates live editor draft before ACK and survives subsequent typing", async () => {
  const [{ WorkspaceStore }, realm] = await Promise.all([
    import("@pakka/gui-fleet"),
    loadSharedRealm(),
  ]);

  const workspaces = new WorkspaceStore();
  const key = {
    nodeId: "node_" + "C".repeat(21) + "A",
    personId: "owner-1",
    sessionId: "sess_open",
    conversationId: "conv_open",
  };

  // Simulate an already-mounted ScopedComposer holding "existing"
  let editorState = "existing";
  realm.saveComposerDraft(workspaces, key, editorState);
  const unsubscribe = realm.subscribeComposerDraft(workspaces, key, (next) => {
    editorState = next;
    // Simulate Composer's useLayoutEffect syncing state back
    realm.saveComposerDraft(workspaces, key, editorState);
  });

  let editorAtAckMoment = "";
  const ctrl = new AbortController();

  try {
    const outcome = await realm.executeShareDelivery(
      {
        workspaces,
        getSnapshot: () => ({
          activeNodeId: key.nodeId,
          activeConnection: {
            nodeId: key.nodeId,
            person: { id: key.personId, name: "Owner", role: "admin", active: true, resources: "*" },
            signal: ctrl.signal,
            workbench: {
              async request() {
                return { kind: "list", navigation: [] };
              },
            },
          },
        }),
        selectionEpoch: () => 1,
        selectNode: async () => true,
        ackShareItem: async () => {
          editorAtAckMoment = editorState;
        },
        jumpToNodeConversation: async () => true,
      },
      {
        text: "shared text",
        targetNodeId: key.nodeId,
        selectedConvKey: `${key.sessionId}::${key.conversationId}`,
        activeShareId: "share-live-1",
      },
    );

    assert.equal(outcome.acknowledged, true);
    assert.equal(
      editorAtAckMoment,
      "existing\n\nshared text",
      "mounted editor must already hold merged draft BEFORE share ACK executes",
    );

    // Simulate user typing further characters in the mounted editor
    editorState = `${editorState} + user follow-up`;
    realm.saveComposerDraft(workspaces, key, editorState);

    assert.equal(
      realm.composerDraft(workspaces, key),
      "existing\n\nshared text + user follow-up",
      "subsequent editor keystrokes must preserve shared text rather than overwriting it",
    );
  } finally {
    unsubscribe();
    ctrl.abort();
  }
});
