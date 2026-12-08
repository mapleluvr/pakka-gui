import assert from "node:assert/strict";
import test from "node:test";
import { assess, canMerge } from "./policy.mjs";

const repo = "mapleluvr/pakka-gui";
function pr(overrides = {}) {
  return {
    state: "open",
    draft: false,
    user: { login: "mapleluvr" },
    base: { ref: "dev", sha: "base", repo: { full_name: repo } },
    head: { ref: "gui/example", sha: "head", repo: { full_name: repo } },
    labels: [],
    ...overrides,
  };
}
const files = [{ filename: "apps/gui/src/example.tsx", status: "modified" }];

test("only the owner's same-repository non-draft dev PR is eligible", () => {
  assert.equal(assess(pr(), files).automatic, true);
  for (const override of [
    { draft: true },
    { state: "closed" },
    { user: { login: "other" } },
    { base: { ref: "main", repo: { full_name: repo } } },
    { head: { ref: "fork", sha: "head", repo: { full_name: "other/pakka-gui" } } },
    { labels: [{ name: "gate:hold" }] },
  ]) {
    assert.equal(assess(pr(override), files).automatic, false);
  }
});

test("control, verification and authorization changes require manual merge, including renames", () => {
  for (const filename of [
    ".github/workflows/ci.yml",
    "tools/pr-gate/policy.mjs",
    "package.json",
    "apps/tauri/src-tauri/src/state.rs",
    "apps/gui/scripts/test-standalone.mjs",
    "AGENTS.md",
  ]) {
    assert.equal(assess(pr(), [{ filename }]).automatic, false, filename);
    assert.equal(
      assess(pr(), [{ filename: "ordinary.txt", previous_filename: filename }]).automatic,
      false,
    );
  }
});

test("a passed old candidate never authorizes a new head, base, hold or failed verification", () => {
  const plan = { head: "head", base: "base", merge: "merge" };
  const live = pr();
  assert.equal(
    canMerge({ plan, live, files, currentBase: "base", verification: "success", enabled: true }),
    true,
  );
  for (const delta of [
    { verification: "failure" },
    { verification: "skipped" },
    { verification: "cancelled" },
    { currentBase: "new-base" },
    { enabled: false },
    { live: pr({ head: { ...live.head, sha: "new-head" } }) },
    { live: pr({ labels: [{ name: "gate:hold" }] }) },
  ]) {
    assert.equal(
      canMerge({
        plan,
        live,
        files,
        currentBase: "base",
        verification: "success",
        enabled: true,
        ...delta,
      }),
      false,
    );
  }
});
