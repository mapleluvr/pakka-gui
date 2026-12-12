import assert from "node:assert/strict";
import { test } from "node:test";
import { withShellModelBrowser } from "./shell-model-browser.mjs";

const options = {
  entry: "scripts/fixtures/conversation-picker.jsx",
  ready: "window.picker?.reads.length === 1",
};
const rows = "document.querySelectorAll('[data-model]')";
const search = "document.querySelector('input[type=search]')";
const geometry = `[document.querySelector('dialog[open]'),${search}].flatMap(n=>{const r=n.getBoundingClientRect();return [r.top,r.height]})`;
const writeCalls = "picker.calls.filter(c=>c.op==='model-defaults.write')";
const keys = (modifiers = 0) =>
  `${search}.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true,ctrlKey:${!!modifiers}}))`;

test("search keeps the surface and last page stable; only current results can be applied", async () => {
  await withShellModelBrowser(async ({ evaluate, wait, cdp }) => {
    // Measure the settled dialog, not Astryx's one-time entrance transform.
    await wait("document.querySelector('dialog[open]').getAnimations().length === 0");
    const opening = await evaluate(geometry);
    const hints =
      "document.querySelector('.picker-hints').textContent.replace('正在读取模型目录…','')";
    const initialHints = await evaluate(hints);
    await evaluate("picker.reply(0,Array.from({length:40},(_,i)=>'item-'+i),45)");
    await wait(`${rows}.length === 40`);
    const ready = await evaluate(geometry);
    assert.equal(initialHints, await evaluate(hints), "opening must not swap the keyboard hints");
    const type = async (text, count) => {
      await evaluate(`${search}.focus();${search}.select()`);
      await cdp("Input.insertText", { text });
      await wait(`picker.reads.length===${count}`);
    };
    await type("slow", 2);
    const pending = await evaluate(geometry);
    assert.equal(
      await evaluate(`${rows}.length`),
      40,
      "previous results stay visible during search",
    );
    await evaluate(`${rows}[0].click();${keys()};${keys(1)}`);
    assert.deepEqual(await evaluate(`[picker.chosen,${writeCalls}.length]`), [[], 0]);
    await type("fast", 3);
    await evaluate("picker.reply(2,['latest'])");
    await wait(`${rows}.length===1`);
    await evaluate("picker.reply(1,['late']);new Promise(requestAnimationFrame)");
    await evaluate(keys());
    assert.deepEqual(await evaluate("picker.chosen"), ["latest"]);
    const single = await evaluate(geometry);
    await type("none", 4);
    await evaluate("picker.reply(3,[])");
    await wait(`${rows}.length===0`);
    for (const state of [opening, pending, single, await evaluate(geometry)])
      assert.deepEqual(state, ready);
    await type("none-x", 5);
    assert.equal(await evaluate("document.body.innerText.includes('没有匹配的模型')"), true);
    await evaluate("picker.reply(4,[])");
    await wait("document.querySelector('[role=grid]').ariaBusy==='false'");
  }, options);
});

test("personal defaults retain explicit Thinking consent and reconcile a missing receipt without changing this conversation", async () => {
  await withShellModelBrowser(async ({ evaluate, wait, cdp }) => {
    await evaluate("picker.reply(0,['simple','original','other'])");
    await wait(`${rows}.length===3`);
    await evaluate(keys(1));
    await wait("document.body.innerText.includes('Thinking')");
    assert.equal(await evaluate(`${writeCalls}.length`), 0);
    await evaluate(
      "[...document.querySelectorAll('button')].find(b=>b.innerText.includes('确认改用')).click()",
    );
    await wait("!!picker.finish");
    assert.equal(
      await evaluate("document.body.innerText.includes('待核对')"),
      false,
      "an in-flight request is not a lost response",
    );
    await evaluate("picker.finish(true)");
    await wait("document.body.innerText.includes('核对原默认请求')");
    await evaluate(keys(1));
    await evaluate(
      "[...document.querySelectorAll('button')].find(b=>b.innerText.includes('核对原默认请求')).click()",
    );
    await wait(
      "picker.calls.some(c=>c.op==='model-defaults.lookup')&&!document.body.innerText.includes('核对原默认请求')",
    );
    assert.deepEqual(
      await evaluate(`${writeCalls}.map(c=>[c.change.model.id,c.change.thinkingLevel])`),
      [["simple", null]],
    );
    assert.deepEqual(await evaluate("picker.chosen"), []);
    for (const [width, height] of [
      [390, 844],
      [320, 450],
    ]) {
      await cdp("Emulation.setDeviceMetricsOverride", {
        width,
        height,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await evaluate("new Promise(requestAnimationFrame)");
      assert.ok(
        await evaluate(
          `(()=>{const d=document.querySelector('dialog[open]'),b=${rows}[0].getBoundingClientRect();return d.clientWidth>=d.scrollWidth && b.top>=0 && b.bottom<=innerHeight && ${rows}[0].contains(document.elementFromPoint(b.left+b.width/2,b.top+b.height/2))})()`,
        ),
        "first row stays reachable in a short window",
      );
    }
  }, options);
});

test("page and retry actions keep keyboard navigation on the current results", async () => {
  await withShellModelBrowser(async ({ evaluate, wait, cdp }) => {
    const press = (name) =>
      evaluate(`{
      const b = [...document.querySelectorAll('button')].find(b => (b.ariaLabel || b.innerText) === '${name}');
      b.focus(); b.click()
    }`);
    await evaluate("picker.reply(0,Array.from({length:40},(_,i)=>'item-'+i),42)");
    await wait(`${rows}.length===40`);
    await press("下一页");
    await wait("picker.reads.length===2");
    const next = await evaluate("picker.calls.filter(c=>c.op==='model-catalog.read').at(-1).query");
    assert.equal(next.offset, 40);
    assert.equal(next.revision, "r1");
    await press("设为新对话默认：lab/item-0");
    await evaluate(keys());
    assert.deepEqual(await evaluate(`[picker.chosen,${writeCalls}.length]`), [[], 0]);
    await evaluate("picker.reads[1].reject(Error('stale catalog'))");
    await wait("document.body.innerText.includes('重新读取目录')");
    await press("重新读取目录");
    await wait("picker.reads.length===3");
    await evaluate("picker.reply(2,['new','other'])");
    await wait(`${rows}.length===2`);
    assert.equal(await evaluate(`document.activeElement===${search}`), true);
    for (const key of ["ArrowDown", "Enter"]) {
      await cdp("Input.dispatchKeyEvent", { type: "keyDown", key });
      await cdp("Input.dispatchKeyEvent", { type: "keyUp", key });
    }
    assert.deepEqual(await evaluate("picker.chosen"), ["other"]);
    await press("设为新对话默认：lab/other");
    await wait("!!picker.finish");
    await evaluate("picker.finish(false)");
    await wait("document.querySelector('[aria-label=\"已是新对话默认：lab/other\"]')?.disabled");
    assert.equal(await evaluate(`document.activeElement===${search}`), true);
    assert.equal(await evaluate(`${writeCalls}.length`), 1);
    await wait("document.body.innerText.includes('默认已保存')");
    for (const key of ["ArrowUp", "ArrowDown"]) {
      await cdp("Input.dispatchKeyEvent", { type: "keyDown", key });
      await cdp("Input.dispatchKeyEvent", { type: "keyUp", key });
    }
    assert.equal(
      await evaluate("document.body.innerText.includes('默认已保存')"),
      false,
      "returning to the same row did not perform a second save",
    );
  }, options);
});

test("a short window keeps the last model next to its authentication guidance", async () => {
  await withShellModelBrowser(async ({ evaluate, wait, cdp }) => {
    await cdp("Emulation.setDeviceMetricsOverride", {
      width: 320,
      height: 450,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await evaluate("picker.reply(0,['one','two','three','four','locked'])");
    await wait(`${rows}.length===5 && document.querySelector('dialog').getAnimations().length===0`);
    for (const key of ["ArrowDown", "ArrowDown", "ArrowDown", "ArrowDown", "Enter"]) {
      await cdp("Input.dispatchKeyEvent", { type: "keyDown", key });
      await cdp("Input.dispatchKeyEvent", { type: "keyUp", key });
    }
    await wait("document.querySelector('[role=alert]')?.innerText.includes('lab')");
    const visible = await evaluate(`(() => {
      const row = ${rows}[4];
      const r = row.getBoundingClientRect();
      return row.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
    })()`);
    assert.ok(visible, "the notice must not push its own row out of view");
    assert.deepEqual(await evaluate(`[picker.chosen, ${writeCalls}.length]`), [[], 0]);
  }, options);
});

test("a confirmed switch publishes model and Thinking together through the history rebind", async () => {
  await withShellModelBrowser(
    async ({ evaluate, wait }) => {
      await evaluate("configProbe.catalogs[0]()");
      await wait("configProbe.frames.at(-1)[1]==='a'");
      await evaluate("configProbe.frames.length=0; void configProbe.choose()");
      await wait("configProbe.catalogs.length===2 || configProbe.error");
      assert.equal(await evaluate("configProbe.error"), null);
      await evaluate("configProbe.catalogs[1]()");
      await wait("!configProbe.busy && configProbe.catalogs.length===3");
      await evaluate("configProbe.catalogs[2]()");
      await wait("configProbe.frames.at(-1)[1]==='b'");
      const frames = await evaluate("configProbe.frames");
      assert.ok(
        frames.every(([key, id]) => id && key === "lab/" + id),
        JSON.stringify(frames),
      );
      assert.equal(await evaluate("configProbe.writes"), 1);
      // An unrelated incarnation must lose the preceding model before its catalog returns.
      await evaluate("configProbe.external()");
      await wait("configProbe.catalogs.length===4");
      assert.equal(await evaluate("configProbe.frames.at(-1)[1]"), null);
      await evaluate("configProbe.catalogs[3]()");
      await wait("configProbe.frames.at(-1)[1]==='c'");
    },
    {
      entry: "scripts/fixtures/picker-configuration.jsx",
      ready: "window.configProbe?.catalogs.length===1",
    },
  );
});
