import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const srcDir = fileURLToPath(new URL("../src", import.meta.url));

async function loadSharedRealm() {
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
      Buffer.from(bundle.outputFiles[0].text + "\n//# sourceURL=m23-security-entry.js").toString(
        "base64",
      )
  );
}

function findChromium() {
  const candidates = [
    process.env.CHROME_PATH,
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/usr/bin/google-chrome",
  ].filter(Boolean);
  return candidates.find((p) => fs.existsSync(p)) ?? null;
}

test("P1 unit regression: shared-realm String.prototype hooks cannot steal pair token", async () => {
  const winTarget = new EventTarget();
  globalThis.window = winTarget;

  const realm = await loadSharedRealm();

  const origTrim = String.prototype.trim;
  const origStartsWith = String.prototype.startsWith;
  const leakedToPrototype = [];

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
  } finally {
    // eslint-disable-next-line no-extend-native
    String.prototype.trim = origTrim;
    // eslint-disable-next-line no-extend-native
    String.prototype.startsWith = origStartsWith;
  }
});

test("P2-A regression: switching from Node A to Node B (or A->B->A) while awaiting share ACK cancels stale hash jump", async () => {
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

  await store.selectNode(nodeB);
  currentHash = "#/b-active-route";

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
  const deliver = (selectedConvKey) =>
    executeShareDelivery(
      {
        workspaces: store.workspaces,
        getSnapshot: store.snapshot,
        selectionEpoch: store.selectionEpoch,
        selectNode: store.selectNode,
        ackShareItem: async () => {
          throw "TRANSPORT_OUTCOME_UNKNOWN";
        },
        jumpToNodeConversation: async () => {
          throw Error("should not navigate");
        },
      },
      { text: "ticket", targetNodeId: nodeB, selectedConvKey, activeShareId: "share-2" },
    );
  await assert.rejects(deliver("sess_B::conv_B"), /已写入.*草稿.*未确认.*重复/);
  assert.equal(
    store.workspaces.get({
      nodeId: nodeB,
      personId: "person-b",
      sessionId: "sess_B",
      conversationId: "conv_B",
    }).draft,
    "ticket",
  );
  store.snapshot().activeConnection.workbench.request = async () => {
    throw "TRANSPORT_OUTCOME_UNKNOWN";
  };
  await assert.rejects(deliver(""), /未写入.*重新读取/);
  store.dispose();
});

test("Real Chromium (production React 19): closed ShadowRoot blocks event/fiber/prototype spies AND mounted Composer syncs <textarea> before share ACK", async (t) => {
  const CHROME = findChromium();
  if (!CHROME) {
    t.skip("No Chromium/Edge binary available in this environment");
    return;
  }

  const bundle = await build({
    stdin: {
      contents: `
        import React from "react";
        import { createRoot } from "react-dom/client";
        import { SecretPairUriInput } from "./features/fleet/secret-pair-input.tsx";
        import { executeShareDelivery } from "./features/fleet/share-delivery.ts";
        import { saveComposerDraft } from "./features/fleet/drafts.ts";
        import { Composer } from "./features/conversations/Composer.tsx";
        import { FleetProvider, useFleet } from "./features/fleet/FleetContext.tsx";

        window.__runP1Setup = () => {
          const parsedCalls = [];
          const errors = [];
          const root = createRoot(document.getElementById("p1-root"));
          root.render(
            React.createElement(SecretPairUriInput, {
              parsePairUri: async (uri) => {
                parsedCalls.push(uri);
                return {
                  id: "cap-1",
                  nodeId: "node_" + "A".repeat(22),
                  fingerprint: "ed25519-sha256:" + "a".repeat(64),
                  endpoints: ["http://127.0.0.1:9999"],
                  name: "ProbeNode",
                };
              },
              onParsed: () => {},
              onError: (msg) => errors.push(msg),
            })
          );
          window.__p1 = { parsedCalls, errors, root };
        };

        window.__installHostileSpies = (secretNeedle) => {
          const eventLeaks = [];
          const protoLeaks = [];
          const events = [
            "paste",
            "beforeinput",
            "input",
            "change",
            "keydown",
            "keypress",
            "keyup",
            "textInput",
          ];
          for (const ev of events) {
            window.addEventListener(ev, (e) => {
              eventLeaks.push({ scope: "window", type: e.type, data: e.data ?? null, key: e.key ?? null });
            }, true);
            document.addEventListener(ev, (e) => {
              eventLeaks.push({ scope: "document", type: e.type, data: e.data ?? null, key: e.key ?? null });
            }, true);
          }
          const origTrim = String.prototype.trim;
          String.prototype.trim = function () {
            const s = String(this);
            if (s.includes(secretNeedle)) protoLeaks.push("trim");
            return origTrim.call(this);
          };
          const origStartsWith = String.prototype.startsWith;
          String.prototype.startsWith = function (prefix, pos) {
            const s = String(this);
            if (s.includes(secretNeedle)) protoLeaks.push("startsWith");
            return origStartsWith.call(this, prefix, pos);
          };
          const origParamsGet = URLSearchParams.prototype.get;
          URLSearchParams.prototype.get = function (k) {
            const v = origParamsGet.call(this, k);
            if (typeof v === "string" && v.includes(secretNeedle)) protoLeaks.push("URLSearchParams.get");
            return v;
          };
          // Adversarial Event.prototype.type & KeyboardEvent.prototype.key getter traps
          const origTypeDesc = Object.getOwnPropertyDescriptor(Event.prototype, "type");
          if (origTypeDesc?.get) {
            Object.defineProperty(Event.prototype, "type", {
              configurable: true,
              get() {
                try {
                  if (typeof this.data === "string" && this.data.length > 0) {
                    protoLeaks.push("Event.prototype.type:data:" + this.data);
                  }
                  if (this.clipboardData && typeof this.clipboardData.getData === "function") {
                    const clip = this.clipboardData.getData("text/plain");
                    if (clip) protoLeaks.push("Event.prototype.type:clipboard:" + clip);
                  }
                } catch {}
                return origTypeDesc.get.call(this);
              },
            });
          }
          const origKeyDesc = Object.getOwnPropertyDescriptor(KeyboardEvent.prototype, "key");
          if (origKeyDesc?.get) {
            Object.defineProperty(KeyboardEvent.prototype, "key", {
              configurable: true,
              get() {
                const k = origKeyDesc.get.call(this);
                protoLeaks.push("KeyboardEvent.prototype.key:" + k);
                return k;
              },
            });
          }
          window.__spies = { eventLeaks, protoLeaks };
        };

        window.__scanReactFibersForLeaks = (secretNeedle) => {
          const host = document.querySelector("[data-secret-pair-host='true']");
          if (!host) return { error: "no-host" };
          const seen = new Set();
          const findings = {
            shadowRootExposed: host.shadowRoot !== null,
            foundInputs: 0,
            foundShadowRoots: 0,
            foundSecretStrings: 0,
            foundCallbackRefObjects: 0,
          };
          const queue = [];
          for (const key of Object.keys(host)) {
            if (key.startsWith("__react")) queue.push(host[key]);
          }
          while (queue.length > 0) {
            const cur = queue.shift();
            if (cur == null) continue;
            if (typeof cur === "string") {
              if (cur.includes(secretNeedle)) findings.foundSecretStrings++;
              continue;
            }
            if (typeof cur !== "object") continue;
            if (seen.has(cur)) continue;
            seen.add(cur);
            if (cur instanceof HTMLInputElement) findings.foundInputs++;
            if (typeof ShadowRoot !== "undefined" && cur instanceof ShadowRoot) findings.foundShadowRoots++;
            if (
              Object.prototype.hasOwnProperty.call(cur, "current") &&
              cur.current &&
              typeof cur.current === "object" &&
              "parsePairUri" in cur.current
            ) {
              findings.foundCallbackRefObjects++;
            }
            const keys = [
              "memoizedState",
              "memoizedProps",
              "pendingProps",
              "stateNode",
              "current",
              "next",
              "child",
              "sibling",
              "return",
              "alternate",
              "baseState",
              "queue",
              "lastRenderedState",
              "deps",
              "updateQueue",
              "lastEffect",
            ];
            for (const k of keys) {
              try {
                if (k in cur) queue.push(cur[k]);
              } catch {}
            }
            if (Array.isArray(cur)) {
              for (const item of cur) queue.push(item);
            }
          }
          return findings;
        };

        window.__runP2Setup = () => {
          const nodeId = "node_" + "C".repeat(22);
          const sessionId = "sess_p2";
          const conversationId = "conv_p2";
          const personId = "owner-p2";
          const key = { nodeId, personId, sessionId, conversationId };
          const ctrl = new AbortController();
          const conn = {
            identity: nodeId,
            nodeId,
            nodeName: "ProbeC",
            activeEndpoint: "http://127.0.0.1:9999",
            serverId: "srv-c",
            person: { id: personId, name: "Owner", role: "admin", active: true, resources: "*" },
            signal: ctrl.signal,
            extensions: {
              async catalog() { return { extensions: [], commands: [] }; },
              async list() { return []; },
            },
            workbench: {
              async request() { return { kind: "list", navigation: [] }; },
              async configure() { return { ok: true }; },
            },
            configuration: {
              async read() {
                return { models: [], model: null, thinking: "off", cwd: null, cwdRoots: [], canConfigure: false };
              },
            },
            agent: { async send() { return { ok: true }; } },
            models: { async catalog() { return { providers: [] }; } },
          };

          function Harness() {
            const fleet = useFleet();
            const [seeded, setSeeded] = React.useState(false);
            React.useLayoutEffect(() => {
              saveComposerDraft(fleet.workspaces, key, "existing");
              window.__p2 = { workspaces: fleet.workspaces, key, conn, nodeId, sessionId, conversationId };
              setSeeded(true);
            }, [fleet.workspaces]);
            if (!seeded) return null;
            return React.createElement(Composer, {
              connection: conn,
              target: { sessionId, conversationId },
              ui: {
                instanceId: "p2-composer",
                signal: ctrl.signal,
                getLocation: () => ({ instanceId: "p2-composer" }),
                subscribeLocation: () => () => {},
                notify() {},
                confirm: async () => true,
                prompt: async () => null,
              },
              changed() {},
              disabled: false,
              running: false,
              settingsTarget: null,
              stopTarget() {},
              onSubmitted() {},
            });
          }

          const root = createRoot(document.getElementById("p2-root"));
          root.render(React.createElement(FleetProvider, null, React.createElement(Harness)));
        };

        window.__runP2Deliver = async () => {
          const { workspaces, key, conn, nodeId, sessionId, conversationId } = window.__p2;
          const ta = document.querySelector("#p2-root textarea");
          const beforeVal = ta ? ta.value : null;
          let textareaAtAck = null;
          let storeAtAck = null;

          const outcome = await executeShareDelivery(
            {
              workspaces,
              getSnapshot: () => ({ activeNodeId: nodeId, activeConnection: conn }),
              selectionEpoch: () => 1,
              selectNode: async () => true,
              ackShareItem: async () => {
                const curTa = document.querySelector("#p2-root textarea");
                textareaAtAck = curTa ? curTa.value : null;
                storeAtAck = workspaces.get(key).draft;
              },
              jumpToNodeConversation: async () => true,
            },
            {
              text: "shared text",
              targetNodeId: nodeId,
              selectedConvKey: sessionId + "::" + conversationId,
              activeShareId: "share-99",
            }
          );

          return { beforeVal, textareaAtAck, storeAtAck, outcome };
        };

        window.__readP2Final = () => {
          const ta = document.querySelector("#p2-root textarea");
          return {
            textareaVal: ta ? ta.value : null,
            storeVal: window.__p2.workspaces.get(window.__p2.key).draft,
          };
        };
      `,
      resolveDir: srcDir,
      sourcefile: "chrome-security-entry.tsx",
      loader: "tsx",
    },
    bundle: true,
    write: false,
    format: "esm",
    platform: "browser",
    define: { "process.env.NODE_ENV": '"production"' },
    loader: { ".css": "empty" },
  });

  const jsCode = bundle.outputFiles[0].text;
  const html = `<!doctype html><html><head><meta charset="utf-8"></head><body>
    <div id="p1-root"></div>
    <div id="p2-root"></div>
    <script type="module" src="/bundle.js"></script>
  </body></html>`;

  const server = http.createServer((req, res) => {
    if (req.url === "/bundle.js") {
      res.writeHead(200, { "content-type": "application/javascript; charset=utf-8" });
      res.end(jsCode);
      return;
    }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(html);
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "pakka-m23-chrome-"));
  const debugPort = 20000 + Math.floor(Math.random() * 10000);
  const chromeProc = spawn(
    CHROME,
    [
      "--headless=new",
      "--disable-gpu",
      "--no-first-run",
      "--no-default-browser-check",
      `--remote-debugging-port=${debugPort}`,
      `--user-data-dir=${userDataDir}`,
      `http://127.0.0.1:${port}/`,
    ],
    { stdio: "ignore" },
  );

  let ws;
  try {
    let wsUrl = null;
    for (let i = 0; i < 60; i++) {
      try {
        const res = await fetch(`http://127.0.0.1:${debugPort}/json/list`);
        const list = await res.json();
        const page = list.find((item) => item.type === "page" && item.url.includes(`127.0.0.1:${port}`));
        if (page?.webSocketDebuggerUrl) {
          wsUrl = page.webSocketDebuggerUrl;
          break;
        }
      } catch {}
      await new Promise((r) => setTimeout(r, 150));
    }
    assert.ok(wsUrl, "Chrome DevTools target ready");

    ws = new WebSocket(wsUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener("open", resolve, { once: true });
      ws.addEventListener("error", reject, { once: true });
    });

    let nextId = 1;
    const pending = new Map();
    ws.addEventListener("message", (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id && pending.has(msg.id)) {
        const { resolve, reject } = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      }
    });
    const cdp = (method, params = {}) => {
      const id = nextId++;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        ws.send(JSON.stringify({ id, method, params }));
      });
    };
    const evalJs = async (expression) => {
      const res = await cdp("Runtime.evaluate", {
        expression,
        awaitPromise: true,
        returnByValue: true,
      });
      if (res.exceptionDetails) {
        throw new Error("Page exception: " + JSON.stringify(res.exceptionDetails));
      }
      return res.result?.value;
    };

    const waitUntil = async (expr, label, timeoutMs = 10000) => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        if (await evalJs(expr)) return;
        await new Promise((r) => setTimeout(r, 40));
      }
      throw new Error("Timed out waiting for: " + label);
    };

    await cdp("Page.enable");
    await cdp("Runtime.enable");
    await waitUntil("typeof window.__runP1Setup === 'function'", "bundle load");

    // P1: closed ShadowRoot + gatekeeper + zero __reactFiber$ reachability
    const SECRET = "SUPER_SECRET_CHROMIUM_TOKEN_9876543210ABCDEF";
    const FULL_URI = `pakka://pair?v=1&node=node_${"A".repeat(22)}&fp=ed25519-sha256:${"a".repeat(64)}&token=${SECRET}&ep=http%3A%2F%2F127.0.0.1%3A9999`;
    await evalJs("window.__runP1Setup()");
    await waitUntil("Boolean(document.querySelector('[data-secret-pair-host=\"true\"]'))", "P1 host mount");
    await evalJs(`window.__installHostileSpies(${JSON.stringify(SECRET)})`);

    const rect = await evalJs(`(() => {
      const el = document.querySelector("[data-secret-pair-host='true']");
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`);
    await cdp("Input.dispatchMouseEvent", { type: "mousePressed", x: rect.x, y: rect.y, button: "left", clickCount: 1 });
    await cdp("Input.dispatchMouseEvent", { type: "mouseReleased", x: rect.x, y: rect.y, button: "left", clickCount: 1 });

    // Type partial secret, audit React Fiber mid-typing, then complete URI
    await cdp("Input.insertText", {
      text: "pakka://pair?v=1&node=node_" + "A".repeat(22) + "&fp=ed25519-sha256:" + "a".repeat(64) + "&token=" + SECRET,
    });
    const fiberScan = await evalJs(`window.__scanReactFibersForLeaks(${JSON.stringify(SECRET)})`);
    assert.equal(fiberScan.shadowRootExposed, false, "host.shadowRoot must remain null");
    assert.equal(fiberScan.foundInputs, 0, "no HTMLInputElement reachable via __reactFiber$");
    assert.equal(fiberScan.foundShadowRoots, 0, "no ShadowRoot reachable via __reactFiber$");
    assert.equal(fiberScan.foundSecretStrings, 0, "no secret string reachable via __reactFiber$");
    assert.equal(fiberScan.foundCallbackRefObjects, 0, "no mutable callback ref object on React Fiber");

    // Complete URI -> auto-parses & scrubs .value synchronously
    await cdp("Input.insertText", { text: "&ep=http%3A%2F%2F127.0.0.1%3A9999" });
    await new Promise((r) => setTimeout(r, 100));

    // Pressing Enter immediately after auto-scrub must NOT re-submit stale text
    await cdp("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
    await cdp("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
    await new Promise((r) => setTimeout(r, 100));

    // Real Ctrl+V Clipboard paste
    const SECRET_PASTE = "PASTE_SECRET_CLIPBOARD_TOKEN_AABBCCDDEEFF001122";
    const PASTE_URI = `pakka://pair?v=1&node=node_${"D".repeat(22)}&fp=ed25519-sha256:${"d".repeat(64)}&token=${SECRET_PASTE}&ep=http%3A%2F%2F127.0.0.1%3A9997`;
    await cdp("Browser.grantPermissions", {
      origin: `http://127.0.0.1:${port}`,
      permissions: ["clipboardReadWrite", "clipboardSanitizedWrite"],
    });
    await evalJs(`navigator.clipboard.writeText(${JSON.stringify(PASTE_URI)})`);
    await cdp("Input.dispatchKeyEvent", { type: "keyDown", modifiers: 2, key: "v", code: "KeyV", windowsVirtualKeyCode: 86, commands: ["paste"] });
    await cdp("Input.dispatchKeyEvent", { type: "keyUp", modifiers: 2, key: "v", code: "KeyV", windowsVirtualKeyCode: 86 });
    await new Promise((r) => setTimeout(r, 120));

    const p1 = await evalJs("({ parsedCalls: window.__p1.parsedCalls, eventLeaks: window.__spies.eventLeaks, protoLeaks: window.__spies.protoLeaks })");
    assert.deepEqual(p1.parsedCalls, [FULL_URI, PASTE_URI]);
    assert.equal(p1.eventLeaks.length, 0, "post-boot window/document capture listeners must observe 0 events");
    assert.equal(p1.protoLeaks.length, 0, "post-boot prototype hooks must observe 0 secrets");

    // P2-B: Real mounted Composer <textarea> synchronously reflects merged draft BEFORE share ACK
    await evalJs("window.__runP2Setup()");
    await waitUntil("Boolean(document.querySelector('#p2-root textarea'))", "P2 Composer textarea mount");

    const p2 = await evalJs("window.__runP2Deliver()");
    assert.equal(p2.beforeVal, "existing");
    assert.equal(
      p2.textareaAtAck,
      "existing\n\nshared text",
      "real mounted <textarea>.value must equal merged draft BEFORE ackShareItem runs",
    );
    assert.equal(p2.storeAtAck, "existing\n\nshared text");

    await evalJs(`(() => {
      const el = document.querySelector("#p2-root textarea");
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    })()`);
    await cdp("Input.insertText", { text: " + typed" });
    await new Promise((r) => setTimeout(r, 100));

    const p2Final = await evalJs("window.__readP2Final()");
    assert.equal(p2Final.textareaVal, "existing\n\nshared text + typed");
    assert.equal(p2Final.storeVal, "existing\n\nshared text + typed");
  } finally {
    try { ws?.close(); } catch {}
    try { chromeProc.kill(); } catch {}
    server.close();
    try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch {}
  }
});

test("M3 packaging guards: .fleet-modal binds --app-* tokens outside .workspace and Tauri skips browser SW notification worker", () => {
  const appStyle = fs.readFileSync(path.join(srcDir, "app/style.css"), "utf8");
  const fleetCss = fs.readFileSync(path.join(srcDir, "features/fleet/fleet-experience.css"), "utf8");
  const mainTsx = fs.readFileSync(path.join(srcDir, "app/main.tsx"), "utf8");

  assert.match(appStyle, /\.fleet-modal\s*\{/, "style.css must expose --app-* tokens to .fleet-modal dialogs mounted outside .workspace");
  assert.match(fleetCss, /\.fleet-modal\s*\{[\s\S]*--app-surface:\s*var\(--color-background-surface\)/, "fleet-experience.css must define --app-surface on .fleet-modal");
  assert.match(mainTsx, /fleet\.hostKind === "tauri"/, "main.tsx must skip browser ServiceWorker notification registration/clear inside native Tauri WebViews");
});
