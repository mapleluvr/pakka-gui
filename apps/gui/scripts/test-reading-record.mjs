import assert from "node:assert/strict";
import { test } from "node:test";
import { withShellModelBrowser } from "./shell-model-browser.mjs";

const fixture = {
  entry: "scripts/fixtures/reading.jsx",
  ready: '!!document.querySelector(".composer-draft textarea")',
};
const arrange = () => {
  const service = demo.connection.services;
  const original = service.request.bind(service);
  window.bytes = [];
  window.pending = [];
  window.entry = (id, revision, size = 900, source = "entry") => ({
    id,
    kind: "message",
    conversationId: "reading",
    messages: [
      {
        role: "assistant",
        content: [
          {
            type: "text",
            text: "## head\n\n$y$\n\n…\n\n```\n\n**tail**",
            contentReference: {
              id: "f".repeat(64),
              source,
              ...(source === "entry" ? { entryId: id } : {}),
              revision,
              previewComplete: false,
              encoding: "text",
              byteLength: size,
              path: "/content/0",
            },
          },
        ],
      },
    ],
  });
  service.request = (command, options) => {
    if (command.op !== "resource.content") return original(command, options);
    const {
      content: reference,
      range: { offset },
    } = command;
    bytes.push([reference.revision, offset]);
    return new Promise((resolve, reject) =>
      pending.push({
        signal: options.signal,
        reject,
        finish: (text, override = {}) =>
          resolve({
            chunk: {
              reference,
              text,
              offset,
              nextOffset: reference.byteLength,
              complete: true,
              ...override,
            },
          }),
      }),
    );
  };
};

test("a clipped answer is literal until its own archived ranges complete; replacing the version cancels stale work", async () => {
  await withShellModelBrowser(async ({ evaluate: e, wait }) => {
    await e("(" + arrange + ")();demo.archive([entry('1','first')])");
    await wait("document.querySelector('.message-assistant')?.innerText.includes('tail')");
    assert.equal(
      await e("document.querySelectorAll('.message-assistant :is(h2,pre code,.katex)').length"),
      0,
    );
    await wait("pending.length===1");
    await e("demo.archive([entry('1','second')])");
    await wait("pending.length===2");
    assert(await e("pending[0].signal.aborted"));
    await e(
      "pending[0].finish('wrong');pending[1].finish('## 本次答复',{nextOffset:512,complete:false})",
    );
    await wait("pending.length===3");
    assert(
      !(await e("document.querySelector('.message-assistant').innerText.includes('本次答复')")),
    );
    await e("pending[2].finish('\\n\\n可见 $y$。\\n\\n**末尾**')");
    await wait("!!document.querySelector('.message-assistant .katex')");
    assert.equal(await e("document.querySelector('.markdown-body h2').innerText"), "本次答复");
    assert.equal(await e("document.querySelector('.markdown-body strong').innerText"), "末尾");
    assert.deepEqual(await e("bytes"), [
      ["first", 0],
      ["second", 0],
      ["second", 512],
    ]);
    await e("demo.archive([entry('1','third')])");
    await wait("pending.length===4");
    await e("pending[3].finish('## 冒用',{offset:400})");
    await wait("!!document.querySelector('.answer-retry')");
    assert(!(await e("/冒用|本次答复/.test(document.body.innerText)")));
    await e("document.querySelector('.answer-retry').click()");
    await wait("pending.length===5");
    await e("pending[4].reject(Object.assign(Error('denied'),{code:'FORBIDDEN'}))");
    await wait("!document.querySelector('.message-assistant')?.innerText.includes('tail')");
    assert.equal(await e("demo.writes"), 0);
  }, fixture);
});
test("active, huge and out-of-view previews never trigger implicit full reads", async () => {
  await withShellModelBrowser(async ({ evaluate: e, wait }) => {
    await e(
      "(" +
        arrange +
        ")();demo.archive([entry('large','big',900000),entry('live','partial',1200,'live')])",
    );
    await wait("document.querySelectorAll('.message-assistant').length===2");
    assert.equal(
      await e(
        "document.querySelectorAll('.message-assistant :is(.markdown-body,pre code)').length",
      ),
      0,
    );
    await e(
      "demo.archive([{...entry('above','t'),messages:[{role:'assistant',content:'first\\n\\n'.repeat(90)}]},entry('below','offscreen')])",
    );
    await wait("document.querySelectorAll('.markdown-body p').length>50");
    await e("new Promise(r=>setTimeout(()=>r(true),275))");
    assert.deepEqual(await e("bytes"), []);
    await e("document.querySelector('.conversation-reading').scrollTop=20000");
    await wait("pending.length===1");
    await e("document.querySelector('.conversation-reading').scrollTop=0");
    await wait("pending[0].signal.aborted");
    await e("pending[0].finish('failed stale answer')");
    assert(!(await e("document.body.innerText.includes('failed stale')")));
  }, fixture);
});
test("code is local, keeps literal copy text and wraps per block; tables keep alignment and local overflow", async () => {
  await withShellModelBrowser(async ({ cdp, evaluate: e, wait }) => {
    await cdp("Emulation.setDeviceMetricsOverride", {
      width: 320,
      height: 450,
      mobile: true,
      deviceScaleFactor: 2,
    });
    const code = "const count = 34; // <img src=x> " + "a".repeat(100);
    const answer = "## 结果\n\n```ts\n" + code + "\n```\n\n|序号|总计|\n|:---|---:|\n|一|32|\n";
    await e(
      "Object.defineProperty(navigator,'clipboard',{value:{writeText:async x=>{window.copied=x}}});demo.show([['assistant'," +
        JSON.stringify(answer) +
        "]])",
    );
    await wait("!!document.querySelector('.markdown-table')");
    assert.equal(await e("document.querySelector('.code-block code')?.textContent.trim()"), code);
    assert.equal(await e("document.querySelector('.code-language')?.innerText"), "TypeScript");
    assert(
      await e(
        "!!document.querySelector('.code-block .token-keyword')&&!document.querySelector('.code-block img')",
      ),
    );
    await e("document.querySelector('.code-block button[aria-pressed]').click()");
    await wait(
      "document.querySelector('.code-block pre').scrollWidth<=document.querySelector('.code-block pre').clientWidth",
    );
    await e("document.querySelector('.code-block [aria-label=复制代码]').click()");
    assert.equal((await e("copied")).trim(), code);
    assert.equal(
      await e("getComputedStyle(document.querySelector('td:last-child')).textAlign"),
      "right",
    );
    assert(await e("document.documentElement.scrollWidth<=innerWidth"));
  }, fixture);
});

const navigate = () => {
  const service = demo.connection.services,
    original = service.request.bind(service);
  window.$q = (s) => document.querySelector(s);
  window.tap = (s) => $q(s).click();
  window.put = (value) => {
    const input = $q("[data-kind=search] input");
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  };
  window.batch = (n, count) =>
    Array.from({ length: count }, (_, i) => ({
      id: "r" + (n + i),
      kind: "message",
      conversationId: "reading",
      messages: [{ role: i % 2 ? "assistant" : "user", content: "记录 #" + (n + i) + " 内容" }],
    }));
  window.current = batch(10, 8);
  window.requests = [];
  window.view = $q(".conversation-reading");
  window.anchor = () =>
    Math.round($q('[data-transcript-key="entry/r10/0"]')?.getBoundingClientRect().top ?? -1);
  window.openFind = () => tap(".conversation-search-controls button");
  service.request = (cmd, opt) => {
    if (cmd.op === "resource.history" && cmd.options.beforeEntryId) {
      requests.push(cmd);
      return Promise.resolve({
        history: { status: "loaded", snapshot: { entries: batch(1, 9), entriesTruncated: false } },
      });
    }
    if (cmd.op === "resource.search" || cmd.op === "resource.window") {
      return new Promise((resolve, reject) =>
        requests.push({
          ...cmd,
          signal: opt.signal,
          resolve: (x) =>
            resolve({
              reference: cmd.reference,
              query: cmd.query,
              version: "v",
              gaps: 0,
              kind: cmd.op === "resource.search" ? "resource-search" : "resource-window",
              ...x,
            }),
          reject,
        }),
      );
    }
    return original(cmd, opt);
  };
  window.prepare = () => demo.archive(current, { entriesTruncated: true, olderBeforeId: "r10" });
  window.hit = {
    entryId: "r2",
    field: "text",
    messageIndex: 0,
    snippet: "前文 琥珀桥 句尾",
    start: 3,
    end: 6,
    offset: 7,
    timestamp: 1767193200000,
  };
  window.rows = batch(1, 5);
  rows[1].messages[0].content = hit.snippet;
  window.page = {
    status: "ok",
    entries: rows,
    times: rows.map(() => 1767193200000),
    older: false,
    newer: true,
  };
};
test("older legacy pages prepend without jumping, local find returns to the old anchor; no service search", async () => {
  await withShellModelBrowser(async ({ evaluate: e, wait }) => {
    await e("(" + navigate + ")();prepare()");
    await wait("!!$q('.history-older button')&&anchor()>0");
    const y = await e("anchor()");
    await e("tap('.history-older button')");
    await wait("requests.length>0&&!$q('.history-older button')");
    await e("new Promise(r=>setTimeout(()=>r(true),320))");
    assert(Math.abs((await e("anchor()")) - y) < 4);
    await e("openFind()");
    await wait("!!$q('[data-kind=search] input')");
    await e("put('#2 ')");
    await wait("!!$q('.record-hit mark')");
    assert.equal(await e("!!$q('.record-remote')"), false);
    await e("tap('.record-hit')");
    await wait("!!$q('.record-focus mark')");
    assert.match(await e("$q('.record-focus').innerText"), /#2/);
    await e("tap('.return-reading')");
    await wait("!$q('.record-focus')&&anchor()>0");
    assert(Math.abs((await e("anchor()")) - y) < 4);
    assert.deepEqual(await e("requests.map(x=>x.op)"), ["resource.history"]);
    assert.equal(await e("demo.writes"), 0);
  }, fixture);
});
test("versioned search is explicit; stale/cancelled replies stay out, gaps accumulate, exact location returns to live", async () => {
  await withShellModelBrowser(async ({ evaluate: e, wait }) => {
    const start = () => {
      demo.connection.serviceFeatures.push("resource.search", "resource.window");
      // The tail can ask for timestamps between any click and its reply.
      // Keep every read in the journal, but pair replies only with foreground actions.
      window.isTimeRead = (r) =>
        r.op === "resource.window" &&
        r.reference.sessionId === "demo" &&
        r.reference.conversationId === "reading" &&
        r.anchor === undefined &&
        r.direction === undefined &&
        r.version === undefined &&
        r.limit === 32;
      window.actions = () => requests.filter((r) => !isTimeRead(r));
      prepare();
    };
    await e(`(${navigate})();(${start})()`);
    let index = 0;
    const expectRead = async (op, fields) => {
      await wait(`actions().length > ${index}`);
      await e(`window.pendingRead = actions()[${index++}]`);
      assert.equal(await e("pendingRead.op"), op);
      assert.deepEqual(
        await e("[pendingRead.reference.sessionId,pendingRead.reference.conversationId]"),
        ["demo", "reading"],
      );
      for (const [key, value] of Object.entries(fields))
        assert.equal(await e(`pendingRead.${key}`), value);
    };
    await wait("!!$q('.history-older')&&anchor()>0");
    await e("openFind()");
    await wait("!!$q('[data-kind=search] input')");
    await e("put('old')");
    await wait("!!$q('.record-remote')");
    assert.equal(await e("requests.filter(r=>r.op==='resource.search').length"), 0);
    await e("tap('.record-remote')");
    await expectRead("resource.search", { query: "old", cursor: undefined });
    await e("window.early=pendingRead;put('琥珀桥')");
    await wait("early.signal.aborted");
    await e(
      "early.resolve({hits:[{...hit,snippet:'late arrival'}],coverage:'complete',scanned:1});tap('.record-remote')",
    );
    await expectRead("resource.search", { query: "琥珀桥", cursor: undefined });
    await e(
      "pendingRead.resolve({hits:[{...hit,entryId:'r3'}],coverage:'partial',gaps:1,scanned:3,next:'continue'})",
    );
    await wait("!!$q('.record-next')");
    await e("tap('.record-next')");
    await wait("requests.some(isTimeRead)");
    await expectRead("resource.search", { query: "琥珀桥", cursor: "continue" });
    await e("pendingRead.resolve({hits:[hit],coverage:'complete',scanned:3})");
    await wait("document.querySelectorAll('.record-hit mark').length===2");
    assert.match(await e("$q('.record-coverage').innerText"), /缺口/);
    assert.equal(await e("$q('.record-hit mark').innerText"), "琥珀桥");
    await e("document.querySelectorAll('.record-hit')[1].click()");
    await expectRead("resource.window", { direction: "around", anchor: "r2" });
    assert.equal(await e("pendingRead.version"), "v");
    await e("pendingRead.resolve({...page,status:'changed'})");
    await wait("$q('[data-kind=search]')?.innerText.includes('变化')");
    assert.equal(await e("!!$q('.record-focus')"), false);
    await e("tap('.record-remote')");
    await expectRead("resource.search", { query: "琥珀桥", cursor: undefined });
    await e("pendingRead.resolve({hits:[hit],coverage:'complete',scanned:6})");
    await wait("!!$q('.record-hit mark')");
    await e("tap('.record-hit')");
    await expectRead("resource.window", { direction: "around", anchor: "r2" });
    assert.equal(await e("pendingRead.version"), "v");
    await e("pendingRead.resolve(page)");
    await wait("!!$q('.record-focus mark')");
    assert.equal(
      await e("$q('.record-focus').closest('[data-transcript-key]').dataset.transcriptKey"),
      "entry/r2/0",
    );
    assert(await e("!!$q('.history-entry time')"));
    await e("demo.archive([...current,...batch(18,1)])");
    await wait("!!$q('.return-reading')");
    await e("tap('.return-reading')");
    await wait("!$q('.record-focus')&&anchor()>0");
    assert.equal(await e("actions().length"), 6);
    assert.equal(await e("demo.writes"), 0);
  }, fixture);
});
test("search coverage is withdrawn along with the reader on access loss", async () => {
  await withShellModelBrowser(async ({ evaluate: e, wait }) => {
    await e(
      "(" + navigate + ")();demo.connection.serviceFeatures.push('resource.search');prepare()",
    );
    await wait("anchor()>0");
    await e("openFind()");
    await wait("!!$q('[data-kind=search] input')");
    await e("put('琥珀桥')");
    await wait("!!$q('.record-remote')");
    await e("tap('.record-remote')");
    await wait("requests.at(-1)?.query==='琥珀桥'");
    await e("requests.at(-1).reject(Object.assign(Error('refused'),{code:'FORBIDDEN'}))");
    await wait("!$q('.history-entry')&&!$q('[data-kind=search]')");
    assert.equal(await e("demo.writes"), 0);
  }, fixture);
});
test("table copy respects displayed cells, code, escaped pipes and formula-looking literals", async () => {
  await withShellModelBrowser(async ({ evaluate: e, wait }) => {
    const answer =
      "|列|数|\n|:---|---:|\n|a\\|b|" +
      String.fromCharCode(96) +
      "x()" +
      String.fromCharCode(96) +
      "|\n|**原样**|=3+4|";
    await e(
      "Object.defineProperty(navigator,'clipboard',{value:{writeText:async x=>{window.copied=x}}});demo.show([['assistant'," +
        JSON.stringify(answer) +
        "]])",
    );
    await wait("!!document.querySelector('.markdown-table table')");
    await e("document.querySelector('.table-copy button').click()");
    assert.equal(await e("copied"), "列\t数\na|b\tx()\n原样\t=3+4");
  }, fixture);
});

test("opening history settles at the newest answer, including late archive reads; upward input wins", async () => {
  await withShellModelBrowser(async ({ evaluate: e, wait }) => {
    await e(
      "(" +
        arrange +
        ")();(" +
        navigate +
        ")();demo.archive([...batch(1,30),entry('last','tail')]);demo.reopen()",
    );
    await wait("!!$q('.message-assistant .preview-notice')&&pending.length>0");
    await e(
      "window.view=$q('.conversation-reading');window.gap=()=>view.scrollHeight-view.clientHeight-view.scrollTop;window.firstGap=undefined;window.sample=()=>{if(view.innerText.includes('落款'))window.firstGap=gap();else requestAnimationFrame(sample)};requestAnimationFrame(sample);pending.at(-1).finish('## 结尾\\n\\n段落。\\n\\n'+'中间。\\n\\n'.repeat(60)+'落款')",
    );
    await wait("view.innerText.includes('落款')&&Math.abs(gap())<3 && firstGap!==undefined");
    assert.ok(Math.abs(await e("firstGap")) < 3);
    await e("view.dispatchEvent(new WheelEvent('wheel',{deltaY:-220}));view.scrollTop-=220");
    await e("new Promise(r=>setTimeout(()=>r(true),340))");
    assert(Math.abs((await e("gap()")) - 220) < 3);
    assert.equal(await e("demo.writes"), 0);
  }, fixture);
});
test("full search bounds empty-page scanning, reports cumulative coverage, and stops on the first match", async () => {
  await withShellModelBrowser(async ({ evaluate: e, wait }) => {
    await e(
      "(" + navigate + ")();demo.connection.serviceFeatures.push('resource.search');prepare()",
    );
    await wait("anchor()>0");
    await e("openFind()");
    await wait("!!$q('[data-kind=search] input')");
    await e(
      "put('琥珀桥');window.scan=0;window.search=demo.connection.services.request;demo.connection.services.request=async(c,o)=>c.op==='resource.search'?{kind:'resource-search',reference:c.reference,version:'v',query:c.query,hits:++scan===10?[hit]:[],coverage:'partial',scanned:128,gaps:scan===1?1:0,next:'from-'+scan}:search(c,o)",
    );
    await e("tap('.record-remote')");
    await wait("!!$q('.record-next')");
    assert.equal(await e("scan"), 8);
    assert.match(await e("$q('.record-coverage').innerText"), /1024/);
    await e("tap('.record-next')");
    await wait("!!$q('.record-hit mark')");
    assert.equal(await e("scan"), 10);
    assert.match(await e("$q('.record-coverage').innerText"), /缺口/);
  }, fixture);
});

test("recover a paragraph inside a virtualized answer after cross-window location without rereading", async () => {
  await withShellModelBrowser(async ({ evaluate: e, wait, cdp }) => {
    await cdp("Emulation.setDeviceMetricsOverride", {
      width: 360,
      height: 576,
      mobile: true,
      deviceScaleFactor: 2,
    });
    await e(
      "(" +
        arrange +
        ")();(" +
        navigate +
        ")();demo.connection.serviceFeatures.push('resource.search','resource.window');window.archive=[...batch(10,31),entry('tail','t')];demo.archive(archive,{entriesTruncated:true,olderBeforeId:'r10'});demo.reopen()",
    );
    await wait("pending.some(p=>!p.signal.aborted)");
    await e(
      "window.view=$q('.conversation-reading');window.body=Array.from({length:100},(_,i)=>'第 '+i+' 段，保持落点。').join('\\n\\n');pending.at(-1).finish(body)",
    );
    await wait(
      "document.querySelectorAll('.markdown-body p').length>=100&&view.scrollHeight-view.clientHeight-view.scrollTop<3",
    );
    // Measure the intended reading point after text and the virtualizer settle;
    // a fixed delta from the bottom depends on font and scroll geometry.
    await e(`(async()=>{
      await document.fonts.ready;
      await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)));
      window.line=()=>Math.round([...document.querySelectorAll('.markdown-body p')].find(p=>p.innerText.startsWith('第 90 段'))?.getBoundingClientRect().top??-1);
      const delta=line()-view.getBoundingClientRect().top-view.clientHeight/2;
      view.dispatchEvent(new WheelEvent('wheel',{deltaY:delta}));
      view.scrollBy(0,delta);
    })()`);
    await e("new Promise(r=>setTimeout(()=>r(true),350))");
    const y = await e("line()");
    assert(
      await e(
        "line()>view.getBoundingClientRect().top&&line()<view.getBoundingClientRect().bottom",
      ),
    );
    await e("openFind()");
    await wait("!!$q('[data-kind=search] input')");
    await e("put('琥珀桥')");
    await wait("!!$q('.record-remote')");
    await e("tap('.record-remote')");
    await wait("requests.some(r=>r.query==='琥珀桥')");
    await e(
      "requests.find(r=>r.query==='琥珀桥').resolve({hits:[hit],coverage:'complete',scanned:9})",
    );
    await wait("!!$q('.record-hit mark')");
    await e("tap('.record-hit')");
    await wait("requests.some(r=>r.anchor==='r2')");
    await e("requests.find(r=>r.anchor==='r2').resolve(page)");
    await wait("!!$q('.record-focus mark')&&line()<0");
    const count = await e("pending.length");
    await e("tap('.return-reading')");
    // The exact version is still delivered; no network read is needed.
    assert.equal(await e("pending.length"), count);
    await wait("line()>0&&Math.abs(line()-" + y + ")<4");
    await e("new Promise(r=>setTimeout(()=>r(true),400))");
    assert(Math.abs((await e("line()")) - y) < 4);
    assert.equal(await e("pending.length"), count);
    assert.equal(await e("demo.writes"), 0);
  }, fixture);
});

test("local search indexes hydrated source, excluding code controls; hiding a reader cancels late reads", async () => {
  await withShellModelBrowser(async ({ evaluate: e, wait }) => {
    await e("(" + arrange + ")();(" + navigate + ")();demo.archive([entry('r10','text')])");
    await wait("pending.length===1");
    await e("$q('.conversation-view').style.display='none'");
    await wait("pending[0].signal.aborted");
    await e("pending[0].finish('stale');$q('.conversation-view').style.display=''");
    await wait("pending.length===2");
    await e("openFind()");
    await wait("!!$q('[data-kind=search] input')");
    await e("put('琥珀桥')");
    assert.equal(await e("!!$q('.record-hit')"), false);
    const answer =
      "## 琥珀桥\n\n" +
      String.fromCharCode(96).repeat(3) +
      "ts\nlet n=1\n" +
      String.fromCharCode(96).repeat(3);
    await e("pending[1].finish(" + JSON.stringify(answer) + ")");
    await wait("!!$q('.record-hit mark')");
    assert.equal(await e("$q('.record-hit mark').innerText"), "琥珀桥");
    await e("put('TypeScript')");
    await wait("!$q('.record-hit')");
    await e("put('## 琥珀桥')");
    await wait("!!$q('.record-hit mark')");
    assert.equal(await e("$q('.record-hit mark').innerText"), "## 琥珀桥");
  }, fixture);
});

const desktopReader = { width: 1270, height: 860, deviceScaleFactor: 1, mobile: false };

test("an unscrollable first page waits for a wheel and only fetches one legacy page", async () => {
  await withShellModelBrowser(async ({ evaluate: e, wait, cdp }) => {
    await cdp("Emulation.setDeviceMetricsOverride", desktopReader);
    await e(`(${navigate})();current=batch(10,1);prepare()`);
    await wait("!!$q('.history-older') && anchor()>0 && view.scrollHeight===view.clientHeight");
    assert.equal(await e("requests.length"), 0);
    await e("view.dispatchEvent(new WheelEvent('wheel',{deltaY:-50}))");
    await wait("!$q('.history-older') && view.scrollHeight>view.clientHeight");
    assert.deepEqual(await e("requests.map(r=>r.options.beforeEntryId)"), ["r10"]);
    assert.equal(await e("demo.writes"), 0);
  }, fixture);
});

test("upward wheels keep paging at a pinned top, with a single request in flight", async () => {
  await withShellModelBrowser(async ({ evaluate: e, wait, cdp }) => {
    await cdp("Emulation.setDeviceMetricsOverride", desktopReader);
    await e(`(${navigate})();demo.connection.serviceFeatures.push('resource.window');prepare();
      window.older=()=>requests.filter(r=>r.direction==='older');
      window.respond=(i,start,count)=>older()[i].resolve({status:'ok',entries:batch(start,count),
        times:Array(count).fill(null),older:start>1,newer:true});`);
    await wait("!!$q('.history-older button') && anchor()>0");
    const wheel = async () => {
      const point = await e(`(()=>{const r=view.getBoundingClientRect();
        return {x:r.left+r.width/2,y:r.top+r.height/2}})()`);
      await cdp("Input.dispatchMouseEvent", {
        type: "mouseWheel",
        ...point,
        deltaX: 0,
        deltaY: -100,
      });
    };
    const settle = () =>
      e("new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(true))))");
    await e(`view.scrollTop=0;window.up=(opt={})=>view.dispatchEvent(new WheelEvent('wheel',{deltaY:-100,...opt}));
      up({ctrlKey:true});up({deltaX:240});up({deltaY:120});
      const nested=document.createElement('div');nested.style.cssText='overflow:auto;height:10px';
      nested.textContent='line '.repeat(200);view.append(nested);nested.scrollTop=15;
      nested.dispatchEvent(new WheelEvent('wheel',{deltaY:-10,bubbles:true}));nested.remove()`);
    await settle();
    assert.equal(await e("older().length"), 0);
    assert.equal(await e("view.scrollTop"), 0);
    const top = await e("anchor()");
    for (let i = 0; i < 4; i++) await wheel();
    await settle();
    assert.deepEqual(await e("older().map(r=>r.anchor)"), ["r10"]);
    await e("respond(0,5,5)");
    await wait(`view.scrollTop>150 && Math.abs(anchor()-${top})<3`);
    // Keep using the wheel so the user's gesture takes over from anchor restoration.
    for (let i = 0; i < 14 && (await e("older().length")) === 1; i++) {
      await wheel();
      await settle();
    }
    assert.equal(await e("older().length"), 2);
    assert.equal(await e("older()[1].anchor"), "r5");
    assert.ok(await e("view.scrollTop>0"), "read ahead before reaching the boundary");
    await e("respond(1,1,4)");
    await wait("!$q('.history-older')");
    await e("view.scrollTop=0");
    await wheel();
    await settle();
    assert.deepEqual(await e("[older().length,demo.writes]"), [2, 0]);
  }, fixture);
});

test("prefetch before hitting the edge, but do not spin on a failed read", async () => {
  await withShellModelBrowser(async ({ evaluate: e, wait, cdp }) => {
    await cdp("Emulation.setDeviceMetricsOverride", desktopReader);
    await e(`(${navigate})();demo.connection.serviceFeatures.push('resource.window');prepare();
      window.older=()=>requests.filter(r=>r.direction==='older');
      window.up=()=>view.dispatchEvent(new WheelEvent('wheel',{deltaY:-80}));`);
    await wait("!!$q('.history-older button') && view.scrollHeight-view.clientHeight>400");
    await e("view.scrollTop=400");
    await wait("view.scrollTop===400");
    await e("up();view.scrollTop=240");
    await wait("view.scrollTop===240");
    await e("new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(true))))");
    assert.equal(await e("older().length"), 1);
    await e("older()[0].reject(Error('offline'))");
    await wait("view.innerText.includes('暂时无法接上')");
    await e("view.scrollTop=0;up();up()");
    assert.equal(await e("older().length"), 1);
    await e("tap('.history-older button')");
    await wait("older().length===2");
    await e("tap('.history-older button')");
    await wait("older()[1].signal.aborted");
    assert.equal(await e("demo.writes"), 0);
  }, fixture);
});

test("reading up across the page edge appends older context just once; a new live tail keeps the same record", async () => {
  await withShellModelBrowser(async ({ evaluate: e, wait }) => {
    await e("(" + navigate + ")();prepare();demo.reopen()");
    await wait("$q('.conversation-reading')?.scrollTop>100");
    await e(
      "window.view=$q('.conversation-reading');view.dispatchEvent(new WheelEvent('wheel',{deltaY:-600}));view.scrollTop=0",
    );
    await wait("requests.length===1&&anchor()>0");
    await e("new Promise(r=>setTimeout(()=>r(true),260))");
    const pos = await e("anchor()");
    await e(
      "demo.archive([...current.slice(1),...batch(18,1)],{entriesTruncated:true,olderBeforeId:'r11'})",
    );
    await e("new Promise(r=>setTimeout(()=>r(true),300))");
    assert(Math.abs((await e("anchor()")) - pos) < 4);
    assert.equal(await e("requests.length"), 1);
    assert.equal(await e("demo.writes"), 0);
  }, fixture);
});
