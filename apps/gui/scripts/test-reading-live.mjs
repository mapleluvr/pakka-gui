import { test } from "node:test";
import assert from "node:assert/strict";
import { withShellModelBrowser } from "./shell-model-browser.mjs";

const reading = {
  entry: "scripts/fixtures/reading.jsx",
  ready: "!!document.querySelector('.composer-draft textarea')",
};
function scene() {
  window.one = (s) => document.querySelector(s);
  window.frames = (n) =>
    new Promise((resolve) => {
      const step = () => (--n <= 0 ? resolve(true) : requestAnimationFrame(step));
      requestAnimationFrame(step);
    });
  window.call = (id, cmd) => ({ type: "toolCall", id, name: "bash", arguments: { command: cmd } });
  window.line = (text) => ({ type: "text", text });
  const result = (id) => ({
    role: "toolResult",
    isError: false,
    toolCallId: id,
    toolName: "bash",
    content: [line("编译输出\n".repeat(12))],
  });
  const row = (id, m) => ({ id, kind: "message", conversationId: "reading", messages: [m] });
  const toolPair = (id) => [
    row(id, { role: "assistant", content: [call(id, "build")] }),
    row(id + "-result", result(id)),
  ];
  window.rows = [
    row("ask", { role: "user", content: "检查构建" }),
    ...toolPair("before"),
    row("steer", { role: "user", content: "请保留现有文件" }),
    ...toolPair("after"),
    ...toolPair("third"),
    ...toolPair("fourth"),
  ];
  window.publish = (extra = {}) =>
    demo.archive(rows, { live: { busy: true, tools: [], ...extra } });
  window.view = one(".conversation-reading");
  window.steer = () => one('[data-transcript-key="entry/steer/0"]');
  window.topOf = (el) => el.getBoundingClientRect().top;
  window.pause = () => view.dispatchEvent(new WheelEvent("wheel", { deltaY: -100, bubbles: true }));
  publish();
}

test("opening tool output makes room for Steering on every frame, without waiting for commentary", async () => {
  await withShellModelBrowser(async ({ evaluate: e, wait }) => {
    await e(`(${scene})()`);
    await wait("!!steer() && !!one('.activity-strip')");
    await e("pause();view.scrollTop=0;one('.activity-strip summary').click()");
    await wait("!!one('.tool-card')");
    await e("frames(6)");
    const samples = await e(`(async()=>{
      const a = one('.activity-strip'), card=one('.tool-card');
      const measure=()=>[topOf(steer())-a.getBoundingClientRect().bottom,topOf(steer()),a.offsetHeight];
      const samples=[measure()];card.querySelector('summary').click();
      for(let i=0;i<10;i++){await frames(1);samples.push(measure())}return samples;
    })()`);
    assert.ok(samples.at(-1)[2] > samples[0][2] + 100, JSON.stringify(samples));
    assert.ok(
      samples.every(([gap]) => gap >= 0),
      JSON.stringify(samples),
    );
    assert.ok(samples.at(-1)[1] > samples[0][1] + 100);
    assert.equal(await e("demo.writes"), 0);
  }, reading);
});

test("an active tool reports the latest line before completion and hands off to its result", async () => {
  await withShellModelBrowser(async ({ evaluate: e, wait }) => {
    await e(`(${scene})()`);
    await e(
      `window.advance=(s)=>publish({tools:[{callId:'build',name:'bash',status:'running',output:s}]}); advance('stage 1')`,
    );
    await wait("!!one('.activity-strip[data-running]')");
    await e("frames(4)");
    assert.match(await e("one('.activity-strip[data-running]').innerText"), /stage 1/);
    await e("advance('stage 1\\nstage 2')");
    await wait("one('.activity-strip[data-running]').innerText.includes('stage 2')");
    await e("demo.archive(rows)");
    await wait("!one('.activity-strip[data-running]')");
    assert.doesNotMatch(await e("view.innerText"), /stage [12]/);
  }, reading);
});

test("partial tool arguments are labelled as input, not confused with running output", async () => {
  await withShellModelBrowser(async ({ evaluate: e, wait }) => {
    await e(`(${scene})()`);
    await e(
      `window.args=(s)=>publish({message:{role:'assistant',content:[call('pending',s)]}}); args('npm run')`,
    );
    await wait("!!one('.tool-progress')");
    assert.match(await e("one('.tool-progress').innerText"), /参数.*npm run/);
    await e("one('.activity-strip[data-running] summary').click();args('npm run build')");
    await wait(`one('[data-tool-call-id="pending"]')?.innerText.includes('npm run build')`);
    assert.match(await e(`one('[data-tool-call-id="pending"]').innerText`), /参数/);
    await e(
      `publish({tools:[{callId:'pending',name:'bash',status:'running',output:'已完成 3 个文件'}]})`,
    );
    await wait(`one('[data-tool-call-id="pending"]')?.innerText.includes('已完成 3 个文件')`);
    await e("demo.gap()");
    await wait(`one('[data-tool-call-id="pending"]')?.innerText.includes("上次状态")`);
    assert.match(await e(`one('[data-tool-call-id="pending"]').innerText`), /已完成 3 个文件/);
    assert.equal(await e("!!one('.tool-card .activity-spinner')"), false);
    assert.equal(await e("demo.writes"), 0);
  }, reading);
});

test("same-frame bursts paint their last snapshot; settlement and a gap invalidate queued text", async () => {
  await withShellModelBrowser(async ({ evaluate: e, wait }) => {
    await e(`(${scene})(); window.sendNow=t=>demo.show([['user','构建']],t);sendNow('检查');`);
    await wait(`one('.message-assistant .markdown-body')?.innerText==='检查'`);
    await e("frames(3)");
    // Stall only the paint clock, as in a background tab. Observation and
    // receipt callbacks still run and every frame goes through the decoder.
    await e(
      `window.queue=new Map();window.nextId=51000;window.requestAnimationFrame=fn=>{queue.set(++nextId,fn);return nextId};window.cancelAnimationFrame=id=>queue.delete(id);window.paint=()=>{const jobs=Array.from(queue.values());queue.clear();jobs.forEach(fn=>fn(performance.now()))};window.now=()=>one('.message-assistant .markdown-body')?.innerText;window.pauseTask=()=>new Promise(r=>setTimeout(()=>r(true),65));sendNow('检查一');sendNow('检查二');sendNow('检查三');pauseTask()`,
    );
    assert.notEqual(await e("now()"), "检查三");
    await e("paint()");
    await wait(`now()==='检查三'`);
    await e(
      `sendNow('待确认');sendNow('过期');demo.show([['user','构建'],['assistant','已完成']]);pauseTask()`,
    );
    await wait(`now()==='已完成'`);
    await e("paint();pauseTask()");
    assert.equal(await e("now()"), "已完成");
    await e(`sendNow('不要恢复');sendNow('过期');demo.gap();paint();pauseTask()`);
    assert.equal(await e("now()"), "已完成");
    assert.equal(await e("demo.writes"), 0);
  }, reading);
});

test("only new live prose receives ink; settled, replaced and reduced-motion text reads immediately", async () => {
  await withShellModelBrowser(async ({ evaluate: e, wait, cdp }) => {
    const setMotion = async (value) => {
      await cdp("Emulation.setEmulatedMedia", {
        features: [{ name: "prefers-reduced-motion", value }],
      });
      await wait(`matchMedia('(prefers-reduced-motion: ${value})').matches`);
    };
    // The host may start with reduced motion. Exercise both preferences explicitly.
    await setMotion("no-preference");
    await e(
      `(${scene})();window.showText=text=>demo.show([['user','检查构建']],text);showText('先核对')`,
    );
    await wait(`one('.message-assistant .markdown-body')?.innerText==='先核对'`);
    const observe = async (text) =>
      e(
        `(async()=>{let n=0;showText(${JSON.stringify(text)});for(let i=0;i<10;i++){await frames(1);const ink=CSS.highlights.get('pakka-arriving');if(ink?.size){n++;if(one('.message-assistant .markdown-body').innerText!==${JSON.stringify(text)})throw Error('ink delayed the text')}}return n})()`,
      );
    assert.ok(await observe("先核对所有文件的内容和来源。"));
    await wait(`!CSS.highlights.get('pakka-arriving')?.size`);
    assert.equal(await observe("另一个快照"), 0);
    assert.equal(await e("one('.message-assistant .markdown-body').innerText"), "另一个快照");
    await setMotion("reduce");
    assert.equal(await observe("另一个快照已经完成。"), 0);
    assert.equal(
      await e("one('.message-assistant .markdown-body').innerText"),
      "另一个快照已经完成。",
    );
    await e(`demo.show([['user','检查构建'],['assistant','归档后的正确回答。']])`);
    await wait(`one('.message-assistant .markdown-body')?.innerText==='归档后的正确回答。'`);
    assert.equal(await e(`!!CSS.highlights.get('pakka-arriving')?.size`), false);
  }, reading);
});

test("a rolling preview retains the true start instead of asking for a nonexistent page", async () => {
  await withShellModelBrowser(async ({ evaluate: e, wait }) => {
    await e(`(${scene})();window.items=Array.from({length:34},(_,i)=>({id:'k'+i,kind:'message',
      conversationId:'reading',messages:[{role:'assistant',content:'记录'+i}]}));
      pause();demo.archive(items.slice(0,32));frames(6)`);
    await e("view.scrollTop=0;frames(6)");
    await wait(`!!one('[data-transcript-key="entry/k0/0"]')`);
    await e(`demo.archive(items.slice(1,33),{entriesTruncated:true,olderBeforeId:'k1'});frames(5)`);
    assert.equal(await e('!!one(".history-older")'), false);
    await e(`demo.archive(items.slice(2),{entriesTruncated:true,olderBeforeId:'k2'});frames(5)`);
    assert.equal(await e('!!one(".history-older")'), false);
    assert.equal(await e(`!!one('[data-transcript-key="entry/k0/0"]')`), true);
  }, reading);
});

test("the first earlier-page control cannot displace a paused line as the live window rolls", async () => {
  await withShellModelBrowser(async ({ evaluate: e, wait }) => {
    await e(`(${scene})()`);
    await e(`window.historyRows=Array.from({length:40},(_,i)=>({id:'k'+i,kind:'message',conversationId:'reading',messages:[{role:'assistant',content:'**检查 '+i+'**\\n\\n第二行内容'}]}));
      window.shiftTail=i=>demo.archive(historyRows.slice(i,i+21),{...(i?{olderBeforeId:'k'+i,entriesTruncated:true}:{}),live:{busy:true,tools:[]}});
      window.anchor=()=>one('[data-transcript-key="entry/k18/0"]');pause();shiftTail(0);frames(6)`);
    await e("view.scrollTop=view.scrollHeight;frames(6)");
    await wait("!!anchor()");
    await e("view.scrollTop+=topOf(anchor())-topOf(view)+5;frames(10)");
    const positions = await e(
      `(async()=>{const positions=[topOf(anchor())];
          demo.archive(historyRows.slice(0,21),{olderBeforeId:'k0',entriesTruncated:true,live:{busy:true,tools:[]}});
          for(let j=0;j<5;j++){await frames(1);positions.push(topOf(anchor()))}
          for(let n=1;n<13;n++){shiftTail(n);for(let j=0;j<5;j++){await frames(1);positions.push(topOf(anchor()))}}return positions})()`,
    );
    assert.equal(await e('!!one(".history-older")'), true);
    assert.ok(Math.max(...positions) - Math.min(...positions) <= 2, JSON.stringify(positions));
  }, reading);
});

test("paused viewport keeps its line when live snapshots arrive and earlier rows grow", async () => {
  await withShellModelBrowser(async ({ evaluate: e, wait }) => {
    await e(`(${scene})()`);
    await e(
      `window.change=(n)=>demo.show([...Array.from({length:14},(_,i)=>['assistant',i===9?'段落\\n'.repeat(n%2 ? 8:1):'定位'+i+'\\n'.repeat(2)+'内容'])],[line('后续输出'.repeat(n+1))]);change(0);frames(6)`,
    );
    await e("view.scrollTop=view.scrollHeight;frames(6)");
    await wait("!!one('[data-transcript-key=\"entry/entry-11/0\"]')");
    await e(
      `pause();window.anchor=()=>one('[data-transcript-key="entry/entry-11/0"]');view.scrollTop+=topOf(anchor())-topOf(view)+5;frames(12)`,
    );
    const readings = await e(
      `(async()=>{const ys=[topOf(anchor())];for(let n=1;n<9;n++) {change(n);for(let f=0;f<5;f++){await frames(1);ys.push(topOf(anchor()))}}return ys})()`,
    );
    assert.ok(Math.max(...readings) - Math.min(...readings) <= 2, JSON.stringify(readings));
  }, reading);
});
