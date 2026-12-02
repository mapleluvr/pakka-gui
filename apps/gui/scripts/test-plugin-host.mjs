import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
const bundle = await build({
  entryPoints: [
    fileURLToPath(new URL("../src/host/registry.ts", import.meta.url)),
  ],
  bundle: true,
  format: "esm",
  platform: "browser",
  write: false,
});
const { createUiRegistry } = await import(
  "data:text/javascript;base64," +
    Buffer.from(bundle.outputFiles[0].contents).toString("base64")
);
const metadata = {
  description: "Reports",
  publisher: "Example",
  source: "@example/reports",
  interaction: "Resident icon",
  capabilities: "Read reports",
};
const plugin = (extra = {}) => ({
  api: 2,
  runtime: "react19-astryx0.7.15",
  id: "reports",
  version: "1.0.0",
  title: "Reports",
  metadata,
  views: [],
  ...extra,
});
const host = () =>
  createUiRegistry({
    resolve: async (reference) => ({ status: "unavailable", reference }),
  });

test("resident-only plugins survive navigation and release their subscriptions on replacement", () => {
  const registry = host();
  registry.publish({
    plugin: plugin({
      residents: [{ id: "indicator", title: "Indicator", render: () => null }],
    }),
    generation: "a",
    bindings: undefined,
  });
  assert.equal(registry.getSnapshot().navigation.length, 0);
  assert.equal(registry.getSnapshot().entries.length, 0);
  const resident = registry.getSnapshot().instances[0];
  assert.equal(resident.placement, "custom");
  let changed = 0,
    disposed = 0;
  resident.ui.subscribeLocation(() => changed++);
  resident.ui.onDispose(() => disposed++);
  registry.publish({
    plugin: plugin({
      id: "reader",
      views: [
        { id: "page", title: "Reading", placement: "page", render: () => null },
      ],
    }),
    generation: "a",
    bindings: undefined,
  });
  const id = registry.open({
    plugin: "reader",
    view: "page",
    resource: { source: "example", type: "conversation", id: "original" },
  });
  registry.setLocation(id);
  assert.equal(resident.ui.getLocation().resource.id, "original");
  registry.setLocation(null);
  assert.equal(changed, 2);
  assert.equal(resident.ui.signal.aborted, false);
  registry.publish({
    plugin: plugin({
      residents: [{ id: "indicator", title: "Indicator", render: () => null }],
    }),
    generation: "b",
    bindings: undefined,
  });
  assert.equal(resident.ui.signal.aborted, true);
  assert.equal(disposed, 1);
  registry.setLocation(id);
  assert.equal(changed, 2);
  assert.throws(() => resident.ui.notice({ tone: "info", message: "late" }));
  registry.dispose();
});

test("registered actions are independent of views and stale actions cannot open UI", async () => {
  const registry = host();
  let release;
  let actionUi;
  const wait = new Promise((resolve) => {
    release = resolve;
  });
  registry.publish({
    plugin: plugin({
      views: [
        {
          id: "custom",
          title: "Custom",
          placement: "custom",
          navigation: true,
          render: () => null,
        },
      ],
      entries: [
        {
          id: "open",
          title: "Reports",
          location: "workbench",
          async run({ ui }) {
            actionUi = ui;
            await wait;
            await ui.open({ plugin: ui.pluginId, view: "custom" });
          },
        },
      ],
    }),
    generation: "one",
    bindings: undefined,
  });
  assert.equal(
    registry.getSnapshot().navigation.length,
    0,
    "v2 views do not imply entry registration",
  );
  const entry = registry.getSnapshot().entries[0];
  const pending = entry.run();
  registry.remove("reports");
  assert.equal(actionUi.signal.aborted, true);
  release();
  await assert.rejects(pending);
  await assert.rejects(entry.run());
  assert.equal(registry.getSnapshot().instances.length, 0);
});

test("an explicit resource resident retains its original identity while reading elsewhere", () => {
  const registry = host();
  registry.publish({
    plugin: plugin({
      residents: [{ id: "indicator", title: "Indicator", render: () => null }],
    }),
    resource: { source: "example", type: "conversation", id: "original" },
    generation: "a",
    bindings: undefined,
  });
  const resident = registry.getSnapshot().instances[0];
  assert.equal(resident.ui.resource.id, "original");
  registry.setLocation(null);
  assert.equal(resident.ui.resource.id, "original");
  registry.remove("reports");
  assert.equal(resident.ui.signal.aborted, true);
  assert.equal(registry.getSnapshot().instances.length, 0);
});
