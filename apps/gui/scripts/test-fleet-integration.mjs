import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { POCKET_MAX_BYTES } from "@pakka/protocol/pocket";

async function load(path, options = {}) {
  const bundle = await build({
    entryPoints: [fileURLToPath(new URL("../src/" + path, import.meta.url))],
    bundle: true,
    write: false,
    format: "esm",
    platform: "browser",
    ...options,
  });
  return import(
    "data:text/javascript;base64," +
      Buffer.from(bundle.outputFiles[0].text + "\n//# sourceURL=" + path).toString("base64")
  );
}
const nodeId = "node_" + "A".repeat(22);
const origin = "https://node.test";
const person = { id: "reader", name: "Reader", role: "admin", resources: "*", active: true };
function rpcHost() {
  const calls = [];
  return {
    calls,
    async request(node, method, path, body, identity) {
      calls.push({ node, method, path, identity });
      const req = JSON.parse(body),
        results = {
          hello: { kind: "hello", sessionId: "s", versions: [3], person, nodeId },
          capabilities: {
            kind: "capabilities",
            capabilities: { services: 7, workbench: 3, extensions: 3, features: [] },
          },
          "people.settings": {
            kind: "people-settings",
            settings: { version: 0, mode: "personal", canManage: false, devices: [] },
          },
          list: { kind: "list", conversations: [] },
        };
      return {
        status: 200,
        bytes: new TextEncoder().encode(
          JSON.stringify({
            ...("api" in req ? { api: req.api } : { version: 3 }),
            requestId: req.requestId,
            serverId: "boot",
            result: results[req.command.op],
          }),
        ),
      };
    },
  };
}
test("all clients use host RPC after cross-origin hello with immutable binding", async () => {
  globalThis.location = new URL("https://gui.test");
  globalThis.window = Object.assign(new EventTarget(), { setInterval, clearInterval });
  const host = rpcHost(),
    life = new AbortController();
  try {
    const { connectPakka } = await load("integrations/pakka/connection.ts");
    const connection = await connectPakka(origin, life.signal, assert.fail, {
      nodeId,
      nodeName: "Node",
      activeEndpoint: origin,
      host,
    });
    await connection.workbench.request({ op: "list" });
    await connection.extensions.list().catch(() => {}); // Fixture has no extension result; the bound request must still arrive.
    assert.deepEqual(
      host.calls.map((c) => c.path),
      [
        "/pakka-webui/rpc",
        "/pakka-webui/services",
        "/pakka-webui/services",
        "/pakka-webui/rpc",
        "/pakka-webui/extensions/rpc",
      ],
    );
    assert.deepEqual(host.calls[0].identity, { nodeId });
    for (const c of host.calls.slice(1))
      assert.deepEqual(c.identity, { nodeId, serverId: "boot", personId: "reader" });
  } finally {
    life.abort();
    delete globalThis.location;
    delete globalThis.window;
  }
});
test("one login can check the same conversation from two clients without sharing a selection or replaying a write", async (t) => {
  globalThis.location = new URL("https://gui.test");
  globalThis.window = Object.assign(new EventTarget(), { setInterval, clearInterval });
  const life = new AbortController();
  t.after(() => {
    life.abort();
    delete globalThis.location;
    delete globalThis.window;
  });
  const host = rpcHost();
  const base = host.request;
  const issued = [];
  host.request = async (node, method, path, body, identity) => {
    if (path !== "/pakka-webui/extensions/rpc") return base(node, method, path, body, identity);
    assert.deepEqual(identity, { nodeId, serverId: "boot", personId: "reader" });
    const { command, requestId, version } = JSON.parse(body);
    issued.push(command);
    const denied = command.op === "call";
    const failure = {
      code: denied ? "CONFLICT" : "UNKNOWN",
      outcome: denied ? "denied" : "unknown",
      message: "fixture",
    };
    return {
      status: denied ? 409 : 503,
      bytes: new TextEncoder().encode(
        JSON.stringify({ requestId, version, serverId: "boot", error: failure }),
      ),
    };
  };
  const { connectPakka } = await load("integrations/pakka/connection.ts");
  const connection = await connectPakka(origin, life.signal, assert.fail, {
    nodeId,
    nodeName: "Node",
    activeEndpoint: origin,
    host,
  });
  const a = connection.createExtensionScope(),
    b = connection.createExtensionScope();
  const target = {
    key: "agent",
    sessionId: "session",
    conversationId: "same",
    incarnation: "v1",
    profile: "default",
  };
  for (const scope of [a, b, a]) await assert.rejects(scope.admission(target, []));
  assert.deepEqual(
    issued.map((c) => c.op),
    ["admission", "admission", "admission"],
  );
  assert.ok(
    issued[0].channel && issued[1].channel,
    "each live scope declares its own selection channel",
  );
  assert.notEqual(
    issued[0].channel,
    issued[1].channel,
    "one page cannot replace another's selection",
  );
  assert.equal(issued[0].channel, issued[2].channel, "rechecking keeps the original owner");
  const original = { extension: "drawing", target, requestId: "first" };
  await assert.rejects(a.call({ ...original, generation: "g1", action: "mark", input: {} }), {
    code: "CONFLICT",
    outcome: "denied",
  });
  await assert.rejects(b.operationByRequest(original), { outcome: "unknown" });
  assert.deepEqual(
    issued.map((c) => c.op),
    ["admission", "admission", "admission", "call", "operationByRequest"],
  );
  assert.deepEqual(issued.at(-1).request, original);
});
test("standalone same-origin handshake keeps cookie CSRF transport", async () => {
  globalThis.location = new URL(origin);
  globalThis.window = Object.assign(new EventTarget(), { setInterval, clearInterval });
  const csrf = "c".repeat(43),
    life = new AbortController(),
    host = rpcHost();
  globalThis.document = { cookie: "pakka_csrf=" + csrf };
  const original = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = new URL(input);
    assert.equal(url.origin, origin);
    assert.equal(init.credentials, "same-origin");
    const headers = new Headers(init.headers);
    assert.equal(headers.get("X-Pakka-CSRF"), csrf);
    assert.equal(headers.has("Authorization"), false);
    const reply = await host.request(undefined, "POST", url.pathname, init.body);
    return new Response(reply.bytes, { status: reply.status });
  };
  try {
    const { connectPakka } = await load("integrations/pakka/connection.ts");
    const c = await connectPakka(origin, life.signal, assert.fail);
    assert.equal(c.nodeId, undefined);
    assert.equal(c.person.id, person.id);
    assert.equal(host.calls.length, 3);
  } finally {
    life.abort();
    globalThis.fetch = original;
    delete globalThis.document;
    delete globalThis.window;
    delete globalThis.location;
  }
});
test("9 MiB original download authenticates through the binary channel", async () => {
  const { downloadOriginal } = await load("integrations/pakka/content.ts");
  const size = 9 << 20;
  let clicked, identity;
  globalThis.document = {
    createElement() {
      return {
        click() {
          assert.match(this.href, /^blob:/);
          clicked = fetch(this.href).then((r) => r.arrayBuffer());
        },
      };
    },
  };
  const source = {
    conversation: { kind: "conversation", sessionId: "s", conversationId: "c" },
    reference: {
      id: "f".repeat(64),
      source: "live",
      revision: "1",
      path: "/msg",
      encoding: "text",
      byteLength: size,
      previewComplete: true,
    },
    connection: {
      origin,
      nodeId,
      person,
      serverId: "boot",
      hostBridge: {
        async request() {
          throw Error("PAYLOAD_TOO_LARGE");
        },
        async fetchAsset(node, path, binding) {
          assert.equal(node, nodeId);
          assert.ok(path.includes("?request="));
          identity = binding;
          return { status: 200, bytes: new Uint8Array(size).fill(17) };
        },
      },
    },
  };
  try {
    await downloadOriginal(source, "original.txt", new AbortController().signal);
    assert.deepEqual(identity, { nodeId, personId: "reader", serverId: "boot" });
    const bytes = new Uint8Array(await clicked);
    assert.equal(bytes.length, size);
    assert.equal(bytes.at(-1), 17);
  } finally {
    delete globalThis.document;
  }
});
test("authenticated modpack negotiation, scoped asset fetch, verified cross-node reuse", async () => {
  const { readModpack, materializeExtension } = await load("integrations/pakka/modpack.ts");
  const { ContentAddressedBundleStore, MemoryBundleStorage } = await import("@pakka/gui-fleet");
  const { entry, manifest } = await import("../../../packages/fleet/test/fixtures.ts");
  const bundles = new ContentAddressedBundleStore(new MemoryBundleStorage());
  let fetches = 0;
  for (const [index, id] of [nodeId, "node_" + "B".repeat(22)].entries()) {
    const doc = {
      ...manifest([entry(), { ...entry(99), id: "unsupported" }]),
      nodeId: id,
      serverId: "boot",
    };
    const connection = {
      origin,
      nodeId: id,
      serverId: "boot",
      person,
      signal: new AbortController().signal,
      bundles,
      extensions: {
        assetUrl: () =>
          origin + "/pakka-webui/extensions/assets/example/webui/g1/app/dist/entry.js",
      },
      hostBridge: {
        async request(n, m, p, body, binding) {
          assert.equal(body, undefined);
          assert.equal(m, "GET");
          assert.equal(p, "/pakka-webui/modpack");
          assert.equal(n, id);
          assert.deepEqual(binding, { nodeId: id, personId: person.id, serverId: "boot" });
          return { status: 200, bytes: encode(JSON.stringify(doc)) };
        },
        async fetchAsset(n, p, binding) {
          assert.equal(n, id);
          assert.ok(p.startsWith("/pakka-webui/"));
          assert.equal(binding.personId, person.id);
          fetches++;
          return { status: 200, bytes: encode("export default 1") };
        },
      },
    };
    const report = await readModpack(connection);
    assert.deepEqual(
      report.negotiation.extensions.map((v) => v.verdict),
      ["compatible", "degraded-ui-unsupported"],
    );
    const blob = await materializeExtension(
      connection,
      report,
      report.manifest.extensions[0],
      undefined,
    );
    assert.equal(await (await fetch(blob.entryUrl)).text(), "export default 1");
    blob.dispose();
    await assert.rejects(fetch(blob.entryUrl));
    assert.equal(report.cacheMisses, 1 - index);
    assert.equal(report.cacheHits, index);
  }
  assert.equal(fetches, 1);
});
test("one unavailable or malformed extension does not unpublish healthy siblings", async (t) => {
  const { attachPakkaExtensions } = await load("integrations/pakka/extensions.ts");
  const { entry, manifest } = await import("../../../packages/fleet/test/fixtures.ts");
  const ready = entry(1),
    fetched = [],
    published = new Set(),
    snapshots = [];
  const doc = { ...manifest([ready]), nodeId, serverId: "boot" };
  const publication = (e) => ({
    facet: "webui",
    phase: "ready",
    generation: e.generation,
    manifest: {
      id: e.id,
      title: e.id,
      version: "1",
      facets: { webui: { api: 1, runtime: e.facets.webui.runtime, entry: "dist/entry.js" } },
      commands: [],
      interfaces: [{ id: "page", title: "Page", scope: "app", slot: "page", export: "Page" }],
    },
  });
  const connection = {
    origin,
    nodeId,
    serverId: "boot",
    person,
    signal: new AbortController().signal,
    hostBridge: {
      request: async () => ({ status: 200, bytes: encode(JSON.stringify(doc)) }),
      fetchAsset: async (_, path) => {
        fetched.push(path);
        return { status: 200, bytes: encode("export function Page() {}") };
      },
    },
    extensions: {
      list: async () => doc.extensions.map(publication),
      assetUrl: (id) => origin + "/pakka-webui/" + id,
    },
    bundles: {
      async materialize(facet, source) {
        const js = await (await source(facet.entryAsset)).text();
        return {
          entryUrl: "data:text/javascript," + encodeURIComponent(js),
          styleUrls: [],
          dispose() {},
        };
      },
    },
    onModpackUpdate: (report) => snapshots.push(report),
  };
  globalThis.window = Object.assign(new EventTarget(), { setInterval, clearInterval });
  t.after(() => {
    delete globalThis.window;
  });
  const host = attachPakkaExtensions(connection, {
    publish: ({ plugin }) => published.add(plugin.id),
    remove: (id) => published.delete(id),
    notice: () => "notice",
    dismiss() {},
  });
  try {
    await host.refresh();
    assert.deepEqual([...published], ["extension:example"]);
    const states = ["disabled", "loading", "ready"];
    doc.extensions.push(
      ...states.map((state) => ({
        ...ready,
        id: state,
        state,
        enabled: state !== "disabled",
        facets: {
          ...ready.facets,
          webui: { ...ready.facets.webui, styleAssets: ["style.css"], assets: [] },
        },
      })),
    );
    await host.refresh();
    assert.deepEqual([...published], ["extension:example"]);
    assert.deepEqual(fetched, ["/pakka-webui/example"]);
    assert.deepEqual(snapshots.at(-1).loadedIds, ["example"]);
    assert.deepEqual(
      snapshots.at(-1).errors.map((e) => e.id),
      ["ready"],
    );
    connection.extensions.list = async () => {
      throw new Error("read failed");
    };
    await assert.rejects(host.refresh(), /read failed/);
    assert.equal(snapshots.at(-1), null);
  } finally {
    host.dispose();
  }
});
test("Modpack identifies the live channel without implying permission or local publication", async () => {
  const { describeParticipation } = await load("features/fleet/modpack-status.ts");
  const link = {
    nodeId,
    serviceFeatures: ["modAdmissionApi:1"],
    signal: new AbortController().signal,
  };
  assert.match(describeParticipation(link, nodeId), /对话操作.*模组校对/);
  assert.match(describeParticipation({ ...link, nodeId: undefined }, null), /对话操作/);
  assert.match(describeParticipation(link, "other"), /未确认/);
  assert.match(describeParticipation({ ...link, signal: AbortSignal.abort() }, nodeId), /未确认/);
  assert.match(describeParticipation({ ...link, serviceFeatures: [] }, nodeId), /未提供联机校对/);
  assert.match(
    describeParticipation(
      { ...link, serviceFeatures: [], protocol: { modAdmissionApi: 1 } },
      nodeId,
    ),
    /待核对/,
  );
  assert.match(
    describeParticipation({ ...link, serviceFeatures: ["modAdmissionApi:2"] }, nodeId),
    /待核对/,
  );
});

test("Mods separates absent, empty, compatible, published, mixed and malformed reports", async () => {
  const { describeModpack } = await load("features/fleet/modpack-status.ts");
  const check = (verdict, loadedIds = [], errors = []) =>
    describeModpack({
      negotiation: { extensions: verdict ? [{ id: "book", verdict }] : [] },
      loadedIds,
      errors,
    });
  const issue = { id: "book", message: "untrusted detail" };
  assert.equal(describeModpack(null).text, "未取得清单");
  assert.equal(check().text, "清单为空");
  assert.equal(check("compatible").rows.get("book").text, "兼容 · 未确认加载");
  assert.equal(check("compatible", ["book"]).rows.get("book").text, "已加载");
  assert.equal(check("compatible", ["book"], [issue]).rows.get("book").text, "已加载 · 部分异常");
  assert.equal(check("compatible", [], [issue]).rows.get("book").tone, "warn");
  assert.equal(check("server-only").rows.get("book").text, "未声明界面");
  assert.equal(check("disabled").rows.get("book").text, "已停用");
  assert.equal(check("not-ready").tone, "warn");
  assert.equal(
    check("degraded-ui-unsupported", [], [issue]).rows.get("book").text,
    "不兼容 · 已隔离",
  );
  assert.equal(check(null, [], [issue]).tone, "warn");
  assert.equal(check("compatible", ["book"], [{ ...issue, id: "?" }]).tone, "warn");
});
test("modpack inspector combines live app and conversation scopes and releases closed scopes", async () => {
  const { ModpackReports } = await load("integrations/pakka/modpack.ts");
  const { manifest, entry } = await import("../../../packages/fleet/test/fixtures.ts");
  const doc = manifest([entry(), { ...entry(), id: "book" }]);
  const snapshots = [],
    reports = new ModpackReports((report) => snapshots.push(report));
  const base = {
    manifest: doc,
    negotiation: {
      core: { version: 3, reason: "supported" },
      extensions: doc.extensions.map((e) => ({ id: e.id, verdict: "compatible" })),
    },
    cacheHits: 0,
    cacheMisses: 1,
    loadedIds: ["example"],
    errors: [],
  };
  const app = Symbol(),
    child = Symbol();
  reports.update(app, base);
  reports.update(child, { ...base, cacheHits: 1, cacheMisses: 0, loadedIds: ["book"] });
  assert.deepEqual(snapshots.at(-1).loadedIds, ["example", "book"]);
  assert.equal(snapshots.at(-1).cacheMisses, 1);
  assert.equal(snapshots.at(-1).cacheHits, 1);
  reports.release(child);
  assert.deepEqual(snapshots.at(-1).loadedIds, ["example"]);
  // State can change while the published generation stays the same.
  reports.update(child, {
    ...base,
    manifest: {
      ...doc,
      extensions: doc.extensions.map((e) => (e.id === "example" ? { ...e, state: "loading" } : e)),
    },
    loadedIds: ["book"],
  });
  assert.deepEqual(snapshots.at(-1).loadedIds, ["book"]);
  reports.release(app);
  reports.release(child);
  assert.equal(snapshots.at(-1), null);
});
test("fleet pairing persists only roster metadata, switches atomically, drains OS shares and separates drafts", async () => {
  const { FleetStore } = await load("features/fleet/fleet-store.ts");
  const { identity } = await import("../../../packages/fleet/test/fixtures.ts");
  const p = identity().ping(),
    q = identity().ping();
  const storage = new Map(),
    previews = new Map();
  const eps = new Map([
    ["https://a", p],
    ["https://b", q],
  ]);
  const host = {
    async ping(ep) {
      return [eps.get(ep), "VerifiedMatch"];
    },
    async exchange() {},
    async shareAck() {},
    async revoke() {},
    async parsePairUri(id) {
      return previews.get(id);
    },
    async previewCapture(id) {
      return previews.get(id);
    },
    async shareDrain() {
      return [
        { id: "share", text: "capture" },
        { id: "pair", targetHint: p.nodeId },
      ];
    },
  };
  const store = new FleetStore(
    { kind: "browser", host },
    { getItem: (k) => storage.get(k), setItem: (k, v) => storage.set(k, v) },
    async (origin, signal, _expire, node) => {
      node.onModpackUpdate({ loadedIds: ["active"] });
      return { origin, signal, nodeId: node.nodeId, update: node.onModpackUpdate };
    },
  );
  for (const [ep, ping] of eps) {
    previews.set("pair", {
      id: "pair",
      nodeId: ping.nodeId,
      fingerprint: ping.fingerprint,
      endpoints: [ep],
      name: "Device",
      token: "never-store",
    });
    await store.parsePairUri("pair");
    await store.confirmPair("pair", ep);
    assert.equal(store.snapshot().activeConnection.nodeId, ping.nodeId);
  }
  assert.ok(!storage.get("pakka.gui.fleet.v1").includes("never-store"));
  const key = { nodeId: p.nodeId, sessionId: "s", conversationId: "c" };
  store.workspaces.set(key, { draft: "A", openTabs: [], scrollAnchor: null });
  assert.equal(store.workspaces.get({ ...key, nodeId: q.nodeId }).draft, "");
  const old = store.snapshot().activeConnection;
  assert.deepEqual(store.snapshot().nodes.find((n) => n.nodeId === q.nodeId).modpack.loadedIds, [
    "active",
  ]);
  await store.selectNode(p.nodeId);
  old.update({ loadedIds: ["late"] });
  assert.equal(store.snapshot().nodes.find((n) => n.nodeId === q.nodeId).modpack, null);
  assert.equal(store.workspaces.get(key).draft, "A");
  store.publishInboxEvent({ id: "issue", kind: "run-error", title: "error", target: key });
  assert.equal(store.snapshot().totalUnread, 1);
  store.markInboxRead(key, "issue");
  assert.equal(store.snapshot().totalUnread, 0);
  await store.drain();
  assert.equal(store.snapshot().pendingPair.id, "pair");
  assert.equal(store.snapshot().shareItems[0].id, "share");
  const restored = new FleetStore(
    { kind: "browser", host },
    { getItem: (k) => storage.get(k), setItem() {} },
  );
  assert.equal(restored.snapshot().nodes.length, 2);
  store.dispose();
  restored.dispose();
});
test("composer retains subsequent edits while the original receipt is pending", async () => {
  const { composerDraft, saveComposerDraft } = await load("features/fleet/drafts.ts");
  const { WorkspaceStore } = await import("@pakka/gui-fleet");
  const store = new WorkspaceStore(),
    a = { nodeId: "a", sessionId: "s", conversationId: "c" },
    b = { ...a, nodeId: "b" };
  saveComposerDraft(store, a, "first");
  assert.equal(composerDraft(store, b), "");
  store.record(a, { requestId: "original", outcome: "unknown" });
  saveComposerDraft(store, a, "next draft");
  assert.equal(composerDraft(store, b), "");
  assert.equal(composerDraft(store, a), "next draft");
  assert.equal(store.get(a).pendingReceipts[0].outcome, "unknown");
  store.resolveReceipt(a, "original");
  assert.equal(composerDraft(store, a), "next draft");
});
async function commandFixture(t) {
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { useExtensionCommand } = await load("features/conversations/useExtensionCommand.ts", {
    plugins: [
      {
        name: "shared-react",
        setup(build) {
          build.onResolve({ filter: /^react$/ }, () => ({
            path: import.meta.resolve("react"),
            external: true,
          }));
        },
      },
    ],
  });
  const records = new Map();
  Object.defineProperty(globalThis, "sessionStorage", {
    configurable: true,
    value: {
      getItem: (key) => records.get(key) ?? null,
      setItem: (key, value) => records.set(key, value),
      removeItem: (key) => records.delete(key),
    },
  });
  t.after(() => {
    delete globalThis.sessionStorage;
  });
  const signal = new AbortController().signal;
  const connection = {
    nodeId,
    person,
    signal,
    extensions: {
      call: async () => {
        throw Error("offline");
      },
      operationByRequest: async ({ requestId }) => ({
        requestId,
        actorId: person.id,
        extension: "example",
        action: "save",
        state: "completed",
      }),
    },
  };
  function mount(conversationId) {
    let command;
    function Probe() {
      command = useExtensionCommand(
        { signal },
        connection,
        { sessionId: "s", conversationId },
        () => {},
      );
      return null;
    }
    renderToStaticMarkup(createElement(Probe));
    return command;
  }
  return { records, mount, connection };
}
test("second command reservation failure rolls back the app lock before any network call", async (t) => {
  const { records, mount, connection } = await commandFixture(t);
  let calls = 0;
  connection.extensions.call = async () => {
    calls++;
    throw Error("offline");
  };
  const setItem = sessionStorage.setItem;
  let writes = 0;
  sessionStorage.setItem = (key, value) => {
    if (++writes === 2) throw new DOMException("quota", "QuotaExceededError");
    setItem(key, value);
  };
  const call = { extension: "example", generation: "g1", action: "save", input: {} };
  await assert.rejects(mount("first").run(call, "/save", "Save", "write"), {
    name: "QuotaExceededError",
  });
  assert.equal(calls, 0);
  assert.equal(records.size, 0);
  assert.equal(mount("first").pending, null);
  sessionStorage.setItem = setItem;
  await assert.rejects(mount("second").run(call, "/save", "Save", "write"), /offline/);
  assert.equal(calls, 1);
});
test("failed legacy ownership migration retains the app receipt without a local orphan", async (t) => {
  for (const failWrite of [1, 2])
    await t.test(`write ${failWrite}`, async (t) => {
      const { records, mount, connection } = await commandFixture(t);
      const requestId = crypto.randomUUID();
      const call = { extension: "example", generation: "g1", action: "save", input: {} };
      const legacy = { requestId, text: "/save", title: "Save", call: { ...call, requestId } };
      const appKey = JSON.stringify(["pakka-command", nodeId, person.id, "app"]);
      records.set(appKey, JSON.stringify(legacy));
      let calls = 0,
        writes = 0;
      connection.extensions.call = async () => {
        calls++;
        throw Error("unexpected replay");
      };
      const setItem = sessionStorage.setItem;
      sessionStorage.setItem = (key, value) => {
        if (++writes === failWrite) throw new DOMException("quota", "QuotaExceededError");
        setItem(key, value);
      };
      await assert.rejects(mount("first").run(call, "/save", "Save", "write"), {
        name: "QuotaExceededError",
      });
      assert.equal(calls, 0);
      assert.equal(records.size, 1);
      assert.deepEqual(JSON.parse(records.get(appKey)), legacy);
      assert.equal(mount("first").pending, null);
      sessionStorage.setItem = setItem;
      await assert.rejects(mount("second").run(call, "/save", "Save", "write"), /核对/);
      assert.equal(await mount("second").check(), "/save");
      assert.equal(records.size, 0);
      assert.equal(calls, 0);
    });
});
test("conversation command receipts restore only to the originating composer", async (t) => {
  const { records, mount } = await commandFixture(t);
  await assert.rejects(
    mount("first").run(
      { extension: "example", generation: "g1", action: "save", input: {} },
      "/save",
      "Save",
      "write",
    ),
    /offline/,
  );
  const second = mount("second");
  assert.equal(second.pending, null);
  const call = { extension: "example", generation: "g1", action: "save", input: {} };
  await assert.rejects(second.run(call, "/save", "Save", "write"), /核对/);
  assert.equal(mount("second").pending, null);
  const original = mount("first").pending;
  assert.equal(original.text, "/save");
  assert.equal(await mount("first").check(), "/save");
  assert.equal(records.size, 0);
  // A legacy app receipt had no originating conversation. Explicit app submission
  // can recover that receipt without replaying it or blocking other composers.
  const { composer: _owner, ...legacy } = original;
  records.set(JSON.stringify(["pakka-command", nodeId, person.id, "app"]), JSON.stringify(legacy));
  assert.equal(mount("first").pending, null);
  await assert.rejects(mount("first").run(call, "/save", "Save", "write"), /核对/);
  assert.equal(mount("first").pending.requestId, original.requestId);
  await assert.rejects(mount("second").run(call, "/save", "Save", "write"), /核对/);
  assert.equal(mount("second").pending, null);
  const app = JSON.parse(records.get(JSON.stringify(["pakka-command", nodeId, person.id, "app"])));
  assert.equal(app.composer, JSON.stringify(["pakka-command", nodeId, person.id, "s", "first"]));
  assert.equal(mount("first").pending.composer, app.composer);
  assert.equal(await mount("first").check(), "/save");
  assert.equal(await mount("second").check(), undefined);
  assert.equal(records.size, 0);
});
async function fleetFixture() {
  const { FleetStore } = await load("features/fleet/fleet-store.ts");
  const { identity } = await import("../../../packages/fleet/test/fixtures.ts");
  const a = identity().ping(),
    b = identity().ping();
  const previews = new Map(
    [a, b].map((p, i) => [
      p.nodeId,
      {
        id: p.nodeId,
        nodeId: p.nodeId,
        fingerprint: p.fingerprint,
        endpoints: i ? ["https://new"] : ["https://primary", "https://secondary"],
      },
    ]),
  );
  const tried = [];
  const host = {
    parsePairUri: async (id) => previews.get(id),
    ping: async (ep) => [ep === "https://new" ? b : a, "VerifiedMatch"],
    exchange: async () => {},
    revoke: async () => {},
    shareDrain: async () => [{ id: b.nodeId, targetHint: b.nodeId }],
    previewCapture: async (id) => previews.get(id),
    connect: async (origin, signal, _, options) => ({ origin, signal, nodeId: options.nodeId }),
  };
  const store = new FleetStore({ host, kind: "browser" }, undefined, (...args) => {
    tried.push(args[0]);
    return host.connect(...args);
  });
  await store.parsePairUri(a.nodeId);
  await store.confirmPair(a.nodeId, "https://primary");
  tried.length = 0;
  return { store, host, a, b, previews, tried };
}
test("FleetStore fails over after a real browser host ping body abort without auth expiry", async (t) => {
  const { FleetStore } = await load("features/fleet/fleet-store.ts");
  const { createBrowserFallbackHost } = await import("../../tauri/bridge/src/index.ts");
  const { identity } = await import("../../../packages/fleet/test/fixtures.ts");
  const ping = identity().ping();
  const primary = "https://primary.test",
    secondary = "https://secondary.test";
  const token = "B".repeat(43),
    routes = [],
    probes = [];
  let drop = false,
    pulls = 0;
  const host = createBrowserFallbackHost({
    confirmEndpoint: () => true,
    fetch: async (request) => {
      const url = new URL(request.url);
      if (url.pathname === "/pakka-webui/ping") {
        probes.push(url.origin);
        if (drop && url.origin === primary)
          return new Response(
            new ReadableStream({
              pull(controller) {
                if (pulls++ === 0) controller.enqueue(encode('{"kind":'));
                else controller.error(Error("TRANSPORT_OUTCOME_UNKNOWN"));
              },
            }),
          );
        return Response.json(ping);
      }
      if (url.pathname === "/pakka-webui/token-exchange")
        return Response.json({
          kind: "pakka.token.issued",
          nodeId: ping.nodeId,
          fingerprint: ping.fingerprint,
          sessionToken: token,
          expiresAt: Date.now() + 60_000,
        });
      assert.equal(request.headers.get("authorization"), `Bearer ${token}`);
      routes.push(url.origin);
      return new Response("ok");
    },
  });
  const store = new FleetStore(
    { host, kind: "browser" },
    undefined,
    async (origin, signal, _, options) => {
      await host.request(options.nodeId, "GET", "/handshake");
      return { origin, signal, nodeId: options.nodeId };
    },
  );
  t.after(() => store.dispose());
  const preview = await store.parsePairUri(
    `pakka://pair?${new URLSearchParams({
      v: "1",
      node: ping.nodeId,
      fp: ping.fingerprint,
      token: "T".repeat(24),
      ep: primary,
    })}`,
  );
  await store.confirmPair(preview.id, primary);
  await store.addManualEndpoint(ping.nodeId, secondary);
  routes.length = probes.length = 0;
  drop = true;
  assert.equal(await store.probeNode(ping.nodeId), true);
  assert.equal(pulls, 2);
  assert.deepEqual(probes, [primary, secondary, secondary]);
  assert.deepEqual(routes, [secondary]);
  const state = store.snapshot();
  assert.equal(state.nodes[0].status, "connected");
  assert.equal(state.nodes[0].activeEndpoint, secondary);
  assert.equal(state.activeConnection.origin, secondary);
  assert.equal(state.totalUnread, 0);
});
test("candidate failover includes the read-only handshake and stops on identity failure", async () => {
  for (const error of ["HTTP_503", "NETWORK_ERROR", "FINGERPRINT_MISMATCH", "INVALID_PING"]) {
    const { store, host, tried, a } = await fleetFixture();
    const connect = host.connect;
    host.connect = (...args) => {
      if (args[0] === "https://primary") throw Error(error);
      return connect(...args);
    };
    const connected = await store.probeNode(a.nodeId);
    const retry = ["HTTP_503", "NETWORK_ERROR"].includes(error);
    assert.equal(connected, retry);
    assert.deepEqual(tried, retry ? ["https://primary", "https://secondary"] : ["https://primary"]);
    const row = store.snapshot().nodes[0];
    assert.equal(row.status, retry ? "connected" : "tofu-mismatch");
    assert.equal(row.activeEndpoint, retry ? "https://secondary" : null);
    store.dispose();
  }
});
test("a roster candidate cannot claim the previous approved bearer route", async () => {
  const { store, host, a, tried } = await fleetFixture();
  const ping = host.ping;
  host.ping = async (ep, expectedNodeId) => {
    if (ep === "https://primary") throw Error("NETWORK_ERROR");
    if (expectedNodeId === a.nodeId) throw Error("ENDPOINT_NOT_APPROVED");
    return ping(ep);
  };
  assert.equal(await store.probeNode(a.nodeId), false);
  assert.deepEqual(tried, []);
  store.dispose();
});
test("an aborted handshake never advances to another endpoint", async () => {
  const { store, host, tried, a } = await fleetFixture();
  const entered = Promise.withResolvers(),
    done = Promise.withResolvers();
  host.connect = () => {
    entered.resolve();
    return done.promise;
  };
  const probe = store.probeNode(a.nodeId);
  await entered.promise;
  await store.removeNode(a.nodeId);
  done.reject(Error("HTTP_503"));
  assert.equal(await probe, false);
  assert.deepEqual(tried, ["https://primary"]);
  store.dispose();
});
test("explicit selection or removal during exchange wins over automatic selection", async () => {
  for (const action of ["selectNode", "removeNode"]) {
    const { store, host, a, b } = await fleetFixture();
    const exchange = Promise.withResolvers();
    host.exchange = () => exchange.promise;
    await store.parsePairUri(b.nodeId);
    const confirmation = store.confirmPair(b.nodeId, "https://new");
    await store[action](a.nodeId);
    exchange.resolve();
    await confirmation;
    assert.equal(store.snapshot().activeNodeId, action === "selectNode" ? a.nodeId : null);
    assert.equal(store.snapshot().nodes.find((row) => row.nodeId === b.nodeId).status, "connected");
    store.dispose();
  }
});
test("a background capture never replaces a manual preview resolved during the drain", async () => {
  const { store, host, a, b, previews } = await fleetFixture();
  const manual = Promise.withResolvers(),
    entered = Promise.withResolvers(),
    os = Promise.withResolvers();
  host.parsePairUri = () => manual.promise;
  host.previewCapture = () => {
    entered.resolve();
    return os.promise;
  };
  const parsing = store.parsePairUri(a.nodeId);
  const draining = store.drain();
  await entered.promise;
  manual.resolve(previews.get(a.nodeId));
  await parsing;
  os.resolve(previews.get(b.nodeId));
  await draining;
  assert.equal(store.snapshot().pendingPair.id, a.nodeId);
  store.dispose();
});
const observation = await load("integrations/pakka/observation.ts");
const encode = (s) => new TextEncoder().encode(s);
test("SSE decoder handles split UTF-8, CRLF, multiline data and per-frame byte limits", () => {
  const seen = [];
  const feed = observation.pocketFrames((value) => seen.push(value));
  const frame = 'event: pocket\r\ndata: {\r\ndata: "v":"节点"}\r\n\r\n';
  for (const b of encode(frame + "event: other\ndata: nope\n\n" + frame)) feed(Uint8Array.of(b));
  assert.deepEqual(seen, [{ v: "节点" }, { v: "节点" }]);
  assert.throws(() => feed(new Uint8Array(POCKET_MAX_BYTES + 1)), /容量/);
});
test("observeConversation uses identity-bound host stream and reports an unexpected close once", async () => {
  let calls = 0,
    lost = 0;
  const target = { sessionId: "s", conversationId: "c", key: "k", incarnation: "i", profile: "p" },
    seen = [];
  const lifetime = new AbortController();
  const connection = {
    origin: "https://node.test",
    person: { id: "reader" },
    serverId: "boot",
    nodeId: "n",
    hostBridge: {
      async stream(node, path, chunk, signal, identity) {
        assert.equal(signal.aborted, false);
        calls++;
        assert.equal(node, "n");
        assert.equal(new URL(path, connection.origin).searchParams.get("conversationId"), "c");
        assert.deepEqual(identity, { personId: "reader", nodeId: "n", serverId: "boot" });
        const snapshot = {
          ref: target,
          entries: [],
          entriesTruncated: false,
          live: { busy: false, tools: [] },
          usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: 0 },
        };
        chunk(
          encode(
            "event: pocket\ndata: " +
              JSON.stringify({
                version: 3,
                serverId: "boot",
                streamId: "stream",
                sequence: 1,
                kind: "conversation",
                snapshot,
              }) +
              "\n\n",
          ),
        );
      },
    },
  };
  const close = observation.observeConversation(
    connection,
    target,
    lifetime.signal,
    (v) => seen.push(v),
    () => lost++,
  );
  await new Promise((r) => setImmediate(r));
  close();
  assert.equal(calls, 1);
  assert.equal(lost, 1);
  assert.deepEqual(
    seen.map((v) => v.snapshot.ref),
    [target],
  );
});

test("hello revalidates the owner before interpreting a new server as a restart", async (t) => {
  globalThis.location = new URL(origin);
  globalThis.window = Object.assign(new EventTarget(), { setInterval, clearInterval });
  globalThis.document = { cookie: "pakka_csrf=" + "c".repeat(43) };
  const original = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = original;
    delete globalThis.document;
    delete globalThis.window;
    delete globalThis.location;
  });
  const { connectPakka } = await load("integrations/pakka/connection.ts");
  for (const mode of ["server", "person", "host", "login", "cancelled"]) {
    let cut = false;
    const host = rpcHost(),
      life = new AbortController();
    const events = [];
    globalThis.fetch = async (url, init) => {
      const response = await host.request(null, "POST", new URL(url).pathname, init.body);
      const data = JSON.parse(new TextDecoder().decode(response.bytes));
      if (cut) {
        data.serverId = "new";
        if (mode === "person") data.result.person.id = "visitor";
        if (mode === "host") data.result.nodeId = "node_" + "B".repeat(22);
        if (mode === "login") data.result.sessionId = "changed";
        if (mode === "cancelled") life.abort();
      }
      return Response.json(data);
    };
    try {
      const c = await connectPakka(origin, life.signal, (_, restart) => events.push(!!restart));
      cut = true;
      await assert.rejects(c.workbench.request({ op: "hello" }, { signal: life.signal }));
      assert.deepEqual(events, mode === "cancelled" ? [] : [mode === "server"], mode);
    } finally {
      life.abort();
    }
  }
});
test("reader ownership and cross-tab delivered-byte ceiling are independent of server replacement", async () => {
  const { workspaceOwner, detachedWorkspace } = await load("integrations/pakka/workspace.ts");
  const wire = {
    origin,
    person,
    hostId: nodeId,
    serverId: "boot",
    sessionId: "abc",
    identity: "id",
    serviceFeatures: [],
    hostBridge: {},
    providerAccountFetch() {},
  };
  const local = detachedWorkspace(wire);
  assert(local.operationSignal.aborted && !local.signal.aborted);
  assert.equal(local.hostBridge, undefined);
  assert.equal(local.providerAccountFetch, undefined);
  await assert.rejects(local.workbench.request({ op: "submit" }));
  assert.equal(workspaceOwner(wire), workspaceOwner({ ...wire, serverId: "new" }));
  for (const change of [
    { hostId: "B" },
    { origin: "https://else.test" },
    { person: { id: "visitor" } },
    { sessionId: "other" },
    { nodeId },
  ])
    assert.notEqual(workspaceOwner(wire), workspaceOwner({ ...wire, ...change }));
  const { delivered } = await load("features/conversations/delivered.ts");
  const a = delivered(),
    b = delivered();
  a.register("only", "reader A");
  assert.equal(b.get().size, 0);
  for (let i = 0; i < 60; i++) b.register(String(i), "b".repeat(96000));
  assert.equal(a.get().size, 0);
  assert(b.get().size <= 44 && b.get().has("59"));
  for (let i = 0; i < 270; i++) b.register("small:" + i, "1");
  assert.equal(b.get().size, 256);
  b.dispose();
  assert.equal(b.get().size, 0);
});

test("a bare HTTP error, deadline, malformed response, wrong peer and local cancellation are distinct", async (t) => {
  globalThis.location = new URL("https://gui.test");
  globalThis.window = Object.assign(new EventTarget(), { setInterval, clearInterval });
  const host = rpcHost(),
    life = new AbortController(),
    expired = [];
  t.after(() => {
    life.abort();
    delete globalThis.location;
    delete globalThis.window;
  });
  const { connectPakka, describeFailure } = await load("integrations/pakka/connection.ts");
  const connection = await connectPakka(origin, life.signal, (...args) => expired.push(args), {
    nodeId,
    nodeName: "Node",
    activeEndpoint: origin,
    host,
  });
  const command = { op: "people.settings" };
  const read = async (signal) => {
    const error = await connection.services.request(command, { signal }).then(
      () => assert.fail(),
      (e) => e,
    );
    return describeFailure(error, "read");
  };
  const request = host.request;
  host.request = () =>
    Promise.resolve({ status: 401, bytes: new TextEncoder().encode("raw-private") });
  assert.match(await read(), /401.*未确认/);
  host.request = () =>
    Promise.resolve({ status: 200, bytes: new TextEncoder().encode("raw-private") });
  assert.match(await read(), /格式/);
  host.request = async (...args) => {
    const value = await request(...args);
    const parsed = JSON.parse(new TextDecoder().decode(value.bytes));
    parsed.serverId = "another";
    return { ...value, bytes: new TextEncoder().encode(JSON.stringify(parsed)) };
  };
  assert.match(await read(), /服务身份/);
  let sent = 0;
  host.request = async () => {
    sent++;
    throw Error("private");
  };
  assert.match(await read(AbortSignal.abort()), /取消/);
  assert.equal(sent, 0);
  assert.match(await read(AbortSignal.timeout(0)), /传输|等待/);
  assert.equal(sent, 1);
  assert.deepEqual(expired, []);
});

test("local diagnostics are bounded, omit even fabricated exception data and only disclose process counters", async () => {
  const { startEvent, diagnosticSnapshot, clearDiagnostics } = await load(
    "integrations/pakka/diagnostics.ts",
  );
  const binding = {},
    scope = {};
  const fake = {
    code: "FORBIDDEN-private",
    requestId: "private",
    message: "https://private",
    diagnostic: {
      channel: "webui",
      stage: "body",
      reason: "private",
      handedOff: "private",
      cancellation: "private",
      correlation: "private",
      httpStatus: "private",
      token: "private",
    },
  };
  for (let i = 0; i < 135; i++) startEvent(binding, scope, "inputs", "timer").fail(fake);
  const snap = diagnosticSnapshot();
  assert.equal(snap.events.length, 96);
  assert.equal(snap.discarded, 39);
  assert.doesNotMatch(JSON.stringify(snap), /private|https|token|requestId/);
  assert.equal(new Set(snap.events.map((e) => e.scope)).size, 1);
  clearDiagnostics();
  assert.equal(diagnosticSnapshot().events.length, 0);
});

test("bridge returns a matched logout after caller cancellation, but never adopts a late read or login loss", async (t) => {
  globalThis.location = new URL("https://gui.test");
  globalThis.window = Object.assign(new EventTarget(), { setInterval, clearInterval });
  const host = rpcHost(),
    life = new AbortController(),
    expired = [];
  t.after(() => {
    life.abort();
    delete globalThis.location;
    delete globalThis.window;
  });
  const { connectPakka } = await load("integrations/pakka/connection.ts");
  const c = await connectPakka(origin, life.signal, () => expired.push(true), {
    nodeId,
    nodeName: "Node",
    activeEndpoint: origin,
    host,
  });
  const sent = [];
  for (const mode of ["logout", "read", "expired", "current"]) {
    const caller = new AbortController();
    host.request = async (_n, _m, _p, body) => {
      const { requestId, command } = JSON.parse(body);
      sent.push(command.op);
      if (mode !== "current") caller.abort();
      const reply =
        mode === "logout"
          ? { result: { kind: "updated" } }
          : mode === "read"
            ? { result: { kind: "list", conversations: [] } }
            : { error: { code: "UNAUTHORIZED", outcome: "denied", message: "fixture" } };
      return {
        status: reply.error ? 401 : 200,
        bytes: new TextEncoder().encode(
          JSON.stringify({ requestId, version: 3, serverId: "boot", ...reply }),
        ),
      };
    };
    const read = c.workbench.request(
      { op: mode === "logout" ? "session.logout" : "list" },
      { signal: caller.signal },
    );
    if (mode === "logout") assert.equal((await read).kind, "updated");
    else await assert.rejects(read);
    await new Promise((r) => setTimeout(r, 1));
    assert.equal(expired.length, mode === "current" ? 1 : 0);
  }
  assert.deepEqual(sent, ["session.logout", "list", "list", "list"]);
});
