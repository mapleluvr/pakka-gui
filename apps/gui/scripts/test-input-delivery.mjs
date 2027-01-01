import assert from "node:assert/strict";
import { test } from "node:test";
import { withShellModelBrowser } from "./shell-model-browser.mjs";

const box = "document.querySelector('textarea[aria-label=消息或命令]')";
const options = { entry: "scripts/fixtures/input-delivery.jsx", ready: "!!" + box };
const pending = "document.querySelector('[aria-label=待确认的消息]')";
const retained = "[...document.querySelectorAll('button')].find(b=>b.innerText==='保留为新草稿')";
const type = async ({ cdp, evaluate }, text) => {
  await evaluate(box + ".focus();" + box + ".select()");
  await cdp("Input.insertText", { text });
};
const enter = async ({ cdp, evaluate }) => {
  await evaluate(box + ".focus()");
  for (const type of ["keyDown", "keyUp"])
    await cdp("Input.dispatchKeyEvent", {
      type,
      key: "Enter",
      code: "Enter",
      windowsVirtualKeyCode: 13,
    });
};
async function lose(browser) {
  await type(browser, "A");
  await enter(browser);
  await browser.wait("inputProbe.writes.length===1 && !!" + pending);
}
async function confirm({ wait, evaluate }, status = "unanswered") {
  await wait("!!inputProbe.reply");
  await evaluate(`inputProbe.reply("${status}")`);
  await wait("!inputProbe.pending() && !" + pending);
}
test("a received item protects the pending original and cannot be submitted with Enter even after a remount", async () => {
  await withShellModelBrowser(async (browser) => {
    const { wait, evaluate } = browser;
    await lose(browser);
    await wait("!!inputProbe.reply");
    await evaluate("inputProbe.attach('first')");
    await wait("document.body.innerText.includes('草稿材料 · 1')");
    await enter(browser);
    assert.equal(await evaluate("inputProbe.writes.length"), 1);
    await confirm(browser);
    assert.equal(await evaluate(box + ".value"), "A");
    await wait("!!" + retained);
    await evaluate("inputProbe.mount()");
    await wait("document.querySelector('[data-generation=\\\"2\\\"] .draft-materials')!==null");
    await enter(browser);
    assert.equal(await evaluate("inputProbe.writes.length"), 1);
    await evaluate("inputProbe.remove('first')");
    await wait("!document.body.innerText.includes('草稿材料 · 1')");
    await enter(browser);
    assert.equal(await evaluate("inputProbe.writes.length"), 1);
    assert.equal(await evaluate(box + ".value"), "A");
    await type(browser, "B");
    await type(browser, "A");
    await evaluate("inputProbe.attach('again')");
    await enter(browser);
    assert.equal(await evaluate("inputProbe.writes.length"), 1);
    assert.equal(await evaluate("inputProbe.reads.length"), 1);
  }, options);
});
test("lost response → unanswered: Enter on the idle composer cannot send A again", async () => {
  await withShellModelBrowser(async (browser) => {
    const { evaluate } = browser;
    await lose(browser);
    await confirm(browser);
    const draft = await evaluate(box + ".value");
    await enter(browser);
    const { writes, reads, notices } = await evaluate(
      "({writes:inputProbe.writes,reads:inputProbe.reads,notices:inputProbe.notices})",
    );
    assert.deepEqual(reads, [{ target: writes[0].target, input: writes[0].input }]);
    assert.ok(notices.some((t) => t.includes("未获作答") && t.includes("我的输入")));
    assert.equal(writes.length, 1, "one intentional submit, observation only afterwards");
    assert.equal(draft, "");
  }, options);
});
for (const [edits, status] of [
  [[], "unanswered"],
  [["B", "A"], "unanswered"],
  [["B", "A"], "done"],
]) {
  test(`return before ${status}, A${edits.length ? " → B → A" : ""} keeps exactly the later edits`, async () => {
    await withShellModelBrowser(async (browser) => {
      const { evaluate, wait } = browser;
      await lose(browser);
      for (const edit of edits) await type(browser, edit);
      await evaluate("inputProbe.reply=null;inputProbe.mount()");
      await wait("document.querySelector('.workspace')?.dataset.generation==='2'");
      await confirm(browser, status);
      assert.equal(await evaluate(box + ".value"), edits.length ? "A" : "");
      assert.equal(await evaluate("inputProbe.writes.length"), 1);
      if (edits.length) {
        await enter(browser);
        assert.equal(
          await evaluate("new Set(inputProbe.writes.map(w=>w.input.requestId)).size"),
          2,
        );
      }
    }, options);
  });
}
test("restored legacy text needs an explicit adoption, retained across remount, never submits by itself", async () => {
  await withShellModelBrowser(async (browser) => {
    const { evaluate, wait } = browser;
    await evaluate("inputProbe.legacy()");
    await confirm(browser);
    await evaluate("inputProbe.mount()");
    await wait("document.querySelector('.workspace')?.dataset.generation==='3'");
    await enter(browser);
    assert.equal(await evaluate("inputProbe.writes.length"), 0);
    assert.equal(await evaluate(box + ".value"), "A");
    await evaluate(retained + ".click()");
    assert.equal(await evaluate("inputProbe.writes.length"), 0);
    await enter(browser);
    assert.equal(await evaluate("inputProbe.writes.length"), 1);
  }, options);
});

test("recovery sees only its conversation and does not erase shared content", async () => {
  await withShellModelBrowser(async (browser) => {
    const { evaluate, wait } = browser;
    await lose(browser);
    await evaluate("inputProbe.share('B');inputProbe.mount('other')");
    await wait("document.querySelector('.workspace')?.dataset.generation==='2'");
    assert.equal(await evaluate(box + ".value"), "");
    await type(browser, "A");
    await evaluate("inputProbe.reply=null;inputProbe.mount()");
    await wait("document.querySelector('.workspace')?.dataset.generation==='3'");
    await confirm(browser, "done");
    assert.equal(await evaluate(box + ".value"), "A\n\nB");
    await evaluate("inputProbe.mount('other')");
    await wait("document.querySelector('.workspace')?.dataset.generation==='4'");
    assert.equal(await evaluate(box + ".value"), "A");
    assert.equal(await evaluate("inputProbe.writes.length"), 1);
  }, options);
});

test("an unmatched or revoked lookup cannot unlock the original draft", async () => {
  await withShellModelBrowser(async (browser) => {
    const { evaluate, wait } = browser;
    await lose(browser);
    await wait("!!inputProbe.reply");
    await evaluate("inputProbe.reply('unanswered','someone-else');inputProbe.reply=null");
    await wait(
      "document.body.textContent.includes('原请求身份') || document.body.textContent.includes('没能读取')",
    );
    await enter(browser);
    assert.equal(await evaluate("inputProbe.writes.length"), 1);
    await wait("!!inputProbe.reply");
    await evaluate("inputProbe.revoke();inputProbe.reply('done')");
    await enter(browser);
    assert.equal(await evaluate("inputProbe.writes.length"), 1);
    assert.equal(await evaluate("inputProbe.pending().text"), "A");
    assert.equal(await evaluate(box + ".value"), "A");
  }, options);
});

test("unknown is not final: a manual check must match the pinned receipt, no second write", async () => {
  await withShellModelBrowser(async (browser) => {
    const { evaluate, wait } = browser;
    await evaluate("inputProbe.direct='unknown'; inputProbe.wrongReceipt=true");
    await type(browser, "A");
    await enter(browser);
    const check = "[...document.querySelectorAll('button')].find(b=>b.innerText==='查看发送状态')";
    await wait("inputProbe.pending()?.receiptId && !!" + check);
    const receiptId = await evaluate("inputProbe.pending().receiptId");
    await evaluate(check + ".click()");
    await wait("inputProbe.checks.length===1");
    assert.equal(await evaluate("inputProbe.pending()?.receiptId"), receiptId);
    await enter(browser);
    assert.equal(await evaluate("inputProbe.writes.length"), 1);
    await evaluate("inputProbe.wrongReceipt=false;" + check + ".click()");
    await wait("!inputProbe.pending()");
    assert.equal(await evaluate(box + ".value"), "");
    assert.deepEqual(await evaluate("inputProbe.checks.map(c=>c.id)"), [receiptId, receiptId]);
    assert.equal(await evaluate("inputProbe.writes.length"), 1);
  }, options);
});

test("IME and key repeat do not send, a deliberate Enter does; direct unanswered also retires the submitted draft", async () => {
  await withShellModelBrowser(async (browser) => {
    const { evaluate, wait } = browser;
    await type(browser, "A");
    await evaluate("inputProbe.direct='unanswered'");
    for (const signal of [{ repeat: true }, { isComposing: true }, { keyCode: 229 }])
      await evaluate(
        `${box}.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter', bubbles:true, cancelable:true,...${JSON.stringify(signal)}}))`,
      );
    assert.equal(await evaluate("inputProbe.writes.length"), 0);
    await enter(browser);
    await wait("inputProbe.notices.length===1");
    await enter(browser);
    assert.equal(await evaluate("inputProbe.writes.length"), 1);
    assert.equal(await evaluate(box + ".value"), "");
  }, options);
});

for (const legacy of [false, true]) {
  test(
    "shared appends cannot authorize resending " +
      (legacy ? "an ambiguous restored draft" : "the pending original"),
    async () => {
      await withShellModelBrowser(async (browser) => {
        const { evaluate, wait } = browser;
        if (legacy) await evaluate("inputProbe.legacy()");
        else await lose(browser);
        await wait("!!inputProbe.reply");
        await evaluate("inputProbe.share('B');inputProbe.reply=null;inputProbe.mount()");
        await wait(
          "document.querySelector('.workspace')?.dataset.generation==='" + (legacy ? 3 : 2) + "'",
        );
        await confirm(browser);
        await enter(browser);
        const initial = legacy ? 0 : 1;
        assert.equal(await evaluate("inputProbe.writes.length"), initial);
        assert.equal(await evaluate(box + ".value"), "A\n\nB");
        await evaluate("inputProbe.share('C')");
        await enter(browser);
        assert.equal(await evaluate("inputProbe.writes.length"), initial);
        assert.equal(await evaluate(box + ".value"), "A\n\nB\n\nC");
        if (legacy) await evaluate(retained + ".click()");
        else await type(browser, "B 和 C");
        assert.equal(await evaluate("inputProbe.writes.length"), initial);
        await enter(browser);
        await wait("inputProbe.writes.length===" + (initial + 1));
        assert.equal(
          await evaluate("inputProbe.writes.at(-1).input.text"),
          legacy ? "A\n\nB\n\nC" : "B 和 C",
        );
      }, options);
    },
  );
}
test("ordinary edits and independent shared drafts stay sendable", async () => {
  await withShellModelBrowser(async (browser) => {
    const { evaluate, wait } = browser;
    await lose(browser);
    await type(browser, "B");
    await type(browser, "A");
    await evaluate("inputProbe.share('C')");
    await confirm(browser);
    await evaluate("inputProbe.direct='done'");
    await enter(browser);
    await wait(box + ".value===''");
    await evaluate("inputProbe.share('D')");
    await enter(browser);
    assert.deepEqual(await evaluate("inputProbe.writes.map(c=>c.input.text)"), [
      "A",
      "A\n\nC",
      "D",
    ]);
  }, options);
});

test("an unresolved draft is never disclosed or sent to a replacement host", async () => {
  await withShellModelBrowser(async (browser) => {
    const { evaluate, wait } = browser;
    await lose(browser);
    await evaluate("inputProbe.fingerprint='untrusted';inputProbe.mount()");
    await wait("document.querySelector('.workspace')?.dataset.generation==='2'");
    await evaluate("new Promise(resolve=>setTimeout(()=>resolve(true),1200))");
    assert.deepEqual(
      await evaluate(
        "[inputProbe.reads.length,inputProbe.writes.length,document.querySelector('.composer-draft textarea').value,document.querySelector('.composer-feedback pre')?.textContent??null]",
      ),
      [0, 1, "", null],
    );
  }, options);
});
