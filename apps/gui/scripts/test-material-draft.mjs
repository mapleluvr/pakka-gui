import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
const pkg = await build({
  stdin: {
    contents: `
 export * from "./materials/journal.ts";
 export * from "./materials/exchange.ts";
 export * from "./materials/registry.ts";
 export * from "./fleet/drafts.ts";
 `,
    resolveDir: fileURLToPath(new URL("../src/features/", import.meta.url)),
  },
  bundle: true,
  write: false,
  format: "esm",
  logLevel: "silent",
});
const {
  registryFor,
  createJournal,
  draftBuffer,
  previewExchange,
  confirmExchange,
  readItem,
  checkExchange,
} = await import(
  "data:text/javascript;base64," + Buffer.from(pkg.outputFiles[0].text).toString("base64")
);
function fixture() {
  const scope = new AbortController();
  const connection = {
    signal: scope.signal,
    serverId: "sv",
    person: { id: "p" },
    serviceFeatures: ["materialApi:1"],
    extensions: { materials: {}, list: async () => pubs },
    workbench: { request: async () => ({}) },
  };
  const hub = registryFor(connection);
  const pubs = [];
  function publish(extension, module, generation = "a") {
    const ac = new AbortController();
    pubs.push({ manifest: { id: extension }, generation, phase: "ready", facet: "webui" });
    return {
      ac,
      binding: hub.register(
        {
          extension,
          generation,
          view: "studio",
          plugin: "extension:" + extension,
          title: extension,
          signal: ac.signal,
        },
        module,
      ),
    };
  }
  let place = { instanceId: "i", plugin: "extension:gallery", view: "studio" };
  const view = new AbortController();
  const ui = {
    ...place,
    pluginId: place.plugin,
    generation: "a",
    signal: view.signal,
    getLocation: () => place,
    subscribeLocation: () => () => {},
  };
  const source = publish("gallery", { materialSource: { version: 1, view: "studio" } });
  const slot = source.binding.selection(ui, view.signal);
  const box = { x: 1, y: 3, width: 1, height: 1 };
  const bytes = Uint8Array.from([
    137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0,
    0, 0, 0, 0, 0, 0,
  ]);
  const png = {
    resource: "warm",
    revision: "one",
    region: box,
    note: "caption",
    mediaType: "image/png",
    bytes,
  };
  const tool = {
    version: 1,
    id: "ink",
    title: "颜色",
    accepts: "image/png",
    result: "swatches",
    run: async () => ({ swatches: ["#001122"] }),
  };
  return {
    slot,
    source,
    png,
    view,
    tool,
    publish,
    hub,
    pubs,
    leave() {
      place = { instanceId: "b" };
    },
  };
}
test("independent contributors are ordered, retired, scoped to a real region and receive only a local copy after consent", async () => {
  const { slot, png, tool, publish, hub } = fixture();
  let called = 0;
  const a = publish("colors", {
    selectionActions: [
      {
        ...tool,
        order: 5,
        run: async (args) => {
          assert.deepEqual(Object.keys(args).sort(), ["bytes", "region", "signal"]);
          assert.equal(args.bytes[0], 137);
          args.bytes[0] = 11;
          called++;
          return { swatches: ["#ACE211"] };
        },
      },
    ],
  });
  const b = publish("mono", { selectionActions: [{ ...tool, title: "黑白", order: 9 }] });
  publish("new", { selectionActions: [{ ...tool, version: 2 }] });
  slot.replace(png);
  png.bytes[0] = 0;
  const available = slot.getSnapshot().actions;
  assert.deepEqual(
    available.map((x) => x.title),
    ["颜色", "黑白"],
  );
  slot.open(available[0].id);
  assert.equal(called, 0);
  const dialog = hub.getSnapshot().review;
  assert.equal(dialog.choice.selection.bytes[0], 137);
  assert.deepEqual(await hub.inspect(dialog), ["#ACE211"]);
  assert.equal(dialog.choice.selection.bytes[0], 137);
  assert.equal(called, 1);
  a.ac.abort();
  assert.equal(hub.getSnapshot().review, undefined);
  assert.deepEqual(
    slot.getSnapshot().actions.map((x) => x.title),
    ["黑白"],
  );
  slot.open(available[0].id);
  assert.equal(hub.getSnapshot().review, undefined);
  b.ac.abort();
  slot.open();
  assert(hub.getSnapshot().review);
});
test("retiring a source invalidates live references, not an already delivered copy; closing its view is not retirement", () => {
  const { source, view, hub, publish } = fixture();
  const provenance = { extension: "gallery", generation: "a" };
  const active = hub.origin(provenance);
  assert(active && !active.aborted);
  view.abort();
  assert.equal(hub.origin(provenance), active);
  assert(!active.aborted);
  source.ac.abort();
  assert(active.aborted);
  assert.equal(hub.origin(provenance), undefined);
  publish("gallery", { materialSource: { version: 1, view: "studio" } }, "next");
  assert.equal(hub.origin(provenance), undefined);
  assert(hub.origin({ ...provenance, generation: "next" }));
});
test("changing deliverable or closing a recipient retires the original handoff, never retargets", async () => {
  const { slot, png, hub } = fixture();
  const { open } = rig(),
    a = open(),
    end = new AbortController();
  const editor = {
    signal: end.signal,
    journal: a.journal,
    ui: { subscribeLocation: () => () => {} },
  };
  hub.addEditor(editor);
  slot.replace(png);
  slot.open();
  const old = hub.getSnapshot().review;
  const destination = hub.choose(old, editor);
  assert(destination === editor);
  assert(hub.getSnapshot().review.choice.current());
  end.abort();
  assert(!old.choice.current());
  assert.equal(hub.getSnapshot().review, undefined);
  slot.open();
  const oldView = hub.getSnapshot().review;
  slot.replace({ ...png, revision: "second" });
  assert(!oldView.choice.current());
});
test("selection invalidation, origin/action retirement, target navigation and server loss discard late colors", async () => {
  for (const step of ["reset", "source", "tool", "switch", "revoked"]) {
    const f = fixture();
    let release;
    const action = f.publish("colors", {
      selectionActions: [{ ...f.tool, run: () => new Promise((done) => (release = done)) }],
    });
    f.slot.replace(f.png);
    f.slot.open(f.slot.getSnapshot().actions[0].id);
    const work = f.hub.inspect(f.hub.getSnapshot().review);
    await new Promise((resolve) => setTimeout(resolve, 0));
    if (step === "reset") f.slot.replace(null);
    if (step === "source") f.view.abort();
    if (step === "tool") action.ac.abort();
    if (step === "switch") f.leave();
    if (step === "revoked") f.pubs.pop();
    release({ swatches: ["#001122"] });
    await assert.rejects(work);
  }
});
const ref = { key: "x", sessionId: "s1", conversationId: "A", incarnation: "1", profile: "p" };
const subject = { node: "n", actor: "me", target: ref };
const handle = {
  target: ref,
  actorId: "me",
  serverId: "server",
  source: { extension: "shelf", generation: "1", resource: "photo", revision: "7" },
  mode: "snapshot",
  mediaType: "text/plain",
  note: "caption",
  byteLength: 2,
  sha256: "a".repeat(64),
  id: "photo",
  expiresAt: Date.now() + 6000,
};
const bytes = new TextEncoder().encode("ok");
function delivery(over = {}) {
  const { journal, buffer } = rig().open();
  const calls = [];
  let current = true,
    returned;
  const selection = {
    resource: "photo",
    revision: "7",
    mediaType: "text/plain",
    note: "caption",
    bytes,
  };
  const client = {
    head: async () => {
      calls.push("head");
      return "fence";
    },
    async publish(input) {
      calls.push("publish");
      assert.equal(input.previous, "fence");
      returned = {
        ...handle,
        mode: input.mode,
        sha256: Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), (b) =>
          b.toString(16).padStart(2, "0"),
        ).join(""),
      };
      return returned;
    },
    check: async (h) => {
      calls.push("check");
      return h;
    },
    read: async () => {
      calls.push("read");
      return bytes;
    },
    lookup: async () => {
      calls.push("lookup");
      return returned;
    },
    ...over,
  };
  const host = {
    actor: "me",
    server: "server",
    client,
    verify: async () => {
      calls.push("verify");
    },
  };
  const port = { host, journal, target: ref, signal: new AbortController().signal };
  return {
    journal,
    buffer,
    port,
    calls,
    client,
    expire() {
      current = false;
    },
    preview: () =>
      previewExchange(port, {
        extension: "shelf",
        generation: "1",
        selection,
        current: () => current,
      }),
  };
}
test("an old failure is never attributed to a different preview with no publication attempt", async () => {
  const f = delivery({
    publish: async () => {
      throw Object.assign(Error("no"), { outcome: "denied" });
    },
  });
  const first = await f.preview();
  await assert.rejects(confirmExchange(first, "snapshot"));
  const next = await f.preview();
  f.buffer.save("newer");
  await assert.rejects(confirmExchange(next, "reference"));
  assert.equal(first.receipt()?.state, "denied");
  assert.equal(next.receipt(), undefined);
});
test("a receipt stays readable while a retired reference immediately drops bytes, even during a read", async () => {
  const f = delivery();
  const id = await confirmExchange(await f.preview(), "reference");
  const item = f.journal.getSnapshot().items[0];
  const life = new AbortController();
  f.port.host.origin = () => life.signal;
  const reader = f.client.read;
  let finish;
  f.client.read = async (...args) => {
    await new Promise((r) => (finish = r));
    return reader(...args);
  };
  const work = readItem(f.port, item);
  life.abort();
  finish();
  await assert.rejects(work);
  f.client.read = reader;
  await assert.rejects(readItem(f.port, item));
  f.port.host.origin = () => undefined;
  await assert.rejects(readItem(f.port, item));
  assert.equal((await checkExchange(f.port, id)).present, true);
  await f.journal.remove(id);
  assert.equal((await checkExchange(f.port, id)).present, false);
});
test("a detached receiver cannot accidentally reuse the channel of a previous action or target", async () => {
  const q = delivery(),
    p = await q.preview();
  const first = q.port.host.verify;
  let replacement = false;
  q.port.host.verify = async (...args) => {
    await first(...args);
    if (!replacement) {
      replacement = true;
      q.expire();
    }
  };
  await assert.rejects(confirmExchange(p, "snapshot"));
  assert(!q.calls.includes("publish"));
  assert.equal(q.journal.getSnapshot().items.length, 0);
});
test("head discloses no bytes, acceptance is single-use and rechecks both the host and caller", async () => {
  const f = delivery();
  const p = await f.preview();
  assert.deepEqual(f.calls, ["verify", "head"]);
  assert.equal(f.journal.getSnapshot().history.length, 0);
  const [a, b] = await Promise.allSettled([
    confirmExchange(p, "snapshot"),
    confirmExchange(p, "snapshot"),
  ]);
  assert.equal(a.status, "fulfilled");
  assert.equal(b.status, "rejected");
  assert.equal(f.calls.filter((x) => x === "publish").length, 1);
  assert.deepEqual(f.calls.slice(-3), ["read", "verify", "check"]);
  const item = f.journal.getSnapshot().items[0];
  assert.deepEqual(await readItem(f.port, item), bytes);
  assert.equal(f.calls.at(-1), "verify");
  assert.notEqual(item.id, f.journal.lookup(item.id).requestId);
});
test("published but lost, rejected, switched selection, mismatched or missing bytes never create an item", async () => {
  for (const mode of ["lost", "denied", "changed", "identity", "replaced", "bytes"]) {
    const f = delivery();
    const p = await f.preview();
    const { publish } = f.client;
    if (mode === "lost")
      f.client.publish = async (input) => {
        await publish(input);
        throw Error("offline");
      };
    if (mode === "denied")
      f.client.publish = async () => {
        throw Object.assign(Error("not accepted"), { outcome: "denied" });
      };
    if (mode === "changed") f.expire();
    if (mode === "identity")
      f.client.publish = async (input) => ({ ...(await publish(input)), actorId: "else" });
    if (mode === "replaced")
      f.client.check = async (h) => {
        f.expire();
        return h;
      };
    if (mode === "bytes") f.client.read = async () => new Uint8Array([0, 1]);
    await assert.rejects(confirmExchange(p, "reference"));
    assert.equal(f.journal.getSnapshot().items.length, 0, mode);
    const h = f.journal.getSnapshot().history[0];
    if (mode === "lost") {
      assert.equal(h.state, "unknown");
      const result = await checkExchange(f.port, h.id);
      assert.equal(result.state, "published");
      assert.equal(f.journal.getSnapshot().items.length, 0);
      assert.equal(f.calls.filter((x) => x === "publish").length, 1);
    }
    if (mode === "denied") assert.equal(h.state, "denied");
    if (mode === "changed") assert(!f.calls.includes("publish"));
  }
});
test("a lost publication can be confirmed after content expiry, within the live disclosure boundary", async () => {
  const f = delivery(),
    { publish } = f.client;
  let expired;
  f.client.publish = async (input) => {
    expired = { ...(await publish(input)), expiresAt: Date.now() - 1 };
    throw Error("lost");
  };
  await assert.rejects(confirmExchange(await f.preview(), "reference"));
  const [row] = f.journal.getSnapshot().history;
  assert.equal(row.state, "unknown");
  f.calls.length = 0;
  f.client.lookup = async (query) => {
    assert.deepEqual(query, { target: ref, requestId: row.requestId });
    f.calls.push("lookup");
    return expired;
  };
  const found = await checkExchange(f.port, row.id);
  assert.equal(found.state, "published");
  assert.equal(found.present, false);
  assert.equal(f.journal.getSnapshot().items.length, 0);
  assert.deepEqual(f.calls, ["verify", "lookup"]);
  for (const changed of [
    { actorId: "other" },
    { serverId: "next" },
    { target: { ...ref, incarnation: "two" } },
  ]) {
    f.client.lookup = async () => ({ ...expired, ...changed });
    await assert.rejects(checkExchange(f.port, row.id));
  }
  f.client.lookup = async () => {
    throw Error("another login or evicted");
  };
  await assert.rejects(checkExchange(f.port, row.id));
  let queries = 0;
  f.client.lookup = async () => {
    queries++;
    return expired;
  };
  f.port.host.verify = async () => {
    throw Error("no access");
  };
  await assert.rejects(checkExchange(f.port, row.id));
  assert.equal(queries, 0);
  assert.equal(f.journal.lookup(row.id).state, "unknown");
});
test("references require live service on every read; revoked targets also hide snapshots", async () => {
  for (const mode of ["snapshot", "reference"]) {
    const f = delivery();
    await confirmExchange(await f.preview(), mode);
    const [item] = f.journal.getSnapshot().items;
    f.client.read = async () => {
      throw Error("expired");
    };
    if (mode === "reference") await assert.rejects(readItem(f.port, item));
    else assert.deepEqual(await readItem(f.port, item), bytes);
    f.port.host.verify = async () => {
      throw Error("revoked");
    };
    await assert.rejects(readItem(f.port, item));
  }
});
function rig(options = {}) {
  const cells = new Map();
  let lost = false;
  let tail = Promise.resolve();
  const storage = {
    getItem: (key) => {
      if (options.unreadable) throw Error("read");
      return cells.get(key) ?? null;
    },
    setItem(key, x) {
      if (options.quota) throw Error("quota");
      cells.set(key, x);
      if (lost) {
        lost = false;
        throw Error("reply lost");
      }
    },
  };
  const locks = {
    request(key, fn) {
      const next = tail.then(fn);
      tail = next.catch(() => {});
      return next;
    },
  };
  function open(subjectOverride = subject) {
    let current = { draft: "" };
    const store = {
      get() {
        return current;
      },
      set(k, s) {
        current = s;
      },
    };
    const buffer = draftBuffer(store, {
      nodeId: "n",
      personId: "me",
      sessionId: "s1",
      conversationId: "A",
    });
    let allowed = true;
    const journal = createJournal({
      identity: subjectOverride,
      buffer,
      storage,
      locks: options.noLock ? undefined : locks,
      live: () => allowed,
    });
    return {
      journal,
      buffer,
      close() {
        allowed = false;
        journal.dispose();
      },
      lose: () => {
        lost = true;
      },
      state: () => current.draft,
    };
  }
  return { open, cells };
}
const afterEdit = () => new Promise((done) => setTimeout(done, 1));
test("blank, no-lock and quota-limited journals leave ordinary text usable; unreadable is a distinct state", async () => {
  for (const options of [{}, { noLock: true }, { quota: true }, { unreadable: true }]) {
    const { open, cells } = rig(options);
    const a = open();
    a.buffer.save("original");
    await afterEdit();
    assert.equal(cells.size, 0);
    assert.equal(a.state(), "original");
    if (options.quota || options.noLock)
      await assert.rejects(async () => a.journal.begin(await a.journal.capture(), "h", "p"));
    assert.equal(a.journal.blocksSend(), !!options.unreadable);
  }
});
test("local draft consent ends after clearing, editing the detached text or settling a previous submit", async () => {
  for (const step of ["delivery", "delivery-immediate", "clear", "edit"]) {
    const { open, cells } = rig();
    const a = open();
    a.buffer.save("keep it");
    const permit = await a.journal.begin(await a.journal.capture(), "task", "pub");
    await a.journal.accept(permit, handle, bytes, () => true);
    await a.journal.remove("task");
    assert.equal(open().state(), "keep it");
    if (step.startsWith("delivery")) {
      a.buffer.submitted("send");
      a.buffer.accepted("send", "keep it");
    }
    if (step === "clear") a.buffer.save("");
    if (step !== "delivery-immediate") await afterEdit();
    a.buffer.save("private next");
    await afterEdit();
    const stored = JSON.stringify([...cells]);
    assert(!stored.includes("private next"));
    assert(!stored.includes("keep it"));
    assert.equal(a.state(), "private next");
    assert.equal(open().state(), "");
    assert.equal(open().journal.lookup("task").present, false);
  }
});
test("even without storage capacity, uncertain prior materials still prevent sending", async () => {
  const options = {};
  const { open } = rig(options);
  const a = open();
  await a.journal.accept(
    await a.journal.begin(await a.journal.capture(), "h", "p"),
    handle,
    bytes,
    () => true,
  );
  options.quota = true;
  a.buffer.save("no room");
  await afterEdit();
  assert(a.journal.blocksSend());
  a.close();
  options.noLock = true;
  const b = open();
  b.buffer.save("only edit");
  assert(b.journal.blocksSend());
});
test("ABA in another live editor expires the earlier capture before its reservation", async () => {
  const { open } = rig();
  const a = open(),
    b = open();
  const c = await a.journal.capture();
  assert.equal(b.journal.blocksSend(), true, "pending storage refresh blocks racing submission");
  b.buffer.save("other");
  b.buffer.save("");
  await afterEdit();
  await assert.rejects(a.journal.begin(c, "h", "p"));
  assert.equal(a.journal.getSnapshot().history.length, 0);
});
test("a preview binds its editor even after identical retyping and a second window can never win with the same old version", async () => {
  const { open } = rig(),
    a = open(),
    b = open();
  a.buffer.save("my sentence");
  const first = await a.journal.capture();
  a.buffer.save("other");
  a.buffer.save("my sentence");
  await assert.rejects(a.journal.begin(first, "h1", "p1"));
  const next = await a.journal.capture(),
    second = await b.journal.capture();
  const results = await Promise.allSettled([
    a.journal.begin(next, "h", "p"),
    b.journal.begin(second, "h", "p"),
  ]);
  assert.deepEqual(
    results.map((r) => r.status),
    ["fulfilled", "rejected"],
  );
  assert.equal(a.journal.blocksSend(), true);
  const receipt = results[0].value;
  await a.journal.accept(receipt, handle, bytes, () => true);
  assert.equal(a.state(), "my sentence");
  assert.equal(a.journal.blocksSend(), true);
  assert.equal(b.journal.blocksSend(), true);
  assert.equal(a.journal.lookup("h").present, true);
});
test("lost acknowledgement, removal, re-open and lookup never put a snapshot back", async () => {
  const { open, cells } = rig();
  const a = open();
  a.buffer.save("keep it");
  const c = await a.journal.capture();
  assert(!JSON.stringify([...cells]).includes("keep it"));
  const intent = await a.journal.begin(c, "same", "pub");
  a.lose();
  await assert.rejects(a.journal.accept(intent, handle, bytes, () => true));
  a.journal.refresh();
  assert.equal(a.journal.lookup("same").state, "accepted");
  await a.journal.remove("same");
  a.close();
  const b = open();
  assert.equal(b.state(), "keep it");
  assert.equal(b.journal.lookup("same").state, "accepted");
  assert.equal(b.journal.lookup("same").present, false);
  assert.equal(b.journal.blocksSend(), false);
  await assert.rejects(b.journal.begin(await b.journal.capture(), "same", "again"));
  assert.equal(b.journal.getSnapshot().items.length, 0);
  assert(!JSON.stringify([...cells]).includes("caption"));
});
test("pending text restored into a different window still requires confirmation after removing materials", async () => {
  const { open } = rig();
  const a = open();
  a.buffer.save("A");
  a.buffer.submitted("waiting");
  const reservation = await a.journal.begin(await a.journal.capture(), "h", "p");
  await a.journal.accept(reservation, handle, bytes, () => true);
  const b = open();
  await b.journal.remove("h");
  assert.equal(b.state(), "A");
  assert(b.buffer.needsAdoption());
});
test("an edit after removal ends persistence even if the text returns before the lock callback", async () => {
  const { open, cells } = rig();
  const a = open();
  a.buffer.save("protected-A");
  const reservation = await a.journal.begin(await a.journal.capture(), "h", "p");
  await a.journal.accept(reservation, handle, bytes, () => true);
  await a.journal.remove("h");
  a.buffer.save("B");
  a.buffer.save("protected-A");
  await afterEdit();
  assert.equal(a.state(), "protected-A");
  assert(!JSON.stringify([...cells]).includes("protected-A"));
  const stored = JSON.stringify([...cells]);
  a.buffer.save("unrelated next");
  await afterEdit();
  assert.equal(JSON.stringify([...cells]), stored);
});
test("a known review requirement crossing windows is retained, including for identical local text", async () => {
  const { open } = rig();
  const a = open(),
    b = open();
  a.buffer.save("A");
  b.buffer.save("A");
  a.buffer.submitted("earlier");
  const permit = await a.journal.begin(await a.journal.capture(), "h", "p");
  await a.journal.accept(permit, handle, bytes, () => true);
  a.buffer.accepted("earlier", "A");
  await afterEdit();
  await a.journal.remove("h");
  b.journal.refresh();
  assert.equal(b.buffer.needsAdoption(), true);
  assert.equal(b.state(), "A");
});
test("acknowledging shared text must not remove or bless a later material edit", async () => {
  const { open } = rig(),
    a = open();
  a.buffer.save("submitted");
  a.buffer.submitted("msg");
  const intent = await a.journal.begin(await a.journal.capture(), "h", "p");
  await a.journal.accept(intent, handle, bytes, () => true);
  a.buffer.accepted("msg", "submitted");
  assert.equal(a.state(), "submitted");
  assert.equal(a.buffer.needsAdoption(), true);
  await a.journal.remove("h");
  assert.equal(a.buffer.needsAdoption(), true);
  a.close();
  const b = open();
  assert.equal(b.buffer.needsAdoption(), true);
});
test("a reference stores no bytes, persists through mount and stays within the original identity", async () => {
  const { open, cells } = rig(),
    a = open();
  const ticket = await a.journal.begin(await a.journal.capture(), "h", "p");
  await a.journal.accept(ticket, { ...handle, mode: "reference" }, bytes, () => true);
  assert(!JSON.stringify([...cells]).includes("b2s="));
  a.close();
  for (const other of [
    { node: "else" },
    { actor: "other" },
    { target: { ...ref, conversationId: "B" } },
    { target: { ...ref, incarnation: "2" } },
  ]) {
    const view = open({ ...subject, ...other });
    assert.equal(view.journal.lookup("h"), undefined);
  }
  const b = open();
  assert.equal(b.journal.getSnapshot().items[0].handle.id, "photo");
  b.close();
  assert.throws(() => b.journal.lookup("h"));
});
test("a suspended read, replacement of a draft or revocation invalidates the reservation", async () => {
  for (const step of ["stale", "closed", "source"]) {
    const { open } = rig(),
      a = open();
    const ticket = await a.journal.begin(await a.journal.capture(), "h", "p");
    if (step === "stale") {
      a.buffer.save("edited");
      a.buffer.save("");
    }
    if (step === "closed") a.close();
    await assert.rejects(a.journal.accept(ticket, handle, bytes, () => step !== "source"));
    assert.equal(open().journal.getSnapshot().items.length, 0);
  }
});
