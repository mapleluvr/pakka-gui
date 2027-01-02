import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { measurePortraits } from "./mobile-matrix.mjs";

const folder =
  process.env.PAKKA_GUI_TEST_ARTIFACTS ||
  fileURLToPath(new URL("../../../docs/.temp/mobile-" + Date.now() + "/", import.meta.url));
console.log("Chromium touch emulation", folder);
const fixture = (file, ready) => ({ entry: "scripts/fixtures/" + file + ".jsx", ready });
const scenes = [
  {
    name: "reconcile",
    options: fixture("input-history", '!!document.querySelector("[aria-label=我的输入]")'),
    async run({ cdp, evaluate, wait, tap, capture }) {
      const draft = '[aria-label="消息或命令"]';
      const inputs = '[aria-label="我的输入"]';
      const inspect = ".input-receipt .inspect-work";
      const result = ".work-inspection";
      const text = "接着核对，不要重复发出";
      const workReads = "workProbe.calls.filter(c=>c.op==='primary-work.read')";
      await tap(draft);
      await cdp("Input.insertText", { text });
      await tap(inputs);
      await wait("document.querySelectorAll('.input-receipt').length===2");
      await evaluate("workProbe.mode='offline'");
      await tap(".input-receipt:nth-child(2) .inspect-work");
      await wait("document.querySelector('.work-inspection')?.innerText.includes('连接')");
      await capture("unconfirmed");
      await evaluate("workProbe.mode='ready'");
      await tap('[aria-label="重新核对工作"]');
      await wait("document.querySelector('.work-inspection')?.innerText.includes('未决')");
      await capture("unresolved");
      const requests = await evaluate(workReads);
      assert.equal(requests.length, 2);
      assert.equal(requests[0].receiptId, "receipt-1");
      assert.deepEqual(requests[1], requests[0]);
      await tap(".work-back");
      await wait("!!document.activeElement?.matches('.input-receipt .inspect-work')");
      assert.equal(await evaluate("document.querySelectorAll('" + inspect + "').length"), 2);
      await tap('[aria-label="关闭我的输入"]');
      await wait("!document.querySelector('" + result + "')");
      assert.equal(await evaluate("document.querySelector('" + draft + "').value"), text);
      await tap(inputs);
      await wait("!!document.querySelector('.input-receipt .inspect-work')");
      await capture("return");
      assert.equal(await evaluate(workReads + ".length"), 2);
    },
  },
  {
    name: "reply",
    options: fixture("reading", '!!document.querySelector(".composer-draft textarea")'),
    async run({ cdp, evaluate, wait, tap, capture }) {
      const rect = (selector) =>
        evaluate(
          "document.querySelector(" +
            JSON.stringify(selector) +
            ").getBoundingClientRect().toJSON()",
        );
      const mic = await rect(".dictation button");
      assert.ok(mic.width >= 44 && mic.height >= 44);
      assert.ok((await rect(".dictation svg")).width >= 22);
      await tap(".composer-draft textarea");
      await cdp("Input.insertText", { text: "解释这个积分" });
      await tap(".floating-composer button[type=submit]");
      await wait("demo.writes===1");
      await evaluate("demo.show([['user','解释这个积分']], '面积 $x^2$')");
      await wait("!!document.querySelector('[data-streaming] math')");
      await capture("live");
      const formula = "$$\n" + Array(20).fill("x_i").join("+") + "\n$$";
      await evaluate("demo.show([['user','解释这个积分']], " + JSON.stringify(formula) + ")");
      await wait("!!document.querySelector('.math-block math')");
      assert.ok(
        await evaluate(
          "document.querySelector('.math-block').scrollWidth>innerWidth&&document.querySelector('.conversation-reading').scrollWidth<=innerWidth",
        ),
      );
      await capture("wide");
      const follow = ".transcript-tail-controls button";
      const label = (s) =>
        wait("document.querySelector('" + follow + "')?.innerText.trim()===" + JSON.stringify(s));
      // Pausing while still at the tail offers following again, not a jump.
      await label("暂停跟随");
      await tap(follow);
      await label("跟随新回复");
      await tap(follow);
      await label("暂停跟随");
      assert.equal(await evaluate("demo.writes"), 1);
    },
  },
  {
    name: "workspace",
    options: fixture("reading", '!!document.querySelector(".composer-draft textarea")'),
    async run({ evaluate, wait, tap, capture }) {
      await evaluate("demo.create()");
      const toggle = ".workspace-directory-advanced > button[aria-expanded]";
      await tap(toggle);
      await wait(
        "document.querySelector('.workspace-directory-advanced > button').ariaExpanded==='true'",
      );
      await capture("expanded");
      await tap(".directory-browse");
      await wait("!!document.querySelector('.directory-row')");
      await capture("directory");
      await tap(".directory-row");
      await wait("document.querySelector('.directory-address input').value.endsWith('笔记')");
      await tap(".directory-picker-actions button:last-child", { scroll: false });
      await wait("document.querySelector('.directory-field input').value.endsWith('笔记')");
      await tap(toggle);
      await tap(toggle);
      assert.ok(
        await evaluate("document.querySelector('.directory-field input').value.endsWith('笔记')"),
      );
      await capture("draft");
      assert.equal(await evaluate("demo.writes"), 0);
    },
  },
  {
    name: "parameters",
    async run({ evaluate, wait, tap, cdp, capture }) {
      await evaluate("shellProbe.setMobile(true)");
      await wait('!!document.querySelector(".provider-overview")');
      await tap(".provider-navigation button");
      await tap(".mc-provider-tabs [role=tab]:last-child");
      await tap('button[aria-label="提供商兼容性"]');
      const state = '.mc-field-row[data-field-id*="supportsStore"] .mc-field-value';
      await wait(`document.querySelector('${state}')?.innerText.trim() === '未设置'`);
      await evaluate(`document.querySelector('${state}').scrollIntoView({block:"center"})`);
      await capture("fields");
      await wait(
        'Array.from(document.fonts).some(f => f.family.includes("Maple Mono CN") && f.status==="loaded")',
      );
      await tap('button[aria-label="原生参数"]', { scroll: true });
      await tap(".native-toolbar button");
      await tap("dialog.native-sheet [data-native-input]");
      await cdp("Input.insertText", { text: "logHint" });
      await tap("dialog.native-sheet .flow > button:last-of-type");
      await wait('!!document.querySelector(".native-value-type")');
      await tap(".native-value-type [role=combobox]");
      await wait('document.querySelectorAll(".native-value-type [role=option]").length===5');
      await capture("types");
      await tap(".native-value-type [role=option]:nth-child(2)");
      await wait('!!document.querySelector(".native-sheet input[aria-label=本层值]")');
      await tap(".native-close");
      await tap(".mc-diff-drawer button[aria-expanded]");
      await capture("review");
      await tap(".mc-diff-drawer li button");
      await wait('!document.querySelector(".mc-diff-drawer")');
    },
  },
  {
    name: "delivery",
    options: fixture("overlay", "!!document.querySelector('.reading-width')"),
    async run({ evaluate, tap, wait, capture }) {
      await evaluate(`(()=>{
        const fleet=window.fixtureFleet;
        const connect=nodeId=>{
          fleet.activeNodeId=nodeId;
          fleet.activeConnection={
            nodeId, signal:new AbortController().signal,
            workbench:{request:async()=>({kind:"list",navigation:[{
              name:"周报", ref:{sessionId:nodeId,conversationId:"weekly"},
            }]})},
          };
        };
        fleet.nodes.push({...fleet.nodes[0],nodeId:"remote",alias:"远端主机"});
        connect("isolated");
        fleet.selectNode=async id=>{connect(id);return true};
      })()`);
      await tap(".workspace > button:nth-child(4)");
      await wait('!!document.querySelector(".fleet-node-title")');
      await capture("roster");
      await tap('dialog [aria-label="关闭窗口"]');
      await tap(".workspace > button:nth-child(3)");
      await wait('document.querySelector(".fleet-triage-card")?.innerText.includes("isolated")');
      await tap(".fleet-triage-card [role=combobox]");
      await tap("[role=option]:nth-child(2)");
      await wait('document.querySelector(".fleet-triage-card").innerText.includes("remote")');
      await capture("remote");
      await tap(".fleet-conversation [role=combobox]");
      await wait('!!document.querySelector("[role=option]")');
      await capture("target");
    },
  },
  {
    name: "expiry",
    options: fixture("invitation", "!!document.querySelector('form [role=combobox]')"),
    async run({ tap, wait, capture, evaluate }) {
      await tap("form [role=combobox]");
      await tap("[role=option]:nth-child(2)");
      await wait('document.querySelector("form").innerText.includes("1 天")');
      await capture("expiry");
      await tap("button[type=submit]");
      await wait('!!document.querySelector(".saved-banner button")');
      await capture("pending");
      await tap(".saved-banner button");
      await wait('!!document.querySelector("[aria-label=已确认邀请]")');
      assert.deepEqual(await evaluate("inviteCalls.map(c=>c.op)"), [
        "invite",
        "people.invite.lookup",
      ]);
    },
  },
  {
    name: "field",
    async run({ evaluate, wait, tap, swipeUp, capture, cdp }) {
      await evaluate("shellProbe.setMobile(true)");
      await wait("!!document.querySelector('.provider-overview')");
      await wait("document.querySelector('.mc-meta').innerText.includes('自定义 1')");
      await tap(".provider-navigation button");
      await tap('[aria-label="model-one"]');
      await tap(".mc-search-trigger");
      await wait("document.activeElement.matches('.mc-field-jump input')");
      await capture("open");
      await swipeUp(".mc-jump-results");
      await tap(".mc-field-jump input");
      await cdp("Input.insertText", { text: "seed" });
      await wait(
        "!!document.querySelector('.mc-jump-results [aria-selected=true]')?.innerText.includes('seed')",
      );
      await capture("query");
      await tap(".mc-jump-results [aria-selected=true]");
      await wait("!document.querySelector('dialog[open]')");
    },
  },
  {
    name: "reading",
    options: fixture("overlay", "!!document.querySelector('.reading-width')"),
    async run({ tap, capture, wait }) {
      await tap(".reading-width summary");
      await wait("document.querySelector('.reading-width fieldset').disabled");
      await capture("desktop-setting");
      await tap(".workspace > button:first-child");
      await wait("!!document.querySelector('dialog[open]')");
      await capture("inbox");
      await tap("dialog footer button", { scroll: false });
      await wait("!document.querySelector('dialog[open]')");
      await tap(".workspace > button:nth-child(2)");
      await tap("dialog[open] details summary");
      await wait("!!document.querySelector('dialog[open] details[open]')");
      await capture("modules");
      await tap("dialog footer button", { scroll: false });
      await wait("!document.querySelector('dialog[open]')");
    },
  },
  {
    name: "composer",
    options: fixture("conversation-picker", "window.picker?.reads.length===1"),
    async run({ evaluate, wait, tap, capture }) {
      await evaluate("picker.compose('')");
      await wait(
        "document.querySelector('.composer-model-control')?.innerText.trim()==='选择模型'",
      );
      await capture("empty");
      await tap(".composer-model-control");
      await wait("picker.reads.length===2");
      await evaluate("picker.reply(1,[])");
      await wait("!!document.querySelector('.picker-empty')");
      await wait("document.activeElement.matches('.model-picker input')");
      await capture("picker");
      await tap(".picker-title .picker-icon");
      await wait("document.activeElement.matches('textarea')");
      assert.equal(await evaluate("document.activeElement.value"), "未发送的草稿");
    },
  },
  {
    name: "profile",
    options: fixture("profile", "!!document.querySelector('.profile-fields')"),
    async run({ evaluate, wait, tap, swipeUp, capture, stable }) {
      await wait("document.querySelector('.profile-page').dataset.narrow==='true'");
      await tap(".profile-compact-source [aria-pressed=false]");
      await wait("!!document.querySelector('.profile-dock')");
      await capture("fork");
      await tap(".profile-preview-trigger", { scroll: false });
      await wait("!!document.querySelector('dialog[open] .profile-truth')");
      await capture("changes");
      await tap("dialog[open] .profile-actions button", { scroll: false });
      await wait("!document.querySelector('dialog[open]')");
      await tap(".profile-choose-model button");
      await wait("!!document.querySelector('.picker-identity button')");
      assert.equal(await evaluate("!!document.querySelector('.picker-pin')"), false);
      await capture("models");
      await tap(".picker-identity button");
      await wait("document.querySelector('.profile-choose-model input').value==='local/large'");
      await tap(".profile-thinking [role=combobox]");
      await wait("document.querySelectorAll('[role=option]').length===3");
      await capture("thinking");
      await tap("[role=option]:nth-child(2)");
      await wait(
        "!document.querySelector('.profile-thinking [aria-expanded=true]') && document.querySelector('.profile-thinking').innerText.includes('low')",
      );
      await swipeUp(".profile-scroll");
      await evaluate("probe.folders.push('/app/src','/app/tests')");
      await tap(".directory-browse");
      await wait("!!document.querySelector('.directory-row')");
      await stable();
      const row = await evaluate(`(()=>{
      const b=document.querySelector('.directory-row'),r=b.getBoundingClientRect(),x=r.left+r.width/2;
      const hit=Array.from({length:Math.round(r.height)},(_,i)=>Math.round(r.top)+i)
        .filter(y=>b.contains(document.elementFromPoint(x,y))).length;
      return {height:r.height,hit,footer:document.querySelector('.directory-picker-footer').getBoundingClientRect().top};
    })()`);
      assert.ok(row.hit >= 44, JSON.stringify(row));
      await capture("folder", row);
      await tap(".directory-row", { scroll: false });
      await wait("document.querySelector('.directory-address input').value==='/app/docs'");
      await capture("entered");
      await tap(".directory-picker-footer button:last-child", { scroll: false });
      await wait("document.querySelector('.directory-field input').value==='/app/docs'");
      await capture("draft");
      await tap(".profile-dock > button:first-of-type", { scroll: false });
      await wait("!document.querySelector('.profile-dock')");
      assert.ok(await evaluate("!probe.calls.some(c=>c.op.endsWith('.write'))"));
    },
  },
];
assert.equal(
  new Set(scenes.map((scene) => scene.name)).size,
  scenes.length,
  "duplicate mobile scene",
);
const selected = process.argv.slice(2);
for (const name of selected)
  assert.ok(
    scenes.some((s) => s.name === name),
    "Unknown scene: " + name,
  );
const result = await measurePortraits(
  folder,
  selected.length ? scenes.filter((s) => selected.includes(s.name)) : scenes,
);
console.log(result.length, "original device-pixel PNGs");
