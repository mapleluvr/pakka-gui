import assert from "node:assert/strict";
import { test } from "node:test";
import { withShellModelBrowser } from "./shell-model-browser.mjs";
const options = {
  entry: "scripts/fixtures/operation-recovery.jsx",
  ready: "!!window.recoveryProbe",
};
test("lost Profile save response is confirmed automatically without another write", async () => {
  await withShellModelBrowser(async ({ evaluate, wait }) => {
    await evaluate('window.recoveryProbe.mutation.run({requestId:"profile-save"})');
    await wait('document.body.textContent.includes("saved")');
    const stats = await evaluate("window.recoveryProbe.stats()");
    assert.equal(stats.writeCount, 1);
    assert.equal(stats.confirmed, 1);
    assert.ok(stats.lookupCount >= 1);
    assert.equal(await evaluate('sessionStorage.getItem("profile-slot")'), null);
  }, options);
});
test("lost message response uses original target and does not resend or claim work is done", async () => {
  await withShellModelBrowser(async ({ evaluate, wait }) => {
    await evaluate(
      'window.recoveryProbe.input.submit(window.recoveryProbe.ref,"original message","prompt")',
    );
    await wait("window.recoveryProbe.stats().confirmed === 1");
    assert.equal((await evaluate("window.recoveryProbe.stats()")).writeCount, 1);
    assert.equal(await evaluate("window.recoveryProbe.input.pending"), null);
  }, options);
});
test("a retained background view pauses lookup and resumes the original request when selected", async () => {
  await withShellModelBrowser(async ({ evaluate, wait }) => {
    await evaluate(
      'window.recoveryProbe.deny();window.recoveryProbe.mutation.run({requestId:"retained-view"})',
    );
    await wait("window.recoveryProbe.stats().lookupCount === 1");
    await evaluate("window.recoveryProbe.focus(false)");
    await evaluate("new Promise(r=>setTimeout(r,1800))");
    assert.equal(await evaluate("window.recoveryProbe.stats().lookupCount"), 1);
    await evaluate("window.recoveryProbe.allow();window.recoveryProbe.focus(true)");
    await wait('document.body.textContent.includes("saved")');
    assert.deepEqual(await evaluate("window.recoveryProbe.stats()"), {
      writeCount: 1,
      lookupCount: 2,
      confirmed: 1,
    });
  }, options);
});
test("unmount stops automatic lookup and retains the unresolved request", async () => {
  await withShellModelBrowser(async ({ evaluate, wait }) => {
    await evaluate(
      'window.recoveryProbe.deny();window.recoveryProbe.mutation.run({requestId:"still-unknown"})',
    );
    await wait("window.recoveryProbe.stats().lookupCount >= 1");
    await evaluate("window.recoveryProbe.close()");
    const count = (await evaluate("window.recoveryProbe.stats()")).lookupCount;
    await evaluate("new Promise(r=>setTimeout(r,1800))");
    assert.equal((await evaluate("window.recoveryProbe.stats()")).lookupCount, count);
    assert.equal(
      JSON.parse(await evaluate('sessionStorage.getItem("profile-slot")')).requestId,
      "still-unknown",
    );
  }, options);
});
