import assert from "node:assert/strict";
import test from "node:test";
import { run } from "./controller.mjs";

function fixture() {
  const calls = [];
  const repo = { full_name: "mapleluvr/pakka-gui" };
  const live = {
    number: 1,
    state: "open",
    draft: false,
    user: { login: "mapleluvr" },
    base: { ref: "dev", sha: "base", repo },
    head: { ref: "gui/test", sha: "head", repo },
    labels: [],
    merge_commit_sha: "candidate",
    mergeable: true,
  };
  const files = [{ filename: "apps/gui/src/example.tsx" }];
  const reviews = [];
  const github = {
    paginate: (fn, args) => fn(args),
    rest: {
      pulls: {
        get: async () => ({ data: live }),
        listFiles: async () => files,
        listReviews: async () => reviews,
        merge: async (args) => {
          calls.push(["merge", args]);
          return { data: { merged: true, sha: "merged" } };
        },
      },
      git: {
        getRef: async () => ({ data: { object: { sha: "base" } } }),
        getCommit: async () => ({ data: { parents: [{ sha: "base" }, { sha: "head" }] } }),
      },
      repos: { createCommitStatus: async (args) => calls.push(["status", args]) },
      issues: {
        listComments: async () => [],
        createComment: async (args) => calls.push(["comment", args]),
      },
    },
  };
  const core = {
    setOutput: (name, value) => calls.push([name, value]),
    info() {},
    summary: {
      addHeading() {
        return this;
      },
      addRaw() {
        return this;
      },
      async write() {},
    },
  };
  const context = {
    repo: { owner: "mapleluvr", repo: "pakka-gui" },
    payload: { pull_request: structuredClone(live) },
    serverUrl: "https://github.com",
    runId: 1,
  };
  return {
    calls,
    live,
    reviews,
    github,
    core,
    context,
    phase: "finish",
    verification: "success",
    plan: { head: "head", base: "base", merge: "candidate" },
    enabled: true,
  };
}

test("successful verification merges once using the reviewed head and merge commit method", async () => {
  const f = fixture();
  await run(f);
  const merges = f.calls.filter(([kind]) => kind === "merge");
  assert.equal(merges.length, 1);
  assert.equal(merges[0][1].sha, "head");
  assert.equal(merges[0][1].merge_method, "merge");
});

test("stale head, failed validation, disabled gate and human hold never invoke merge", async () => {
  for (const mutate of [
    (f) => (f.live.head.sha = "new"),
    (f) => (f.verification = "cancelled"),
    (f) => (f.enabled = false),
    (f) => f.live.labels.push({ name: "gate:hold" }),
    (f) => (f.live.base.sha = "new-base"),
    (f) => (f.live.base.ref = "main"),
  ]) {
    const f = fixture();
    mutate(f);
    await run(f);
    assert.equal(
      f.calls.some(([kind]) => kind === "merge"),
      false,
    );
  }
});

test("a human changes-requested review blocks automatic merge", async () => {
  const f = fixture();
  f.reviews.push({ user: { login: "reviewer" }, state: "CHANGES_REQUESTED" });
  await run(f);
  assert.equal(
    f.calls.some(([kind]) => kind === "merge"),
    false,
  );
});

test("lost merge response is queried without issuing another merge", async () => {
  const f = fixture();
  let count = 0;
  f.github.rest.pulls.merge = async () => {
    count++;
    f.live.merged = true;
    f.live.merge_commit_sha = "merged";
    throw new Error("response lost");
  };
  await run(f);
  assert.equal(count, 1);
});

test("a stale synthetic merge cannot authorize candidate execution", async () => {
  const f = fixture();
  f.phase = "plan";
  f.github.rest.git.getCommit = async () => ({
    data: { parents: [{ sha: "old-base" }, { sha: "head" }] },
  });
  await assert.rejects(() => run(f), /stale/);
  assert.equal(
    f.calls.some(([name, value]) => name === "run" && value === "true"),
    false,
  );
});
