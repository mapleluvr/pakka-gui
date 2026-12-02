import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";
const { outputFiles } = await build({
  stdin: {
    contents: `export * from './src/features/settings/modelReferenceDraft.ts'; export * from './src/features/settings/modelFields.ts'; export * from './src/features/settings/connectionDraft.ts';`,
    resolveDir: import.meta.dirname + "/..",
  },
  bundle: true,
  format: "esm",
  write: false,
});
const {
  applyReference,
  undoReference,
  editField,
  discardField,
  fieldControls,
  prepareDraft,
} = await import(
  `data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString("base64")}`
);
test("model reference draft: leaf buffers compose with object replacements until explicit save", () => {
  const target = { layer: "definition", provider: "synthetic", model: "test" };
  const path = ["providers", target.provider, "models", 0];
  const base = {
    version: "v",
    protectedPaths: [[...path, "compat", "private"]],
    document: {
      providers: {
        synthetic: {
          models: [{ id: "test", name: "original", reasoning: false }],
        },
      },
    },
  };
  const source = {
    fields: {
      cost: { input: 1, output: 2 },
      thinkingLevelMap: { high: "ref" },
      reasoning: true,
    },
  };
  const start = { target, base, changes: [] };
  assert.throws(() => applyReference(start, source, ["compat"]), /宿主/);
  const applied = applyReference(start, source, [
    "cost",
    "thinkingLevelMap",
    "reasoning",
  ]);
  let draft = applied.draft;
  const set = (p, v, text, error) => {
    draft = {
      ...draft,
      ...editField(draft, { path: p, value: v, text, error }, undefined),
    };
  };
  set(["thinkingLevelMap", "high"], "manual", "manual");
  set(["cost", "input"], undefined, "-", "invalid");
  assert.equal(
    fieldControls(draft).find((c) => c.path.join(".") === "cost.input").text,
    "-",
  );
  assert.throws(() => prepareDraft(draft, null), /修正/);
  assert.equal(undoReference(draft, applied.undo).kept, 2);
  set(["cost", "input"], 3, "3");
  const undone = undoReference(draft, applied.undo);
  assert.equal(undone.kept, 2);
  assert.deepEqual(prepareDraft(undone.draft, null), [
    { path: [...path, "cost"], value: { input: 3, output: 2 } },
    { path: [...path, "thinkingLevelMap"], value: { high: "manual" } },
  ]);
  assert.deepEqual(
    prepareDraft(applyReference(start, source, ["name"]).draft, null),
    [{ path: [...path, "name"], remove: true }],
  );
});

test("editing a reference and a saved value retains spelling without introducing wire edits", () => {
  const model = { id: "m", cost: { input: 1 } },
    path = ["providers", "p", "models", 0],
    cost = ["cost", "input"],
    first = ["inputLimits", "images", "maxPerMessage"],
    second = ["inputLimits", "images", "maxPerRequest"];
  const start = {
    base: {
      version: "fixed",
      protectedPaths: [[...path, "compat", "auth"]],
      document: { providers: { p: { models: [model] } } },
    },
    target: { provider: "p", model: "m", layer: "definition" },
    changes: [],
  };
  let draft = start;
  const set = (path, value, text, error, nativeType) =>
    (draft = {
      ...draft,
      ...editField(
        draft,
        { path, value, text, error, nativeType },
        path === cost ? 1 : undefined,
      ),
    });
  const get = (p) =>
    fieldControls(draft).find((c) => c.path.join(".") === p.join("."));
  set(cost, 1, "1.");
  assert.equal(get(cost).text, "1.");
  assert.throws(() => prepareDraft(draft, null), /没有待保存/);
  set(cost, undefined, "-", "invalid");
  const source = {
    fields: {
      cost: { input: 1, output: 3 },
      inputLimits: { images: { maxPerMessage: 2, maxPerRequest: 4 } },
    },
  };
  const app = applyReference(draft, source, ["cost", "inputLimits"]);
  draft = undoReference(app.draft, app.undo).draft;
  assert.equal(get(cost).text, "-");
  assert.throws(() => prepareDraft(draft, null), /修正/);
  draft = app.draft;
  set(cost, undefined, "-", "invalid");
  const undone = undoReference(draft, app.undo);
  assert.equal(undone.kept, 1);
  draft = undone.draft;
  assert.equal(get(cost).error, "invalid");
  assert.equal(get(["inputLimits"]), undefined);
  assert.throws(() => prepareDraft(draft, null), /修正/);
  draft = app.draft;
  set(cost, 1, "1.");
  assert.equal(get(cost).text, "1.");
  assert.equal(prepareDraft(draft, null).length, 2);
  set(cost, 1.5, "1.5");
  set(first, undefined, "2.", "incomplete", "number");
  assert.throws(() => prepareDraft(draft, null), /修正/);
  set(first, 2, "2.0", undefined, "number");
  const remove = (p) =>
    (draft = {
      ...draft,
      ...editField(draft, { path: p, removal: "local" }, undefined),
    });
  const restore = (p) =>
    (draft = { ...draft, ...discardField(draft, p, undefined) });
  remove(first);
  assert.deepEqual(prepareDraft(draft, null)[1].value, {
    images: { maxPerRequest: 4 },
  });
  restore(first);
  assert.equal(get(first).text, "2.0");
  assert.deepEqual(
    prepareDraft(draft, null)[1].value,
    source.fields.inputLimits,
  );
  assert.equal(undoReference(draft, app.undo).kept, 1);
  set(second, 6, "6");
  remove(second);
  restore(second);
  assert.equal(prepareDraft(draft, null)[1].value.images.maxPerRequest, 6);
  remove(first);
  draft = undoReference(draft, app.undo).draft;
  assert.deepEqual(prepareDraft(draft, null), [
    { path: [...path, "cost"], value: { input: 1.5, output: 3 } },
    { path: [...path, "inputLimits"], value: { images: { maxPerRequest: 6 } } },
  ]);
  draft = start;
  set(first, 3, "3");
  remove(first);
  assert.throws(() => prepareDraft(draft, null), /没有待保存/);
  restore(first);
  assert.equal(prepareDraft(draft, null)[0].value, 3);
  assert.throws(
    () => applyReference(start, { fields: { compat: {} } }, ["compat"]),
    /宿主/,
  );
});
