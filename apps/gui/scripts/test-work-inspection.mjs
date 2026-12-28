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

const pollCount = "workProbe.calls.filter(c=>c.op==='input.history').length";
const frames = "new Promise(ok=>requestAnimationFrame(()=>requestAnimationFrame(()=>ok(true))))";
async function follow(browser, status, mode) {
  const { evaluate, wait } = browser;
  await open(browser);
  await wait(
    "document.querySelector('[aria-label=刷新输入状态]')?.getAttribute('aria-busy')!=='true'",
  );
  await evaluate(
    "workProbe.phase={status:'" +
      status +
      "',entryId:undefined};workProbe.mode='" +
      mode +
      "';document.querySelector('[aria-label=刷新输入状态]').click()",
  );
  await wait(
    "document.querySelectorAll('.input-status-pill')[1]?.dataset.status==='" + status + "'",
  );
  await inspect(browser);
}
async function transition(browser, phase) {
  const { evaluate, wait } = browser;
  const next = (await evaluate(pollCount)) + 1;
  await evaluate("workProbe.phase=" + JSON.stringify(phase) + ";workProbe.mode='found'");
  await wait(pollCount + ">=" + next);
  await evaluate(frames);
}
test("a queued unlinked receipt gains a work once at delivery without reopening", async () => {
  await withShellModelBrowser(async (browser) => {
    const { wait, evaluate, cdp } = browser;
    await evaluate(box + ".focus()");
    await cdp("Input.insertText", { text: "下一条" });
    await follow(browser, "queued", "unlinked");
    await wait(body + "?.includes('尚未找到')");
    await transition(browser, { status: "done", entryId: "user-1" });
    const text = await evaluate(body);
    assert.match(text, /已答复/);
    assert.doesNotMatch(text, /尚未找到/);
    assert.match(text, /本次工作已结束/);
    assert.deepEqual(
      await evaluate(calls + ".map(c=>[c.receiptId,c.target.incarnation,c.workId??null])"),
      [
        ["receipt-1", "then-1", null],
        ["receipt-1", "then-1", null],
      ],
    );
    assert.equal(await evaluate(box + ".value"), "下一条");
  }, options);
});
test("same receipt: equal polls do nothing, position changes pin the work, late replies cannot replace completion", async () => {
  await withShellModelBrowser(async (browser) => {
    const { evaluate, wait } = browser;
    await follow(browser, "placed", "found");
    await wait(body + "?.includes('结果未决')");
    await transition(browser, { status: "placed" });
    assert.equal(await evaluate(calls + ".length"), 1);
    await transition(browser, { status: "placed", entryId: "user-1" });
    assert.equal(await evaluate(calls + ".length"), 2);
    await evaluate(
      "workProbe.mode='hold';document.querySelector('[aria-label=重新核对工作]').click()",
    );
    await wait("workProbe.deferred.length===1");
    await transition(browser, { status: "done", entryId: "user-1" });
    await evaluate("workProbe.deferred[0]()");
    await evaluate(frames);
    assert.match(await evaluate(body), /本次工作已结束/);
    assert.doesNotMatch(await evaluate(body), /未决|结果未知/);
    const requests = await evaluate(calls);
    const pinned = { ...requests[0], workId: "work-receipt-1" };
    assert.deepEqual(requests, [requests[0], pinned, pinned, pinned]);
  }, options);
});
test("an earlier page cannot land after the selected receipt completes", async () => {
  await withShellModelBrowser(async (browser) => {
    const { evaluate, wait } = browser;
    await follow(browser, "placed", "stale");
    await wait("!!document.querySelector('.work-pages button')");
    await evaluate("workProbe.mode='hold'; document.querySelector('.work-pages button').click()");
    await wait("workProbe.deferred.length===1");
    await transition(browser, { status: "done", entryId: "user-1" });
    await wait(body + "?.includes('本次工作已结束')");
    await evaluate("workProbe.deferred[0]()");
    await evaluate(frames);
    assert.doesNotMatch(await evaluate(body), /本页最后|回到最近|结果未决/);
    const requested = await evaluate(calls);
    assert.equal(requested.length, 3);
    assert.ok(requested[1].cursor);
    assert.deepEqual(requested[2], { ...requested[0], workId: "work-receipt-1" });
  }, options);
});
test("another work can own conversation activity and queued input while my work is answered or unresolved", async () => {
  await withShellModelBrowser(async (browser) => {
    const { wait, evaluate } = browser;
    await open(browser);
    for (const [reason, phrase] of [
      ["active", "对话中有工作正在进行"],
      ["queue", "对话中有输入在排队"],
    ]) {
      await evaluate("workProbe.limit='" + reason + "'");
      for (const index of [0, 1]) {
        await inspect(browser, index);
        await wait("!!document.querySelector('.work-summary')");
        const summary = await evaluate("document.querySelector('.work-summary').innerText");
        assert.ok(summary.includes(phrase), summary);
        assert.match(summary, index ? /结果未决/ : /已答复/);
        assert.doesNotMatch(summary, /工作仍在进行|本次工作正在/);
        await evaluate("document.querySelector('[aria-label=返回我的输入]').click()");
        await wait("!document.querySelector('.work-inspection')");
      }
    }
  }, options);
});
for (const sample of ["full", "gap", "title"]) {
  test(
    "codemode " +
      sample +
      ": count one receipt, locate each readable part, identify missing output",
    async () => {
      await withShellModelBrowser(async (browser) => {
        const { wait, evaluate } = browser;
        await evaluate("workProbe.parts('" + sample + "')");
        await open(browser);
        await inspect(browser);
        await wait("!!document.querySelector('.work-summary')");
        const first = "document.querySelector('.work-inspection ol li')";
        const text = await evaluate(first + ".textContent");
        const labels = await evaluate(
          "[..." + first + ".querySelectorAll('.work-result')].map(b=>b.textContent)",
        );
        assert.match(text, /1 条回执/);
        assert.equal(labels.length, sample === "full" ? 3 : sample === "gap" ? 2 : 1);
        assert.match(labels[0], /标题/);
        if (sample === "title") assert.match(text, /只有标题/);
        else {
          if (sample === "gap") assert.match(text, /第 2 段.*无法定位/);
          else assert.doesNotMatch(text, /无法定位全部结果/);
          assert.match(labels.at(-1), /第 3 段/);
          await evaluate("[..." + first + ".querySelectorAll('.work-result')].at(-1).click()");
          await wait(
            "document.querySelector('.located-content')?.textContent.includes('检查未通过')",
          );
          assert.equal(
            await evaluate("workProbe.calls.find(c=>c.op==='resource.content').content.id"),
            "part-2",
          );
        }
      }, options);
    },
  );
}
