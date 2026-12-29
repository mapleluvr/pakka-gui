import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { withShellModelBrowser } from "./shell-model-browser.mjs";

test("two trusted receiver views share one consent and receipt channel, and neither gets the draft", async () => {
  const { createReceiptReview } = await import("@pakka/gui-sdk/receiver");
  const life = new AbortController();
  const accepted = [];
  let resolve;
  const review = createReceiptReview({
    signal: life.signal,
    submit: async (mode) => {
      accepted.push(mode);
      return new Promise((r) => (resolve = r));
    },
  });
  const seen = [];
  review.subscribe(() => seen.push(review.getSnapshot().phase));
  assert.equal(review.getSnapshot().mode, "snapshot");
  review.choose("reference");
  const task = review.confirm();
  await review.confirm();
  review.choose("snapshot");
  assert.equal(review.getSnapshot().mode, "reference");
  assert.deepEqual(accepted, ["reference"]);
  resolve("receipt-1");
  await task;
  assert.equal(review.getSnapshot().receiptId, "receipt-1");
  assert.deepEqual(seen, ["ready", "working", "accepted"]);
  life.abort();
  assert.equal(review.getSnapshot().phase, "closed");
  assert(!review.getSnapshot().receiptId);
  await review.confirm();
  assert.equal(accepted.length, 1);
  const lost = createReceiptReview({
    signal: new AbortController().signal,
    submit: async (m) => {
      accepted.push(m);
      throw Error("sensitive");
    },
  });
  await lost.confirm();
  await lost.confirm();
  assert.equal(lost.getSnapshot().phase, "unconfirmed");
  assert.equal(accepted.length, 2);
  assert(!JSON.stringify(lost.getSnapshot()).includes("sensitive"));
});
test("an independent Canvas receiver can accept once, remove, remount and query without a Composer", async () => {
  await withShellModelBrowser(
    async ({ evaluate, wait }) => {
      const press = async (action) =>
        evaluate(`document.querySelector("[data-step=${action}]").click()`);
      assert.deepEqual(await evaluate("board.counts()"), { publishes: 0, checks: 0, reads: 0 });
      await press("receive");
      await wait("board.status()==='accepted'");
      assert.equal(await evaluate("board.items()"), 1);
      const id = await evaluate("board.id()");
      assert(id);
      assert.equal(await evaluate("board.text()"), "keep my draft");
      await press("remove");
      await wait("board.items()===0");
      await press("reopen");
      await wait("board.status()==='reopened'");
      await press("inspect");
      await wait("board.status()==='removed'");
      assert.equal(await evaluate("board.id()"), id);
      assert.equal(await evaluate("board.text()"), "keep my draft");
      assert.deepEqual(await evaluate("board.counts()"), { publishes: 1, checks: 1, reads: 1 });
      assert.equal(await evaluate("board.items()"), 0);
    },
    { entry: "scripts/fixtures/receipt-board.jsx", ready: "window.board?.status()==='ready'" },
  );
});

test("one visible draft shares its target check, retains live pixels and rejects stale completions", async () => {
  await withShellModelBrowser(
    async ({ evaluate, wait }) => {
      const settle = () =>
        evaluate(
          "new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>setTimeout(done,30))))",
        );
      const check = async (...expected) =>
        assert.deepEqual(await evaluate("panel.seen()"), expected);
      await evaluate("document.querySelector('.draft-materials button').click()");
      await wait("panel.countVisible()===3");
      await settle();
      assert.equal(await evaluate("panel.calls.filter(c=>c==='target').length"), 1);
      await evaluate("panel.remember();panel.clear();panel.tick()");
      await wait("panel.calls.includes('check:b')");
      await settle();
      assert.deepEqual(await evaluate("panel.calls.slice().sort()"), [
        "check:a",
        "check:b",
        "target",
      ]);
      assert(await evaluate("panel.intact()"));
      await evaluate("panel.clear();panel.hold(true);panel.tick()");
      await wait("panel.count()===2");
      await evaluate("panel.hold(false);panel.focus()");
      await wait("panel.calls.filter(c=>c==='check:b').length===2");
      await settle();
      await evaluate("panel.finish(false)");
      await settle();
      await check(true, true, true);
      assert(await evaluate("panel.intact()"));
      await evaluate("panel.hold(true);panel.tick()");
      await wait("panel.count()===2");
      await evaluate("panel.expireA();panel.deny(true);panel.hold(false);panel.focus()");
      await wait("panel.countVisible()===0");
      await evaluate("panel.finish(true)");
      await settle();
      await check(false, false, false);
      await evaluate("panel.deny(false);panel.clear();panel.hide(true);panel.tick();panel.focus()");
      await settle();
      assert.deepEqual(await evaluate("panel.calls"), []);
      await evaluate("panel.hide(false);panel.focus()");
      await wait("panel.countVisible()===2");
      await settle();
      await check(true, false, true);
      assert.deepEqual(
        await evaluate("panel.calls.filter(c=>c==='target'||c.startsWith('read:')).sort()"),
        ["read:b", "target"],
      );
      await evaluate("panel.hold(true);panel.tick()");
      await wait("panel.count()===1");
      await settle();
      await evaluate("panel.rememberLimit();panel.tick()");
      await wait("panel.count()===2");
      await settle();
      assert.equal(
        await evaluate("panel.hitLimit()"),
        true,
        "new rounds cannot renew a stale grant",
      );
      await wait("panel.countVisible()===1");
      await evaluate("panel.finish(true);panel.hold(false)");
      await settle();
      await check(true, false, false);
      await evaluate("panel.focus()");
      await wait("panel.countVisible()===2");
      await evaluate("panel.change(true);panel.tick()");
      await wait("panel.countVisible()===1");
      await check(true, false, false);
      await evaluate("panel.change(false);panel.focus()");
      await wait("panel.countVisible()===2");
      await evaluate("panel.fail(true);panel.tick()");
      await wait("panel.countVisible()===1");
      await check(true, false, false);
      await evaluate("panel.clear();panel.tick()");
      await settle();
      assert.deepEqual(
        await evaluate("panel.calls"),
        ["target"],
        "do not keep pulling a refused reference",
      );
      await evaluate("panel.end()");
      await wait("panel.live()===0 && panel.countVisible()===0");
    },
    {
      entry: "scripts/fixtures/attachment-view.jsx",
      ready: "!!window.panel&&!!document.querySelector('.draft-materials button')",
    },
  );
});
test("author controls only request a preview and drop retired actions and listeners", async () => {
  const { mountSelectionControls } = await import("@pakka/gui-sdk/handoff");
  assert.equal(typeof mountSelectionControls, "function");
  await withShellModelBrowser(
    async ({ evaluate: ev }) => {
      assert.equal(await ev("document.querySelector('button').disabled"), true);
      await ev(
        "slotExample.update({ready:true,picking:true,actions:[{id:'tool',title:'<Palette>'}]})",
      );
      assert.equal(await ev("document.querySelector('button').innerText"), "带回原草稿");
      assert.equal(await ev("document.querySelectorAll('button')[1].innerText"), "<Palette>");
      await ev(
        "window.old=document.querySelectorAll('button')[1];old.click();document.querySelector('button').click()",
      );
      await ev("slotExample.update({ready:true,picking:false,actions:[]});old.click()");
      assert.equal(await ev("document.querySelector('button').innerText"), "分享到草稿");
      await ev(
        "window.old=document.querySelector('button');slotExample.close();old.click();slotExample.close()",
      );
      assert.deepEqual(await ev("slotExample.requests"), ["tool", "draft"]);
      assert.equal(await ev("slotExample.listeners.size"), 0);
      assert.equal(await ev("document.querySelector('button')"), null);
    },
    {
      entry: "scripts/fixtures/material-controls.jsx",
      ready: "!!window.slotExample",
      alias: {
        "@pakka/gui-sdk/handoff": fileURLToPath(import.meta.resolve("@pakka/gui-sdk/handoff")),
      },
    },
  );
});
