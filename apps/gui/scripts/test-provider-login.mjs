import assert from "node:assert/strict";
import { test } from "node:test";
import { withShellModelBrowser } from "./shell-model-browser.mjs";

const options = {
  entry: "scripts/fixtures/provider-login.jsx",
  ready: "!!document.querySelector('.provider-account button')",
};
const shown = (label) => `document.body.innerText.includes(${JSON.stringify(label)})`;
const click = (label) =>
  `[...document.querySelectorAll('button,summary')].find(n=>n.textContent.includes(${JSON.stringify(label)})).click()`;
const polls = "login.calls.filter(c=>c.op==='auth.state').length";
const start = click("使用 ChatGPT 登录");

test("the current OpenAI login hands off once, with explicit retry and resumption", async () => {
  await withShellModelBrowser(async ({ evaluate, wait, cdp }) => {
    await cdp("Emulation.setDeviceMetricsOverride", {
      width: 320,
      height: 700,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await evaluate(`
      const area = document.querySelector('.model-settings');
      area.style.cssText = 'height:600px;overflow:auto;padding:0 10px';
      for (const position of ['beforebegin','afterend']) {
        document.querySelector('.provider-account').insertAdjacentHTML(position, '<div style="height:370px"></div>');
      }
      window.visibleAboveBar = selector => {
        const rect = document.querySelector(selector).getBoundingClientRect();
        return rect.top >= area.getBoundingClientRect().top && rect.bottom <= area.getBoundingClientRect().bottom - 56;
      };
      ${start}`);
    await wait(`${polls}>=3`);
    assert.deepEqual(await evaluate("Object.keys(login.opens[0]?.[2]??{}).sort()"), [
      "digest",
      "eventIndex",
      "flowId",
      "kind",
      "linkIndex",
      "provider",
      "type",
    ]);
    assert.equal(await evaluate("JSON.stringify(login.opens).includes('example-state')"), false);
    assert.equal(await evaluate("login.opens.length"), 1);
    assert.equal(await evaluate("document.querySelectorAll('a[href]').length"), 0);
    assert.equal(await evaluate("document.body.innerText.includes('Complete ')"), false);
    assert.equal(await evaluate("document.documentElement.scrollWidth<=innerWidth"), true);
    assert.equal(await evaluate("!!document.querySelector('details:not([open])')"), true);
    assert.equal(await evaluate("login.copies.length"), 0);
    assert.equal(
      await evaluate("visibleAboveBar('summary')"),
      true,
      "recovery visible after handoff",
    );
    await evaluate(click("重新打开"));
    await wait("login.opens.length===2");
    await evaluate(click("复制登录链接"));
    await wait("login.copies[0]===login.event.url");
    assert.equal(await evaluate("login.calls.filter(c=>c.op==='auth.start').length"), 1);
    await evaluate("document.querySelector('summary').click()");
    await wait("visibleAboveBar('.callback-form button')");
    // At the bottom of an expanded prompt the account header may have scrolled out.
    await evaluate(`document.querySelector('.model-settings').style.height='380px';
      document.querySelector('.provider-account').scrollIntoView({block:'end'})`);
    assert.equal(await evaluate("visibleAboveBar('.provider-account h3')"), false);
    await evaluate("login.flow.phase='complete'");
    await wait("login.refreshed===1");
    assert.equal(await evaluate(shown("登录完成")), true);
    assert.equal(
      await evaluate("visibleAboveBar('.provider-account')"),
      true,
      "account and result stay together when the form collapses",
    );
    assert.equal(await evaluate("!!document.querySelector('details')"), false);
    assert.equal(await evaluate("login.calls.some(c=>c.op==='auth.answer')"), false);
  }, options);
});

test("browser launch and clipboard refusal leave a usable, private manual callback", async () => {
  await withShellModelBrowser(async ({ evaluate, wait }) => {
    await evaluate(`login.fail=login.denyCopy=true;${start}`);
    await wait(shown("未能打开"));
    await evaluate(click("复制登录链接"));
    await wait("document.querySelector('input[readonly]')?.value===login.event.url");
    await evaluate("document.querySelector('summary').click()");
    await evaluate(
      `document.querySelector('input[type=password]').value=login.event.url;${click("提交回调地址")}`,
    );
    await wait(shown("请粘贴这次授权"));
    for (const suffix of [
      "code=example&state=earlier&client_id=test",
      "state=example-state",
      "code=x&state=example-state",
    ]) {
      await evaluate(
        `document.querySelector('input[type=password]').value=login.prompt.placeholder+'?${suffix}';${click("提交回调地址")}`,
      );
      await wait("!!document.querySelector('.provider-callback [role=alert]')");
      if (suffix.includes("earlier")) assert.equal(await evaluate(shown("另一次登录")), true);
      assert.equal(await evaluate("login.calls.some(c=>c.op==='auth.answer')"), false);
    }
    const value =
      "http://127.0.0.1:1455/auth/callback?code=example&state=example-state&client_id=test";
    await evaluate(
      `document.querySelector('input[type=password]').value='${value}';${click("提交回调地址")}`,
    );
    await wait("login.refreshed===1");
    const answers = await evaluate("login.calls.filter(c=>c.op==='auth.answer')");
    assert.deepEqual(answers, [
      { op: "auth.answer", id: await evaluate("login.flow.id"), promptId: "prompt", value },
    ]);
  }, options);
});

test("stale notices can be rechecked without replaying login, and a changed destination stays manual", async () => {
  await withShellModelBrowser(async ({ evaluate, wait }) => {
    await evaluate(`login.stale=true;${start}`);
    await wait(shown("未能核对当前登录地址"));
    assert.equal(await evaluate(shown("复制登录链接")), false);
    await evaluate(`login.stale=false;${click("重新核对并打开")}`);
    await wait(shown("重新打开"));
    await evaluate('login.event.url=login.event.url.replace("127.0.0.1","other.invalid")');
    await wait(shown("打开登录页面"));
    assert.equal(await evaluate("login.opens.length"), 2);
    await evaluate(click("取消登录"));
    await wait(shown("已取消"));
    await evaluate(start);
    await wait(shown("打开登录页面"));
    assert.equal(await evaluate("login.opens.length"), 2);
  }, options);
});

test("stopping a waiting login preserves the host's actual result, including a late completion", async () => {
  await withShellModelBrowser(async ({ evaluate, wait }) => {
    for (const [phase, expected] of [
      ["unconfirmed", "已停止等待"],
      ["complete", "登录完成"],
    ]) {
      await evaluate(`login.afterCancel='${phase}';${start}`);
      await wait(shown("重新打开"));
      await evaluate(click("取消登录"));
      await wait(shown("使用 ChatGPT 登录"));
      assert.equal(await evaluate(shown(expected)), true);
      assert.equal(await evaluate(shown("已取消")), false);
      assert.equal(await evaluate("login.refreshed"), phase === "complete" ? 1 : 0);
    }
    await evaluate(start);
    await wait(shown("重新打开"));
    await evaluate("login.flow.phase='unconfirmed'");
    await wait(shown("登录结果未确认"));
    assert.equal(await evaluate(shown("已停止等待")), false);
    assert.equal(await evaluate("login.opens.length"), 3);
  }, options);
});

test("the first browser challenge after an explicit method choice still hands off exactly once", async () => {
  await withShellModelBrowser(async ({ evaluate, wait }) => {
    await evaluate("login.choose=true;" + start);
    await wait(shown("提交到这次登录"));
    assert.equal(await evaluate("login.opens.length"), 0);
    await evaluate(click("提交到这次登录"));
    await wait(polls + ">=3");
    assert.equal(await evaluate("login.opens.length"), 1);
    assert.equal(await evaluate("login.calls.filter(c=>c.op==='auth.answer')[0].value"), "browser");
  }, options);
});

test("a submitted callback stays retired while the host processes the answer", async () => {
  await withShellModelBrowser(async ({ evaluate, wait }) => {
    await evaluate(start);
    await wait(shown("重新打开"));
    await evaluate("login.processing=true;document.querySelector('summary').click()");
    await evaluate(
      "document.querySelector('input[type=password]').value=login.prompt.placeholder+'?code=demo&state=example-state&client_id=test';" +
        click("提交回调地址"),
    );
    await wait(polls + ">=3");
    assert.equal(
      await evaluate("!!document.querySelector('.provider-login-link,.provider-callback')"),
      false,
    );
    assert.ok(await evaluate(shown("已提交一次")));
    await evaluate("login.flow.phase='complete'");
    await wait("login.refreshed===1");
  }, options);
});

test("Codex browser authorization also hands off once and still accepts a raw code", async () => {
  await withShellModelBrowser(async ({ evaluate, wait }) => {
    await evaluate(`login.render(true,'openai-codex');
      login.prompt.message='Complete login in your browser, or paste the authorization code / redirect URL here:';
      login.event.instructions='A browser window should open. Complete login to finish.';
      login.prompt.placeholder='http://localhost:1455/auth/callback';
      login.event.url='https://auth.openai.com/oauth/authorize?state=example-state&redirect_uri='+encodeURIComponent(login.prompt.placeholder)`);
    await wait(shown("使用 ChatGPT Plus / Pro 登录"));
    await evaluate(click("使用 ChatGPT Plus / Pro 登录"));
    await wait(shown("重新打开"));
    assert.equal(await evaluate("login.opens.length"), 1);
    assert.equal(await evaluate("document.body.innerText.includes('browser')"), false);
    await evaluate("document.querySelector('summary').click()");
    await evaluate(
      `document.querySelector('input[type=password]').value='example-code';${click("提交授权信息")}`,
    );
    await wait("login.refreshed===1");
    assert.equal(await evaluate("login.calls.find(c=>c.op==='auth.answer').value"), "example-code");
  }, options);
});

test("other destinations require a click; browser links and device codes keep their own semantics", async () => {
  await withShellModelBrowser(async ({ evaluate, wait }) => {
    await evaluate(`login.event.url='https://auth.openai.com.example.org/authorize';${start}`);
    await wait(shown("打开登录页面"));
    assert.equal(await evaluate("login.opens.length"), 0);
    await evaluate(click("打开登录页面"));
    await wait("login.opens.length===1");
    await evaluate(click("取消登录"));
    await wait(shown("已取消"));
    await evaluate(`login.event.url='https://@example.invalid';${start}`);
    await wait(shown("登录地址"));
    assert.equal(await evaluate(shown("复制登录链接")), false);
    assert.equal(await evaluate("login.opens.length"), 1);
    await evaluate(click("取消登录"));
    await wait(shown("已取消"));
    await evaluate(
      "login.event={type:'device_code',verificationUri:'https://example.org/device',userCode:'123-456'};login.prompt=undefined;login.render(false)",
    );
    await wait(`!${shown("已取消")}`);
    await evaluate(start);
    await wait(shown("123-456"));
    assert.deepEqual(
      await evaluate(
        "((a)=>[a.href,a.target,a.rel,a.referrerPolicy])(document.querySelector('a'))",
      ),
      ["https://example.org/device", "_blank", "noopener noreferrer", "no-referrer"],
    );
    assert.equal(await evaluate("login.opens.length"), 1);
  }, options);
});
test("an unknown configuration write suppresses the handoff, but still allows checking and cancelling", async () => {
  await withShellModelBrowser(async ({ evaluate, wait }) => {
    await evaluate("login.hold('state');" + start);
    await wait(polls + ">=1");
    await evaluate("login.render(true,'openai',true)");
    await wait(shown("请先核对连接配置"));
    await evaluate("login.resume()");
    await wait(polls + ">=2");
    assert.equal(await evaluate("login.opens.length"), 0);
    assert.equal(
      await evaluate("!!document.querySelector('.provider-login-link, a[href]')"),
      false,
    );
    await evaluate("login.render()");
    await wait(shown("打开登录页面"));
    assert.equal(await evaluate("login.opens.length"), 0, "unlock does not arm a handoff");
    await evaluate(click("取消登录"));
    await wait(shown("已取消"));
    await evaluate("login.unmount()");
    assert.deepEqual(await evaluate("login.calls.filter(c=>c.op==='auth.cancel').length"), 1);
  }, options);
});

test("cancel receipt loss and late state cannot resurrect links, submit or repeat cancellation", async () => {
  await withShellModelBrowser(async ({ evaluate, wait }) => {
    await evaluate(start);
    await wait(shown("重新打开"));
    await evaluate("login.hold('state');login.cancelLost=true");
    const count = await evaluate(polls);
    await wait(polls + ">" + count);
    await evaluate(click("取消登录"));
    await wait(shown("核对这次登录"));
    await evaluate("login.resume()");
    assert.equal(
      await evaluate("!!document.querySelector('.provider-login-link, .provider-callback')"),
      false,
    );
    await evaluate("login.flow.phase='complete';" + click("核对这次登录"));
    await wait(shown("登录完成"));
    await evaluate("login.unmount()");
    assert.deepEqual(await evaluate("login.calls.filter(c=>c.op==='auth.cancel').length"), 1);
  }, options);
});

test("an unexpected preparation cannot replay an already running login", async () => {
  await withShellModelBrowser(async ({ evaluate, wait }) => {
    await evaluate("login.preparePhase='running';" + start);
    await wait("login.calls.length>1 || document.body.innerText.includes('操作结果未确认')");
    assert.deepEqual(await evaluate("login.calls.map(c=>c.op)"), ["auth.prepare"]);
  }, options);
});

test("the host's cancellation receipt is readable even when provider inventory fails", async () => {
  await withShellModelBrowser(async ({ evaluate, wait }) => {
    await evaluate(start);
    await wait(shown("重新打开"));
    await evaluate("login.afterCancel='unconfirmed';" + click("取消登录"));
    await wait(shown("已停止等待"));
    await evaluate("login.render(true,'openai',false,false)");
    await wait("!document.querySelector('.provider-account button')");
    assert.ok(await evaluate(shown("已停止等待")));
    assert.ok(await evaluate(shown("账户状态待核对")));
  }, options);
});

test("a new authorization destination retires the previous callback field", async () => {
  await withShellModelBrowser(async ({ evaluate, wait }) => {
    await evaluate(start);
    await wait(shown("重新打开"));
    await evaluate("document.querySelector('summary').click()");
    await evaluate(`document.querySelector('input[type=password]').value='previous';
   login.flow.events.push({...login.event,url:login.event.url.replace("example-state","new-state")})`);
    await wait(shown("打开登录页面"));
    assert.equal(await evaluate("document.querySelector('input[type=password]').value"), "");
    assert.equal(await evaluate("login.opens.length"), 1);
  }, options);
});

test("a terminal cancellation receipt survives later state unavailability", async () => {
  await withShellModelBrowser(async ({ evaluate, wait }) => {
    await evaluate(start);
    await wait(shown("重新打开"));
    await evaluate("login.failState=true; login.afterCancel='complete';" + click("取消登录"));
    await wait(shown("登录完成"));
    assert.equal(await evaluate("login.refreshed"), 1);
    assert.equal(await evaluate("login.calls.filter(c=>c.op==='auth.cancel').length"), 1);
  }, options);
});

test("a lock appearing during prepare invalidates that handoff even after later unlock", async () => {
  await withShellModelBrowser(async ({ evaluate, wait }) => {
    await evaluate("login.hold('prepare');" + start);
    await wait("login.calls.length===1");
    await evaluate("login.render(true,'openai',true)");
    await wait(shown("请先核对连接配置"));
    await evaluate("login.render()");
    await wait("!" + shown("请先核对连接配置"));
    await evaluate("login.resume()");
    await wait("login.calls.length>=2");
    assert.deepEqual(await evaluate("login.calls.map(c=>c.op)"), ["auth.prepare", "auth.cancel"]);
  }, options);
});

test("older native shells never fall through to an embedded page and stale links are disarmed", async () => {
  await withShellModelBrowser(async ({ evaluate, wait }) => {
    await evaluate("window.__TAURI_INTERNALS__={}; login.render('old')");
    await wait(shown("使用 ChatGPT 登录"));
    await evaluate(start);
    await wait(shown("当前客户端不支持交接"));
    assert.equal(await evaluate("!!document.querySelector('a[href]')"), false);
    await evaluate(click("复制登录链接"));
    await wait("login.copies.length===1");
    await evaluate("login.unmount()");
    await wait("login.calls.some(c=>c.op==='auth.cancel')");
    assert.equal(await evaluate("login.opens.length"), 0);
  }, options);
});

test("an interrupted state read only permits status or cancellation, never a second start", async () => {
  await withShellModelBrowser(async ({ evaluate, wait }) => {
    await evaluate("login.failState=true;" + start);
    await wait(shown("未能核对这次登录"));
    assert.equal(
      await evaluate("!!document.querySelector('.provider-login-link, a[href]')"),
      false,
    );
    await evaluate("login.failState=false;" + click("核对这次登录"));
    await wait(shown("打开登录页面"));
    assert.equal(await evaluate("login.opens.length"), 0);
    await evaluate(click("打开登录页面"));
    await wait("login.opens.length===1");
    assert.equal(await evaluate("login.calls.filter(c=>c.op==='auth.start').length"), 1);
  }, options);
});

test("unmount during prepare retires only the returned preparation without starting it", async () => {
  await withShellModelBrowser(async ({ evaluate, wait }) => {
    await evaluate("login.hold('prepare');" + start);
    await wait("login.calls.length===1");
    await evaluate("login.unmount()");
    await wait("!document.querySelector('.provider-account')");
    await evaluate("login.resume()");
    await wait("login.calls.length===2");
    assert.deepEqual(await evaluate("login.calls.map(c=>c.op)"), ["auth.prepare", "auth.cancel"]);
  }, options);
});

test("bad flow identity and a revoked login cannot open, copy or submit a stale notice", async () => {
  await withShellModelBrowser(async ({ evaluate, wait }) => {
    await evaluate("login.wrong=true;" + start);
    await wait(shown("核对这次登录"));
    assert.equal(
      await evaluate("!!document.querySelector('.provider-login-link, .provider-callback')"),
      false,
    );
    await evaluate("login.wrong=false;" + click("核对这次登录"));
    await wait(shown("打开登录页面"));
    assert.equal(await evaluate("login.opens.length"), 0);
    await evaluate("login.abort()");
    await wait("!document.querySelector('.provider-login-link, .provider-callback, a[href]')");
    assert.equal(await evaluate("login.copies.length"), 0);
  }, options);
});

test("duplicate callback parameters and a lost answer cannot replay the prompt", async () => {
  await withShellModelBrowser(async ({ evaluate, wait }) => {
    await evaluate(start);
    await wait(shown("重新打开"));
    await evaluate("document.querySelector('summary').click()");
    const fill = (params) =>
      "document.querySelector('input[type=password]').value=login.prompt.placeholder+'?code=fixture&state=example-state&client_id=test" +
      params +
      "';" +
      click("提交回调地址");
    for (const extra of ["&state=second", "&code=double", "&error=denied", "#ignored"]) {
      await evaluate(fill(extra));
      assert.equal(await evaluate("login.calls.some(c=>c.op==='auth.answer')"), false);
    }
    await evaluate("login.answerLost=true;" + fill(""));
    await wait(shown("核对这次登录"));
    await evaluate(click("核对这次登录"));
    await wait(polls + ">=3");
    assert.equal(
      await evaluate("!!document.querySelector('.callback-form button:enabled')"),
      false,
    );
    assert.equal(await evaluate("login.calls.filter(c=>c.op==='auth.answer').length"), 1);
    await evaluate(click("取消登录"));
    await wait(shown("已取消"));
  }, options);
});
