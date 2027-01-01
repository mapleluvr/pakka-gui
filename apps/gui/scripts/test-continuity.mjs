import { test } from "node:test";
import assert from "node:assert/strict";
import { withShellModelBrowser } from "./shell-model-browser.mjs";
const fixture = {
  entry: "scripts/fixtures/reading.jsx",
  ready: `!!document.querySelector('.composer-draft textarea')`,
};
function scene(mode) {
  const entry = (id, role, content, extra = {}) => ({
    id,
    kind: "message",
    conversationId: "reading",
    messages: [{ role, content, ...extra }],
  });
  const call = {
    type: "toolCall",
    id: "build43",
    name: "bash",
    arguments: { command: "check-43" },
  };
  const text = (t) => ({ type: "text", text: t });
  const rows = [
    entry("question", "user", "请核对这一批构建结果。"),
    entry("tool-43", "assistant", [call]),
    entry("output", "toolResult", [text("检查点 43 · 归档完成")], {
      toolName: "bash",
      toolCallId: "build43",
      isError: false,
    }),
    entry("conclusion", "assistant", "**校对摘要**：主程序、资源和版本清单一致。"),
  ];
  demo.archive(rows);
  const start = demo.connection.workbench.request.bind(demo.connection.workbench);
  const read = demo.connection.services.request.bind(demo.connection.services);
  let broken = false,
    helloAttempts = 0,
    returned = null;
  demo.connection.workbench.request = async (q, o) => {
    if (q.op === "hello" && broken) {
      helloAttempts++;
      if (mode === "unreachable") throw TypeError("Failed to fetch");
      await new Promise((resolve) => {
        window.resumeHandshake = resolve;
      });
    }
    return start(q, o);
  };
  demo.connection.services.request = async (q, o) => {
    if (q.op === "resource.resolve" && broken) {
      returned = mode;
      if (mode === "revoked")
        throw Object.assign(Error("resource forbidden"), { code: "FORBIDDEN" });
      if (["forbidden", "unavailable", "identity-mismatch"].includes(mode))
        return {
          kind: "resource",
          resolution: {
            reference: q.reference,
            status: mode,
            history: "unsupported",
            ...(mode === "unavailable" ? { reason: "busy" } : {}),
          },
        };
    }
    return read(q, o);
  };
  window.wsBreak = () => {
    broken = true;
    demo.gap();
  };
  window.q = (s) => document.querySelector(s);
  window.measure = () => {
    const field = q(".composer-draft textarea");
    return {
      archive: document.body.innerText.includes("校对摘要"),
      toolOpen: !!q(".tool-card") && document.body.innerText.includes("检查点 43"),
      draftVisible: field?.value === "第三批暂缓",
      draftEditable: !!field && !field.disabled && !field.readOnly,
      sendEnabled: !!q(".floating-composer button[type=submit]:enabled"),
      mounted: !!q(".history-entry"),
      writes: demo.writes,
      stops: demo.stops,
      helloAttempts,
      returned,
      reads: demo.reads,
    };
  };
}
for (const mode of [
  "resume",
  "unreachable",
  "revoked",
  "forbidden",
  "unavailable",
  "identity-mismatch",
])
  test(`reading: ${mode}`, async () => {
    await withShellModelBrowser(async ({ evaluate: e, wait, cdp }) => {
      await cdp("Emulation.setDeviceMetricsOverride", {
        width: 1270,
        height: 860,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await e(`(${scene})(${JSON.stringify(mode)})`);
      await wait(`measure().archive && !!q('.activity-strip summary')`);
      await e(`q('.activity-strip summary').click()`);
      await wait(`!!q('.tool-card summary')`);
      await e(
        `if(!q('.tool-card').open)q('.tool-card summary').click();q('.composer-draft textarea').focus()`,
      );
      await cdp("Input.insertText", { text: "第三批暂缓" });
      await wait(`measure().draftVisible && measure().toolOpen`);
      const prior = await e("measure()");
      assert(prior.draftEditable && prior.archive && prior.sendEnabled);
      await e("wsBreak()");
      await wait("measure().helloAttempts>0");
      await e("new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(true))))");
      const lost = await e("measure()");
      assert(
        lost.archive &&
          lost.toolOpen &&
          lost.draftVisible &&
          lost.draftEditable &&
          !lost.sendEnabled,
      );
      const key = (type) =>
        cdp("Input.dispatchKeyEvent", {
          type,
          key: "Enter",
          code: "Enter",
          windowsVirtualKeyCode: 13,
        });
      await key("keyDown");
      await key("keyUp");
      assert.equal(await e("demo.writes"), 0);
      let after;
      if (mode !== "unreachable") {
        await e("resumeHandshake()");
        await wait(`measure().returned===${JSON.stringify(mode)}`);
        if (mode === "resume") await wait(`measure().reads>${prior.reads} && measure().archive`);
        if (mode === "revoked") await wait(`!measure().mounted && !!q('[role=alert]')`);
        await e("new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(true))))");
        after = await e("measure()");
      }
      for (const state of [lost, after].filter(Boolean))
        assert.equal(state.writes + state.stops, 0);
      if (["revoked", "forbidden", "identity-mismatch"].includes(mode)) {
        assert(!after.mounted && !after.archive && !after.toolOpen && !after.sendEnabled);
        return;
      }
      if (mode === "unavailable") {
        assert(
          after.archive &&
            after.toolOpen &&
            after.draftVisible &&
            after.draftEditable &&
            !after.sendEnabled,
          "busy storage keeps prior delivery in the same workspace",
        );
        return;
      }
      if (after) assert(after.archive && after.draftVisible);
      assert(
        lost.archive &&
          lost.toolOpen &&
          lost.draftVisible &&
          lost.draftEditable &&
          !lost.sendEnabled,
        "keep delivered text, tool and editable draft while the host is unreachable; lock sending",
      );
      if (after)
        assert(after.toolOpen, "an unchanged tool keeps its expanded output after reconnection");
    }, fixture);
  });

test("a healthy stream resets the consecutive failure budget, a baseline alone does not", async () => {
  await withShellModelBrowser(async ({ evaluate: e, wait }) => {
    for (let i = 0; i < 4; i++) {
      const read = await e("demo.reads");
      await e(`demo.show([['assistant','新的完成结果${i}']])`);
      await wait(`document.body.innerText.includes("新的完成结果${i}")`);
      await e("demo.gap()");
      await wait(`demo.reads>${read}`);
    }
    await e("demo.show([['assistant','工作现场']])");
    await wait("document.body.innerText.includes('工作现场')");
    for (let i = 0; i < 3; i++) {
      const read = await e("demo.reads");
      await e("demo.gap()");
      await wait(`demo.reads>${read}`);
    }
    const reads = await e("demo.reads");
    await e("demo.gap()");
    await wait("document.body.innerText.includes('同步已暂停')");
    await new Promise((resolve) => setTimeout(resolve, 750));
    assert.deepEqual(
      await e("[demo.reads,demo.writes,document.body.innerText.includes('工作现场')]"),
      [reads, 0, true],
    );
  }, fixture);
});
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

test("virtual row eviction, local search and a replaced wire keep the authorized answer and no new reads", async () => {
  await withShellModelBrowser(async ({ evaluate: e, cdp, wait }) => {
    await e(`(${arrange})();window.q=s=>document.querySelector(s);
   window.rail=q('.conversation-reading');window.rows=[...Array.from({length:31},(_,i)=>({id:'r'+i,kind:'message',conversationId:'reading',messages:[{role:'assistant',content:('段落'+i+'\\n').repeat(6)}]})),entry('last','v1')];demo.archive(rows);`);
    await wait("!!q('.history-entry')");
    await e("rail.scrollTop=rail.scrollHeight");
    await wait("pending.length===1");
    await e("pending[0].finish('## 复核详情\\n\\n水尺需要重新校准')");
    await wait("!!q('.markdown-body h2')");
    await e("window.box=q('.composer-draft textarea');box.focus()");
    await cdp("Input.insertText", { text: "第三批暂缓" });
    await e(`box.setSelectionRange(1,3);demo.switchWire('next',true)`);
    await wait("!!window.releaseWire");
    assert.deepEqual(
      await e(
        "[q('.markdown-body h2')?.textContent,q('.composer-draft textarea')===box,document.activeElement===box,box.selectionStart,box.selectionEnd]",
      ),
      ["复核详情", true, true, 1, 3],
    );
    await e("rail.dispatchEvent(new WheelEvent('wheel',{deltaY:-9}));rail.scrollTop=0");
    await wait("!q('.markdown-body h2')");
    await e("q('.conversation-search-controls button').click()");
    await wait("!!q('[data-kind=search] input')");
    await e("q('[data-kind=search] input').focus()");
    await cdp("Input.insertText", { text: "重新校准" });
    await wait("!!q('.record-hit')");
    await e("q('.record-hit').click()");
    await wait("!!q('.markdown-body h2')");
    assert.equal(await e("bytes.length"), 1);
    await e("releaseWire()");
    await wait("demo.reads>1 && !q('.conversation-state')");
    assert.deepEqual(await e("[q('.composer-draft textarea').value,bytes.length,demo.writes]"), [
      "第三批暂缓",
      1,
      0,
    ]);
    await e("demo.switchWire('other',true,'visitor')");
    await wait("window.waitingFor==='other'");
    assert.deepEqual(
      await e(
        "[document.body.innerText.includes('复核详情'),!!q('.record-hit'),!!q('.composer-draft textarea')]",
      ),
      [false, false, false],
    );
  }, fixture);
});
test("a transient directory failure keeps just that column; denial and confirmed emptiness clear it", async () => {
  await withShellModelBrowser(async ({ evaluate: e, wait }) => {
    await e("demo.directory('initial')");
    await wait("window.dir?.rows[0]?.name==='原对话' && dir.sessions[0]?.name==='原分组'");
    await e("demo.directory('partial')");
    await wait("window.dir?.sessions[0]?.name==='新分组'");
    assert.equal(await e("dir.rows[0]?.name"), "原对话");
    await e("demo.directory('deny')");
    await wait("dir.sessions.length===0 && !dir.rows.length");
  }, fixture);
});

test("a confirmed author label and local tail remain available through an observation gap", async () => {
  await withShellModelBrowser(async ({ evaluate: e, wait }) => {
    await e(`(function(){const base=demo.connection.services.request;
    demo.connection.services.request=async(cmd,opts)=>cmd.op==='input.history'?{page:{items:[{receipt:{actorId:'owner',requestId:'q',id:'receipt1',target:{sessionId:'demo',conversationId:'reading'},entryId:'question',status:'done',mode:'prompt'}}]}}:base(cmd,opts);
  })();(${scene})('unreachable');window.byline=()=>[...document.querySelectorAll('.history-entry')].some(r=>r.innerText.includes('本地')&&r.innerText.includes('构建结果'))`);
    await e("q('button[aria-label=刷新对话记录]').click()");
    await wait("demo.reads>1 && measure().archive && measure().sendEnabled===false");
    await e("new Promise(r=>setTimeout(()=>r(true),200))");
    assert.equal(await e("byline()"), true, await e("document.body.innerText.slice(0,240)"));
    await e("wsBreak()");
    await wait("measure().helloAttempts>0");
    assert.equal(await e("byline()"), true);
  }, fixture);
});

test("only the delivered original range is searchable offline and survives closing its panel", async () => {
  await withShellModelBrowser(async ({ evaluate: e, wait, cdp }) => {
    await e(`(${arrange})();window.q=s=>document.querySelector(s);
    demo.archive([entry('last','v1',960000)]);
    window.toggleOriginal=()=>[...document.querySelectorAll('button')].find(b=>(b.ariaLabel||b.innerText).includes('原文与搜索'))?.click()`);
    await wait("!!q('.message-assistant')");
    await e("toggleOriginal()");
    await wait("pending.length===1");
    await e("pending[0].finish('留档：本批次核对通过。',{nextOffset:123,complete:false})");
    await wait("q('.original-content')?.innerText.includes('本批次')");
    await e("demo.connection.workbench.request=async()=>{throw TypeError('offline')};demo.gap()");
    await wait("q('.conversation-state')?.innerText.includes('重连')");
    await e("q('.original-back-control').click()");
    await wait("!q('.original-content')");
    await e("toggleOriginal()");
    await wait("q('.original-content')?.innerText.includes('本批次')");
    await e("q('.original-search input').focus()");
    await cdp("Input.insertText", { text: "核对" });
    await e("q('.original-search button').click()");
    await wait("q('.original-match')?.innerText.includes('本批次')");
    assert.deepEqual(await e("[pending.length,demo.writes]"), [1, 0]);
  }, fixture);
});

for (const reason of ["unpaired", "tofu-mismatch", "auth-expired"])
  test("transport loss keeps the draft; " + reason + " revokes the workspace", async () => {
    await withShellModelBrowser(async ({ evaluate: e, wait, cdp }) => {
      await e(`(${scene})("resume");window.editor=q('.composer-draft textarea');editor.focus()`);
      await cdp("Input.insertText", { text: "第三批暂缓" });
      await wait("measure().archive && measure().sendEnabled");
      await e("demo.disconnect()");
      await wait("q('.conversation-state')?.innerText.includes('离线')");
      assert.deepEqual(
        await e(
          "[measure().archive,document.activeElement===editor,measure().sendEnabled,measure().draftEditable]",
        ),
        [true, true, false, true],
      );
      await cdp("Input.insertText", { text: "，等我确认" });
      await e("demo.switchWire('two',true)");
      await wait("window.waitingFor==='two'");
      assert.equal(await e("q('.composer-draft textarea')?.value"), "第三批暂缓，等我确认");
      await e("releaseWire()");
      await wait("measure().sendEnabled");
      await e("demo.disconnect('" + reason + "')");
      await wait("!measure().mounted && !q('.composer-draft textarea')");
      assert.deepEqual(await e("[measure().archive,demo.stops,demo.writes]"), [false, 0, 0]);
    }, fixture);
  });
