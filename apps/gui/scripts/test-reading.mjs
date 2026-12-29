import assert from "node:assert/strict";
import { test } from "node:test";
import { openDebugPort, withShellModelBrowser } from "./shell-model-browser.mjs";

const fixture = {
  entry: "scripts/fixtures/reading.jsx",
  ready: '!!document.querySelector(".composer-draft textarea")',
};
const $ = (selector) => "document.querySelector(" + JSON.stringify(selector) + ")";

test("new conversation: expand real preset controls, select a path, collapse without losing draft", async () => {
  await withShellModelBrowser(async ({ evaluate: e, wait }) => {
    await e("demo.create()");
    const toggle = $(".workspace-directory-advanced > button[aria-expanded]");
    await wait("!!" + $(".workspace-directory-advanced"));
    assert.ok(await e("!!" + toggle));
    const click = async (s) => {
      await wait("!!" + s);
      await e(s + ".click()");
    };
    await click(toggle);
    await click($(".directory-browse"));
    const path = $(".directory-address input");
    await wait(path + "?.value.includes('示例')");
    assert.match(await e("getComputedStyle(" + path + ").fontFamily"), /Maple Mono CN/);
    await click($(".directory-picker-actions button:last-child"));
    await wait($(".directory-field input") + "?.value.includes('示例')");
    await click(toggle);
    await wait(toggle + ".ariaExpanded==='false'");
    await click(toggle);
    await wait($(".directory-field input") + "?.value.includes('示例')");
    assert.equal(await e("demo.writes"), 0);
  }, fixture);
});

test("conversation: mic, receipt and one current live fragment hand off without moving the reading pane", async () => {
  await withShellModelBrowser(async ({ evaluate: e, wait, cdp }) => {
    const height = () => e($(".conversation-reading") + ".clientHeight");
    const start = await height();
    const mic = await e("document.querySelector('.dictation svg').getBoundingClientRect().width");
    assert.ok(mic >= 22, "microphone must not shrink inside the icon button: " + mic);
    await e($(".composer-draft textarea") + ".focus()");
    await cdp("Input.insertText", { text: "面积" });
    await wait("!!" + $(".floating-composer button[type=submit]"));
    await e($(".floating-composer button[type=submit]") + ".click()");
    await wait($(".composer-feedback") + "?.innerText.includes('已收到消息')");
    assert.equal(await height(), start);
    const receiptX = () => e($(".composer-feedback span") + ".getBoundingClientRect().left");
    const before = await receiptX();
    assert.ok(before > (await e("innerWidth/2")));
    const split = [
      { type: "text", text: "先估算" },
      { type: "thinking", thinking: "分区间" },
      { type: "text", text: "结果" },
    ];
    const show = (content) => e("demo.show([['user','面积']]," + JSON.stringify(content) + ")");
    await show(split);
    await wait("document.querySelectorAll('.message-assistant').length===2");
    assert.equal(
      await e("document.querySelectorAll('.message-assistant[data-streaming]').length"),
      1,
    );
    assert.equal(await e("document.body.innerText.includes('正在生成')"), false);
    assert.equal(await height(), start);
    assert.equal(
      await receiptX(),
      before,
      "the navigation appearing must not displace the receipt",
    );
    await show([...split, { type: "thinking", thinking: "检查" }]);
    await wait('!!document.querySelector(".activity-strip[data-running]")');
    assert.equal(await e("!!" + $("[data-streaming]")), false);
    await cdp("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-reduced-motion", value: "reduce" }],
    });
    await show("最终答案");
    const marker = $("[data-streaming] .message-label");
    await wait("!!" + marker);
    assert.equal(await e("getComputedStyle(" + marker + ",'::before').animationName"), "none");
    await e("demo.gap()");
    await wait("!" + marker);
    assert.equal(await e("demo.writes"), 1);
    await wait("!!document.querySelector('[data-streaming]')");
    assert.equal(await e("demo.writes"), 1, "reconnecting only reads the snapshot");
  }, fixture);
});

test("the second click of Send cannot abort the new reply; an independent stop still works", async () => {
  await withShellModelBrowser(async ({ evaluate: e, wait, cdp }) => {
    await e($(".composer-draft textarea") + ".focus()");
    await cdp("Input.insertText", { text: "开始" });
    await wait("!!" + $(".floating-composer button[type=submit]"));
    const center = await e(`(() => {
      const r = document.querySelector(".composer-primary").getBoundingClientRect();
      return {x: r.x + r.width / 2, y: r.y + r.height / 2};
    })()`);
    const click = async (clickCount) => {
      for (const type of ["mousePressed", "mouseReleased"])
        await cdp("Input.dispatchMouseEvent", { type, ...center, button: "left", clickCount });
    };
    await click(1);
    await wait(
      "demo.writes===1 && document.querySelector('.composer-feedback').textContent.includes('已收到')",
    );
    await wait("demo.reads>1");
    const hint = await e("!!document.querySelector('.conversation-start')");
    await e("demo.show([['user','开始']], '进行中')");
    const stop = "button[aria-label=停止当前工作]:enabled";
    await wait("!!" + $(stop));
    assert.ok(
      await e($(stop) + ".contains(document.elementFromPoint(" + center.x + "," + center.y + "))"),
    );
    await click(2);
    assert.deepEqual(await e("[demo.writes,demo.stops]"), [1, 0]);
    assert.equal(hint, false, "a confirmed send retires the first-message hint");
    await click(1);
    await wait("demo.stops===1");
  }, fixture);
});

test("math is local and bounded: streaming text, money, code, blocked commands, wide math and recovery", async () => {
  await withShellModelBrowser(async ({ evaluate: e, wait, cdp }) => {
    await cdp("Emulation.setDeviceMetricsOverride", {
      width: 360,
      height: 576,
      mobile: true,
      deviceScaleFactor: 2,
    });
    const show = async (text) => {
      await e("demo.show([]," + JSON.stringify(text) + ")");
      await wait("!!" + $(".markdown-body"));
      await e("new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(true))))");
    };
    const count = () => e("document.querySelectorAll('.markdown-body .katex math').length");
    const body = () => e($(".markdown-body") + ".innerText");
    await show("起点 $5，终点 $10。\\$x\\$ 与 " + "\x60$y$\x60\n\n$$\n\\frac{a}{b}");
    assert.equal(await count(), 0);
    assert.match(await body(), /\\frac/);
    await show(
      "行内 $x_1$，面积 \\(y^2\\)。\n\n$$\n\\int_0^1 x \\, dx\n$$\n\n\x60\x60\x60math\n\\frac{1}{2}\n\x60\x60\x60",
    );
    await wait("document.querySelectorAll('.markdown-body .katex math').length===4");
    assert.equal(await count(), 4);
    await e("document.fonts.ready.then(()=>true)");
    assert.ok(
      await e(
        "[...document.querySelectorAll('.math-block')].every(b=>getComputedStyle(b).overflowY==='hidden'||b.scrollHeight===b.clientHeight)",
      ),
      "normal math must not have a vertical scrollbar",
    );
    await show("原价 $5，现价 $10；公式 $x+1$。");
    assert.equal(await count(), 1);
    assert.match(await body(), /\$5，现价 \$10/);
    await show("\\[\\frac{3}{7}\\]");
    await wait("!!document.querySelector('math mfrac')");
    assert.equal(await e("document.querySelectorAll('math mfrac').length"), 1);
    await show(
      "$\\badcommand$ 和 $\\includegraphics{https://invalid.example/foo}$\n\n\x60\x60\x60js\n$x$\n\x60\x60\x60",
    );
    assert.equal(await count(), 0);
    assert.match(await body(), /badcommand/);
    assert.equal(await e("!!document.querySelector('.markdown-body img')"), false);
    assert.equal(await e("document.querySelector('.code-block code').innerText.trim()"), "$x$");
    await show("$$\n" + Array(28).fill("x_i").join("+") + "\n$$");
    const block = $(".math-block");
    await wait("!!" + block);
    assert.equal(await e(block + ".scrollWidth>" + block + ".clientWidth"), true);
    assert.ok(await e("document.documentElement.scrollWidth<=innerWidth"));
    await e(
      "Object.defineProperty(navigator, 'clipboard', {value:{writeText:async text => {demo.copied=text}}});document.querySelector('.message-assistant .copy-action button').click()",
    );
    assert.equal(await e("demo.copied"), "$$\n" + Array(28).fill("x_i").join("+") + "\n$$");
    await show("行内 $" + "x".repeat(96) + "$ 结束");
    assert.ok(await e("document.querySelector('.conversation-reading').scrollWidth<=innerWidth"));
    await show("[#6] 示例 [#30] 和 $x^2$");
    assert.match(await body(), /\[#6\] 示例 \[#30\]/);
    await show("$$\nx^2");
    assert.equal(await count(), 0);
    assert.match(await body(), /x\^2/);
    await show("$" + "x".repeat(10000) + "$");
    assert.equal(await count(), 0);
  }, fixture);
});

test("a finished formula does not bounce on archive; paused reading is not pulled to a closing formula", async () => {
  await withShellModelBrowser(async ({ cdp, evaluate: e, wait }) => {
    await cdp("Emulation.setDeviceMetricsOverride", {
      width: 360,
      height: 576,
      mobile: true,
      deviceScaleFactor: 2,
    });
    const entries = [["user", "能用一个例子解释曲线下的面积吗？"]];
    const text =
      "在 $[0,1]$ 上积分：\n\n$$\n\\int_{0}^{1} x^2\\,dx = \\left[\\frac{x^3}{3}\\right]_0^1=\\frac13\n$$\n\n结论：还可以用数值计算核对。";
    const reply = async (rows, value) =>
      e("demo.show(" + JSON.stringify(rows) + "," + JSON.stringify(value) + ")");
    await reply(entries, text);
    await wait("!!document.querySelector('.katex-display')");
    await e("document.fonts.ready.then(()=>true)");
    await e("document.querySelector('.transcript-tail-controls button').click()");
    await wait(
      "document.querySelector('.transcript-tail-controls button').innerText.includes('暂停')",
    );
    const settle = () => e("new Promise(r=>setTimeout(()=>r(true),180))");
    await settle();
    const archive = JSON.stringify([...entries, ["assistant", text]]);
    const positions = await e(`(async()=>{
   const read=document.querySelector('.conversation-reading');
   const y=()=>Math.round(document.querySelector('.markdown-body p:last-child').getBoundingClientRect().top);
   const samples=[y()];
   if(!read.scrollTop)throw Error('test requires an overflowing reply');
   demo.show(${archive});
   for(let i=0;i<8;i++){await new Promise(requestAnimationFrame);samples.push(y())}
   return samples;
 })()`);
    assert.ok(Math.max(...positions) - Math.min(...positions) <= 1, JSON.stringify(positions));
    const many = Array.from({ length: 12 }, (_, i) => [
      "assistant",
      "第 " + i + " 节\n\n" + "阅读材料".repeat(24),
    ]);
    await reply(many, "$$\nx");
    await settle();
    await e("document.querySelector('.transcript-tail-controls button').click()");
    await wait(
      "document.querySelector('.transcript-tail-controls button')?.innerText.includes('跟随新回复')",
    );
    await e("document.querySelector('.conversation-reading').scrollBy(0,-100)");
    await settle();
    const top = () => e("document.querySelector('.conversation-reading').scrollTop");
    const start = await top();
    assert.ok(start > 0);
    await reply(many, text);
    await wait("!!document.querySelector('.katex-display')");
    await settle();
    assert.ok(Math.abs((await top()) - start) <= 1);
  }, fixture);
});

test("a lost acknowledgement stays actionable and never shows success or submits twice", async () => {
  await withShellModelBrowser(async ({ evaluate: e, wait, cdp }) => {
    await e("demo.lose=true;document.querySelector('.composer-draft textarea').focus()");
    await cdp("Input.insertText", { text: "保留这份草稿" });
    await wait("!!" + $(".floating-composer button[type=submit]"));
    await e($(".floating-composer button[type=submit]") + ".click()");
    await wait("!!document.querySelector('.input-pending button')");
    assert.match(await e("document.querySelector('.input-pending').innerText"), /查看发送状态/);
    await e("document.querySelector('.input-pending button').click()");
    await wait("demo.lookups>0");
    assert.equal(await e("document.querySelector('.composer-feedback').textContent"), "");
    assert.equal(
      await e("document.querySelector('.composer-draft textarea').value"),
      "保留这份草稿",
    );
    assert.equal(await e("demo.writes"), 1);
  }, fixture);
});

test("only a Fetch-blocked blank browser is reacquired, before opening the reading fixture", async () => {
  const ports = [6000, 10080, 40126];
  const closed = [];
  async function launch() {
    const port = ports.shift();
    return { port: async () => port, close: async () => closed.push(port) };
  }
  const ready = await openDebugPort(launch);
  assert.equal(ready.port, 40126);
  assert.deepEqual(closed, [6000, 10080]);
  await ready.close();
  assert.deepEqual(closed, [6000, 10080, 40126]);
  let attempts = 0;
  await assert.rejects(
    openDebugPort(async () => {
      attempts++;
      return {
        port: async () => {
          throw new Error("unavailable");
        },
        close: async () => closed.push(0),
      };
    }),
    /unavailable/,
  );
  assert.equal(attempts, 1);
  assert.equal(closed.at(-1), 0);
  const blocked = [];
  await assert.rejects(
    openDebugPort(async () => ({
      port: async () => 6000,
      close: async () => blocked.push(6000),
    })),
    /No Fetch-compatible/,
  );
  assert.equal(blocked.length, 4);
});
