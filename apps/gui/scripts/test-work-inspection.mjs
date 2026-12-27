import assert from "node:assert/strict";
import { test } from "node:test";
import { withShellModelBrowser } from "./shell-model-browser.mjs";

const options = {
  entry: "scripts/fixtures/input-history.jsx",
  ready: "!!document.querySelector('[aria-label=我的输入]')",
};
const actions = "document.querySelectorAll('.input-receipt .inspect-work')";
const body = "document.querySelector('.work-inspection')?.innerText";
const calls = "workProbe.calls.filter(c=>c.op==='primary-work.read')";
const box = "document.querySelector('[aria-label=消息或命令]')";
async function open({ evaluate, wait }, options = {}) {
  if (options.legacy) {
    await evaluate("workProbe.mount({supported:false})");
    await wait("workProbe.calls.filter(c=>c.op==='input.history').length>=2");
  }
  await evaluate("document.querySelector('[aria-label=我的输入]').click()");
  await wait("document.querySelectorAll('.input-receipt').length===2");
}
async function inspect({ evaluate }, index = 1) {
  assert.equal(await evaluate(actions + ".length"), 2);
  await evaluate(actions + "[" + index + "].click()");
}
test("a later answer does not settle my earlier input: use its receipt and original target; return with focus and draft", async () => {
  await withShellModelBrowser(async (browser) => {
    const { evaluate, cdp, wait } = browser;
    await evaluate(box + ".focus()");
    await cdp("Input.insertText", { text: "下一步草稿" });
    await open(browser);
    assert.equal(await evaluate(calls + ".length"), 0);
    await inspect(browser);
    await wait(body + "?.includes('未决')");
    const read = await evaluate(calls + "[0]");
    assert.equal(read.receiptId, "receipt-1");
    assert.equal(read.target.incarnation, "then-1");
    assert.ok(!("workId" in read));
    assert.match(await evaluate(body), /第 12 次/);
    assert.match(await evaluate(body), /11 组/);
    assert.doesNotMatch(await evaluate(body), /HTTP 400|已完成/);
    assert.deepEqual(
      await evaluate("[...document.querySelectorAll('.work-result')].map(b=>b.textContent.trim())"),
      ["查看 read 结果"],
    );
    await cdp("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape" });
    await wait("document.activeElement===" + actions + "[1]");
    await inspect(browser, 0);
    await wait(body + "?.includes('已答复')");
    assert.equal(await evaluate(calls + "[1].receiptId"), "receipt-0");
    assert.equal(await evaluate(box + ".value"), "下一步草稿");
    assert.deepEqual(
      await evaluate(
        "workProbe.calls.filter(c=>!['hello','list','resource.resolve','resource.history','conversation-configuration.read','input.history','primary-work.read'].includes(c.op))",
      ),
      [],
    );
  }, options);
});
test("the last selected receipt wins over a late read; losing permission removes work evidence", async () => {
  await withShellModelBrowser(async (browser) => {
    const { wait, evaluate } = browser;
    await open(browser);
    await evaluate("workProbe.mode='hold'");
    await inspect(browser);
    await wait("workProbe.deferred.length===1");
    await evaluate("workProbe.mode='found'");
    await inspect(browser, 0);
    await wait(
      "document.querySelector('.work-inspection')?.textContent.includes('work-receipt-0')",
    );
    await evaluate("workProbe.deferred[0]()");
    assert.doesNotMatch(
      await evaluate("document.querySelector('.work-inspection').textContent"),
      /work-receipt-1|未决/,
    );
    await evaluate(
      "workProbe.mode='denied'; document.querySelector('[aria-label=重新核对工作]').click()",
    );
    await wait(body + "?.includes('权限')");
    assert.doesNotMatch(
      await evaluate("document.querySelector('.work-inspection').textContent"),
      /work-receipt|attempt-1/,
    );
    assert.deepEqual(await evaluate(calls + ".map(c=>c.workId??null)"), [
      null,
      null,
      "work-receipt-0",
    ]);
  }, options);
});

test("unlinked, unavailable, local refusal and wrong receipt remain distinguishable and read only", async () => {
  await withShellModelBrowser(async (browser) => {
    const { wait, evaluate } = browser;
    await open(browser);
    for (const [mode, message] of [
      ["unlinked", "尚未找到"],
      ["unavailable", "来源"],
      ["offline", "连接"],
      ["mismatch", "不符"],
      ["local", "本地未发"],
    ]) {
      await evaluate("workProbe.mode=" + JSON.stringify(mode));
      await inspect(browser);
      await wait(body + "?.includes('" + message + "')");
      assert.equal(
        await evaluate(
          "!!document.querySelector('.work-inspection button:not([aria-label=重新核对工作], .work-result)')",
        ),
        false,
      );
      await evaluate("document.querySelector('[aria-label=返回我的输入]').click()");
    }
    await evaluate("workProbe.mode='hold'");
    await inspect(browser);
    await wait("workProbe.deferred.length===1");
    await evaluate("workProbe.abort();workProbe.deferred[0]()");
    await wait("!document.querySelector('.work-inspection')");
    assert.equal(await evaluate("!!document.querySelector('.input-receipt')"), false);
  }, options);
});

test("a stale cursor triggers one pinned tail refresh, not a mix of revisions", async () => {
  await withShellModelBrowser(async (browser) => {
    const { wait, evaluate } = browser;
    await open(browser);
    await evaluate("workProbe.mode='stale'");
    await inspect(browser);
    await wait("!!document.querySelector('.work-pages button')");
    await evaluate("document.querySelector('.work-pages button').click()");
    await wait(body + "?.includes('第 12 次')");
    const requests = await evaluate(calls);
    assert.equal(requests.length, 3);
    assert.equal(requests[1].cursor.workId, requests[1].workId);
    assert.deepEqual(requests[2], { ...requests[0], workId: requests[1].workId });
    assert.doesNotMatch(
      await evaluate("document.querySelector('.work-inspection').textContent"),
      /late-1/,
    );
  }, options);
});

test("a reused call id and a foreign receipt cannot be used for navigation", async () => {
  await withShellModelBrowser(async (browser) => {
    const { wait, evaluate } = browser;
    await evaluate(
      `workProbe.entries.push({...workProbe.entries[1],id:"task-unrelated"});workProbe.items.unshift({...workProbe.items[0],receipt:{...workProbe.items[0].receipt,id:"foreign",actorId:"other"}})`,
    );
    await open(browser);
    await inspect(browser);
    await wait(body + "?.includes('未决')");
    assert.equal(await evaluate("document.querySelectorAll('.work-result').length"), 0);
    assert.equal(await evaluate(calls + "[0].receiptId"), "receipt-1");
  }, options);
});

test("older hosts still show my input receipts without a work request", async () => {
  await withShellModelBrowser(async (browser) => {
    const { evaluate } = browser;
    await open(browser, { legacy: true });
    assert.equal(await evaluate(actions + ".length"), 0);
    assert.match(
      await evaluate("document.querySelector('.conversation-panel').innerText"),
      /主机.*不支持.*工作/,
    );
    assert.equal(await evaluate(calls + ".length"), 0);
  }, options);
});
