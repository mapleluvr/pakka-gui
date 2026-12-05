import assert from "node:assert/strict";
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
