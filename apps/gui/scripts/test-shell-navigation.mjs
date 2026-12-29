import assert from "node:assert/strict";
import { withShellModelBrowser } from "./shell-model-browser.mjs";
import { test } from "node:test";
import { build } from "esbuild";
const { outputFiles } = await build({
  entryPoints: [
    new URL("../src/app/rail/catalog.ts", import.meta.url).pathname.replace(/^\/(\w:)/, "$1"),
  ],
  bundle: true,
  format: "esm",
  write: false,
});
const api = await import(
  `data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString("base64")}`
);
const navigation = [
  { plugin: "appearance-settings", view: "appearance", placement: "settings", title: "外观" },
  { plugin: "notification-settings", view: "notifications", placement: "settings", title: "通知" },
  { plugin: "extension-settings", view: "facets", placement: "settings", title: "插件" },
  { plugin: "model-settings", view: "connections", placement: "settings", title: "提供商与模型" },
  { plugin: "model-settings", view: "defaults", placement: "settings", title: "新对话默认模型" },
  { plugin: "session-settings", view: "budget", placement: "settings", title: "Session 预算" },
  { plugin: "identity-settings", view: "devices", placement: "settings", title: "设备与访问" },
  { plugin: "conversations", view: "workspace", placement: "page", title: "Session 与对话" },
  { plugin: "books", view: "library", placement: "page", title: "Library" },
];
const view = (plugin, name, resource, placement = "page") => ({
  id: `${plugin}/${name}`,
  plugin,
  view: name,
  placement,
  title: name,
  ui: { resource },
});
const instances = [
  ...navigation.map((n) => view(n.plugin, n.view, undefined, n.placement)),
  view("conversations", "history", {
    source: "pakka",
    type: "conversation",
    id: JSON.stringify(["s", "c"]),
  }),
  view("books", "library", { source: "books", type: "book", id: "book" }),
  view("tools", "temporary"),
];
const directory = { rows: [], sessions: [] };
test("opened includes only resource work and temporary pages; mounted settings remain untouched", () => {
  const state = { navigation, instances, entries: [] };
  const before = instances.slice();
  const result = api.catalog(state, directory);
  assert.equal(result.opened.length, 3);
  assert.deepEqual(
    result.opened.map((e) => e.instance),
    instances.slice(-3),
  );
  assert.deepEqual(state.instances, before);
  assert.deepEqual(
    result.bench.map((entry) => entry.title),
    ["Session 与对话", "Library"],
  );
});
test("pure opened predicate excludes all seven settings and fixed navigation, including workspace", () => {
  assert.equal(typeof api.isOpenedWorkView, "function");
  for (const instance of instances.slice(0, 9))
    assert.equal(api.isOpenedWorkView(instance, navigation), false);
  for (const instance of instances.slice(9))
    assert.equal(api.isOpenedWorkView(instance, navigation), true);
  assert.equal(api.isOpenedWorkView(view("tool", "panel", {}, "panel"), navigation), false);
});
test("settings group puts appearance on this client and all host/plugin settings on current host", () => {
  const result = api.catalog({ navigation, instances, entries: [] }, directory);
  const groups = api.organize("settings", result.settings, "work", directory, api.defaults());
  assert.deepEqual(
    groups.map((g) => g.title),
    ["本客户端", "当前主机"],
  );
  assert.deepEqual(
    groups.map((g) => g.entries.length),
    [1, 6],
  );
});

const overlays = {
  entry: "scripts/fixtures/overlay.jsx",
  ready: "!!document.querySelector('.reading-width')",
};
test("a new toolbar task dismisses the old reading popover without stealing focus", async () => {
  await withShellModelBrowser(async ({ cdp, evaluate, wait }) => {
    const open = "document.querySelector('.reading-width').open";
    const trigger = "document.querySelector('.reading-width summary')";
    await evaluate(trigger + ".click()");
    await wait(open);
    await evaluate("document.querySelector('.workspace button').focus()");
    assert.equal(await evaluate(open), false);
    await evaluate(trigger + ".focus(); " + trigger + ".click()");
    await wait(open);
    await cdp("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape" });
    await wait("!" + open);
    assert.equal(await evaluate("document.activeElement === " + trigger), true);
  }, overlays);
});
test("reading width distinguishes default, persisted and page-only values across storage events", async () => {
  await withShellModelBrowser(async ({ cdp, evaluate, wait }) => {
    const status = "document.querySelector('.reading-width-panel footer span').textContent";
    const action = (index) =>
      evaluate(`document.querySelectorAll('.reading-width-presets button')[${index}].click()`);
    await cdp("Emulation.setDeviceMetricsOverride", {
      width: 1280,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await evaluate("document.querySelector('.reading-width summary').click()");
    await wait("!document.querySelector('.reading-width-panel fieldset').disabled");
    assert.equal(await evaluate(status), "使用默认桌面宽度");
    await action(1);
    await wait(status + " === '桌面偏好已保存到此客户端'");
    assert.equal(
      await evaluate("document.querySelector('.reading-width-panel output').textContent"),
      "820 px",
    );
    await action(0);
    await wait("document.querySelector('.reading-width-panel output').textContent === '640 px'");
    await evaluate("Storage.prototype.setItem=()=>{throw Error('storage unavailable')}");
    await action(2);
    await wait(status + " === '未能保存，仅在当前页面生效'");
    await evaluate("dispatchEvent(new StorageEvent('storage',{key:'unrelated'}))");
    const value = "document.querySelector('.reading-width-panel output').textContent";
    await wait("new Promise(resolve=>requestAnimationFrame(()=>resolve(true)))");
    assert.equal(await evaluate(value), "1040 px");
    await evaluate(
      "dispatchEvent(new StorageEvent('storage',{key:'pakka.layout.desktop.reading-width',storageArea:localStorage}))",
    );
    await wait(status + " === '桌面偏好已保存到此客户端'");
    assert.equal(await evaluate(value), "640 px");
    await evaluate(
      "const oldRead = Storage.prototype.getItem; Storage.prototype.getItem = () => { throw Error('blocked') }; dispatchEvent(new StorageEvent('storage',{key:'pakka.layout.desktop.reading-width'}))",
    );
    await wait(status + " === '无法读取此客户端的桌面偏好'");
    assert.equal(await evaluate(value), "640 px");
    await evaluate(
      "Storage.prototype.getItem = oldRead; localStorage.clear();dispatchEvent(new StorageEvent('storage',{key:null,storageArea:localStorage}))",
    );
    await wait(status + " === '使用默认桌面宽度'");
    assert.equal(await evaluate(value), "820 px");
    await cdp("Emulation.setDeviceMetricsOverride", {
      width: 320,
      height: 450,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await wait("document.querySelector('.reading-width-panel fieldset').disabled");
    assert.equal(
      await evaluate(
        "document.querySelector('.reading-width-panel input')?.getClientRects().length ?? 0",
      ),
      0,
    );
  }, overlays);
});
test("Fleet overlays keep narrow actions reachable and compatibility separate from actual loading", async () => {
  await withShellModelBrowser(async ({ cdp, evaluate, wait }) => {
    await cdp("Emulation.setDeviceMetricsOverride", {
      width: 320,
      height: 450,
      deviceScaleFactor: 1,
      mobile: false,
    });
    const click = (label) =>
      evaluate(
        `[...document.querySelectorAll('button')].find(b=>b.textContent.trim() === '${label}').click()`,
      );
    const card = `(()=>{const d=document.querySelector('dialog[open]'),c=getComputedStyle(d);
 const f=d.querySelector('footer').getBoundingClientRect();
 return c.borderWidth==='0px'&&!c.boxShadow.includes('inset')&&d.scrollWidth<=d.clientWidth && f.bottom<=innerHeight})()`;
    await click("关注");
    await wait("!!document.querySelector('dialog[open]')");
    assert.equal(await evaluate(card), true);
    await click("标为已读");
    assert.deepEqual(await evaluate("window.seen"), {
      id: "1",
      target: { nodeId: "isolated", sessionId: "s", conversationId: "c" },
    });
    await click("关闭");
    await wait("!document.querySelector('dialog[open]')");
    await click("模组");
    await wait("!!document.querySelector('dialog[open]')");
    assert.equal(await evaluate(card), true);
    assert.deepEqual(
      await evaluate(
        "[...document.querySelectorAll('.fleet-mod-row .fleet-pill')].map(x=>x.innerText)",
      ),
      ["已加载", "兼容 · 未确认加载"],
    );
    assert.match(
      await evaluate("document.querySelector('.fleet-mod-summary').innerText"),
      /对话操作.*模组校对/,
    );
    const row = "document.querySelector('.fleet-mod-row')";
    assert.doesNotMatch(await evaluate(row + ".innerText"), /SHA-256/);
    await evaluate(row + ".querySelector('summary').click()");
    assert.match(await evaluate(row + ".innerText"), /SHA-256/);
    await click("返回工作区");
    await wait("!document.querySelector('dialog[open]')");
    // The remembered active node can disappear before the roster refreshes.
    await evaluate("window.fixtureFleet.activeNodeId = 'departed'");
    await click("模组");
    await wait("!!document.querySelector('dialog[open]')");
    const missing = await evaluate("document.querySelector('dialog[open]').innerText");
    assert.match(missing, /选择或配对主机/);
    assert.doesNotMatch(missing, /本地主机|兼容 · 未确认加载/);
    await click("返回工作区");
    await wait("!document.querySelector('dialog[open]')");
    await evaluate(
      "window.fixtureFleet.activeNodeId='isolated'; window.fixtureFleet.nodes[0].modpack = null",
    );
    await click("模组");
    await wait("!!document.querySelector('dialog[open]')");
    const unresolved = await evaluate("document.querySelector('dialog[open]').innerText");
    assert.match(unresolved, /清单未取得时，无法判断扩展兼容性/);
    assert.doesNotMatch(unresolved, /0 个界面已加载|兼容 · 未确认加载/);
  }, overlays);
});
