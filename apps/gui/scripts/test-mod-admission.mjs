import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";

const file = fileURLToPath(new URL("../src/integrations/pakka/extensions.ts", import.meta.url));
const bundle = await build({
  entryPoints: [file],
  format: "esm",
  bundle: true,
  write: false,
  platform: "browser",
});
const { attachPakkaExtensions } = await import(
  "data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].text).toString("base64")
);
const target = {
  key: "agent",
  sessionId: "book",
  conversationId: "first",
  incarnation: "run1",
  profile: "default",
};
const offer = { key: "diagram/mark", versions: [2] };
function host(t, { features = ["modAdmissionApi:1"], offers = [offer] } = {}) {
  globalThis.window = Object.assign(new EventTarget(), { setInterval, clearInterval });
  const visible = new Map(),
    calls = [],
    ac = new AbortController();
  const manifest = {
    id: "diagram",
    title: "图纸",
    version: "1",
    metadata: {
      description: "x",
      publisher: "x",
      source: "x",
      interaction: "x",
      capabilities: "x",
    },
    commands: [],
    facets: { webui: { api: 2, runtime: "react19-astryx0.7.15", entry: "index.js" } },
    interfaces: ["app", "conversation"].map((scope) => ({
      id: scope,
      title: "Canvas",
      scope,
      slot: "page",
      export: "Canvas",
    })),
    actions: [{ id: "mark", version: 2, effect: "write", scope: "conversation" }],
  };
  const webui = { manifest, facet: "webui", phase: "ready", generation: "v1" };
  const backend = { manifest, facet: "backend", phase: "ready", generation: "backend-1" };
  const reply = (ref, choices) => ({
    api: 1,
    serverId: "server",
    actorId: "actor",
    revision: "a",
    target: ref,
    session: {
      sessionId: ref.sessionId,
      writer: "owned",
      requirements: [
        {
          extension: "diagram",
          key: "diagram/doc",
          version: 1,
          read: true,
          write: false,
          resume: false,
          pending: false,
        },
      ],
    },
    actions: [
      {
        extension: "diagram",
        action: "mark",
        version: 2,
        generation: "backend-1",
        requires: offer,
        selected: choices[0]?.versions[0] ?? null,
        allowed: !!choices.length,
        reason: choices.length ? "ready" : "protocol",
      },
    ],
  });
  const service = {
    list: async () => [webui, backend],
    assetUrl: () =>
      "data:text/javascript," +
      encodeURIComponent(
        "export function Canvas(){};export const modOffers=" + JSON.stringify(offers),
      ),
    admission: async (ref, choices) => {
      calls.push({ ref, choices });
      return reply(ref, choices);
    },
    operationByRequest: async (req) => ({ ...req, actorId: "actor" }),
    call: () => {
      throw Error("unexpected write");
    },
  };
  const app = attachPakkaExtensions(
    {
      extensions: service,
      person: { id: "actor" },
      serverId: "server",
      signal: ac.signal,
      serviceFeatures: features,
    },
    {
      publish(p) {
        visible.set(p.plugin.id, p);
      },
      remove(id) {
        visible.get(id)?.release();
        visible.delete(id);
      },
      notice: () => "notice",
      dismiss() {},
    },
  );
  const open = (ref = target) =>
    app.forConversation({ target: ref, instanceId: ref.conversationId, signal: ac.signal });
  const binding = (ref = target) =>
    visible.get("conversation:" + ref.conversationId + ":diagram")?.bindings;
  t.after(() => {
    app.dispose();
    delete globalThis.window;
  });
  return { app, open, visible, calls, binding, reply, service, backend, webui, ac };
}
test("only a ready Conversation publication offers its matching supported protocol; the app is independent", async (t) => {
  const h = host(t, {
    offers: [
      { key: "unrelated/other", versions: [7] },
      { key: offer.key, versions: [1, 2, 9] },
    ],
  });
  await h.app.refresh();
  assert.equal(h.visible.get("extension:diagram").bindings.target, undefined);
  assert.deepEqual(h.calls, []);
  const a = h.open();
  await a.refresh();
  assert.deepEqual(h.calls, [
    { ref: target, choices: [] },
    { ref: target, choices: [offer] },
  ]);
  const access = h.binding().admission;
  assert.equal(access.getSnapshot().phase, "checked");
  assert.equal(access.getSnapshot().actions[0].allowed, true);
  assert.equal("session" in access.getSnapshot(), false, "other data stays in the host");
  assert.equal(a.checks.getSnapshot().report.session.requirements[0].write, false);
  const b = { ...target, conversationId: "second" };
  const sibling = h.open(b);
  await sibling.refresh();
  const prior = access.getSnapshot();
  a.dispose();
  assert.equal(access.getSnapshot().actions.length, 0);
  assert.equal(h.binding(b).admission.getSnapshot().phase, "checked");
  assert.equal(prior.actions.length, 1);
});
test("unavailable offers never echo a requirement, and stale backend generations cannot open a write", async (t) => {
  const h = host(t, { offers: [] }),
    a = h.open();
  await a.refresh();
  assert.deepEqual(
    h.calls.map((x) => x.choices),
    [[]],
  );
  const view = h.binding().admission;
  assert.equal(view.getSnapshot().actions[0].reason, "protocol");
  h.backend.generation = "changed";
  await a.refresh();
  assert.equal(
    view.getSnapshot().actions.some((x) => x.allowed),
    false,
  );
});
test("a verification failure preserves receipt-only access, rejects late success and hides revoked facts", async (t) => {
  const h = host(t),
    a = h.open();
  await a.refresh();
  const access = h.binding().admission;
  assert.ok(access, "the attached service exposes an observable check");
  const phases = [];
  const off = access.subscribe(() => phases.push(access.getSnapshot().phase));
  const older = Promise.withResolvers(),
    started = Promise.withResolvers();
  h.service.admission = async () => {
    started.resolve();
    return older.promise;
  };
  const pending = access.refresh();
  await started.promise;
  assert.equal(access.getSnapshot().phase, "checking");
  h.service.admission = async () => {
    throw Error("timeout");
  };
  await access.refresh();
  older.resolve(h.reply(target, [offer]));
  await pending;
  assert.deepEqual(access.getSnapshot(), { phase: "unknown", actions: [] });
  assert.equal((await h.binding().operationByRequest("once")).requestId, "once");
  h.service.admission = async () => {
    throw Object.assign(Error("private details"), { code: "FORBIDDEN" });
  };
  await access.refresh();
  assert.equal(access.getSnapshot().phase, "forbidden");
  assert.equal(a.checks.getSnapshot().report, undefined);
  off();
  assert.ok(phases.includes("unknown"));
});
test("an invalid local offer cannot grant admission or prevent an authorized read", async (t) => {
  const h = host(t, { offers: [{ key: "unrelated", versions: [7] }] }),
    a = h.open();
  await a.refresh();
  assert.deepEqual(a.checks.getSnapshot().invalidOffers, ["diagram"]);
  assert.equal(h.binding().admission.getSnapshot().actions[0].reason, "protocol");
  assert.equal(h.calls.length, 1);
  assert.equal((await h.binding().operationByRequest("once")).requestId, "once");
});
test("losing discovery permission clears only that target and the retained admission observer", async (t) => {
  const h = host(t),
    a = h.open(),
    other = { ...target, conversationId: "other" },
    b = h.open(other);
  await Promise.all([a.refresh(), b.refresh()]);
  const access = h.binding().admission;
  h.service.list = async (ref) => {
    if (ref?.conversationId === target.conversationId)
      throw Object.assign(Error("no permission"), { code: "FORBIDDEN" });
    return [h.backend, h.webui];
  };
  await assert.rejects(a.refresh());
  assert.equal(a.checks.getSnapshot().phase, "forbidden");
  assert.equal(a.checks.getSnapshot().report, undefined);
  assert.equal(h.binding(), undefined);
  assert.deepEqual(access.getSnapshot(), { phase: "unknown", actions: [] });
  await b.refresh();
  assert.equal(h.binding(other).admission.getSnapshot().phase, "checked");
});
test("a view cannot mutate the host's evidence through its projected version list", async (t) => {
  const h = host(t),
    scope = h.open();
  await scope.refresh();
  const action = h.binding().admission.getSnapshot().actions[0];
  assert.throws(() => action.requires.versions.push(3), TypeError);
  assert.equal(scope.checks.getSnapshot().report.actions[0].requires.versions.length, 1);
});
test("a focus event checks each scope once, and disposal stops checking", async (t) => {
  const h = host(t),
    scope = h.open();
  globalThis.document = { visibilityState: "visible" };
  t.after(() => {
    delete globalThis.document;
  });
  await scope.refresh();
  h.calls.length = 0;
  window.dispatchEvent(new Event("focus"));
  await new Promise((done) => setImmediate(done));
  assert.equal(h.calls.length, 2, "one discovery then one selection");
  scope.dispose();
  window.dispatchEvent(new Event("focus"));
  await new Promise((done) => setImmediate(done));
  assert.equal(h.calls.length, 2);
});
test("legacy is explicit and does not call a missing service", async (t) => {
  const h = host(t, { features: [] });
  const legacy = h.open();
  await legacy.refresh();
  assert.equal(h.binding().admission?.getSnapshot().phase, "legacy");
  assert.equal(h.calls.length, 0);
});
test("cross-identity replies and a moved requirement are discarded without losing unrelated UI", async (t) => {
  const h = host(t),
    a = h.open();
  for (const patch of [
    { actorId: "other" },
    { serverId: "next" },
    { target: { ...target, incarnation: "next" } },
    { revision: "other" },
  ]) {
    h.service.admission = async (ref, choices) => ({
      ...h.reply(ref, choices),
      ...(choices.length ? patch : {}),
    });
    await a.refresh();
    assert.equal(h.binding().admission?.getSnapshot().phase, "unknown");
    assert.equal(a.checks.getSnapshot().report, undefined);
  }
});
