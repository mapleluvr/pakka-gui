import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";
const bundle = await build({
  entryPoints: [
    new URL("../src/features/conversations/workspace-entry.ts", import.meta.url).pathname.replace(
      /^\/([A-Z]:)/,
      "$1",
    ),
  ],
  bundle: true,
  write: false,
  format: "esm",
  platform: "node",
});
const { workspaceEntryState } = await import(
  "data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].text).toString("base64")
);
const empty = { filtered: false, canCreate: true, readyCount: 0, unavailableCount: 0 };
test("a new installation offers Session creation before Conversation creation", () => {
  assert.equal(workspaceEntryState(empty).action, "session");
  assert.equal(
    workspaceEntryState({ ...empty, readyCount: 1, selectedName: "工作" }).action,
    "conversation",
  );
  assert.match(
    workspaceEntryState({ ...empty, readyCount: 1, selectedName: "工作" }).title,
    /工作/,
  );
});
test("unloaded or failed Sessions expose their original sources", () => {
  const state = workspaceEntryState({ ...empty, unavailableCount: 2 });
  assert.equal(state.action, "session");
  assert.equal(state.showSources, true);
  assert.match(state.description, /重新打开/);
});
test("read-only members receive a reason and authorized source discovery", () => {
  for (const readyCount of [0, 1]) {
    const state = workspaceEntryState({ ...empty, canCreate: false, readyCount });
    assert.equal(state.action, null);
    assert.equal(state.showSources, true);
    assert.match(state.description, /没有创建权限/);
  }
});
test("a search without results leads to clearing filters, not creating duplicate work", () => {
  const state = workspaceEntryState({ ...empty, filtered: true, readyCount: 2 });
  assert.equal(state.action, "clear");
  assert.equal(state.showSources, false);
});
