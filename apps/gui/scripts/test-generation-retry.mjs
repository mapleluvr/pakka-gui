import { withShellModelBrowser } from "./shell-model-browser.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";

const reading = {
  entry: "scripts/fixtures/reading.jsx",
  ready: "!!document.querySelector('.composer-draft textarea')",
};
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function scenario() {
  window.one = (s) => document.querySelector(s);
  window.all = (s) => Array.from(document.querySelectorAll(s));
  window.agent = {
    sessionId: "demo",
    conversationId: "reading",
    profile: "default",
    key: "a",
    incarnation: "boot",
  };
  window.entry = (id, ...messages) => ({
    id,
    kind: "message",
    conversationId: "reading",
    messages,
  });
  window.ask = entry("question", { role: "user", content: "核对运行日志，判断哪一步出错了。" });
  window.assistant = (...content) => ({ role: "assistant", content });
  window.text = (text) => ({ type: "text", text });
  window.think = (thinking, i) => ({
    type: "thinking",
    thinking,
    ...(i != null
      ? {
          contentReference: {
            source: "entry",
            entryId: "analysis",
            path: "/model/0/content/" + i + "/thinking",
            encoding: "text",
            id: String(i + 1).repeat(64),
            revision: "r" + i,
            previewComplete: false,
            byteLength: 1000,
          },
        }
      : {}),
  });
  window.notes = ["先确认归档日期。", "核对第二次导出。", "保留原始行号。"];
  window.opened = [];
  window.copies = [];
  Object.defineProperty(navigator, "clipboard", {
    value: {
      writeText: async (t) => {
        copies.push(t);
      },
    },
    configurable: true,
  });
  const call = demo.connection.services.request;
  demo.connection.services.request = async (cmd, options) => {
    if (cmd.op === "resource.content") {
      opened.push(cmd.content?.id ?? cmd.reference?.id);
      throw Error("offline");
    }
    return call(cmd, options);
  };
}
async function start(e) {
  await e("(" + scenario + ")()");
}

test("one Thinking per continuous run preserves each original, including repeated text, while streaming and reading", async () => {
  await withShellModelBrowser(async ({ evaluate: e, wait }) => {
    await start(e);
    await e('demo.show([["user",ask.messages[0].content]],notes.map(t=>think(t)))');
    await wait("!!one('.activity-strip')");
    assert.equal(
      await e("one('.activity-strip summary').innerText.trim()"),
      "Running (1 thought, thinking)",
    );
    await e("one('.activity-strip summary').click()");
    await wait("!!one('.thought-summary')");
    assert.equal(await e("all('.thought-row').length"), 1);
    await e("one('.thought-summary').click()");
    await wait("one('.thought-row').innerText.includes(notes[2])");
    await e(
      "demo.archive([ask,entry('analysis',assistant(...notes.map(think),text('下一步是检查原件。'),think('检查完成。')))])",
    );
    await wait("all('.activity-strip').length===2");
    assert.deepEqual(await e("all('.activity-strip summary').map(e=>e.innerText.trim())"), [
      "Done (1 thought)",
      "Done (1 thought)",
    ]);
    await e("one('.activity-strip').open=true");
    await wait("!!one('.thought-row')");
    await e("one('.thought-row').open=true");
    await wait("all('.thought-row .tool-panel').length===3");
    await e("all('.thought-row button[aria-label^=复制]').forEach(b=>b.click())");
    await wait("copies.length===3");
    assert.deepEqual(await e("copies"), await e("notes"));
    await e("all('.thought-row button[aria-label$=原文与搜索]')[1].click()");
    await wait("opened.length>0");
    assert.equal(await e("opened[0]"), "2".repeat(64));
    await e(`demo.archive([ask,entry('split',
  assistant(think("same"),think("same"),{type:"toolCall",name:"read",id:"a",arguments:{}},think("same")),
  assistant(think("same"),think("same")))])`);
    await wait("all('.activity-strip').length===1");
    assert.equal(
      await e("one('.activity-strip summary').innerText.trim()"),
      "Done (3 thoughts, 1 tool call)",
    );
    await e("one('.activity-strip').open=true");
    await wait("!!one('.thought-row')");
    assert.equal(await e("all('.thought-row').length"), 3);
    await e("all('.thought-row').forEach(t=>t.open=true)");
    await wait("all('.thought-row .answer-render').length>=3");
    assert.equal(await e("all('.thought-row .answer-render').length"), 3);
    assert.equal(
      await e("all('.thought-row .answer-render')[0].innerText.split('same').length-1"),
      2,
    );
    await e(
      "demo.archive([ask,entry('analysis',assistant(...notes.map((t,i)=>{const part=think(t,i);part.contentReference.previewComplete=true;return part})))])",
    );
    await wait("all('.activity-strip').length===1&&!one('.tool-card')");
    await e("one('.activity-strip').open=true");
    await wait("!!one('.thought-row')");
    await e("one('.thought-row').open=true");
    await wait("!!one('.thought-row .answer-render')");
    assert.equal(await e("all('.thought-row .answer-render').length"), 1);
    await e("one('.thought-row [aria-label^=复制]').click()");
    await wait("copies.length===4");
    assert.equal(await e("copies.at(-1)"), await e("notes.join('\\n\\n')"));
    await e("one('.thought-row .thought-parts summary').click()");
    await wait("all('.thought-row .tool-panel').length===3");
    assert.equal(await e("demo.writes"), 0);
  }, reading);
});

function retryFixture() {
  const { services, serviceFeatures } = demo.connection;
  serviceFeatures.push("generation-retry.read");
  window.writes = [];
  window.lookups = [];
  window.recalls = 0;
  window.failure = entry("fail", {
    ...assistant(),
    errorMessage: "HTTP 503: temporarily unavailable",
    stopReason: "error",
  });
  window.initial = {
    trigger: "initial",
    state: "failed",
    reason: "overload",
    attemptId: "aa",
    entryId: "fail",
  };
  window.task = {
    workId: "work",
    generationId: "g",
    revision: "attempt0",
    inputEntryId: "question",
    receiptId: "receipt",
    state: "failed",
    reason: "overload",
    retries: 0,
    automatic: 0,
    limit: 0,
    dueAt: null,
    actions: ["now"],
    attempts: [initial],
    truncated: false,
  };
  window.readings = 0;
  window.settingsCalls = 0;
  window.cfg = {
    personal: { mode: "fixed", exponentialAttempts: 3, fixedAttempts: 20, fixedSeconds: 5 },
    conversation: { mode: "off", exponentialAttempts: 3, fixedAttempts: 4, fixedSeconds: 8 },
  };
  window.retry = (next = {}, entries = [ask, failure]) => {
    Object.assign(task, next);
    window.entries = entries;
    demo.archive(entries);
  };
  window.waiting = (ms = 60000) =>
    retry({ state: "waiting", limit: 3, dueAt: Date.now() + ms, actions: ["now", "stop"] });
  window.finish = () => {
    const calls = [
      { type: "toolCall", name: "read", id: "a", arguments: {} },
      { type: "toolCall", name: "list", id: "b", arguments: {} },
    ];
    const trace = entry("inspect", assistant(think("看原件。"), think("查时间。"), ...calls));
    retry(
      {
        revision: "attempt2",
        state: "done",
        reason: null,
        retries: 2,
        automatic: 1,
        actions: [],
        dueAt: null,
        attempts: [
          initial,
          { ...initial, entryId: "fail2", trigger: "automatic", attemptId: "ab" },
          {
            ...initial,
            entryId: "done",
            trigger: "manual",
            attemptId: "ac",
            state: "done",
            reason: null,
          },
        ],
      },
      [
        ask,
        trace,
        failure,
        { ...failure, id: "fail2" },
        entry("done", assistant(text("已找到第二次导出的错误。"))),
      ],
    );
  };
  const call = services.request;
  services.request = async (cmd, opt) => {
    switch (cmd.op) {
      case "generation-retry.read":
        readings++;
        if (window.noRead) throw Error("unreachable");
        return {
          kind: "generation-retry",
          target: agent,
          now: Date.now(),
          current: structuredClone(task),
          items: [structuredClone(task)],
          truncated: false,
        };
      case "generation-retry.settings": {
        settingsCalls++;
        const scope = cmd.scope;
        return {
          kind: "generation-retry-settings",
          scope,
          revision: "settings" + writes.length,
          source:
            scope.kind === "personal"
              ? "personal"
              : writes.some((c) => c.kind === "policy" && c.scope.kind === "conversation")
                ? "conversation"
                : "default",
          policy: cfg[scope.kind],
          writable: true,
          maxAttempts: 20,
          maxFixedSeconds: 600,
        };
      }
      case "generation-retry.write": {
        const c = cmd.change;
        writes.push(c);
        if (c.kind === "policy") cfg[c.scope.kind] = c.policy;
        else if (c.action === "stop") {
          task.state = "stopped";
          task.reason = "stopped";
          task.actions = ["now"];
          task.dueAt = null;
          task.revision = "stop";
        } else finish();
        if (window.lost) throw Error("lost");
        return { kind: "generation-retry-receipt", change: c, status: "accepted" };
      }
      case "generation-retry.lookup":
        lookups.push(cmd.change);
        return {
          kind: "generation-retry-receipt",
          change: cmd.change,
          status: window.lost ? "unknown" : "accepted",
        };
      default:
        return call(cmd, opt);
    }
  };
  window.button = (title) =>
    all("button").find(
      (b) => b.innerText.trim() === title || b.getAttribute("aria-label") === title,
    );
  window.choose = (title) => button(title)?.click();
  demo.reopen();
}
async function retryPage(e, wait, setup) {
  await start(e);
  await e("(" + retryFixture + ")()");
  await wait("!!one('.composer-draft textarea')");
  await e(setup);
  await wait("!!one('.message-user')");
}
async function clickButton(cdp, e, label) {
  const point = await e(
    `(()=>{const b=button(${JSON.stringify(label)});b.scrollIntoView({block:'center'});const r=b.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`,
  );
  for (const type of ["mousePressed", "mouseReleased"])
    await cdp("Input.dispatchMouseEvent", { type, ...point, button: "left", clickCount: 1 });
}
test("empty failure permits exactly one manual retry, separates history, and never adopts a draft", async () => {
  await withShellModelBrowser(async ({ evaluate: e, cdp, wait }) => {
    await retryPage(e, wait, "retry()");
    await e("one('.composer-draft textarea').focus()");
    await cdp("Input.insertText", { text: "改查上次归档" });
    await delay(380);
    assert.equal(await e("!!button('重试')"), true);
    await clickButton(cdp, e, "重试");
    await wait("one('.activity-strip')?.innerText.includes('2 retries')");
    assert.equal(
      await e("one('.activity-strip summary').innerText.trim()"),
      "Done (1 thought, 2 tool calls, 2 retries)",
    );
    assert.deepEqual(
      await e("writes.map(c=>[c.kind,c.action,c.generationId,c.revision,c.workId])"),
      [["action", "now", "g", "attempt0", "work"]],
    );
    assert.equal(await e("demo.writes"), 0);
    assert.equal(await e("one('.composer-draft textarea').value"), "改查上次归档");
    await e("one('.activity-strip').open=true");
    await wait("one('.activity-strip').innerText.includes('手动重试')");
    assert.equal(await e("all('.activity-strip').length"), 1);
    await e("demo.reopen()");
    await wait("one('.activity-strip')?.innerText.includes('2 retries')");
    assert.equal(await e("writes.length"), 1);
  }, reading);
});
test("expiry only re-reads; stopping the original wait can be checked after a lost result", async () => {
  await withShellModelBrowser(async ({ evaluate: e, wait, cdp }) => {
    await retryPage(e, wait, "demo.connection.fingerprint='trusted';demo.reopen();waiting(700)");
    await delay(315);
    assert.equal(await e("!!button('停止重试')"), true);
    const n = await e("readings");
    await delay(1150);
    assert.ok((await e("readings")) > n);
    assert.equal(await e("writes.length"), 0);
    await e("window.lost=true;waiting(60000);window.dispatchEvent(new Event('focus'))");
    await wait("!!button('立即重试')&&!button('停止重试').disabled");
    await clickButton(cdp, e, "停止重试");
    await wait("!!button('核对重试结果')");
    await e(
      "window.beforeOpen=button('核对重试结果');demo.connection.fingerprint='other';demo.reopen()",
    );
    await wait("!beforeOpen.isConnected&&!!one('.activity-strip')");
    await wait("!!button('核对重试结果')||!!button('重试')");
    assert.equal(await e("!!button('核对重试结果')"), false);
    await e(
      "demo.connection.fingerprint='trusted';demo.connection.serverId='restarted';demo.reopen()",
    );
    await wait("!beforeOpen.isConnected&&!!button('核对重试结果')");
    await e('window.lost=false;choose("核对重试结果")');
    await wait("lookups.length>0&&!!button('重试')");
    assert.deepEqual(await e("lookups.at(-1)"), await e("writes[0]"));
    assert.equal(await e("writes.length"), 1);
    assert.equal(await e("demo.stops"), 0);
    assert.doesNotMatch(await e("one('.activity-strip').innerText"), /0 retr/);
  }, reading);
});
test("generation settings use separate revisioned scopes, one-click 5s × 20, and preserve unknown saves", async () => {
  await withShellModelBrowser(async ({ evaluate: e, wait, cdp }) => {
    await retryPage(e, wait, "retry()");
    await e("one('summary[aria-label=对话操作]').click()");
    await delay(150);
    assert.equal(await e("!!button('生成重试')"), true);
    await e("choose('生成重试')");
    await wait("!!button('5 秒 × 20 次')");
    await e("choose('5 秒 × 20 次')");
    await wait("document.body.innerText.includes('100 秒')");
    await e("window.lost=true");
    await clickButton(cdp, e, "保存设置");
    await wait("!!button('核对保存结果')");
    assert.deepEqual(await e("cfg.conversation"), {
      mode: "fixed",
      fixedAttempts: 20,
      exponentialAttempts: 3,
      fixedSeconds: 5,
    });
    await e("window.lost=false;choose('核对保存结果')");
    await wait("lookups.length>0&&settingsCalls>1&&!button('核对保存结果')");
    assert.deepEqual(await e("lookups.at(-1)"), await e("writes[0]"));
    assert.deepEqual(await e("writes.map(c=>[c.kind,c.scope.kind,c.revision,c.scope.target])"), [
      ["policy", "conversation", "settings0", await e("agent")],
    ]);
    await e("choose('新对话默认')");
    await wait("settingsCalls>2&&document.body.innerText.includes('个人')");
    assert.equal(await e("writes.length"), 1);
  }, reading);
});

test("attempts inside the original work do not count as retries; only matched host evidence qualifies", async () => {
  await withShellModelBrowser(
    async ({ evaluate: e, wait }) => {
      await e(`workProbe.generation=({target})=>{
 const item={workId:"work-receipt-1",inputEntryId:"user-1",generationId:"writer",receiptId:"receipt-1",
 revision:"11",state:"done",reason:null,automatic:1,limit:3,retries:1,truncated:false,dueAt:null,actions:[],
 attempts:[{trigger:"initial",attemptId:"first",entryId:null,state:"failed",reason:"rate-limit"},{trigger:"automatic",attemptId:"second",entryId:"last",state:"done",reason:null}]};
 const other={...item,workId:"other",generationId:"unrelated",retries:19};
 const result={kind:"generation-retry",target,now:Date.now(),current:item,items:[other,item],truncated:false};
 if(document.querySelector('.work-summary'))return new Promise(resolve=>workProbe.releaseRetry=()=>resolve(result));
 return result;
 };workProbe.mount()`);
      await wait("workProbe.calls.some(c=>c.op==='generation-retry.read')");
      await e("document.querySelector('[aria-label=我的输入]').click()");
      await wait("document.querySelectorAll('.inspect-work').length===2");
      await e("document.querySelectorAll('.inspect-work')[1].click()");
      await wait("document.querySelector('.work-summary')?.innerText.includes('12 次尝试')");
      // Work attempts are useful before the independent retry read resolves.
      await wait("!!workProbe.releaseRetry");
      assert.equal(await e("!!document.querySelector('.work-inspection .work-retries')"), false);
      await e("workProbe.releaseRetry()");
      await wait("!!document.querySelector('.work-inspection .work-retries')");
      await e("document.querySelector('.work-retries').open=true");
      await wait("document.querySelector('.work-retries')?.innerText.includes('自动重试')");
      assert.match(await e("document.querySelector('.work-retries').innerText"), /重试 1 次/);
      assert.doesNotMatch(
        await e("document.querySelector('.work-retries').innerText"),
        /unrelated|19 次/,
      );
      assert.equal(
        await e(
          "workProbe.calls.filter(c=>c.op==='generation-retry.read').at(-1).target.incarnation",
        ),
        "now",
      );
      assert.ok(await e("!workProbe.calls.some(c=>c.op.endsWith('write'))"));
    },
    {
      entry: "scripts/fixtures/input-history.jsx",
      ready: "!!document.querySelector('[aria-label=我的输入]')",
    },
  );
});
test("empty projection and a clipped window retain a path to the host; partial text stays separate", async () => {
  await withShellModelBrowser(async ({ evaluate: e, wait }) => {
    await retryPage(e, wait, "retry({attempts:[{...initial,entryId:null}]},[ask])");
    await wait("!!button('重试')");
    assert.equal(await e("one('.activity-strip summary').innerText.trim()"), "Failed");
    await e("retry({attempts:[initial]},[entry('fail',assistant())])");
    await wait("!one('.message-user')");
    await delay(180);
    assert.equal(await e("!!button('重试')"), true);
    await e(`retry({state:"done",actions:[],retries:1,reason:null,attempts:[initial,{...initial,attemptId:"ab",state:"done",trigger:"manual",entryId:"done",reason:null}]},
 [ask,entry("fail",assistant(text("本页只收到一半"))),entry("done",assistant(text("独立回答")))])`);
    await wait(
      "document.body.innerText.includes('独立回答')&&one('.activity-strip')?.innerText.includes('1 retry')",
    );
    assert.match(
      await e("one('.transcript').innerText"),
      /上次生成中断[\s\S]*本页只收到一半[\s\S]*Done \(1 retry\)[\s\S]*独立回答/,
    );
    assert.equal(await e("writes.length"), 0);
  }, reading);
});
test("a narrower read failure preserves permitted history, actions return only after a fresh read", async () => {
  await withShellModelBrowser(async ({ evaluate: e, wait }) => {
    await retryPage(e, wait, "waiting(60000)");
    await wait("!!button('停止重试')");
    await e("window.noRead=true; window.dispatchEvent(new Event('focus'))");
    await wait("!!button('核对重试记录')");
    assert.ok(await e("!!one('.message-user')&&!button('立即重试')"));
    await e(`window.noRead=false;
 const old=demo.connection.services.request;
 demo.connection.services.request=(cmd,...args)=>{
 if(cmd.op==='generation-retry.read'&&window.denied)throw {code:'FORBIDDEN'};
 if(cmd.op==='resource.resolve'&&window.full)return {resolution:{status:'denied'}};
 return old(cmd,...args);
 };
 window.denied=true;choose('核对重试记录')`);
    await wait("!one('.retry-state')");
    assert.equal(await e("!!one('.message-user')"), true);
    await e("window.denied=false; choose('核对重试记录')");
    await wait("!!button('立即重试')");
    await e("window.denied=window.full=true;window.dispatchEvent(new Event('focus'))");
    await wait("!one('.message-user')&&!one('.retry-state')");
    assert.equal(await e("writes.length"), 0);
  }, reading);
});

test("at the idle tail a remote wait reveals both actions once, while a reader stays put", async () => {
  await withShellModelBrowser(async ({ evaluate: e, wait, cdp }) => {
    await cdp("Emulation.setDeviceMetricsOverride", {
      width: 360,
      height: 576,
      deviceScaleFactor: 2,
      mobile: true,
    });
    await cdp("Emulation.setTouchEmulationEnabled", { enabled: true });
    await retryPage(e, wait, "task.actions=[];demo.archive([ask])");
    await e("window.view=one('.conversation-reading');one('.composer-draft textarea').focus()");
    await cdp("Input.insertText", { text: "保留这条草稿" });
    await e(`window.longAsk=entry("question",{role:"user",content:"印刷 400 页，甲店每页 2 元，乙店开机费 400 元、每页 1 元。哪家更划算？"});
 retry({state:"waiting",limit:3,dueAt:Date.now()+10000,actions:["now","stop"]},[longAsk,entry("tool",assistant({type:"toolCall",id:"r",name:"read",arguments:{}})),failure]);
 window.dispatchEvent(new Event("focus"))`);
    await wait("!!button('停止重试')");
    await delay(850);
    assert.equal(
      await e(
        "['立即重试','停止重试'].every(t=>{const b=button(t),r=b.getBoundingClientRect();return b.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))})",
      ),
      true,
    );
    await e(
      "window.held=one('.message-user');view.dispatchEvent(new WheelEvent('wheel',{deltaY:-100,bubbles:true}));view.scrollTop=0",
    );
    await delay(150);
    await e(
      "task.generationId='next';task.revision='second';window.dispatchEvent(new Event('focus'))",
    );
    await delay(490);
    assert.equal(await e("view.scrollTop"), 0);
    assert.equal(await e("one('.composer-draft textarea').value"), "保留这条草稿");
    assert.equal(await e("writes.length"), 0);
  }, reading);
});
test("the verified author signs the input; the activity owns progress and retry actions", async () => {
  await withShellModelBrowser(async ({ evaluate: e, wait }) => {
    await start(e);
    await e("(" + retryFixture + ")()");
    await e(`const call=demo.connection.services.request;window.original={id:"receipt",entryId:"question",target:agent,status:"unanswered",actorId:"owner",requestId:"r-1"};
 demo.connection.services.request=(c,o)=>c.op==="input.history"?Promise.resolve({page:{items:[{receipt:original,mode:"prompt",preview:"发来问题"}]}}):call(c,o);
 waiting(60000);demo.reopen()`);
    await wait(
      "!!button('立即重试') && one('.message-user .message-label')?.innerText.includes('本地')",
    );
    assert.equal(await e("!!one('.message-input-status')"), false);
    await e("finish()");
    await wait("one('.activity-strip')?.innerText.includes('2 retries')");
    assert.doesNotMatch(await e("one('.message-user').innerText"), /未作答/);
    assert.doesNotMatch(await e("one('.message-assistant').innerText"), /助手/);
    await e("original.actorId='another'; demo.reopen()");
    await wait("one('.message-user .message-label')?.innerText.includes('用户')");
    assert.doesNotMatch(await e("one('.message-user').innerText"), /本地|未作答/);
    assert.equal(await e("original.status"), "unanswered");
  }, reading);
});

test("after recovery the short trace leads, the original errors and identifiers remain on demand", async () => {
  await withShellModelBrowser(async ({ evaluate: e, wait }) => {
    await retryPage(e, wait, "finish()");
    await wait("one('.activity-strip')?.innerText.includes('2 retries')");
    await e("one('.activity-strip').open=true");
    await wait("!!one('.retry-trace')");
    assert.doesNotMatch(await e("one('.activity-strip').innerText"), /回复失败|生成 g|尝试 aa/);
    await e("one('.retry-trace > summary').click()");
    await wait("!!one('.retry-trace .retry-diagnostic')");
    assert.equal(await e("all('.retry-trace details.retry-diagnostic').length"), 2);
    await e("one('.retry-trace details.retry-diagnostic').open=true");
    await wait("one('.retry-trace').innerText.includes('回复失败')");
    await e("one('.retry-trace .retry-identities').open=true");
    await wait("one('.retry-trace').innerText.includes('尝试 aa')");
  }, reading);
});
test("twenty rate limits leave one short trace even before the retry has completed", async () => {
  await withShellModelBrowser(async ({ evaluate: e, wait }) => {
    await retryPage(
      e,
      wait,
      `const errors=Array.from({length:20},(_,n)=>({...failure,id:'limit-'+n,messages:[{...failure.messages[0],errorMessage:'HTTP 429: rate limit'}]}));
      const attempts=errors.map((o,n)=>({...initial,reason:'rate-limit',trigger:n?'automatic':'initial',attemptId:'at-'+n,entryId:o.id}));
      attempts.push({...initial,trigger:'manual',entryId:null,attemptId:'latest',reason:null,state:'started'});
      retry({revision:'busy',state:'running',retries:20,automatic:19,actions:[],attempts,reason:null},[ask,...errors]);window.dispatchEvent(new Event('focus'))`,
    );
    await wait("one('.activity-strip summary')?.innerText.includes('20 retries')");
    await e("one('.activity-strip summary').click()");
    await wait("!!one('.retry-trace')");
    assert.doesNotMatch(
      await e("one('.transcript-window').innerText"),
      /正在尝试|回复失败|已开始|生成尝试/,
    );
    assert.ok(await e("one('.activity-tree').offsetHeight < 100"));
    assert.equal(await e("all('.retry-diagnostic').length"), 0);
    assert.match(await e("one('.retry-trace').innerText"), /HTTP 429/);
    await e("one('.retry-trace > summary').click()");
    await wait("all('.retry-diagnostic').length===20");
    assert.equal(await e("writes.length"), 0);
  }, reading);
});
test("manual Retry-After is a separate read deadline, never an auto dispatch", async () => {
  await withShellModelBrowser(async ({ evaluate: e, wait }) => {
    await retryPage(e, wait, "retry({actions:[],reason:'rate-limit',manualAt:Date.now()+900})");
    await wait("!!one('.retry-state')");
    await delay(220);
    assert.match(await e("one('.retry-state').innerText"), /后核对/);
    assert.equal(await e("!!button('重试')"), false);
    const n = await e("readings");
    await e(
      "delete task.manualAt;task.reason='interrupted';task.actions=['now'];task.revision='manual';",
    );
    await wait("!!button('重试')");
    assert.doesNotMatch(await e("one('.retry-state').innerText"), /计费/);
    assert.ok(await e("readings>" + n));
    assert.equal(await e("writes.length"), 0);
    await e(
      "waiting(50000);task.actions=['stop'];task.manualAt=Date.now()+12000;window.dispatchEvent(new Event('focus'))",
    );
    await wait("!!button('停止重试')&&!button('立即重试')");
    assert.equal(await e("writes.length"), 0);
  }, reading);
});
test("only an exact work attempt joins the generation record and the original receipt", async () => {
  await withShellModelBrowser(async ({ evaluate: e, wait }) => {
    await start(e);
    await e("(" + retryFixture + ")()");
    await e(`const call=demo.connection.services.request;
 window.calls=[];demo.connection.serviceFeatures=[...demo.connection.serviceFeatures,"primary-work.read"];
 const receipt={id:"receipt",entryId:"question",target:{...agent,incarnation:"then-1"},status:"unanswered",actorId:"owner",requestId:"r-1"};
 demo.connection.services.request=(c,o)=>{
 calls.push(c);
 if(c.op==="input.history")return Promise.resolve({page:{items:[{receipt,mode:"prompt",preview:"发来问题"}]}});
 if(c.op==="primary-work.read")return Promise.resolve({kind:"primary-work",actorId:"owner",target:c.target,receiptId:c.receiptId,
 inspection:{status:"found",entryId:"question",workId:"work",revision:"w",unresolved:true,eligibility:{status:"denied",reason:"unresolved"},
 attemptCount:12,groupCount:0,toolGroups:[],attempts:[{attemptId:"attempt-12",position:12,status:"unknown",reason:"transport",inputTokens:null,outputTokens:null,providerInputTokens:null,retryOf:null}]}});
 return call(c,o)};
 retry({state:"unknown",reason:"unknown",automatic:1,limit:3,retries:1,dueAt:null,actions:[],
 attempts:[{trigger:"initial",attemptId:"elsewhere",entryId:null,state:"unknown",reason:null},{trigger:"automatic",attemptId:"attempt-12",entryId:"fail",state:"failed",reason:"auth"}]});demo.reopen()`);
    await wait("!!one('.reply-issue')");
    assert.doesNotMatch(
      await e("one('.transcript').innerText"),
      /派发情况待确认|核对原工作|核对重试状态|计费/,
    );
    await e("one('.activity-strip').open=true");
    await wait("!!one('.retry-trace')");
    await e("one('.retry-trace').open=true");
    await wait("!!button('查看我的输入')");
    await e("choose('查看我的输入')");
    await wait('!!document.querySelector(".work-retries")');
    await e('document.querySelector(".work-retries").open=true');
    const rows = await e('[...document.querySelectorAll(".work-retries li")].map(l=>l.innerText)');
    assert.match(rows[0], /本轮首次请求.*未匹配/s);
    assert.doesNotMatch(rows[0], /传输异常/);
    assert.match(rows[1], /身份验证失败.*整项工作第 12 次请求.*上游处理未确认.*传输异常/s);
    assert.deepEqual(
      await e(
        'calls.filter(c=>c.op==="primary-work.read").map(c=>[c.receiptId,c.target.incarnation])',
      ),
      [["receipt", "then-1"]],
    );
    assert(!(await e("calls.some(c=>c.op.endsWith('write'))")));
  }, reading);
});

async function enter(cdp, options = {}) {
  for (const type of ["keyDown", "keyUp"])
    await cdp("Input.dispatchKeyEvent", {
      type,
      key: "Enter",
      code: "Enter",
      windowsVirtualKeyCode: 13,
      ...options,
    });
}
test("empty Enter shares the current wait action, excluding modifiers, repeat, IME, a modal and whitespace", async () => {
  await withShellModelBrowser(async ({ evaluate: e, wait, cdp }) => {
    await retryPage(e, wait, "waiting()");
    await wait("!!button('立即重试') && !button('立即重试').disabled");
    await e("window.editor=one('.composer-draft textarea');editor.focus()");
    await enter(cdp, { modifiers: 2 });
    await enter(cdp, { autoRepeat: true });
    await e(
      "editor.dispatchEvent(new KeyboardEvent('keydown',{bubbles:true,key:'Enter',isComposing:true}))",
    );
    await e(
      "window.modal=document.body.appendChild(document.createElement('dialog'));modal.show();editor.focus()",
    );
    await enter(cdp);
    await e("modal.remove();editor.focus()");
    await cdp("Input.insertText", { text: " " });
    await enter(cdp);
    assert.deepEqual(await e("[writes.length,demo.writes,editor.value]"), [0, 0, " "]);
    await e("editor.select()");
    await cdp("Input.dispatchKeyEvent", {
      type: "keyDown",
      key: "Backspace",
      windowsVirtualKeyCode: 8,
    });
    await wait("editor.value===''");
    await enter(cdp);
    await enter(cdp);
    await delay(180);
    assert.deepEqual(await e("writes.map(c=>[c.action,c.generationId,c.revision,c.workId])"), [
      ["now", "g", "attempt0", "work"],
    ]);
    assert.equal(await e("demo.writes"), 0);
  }, reading);
});
test("empty Enter keeps an unresolved write and does not act on stale, historic or expired records", async () => {
  await withShellModelBrowser(async ({ evaluate: e, wait, cdp }) => {
    await retryPage(e, wait, "retry()");
    await wait("!!button('重试')");
    await e(
      "window.focusEditor=()=>one('.composer-draft textarea').focus();focusEditor();window.noRead=true;window.dispatchEvent(new Event('focus'))",
    );
    await wait("!!button('核对重试记录')");
    await enter(cdp);
    await e("noRead=false;waiting(-5);choose('核对重试记录');focusEditor()");
    await wait("!!one('.retry-state')&&!button('立即重试')");
    await enter(cdp);
    await e(
      "const r=demo.connection.services.request;window.historic=true;demo.connection.services.request=async(c,o)=>{const a=await r(c,o);return historic&&c.op==='generation-retry.read'?{...a,current:null}:a};retry({state:'failed',dueAt:null,actions:['now']});window.dispatchEvent(new Event('focus'))",
    );
    await delay(140);
    await enter(cdp);
    assert.equal(await e("writes.length"), 0);
    await e("historic=false;window.lost=true;window.dispatchEvent(new Event('focus'))");
    await wait("!!button('重试')&&!button('重试').disabled");
    await e("focusEditor()");
    await enter(cdp);
    await delay(180);
    assert.equal(await e("writes.length"), 1);
    await wait("!!button('核对重试结果')");
    await e("focusEditor()");
    await enter(cdp);
    assert.deepEqual(await e("[writes.length,lookups.length,demo.writes]"), [1, 3, 0]);
    assert.deepEqual(await e("lookups"), await e("Array(3).fill(writes[0])"));
  }, reading);
});
test("an unresolved generation shows one original error, with no work or billing boilerplate", async () => {
  await withShellModelBrowser(async ({ evaluate: e, wait }) => {
    await retryPage(e, wait, "retry({state:'unknown',reason:'unknown',actions:[]})");
    await wait("!!one('.activity-strip')");
    await e("one('.activity-strip').open=true");
    await delay(150);
    const text = await e("one('.transcript').innerText");
    assert.doesNotMatch(text, /本次生成未完成|核对原工作|核对重试状态|计费|核对只查/);
    assert.match(text, /temporarily unavailable/);
  }, reading);
});

test("a real local attachment, an open selector and a hidden editor exclude the empty Enter shortcut", async () => {
  await withShellModelBrowser(async ({ evaluate: e, wait, cdp }) => {
    await retryPage(e, wait, "retry()");
    await wait("!!button('重试')");
    await e(`const {sessionId,conversationId,key,profile,incarnation}=agent;
    window.materialKey=JSON.stringify(["pakka-materials.v1","demo","owner",JSON.stringify([sessionId,conversationId,key,profile,incarnation])]);
    localStorage.setItem(materialKey,JSON.stringify({stamp:"saved",history:[{state:"accepted",requestId:"r",id:"m"}],items:[{id:"m",handle:{target:agent,actorId:"owner",mode:"snapshot"},copy:"草稿附件"}]}));
    demo.reopen()`);
    await wait("!!one('.draft-materials')&&!!button('重试')");
    await e("one('.composer-draft textarea').focus()");
    await enter(cdp);
    assert.match(await e("one('.draft-materials').innerText"), /草稿材料 · 1/);
    assert.equal(await e("writes.length"), 0, "attached");
    await e("localStorage.removeItem(materialKey);demo.reopen()");
    await wait("!one('.draft-materials')&&!!button('重试')");
    await e(
      "one('.composer-draft textarea').focus();window.selector=document.body.appendChild(document.createElement('div'));selector.role='listbox';selector.innerText='选择'",
    );
    await enter(cdp);
    assert.equal(await e("writes.length"), 0, "selector");
    await e("selector.remove();one('.composer').hidden=true");
    await enter(cdp);
    assert.deepEqual(await e("[writes.length,demo.writes]"), [0, 0]);
  }, reading);
});
test("provider excerpts and inline details keep the service reason without exposing a request credential", async () => {
  await withShellModelBrowser(async ({ evaluate: e, wait }) => {
    await retryPage(
      e,
      wait,
      `failure.messages[0].errorMessage='HTTP 503: Service temporarily unavailable Authorization: Bearer fixture-sensitive-value';retry()`,
    );
    await wait("!!one('.reply-issue')");
    await e("one('.reply-issue-details').open=true");
    await wait("one('.reply-issue-details').innerText.includes('Service temporarily unavailable')");
    const shown = await e("one('.reply-issue').innerText");
    assert.match(shown, /Service temporarily unavailable/);
    assert.doesNotMatch(shown, /fixture-sensitive/);
  }, reading);
});

for (const lost of [true, false])
  test(
    "regrouping at Done settles " +
      (lost ? "a dropped" : "a delayed") +
      " retry receipt without another action",
    async () => {
      await withShellModelBrowser(async ({ evaluate: e, cdp, wait }) => {
        await retryPage(e, wait, "retry()");
        await wait("!!button('重试')&&!button('重试').disabled");
        await e(`const prev=demo.connection.services.request;
      window.flash=[];
      const watch=()=>{if(button("核对重试结果"))flash.push(1);requestAnimationFrame(watch)};
      watch();
      demo.connection.services.request=async(cmd,opt)=>{
        const answer=await prev(cmd,opt);
        if(cmd.op==='generation-retry.write'){
          await new Promise(resolve=>setTimeout(resolve,310));
          if(${lost})throw Error('lost');
        }
        return answer;
      };
      one('.composer-draft textarea').focus()`);
        await enter(cdp);
        await wait("one('.activity-strip')?.innerText.includes('2 retries')");
        await delay(620);
        assert.deepEqual(await e("[writes.length,lookups.length,demo.writes,flash.length]"), [
          1,
          lost ? 1 : 0,
          0,
          0,
        ]);
        if (lost) assert.deepEqual(await e("lookups"), await e("writes"));
        assert.equal(await e("!!button('核对重试结果')"), false);
      }, reading);
    },
  );

test("the failure heading leads with the cause and short code; trace evidence remains copyable, missing causes still have a status", async () => {
  await withShellModelBrowser(async ({ evaluate: e, wait }) => {
    const raw = "unknown: Service temporarily unavailable. [trace_id=synthetic-only code=20000]";
    await retryPage(
      e,
      wait,
      "failure.messages[0].errorMessage=" + JSON.stringify(raw) + ";retry()",
    );
    await wait("one('.activity-strip')?.dataset.phase==='Failed'&&!!one('.reply-issue')");
    const heading = await e("one('.reply-issue').innerText");
    assert.match(heading, /Service temporarily unavailable\.[\s\S]*20000/);
    assert.doesNotMatch(heading, /unknown:|trace_id|synthetic|回复失败/);
    assert.equal(await e("one('.reply-issue').ariaLabel"), "回复失败");
    await e("one('.reply-issue-details').open=true");
    await wait("!!button('复制错误记录预览')");
    await e("choose('复制错误记录预览')");
    await wait("copies.length===1");
    assert.equal(await e("copies[0]"), raw);
    await e("failure.messages[0].errorMessage='unknown: [trace_id=synthetic-only]';retry()");
    await wait("one('.reply-issue-heading')?.innerText.includes('回复失败')");
    assert.doesNotMatch(await e("one('.reply-issue-heading').innerText"), /unknown|trace/);
    await e("demo.connection.serviceFeatures=[];demo.reopen()");
    await wait("!one('.activity-strip') && !!one('.reply-issue')");
    assert.match(await e("one('.reply-issue-heading').innerText"), /回复失败/);
  }, reading);
});
