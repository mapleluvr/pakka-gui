import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";

const { outputFiles } = await build({
  stdin: {
    contents: `
      export { profileKey } from "./src/features/profiles/profileState.ts";
      export { claimPending, clearPending, readPending } from "./src/integrations/pakka/pending.ts";
    `,
    resolveDir: import.meta.dirname + "/..",
  },
  bundle: true,
  format: "esm",
  write: false,
});
const { profileKey, claimPending, clearPending, readPending } = await import(
  `data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString("base64")}`
);

const node = { nodeId: "node-a", origin: "https://example.invalid", person: { id: "person-a" } };

test("Profile slots follow a paired node across endpoints and isolate people, Sessions and Conversations", () => {
  const slot = profileKey(node, "session-a", "same-id");
  assert.equal(
    profileKey({ ...node, origin: "https://alternate.invalid" }, "session-a", "same-id"),
    slot,
  );
  assert.notEqual(profileKey({ ...node, nodeId: "node-b" }, "session-a", "same-id"), slot);
  assert.notEqual(
    profileKey({ ...node, person: { id: "person-b" } }, "session-a", "same-id"),
    slot,
  );
  assert.notEqual(profileKey(node, "session-b", "same-id"), slot);
  assert.notEqual(profileKey(node, "session-a", "other-id"), slot);
  assert.notEqual(profileKey(node, "catalog-operation"), slot);
});

test("a second Profile surface cannot replace or clear the original pending catalog request", () => {
  const values = new Map();
  globalThis.sessionStorage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: (key) => values.delete(key),
  };
  try {
    const slot = profileKey(node, "catalog-operation");
    const first = { requestId: "save-preset" };
    const second = { requestId: "promote-fork" };
    const decode = (value) => value;
    assert.deepEqual(claimPending(slot, first, decode), first);
    assert.deepEqual(claimPending(slot, second, decode), first);
    assert.deepEqual(clearPending(slot, second.requestId, decode), first);
    assert.deepEqual(readPending(slot, decode), first);
    assert.equal(clearPending(slot, first.requestId, decode), null);
    assert.deepEqual(claimPending(slot, second, decode), second);
  } finally {
    delete globalThis.sessionStorage;
  }
});
