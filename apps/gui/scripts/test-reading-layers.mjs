import assert from "node:assert/strict";
import { test } from "node:test";
import { withShellModelBrowser } from "./shell-model-browser.mjs";

const fixture = {
  entry: "scripts/fixtures/reading.jsx",
  ready: '!!document.querySelector(".composer-draft textarea")',
};
function arrange() {
  window.q = (s) => document.querySelector(s);
  window.frames = (n = 4) =>
    new Promise((ok) => {
      const step = () => (--n <= 0 ? ok(true) : requestAnimationFrame(step));
      requestAnimationFrame(step);
    });
  window.view = q(".conversation-reading");
  window.pause = () => view.dispatchEvent(new WheelEvent("wheel", { deltaY: -30 }));
  window.list = Array.from({ length: 1100 }, (_, i) => ({
    id: `k${i + 1}`,
    kind: "message",
    conversationId: "reading",
    messages: [{ role: "assistant", content: `单元 ${i + 1} 记录` }],
  }));
  window.row = (n) => q(`[data-transcript-key="entry/k${n}/0"]`);
  window.y = (n) => row(n)?.getBoundingClientRect().top ?? -99999;
  window.show = (n, width = 32, live) => {
    const first = Math.max(0, n - width);
    demo.archive(list.slice(first, n), {
      entriesTruncated: first > 0,
      olderBeforeId: first ? list[first].id : undefined,
      ...(live ? { live } : {}),
    });
  };
  window.grow = async (from, to) => {
    for (let n = from; n < to; n += 30) {
      show(n);
      await frames(2);
    }
    show(to);
    await frames(6);
  };
  window.pin = async (n) => {
    pause();
    view.scrollTop = 0;
    await frames();
    view.scrollTop += y(n) - view.getBoundingClientRect().top + 8;
    await frames(6);
    return y(n);
  };
  window.latest = () =>
    Array.from(document.querySelectorAll(".transcript-tail-controls button")).find((b) =>
      /回到最新|跟随新回复/.test(b.textContent),
    );
  window.reads = [];
  const original = demo.connection.services.request.bind(demo.connection.services);
  demo.connection.services.request = (cmd, opt) => {
    if (cmd.op === "generation-retry.read") {
      reads.push(cmd.entryIds ?? []);
      return Promise.resolve({
        target: cmd.target,
        current: null,
        items: [],
        now: Date.now(),
        truncated: false,
      });
    }
    if (cmd.op === "resource.assistant-text") {
      reads.push(["assistant"]);
      return Promise.resolve({
        kind: "resource-assistant-text",
        reference: cmd.reference,
        status: "absent",
      });
    }
    return original(cmd, opt);
  };
}

test("shrinking and widening the wire tail cannot discard or displace the retained prefix", async () => {
  await withShellModelBrowser(async ({ evaluate: e, wait }) => {
    await e(`(${arrange})();show(32);frames(6)`);
    await e("grow(50,105)");
    const top = await e("pin(4)");
    assert.ok(top > 0);
    for (const op of ["show(105,16)", "show(105,32)", "show(106,29)", "show(110,44)"]) {
      await e(`${op};frames(5)`);
      assert.ok(Math.abs((await e("y(4)")) - top) <= 1, op);
      assert.equal(await e('!!q(".history-older")'), false);
    }
    await e("latest().click()");
    await wait("!!row(110)");
    await e(`list[109].messages[0].content='校正后的同一条';show(110,44);frames(6)`);
    await wait('view.innerText.includes("校正后的同一条")');
  }, fixture);
});

test("reading while passing 192, then the retention budget, keeps a separate range and the current tail", async () => {
  await withShellModelBrowser(async ({ evaluate: e, wait }) => {
    await e(
      `(${arrange})();demo.connection.serviceFeatures.push('generation-retry.read');show(32);frames(6)`,
    );
    await e("grow(60,192)");
    const top = await e("pin(4)");
    assert.ok(top > 0);
    await e("reads.length=0;show(193);frames(6)");
    assert.ok(Math.abs((await e("y(4)")) - top) <= 1);
    assert.ok(
      await e("reads.length<=2"),
      "inspect only reading neighbourhood + current generation",
    );
    await e("grow(220,850)");
    assert.ok(Math.abs((await e("y(4)")) - top) <= 1);
    assert.equal(await e("!!row(850)"), false);
    assert.equal(await e("!!latest()"), true);
    await e("latest().click()");
    await wait("!!row(850)");
    assert.ok(
      await e("view.scrollHeight>40000"),
      "bounded eviction does not drop every retained page",
    );
    assert.equal(await e("demo.writes"), 0);
  }, fixture);
});

test("a constrained client evicts by payload ahead of count and keeps the reader pinned", async () => {
  await withShellModelBrowser(async ({ evaluate: e, wait }) => {
    await e(`(${arrange})();Object.defineProperty(navigator,"deviceMemory",{value:2,configurable:true});
      for(const item of list.slice(0,210))item.messages[0].content+=' 数据'.repeat(1000);
      show(16,16);frames(7)`);
    const top = await e("pin(2)");
    await e(`(async()=>{for(let j=28;j<=208;j+=12){show(j,16);await frames(2)}})()`);
    assert.ok(Math.abs((await e("y(2)")) - top) < 2);
    await e("latest().click()");
    await wait("!!row(208)");
    assert.equal(await e('!!q(".history-older")'), true);
    assert.ok(await e("Number(row(208).dataset.index) < 160"));
  }, fixture);
});

test("disjoint snapshots leave a navigable seam, no guessed adjacency or accidental scroll to latest", async () => {
  await withShellModelBrowser(async ({ evaluate: e, wait }) => {
    await e(
      `(${arrange})();demo.connection.serviceFeatures.push('resource.window');show(32);frames(7)`,
    );
    const top = await e("pin(4)");
    await e("show(1000);frames(7)");
    assert.ok(Math.abs((await e("y(4)")) - top) <= 1);
    assert.equal(await e('!!latest() && !view.innerText.includes("载入后续记录")'), true);
    await e("latest().click()");
    await wait("!!row(1000)");
    assert.equal(await e("!!row(4)"), false);
  }, fixture);
});

test("opening a conversation in progress keeps the next tool at the end and exposes pause", async () => {
  await withShellModelBrowser(async ({ evaluate: e, wait }) => {
    await e(`(${arrange})();show(30);demo.reopen()`);
    await wait("!!row(30)");
    await e(`view=q('.conversation-reading');frames(7)`);
    assert.ok(await e("view.scrollTop>0 && view.scrollHeight-view.scrollTop-view.clientHeight<=1"));
    await e(`show(30,32,{busy:true,tools:[{callId:'x',name:'read',status:'running'}]});frames(7)`);
    assert.ok(await e("view.scrollHeight-view.scrollTop-view.clientHeight<=1"));
    assert.match(await e('q(".transcript-tail-controls").innerText'), /暂停跟随/);
  }, fixture);
});

test("a tool follows the visible end through declaration and output, unless the reader pauses", async () => {
  await withShellModelBrowser(async ({ evaluate: e, wait }) => {
    await e(`(${arrange})();show(26);frames(9)`);
    await e(`window.distance=()=>view.scrollHeight-view.clientHeight-view.scrollTop;
      window.call=(id)=>({type:'toolCall',id,name:'read',arguments:{file:'报价表.md'}});
      window.addTool=(n,output)=>show(n,32,{busy:true,tools:output?[{callId:'a',name:'read',status:'running',output}]:[],message:{role:'assistant',content:[call('a')]}});
      window.down=()=>view.dispatchEvent(new WheelEvent('wheel',{deltaY:55}));`);
    await e("latest().click();frames(8)");
    assert.ok(await e("distance()<=1"));
    await e("down();frames(3)");
    await e(`addTool(26);frames(6)`);
    await wait(`!!q('.activity-strip')`);
    assert.ok(await e("distance()<=1"), "adding a tool at the visible end keeps it in sight");
    await e(`addTool(26,'第一个文件完成');frames(5)`);
    assert.ok(await e("distance()<=1"));
    await e(`pause();view.scrollTop-=160;frames(5)`);
    const y = await e("view.scrollTop");
    await e(`addTool(27);frames(5)`);
    assert.ok(Math.abs((await e("view.scrollTop")) - y) < 2);
    await e(`down();view.scrollTop=view.scrollHeight;frames(5)`);
    await e(`down();addTool(28);frames(6)`);
    assert.ok(await e("distance()<=1"), "scrolling back to the end re-arms follow");
    await e(`q('.transcript-tail-controls button').click();frames(4)`);
    const held = await e("view.scrollTop");
    await e("addTool(29);frames(5)");
    assert.ok(
      Math.abs((await e("view.scrollTop")) - held) < 2,
      "explicit pause at end survives new tool",
    );
  }, fixture);
});
test("scrolling forward crosses a real gap once and joins the retained live tail without a newer button", async () => {
  await withShellModelBrowser(async ({ evaluate: e, wait }) => {
    await e(
      `(${arrange})();demo.connection.serviceFeatures.push('resource.window');show(32);frames(6)`,
    );
    const top = await e("pin(4)");
    await e(`window.next=[];const request=demo.connection.services.request;
      demo.connection.services.request=(cmd,opt)=>{
        if(cmd.op!=='resource.window'||cmd.direction!=='newer')return request(cmd,opt);
        next.push(cmd.anchor);return new Promise(resolve=>window.deliver=()=>{const entries=list.slice(32,64);resolve({status:'ok',kind:'resource-window',reference:cmd.reference,version:'v',entries,times:entries.map(()=>null),gaps:0,newer:true,older:true})});};
      show(88);frames(6)`);
    assert.ok(Math.abs((await e("y(4)")) - top) < 2);
    assert.equal(await e("next.length"), 0);
    // Virtualized rows can gain height after the first scroll. Establish
    // the actual edge before sending the two gestures, even in a short viewport.
    await e(`window.more=()=>view.dispatchEvent(new WheelEvent('wheel',{deltaY:80}));
      (async()=>{for(let i=0;i<5;i++){
        view.scrollTop=view.scrollHeight;await frames(8);
        if(view.scrollHeight-view.scrollTop-view.clientHeight<=1)break;
      }})()`);
    assert.ok(await e("view.scrollHeight-view.scrollTop-view.clientHeight<=1 && !next.length"));
    await e(`more();more();frames(5)`);
    assert.deepEqual(await e("next"), ["k32"]);
    const edge = await e("y(32)");
    await e(`show(90);deliver();frames(9)`);
    assert.ok(Math.abs((await e("y(32)")) - edge) < 2, "do not jump on attachment");
    await e(`more();view.scrollTop=view.scrollHeight;frames(10)`);
    await wait("!!row(90)");
    assert.equal(await e("Number(row(90).dataset.index)"), 89);
    await e(
      `show(90,32,{busy:true,tools:[],message:{role:'assistant',content:'仍在更新'}});frames(6)`,
    );
    await wait('view.innerText.includes("仍在更新")');
    assert.deepEqual(await e("[next,demo.writes]"), [["k32"], 0]);
  }, fixture);
});

test("the retained newest side reconnects locally after reading past the budget", async () => {
  await withShellModelBrowser(async ({ evaluate: e, wait }) => {
    await e(`(${arrange})();Object.defineProperty(navigator,'deviceMemory',{value:2,configurable:true});
      demo.connection.serviceFeatures.push('resource.window');window.asked=[];
      const request=demo.connection.services.request;demo.connection.services.request=(cmd,opt)=>{
        if(cmd.direction==='newer'){asked.push(cmd.anchor);throw Error('already retained')}
        return request(cmd,opt);
      };show(32);frames(5)`);
    await e("grow(60,245)");
    const top = await e("pin(4)");
    await e("grow(255,410)");
    assert.ok(Math.abs((await e("y(4)")) - top) < 2);
    await e(`window.more=()=>view.dispatchEvent(new WheelEvent('wheel',{deltaY:60}));
      window.end=async()=>{for(let i=0;i<5;i++){view.scrollTop=view.scrollHeight;await frames(4)}};end()`);
    await wait("!!row(255)");
    const edge = await e("y(255)");
    await e("more();frames(12)");
    assert.ok(Math.abs((await e("y(255)")) - edge) < 2, "keep the joining edge");
    // Take over from the temporary anchor once the recycled rows have settled.
    await e("more();end()");
    await wait("!!row(410)");
    assert.deepEqual(await e("[asked,+row(410).dataset.index,demo.writes]"), [[], 255, 0]);
  }, fixture);
});

test("a failed gap never spins; a manual jump wins over late paging", async () => {
  await withShellModelBrowser(async ({ evaluate: e, wait }) => {
    await e(
      `(${arrange})();demo.connection.serviceFeatures.push('resource.window');show(32);frames(6)`,
    );
    await e("pin(4)");
    await e(`window.attempts=[];const request=demo.connection.services.request;
      demo.connection.services.request=(cmd,opt)=>{
        if(cmd.direction!=='newer')return request(cmd,opt);
        return new Promise((resolve,reject)=>attempts.push({resolve,reject,signal:opt.signal}));};
      show(99);frames(6)`);
    await e(`window.more=()=>view.dispatchEvent(new WheelEvent('wheel',{deltaY:60}));
      (async()=>{for(let i=0;i<5;i++){view.scrollTop=view.scrollHeight;await frames(4)}})()`);
    await e("more();frames(4)");
    await wait("attempts.length===1");
    await e('attempts[0].reject(Error("offline"));frames(4)');
    await wait('view.innerText.includes("重试接续")');
    await e("more();more();frames(4)");
    assert.deepEqual(await e("[!!row(32),attempts.length]"), [true, 1]);
    await e(`q('.record-note button').click();frames(4)`);
    await wait("attempts.length===2");
    await e("latest().click();frames(6)");
    assert.ok(await e("attempts[1].signal.aborted"));
    await e('attempts[1].reject(Error("late"));frames(6)');
    assert.deepEqual(await e('[!!row(99),!!row(32),!!q(".record-note"),demo.writes]'), [
      true,
      false,
      false,
      0,
    ]);
  }, fixture);
});

test("a lost base preserves the page; newly authorized archive coordinates restore the paused line", async () => {
  await withShellModelBrowser(async ({ evaluate: e, wait }) => {
    await e(
      `(${arrange})();demo.connection.serviceFeatures.push('resource.window');show(32);frames(6)`,
    );
    const top = await e("pin(4)");
    await e(`window.around=[];const request=demo.connection.services.request;
      demo.connection.services.request=(cmd,opt)=>{if(cmd.op!=='resource.window'||cmd.direction!=='around')return request(cmd,opt);
        around.push(cmd.anchor);const entries=structuredClone(list.slice(0,20));entries[3].messages[0].content='重新核实的第四条';
        return Promise.resolve({kind:'resource-window',reference:cmd.reference,status:'ok',version:'v2',entries,times:entries.map(()=>null),gaps:0,newer:true,older:false});};
      demo.gap();show(111);frames(4)`);
    assert.ok(Math.abs((await e("y(4)")) - top) < 2);
    await wait('row(4)?.innerText.includes("重新核实的第四条")');
    await e("frames(8)");
    assert.ok(Math.abs((await e("y(4)")) - top) < 2);
    assert.deepEqual(await e("[around,demo.writes]"), [["k4"], 0]);
    await e("latest().click()");
    await wait("!!row(111)");
  }, fixture);
});

test("an explicit older-page gesture supersedes slow reconnect positioning without waiting for its reply", async () => {
  await withShellModelBrowser(async ({ evaluate: e, wait }) => {
    await e(
      `(${arrange})();demo.connection.serviceFeatures.push('resource.window');show(32);frames(6)`,
    );
    // Keep the original window visible while the new tail is checked.
    // Start away from the beginning so the user can read its predecessor.
    await e("show(64);frames(6)");
    await e("view.scrollTop=1400;frames(8)");
    await e("pause();frames(6)");
    await e(`window.pages=[];const request=demo.connection.services.request;
      demo.connection.services.request=(cmd,opt)=>{
        if(cmd.op!=='resource.window'||!cmd.anchor)return request(cmd,opt);
        pages.push(cmd.direction);
        const result=entries=>({kind:'resource-window',reference:cmd.reference,status:'ok',version:'s',entries,times:entries.map(()=>null),gaps:0,newer:true,older:true});
        if(cmd.direction==='around')return new Promise(resolve=>window.complete=()=>resolve(result(list.slice(32,64))));
        return Promise.resolve(result(list.slice(0,32)));
      };demo.gap();show(111);frames(4)`);
    await wait("!!window.complete && !row(111)");
    await e("view.scrollTop=0;frames(6)");
    await e("pause();frames(6)");
    assert.deepEqual(await e("pages"), ["around", "older"]);
    await wait("!!row(32)");
    const top = await e("y(33)");
    await e("complete();frames(8)");
    assert.equal(await e("!!row(32)"), true);
    assert.ok(Math.abs((await e("y(33)")) - top) < 2);
    assert.equal(await e("demo.writes"), 0);
  }, fixture);
});

test("offscreen progress stays synchronized without waking the figure reader; reveal consumes latest", async () => {
  await withShellModelBrowser(async ({ evaluate: e, wait }) => {
    await e(
      `(${arrange})();demo.connection.serviceFeatures.push('resource.assistant-text');show(32);frames(6)`,
    );
    const top = await e("pin(4)");
    await e(
      `window.stream = n=> show(32,32,{busy:true,tools:[],message:{role:'assistant',content:'生成阶段 '+n+' <!--pakka-ui:'}});stream(1);frames(6)`,
    );
    await e(`(async()=>{reads.length=0; for(let n=2;n<=14;n++){stream(n);await frames(2)}})()`);
    assert.ok(Math.abs((await e("y(4)")) - top) <= 1);
    assert.equal(await e("reads.length"), 0);
    await e("latest().click()");
    await wait('view.innerText.includes("生成阶段 14") && reads.length>0');
    await e("show(33);frames(6)");
    await wait("!!row(33)");
    assert.equal(await e('!!q("[data-live]")'), false);
  }, fixture);
});

for (const mode of ["collapsed", "expanded", "tool", "continued"])
  test(
    "a 32-entry prepend across a merged activity preserves the reading point: " + mode,
    async () => {
      await withShellModelBrowser(async ({ evaluate: e, wait, cdp }) => {
        await e(`(${arrange})();window.mode="${mode}";
    for(let i=31;i<=33;i++)list[i].messages=[{role:"assistant",content:[{type:"thinking",thinking:"推演记录 "+(i+1)}]}];
    if(mode==="tool"){
      list[31].messages=[{role:"assistant",content:[{type:"toolCall",name:"read",id:"call",arguments:{}}]}];
      list[32].messages=[{role:"toolResult",toolCallId:"call",toolName:"read",isError:false,content:[{type:"text",text:"原结果"}]}];
      list[30].messages=[{role:"assistant",content:[{type:"thinking",thinking:"工具前"}]}];
    }
    const inner=demo.connection.services.request;
    window.pages=[];
    demo.connection.services.request=(cmd,opt)=>{
      if(cmd.op==="resource.history"&&cmd.options?.beforeEntryId){
        pages.push(cmd.options.beforeEntryId);
        return new Promise(resolve=>window.prepend=()=>resolve({history:{status:"loaded",snapshot:{entries:list.slice(0,32),entriesTruncated:false}}}));
      }
      return inner(cmd,opt);
    };
    show(64);frames(8)`);
        await e(
          "view.dispatchEvent(new WheelEvent('wheel',{deltaY:1}));view.scrollTop=0;frames(8)",
        );
        await e("view.scrollTop=0;frames()");
        assert.ok(
          await e("!!q('.activity-strip')"),
          JSON.stringify(await e("[view.scrollTop,view.innerText.slice(0,240)]")),
        );
        await e("pause();frames()");
        if (mode === "expanded" || mode === "tool")
          await e("q('.activity-strip').open=true;frames(5)");
        await e(
          "view.scrollTop+=q('.activity-strip').getBoundingClientRect().top-view.getBoundingClientRect().top+(mode==='expanded'?47:2);frames()",
        );
        await e("pause();pause();frames()");
        await wait("typeof prepend==='function'");
        if (mode === "continued")
          await e("view.scrollTop+=y(36)-view.getBoundingClientRect().top+5;frames()");
        const before = await e("y(mode==='continued'?36:35)");
        assert.ok(before > 0);
        await e("prepend();frames(12)");
        const after = await e("y(mode==='continued'?36:35)");
        assert.ok(Math.abs(after - before) < 2, JSON.stringify({ before, after }));
        assert.deepEqual(await e("pages"), ["k33"]);
        assert.equal(await e("q('.activity-strip')?.open"), mode === "expanded" || mode === "tool");
        const point = await e(
          "({x:view.getBoundingClientRect().left+70,y:view.getBoundingClientRect().top+80})",
        );
        await cdp("Input.dispatchMouseEvent", {
          type: "mouseWheel",
          ...point,
          deltaY: -86,
          deltaX: 0,
        });
        await wait("y(mode==='continued'?36:35)>" + (after + 30));
        assert.equal(await e("demo.writes"), 0);
      }, fixture);
    },
  );

for (const state of ["strip", "edge", "card", "next day", "message"])
  test(
    "seventeen merged tools keep the visible point when a leading date moves: " + state,
    async () => {
      await withShellModelBrowser(async ({ evaluate: e, wait, cdp }) => {
        await cdp("Emulation.setDeviceMetricsOverride", {
          width: 1270,
          height: 860,
          deviceScaleFactor: 1,
          mobile: false,
        });
        await e(`(${arrange})();window.state="${state}";
      demo.connection.serviceFeatures.push('resource.window');
      for(let i=0;i<17;i++){
        const id='build-'+i;
        list[i*2+1].messages=[{role:"assistant",content:[{type:"toolCall",id,name:"read",arguments:{}}]}];
        list[i*2+2].messages=[{role:"toolResult",toolCallId:id,toolName:"read",isError:false,content:[{type:"text",text:"这是第 "+(i+1)+" 项结果。"}]}];
      }
      if(state==='message')list[32].messages=[{role:"assistant",content:"当前要读的正文"}];
      const request=demo.connection.services.request;
      window.calls=[];
      demo.connection.services.request=(cmd,opt)=>{
        if(cmd.op!=='resource.window')return request(cmd,opt);
        const page=(entries,older)=>({kind:"resource-window",reference:cmd.reference,status:"ok",version:"v",entries,times:entries.map((entry)=>Date.UTC(2026,11,state==='next day'&&entry.id==='k1'?14:15)),gaps:0,newer:!older,older});
        if(!cmd.anchor)return Promise.resolve(page(list.slice(32,64),true));
        calls.push(cmd.anchor);
        return new Promise(resolve=>window.prepend=()=>resolve(page(list.slice(0,32),false)));
      };
      window.strip=()=>q('.activity-strip');
      window.card=()=>q('[data-tool-call-id=build-16]');
      window.point=()=>state==='card'?card():state==='message'?row(33)?.querySelector('.message'):strip();
      window.readPoint=()=>[point()?.getBoundingClientRect().top??-1,y(36)].map(v=>v-view.getBoundingClientRect().top);
      show(64);frames(6)`);
        await e("pause();view.scrollTop=0;frames()");
        await wait("!!strip()&&!!q('.record-date')");
        assert.ok(
          await e(
            "(state==='card'?strip():point()).closest('.transcript-row').contains(q('.record-date'))",
          ),
        );
        await e("view.scrollTop=0;pause();frames()");
        await wait("typeof prepend==='function'");
        if (state === "card") await e("strip().open=true;frames()");
        const before = await e(
          "(async()=>{if(state!=='edge')view.scrollTop+=point().getBoundingClientRect().top-view.getBoundingClientRect().top+3;await frames();return readPoint()})()",
        );
        assert.ok(
          state === "edge" ? before[0] > 85 : Math.abs(before[0] + 3) < 1,
          JSON.stringify(before),
        );
        await e("prepend();frames(14)");
        const after = await e("readPoint()");
        assert.ok(Math.abs(after[0] - before[0]) <= 1, JSON.stringify({ before, after }));
        assert.ok(Math.abs(after[1] - before[1]) <= 1, JSON.stringify({ before, after }));
        assert.equal(
          await e("!!point().closest('.transcript-row').querySelector('.record-date')"),
          state === "next day",
        );
        assert.deepEqual(await e("[calls,demo.writes,strip().open]"), [
          ["k33"],
          0,
          state === "card",
        ]);
      }, fixture);
    },
  );
