import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { measurePortraits } from "./mobile-matrix.mjs";

const folder = fileURLToPath(
  new URL("../../../docs/.temp/mobile-" + Date.now() + "/", import.meta.url),
);
console.log("Chromium touch emulation", folder);
const fixture = (file, ready) => ({ entry: "scripts/fixtures/" + file + ".jsx", ready });
const scenes = [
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
