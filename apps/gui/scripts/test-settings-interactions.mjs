import assert from "node:assert/strict";
import { test } from "node:test";
import { withShellModelBrowser } from "./shell-model-browser.mjs";

const button = (name) =>
  `[...document.querySelectorAll("button")].find(b => b.getClientRects().length && (b.textContent.trim() === ${JSON.stringify(name)} || b.getAttribute("aria-label") === ${JSON.stringify(name)}))`;

async function editor(run) {
  await withShellModelBrowser(async ({ cdp, evaluate, wait }) => {
    const click = async (name) => {
      await wait(`${button(name)}?.matches(":enabled")`);
      await evaluate(button(name) + ".click()");
    };
    const write = async (selector, text) => {
      await evaluate(`document.querySelector('${selector}').select()`);
      await cdp("Input.insertText", { text });
    };
    await cdp("Emulation.setDeviceMetricsOverride", {
      width: 1440,
      height: 960,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await wait('!!document.querySelector(".provider-overview")');
    await click("提供商配置");
    await run({ click, write, evaluate, wait, cdp });
  });
}

test(
  "custom API filters, cancellation and a connection draft have distinct effects",
  { timeout: 45000 },
  async () => {
    await editor(async ({ click, write, evaluate, wait, cdp }) => {
      const usesMaple = (selector) =>
        evaluate(
          `getComputedStyle(document.querySelector('${selector}')).fontFamily.includes("Maple Mono CN")`,
        );
      assert.equal(await usesMaple(".mc-identity code"), false);
      await click("提供商兼容性");
      const store = "document.querySelector('.mc-field-row[data-field-id*=\"supportsStore\"]')";
      await wait("!!" + store);
      await evaluate("document.fonts.ready.then(()=>true)");
      assert.ok(
        await evaluate(
          'Array.from(document.fonts).some(f => f.family.includes("Maple Mono CN") && f.status==="loaded")',
        ),
      );
      assert.equal(
        await evaluate(store + '.querySelector(".mc-field-value").innerText.trim()'),
        "未设置",
      );
      assert.equal(await usesMaple('[aria-label="兼容性"] .mc-field-label code'), true);
      await evaluate(store + '.querySelectorAll(".mc-segments button")[1].click()');
      await wait(store + '.dataset.valueState==="draft"');
      assert.deepEqual(
        await evaluate(
          `[...${store}.querySelectorAll(".mc-inline-diff code")].map(e=>e.textContent)`,
        ),
        ["未设置", "true"],
      );
      await click("撤销 supportsStore");
      await wait(store + '.dataset.valueState==="unset"');
      await click("自定义 API ID");
      const input = "section:not([hidden]) .protocol-field input";
      await wait(`document.querySelector('${input}') === document.activeElement`);
      await write(input, "unlisted-api");
      await click("查看兼容项");
      await wait('document.body.innerText.includes("此协议暂无常用兼容项")');
      assert.equal(await evaluate('!!document.querySelector(".mc-save-dock")'), false);
      await click("常规连接");
      assert.equal(await evaluate('!!document.querySelector(".mc-save-dock")'), false);
      await click("自定义 API ID");
      await wait(`document.querySelector('${input}')?.value === "openai-completions"`);
      await write(input, "first");
      await cdp("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape" });
      await wait('document.activeElement.textContent.trim() === "自定义 API ID"');
      assert.equal(await evaluate('!!document.querySelector(".mc-save-dock")'), false);
      await click("自定义 API ID");
      await write(input, "  other-api  ");
      await click("应用到草稿");
      await wait('document.querySelector(".mc-inline-diff")?.innerText.includes("other-api")');
      assert.equal(
        await evaluate("window.shellProbe.documentValue.providers.custom.api"),
        "openai-completions",
      );
    });
  },
);

test(
  "a new provider needs its own ID before adding native parameters",
  { timeout: 30000 },
  async () => {
    await editor(async ({ click, wait, evaluate, write }) => {
      await click("新建提供商");
      await click("原生参数");
      await wait('!!document.querySelector(".native-toolbar button")?.getClientRects().length');
      assert.equal(
        await evaluate('document.querySelector(".native-toolbar button").disabled'),
        true,
      );
      await click("常规连接");
      await write(".mc-identity input", "demo");
      await click("原生参数");
      await click("添加参数");
      await wait('document.querySelector(".native-path")?.innerText.includes("demo")');
      await click("返回参数树");
      assert.equal(await evaluate("window.shellProbe.documentValue.providers.demo"), undefined);
    });
  },
);

test(
  "native editor centers on desktop, exposes type and restores focus on undo",
  { timeout: 45000 },
  async () => {
    await editor(async ({ click, write, evaluate, wait }) => {
      await click("原生参数");
      await click("添加参数");
      await wait('!!document.querySelector("dialog.native-sheet[open]")');
      assert.ok(
        await evaluate(`(()=>{
      const r=document.querySelector("dialog.native-sheet").getBoundingClientRect();
      return Math.abs(r.top+r.bottom-innerHeight)<2;
    })()`),
      );
      await write(".native-sheet input[data-native-input]", "logHint");
      await click("创建参数");
      await wait('!!document.querySelector(".native-sheet [aria-label=本层值]")');
      assert.equal(await evaluate('!!document.querySelector(".native-sheet details")'), false);
      await click("返回参数树");
      const toggle = 'document.querySelector(".mc-diff-drawer button[aria-expanded]")';
      await wait("!!" + toggle);
      assert.equal(
        await evaluate(
          'getComputedStyle(document.querySelector(".mc-diff-drawer")).borderTopWidth',
        ),
        "0px",
      );
      await evaluate(toggle + ".click()");
      await click("撤销 logHint");
      await wait(
        '!document.querySelector(".mc-diff-drawer") && document.activeElement.textContent.includes("添加参数") && document.activeElement.tagName === "BUTTON"',
      );
    });
  },
);

test(
  "device link exposes the expiry and reconciles the same request without creating again",
  { timeout: 30000 },
  async () => {
    await withShellModelBrowser(
      async ({ evaluate, wait }) => {
        const expiry = 'document.querySelector("form [role=combobox]")';
        assert.equal(await evaluate(expiry + ".getClientRects().length"), 1);
        await evaluate(expiry + ".click()");
        await wait('document.querySelectorAll("[role=option]").length === 3');
        await evaluate('document.querySelectorAll("[role=option]")[1].click()');
        await wait(expiry + '.innerText.includes("1 天")');
        await evaluate(button("创建设备连接链接") + ".click()");
        await wait(button("核对邀请原请求") + "?.disabled === false");
        assert.equal(
          await evaluate(button("创建设备连接链接") + '.getAttribute("aria-disabled")'),
          "true",
        );
        await evaluate(button("创建设备连接链接") + ".click()");
        await evaluate(button("核对邀请原请求") + ".click()");
        await wait('!!document.querySelector("[aria-label=已确认邀请]")');
        const calls = await evaluate("inviteCalls");
        assert.deepEqual(
          calls.map((c) => c.op),
          ["invite", "people.invite.lookup"],
        );
        assert.equal(calls[0].ttlMs, 86400000);
        const { op, ...original } = calls[0];
        assert.deepEqual(calls[1].original, original);
      },
      {
        entry: "scripts/fixtures/invitation.jsx",
        ready: "!!document.querySelector('form [role=combobox]')",
      },
    );
  },
);

test(
  "quick delivery clears a stale target, keeps the text and distinguishes failed and empty reads",
  { timeout: 45000 },
  async () => {
    await withShellModelBrowser(
      async ({ evaluate, wait, cdp }) => {
        await evaluate(`(()=>{
      const f = window.fixtureFleet;
      f.nodes.push({...f.nodes[0],nodeId:"b",alias:"异地主机"});
      window.loadTarget=(nodeId,request)=>{
        f.activeNodeId=nodeId;
        f.activeConnection={nodeId,signal:new AbortController().signal,workbench:{request}};
      };
      window.loadTarget("isolated",async()=>({kind:"list",navigation:[{name:"周报",ref:{sessionId:"s1",conversationId:"c1"}}]}));
      f.selectNode=async id=>{
        window.loadTarget(id,async()=>{throw Error("offline")});
        return true;
      };
    })()`);
        await evaluate(button("主机") + ".click()");
        await wait('!!document.querySelector(".fleet-node-title")');
        assert.match(
          await evaluate('document.querySelector(".fleet-node-title").innerText'),
          /当前主机/,
        );
        assert.ok(await evaluate("!!" + button("重新检测")));
        assert.ok(await evaluate("!!" + button("切换到此主机")));
        await evaluate('document.querySelector("dialog [aria-label=关闭窗口]").click()');
        await wait('!document.querySelector("dialog[open]")');
        await evaluate(button("投递") + ".click()");
        const target = 'document.querySelector(".fleet-triage-card")';
        await wait(target + '?.innerText.includes("周报")');
        assert.equal(await evaluate(target + '.querySelectorAll("select").length'), 0);
        await evaluate(target + '.querySelector("textarea").focus()');
        await cdp("Input.insertText", { text: "保留这段正文" });
        const deliver = button("填入目标对话草稿并打开");
        await wait(deliver + "?.disabled === false");
        await evaluate(target + '.querySelector("[aria-haspopup=listbox]").click()');
        await wait('!!document.querySelector("[role=option]")');
        await evaluate(
          '[...document.querySelectorAll("[role=option]")].find(o=>o.innerText.includes("异地主机")).click()',
        );
        await wait(target + '.innerText.includes("未能读取")');
        assert.equal(await evaluate(deliver + ".disabled"), true);
        assert.doesNotMatch(await evaluate(target + ".innerText"), /周报|没有可选对话/);
        await evaluate(
          'window.fixtureFleet.activeConnection.workbench.request=async()=>({kind:"list",navigation:[]})',
        );
        await evaluate(button("重新读取对话") + ".click()");
        await wait(target + '.innerText.includes("没有可选对话")');
        assert.equal(await evaluate(deliver + ".disabled"), true);
        assert.equal(await evaluate(target + '.querySelector("textarea").value'), "保留这段正文");
      },
      {
        entry: "scripts/fixtures/overlay.jsx",
        ready: "!!window.fixtureFleet && !!document.querySelector('.reading-width')",
      },
    );
  },
);
