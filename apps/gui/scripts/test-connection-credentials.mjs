import assert from "node:assert/strict";
import { test } from "node:test";
import { withShellModelBrowser } from "./shell-model-browser.mjs";

const button = (name) =>
  `[...document.querySelectorAll("button")].find(b => b.getClientRects().length && (b.textContent.trim() === ${JSON.stringify(name)} || b.getAttribute("aria-label") === ${JSON.stringify(name)}))`;
const text = (s) => `document.body.innerText.includes(${JSON.stringify(s)})`;
const secret = "fixture-only-79126";
const password = ".mc-credentials input[type=password]";
const writes = 'shellProbe.calls.filter(c => c.op === "model-connections.write")';
const stored = "JSON.stringify([localStorage, sessionStorage])";
function scenario(name, run) {
  test(name, { timeout: 50000 }, () =>
    withShellModelBrowser(async ({ evaluate, cdp, wait }) => {
      const click = async (label) => {
        await wait(`${button(label)}?.matches(":enabled:not([aria-disabled=true])")`);
        await evaluate(button(label) + ".click()");
      };
      const write = async (selector, value) => {
        await wait(`!!document.querySelector('${selector}')`);
        await evaluate(`document.querySelector('${selector}').select()`);
        await cdp("Input.insertText", { text: value });
      };
      await cdp("Emulation.setDeviceMetricsOverride", {
        width: 1440,
        height: 960,
        mobile: false,
        deviceScaleFactor: 1,
      });
      async function open(mode = "global", create = false) {
        await evaluate(`shellProbe.credentials("${mode}")`);
        await wait('!!document.querySelector(".provider-overview") && ' + text("自定义 1"));
        await click(create ? "新建提供商" : "提供商配置");
        if (!create) await click("认证与宿主边界");
      }
      await run({ evaluate, wait, click, write, open, cdp });
      assert.equal(
        await evaluate(`(${stored} + document.body.innerText).includes("${secret}")`),
        false,
      );
    }),
  );
}

scenario(
  "provider credential changes are independent of public edits, can be undone and never replayed",
  async ({ open, click, wait, evaluate, write }) => {
    await open("offline");
    assert.equal(
      await evaluate('shellProbe.calls.findLast(c=>c.op==="model-connections.read").credentials'),
      true,
    );
    await click("替换密钥");
    await write(password, secret);
    await click("移除 X-Tenant");
    await click("撤销 X-Tenant");
    await click("添加请求头");
    await write(".mc-credentials input[type=text]", "X-Project");
    await write(".mc-credentials input[type=password]:not([data-api-key])", secret);
    await click("逐字段对照（2 项）");
    assert.equal(await evaluate(`document.body.outerHTML.includes("${secret}")`), false);
    await click("仅校验");
    await wait(text("尚未保存"));
    assert.equal(await evaluate(writes + ".length"), 0);
    await evaluate("shellProbe.failNextWrite()");
    await click("校验并保存");
    await wait(text("写入已锁定"));
    await wait(`!${button("查看这次保存结果")}?.disabled`);
    const change = await evaluate(writes + "[0].change");
    assert.deepEqual(change.edits, []);
    assert.deepEqual(change.credentials, {
      provider: "custom",
      apiKey: { action: "set", value: secret },
      headers: [{ name: "X-Project", edit: { action: "set", value: secret } }],
    });
    const pending = { requestId: change.requestId, lookupProof: "a".repeat(64) };
    assert.deepEqual(
      await evaluate(
        "JSON.parse(Object.values(sessionStorage).find(s=>s.includes('lookupProof')))",
      ),
      pending,
    );
    assert.equal(await evaluate(`!!document.querySelector('${password}')`), false);
    await open("global");
    await wait(text("已保存") + " && !" + text("写入已锁定"));
    assert.deepEqual(
      await evaluate('shellProbe.calls.findLast(c=>c.op==="model-connections.lookup").original'),
      pending,
    );
    assert.equal(await evaluate(writes + ".length"), 1);
    await wait(text("X-Project"));
  },
);

scenario(
  "a new provider saves first model and explicit credentials together, without copying them into public fields",
  async ({ open, click, write, evaluate, wait }) => {
    await open("global", true);
    await write(".mc-identity input", "shop");
    await write(".mc-identity > :nth-child(2) input", "sample-1");
    await write("[data-field-id*=baseUrl] input", "https://example.invalid/v1");
    await click("自定义 API ID");
    await write("section:not([hidden]) .protocol-field input", "openai-completions");
    await click("应用到草稿");
    await click("API 密钥与请求头");
    await click("设置密钥");
    await write(password, secret);
    await click("添加请求头");
    await write(".mc-credentials input[type=text]", "X-Client");
    await write(".mc-credentials input[type=password]:not([data-api-key])", secret);
    await click("常规连接");
    await write(".mc-identity input", "custom");
    await wait('!document.querySelector(".mc-credentials")');
    await write(".mc-identity input", "shop");
    await click("API 密钥与请求头");
    await wait('!!document.querySelector(".mc-credentials")');
    assert.equal(
      await evaluate(`document.querySelector('${password}').value.length`),
      secret.length,
    );
    assert.equal(await evaluate(`document.body.outerHTML.includes("${secret}")`), false);
    await click("常规连接");
    await write("[data-field-id*=baseUrl] input", "https://other.invalid/v1");
    await wait(text("提供商或地址已改变"));
    await write("[data-field-id*=baseUrl] input", "https://example.invalid/v1");
    await click("校验并保存");
    await wait(text("已保存 shop"));
    const change = await evaluate(writes + "[0].change");
    assert.equal(change.credentials.provider, "shop");
    assert.equal(change.credentials.apiKey.value, secret);
    assert.equal(change.credentials.headers[0].edit.value, secret);
    assert.deepEqual(change.edits[0].value.models, [{ id: "sample-1" }]);
    assert.equal(JSON.stringify(change.edits).includes(secret), false);
  },
);

scenario(
  "only the current unrestricted admin gets controls and trusted routes keep their header policy",
  async ({ open, wait, click, evaluate, write }) => {
    await open();
    await click("替换密钥");
    await write(password, secret);
    for (const mode of ["member", "scoped", "legacy", "no-status"]) {
      await open(mode);
      assert.equal(
        await evaluate(
          `!!document.querySelector(".mc-credentials input") || !!${button("替换密钥")} || !!${button("添加请求头")}`,
        ),
        false,
        mode,
      );
      assert.equal(
        await evaluate(
          "!!shellProbe.calls.findLast(c=>c.op==='model-connections.read').credentials",
        ),
        mode === "no-status",
      );
    }
    await open("partial");
    assert.equal(await evaluate('!!document.querySelector(".mc-credentials")'), false);
    await open("trusted");
    await wait(`!!${button("替换密钥")}`);
    assert.equal(await evaluate(`!!${button("添加请求头")}`), false);
    assert.ok(await evaluate(text("请求头受限")));
    await click("移除密钥");
    await click("校验并保存");
    await wait(text("已保存 custom"));
    assert.deepEqual(await evaluate(writes + "[0].change.credentials"), {
      provider: "custom",
      apiKey: { action: "remove" },
    });
  },
);

scenario(
  "a rejected status extension keeps the ordinary editor usable without credentials",
  async ({ open, click, evaluate, wait, write }) => {
    await open("feature-rejected");
    assert.ok(!(await evaluate('!!document.querySelector(".mc-credentials")')));
    await click("常规连接");
    await write("[data-field-id*=name] input", "Public only");
    await click("校验并保存");
    await wait(text("已保存 custom"));
    assert.equal(await evaluate(writes + ".length"), 1);
    assert.equal(await evaluate(`'credentials' in ${writes}[0].change`), false);
  },
);

scenario(
  "denied after validation: forget the value, release only the rejected request and keep public edits",
  async ({ open, write, evaluate, click, wait }) => {
    await open("revoked");
    await click("常规连接");
    await write("[data-field-id*=name] input", "Public draft");
    await click("认证与宿主边界");
    await click("替换密钥");
    await write(password, secret);
    await click("校验并保存");
    await wait(text("保存被拒绝"));
    assert.equal(await evaluate(writes + ".length"), 1);
    assert.equal(await evaluate("JSON.stringify(sessionStorage).includes('lookupProof')"), false);
    assert.equal(
      await evaluate(`!!document.querySelector('${password}') || !!${button("替换密钥")}`),
      false,
    );
    await click("常规连接");
    assert.equal(
      await evaluate("document.querySelector('[data-field-id*=name] input').value"),
      "Public draft",
    );
  },
);

scenario(
  "invalid values, duplicate headers, missing proof and upstream error echo never reach a write",
  async ({ open, click, write, evaluate, wait }) => {
    await open("no-proof");
    await click("替换密钥");
    await write(password, "!dummy");
    await wait(`${button("校验并保存")}?.matches(":disabled,[aria-disabled=true]")`);
    await write(password, secret);
    await click("添加请求头");
    await write(".mc-credentials input[type=text]", "x-tenant");
    await write(".mc-credentials input[type=password]:not([data-api-key])", secret);
    await wait(text("重复"));
    assert.ok(await evaluate(button("校验并保存") + '.matches(":disabled,[aria-disabled=true]")'));
    await click("取消新增");
    await click("校验并保存");
    await wait(text("尚未提交"));
    await open("refused");
    await click("替换密钥");
    await write(password, secret);
    await click("校验并保存");
    await wait(text("尚未提交"));
    assert.equal(await evaluate(writes + ".length"), 0);
  },
);

const frames = (n = 3) =>
  `new Promise(done=>{let n=${n}; function frame(){ if(--n) requestAnimationFrame(frame); else done(true) } requestAnimationFrame(frame)})`;
async function key(cdp, key, shift = false) {
  for (const type of ["keyDown", "keyUp"])
    await cdp("Input.dispatchKeyEvent", {
      type,
      key,
      code: key,
      windowsVirtualKeyCode: key === "Tab" ? 9 : 13,
      modifiers: shift ? 8 : 0,
      ...(key === "Enter" && type === "keyDown" ? { text: "\r" } : {}),
    });
}

for (const order of ["success", "error", "downgrade"]) {
  scenario("late first read after lookup: " + order, async ({ open, click, evaluate, wait }) => {
    await open("offline");
    await click("移除密钥");
    await evaluate("shellProbe.holdOldRead(); shellProbe.failNextWrite()");
    await click("校验并保存");
    await wait(text("写入已锁定"));
    await evaluate(
      `shellProbe.credentials("${order === "downgrade" ? "feature-rejected" : "global"}")`,
    );
    await wait(text("主机尚未确认加载此版本") + " && " + text("配置版本 v2"));
    await click("提供商配置");
    await click("认证与宿主边界");
    const reads = 'shellProbe.calls.filter(c=>c.op==="model-connections.read").length';
    const count = await evaluate(reads);
    await evaluate(`window.finishOldRead(${order === "error"})`);
    await evaluate(frames(5));
    assert.equal(await evaluate(reads), count, "stale failure must not issue a fallback read");
    assert.ok(await evaluate(text("配置版本 v2") + " && " + text("主机尚未确认加载此版本")));
    assert.equal(
      await evaluate('!!document.querySelector(".mc-credentials")'),
      order !== "downgrade",
    );
    if (order !== "downgrade") assert.ok(await evaluate("!!" + button("设置密钥")));
    assert.equal(await evaluate(writes + ".length"), 1);
    assert.equal(
      await evaluate('shellProbe.calls.filter(c=>c.op==="model-connections.lookup").length'),
      1,
    );
  });
}

scenario(
  "a late success does not restore controls when the fresh read was denied",
  async ({ open, click, evaluate, wait }) => {
    await open("offline");
    await click("移除密钥");
    await evaluate("shellProbe.holdOldRead(); shellProbe.failNextWrite()");
    await click("校验并保存");
    await wait(text("写入已锁定"));
    await evaluate('shellProbe.credentials("read-denied")');
    await wait(text("保存已确认，读取当前配置失败"));
    await evaluate("window.finishOldRead(false)");
    await evaluate(frames(5));
    assert.ok(await evaluate(text("保存已确认，读取当前配置失败")));
    assert.equal(await evaluate("!!document.querySelector('.provider-overview')"), false);
    assert.equal(await evaluate(writes + ".length"), 1);
  },
);

scenario(
  "a login prepared before a lost save is cancelled instead of started",
  async ({ click, evaluate, wait }) => {
    await evaluate(
      'shellProbe.builtinFirst(); shellProbe.holdLogin(); shellProbe.credentials("offline")',
    );
    await wait('!!document.querySelector(".provider-overview .provider-account button")');
    await click("提供商配置");
    await click("API 密钥与请求头");
    await click("用 API Key 登录账户");
    await wait('shellProbe.authCalls.includes("auth.prepare")');
    await click("移除密钥");
    await evaluate("shellProbe.failNextWrite()");
    await click("校验并保存");
    await wait(text("写入已锁定"));
    await evaluate("window.continueLogin()");
    await wait('shellProbe.authCalls.includes("auth.cancel")');
    assert.deepEqual(await evaluate("shellProbe.authCalls"), ["auth.prepare", "auth.cancel"]);
  },
);

scenario(
  "recovered proof cannot identify the first provider or authorize account changes",
  async ({ open, click, evaluate, wait }) => {
    await open("offline");
    await click("移除密钥");
    await evaluate("shellProbe.failNextWrite()");
    await click("校验并保存");
    await wait(text("写入已锁定"));
    await evaluate('shellProbe.builtinFirst(true); shellProbe.credentials("offline")');
    await wait('!!document.querySelector(".provider-overview .provider-account button")');
    const auth = ".provider-overview .provider-account";
    assert.equal(await evaluate(`document.querySelectorAll("${auth} button:enabled").length`), 0);
    assert.ok(await evaluate(text("无法从核对记录确定原提供商")));
    assert.ok(await evaluate(text("远程验证主机")));
    assert.equal(await evaluate("shellProbe.authCalls.length"), 0);
    assert.equal(await evaluate(writes + ".length"), 1);
    await evaluate('shellProbe.credentials("global")');
    await wait(text("已保存") + " && !" + text("写入已锁定"));
    assert.ok(await evaluate(text("无法从核对记录确定原提供商")));
    assert.ok(!(await evaluate(text("已保存 openai"))));
    await wait(`document.querySelectorAll("${auth} button:enabled").length===2`);
  },
);

scenario(
  "configuration is a draft; account login is independent and a pending save still allows cancellation",
  async ({ click, evaluate, wait }) => {
    await evaluate('shellProbe.builtinFirst(); shellProbe.credentials("offline")');
    await wait('!!document.querySelector(".provider-overview .provider-account button")');
    await click("提供商配置");
    await click("API 密钥与请求头");
    await wait('!!document.querySelector(".mc-credentials")');
    const content = (sel) => evaluate(`document.querySelector("${sel}").innerText`);
    assert.match(await content(".mc-credentials"), /远程验证主机.*openai/s);
    assert.match(await content(".provider-account"), /远程验证主机.*openai.*auth.json/s);
    await click("用 API Key 登录账户");
    await wait(text("提交到这次登录"));
    await click("移除密钥");
    await evaluate("shellProbe.failNextWrite()");
    await click("校验并保存");
    await wait(text("写入已锁定"));
    assert.ok(await evaluate(button("提交到这次登录") + '.matches(":disabled")'));
    await click("取消登录");
    await wait('shellProbe.authCalls.includes("auth.cancel")');
    assert.equal(await evaluate('shellProbe.authCalls.includes("auth.answer")'), false);
  },
);

scenario(
  "credential shortcut and inline undo keep focus with the edited controls",
  async ({ click, wait, cdp, evaluate }) => {
    await evaluate("shellProbe.credentials()");
    await wait(text("自定义 1"));
    await click("提供商配置");
    await wait("!!" + button("API 密钥与请求头"));
    await evaluate(button("API 密钥与请求头") + ".focus()");
    await key(cdp, "Enter");
    await wait("!!" + button("替换密钥"));
    await evaluate(frames(5));
    assert.ok(
      await evaluate("!!document.activeElement.closest('[aria-label=\"认证与宿主边界\"]')"),
    );
    async function activate(label) {
      await wait("!!" + button(label));
      await evaluate(button(label) + ".focus()");
      await key(cdp, "Enter");
      await evaluate(frames());
    }
    await activate("替换密钥");
    await activate("撤销 API 密钥");
    await evaluate(frames());
    assert.ok(await evaluate("document.activeElement===" + button("替换密钥")));
    await activate("移除 X-Tenant");
    await activate("撤销 X-Tenant");
    await evaluate(frames());
    assert.ok(await evaluate("document.activeElement===" + button("移除 X-Tenant")));
    await activate("添加请求头");
    await activate("取消新增");
    await evaluate(frames());
    assert.ok(await evaluate("document.activeElement===" + button("添加请求头")));
  },
);

scenario(
  "8:5 keyboard add header keeps name above the changing save dock",
  async ({ cdp, click, open, evaluate, wait }) => {
    await open();
    await cdp("Emulation.setDeviceMetricsOverride", {
      width: 360,
      height: 576,
      mobile: true,
      deviceScaleFactor: 2,
    });
    await cdp("Emulation.setTouchEmulationEnabled", { enabled: true });
    await click("替换密钥");
    await wait('!!document.activeElement.matches("input[data-api-key]")');
    await cdp("Input.insertText", { text: secret });
    await key(cdp, "Tab");
    await key(cdp, "Tab");
    assert.ok(await evaluate("document.activeElement===" + button("添加请求头")));
    await key(cdp, "Enter");
    await wait(`!!document.querySelector(".mc-credentials input[type=text]")`);
    const check = async (type) => {
      await evaluate(frames(14));
      const { kind, top, bottom, limit, visible } = await evaluate(`(()=>{
      const el=document.activeElement,r=el.getBoundingClientRect(),x=r.left+r.width/2;
      const limit=document.querySelector(".mc-save-dock").getBoundingClientRect().top;
      let visible=0;
      for(let y=Math.ceil(r.top);y<Math.floor(r.bottom);y++) if(document.elementFromPoint(x,y)===el)visible++;
      return {kind:el.type,top:r.top,bottom:r.bottom,limit,visible};
    })()`);
      assert.equal(kind, type);
      assert.ok(
        visible > 0 && top >= 0 && bottom <= limit,
        JSON.stringify({ top, bottom, limit, visible }),
      );
    };
    await check("text");
    await cdp("Input.insertText", { text: "X-Demo" });
    await check("text");
    await key(cdp, "Tab");
    await check("password");
    await key(cdp, "Tab", true);
    await check("text");
    await click("逐字段对照（2 项）");
    assert.match(
      await evaluate('document.querySelector(".mc-save-dock").innerText'),
      /远程验证主机.*custom/s,
    );
  },
);
