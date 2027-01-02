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

const type = async ({ evaluate, cdp }, text) => {
  await evaluate(`${search}.focus();${search}.select()`);
  await cdp("Input.insertText", { text });
};
const press = (evaluate, name) =>
  evaluate(`{
    const b = [...document.querySelectorAll('button')].find(b => (b.ariaLabel || b.innerText) === '${name}');
    b.focus(); b.click()
  }`);

test("an empty model has a visible hit target; picker dismiss keeps the draft and returns focus", async () => {
  await withShellModelBrowser(async ({ cdp, evaluate, wait }) => {
    await cdp("Emulation.setDeviceMetricsOverride", {
      width: 320,
      height: 450,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await evaluate('picker.compose("")');
    const trigger = "document.querySelector('.composer-model-control')";
    await wait(trigger + " && picker.calls.some(c=>c.op==='conversation-configuration.read')");
    await wait("new Promise(resolve=>requestAnimationFrame(()=>resolve(true)))");
    assert.equal(await evaluate(trigger + ".innerText.trim()"), "选择模型");
    assert.equal(await evaluate(trigger + ".ariaLabel"), "选择模型");
    for (const selector of [".composer-mode button", ".composer-model-control"]) {
      const box = await evaluate(`(() => {
        const b=document.querySelector('${selector}'), r=b.getBoundingClientRect();
        return [r.left,r.top,r.width,r.height];
      })()`);
      assert.ok(box[2] >= 44 && box[3] >= 44 && box[0] + box[2] <= 320);
      await cdp("Input.dispatchMouseEvent", {
        type: "mouseMoved",
        x: box[0] + 10,
        y: box[1] + 10,
      });
      assert.equal(await evaluate(`document.querySelector('${selector}').matches(':hover')`), true);
      const css = `getComputedStyle(document.querySelector('${selector}'))`;
      if (selector === ".composer-mode button") {
        assert.equal(box[2], box[3]);
        assert.ok(parseFloat(await evaluate(css + ".borderRadius")) >= 22);
      } else {
        assert.equal(await evaluate(css + ".backgroundColor"), "rgba(0, 0, 0, 0)");
        assert.equal(await evaluate(`getComputedStyle(${trigger},'::before').height`), "32px");
      }
    }
    await evaluate(trigger + ".focus(); " + trigger + ".click()");
    await wait("picker.reads.length === 2");
    await evaluate("picker.reply(1,[])");
    await wait("!!document.querySelector('.picker-empty')");
    await cdp("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape" });
    await wait("document.activeElement === document.querySelector('textarea')");
    assert.equal(await evaluate("document.activeElement.value"), "未发送的草稿");
  }, options);
});

test("the empty catalog offers a way back and no pin action or truncated query hint", async () => {
  await withShellModelBrowser(async ({ cdp, evaluate, wait }) => {
    await cdp("Emulation.setDeviceMetricsOverride", {
      width: 320,
      height: 450,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await evaluate("picker.reply(0,[])");
    await wait("!!document.querySelector('.picker-empty')");
    const hints = await evaluate("document.querySelector('.picker-footer').innerText");
    assert.doesNotMatch(hints, /设为新对话默认|Enter/);
    assert.match(hints, /Esc/);
    const help = await evaluate("document.querySelector('.picker-empty').innerText");
    assert.match(help, /联系主机管理员/);
    assert.doesNotMatch(help, /设置 →|API Key/);
    assert.match(await evaluate(search + ".getAttribute('aria-description')"), /模型 ID/);
    assert.equal(
      await evaluate(`(() => {
        const q=${search}, c=document.createElement('canvas').getContext('2d');
        c.font=getComputedStyle(q).font;
        return c.measureText(q.placeholder).width <= q.clientWidth;
      })()`),
      true,
    );
  }, options);
});

test("an administrator with no connected models can find the connection settings", async () => {
  await withShellModelBrowser(async ({ evaluate, wait }) => {
    await evaluate("picker.admin(0)");
    await wait("picker.reads.length === 2");
    await evaluate("picker.reply(1,[])");
    await wait("!!document.querySelector('.picker-empty')");
    assert.match(
      await evaluate("document.querySelector('.picker-empty').innerText"),
      /设置 → 提供商与模型/,
    );
  }, options);
});

test("only signed-in chat rows count, including later pages; search uses complete identities and keeps the surface stable", async () => {
  await withShellModelBrowser(async (browser) => {
    const { evaluate, wait } = browser;
    await wait("document.querySelector('dialog[open]').getAnimations().length === 0");
    const opening = await evaluate(geometry);
    await evaluate(
      "picker.reply(0,Array.from({length:40},(_,i)=>({id:'locked-'+i,authentication:'unconfigured'})),43)",
    );
    await wait("picker.reads.length===2");
    assert.equal(await evaluate(`${rows}.length`), 0);
    await type(browser, "openai");
    await evaluate(`picker.reply(1,[
      {provider:'router',id:'openai/gpt-6'},
      {provider:'openai',id:'gpt-6'},
      {provider:'other',id:'gpt-6',authentication:'unknown'}
    ])`);
    await wait(`${rows}.length===2`);
    assert.equal(
      await evaluate("document.querySelector('.picker-nav').innerText.trim()"),
      "1–2 / 2",
    );
    assert.equal(await evaluate(`${rows}[0].dataset.model`), JSON.stringify(["openai", "gpt-6"]));
    for (const [query, count] of [
      ["OPENAI gpt-6", 2],
      ["openai/", 1],
      ["OpenAI/gpt-6", 1],
      ["router/openai/gpt-6", 1],
      ["no results", 0],
    ]) {
      await type(browser, query);
      assert.equal(await evaluate(`${rows}.length`), count, query);
      assert.deepEqual(await evaluate(geometry), opening);
    }
    await type(browser, "gpt");
    await wait(`${rows}.length===2`);
    assert.equal(await evaluate("picker.reads.length"), 2);
  }, options);
});

test("the active account narrows OpenAI only on explicit request; no paid or same-ID fallback", async () => {
  await withShellModelBrowser(async (browser) => {
    const { evaluate, wait } = browser;
    await evaluate("picker.admin()");
    await wait("picker.reads.length===2");
    await evaluate("picker.reply(0,['from-prior-login'])");
    await evaluate(
      "picker.reply(1,[{provider:'openai',id:'gpt-6'},{provider:'openai',id:'gpt-4'}])",
    );
    await wait("picker.reads.length===3");
    await evaluate("picker.reply(2,[{provider:'openai-codex',id:'gpt-6'}])");
    await wait(`${rows}.length===3`);
    assert.equal(await evaluate("picker.listRequests.length"), 0);
    await type(browser, "openai/future-chat");
    await wait(`${rows}.length===0`);
    assert.match(
      await evaluate("document.querySelector('.picker-empty').innerText"),
      /刷新 Pi 目录/,
    );
    assert.equal(await evaluate("picker.listRequests.length"), 0);
    await type(browser, "ChatGPT gpt-6");
    await wait(`${rows}.length===1`);
    assert.ok(await evaluate(`${rows}[0].innerText.includes('OAuth')`));
    await press(evaluate, "核对在线列表");
    await wait("picker.listRequests.length===1");
    assert.equal(await evaluate("picker.listRequests[0].provider"), "openai");
    await evaluate(`${rows}[0].click();${keys()};${keys(1)}`);
    assert.deepEqual(await evaluate(`[picker.chosen,${writeCalls}.length]`), [[], 0]);
    await evaluate("picker.listRequests[0].resolve({ids:['gpt-6','gpt-6','other']})");
    await wait("document.body.innerText.includes('返回全部')");
    assert.equal(await evaluate(`document.activeElement===${search}`), true);
    assert.match(
      await evaluate("document.querySelector('.picker-account').innerText"),
      /OAuth.*1.*2/,
    );
    await type(browser, "gpt");
    assert.equal(
      await evaluate(`[...${rows}].map(b=>b.dataset.model).join()`),
      JSON.stringify(["openai", "gpt-6"]),
    );
    await evaluate("picker.accounts[0].stored='api_key'");
    await evaluate(keys());
    await wait("document.body.innerText.includes('登录方式已变化')");
    assert.deepEqual(await evaluate(`[picker.chosen,${writeCalls}.length]`), [[], 0]);
    await press(evaluate, "重新读取目录");
    await wait("picker.reads.length===4");
    await evaluate(
      "picker.reply(3,[{provider:'openai',id:'gpt-6'},{provider:'openai',id:'gpt-4'}])",
    );
    await wait("picker.reads.length===5");
    await evaluate("picker.reply(4,[{provider:'openai-codex',id:'gpt-6'}])");
    await wait(`${rows}.length===3`);
    assert.ok(await evaluate(`${rows}[0].innerText.includes('API Key')`));
    assert.doesNotMatch(
      await evaluate("document.querySelector('.model-options').innerText"),
      /[已未]列出/,
    );
    assert.equal(await evaluate("picker.listRequests.length"), 1);
    await type(browser, "ChatGPT");
    assert.equal(await evaluate(`${rows}.length`), 0);
    await type(browser, "openai/ API Key");
    assert.equal(await evaluate(`${rows}.length`), 2);
    await press(evaluate, "核对在线列表");
    await wait("picker.listRequests.length===2");
    await evaluate(
      "picker.accounts[0].stored='oauth';picker.listRequests[1].resolve({ids:['gpt-4']})",
    );
    await wait("document.body.innerText.includes('登录方式已变化')");
    assert.ok(await evaluate(`[...${rows}].every(b=>b.disabled)`));
    await evaluate(keys(1));
    assert.deepEqual(await evaluate(`[picker.chosen,${writeCalls}.length]`), [[], 0]);
  }, options);
});

test("a separately configured Key provider may share a model ID without becoming an OAuth fallback", async () => {
  await withShellModelBrowser(async (browser) => {
    const { evaluate, wait } = browser;
    await evaluate(`picker.admin(); picker.accounts[1] = {
      id: "openai-key", name: "OpenAI Key", builtin: false,
      configured: true, source: "environment", methods: []
    }`);
    await wait("picker.reads.length===2");
    await evaluate("picker.reply(1,[{provider:'openai',id:'gpt-6'}])");
    await wait("picker.reads.length===3");
    await evaluate("picker.reply(2,[{provider:'openai-key',id:'gpt-6'}])");
    await wait(`${rows}.length===2`);
    await type(browser, "API Key");
    assert.match(
      await evaluate("document.querySelector('.picker-account').innerText"),
      /openai-key.*API Key/,
    );
    await press(evaluate, "核对在线列表");
    await wait("picker.listRequests.length===1");
    assert.equal(await evaluate("picker.listRequests[0].provider"), "openai-key");
    await evaluate("picker.listRequests[0].resolve({ids:['gpt-6']})");
    await wait("document.body.innerText.includes('返回全部')");
    await type(browser, "gpt");
    assert.deepEqual(await evaluate(`[...${rows}].map(b=>JSON.parse(b.dataset.model))`), [
      ["openai-key", "gpt-6"],
    ]);
    await evaluate(keys(1));
    await wait("!!picker.finish");
    assert.deepEqual(await evaluate(`${writeCalls}[0].change.model`), {
      provider: "openai-key",
      id: "gpt-6",
    });
    await evaluate("picker.finish(false)");
    await wait("document.body.innerText.includes('默认已保存')");
    await press(evaluate, "返回全部");
    await type(browser, "OAuth");
    assert.deepEqual(await evaluate(`[...${rows}].map(b=>JSON.parse(b.dataset.model))`), [
      ["openai", "gpt-6"],
    ]);
    assert.equal(await evaluate("picker.listRequests.length"), 1);
    await press(evaluate, "核对在线列表");
    await wait("picker.listRequests.length===2");
    assert.equal(await evaluate("picker.listRequests[1].provider"), "openai");
    await evaluate("picker.listRequests[1].resolve({ids:['other']})");
    await wait("document.body.innerText.includes('返回全部')");
    await press(evaluate, "返回全部");
    await type(browser, "gpt-6");
    const marks = "[...document.querySelectorAll('.picker-auth')].map(n=>n.innerText)";
    assert.deepEqual(await evaluate(marks), ["OAuth · 未列出", "API Key · 已列出"]);
    await press(evaluate, "核对在线列表");
    await wait("picker.listRequests.length===3");
    await evaluate("picker.listRequests[2].reject(Error('offline'))");
    await wait("document.body.innerText.includes('未取得')");
    assert.deepEqual(await evaluate(marks), ["OAuth", "API Key · 已列出"]);
    assert.deepEqual(await evaluate("picker.chosen"), []);
  }, options);
});

test("returning to all models keeps the selected connection on a later page", async () => {
  await withShellModelBrowser(async ({ evaluate, wait, cdp }) => {
    await evaluate(`picker.admin();picker.accounts[1] = {
      id:"openai-key", name:"Second", builtin:false, configured:true,
      source:"models_json_key", methods:[]
    }`);
    await wait("picker.reads.length===2");
    await evaluate(
      "picker.reply(1,Array.from({length:40},(_,i)=>({provider:'openai',id:'gpt-'+i})))",
    );
    await wait("picker.reads.length===3");
    await evaluate(
      "picker.reply(2,[{provider:'openai-key',id:'gpt-1'},{provider:'openai-key',id:'gpt-2'}])",
    );
    await wait(`${rows}.length===40`);
    await press(evaluate, "下一页");
    await cdp("Input.dispatchKeyEvent", { type: "keyDown", key: "ArrowDown" });
    await cdp("Input.dispatchKeyEvent", { type: "keyUp", key: "ArrowDown" });
    await press(evaluate, "核对在线列表");
    await wait("picker.listRequests.length===1");
    await evaluate("picker.listRequests[0].resolve({ids:['gpt-2']})");
    await wait("document.body.innerText.includes('返回全部')");
    await press(evaluate, "返回全部");
    assert.equal(
      await evaluate("document.querySelector('[aria-selected=true] [data-model]').dataset.model"),
      JSON.stringify(["openai-key", "gpt-2"]),
    );
    assert.match(await evaluate("document.querySelector('.picker-nav').innerText"), /41–42 \/ 42/);
    await evaluate(keys(1));
    await wait("!!picker.finish");
    assert.deepEqual(await evaluate(`${writeCalls}[0].change.model`), {
      provider: "openai-key",
      id: "gpt-2",
    });
  }, options);
});

test("Pi sign-in after startup offers reload; an exact provider query cannot select an alias", async () => {
  await withShellModelBrowser(async (browser) => {
    const { evaluate, wait } = browser;
    await evaluate(
      "picker.admin(); Object.assign(picker.accounts[0],{source:undefined,configured:false})",
    );
    await wait("picker.reads.length===2");
    assert.equal(
      await evaluate("picker.calls.filter(c=>c.op==='model-catalog.read').at(-1).query.provider"),
      "openai-codex",
    );
    await evaluate("picker.reply(1,[{provider:'openai-codex',id:'openai/gpt-6'}])");
    await wait("document.body.innerText.includes('重新加载主机配置')");
    await type(browser, "openai/");
    await evaluate(keys());
    assert.equal(await evaluate(`${rows}.length`), 0);
    assert.deepEqual(await evaluate("[picker.chosen,picker.listRequests.length]"), [[], 0]);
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
    await evaluate("picker.reply(0,Array.from({length:40},(_,i)=>'item-'+i),42)");
    await wait("picker.reads.length===2");
    const next = await evaluate("picker.calls.filter(c=>c.op==='model-catalog.read').at(-1).query");
    assert.equal(next.offset, 40);
    assert.equal(next.revision, "r1");
    assert.equal(await evaluate(`${rows}.length`), 0);
    await evaluate(keys());
    assert.deepEqual(await evaluate(`[picker.chosen,${writeCalls}.length]`), [[], 0]);
    await evaluate("picker.reads[1].reject(Error('stale catalog'))");
    await wait("document.body.innerText.includes('重新读取目录')");
    await press(evaluate, "重新读取目录");
    await wait("picker.reads.length===3");
    await evaluate("picker.reply(2,[...Array.from({length:40},(_,i)=>'item-'+i),'new','other'])");
    await wait(`${rows}.length===40`);
    await press(evaluate, "下一页");
    await wait(`${rows}.length===2`);
    assert.equal(await evaluate(`document.activeElement===${search}`), true);
    for (const key of ["ArrowDown", "Enter"]) {
      await cdp("Input.dispatchKeyEvent", { type: "keyDown", key });
      await cdp("Input.dispatchKeyEvent", { type: "keyUp", key });
    }
    assert.deepEqual(await evaluate("picker.chosen"), ["other"]);
    await press(evaluate, "设为新对话默认：lab/other");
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

test("a short window distinguishes an empty account list from a failed lookup and offers a way back", async () => {
  await withShellModelBrowser(async ({ evaluate, wait, cdp }) => {
    await cdp("Emulation.setDeviceMetricsOverride", {
      width: 320,
      height: 450,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await evaluate("picker.admin(1)");
    await wait("picker.reads.length===2");
    await evaluate("picker.reply(1,[{provider:'openai',id:'gpt-6'}])");
    await wait(`${rows}.length===1`);
    await press(evaluate, "核对在线列表");
    await wait("picker.listRequests.length===1");
    await evaluate("picker.listRequests[0].reject(Error('unsupported: private'))");
    await wait("document.body.innerText.includes('未取得')");
    assert.match(
      await evaluate("document.querySelector('.picker-notice').innerText"),
      /ChatGPT.*主机目录/,
    );
    assert.equal(await evaluate(`${rows}.length`), 1);
    assert.equal(await evaluate("document.body.innerText.includes('private')"), false);
    await type({ evaluate, cdp }, "gpt");
    for (const [ids, message] of [
      [[], "未列出模型"],
      [["outside"], "与主机目录没有相同的聊天模型"],
    ]) {
      await press(evaluate, "核对在线列表");
      await wait(`picker.listRequests.length===${ids.length + 2}`);
      await evaluate(`picker.listRequests.at(-1).resolve({ids:${JSON.stringify(ids)}})`);
      await wait("document.body.innerText.includes('返回全部')");
      assert.equal(await evaluate(`${rows}.length`), 0);
      assert.ok(
        await evaluate(`document.querySelector('.picker-empty').innerText.includes('${message}')`),
      );
      await press(evaluate, "返回全部");
    }
    await wait(`${rows}.length===1`);
    assert.ok(
      await evaluate(
        `(()=>{const b=${rows}[0],r=b.getBoundingClientRect();return b.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2))})()`,
      ),
    );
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

function configureFixture() {
  const { services } = demo.connection;
  demo.connection.fingerprint = "original";
  const base = services.request;
  const original = {
    sessionId: "demo",
    conversationId: "reading",
    profile: "default",
    key: "a",
    incarnation: "boot",
  };
  const p = (window.configuration = {
    writes: [],
    checks: [],
    frames: [],
    target: original,
    selected: { model: "demo/atlas", thinkingLevel: "low" },
  });
  services.request = async (cmd, options) => {
    switch (cmd.op) {
      case "model-catalog.read":
        return {
          page: {
            status: "ready",
            revision: "snapshot",
            nextOffset: null,
            models: (cmd.query.query ? [cmd.query.query] : ["atlas", "orion"]).map((id) => ({
              id,
              provider: "demo",
              name: id,
              authentication: "configured",
              thinkingLevels: ["low", "high"],
            })),
          },
        };
      case "resource.resolve":
        return { resolution: { status: "loaded", target: p.target } };
      case "resource.history": {
        const { history } = await base(cmd, options);
        return { history: { ...history, snapshot: { ...history.snapshot, ref: p.target } } };
      }
      case "conversation-configuration.read":
        if (p.noRead) throw Error("disconnected");
        return {
          view: {
            configuration: { ref: cmd.target, current: p.selected, canConfigure: true },
            presets: [],
            supportsRequests: true,
          },
        };
      case "conversation-configuration.write": {
        const change = cmd.change;
        p.writes.push(change);
        if (p.deny) throw window.refused();
        p.target = { ...original, incarnation: "new" + p.writes.length };
        p.selected = { ...p.selected, ...change.selection.change };
        p.receipt = { actorId: "owner", original: change, ref: p.target, at: 7 };
        if (p.hold) {
          demo.archive([], { ref: p.target });
          await new Promise((r) => (p.finish = r));
        }
        if (p.lose) throw Error("disconnected");
        return { receipt: p.receipt };
      }
      case "conversation-configuration.lookup":
        p.checks.push(cmd.original);
        return { receipt: p.missing || p.checks.length <= p.delay ? null : p.receipt };
      default:
        return base(cmd, options);
    }
  };
  demo.reopen();
  const record = () => {
    const frame = document.querySelector(".composer")?.innerText;
    if (frame && p.frames.at(-1) !== frame) p.frames.push(frame);
    requestAnimationFrame(record);
  };
  record();
}
const configurationPage = {
  entry: "scripts/fixtures/reading.jsx",
  ready: "!!document.querySelector('.composer-draft textarea')",
};
const editor = "document.querySelector('.composer-draft textarea')";
async function change({ evaluate, cdp }, command) {
  await evaluate(editor + ".focus();" + editor + ".select()");
  await cdp("Input.insertText", { text: command });
  for (const type of ["keyDown", "keyUp"])
    await cdp("Input.dispatchKeyEvent", {
      type,
      key: "Enter",
      code: "Enter",
      windowsVirtualKeyCode: 13,
    });
}
async function prepareConfiguration({ evaluate, wait }) {
  await evaluate("(" + configureFixture + ")()");
  await wait("document.querySelector('.composer')?.innerText.toLowerCase().includes('low')");
}
test("a configuration receipt may arrive after the new incarnation without flashing a manual check", async () => {
  await withShellModelBrowser(async (browser) => {
    const { evaluate: e, wait } = browser;
    await prepareConfiguration(browser);
    await e("configuration.frames=[];configuration.hold=true");
    await change(browser, "/thinking high");
    await wait("!!configuration.finish");
    await new Promise((r) => setTimeout(r, 730));
    await e("configuration.finish()");
    await wait("document.querySelector('.composer')?.innerText.toLowerCase().includes('high')");
    await new Promise((r) => setTimeout(r, 125));
    assert.deepEqual(
      await e(
        "configuration.frames.filter(f=>/未收到完整|核对配置|查看保存结果|结果尚未|结果未确认/.test(f))",
      ),
      [],
    );
    assert.deepEqual(
      await e("[configuration.writes.length,configuration.checks.length,demo.writes]"),
      [1, 0, 0],
    );
    assert.equal(await e(editor + ".value"), "", "remove only the original accepted command");
    assert.equal(
      await e("configuration.frames.includes('选择模型')"),
      false,
      "do not flash an empty model during handoff",
    );
  }, configurationPage);
});
test("lost configuration result uses bounded original lookups; a confirmed result with a failed read only refreshes", async () => {
  await withShellModelBrowser(async (browser) => {
    const { evaluate: e, wait } = browser;
    await prepareConfiguration(browser);
    await e("Object.assign(configuration,{lose:true,delay:1,noRead:true})");
    await change(browser, "/model demo/orion");
    await wait("configuration.writes.length===1");
    await new Promise((r) => setTimeout(r, 850));
    assert.deepEqual(
      await e("configuration.checks"),
      await e("[configuration.writes[0],configuration.writes[0]]"),
    );
    assert.match(await e("document.body.innerText"), /已保存/);
    await e(
      "configuration.noRead=false;Array.from(document.querySelectorAll('button')).find(b=>b.innerText==='刷新配置').click()",
    );
    await wait("document.querySelector('.composer-model-control')?.innerText.includes('orion')");
    assert.deepEqual(
      await e("[configuration.writes.length,configuration.checks.length,demo.writes]"),
      [1, 2, 0],
    );
  }, configurationPage);
});
test("configuration refusal ends immediately; unknown writes survive reopening only at the original host", async () => {
  await withShellModelBrowser(async (browser) => {
    const { evaluate: e, wait } = browser;
    await prepareConfiguration(browser);
    await e("configuration.deny=true");
    await change(browser, "/thinking high");
    await wait(
      "configuration.writes.length===1&&!!document.querySelector('.composer [role=alert]')",
    );
    assert.equal(await e("configuration.checks.length"), 0);
    await e("Object.assign(configuration,{deny:false,lose:true,missing:true})");
    await change(browser, "/model demo/orion");
    await wait("configuration.writes.length===2");
    await new Promise((r) => setTimeout(r, 1200));
    assert.equal(await e("configuration.checks.length"), 3);
    assert.match(await e("document.body.innerText"), /查看保存结果/);
    await e(
      "demo.archive([],{ref:configuration.target});demo.connection.fingerprint='different';demo.reopen()",
    );
    await wait("!document.body.innerText.includes('查看保存结果')");
    await new Promise((r) => setTimeout(r, 140));
    assert.equal(await e("configuration.checks.length"), 3);
    await e("configuration.missing=false;demo.connection.fingerprint='original';demo.reopen()");
    await wait("configuration.checks.length===4");
    assert.deepEqual(
      await e("configuration.checks"),
      await e("Array(4).fill(configuration.writes[1])"),
    );
    assert.equal(await e("configuration.writes.length"), 2);
  }, configurationPage);
});

test("a delayed configuration answer cannot adopt or clear a replacement edit, nor acknowledge another actor", async () => {
  await withShellModelBrowser(async (browser) => {
    const { evaluate: e, wait, cdp } = browser;
    await prepareConfiguration(browser);
    await e("Object.assign(configuration,{hold:true,lose:true,missing:true})");
    await change(browser, "/thinking high");
    await wait("!!configuration.finish");
    await e(editor + ".focus();" + editor + ".select()");
    await cdp("Input.insertText", { text: "保留这份后稿" });
    await e(
      "configuration.receipt.actorId='other';configuration.missing=false;configuration.finish()",
    );
    await wait("document.body.innerText.includes('查看保存结果')");
    assert.equal(await e(editor + ".value"), "保留这份后稿");
    assert.equal(await e("configuration.writes.length"), 1);
    await e(
      "configuration.receipt.actorId='owner';Array.from(document.querySelectorAll('button')).find(b=>b.innerText==='查看保存结果').click()",
    );
    await wait(
      "configuration.checks.length===4&&!document.body.innerText.includes('查看保存结果')",
    );
    assert.equal(await e(editor + ".value"), "保留这份后稿");
    assert.equal(await e("demo.writes"), 0);
  }, configurationPage);
});

test("a successful lookup after configuration rebind consumes the original slash edit, never a same-text replacement", async () => {
  await withShellModelBrowser(async (browser) => {
    const { evaluate: e, wait, cdp } = browser;
    await prepareConfiguration(browser);
    await e("Object.assign(configuration,{hold:true,lose:true})");
    await change(browser, "/thinking high");
    await wait("!!configuration.finish");
    await e("configuration.finish();delete configuration.finish");
    await wait(
      "configuration.checks.length===1 && document.querySelector('.thinking-control')?.innerText.trim()==='high'",
    );
    assert.equal(await e(editor + ".value"), "");
    const command = "/model demo/orion";
    await change(browser, command);
    await wait("!!configuration.finish");
    await e(editor + ".focus();" + editor + ".select()");
    await cdp("Input.insertText", { text: "临时后稿" });
    await e(editor + ".select()");
    await cdp("Input.insertText", { text: command });
    await e("configuration.finish()");
    await wait(
      "configuration.checks.length===2 && document.querySelector('.composer-model-control')?.innerText.includes('orion')",
    );
    assert.equal(await e(editor + ".value"), command);
    assert.equal(await e("configuration.writes.length"), 2);
  }, configurationPage);
});
