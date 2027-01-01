import assert from "node:assert/strict";
import { test } from "node:test";
import { withShellModelBrowser } from "./shell-model-browser.mjs";

const fixture = {
  entry: "scripts/fixtures/reading.jsx",
  ready: '!!document.querySelector(".composer-draft textarea")',
};
function setup() {
  window.one = (s) => document.querySelector(s);
  window.all = (s) => Array.from(document.querySelectorAll(s));
  window.mark = (spec) => "<!--pakka-ui:1 " + JSON.stringify(spec) + "-->";
  window.slider = { type: "range", id: "x", label: "温差", min: -2, max: 2, step: 1, value: 1 };
  window.arrow = {
    type: "vector",
    id: "a",
    group: "g",
    title: "甲",
    input: "x",
    label: "位移",
    scale: 1,
    offset: 0,
    alt: "同向",
  };
  window.paper = {
    type: "quiz",
    id: "count",
    title: "检查",
    mode: "local",
    items: [
      { question: "哪个更小？", options: ["甲", "乙"], correct: 1, explanation: "乙的值更小。" },
    ],
  };
  window.sample = [
    "先判断",
    mark(slider),
    mark(arrow),
    mark({ ...arrow, id: "b", title: "乙", scale: -1, alt: "反向" }),
    mark(paper),
    "再比较",
  ].join("\n\n");
  window.entry = (text, revision = "one", role = "assistant", previewComplete = true) => ({
    id: "example",
    kind: "message",
    conversationId: "reading",
    messages: [
      {
        role,
        content: [
          {
            type: "text",
            text,
            contentReference: {
              source: "entry",
              entryId: "example",
              path: "/content/0",
              encoding: "text",
              byteLength: 999999,
              id: "f".repeat(64),
              revision,
              previewComplete,
            },
          },
        ],
      },
    ],
  });
}
test("long answer: read the original by server offsets beyond 96 KiB, copy meaning, and keep code inert", async () => {
  await withShellModelBrowser(async ({ evaluate: e, wait }) => {
    await e("(" + setup + ")()");
    await e(`(()=>{
    const raw=sample+"\\n\\n"+"additional passage ".repeat(5400)+"end";
    const row=entry(sample+"片段","long","assistant",false);
    row.messages[0].content[0].contentReference.byteLength=108100;
    const service=demo.connection.services,original=service.request;
    window.calls=[];
    service.request=async(cmd,...rest)=>{
      if(cmd.op!=="resource.content")return original(cmd,...rest);
      const {offset}=cmd.range;
      calls.push(offset);
      return {chunk:{reference:cmd.content,offset,nextOffset:offset?108100:65000,complete:!!offset,
       text:offset?raw.slice(60000):raw.slice(0,60000)}};
    };
    Object.defineProperty(navigator,"clipboard",{value:{writeText:async s=>window.copied=s}});
    demo.archive([row]);
  })()`);
    await wait("!!one('.answer-range')&&one('.message-assistant').innerText.includes('end')");
    assert.deepEqual(await e("calls"), [0, 65000]);
    await e("one('.response-end button').click()");
    await wait("!!window.copied");
    const result = await e("copied.slice(0,240)");
    assert.match(result, /哪个更小/);
    assert.doesNotMatch(result, /pakka-ui:|correct|explanation/);
    assert.equal(await e("demo.writes"), 0);
  }, fixture);
});
test("static drawing reconstructs bounded geometry, leaves captions on refused elements and allows local zoom", async () => {
  await withShellModelBrowser(async ({ evaluate: e, wait, cdp }) => {
    await e("(" + setup + ")()");
    const build = () => {
      window.svg = (id, body, attrs = "") =>
        mark({
          type: "svg",
          id,
          title: "平面",
          alt: "图注" + id,
          svg: '<svg viewBox="0 0 200 80" ' + attrs + ">" + body + "</svg>",
        })
          .replaceAll("<svg", "\\u003csvg")
          .replace(/<(?!\!)/g, "\\u003c")
          .replace(/>(?=.)/g, "\\u003e");
      const cases = [
        svg(
          "valid",
          '<g transform="translate(1 2)"><path d="M2 4C2 1 5 7 10 4" stroke="#123456" fill="none"/><circle cx="2" cy="4" r="1.5"/><text x="20" y="40">比例</text></g>',
        ),
        svg("event", '<circle onload="window.called=true"/>'),
        svg("script", "<script>window.called=true</script>"),
        svg("css", '<rect style="color:red"/>'),
        svg("remote", '<image href="/foreign"/>'),
        svg("paint", '<rect fill="url(/foreign)"/>'),
        svg("huge", '<path d="M0 0L1 1"/>', 'width="99999999"'),
        svg("overflow", "<g>".repeat(18) + "<rect/>" + "</g>".repeat(18)),
        mark({
          type: "extension",
          id: "missing",
          name: "absent/grid",
          version: 1,
          props: { units: 3 },
          alt: "三格",
        }),
        "正文仍可读",
      ];
      demo.archive([entry(cases.join("\n\n"))]);
    };
    await e("(" + build + ")()");
    await wait("one('.history-entry')?.innerText.includes('正文仍可读')");
    assert.equal(await e("all('.answer-art svg').length"), 1);
    assert.ok(await e("one('.answer-art svg text').textContent==='比例'"));
    assert.ok(
      await e(
        "one('.history-entry').innerText.includes('图注paint')&&one('.history-entry').innerText.includes('三格')",
      ),
    );
    await e("one('.answer-art button').click()");
    await wait("!!one('dialog svg path')");
    await cdp("Input.dispatchKeyEvent", {
      type: "keyDown",
      key: "Escape",
      windowsVirtualKeyCode: 27,
    });
    await wait("!one('dialog[open]')");
    assert.equal(
      await e(
        "!!window.called||performance.getEntriesByType('resource').some(r=>r.name.endsWith('/foreign'))",
      ),
      false,
    );
    assert.equal(await e("demo.writes"), 0);
  }, fixture);
});
test("inline and composite image read one verified original; missing, wrong or superseded tools never lend a picture", async () => {
  await withShellModelBrowser(async ({ evaluate: e, wait }) => {
    await e("(" + setup + ")()");
    const arrange = async () => {
      const canvas = document.createElement("canvas");
      canvas.width = 24;
      canvas.height = 18;
      const data = canvas.toDataURL().split(",")[1];
      const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
      const sha = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), (x) =>
        x.toString(16).padStart(2, "0"),
      ).join("");
      const ref = "img-" + sha.slice(0, 28);
      const make = (n, revision, encoding) => ({
        id: String(n).repeat(64),
        source: "entry",
        entryId: "tool",
        path: "/model/0/content/" + n + (n ? "/data" : "/text"),
        revision,
        encoding,
        byteLength: n ? data.length : 120,
        previewComplete: !n,
      });
      const picture = "![格点](pakka-image:" + ref + ")";
      window.answer = entry(
        [
          picture,
          mark({ type: "image", id: "img", title: "重复对照", ref, alt: "另一个视角" }),
          "后文",
        ].join("\n\n"),
      );
      window.tool = (rev) => ({
        id: "tool",
        kind: "message",
        conversationId: "reading",
        messages: [
          {
            role: "toolResult",
            isError: false,
            toolName: "grid",
            toolCallId: "call",
            content: [
              {
                type: "text",
                text: "pakka-image:1 " + ref + " " + sha + " 原始网格",
                contentReference: { ...make(0, rev, "text"), callId: "call" },
              },
              {
                type: "image",
                mimeType: "image/png",
                data: "",
                contentReference: make(1, rev, "base64"),
              },
            ],
          },
        ],
      });
      const service = demo.connection.services,
        original = service.request;
      window.copies = [];
      window.pending = [];
      service.request = (cmd, ...rest) => {
        if (cmd.op !== "resource.content") return original(cmd, ...rest);
        copies.push(cmd.content.revision);
        return new Promise((resolve) =>
          pending.push((text = data) =>
            resolve({
              chunk: {
                reference: cmd.content,
                offset: 0,
                nextOffset: data.length,
                text,
                complete: true,
              },
            }),
          ),
        );
      };
      demo.archive([tool("old"), answer]);
    };
    await e("(" + arrange + ")()");
    await wait("one('.message-assistant')?.innerText.includes('后文')");
    assert.equal(await e("all('.answer-picture').length"), 2);
    await wait("copies.length===1");
    await e("demo.archive([tool('new'),answer])");
    await wait("copies.length===2");
    await e("pending[0]();pending[1]('AAAA')");
    await wait("one('.message-assistant').innerText.includes('未能核对')");
    assert.equal(await e("all('.answer-picture img').length"), 0);
    await e("demo.archive([tool('right'),answer])");
    await wait("copies.length===3");
    await e("pending[2]()");
    await wait("all('.answer-picture img').filter(i=>i.naturalWidth===24).length===2");
    await e("demo.archive([tool('right'),answer])");
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.deepEqual(await e("copies"), ["old", "new", "right"]);
    await e("demo.archive([answer,tool('right')])");
    await wait("!one('.answer-picture img')");
    assert.equal(await e("demo.writes"), 0);
  }, fixture);
});
function replies() {
  const { workbench, services } = demo.connection;
  const command = workbench.request,
    service = services.request;
  window.received = [];
  window.catalogue = [];
  workbench.request = async (cmd, ...rest) => {
    if (cmd.op !== "submit") return command(cmd, ...rest);
    const { input, target } = cmd;
    received.push(cmd);
    const receipt = {
      id: "answer-" + received.length,
      actorId: "owner",
      requestId: input.requestId,
      target,
      status: "unanswered",
    };
    catalogue.push({ receipt, preview: input.text, mode: "prompt", truncated: false });
    if (demo.lose) throw Error("结果未知");
    return { kind: "receipt", receipt };
  };
  services.request = async (cmd, ...rest) => {
    if (cmd.op === "input.history")
      return {
        kind: "input-history",
        target: cmd.target,
        page: { items: demo.hide ? [] : catalogue },
      };
    if (cmd.op === "input.lookup") {
      demo.lookups++;
      const { target, input } = cmd.original;
      const known = catalogue.find(
        (r) => r.preview === input.text && r.receipt.requestId === input.requestId,
      );
      return {
        kind: "input-operation",
        requestId: input.requestId,
        target,
        receipt: demo.hide ? null : (known?.receipt ?? null),
      };
    }
    return service(cmd, ...rest);
  };
  window.present = (mode, revision, busy = false) =>
    demo.archive([entry(mark({ ...paper, mode }), revision)], { live: { busy, tools: [] } });
  window.action = (s) => all(".answer-quiz button").find((b) => b.innerText.includes(s));
  window.includes = (s) => one(".answer-quiz")?.innerText.includes(s);
}
test("manual and auto are separate from the draft: confirmed click, lost result, restart and re-read, no resend", async () => {
  await withShellModelBrowser(async ({ evaluate: e, wait, cdp }) => {
    await e("(" + setup + ")();(" + replies + ")();one('.composer-draft textarea').focus()");
    await cdp("Input.insertText", { text: "私人草稿" });
    await e("demo.connection.fingerprint='trusted';demo.reopen()");
    async function click(expr) {
      await wait("!!(" + expr + ")&&(" + expr + ").ariaDisabled!=='true'");
      await e("(" + expr + ").scrollIntoView({block:'center'})");
      await new Promise((resolve) => setTimeout(resolve, 120));
      const { x, y } = await e(
        "(()=>{const r=(" +
          expr +
          ").getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()",
      );
      for (const type of ["mousePressed", "mouseReleased"])
        await cdp("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 });
    }
    await e("present('manual','first')");
    await wait("!!one('.answer-quiz')");
    assert.match(await e("one('.answer-quiz').innerText"), /可选择发送/);
    await click("one('.answer-option')");
    await click("action('查看结果')");
    await wait("!!action('把作答发给模型')");
    assert.equal(await e("received.length"), 0);
    await e("action('把作答发给模型').click()");
    assert.equal(await e("received.length"), 0, "programmatic clicks cannot initiate delivery");
    await click("action('把作答发给模型')");
    await wait("includes('已送达')&&includes('未获回答')");
    assert.equal(await e("received.length"), 1);
    assert.match(await e("received[0].input.text"), /第 1 题：我选 A.*判定为 B/);
    assert.doesNotMatch(await e("received[0].input.text"), /私人草稿|乙的值更小|pakka-ui/);
    await e("demo.lose=true;demo.hide=true;present('auto','second')");
    await wait("includes('完成后自动发送作答')");
    await click("one('.answer-option')");
    assert.equal(await e("received.length"), 1);
    await click("action('完成并发送作答')");
    await wait("received.length===2&&!!action('核对发送状态')");
    const id = await e("received[1].input.requestId");
    assert.notEqual(id, await e("received[0].input.requestId"));
    assert.equal(await e("one('.composer-draft textarea').value"), "私人草稿");
    // A different host can expose the same person, resource and assignment IDs.
    // Its history must never receive the original choices from the previous host.
    const seen = await e("demo.lookups");
    await e("window.oldQuiz=one('.answer-quiz');demo.connection.fingerprint='other';demo.reopen()");
    await wait(
      "oldQuiz!==one('.answer-quiz')&&(includes('完成后自动发送作答')||!!action('核对发送状态'))",
    );
    assert.equal(await e("demo.lookups"), seen);
    assert.equal(await e("!!action('核对发送状态')"), false);
    assert.equal(
      await e("includes('已选 0')&&!one('.answer-quiz input[type=radio]:checked')"),
      true,
    );
    await e(
      "demo.connection.fingerprint='trusted';demo.connection.serverId='restarted';demo.reopen()",
    );
    await wait("demo.lookups>0&&!!action('核对发送状态')");
    await e("demo.hide=false");
    await click("action('核对发送状态')");
    await wait("includes('已送达')");
    assert.equal(await e("received.length"), 2);
    await e(
      "window.old=one('.answer-quiz');localStorage.clear();demo.connection.serverId='new-host';demo.connection.nodeId='second-device';demo.reopen()",
    );
    await wait("old!==one('.answer-quiz')&&includes('已送达')");
    assert.equal(await e("received.length"), 2);
    await e("present('auto','third',true)");
    await wait("includes('仅本地判题')");
    await wait(
      "!document.getAnimations().some(a=>a.playState==='running'&&a.effect?.getTiming().iterations===1&&a.effect?.getTiming().duration<500)",
    );
    await click("one('.answer-option')");
    await click("action('查看结果')");
    await e("present('auto','third')");
    await wait("!!action('把作答发给模型')");
    assert.equal(await e("received.length"), 2, "becoming available does not submit");
  }, fixture);
});
test("mobile search: return to graded position; host and loaded hits quote the question or caption, not declaration fields", async () => {
  await withShellModelBrowser(async ({ evaluate: e, cdp, wait }) => {
    await cdp("Emulation.setDeviceMetricsOverride", {
      width: 360,
      height: 576,
      deviceScaleFactor: 2,
      mobile: true,
    });
    await cdp("Emulation.setTouchEmulationEnabled", { enabled: true });
    await e("(" + setup + ")()");
    const prepare = () => {
      const target = "怎样分组";
      const quiz = mark({
        ...paper,
        items: Array.from({ length: 5 }, (_, i) => ({
          ...paper.items[0],
          question: i + 1 + ". " + target + "的最短距离？",
          explanation: "数字越小，两个集合的中心就越近。",
        })),
      });
      const raw = ["依次检查五组。", mark({ ...arrow, alt: "两边等长" }), quiz].join("\n\n");
      const item = entry(raw),
        entries = [item];
      const svc = demo.connection.services,
        request = svc.request;
      demo.connection.serviceFeatures.push("resource.search", "resource.window");
      svc.request = async (cmd, ...rest) => {
        const shell = { version: "v", reference: cmd.reference, gaps: 0 };
        if (cmd.op === "resource.window")
          return {
            ...shell,
            kind: "resource-window",
            status: "ok",
            entries,
            times: [null],
            newer: false,
            older: false,
          };
        if (cmd.op !== "resource.search") return request(cmd, ...rest);
        const { query } = cmd;
        const match = raw.indexOf(query);
        return {
          ...shell,
          kind: "resource-search",
          query,
          coverage: "complete",
          scanned: 1,
          hits: [
            {
              entryId: item.id,
              field: "text",
              messageIndex: 0,
              partIndex: 0,
              offset: match,
              snippet: raw.slice(match - 30, match + 46),
              start: 30,
              end: 30 + query.length,
              content: item.messages[0].content[0].contentReference,
              timestamp: null,
            },
          ],
        };
      };
      window.click = (s) => one(s).click();
      window.view = one(".conversation-reading");
      window.position = () =>
        Math.round(
          one(".answer-quiz").getBoundingClientRect().top - view.getBoundingClientRect().top,
        );
      demo.archive(entries);
    };
    await e("(" + prepare + ")()");
    await wait("all('.answer-quiz input').length===10");
    await e("all('.answer-quiz input').forEach((el,i)=>{if(i%2)el.click()})");
    await wait("one('.answer-quiz button').ariaDisabled!=='true'");
    await e("click('.answer-quiz button')");
    await wait("!!one('.answer-verdict')");
    await e("view.scrollTop=view.scrollHeight");
    const readings = [];
    for (const q of ["怎样分组", "两边等长"]) {
      await new Promise((r) => setTimeout(r, 450));
      const base = await e("position()");
      await e("click('.conversation-search-controls button')");
      await wait("document.activeElement===one('.record-search input')");
      await cdp("Input.insertText", { text: q });
      await wait("!!one('.record-hit mark')");
      readings.push(await e("one('.record-hit').innerText"));
      await e("click('.record-remote')");
      await wait("one('.record-coverage').innerText.includes('已保存')&&!!one('.record-hit mark')");
      readings.push(await e("one('.record-hit').innerText"));
      await e("click('.record-hit')");
      await wait("!!one('.record-focus mark')");
      readings.push(await e("one('.record-focus').innerText"));
      await new Promise((r) => setTimeout(r, 720));
      await e("click('.return-reading')");
      await wait("!one('.record-focus')");
      await new Promise((r) => setTimeout(r, 640));
      const now = await e("position()");
      assert.ok(Math.abs(now - base) <= 4, "anchor " + base + " → " + now);
    }
    for (const excerpt of readings) {
      assert.match(excerpt, /怎样分组|两边等长/);
      assert.doesNotMatch(
        excerpt,
        /pakka-ui:|[{}]|"(?:type|id|items|question|options|alt|svg|title)"/,
      );
    }
    assert.equal(await e("demo.writes"), 0);
  }, fixture);
});
test("unavailable inputs keep grading and drafts; switching away during admission cancels the effect, denied conversation withdraws", async () => {
  await withShellModelBrowser(async ({ evaluate: e, wait, cdp }) => {
    await e("(" + setup + ")();(" + replies + ")();one('.composer-draft textarea').focus()");
    await cdp("Input.insertText", { text: "保留这一段" });
    await e(`(()=>{
   const svc=demo.connection.services,request=svc.request;
   window.deny=true;
   svc.request=async(cmd,...rest)=>{
     if(deny&&cmd.op==="input.history")throw Object.assign(Error(),{code:"FORBIDDEN"});
     if(cmd.op==="resource.resolve"){
      if(window.later)return new Promise(resolve=>window.done=()=>resolve(request(cmd,...rest)));
      if(window.lost)return {resolution:{status:"forbidden",reference:cmd.reference}};
     }
     return request(cmd,...rest);
   };
   present("auto","readable");
  })()`);
    await wait("includes('仅本地判题')");
    await e("one('.answer-quiz input').click()");
    await wait("action('查看结果').ariaDisabled!=='true'");
    await e("action('查看结果').click()");
    await wait("includes('答对 0')");
    await e("deny=false;action('核对发送状态').click()");
    await wait("!!action('把作答发给模型')");
    await e("window.later=true;action('把作答发给模型').focus()");
    for (const type of ["keyDown", "keyUp"])
      await cdp("Input.dispatchKeyEvent", {
        type,
        key: "Enter",
        code: "Enter",
        text: type === "keyDown" ? "\r" : undefined,
        windowsVirtualKeyCode: 13,
      });
    await wait("!!window.done");
    assert.equal(await e("document.activeElement===one('.answer-verdict')"), true);
    await e("present('auto','readable',true)");
    await wait("!!one('.composer [data-running]')");
    await e("later=false;present('auto','readable')");
    await wait("!one('.composer [data-running]')");
    await e("done()");
    await new Promise((r) => setTimeout(r, 250));
    assert.equal(await e("received.length"), 0);
    assert.equal(await e("one('.composer-draft textarea').value"), "保留这一段");
    await e("deny=true;window.lost=true;present('manual','revoked')");
    await wait("!one('.answer-quiz')&&document.body.innerText.includes('无权继续阅读')");
    assert.equal(await e("received.length"), 0);
  }, fixture);
});
function feed() {
  const original = demo.connection.services.request;
  demo.connection.serviceFeatures.push("resource.assistant-text");
  window.stream = { sourceId: "draft-A", text: "", status: "live", calls: [], broken: false };
  demo.connection.services.request = async (command, options) => {
    if (command.op !== "resource.assistant-text") return original(command, options);
    const { sourceId, partIndex, offset = 0, reference } = command;
    stream.calls.push([sourceId, partIndex, offset]);
    const result = { kind: "resource-assistant-text", reference };
    if (stream.refused) throw { code: "FORBIDDEN" };
    if (sourceId && stream.closed?.sourceId === sourceId)
      return { ...result, status: "stored", sourceId, entryId: "example", messageIndex: 0 };
    if ((sourceId && sourceId !== stream.sourceId) || stream.status === "absent")
      return { ...result, status: "absent" };
    const text = stream.text.slice(offset, offset + 16384),
      nextOffset = offset + text.length;
    return {
      ...result,
      status: "live",
      sourceId: stream.sourceId,
      partIndex: 0,
      offset: stream.broken ? offset + 1 : offset,
      text,
      nextOffset,
      more: nextOffset < stream.text.length,
    };
  };
  window.emit = (part) => {
    stream.text = part;
    demo.show([], [{ type: "text", text: part.slice(0, 500) + "…" + part.slice(-16) }]);
  };
  window.now = () => one("[role=slider]")?.ariaValueNow;
  window.head = ["正文", mark(slider), mark(arrow), ""].join("\n\n");
  window.reverse = mark({ ...arrow, id: "b", scale: -1, title: "乙", alt: "反向" });
}
test("live declarations: only contiguous authoritative parts, preserve the focused control and carry one verified attempt to history", async () => {
  await withShellModelBrowser(async ({ evaluate: e, wait, cdp }) => {
    await e("(" + setup + ")();(" + feed + ")();emit(head+reverse.slice(0,-4))");
    await wait("now()==='1'");
    await e("window.thumb=one('[role=slider]');thumb.focus()");
    await cdp("Input.dispatchKeyEvent", {
      type: "keyDown",
      key: "Home",
      code: "Home",
      windowsVirtualKeyCode: 36,
    });
    await cdp("Input.dispatchKeyEvent", {
      type: "keyUp",
      key: "Home",
      code: "Home",
      windowsVirtualKeyCode: 36,
    });
    await wait("now()==='-2'");
    assert.equal(await e("all('.answer-vector').length"), 1);
    await e("stream.broken=true;emit(head+reverse+'\\n\\n坏段')");
    await wait("stream.calls.length>=2");
    assert.equal(await e("all('.answer-vector').length"), 1);
    await e(
      "stream.broken=false;window.body=head+reverse+'\\n\\n'+'补充说明。'.repeat(5100)+'\\n\\n';emit(body+mark(paper).slice(0,-8))",
    );
    await wait("all('.answer-vector').length===2");
    assert.equal(await e("all('.answer-quiz').length"), 0);
    assert.ok(await e("one('[role=slider]')===thumb&&document.activeElement===thumb"));
    assert.deepEqual(await e("all('.answer-vector').map(x=>x.dataset.value)"), ["-2", "2"]);
    await e("emit(body+mark(paper)+'\\n')");
    await wait("!!one('.answer-quiz')");
    await e("one('.answer-quiz input').click()");
    await wait("one('.answer-quiz').innerText.includes('已选 1')");
    await e("emit(stream.text+'\\n后文')");
    await wait("one('.message-assistant')?.innerText.includes('后文')");
    assert.ok(await e("one('[role=slider]')===thumb"));
    await cdp("Emulation.setDeviceMetricsOverride", {
      width: 360,
      height: 576,
      deviceScaleFactor: 2,
      mobile: true,
    });
    await e("one('.answer-quiz').scrollIntoView({block:'start'})");
    await new Promise((resolve) => setTimeout(resolve, 350));
    await e("one('.answer-quiz').scrollIntoView({block:'start'})");
    await new Promise((resolve) => setTimeout(resolve, 160));
    const position = () => e("one('.answer-quiz').getBoundingClientRect().top");
    await e("one('.answer-quiz input').focus({preventScroll:true})");
    const before = await position();
    await e(
      "stream.closed={sourceId:stream.sourceId};stream.status='absent';demo.archive([entry(stream.text)])",
    );
    await wait("one('.answer-quiz input')?.checked&&now()==='-2'");
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(
      await e("document.activeElement===one('.answer-quiz input')"),
      true,
      "focus followed the verified original",
    );
    const after = await position();
    assert.ok(
      Math.abs(after - before) < 2,
      "reading anchor after archive: " + before + " -> " + after,
    );
    await e("demo.reopen()");
    await wait("one('.answer-quiz input')?.checked&&now()==='-2'");
    await e("stream.sourceId='draft-B';stream.status='live';emit(head)");
    await wait("now()==='1'");
    await e("stream.refused=true;emit(head+'最后')");
    await wait("!one('.history-entry')&&document.body.innerText.includes('无权')");
    assert.equal(await e("demo.writes"), 0);
  }, fixture);
});

test("assistant figures: one parameter, two directions and a local result survive reopen only on the same original", async () => {
  await withShellModelBrowser(async ({ evaluate: e, wait, cdp }) => {
    await e("(" + setup + ")();one('.composer-draft textarea').focus()");
    await cdp("Input.insertText", { text: "我的另一个问题" });
    await e(
      "demo.connection.nodeId=undefined;demo.connection.hostId='alpha';demo.connection.fingerprint='pin';demo.archive([entry(sample)]);demo.reopen()",
    );
    await wait("one('.message-assistant')?.innerText.includes('再比较')");
    assert.equal(await e("all('.answer-range').length"), 1);
    await wait("!!one('.answer-range [role=slider]')");
    await e("one('.answer-range [role=slider]').focus()");
    for (let i = 0; i < 2; i++) {
      await cdp("Input.dispatchKeyEvent", {
        type: "keyDown",
        key: "ArrowLeft",
        code: "ArrowLeft",
        windowsVirtualKeyCode: 37,
      });
      await cdp("Input.dispatchKeyEvent", {
        type: "keyUp",
        key: "ArrowLeft",
        code: "ArrowLeft",
        windowsVirtualKeyCode: 37,
      });
      await wait("one('.answer-range [role=slider]').ariaValueNow==='" + -i + "'");
      assert.deepEqual(
        await e("all('.answer-vector').map(el=>+el.dataset.value)"),
        i ? [-1, 1] : [0, 0],
      );
    }
    await e("one('.answer-quiz input[type=radio]').click()");
    await wait("!!one('.answer-quiz button:not([aria-disabled=true])')");
    await e("one('.answer-quiz button').click()");
    await wait("one('.answer-quiz').innerText.includes('乙的值更小')");
    assert.equal(await e("one('.composer-draft textarea').value"), "我的另一个问题");
    await e("demo.reopen()");
    await wait("one('.answer-quiz')?.innerText.includes('乙的值更小')");
    assert.equal(await e("one('.answer-range [role=slider]').ariaValueNow"), "-1");
    await e("window.old=one('.answer-quiz');demo.connection.hostId='beta';demo.reopen()");
    await wait("old!==one('.answer-quiz')&&!!one('.answer-range [role=slider]')");
    assert.equal(await e("one('.answer-range [role=slider]').ariaValueNow"), "1");
    assert.equal(await e("!!one('.answer-quiz input[type=radio]:checked')"), false);
    await e("demo.connection.hostId='alpha';demo.connection.serverId='restarted';demo.reopen()");
    await wait("one('.answer-quiz')?.innerText.includes('乙的值更小')");
    assert.equal(await e("one('.answer-range [role=slider]').ariaValueNow"), "-1");
    await e("demo.archive([entry(sample+'。','two')])");
    await wait(
      "one('.message-assistant')?.innerText.includes('再比较。')&&one('.answer-range [role=slider]')?.ariaValueNow==='1'",
    );
    assert.equal(await e("one('.answer-quiz').innerText.includes('乙的值更小')"), false);
    assert.equal(await e("demo.writes"), 0);
  }, fixture);
});
test("assistant figures: code, quotes, unsourced fragments and other authors stay inert; broken comments leave later prose", async () => {
  await withShellModelBrowser(async ({ evaluate: e, wait }) => {
    await e("(" + setup + ")()");
    const show = async (content, end) => {
      await e("demo.archive([entry(" + content + ")])");
      await wait("one('.history-entry')?.innerText.includes(" + JSON.stringify(end) + ")");
    };
    await show("sample,'user','user'", "再比较");
    assert.equal(await e("all('.answer-range').length"), 0);
    await show("sample+'碎片','partial','assistant',false", "碎片");
    assert.equal(await e("all('.answer-range').length"), 0);
    assert.equal(await e("one('.message-assistant').innerText.includes('pakka-ui:1')"), false);
    await show(
      "['示例','~~~html',sample,'~~~','', '> '+mark(slider),'','正文', '', '<!--pakka-ui:1 {', '', '保留下文'].join('\\n'),'code'",
      "示例",
    );
    assert.equal(await e("all('.answer-range').length"), 0);
    assert.ok(await e("one('.history-entry').innerText.includes('保留下文')"));
    await show(
      "[mark(slider),mark({...slider,value:2}),mark({...arrow,src:'extra'}),mark({...paper,items:[]}), '后续'].join('\\n\\n'),'extra'",
      "后续",
    );
    assert.equal(await e("all('.answer-range').length"), 1);
    assert.equal(await e("all('.answer-vector,.answer-quiz').length"), 0);
    assert.equal(await e("one('.answer-range [role=slider]').ariaValueNow"), "1");
    assert.equal(await e("demo.writes"), 0);
  }, fixture);
});
