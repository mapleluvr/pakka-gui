import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { withShellModelBrowser } from "./shell-model-browser.mjs";

test("authors bundle a DOM adapter without asking older runtimes for a new shared module", async () => {
  const sdk = JSON.parse(
    await readFile(new URL("../../../packages/sdk/package.json", import.meta.url)),
  );
  assert.ok(sdk.exports["./dom"]?.import, "author-facing DOM bridge");
  const { defineDomView } = await import("@pakka/gui-sdk/dom");
  assert.equal(typeof defineDomView(() => {}), "function");
});

test("Conversation exposes storage checks even without a published menu entry, and rechecks only on request", async () => {
  await withShellModelBrowser(
    async ({ evaluate, wait, cdp }) => {
      await cdp("Emulation.setDeviceMetricsOverride", {
        width: 320,
        height: 450,
        deviceScaleFactor: 2,
        mobile: true,
      });
      await evaluate("document.querySelector('summary').click()");
      await wait("!!document.querySelector('.conversation-plugin-menu')");
      await evaluate("document.querySelector('.mod-check-entry').click()");
      await wait("!!document.querySelector('.mod-checks')?.getClientRects().length");
      const body = () => evaluate("document.querySelector('.mod-checks').innerText");
      assert.match(await body(), /diagram\/mark/);
      assert.match(await body(), /可读/);
      assert.match(await body(), /启用匹配/);
      await evaluate("window.test.change('no-ui')");
      await wait("document.querySelector('.mod-checks').innerText.includes('未加载')");
      assert.match(await body(), /Modpack 模组对齐/);
      assert.match(await body(), /read @1 · 通过/);
      await evaluate("window.test.change('write')");
      await wait("document.querySelector('.mod-checks').innerText.includes('不可写')");
      await evaluate("window.test.change('pending')");
      await wait("document.querySelector('.mod-checks').innerText.includes('不能续行')");
      await evaluate("window.test.change('forbidden')");
      await wait("document.querySelector('.mod-checks').innerText.includes('权限')");
      assert.doesNotMatch(await body(), /diagram/);
      await evaluate("window.test.change('unknown')");
      await wait("document.querySelector('.mod-checks').innerText.includes('未取得')");
      assert.match(await body(), /本机.*1 个/);
      await evaluate("document.querySelector('.mod-check-actions button').click()");
      await wait("document.querySelector('.mod-checks').innerText.includes('均已通过')");
      assert.equal(await evaluate("window.test.count"), 1);
      await evaluate("document.querySelector('[aria-label=关闭校对]').click()");
      await wait("!document.querySelector('.mod-checks')?.getClientRects().length");
      assert.equal(await evaluate("document.activeElement.tagName"), "SUMMARY");
    },
    {
      entry: "scripts/fixtures/checks.jsx",
      ready: "!!window.test && !!document.querySelector('summary')",
    },
  );
});

test("DOM surfaces close independently, preserve accepted work and contain cleanup failures", async () => {
  await withShellModelBrowser(
    async ({ evaluate: run, wait }) => {
      const state = () => run("domTest.state()");
      const open = async (target, generation = "1") => {
        const id = await run(`domTest.open("${target}","${generation}")`);
        await wait(`!!document.querySelector("canvas[data-target='${target}']")`);
        return id;
      };
      const a = await open("alpha");
      const b = await open("beta");
      await run(
        'document.querySelector("canvas").focus(); document.querySelector("canvas").click(); domTest.poke()',
      );
      await run(`domTest.close("${a}");domTest.poke();domTest.finish()`);
      await wait("document.querySelectorAll('canvas').length===1");
      const step = await state();
      assert.deepEqual(step.live, ["beta"]);
      assert.equal(step.accepted, 1);
      assert.equal(step.completed, 1);
      assert.deepEqual(step.calls.alpha, { mount: 1, readEnd: 1, event: 1, release: 1 });
      assert.deepEqual(step.calls.beta, { mount: 1, readEnd: 0, event: 2, release: 0 });
      assert.equal(await run("document.activeElement.tagName === 'CANVAS'"), false);
      await open("alpha");
      await run("domTest.poke()");
      assert.equal((await state()).calls.alpha.event, 2);
      await open("alpha", "2");
      await wait("domTest.state().calls.alpha.mount===3");
      assert.equal((await state()).calls.alpha.readEnd, 2);
      const broken = await open("throws");
      await run(`domTest.close("${broken}")`);
      await wait("domTest.state().notices.some(x=>x.includes('清理'))");
      assert.equal((await state()).calls.throws.release, 1);
      await run("domTest.open('exit')");
      await wait("domTest.state().calls.exit?.release===1");
      await run("domTest.open('broken')");
      await wait("document.body.innerText.includes('关闭界面')");
      await run("document.querySelector('[role=alert] button').click()");
      await wait("!document.body.innerText.includes('关闭界面')");
      assert.equal((await state()).calls.broken.readEnd, 1);
      assert.equal(await run("document.querySelector('#home').innerText"), "工作区");
      await run(`domTest.close("${b}");domTest.remove('alpha');domTest.poke()`);
      assert.equal((await state()).calls.beta.release, 1);
      assert.equal((await state()).calls.alpha.release, 3);
      await wait("!document.querySelector('canvas')");
    },
    {
      entry: "scripts/fixtures/dom-view.jsx",
      alias: { "@pakka/gui-sdk/dom": fileURLToPath(import.meta.resolve("@pakka/gui-sdk/dom")) },
      ready: "!!window.domTest && !!document.querySelector('#home')",
    },
  );
});
