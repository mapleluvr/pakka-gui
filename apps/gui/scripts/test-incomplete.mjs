import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { identity } from "../../../packages/fleet/test/fixtures.ts";

async function load(path) {
  const result = await build({
    entryPoints: [fileURLToPath(new URL("../src/" + path, import.meta.url))],
    bundle: true,
    format: "esm",
    platform: "browser",
    write: false,
  });
  return import(
    "data:text/javascript;base64," +
      Buffer.from(result.outputFiles[0].text + "\n//# sourceURL=" + path).toString("base64")
  );
}
const { FleetStore } = await load("features/fleet/fleet-store.ts");
function rig(t) {
  const nodes = ["a", "b", "c"].map((key) => {
    const ping = identity().ping();
    const row = {
      nodeId: ping.nodeId,
      displayName: key,
      alias: "",
      endpoints: ["https://" + key],
      pinnedFingerprint: ping.fingerprint,
      lastEndpoint: null,
      lastProtocol: null,
      lastSummary: null,
      addedAt: 1,
    };
    return { ...row, ping };
  });
  const [a, b, c] = nodes;
  const original = nodes.slice(0, 2).map(({ ping, ...row }) => row);
  const mem = {
    raw: JSON.stringify(original),
    writes: 0,
    exchange: 0,
    revoke: 0,
    logout: 0,
    fail: false,
    readFailure: 0,
  };
  const storage = {
    getItem() {
      if (mem.readFailure-- > 0) throw Error("read");
      return mem.raw;
    },
    setItem(_, v) {
      mem.writes++;
      if (mem.fail) throw Error("write");
      mem.raw = v;
    },
  };
  const host = {
    async ping(ep) {
      return [nodes.find((n) => n.endpoints.includes(ep)).ping];
    },
    async parsePairUri(id) {
      return {
        id,
        nodeId: c.nodeId,
        name: c.displayName,
        endpoints: c.endpoints,
        fingerprint: c.pinnedFingerprint,
      };
    },
    async exchange() {
      mem.exchange++;
    },
    async revoke() {
      mem.revoke++;
      if (mem.failRevoke) throw Error("private");
    },
  };
  function open() {
    const s = new FleetStore({ kind: "tauri", host }, storage, async (origin, signal) => ({
      origin,
      signal,
      workbench: {
        async request({ op }) {
          assert.equal(op, "session.logout");
          mem.logout++;
          return { kind: "updated" };
        },
      },
    }));
    t.after(() => s.dispose());
    return s;
  }
  async function pair(s) {
    await s.parsePairUri("one");
    await s.confirmPair("one", c.endpoints[0]);
  }
  return {
    a,
    b,
    c,
    mem,
    open,
    pair,
    original,
    ids: () =>
      open()
        .snapshot()
        .nodes.map((n) => n.nodeId),
  };
}
test("partial roster keeps the original bytes, isolates duplicate IDs and permits A", async (t) => {
  const { a, b, original, open, mem } = rig(t);
  const raw = (mem.raw = JSON.stringify(
    [original[0], { ...original[1], pinnedFingerprint: "broken" }],
    null,
    2,
  ));
  const s = open();
  assert.equal(await s.selectNode(a.nodeId), true);
  assert.equal(mem.raw, raw);
  assert.match(s.snapshot().rosterIssue, /部分/);
  assert.equal(s.snapshot().nodes.length, 1);
  mem.raw = JSON.stringify([...original, original[1]]);
  assert.deepEqual(
    open()
      .snapshot()
      .nodes.map((n) => n.nodeId),
    [a.nodeId],
  );
  mem.raw = JSON.stringify(original);
  await s.retryRoster();
  assert.equal(s.snapshot().rosterIssue, null);
  assert(s.snapshot().nodes.some((n) => n.nodeId === b.nodeId));
});
test("lost first read and late writer cannot erase additions or restore removals", async (t) => {
  const { a, b, c, open, pair, mem, ids } = rig(t);
  const old = open();
  mem.readFailure = 1;
  const fresh = open();
  await pair(fresh);
  assert.deepEqual(ids(), [a.nodeId, b.nodeId, c.nodeId]);
  await old.selectNode(a.nodeId);
  assert.deepEqual(ids(), [a.nodeId, b.nodeId, c.nodeId]);
  await fresh.removeNode(b.nodeId);
  await old.selectNode(b.nodeId);
  assert.deepEqual(ids(), [a.nodeId, c.nodeId]);
  assert(old.snapshot().rosterIssue);
});
test("a conflicting same-node edit stays intact and malformed root never becomes an empty roster", async (t) => {
  const { a, original, open, pair, mem } = rig(t);
  const s = open();
  original[0].alias = "another window";
  const before = (mem.raw = JSON.stringify(original));
  await s.selectNode(a.nodeId);
  assert.equal(mem.raw, before);
  assert(s.snapshot().rosterIssue);
  mem.raw = "{";
  const broken = open();
  await pair(broken);
  assert.equal(mem.raw, "{");
  assert(broken.snapshot().rosterIssue);
  assert.equal(mem.exchange, 1);
});
test("saving is distinct from a connected handshake, exchange or logout", async (t) => {
  const { a, b, c, open, pair, mem, ids } = rig(t);
  const s = open();
  mem.fail = true;
  assert.equal(await s.selectNode(a.nodeId), true);
  const previous = s.snapshot().activeConnection;
  assert(previous);
  assert(s.snapshot().rosterIssue);
  await pair(s);
  assert.equal(mem.exchange, 1);
  assert.equal(s.snapshot().pendingPair, null);
  assert(previous.signal.aborted);
  assert.notEqual(s.snapshot().nodes[0].status, "connected");
  await assert.rejects(() => s.confirmPair("one", c.endpoints[0]));
  mem.fail = false;
  await s.retryRoster();
  assert.deepEqual(ids(), [a.nodeId, b.nodeId, c.nodeId]);
  assert.equal(mem.exchange, 1);
  assert.equal(s.snapshot().rosterIssue, null);
  mem.failRevoke = true;
  await s.logoutNode(c.nodeId);
  assert.equal(mem.logout, 1);
  assert.equal(mem.revoke, 1);
  assert.match(s.snapshot().connectionError, /主机已确认退出/);
  assert.equal(s.snapshot().activeConnection, null);
});

import { withShellModelBrowser } from "./shell-model-browser.mjs";
const browser = (run) =>
  withShellModelBrowser(run, {
    entry: "scripts/fixtures/incomplete.jsx",
    ready: '!!window.probe && probe.pages.length===1 && !!document.querySelector(".input-summary")',
  });

test("a failed list freezes two opaque React drafts and all host routes without remount", async () => {
  await browser(async ({ evaluate: run, wait, cdp }) => {
    for (let i = 0; i < 2; i++) {
      await run("probe.open()");
      await wait("probe.records.length===" + (i + 1));
      await run('document.querySelectorAll("[aria-label=插件备注]")[' + i + "].focus()");
      await cdp("Input.insertText", { text: "未发出" + i });
    }
    await run('probe.tick("fault")');
    await wait('!!document.querySelector(".notice")');
    assert.equal(await run("probe.registry.getSnapshot().instances.length"), 2);
    assert.deepEqual(await run("probe.events"), ["mount", "mount"]);
    assert(!(await run("probe.records[0].ui.signal.aborted")));
    assert(!(await run('document.querySelector("[aria-label=插件备注]").getClientRects().length')));
    assert(!(await run('probe.registry.hasView({plugin:"extension:journal",view:"edit"})')));
    const rejected = await run(`Promise.all(probe.records.flatMap(({ui,bindings})=>[
   ui.open({plugin:"extension:journal",view:"edit"}),
   bindings.operationByRequest("old"),bindings.call("push",{})]).map(p=>p.then(()=>false,()=>true)))`);
    assert.deepEqual(rejected, Array(6).fill(true));
    assert(!(await run('probe.seen.includes("rpc")')));
    assert(!(await run('document.body.innerText.includes("private-native")')));
    await run('probe.tick("ok")');
    await wait(
      '!document.querySelector(".notice") && document.querySelector("[aria-label=插件备注]").getClientRects().length',
    );
    assert.deepEqual(await run("probe.events"), ["mount", "mount"]);
    assert.deepEqual(
      await run('[...document.querySelectorAll("[aria-label=插件备注]")].map(x=>x.value)'),
      ["未发出0", "未发出1"],
    );
    await run('probe.tick("fault")');
    await wait('!!document.querySelector(".notice")');
    for (const mode of ["disabled", "denied", "wrong", "replace", "empty"]) {
      await run('probe.tick("' + mode + '")');
      await wait("!probe.registry.getSnapshot().instances.length");
      assert(await run("probe.records.every(r=>r.bindings.signal.aborted && r.ui.signal.aborted)"));
      if (mode === "empty") break;
      await run('probe.mode="ok"; probe.ext.refresh()');
      await run("probe.open()");
      await wait('!!document.querySelector("[aria-label=插件备注]")');
      assert.equal(await run('document.querySelector("[aria-label=插件备注]").value'), "");
      await run('probe.mode="fault";probe.ext.refresh().catch(()=>{})');
    }
  });
});
test("silent history failure keeps focus and old rows, opening reconciles, same cursor retries", async () => {
  await browser(async ({ evaluate: run, wait, cdp }) => {
    await run('document.querySelector("[aria-label=对话草稿]").focus()');
    await cdp("Input.insertText", { text: "保留草稿" });
    await run('probe.fail="UNKNOWN";probe.refresh()');
    await wait("probe.pages.length===2");
    await run("new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))");
    assert(!(await run('!!document.querySelector("[data-kind=history]")')));
    assert.equal(await run("document.activeElement.value"), "保留草稿");
    await run('document.querySelector(".input-summary").click()');
    await wait('probe.pages.length===3 && !!document.querySelector(".input-preview")');
    assert.match(await run("document.body.innerText"), /上次/);
    await run('probe.btn("更早输入").click()');
    await wait('probe.pages.length===4 && !!document.querySelector("[role=alert]")');
    await run('probe.fail=null;probe.btn("更早输入").click()');
    await wait('document.querySelector(".input-preview")?.textContent==="以前的输入"');
    assert.deepEqual(await run("probe.pages.slice(3)"), [
      ["input.history", "r1"],
      ["input.history", "r1"],
    ]);
    await run('probe.fail="FORBIDDEN";document.querySelector(".input-refresh").click()');
    await wait('!document.querySelector(".input-preview")');
    assert.equal(await run('document.querySelector("[aria-label=对话草稿]").value'), "保留草稿");
  });
});

test("history is readable while the new baseline is pending; focus resumes a stopped subscription", async () => {
  await withShellModelBrowser(
    async ({ evaluate: e, wait }) => {
      await e(`demo.show([["assistant","阅读位置"]]); window.streams=0;
 const Real=EventSource;window.EventSource=class extends Real{
 constructor(...args){super(...args);streams++}
 dispatchEvent(ev){if(!window.resume){window.release=()=>{window.resume=true;super.dispatchEvent(ev)};return true}return super.dispatchEvent(ev)}
 };`);
      await wait("document.body.innerText.includes('阅读位置')");
      for (let i = 0; i < 4; i++) {
        await e("demo.gap()");
        if (i < 3) await wait("streams===" + (i + 1));
      }
      await wait("document.body.innerText.includes('同步已暂停')");
      await e("window.dispatchEvent(new Event('focus'));window.dispatchEvent(new Event('focus'))");
      await wait("streams===4");
      assert.match(await e("document.body.innerText"), /已取回记录，等待实时更新/);
      assert.equal(await e("demo.writes"), 0);
      await e("release()");
      await wait("!document.body.innerText.includes('等待实时更新')");
      assert.equal(await e("streams"), 4);
      assert.equal(await e("demo.writes"), 0);
    },
    {
      entry: "scripts/fixtures/reading.jsx",
      ready: "!!document.querySelector('.composer-draft textarea')",
    },
  );
});

test("an accepted login with missing handshake can be checked without exchanging the invite again", async () => {
  await withShellModelBrowser(
    async ({ evaluate: e, wait, cdp }) => {
      await cdp("Emulation.setDeviceMetricsOverride", {
        mobile: true,
        width: 360,
        height: 640,
        deviceScaleFactor: 2,
      });
      await e('audit.btn("登录").click()');
      await wait("audit.exchange===1&&audit.hello===2&&!!document.querySelector('[role=alert]')");
      assert.match(await e('document.querySelector("[role=alert]").textContent'), /已.*凭据.*连接/);
      assert.equal(await e('document.querySelector("input[type=password]").value'), "");
      await e('audit.btn("重新连接").click()');
      await wait("audit.hello===3");
      assert.equal(await e("audit.exchange"), 1);
      await e('audit.btn("取消").click()');
      await wait("!document.querySelector('input[type=password]')?.getClientRects().length");
      await e('document.querySelector("summary").click()');
      await wait('!!document.querySelector("pre")');
      assert.match(await e("document.querySelector('pre').textContent"), /handshake.*502/s);
      assert.doesNotMatch(
        await e("document.querySelector('pre').textContent"),
        /sensitive|synthetic|https?:|localhost|127\.0|token/i,
      );
      assert(await e("document.documentElement.scrollWidth<=innerWidth"));
      await e('audit.btn("清空记录").click()');
      await wait('!document.querySelector("pre").textContent');
      assert.deepEqual(await e("[audit.exchange,audit.hello]"), [1, 3]);
    },
    {
      entry: "scripts/fixtures/diagnostics.jsx",
      ready: 'window.audit?.hello===1 && !!audit.btn("登录")&&!audit.btn("登录").disabled',
    },
  );
});
