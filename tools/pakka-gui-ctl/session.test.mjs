import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { DriverSession } from "./session.mjs";

function harness() {
  const session = new DriverSession("", "");
  let page = "first";
  let actions = 0;
  const entries = [{ backend: 1, role: "button", name: "Start", state: {} }];
  session.failureEvidence = async () => ["failure.png"];
  session.webview = {
    tree: async () => ({ entries, fingerprint: page }),
    prepareClick: async () => {
      assert.equal(actions, 0);
      return async () => {
        actions++;
        throw new Error("lost action response");
      };
    },
    wait: async (kind, value) =>
      assert.deepEqual([kind, value], ["text", "Existing operation confirmed"]),
  };
  return {
    session,
    change: () => {
      page = "second";
    },
    actionCount: () => actions,
  };
}

test("a changed accessibility snapshot refuses the stale reference before dispatch", async () => {
  const { session, change, actionCount } = harness();
  const first = await session.execute({ op: "snapshot" });
  change();
  const refused = await session.execute({ op: "click", ref: first.data.nodes[0].ref });
  assert.deepEqual([refused.delivery, refused.outcome, actionCount()], ["not-sent", "refused", 0]);
});

test("an interrupted dispatch blocks writes until a fresh snapshot and observed reconciliation", async () => {
  const { session, actionCount } = harness();
  const first = await session.execute({ op: "snapshot" });
  const operation = { op: "click", ref: first.data.nodes[0].ref };
  const lost = await session.execute(operation);
  assert.equal(lost.outcome, "unknown");
  assert.equal(actionCount(), 1);
  assert.equal((await session.execute(operation)).delivery, "not-sent");
  assert.equal(
    (await session.execute({ op: "reconcile", epoch: first.data.epoch, text: "Old state" })).ok,
    false,
  );
  const fresh = await session.execute({ op: "snapshot" });
  const result = await session.execute({
    op: "reconcile",
    epoch: fresh.data.epoch,
    text: "Existing operation confirmed",
  });
  assert.equal(result.ok, true);
  assert.equal(actionCount(), 1);
});

test("a sent action with an unobserved postcondition stays unknown and cannot be replayed", async () => {
  const { session } = harness();
  let sent = 0;
  session.webview.prepareClick = async () => async () => {
    sent++;
  };
  session.webview.wait = async () => {
    throw new Error("Postcondition never became visible");
  };
  const snapshot = await session.execute({ op: "snapshot" });
  const command = {
    op: "click",
    ref: snapshot.data.nodes[0].ref,
    verify: { kind: "text", value: "Completed" },
  };
  const result = await session.execute(command);
  assert.equal(result.outcome, "unknown");
  assert.deepEqual(result.evidence, ["failure.png"]);
  assert.equal((await session.execute(command)).delivery, "not-sent");
  assert.equal(sent, 1);
});

test("an interrupted GUI close does not start another GUI or permit relaunch", async () => {
  const { session } = harness();
  session.child = {};
  session.close = async () => {
    throw new Error("Cannot establish GUI exit");
  };
  session.launch = async () => assert.fail("An uncertain close must not launch another GUI");
  const result = await session.execute({ op: "relaunch" });
  assert.equal(result.outcome, "unknown");
  assert.equal((await session.execute({ op: "relaunch" })).delivery, "not-sent");
});

test("failure to record evidence preserves the unknown outcome and write block", async () => {
  const { session } = harness();
  const directory = await mkdtemp(join(tmpdir(), "pakka-ctl-test-"));
  try {
    session.root = directory;
    delete session.failureEvidence;
    await writeFile(join(directory, "evidence"), "occupied path", { flag: "wx" });
    const snapshot = await session.execute({ op: "snapshot" });
    const command = { op: "click", ref: snapshot.data.nodes[0].ref };
    const result = await session.execute(command);
    assert.equal(result.outcome, "unknown");
    assert.match(result.evidence[0].collectionError, /evidence directory/);
    assert.equal((await session.execute(command)).delivery, "not-sent");
  } finally {
    await rm(directory, { recursive: true });
  }
});
