import assert from "node:assert/strict";
import { test } from "node:test";
import { withShellModelBrowser } from "./shell-model-browser.mjs";

const editor = (run) =>
  withShellModelBrowser(
    async ({ cdp, evaluate, wait }) => {
      async function resize(width, height) {
        await cdp("Emulation.setDeviceMetricsOverride", {
          width,
          height,
          deviceScaleFactor: 1,
          mobile: false,
        });
        await wait(
          "document.querySelector('.profile-page').dataset.narrow === '" + (width <= 820) + "'",
        );
      }
      const click = async (name) => {
        const item = `[...document.querySelectorAll('button')].find(b=>!b.disabled&&b.offsetHeight&&(b.innerText.trim()===${JSON.stringify(name)}||b.ariaLabel===${JSON.stringify(name)}))`;
        await wait("!!" + item);
        await evaluate(item + ".click()");
      };
      await run({ cdp, evaluate, wait, resize, click });
    },
    {
      entry: "scripts/fixtures/profile.jsx",
      ready: "!!document.querySelector('.profile-main-editor .profile-fields')",
    },
  );

test("Profile reuses the model grid without personal actions; reviewing a Fork and checking a lost response never replays the save", async () => {
  await editor(async ({ evaluate, wait, resize, click }) => {
    await resize(1240, 800);
    assert.equal(
      await evaluate("document.querySelector('.profile-heading h1').innerText.trim()"),
      "对话配置",
    );
    assert.equal(
      await evaluate(`(()=>{
   const [model,thinking]=document.querySelectorAll('.profile-field');
   return model.offsetTop===thinking.offsetTop&&model.getBoundingClientRect().right<=thinking.getBoundingClientRect().left;
  })()`),
      true,
    );
    await click("选择模型");
    await wait("!!document.querySelector('.model-picker [data-model]')");
    assert.equal(await evaluate("!!document.querySelector('.picker-pin')"), false);
    await evaluate("document.querySelector('.picker-identity button').click()");
    await wait("document.querySelector('.profile-choose-model input').value==='local/large'");
    await evaluate("document.querySelector('.profile-field [role=combobox]').click()");
    await wait("!!document.querySelector('[role=option]')");
    await wait("document.querySelectorAll('[role=option]').length===3");
    assert.deepEqual(
      await evaluate("[...document.querySelectorAll('[role=option]')].map(x=>x.innerText.trim())"),
      ["主机默认", "low", "high"],
    );
    await evaluate("document.querySelectorAll('[role=option]')[1].click()");
    await click("独立 Fork");
    await click("3 项待保存");
    await wait("!!document.querySelector('dialog[open] .profile-truth')");
    assert.match(
      await evaluate("document.querySelector('dialog[open]').innerText"),
      /独立 Fork[\s\S]*local\/large[\s\S]*low/,
    );
    await click("返回编辑");
    assert.deepEqual(
      await evaluate(
        "probe.calls.filter(c=>c.op.endsWith('.write')||c.op.startsWith('model-defaults.'))",
      ),
      [],
    );
    await click("保存 Profile");
    await wait("probe.calls.some(c=>c.op==='conversation-profile.lookup')");
    await evaluate("probe.confirmed=true; dispatchEvent(new Event('online'))");
    await wait("!document.querySelector('.profile-dock')");
    const writes = await evaluate("probe.calls.filter(c=>c.op.endsWith('.write'))");
    assert.deepEqual(
      writes.map((c) => c.op),
      ["conversation-profile.write"],
    );
    assert.equal(writes[0].change.profile.desired.model, "local/large");
    assert.equal(writes[0].change.profile.mode, "fork");
    await click("返回对话");
    await wait("!!probe.returned");
    assert.equal(await evaluate("probe.returned.id"), JSON.stringify(["session-a", "one"]));
  });
});

test("short Profile: cancel keeps the created directory; a lost create can only be checked by listing", async () => {
  await editor(async ({ evaluate, wait, cdp, resize, click }) => {
    await resize(320, 450);
    await click("独立 Fork");
    await wait("!!document.querySelector('.profile-dock')");
    const bounded = `(()=>{const page=document.querySelector('.profile-page'), dock=document.querySelector('.profile-dock');
    return page.scrollWidth<=page.clientWidth && document.querySelector('.profile-scroll').clientHeight>=100 && dock.getBoundingClientRect().bottom<=innerHeight && [...dock.querySelectorAll('button')].every(b=>b.offsetHeight>=44);
  })()`;
    assert.equal(await evaluate(bounded), true);
    await click("撤销");
    const create = async (name) => {
      await click("新建文件夹");
      await wait("document.activeElement?.closest('.directory-create-form')!==null");
      await cdp("Input.insertText", { text: name });
      await click("创建并进入");
    };
    await click("选择目录");
    await wait(
      "!!document.querySelector('.directory-row') && !document.querySelector('dialog[open]').getAnimations().length",
    );
    assert.equal(
      await evaluate(`(() => {
        const row=document.querySelector('.directory-row'), r=row.getBoundingClientRect();
        return r.height>=44 && [r.top+1,r.top+r.height/2,r.bottom-1].every(y=>row.contains(document.elementFromPoint(r.left+r.width/2,y)));
      })()`),
      true,
      "the first directory must be reachable above the pinned confirmation bar",
    );
    await create("notes");
    await wait("document.querySelector('.directory-address input').value==='/app/notes'");
    await click("取消");
    await wait("!document.querySelector('dialog[open]')");
    assert.equal(await evaluate("document.querySelector('.directory-field input').value"), "/app");
    await click("选择目录");
    await wait("document.querySelector('.directory-list')?.innerText.includes('notes')");
    await evaluate("probe.loseCreate=true");
    await create("archive");
    await click("刷新目录核对");
    await wait("document.querySelector('.directory-list')?.innerText.includes('archive')");
    await evaluate(
      "[...document.querySelectorAll('.directory-list button')].find(x=>x.innerText.includes('archive')).click()",
    );
    await wait("document.querySelector('.directory-address input').value==='/app/archive'");
    await click("选择此目录");
    await wait("document.querySelector('.directory-field input').value==='/app/archive'");
    assert.equal(await evaluate("probe.calls.filter(c=>c.op==='directory.create').length"), 2);
    assert.equal(await evaluate("probe.calls.some(c=>c.op.endsWith('.write'))"), false);
  });
});
