import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";
import { withShellModelBrowser } from "./shell-model-browser.mjs";
const { outputFiles } = await build({
  stdin: {
    contents: `export * from './src/features/settings/modelConnectionsRedesign.ts'; export * from './src/features/settings/modelStatusStore.ts';`,
    resolveDir: import.meta.dirname + "/..",
  },
  bundle: true,
  format: "esm",
  write: false,
});
const api = await import(
  `data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString("base64")}`
);
const view = {
  version: "v1",
  protectedPaths: [],
  document: {
    providers: {
      custom: {
        api: "openai-completions",
        models: [{ id: "kept", name: "Original", cost: { input: 0 } }],
      },
    },
  },
};
test("the original cancellation receipt and refreshed credential source fit together on a short screen", async () => {
  await withShellModelBrowser(async ({ evaluate, wait, cdp }) => {
    await cdp("Emulation.setDeviceMetricsOverride", {
      width: 320,
      height: 450,
      deviceScaleFactor: 2,
      mobile: true,
    });
    await evaluate("shellProbe.setMobile(true);shellProbe.loginExample()");
    const press = async (label) => {
      const b =
        "[...document.querySelectorAll('button')].find(b=>b.innerText.trim()===" +
        JSON.stringify(label) +
        " && b.getClientRects().length && !b.disabled)";
      await wait("!!" + b);
      await evaluate(b + ".scrollIntoView({block:'center'});" + b + ".click()");
    };
    await wait("!!document.querySelector('.provider-overview .provider-account button')");
    await evaluate("document.querySelector('.provider-navigation [aria-label=openai]')?.click()");
    await press("使用 ChatGPT 登录");
    await press("继续登录");
    await wait("document.body.innerText.includes('重新打开')");
    await press("取消登录");
    await wait(
      "document.body.innerText.includes('已停止等待登录') && document.body.innerText.includes('凭据来源：OAuth 登录')",
    );
    const visible = await evaluate(`(async()=>{
    await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
    return [...document.querySelectorAll(".provider-account .directory-heading span,.provider-account [role=status]")].map(e=>{
      const r=e.getBoundingClientRect();
      return e.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
    });
  })()`);
    assert.deepEqual(visible, [true, true]);
    assert.deepEqual(await evaluate("shellProbe.authCalls.filter(c=>c!=='auth.state')"), [
      "auth.prepare",
      "auth.start",
      "simulated.open",
      "auth.cancel",
    ]);
  });
});

test("host search, local filters and online discovery remain separate after refusal", async () => {
  await withShellModelBrowser(async ({ evaluate, wait, cdp }) => {
    const has = (s) =>
      "document.querySelector('.provider-overview')?.innerText.includes(" + JSON.stringify(s) + ")";
    const click = async (s) => {
      const b =
        "[...document.querySelectorAll('.provider-overview button')].find(b=>b.innerText.trim()===" +
        JSON.stringify(s) +
        " && !b.disabled && b.getAttribute('aria-disabled')!=='true')";
      await wait("!!" + b);
      await evaluate(b + ".click()");
    };
    await cdp("Emulation.setDeviceMetricsOverride", {
      width: 1440,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await evaluate(
      "shellProbe.setMobile(false);shellProbe.catalogExample();shellProbe.credentials()",
    );
    await wait(has("test-chat"));
    await click("有本地覆盖");
    await wait(has("没有匹配"));
    assert.equal(
      await evaluate("document.querySelector('.mc-chips [aria-pressed=true]')?.innerText.trim()"),
      "有本地覆盖",
    );
    assert.ok(await evaluate(has("切换到「全部」")));
    await click("全部");
    const filter = async (s) => {
      const input = "document.querySelector('.provider-overview input[type=search]')";
      await evaluate(input + ".focus();" + input + ".select()");
      assert.equal(await evaluate(input + "===document.activeElement"), true);
      await cdp("Input.insertText", { text: s });
      assert.equal(await evaluate(input + ".value"), s);
    };
    await filter("OPENAI/test-chat");
    await wait(has("test-chat"));
    assert.equal(await evaluate("shellProbe.calls.some(c=>c.op==='provider-models.list')"), false);
    await click("获取提供商模型列表");
    await wait(has("future-chat"));
    assert.ok(await evaluate(has("仅供核对")));
    assert.equal(
      await evaluate(
        "!!document.querySelector('.provider-overview button[aria-label=future-chat]')",
      ),
      false,
    );
    await click("获取提供商模型列表");
    await wait(has("未取得在线列表"));
    assert.match(
      await evaluate("document.querySelector('.provider-overview').innerText"),
      /ChatGPT.*主机目录/,
    );
    assert.doesNotMatch(
      await evaluate("document.body.innerText"),
      /future-chat|fixture-only error/,
    );
    await click("获取提供商模型列表");
    await wait(has("重新加载主机配置"));
    await click("获取提供商模型列表");
    await wait(has("此次未列出模型"));
    await filter("openai/missing");
    await wait(has("主机目录中没有匹配"));
    await click("刷新 Pi 目录");
    await wait(has("刷新后仍无匹配"));
    assert.equal(
      await evaluate("shellProbe.calls.filter(c=>c.op==='model-catalog.refresh').length"),
      1,
    );
    assert.equal(
      await evaluate("shellProbe.calls.some(c=>c.op==='model-connections.write')"),
      false,
    );
  });
});

test("discovery merge preserves existing models, deduplicates IDs and appends contiguous public leaf edits", () => {
  const original = structuredClone(view);
  const edits = api.buildBatchDiscoveryEdits(view, "custom", ["kept", "new", "new", "next"], {
    builtin: false,
    hasDraft: false,
    hasPending: false,
  });
  assert.deepEqual(edits, [
    { path: ["providers", "custom", "models", 1], value: { id: "new" } },
    { path: ["providers", "custom", "models", 2], value: { id: "next" } },
  ]);
  assert.deepEqual(view, original);
});
test("discovery merge rejects >64 edits and unsafe, builtin, unconfigured or locked writes", () => {
  const ids = Array.from({ length: 65 }, (_, i) => "id" + i);
  assert.equal(
    api.buildBatchDiscoveryEdits(view, "custom", ids.slice(0, 64), { builtin: false }).length,
    64,
  );
  assert.throws(() => api.buildBatchDiscoveryEdits(view, "custom", ids, { builtin: false }), /64/);
  assert.throws(() => api.buildBatchDiscoveryEdits(view, "custom", ["x"], {}), /提供商/);
  for (const flags of [{ builtin: true }, { hasDraft: true }, { hasPending: true }])
    assert.throws(() => api.buildBatchDiscoveryEdits(view, "custom", ["x"], flags));
  assert.throws(
    () =>
      api.buildBatchDiscoveryEdits(
        { ...view, document: { providers: { custom: { models: [] } } } },
        "custom",
        ["x"],
        { builtin: false },
      ),
    /协议/,
  );
  assert.throws(() => api.buildBatchDiscoveryEdits(view, "missing", ["x"], {}));
  assert.throws(
    () =>
      api.buildBatchDiscoveryEdits(
        { ...view, protectedPaths: [["providers", "custom", "models"]] },
        "custom",
        ["x"],
        { builtin: false },
      ),
    /宿主/,
  );
});
test("thinking conflict uses effective reasoning and a non-empty map; null disables are explicit mappings", () => {
  assert.equal(
    api.hasThinkingConflict({ reasoning: false, thinkingLevelMap: { high: "high" } }),
    true,
  );
  assert.equal(
    api.hasThinkingConflict({ reasoning: false, thinkingLevelMap: { off: null } }),
    true,
  );
  assert.equal(api.hasThinkingConflict({ reasoning: false, thinkingLevelMap: {} }), false);
  assert.equal(
    api.hasThinkingConflict({ reasoning: true, thinkingLevelMap: { high: "high" } }),
    false,
  );
  // Inherited catalog thinkingLevelMap participates when local override only sets reasoning: false
  const inherited = api.effectiveThinkingMap({
    data: { reasoning: false },
    readBase: { reasoning: false },
    catalogParameters: { reasoning: false, thinkingLevelMap: { high: "high" } },
    override: true,
  });
  assert.deepEqual(inherited, { high: "high" });
  assert.equal(api.hasThinkingConflict({ reasoning: false, thinkingLevelMap: inherited }), true);
  // Clearing a previously saved local override key does not echo the stale catalog entry
  const clearedSaved = api.effectiveThinkingMap({
    data: { reasoning: false },
    readBase: { reasoning: false, thinkingLevelMap: { high: "xhigh" } },
    catalogParameters: { reasoning: false, thinkingLevelMap: { high: "xhigh" } },
    override: true,
  });
  assert.deepEqual(clearedSaved, {});
  assert.equal(
    api.hasThinkingConflict({ reasoning: false, thinkingLevelMap: clearedSaved }),
    false,
  );
  // Local null disable overrides catalog mapping explicitly
  const disabledLocal = api.effectiveThinkingMap({
    data: { reasoning: false, thinkingLevelMap: { high: null } },
    readBase: {},
    catalogParameters: { thinkingLevelMap: { high: "high" } },
    override: true,
  });
  assert.deepEqual(disabledLocal, { high: null });
  assert.equal(
    api.hasThinkingConflict({ reasoning: false, thinkingLevelMap: disabledLocal }),
    true,
  );
  // Custom models never inherit catalog thinkingLevelMap
  assert.deepEqual(
    api.effectiveThinkingMap({
      data: { reasoning: false },
      catalogParameters: { thinkingLevelMap: { high: "high" } },
      override: false,
    }),
    {},
  );
});
test("field index spans eight model categories, seven Thinking levels, and dynamic compatibility paths", () => {
  const fields = api.modelFieldIndex("openai-completions", true);
  assert.deepEqual(
    api.modelCategories.map((c) => c.id),
    ["general", "capability", "thinking", "cost", "compat", "sampling", "native", "reference"],
  );
  assert.equal(fields.filter((f) => f.path[0] === "thinkingLevelMap").length, 7);
  assert.equal(fields.find((f) => f.path.join(".") === "cost.input").category, "cost");
  assert.equal(fields.find((f) => f.path.join(".") === "compat.supportsStore").category, "compat");
  const provider = api.modelFieldIndex("openai-completions", false);
  assert.equal(api.searchModelFields(provider, "常规连接")[0]?.categoryLabel, "常规连接");
  assert.equal(api.searchModelFields(fields, "常规连接").length, 0);
  assert.equal(api.searchModelFields(fields, "上下文")[0].path[0], "contextWindow");
  assert.equal(api.searchModelFields(fields, "cost input")[0].path.join("."), "cost.input");
  assert.ok(api.searchModelFields(fields, "参考").some((f) => f.category === "reference"));
  assert.ok(
    !api
      .modelFieldIndex("anthropic-messages", true)
      .some((f) => f.path.join(".") === "compat.supportsStore"),
  );
});
test("field jump indexes only mounted override fields and includes configured dynamic sampling paths", () => {
  const fields = api.modelFieldIndex("openai-completions", true, {
    override: true,
    data: {
      samplingParams: { custom_flag: false },
      samplingParamsByThinkingLevel: { high: { seed: -3 } },
    },
  });
  assert.ok(!fields.some((f) => ["api", "baseUrl", "apiKey", "headers"].includes(f.path[0])));
  assert.ok(fields.some((f) => f.path.join(".") === "samplingParams.custom_flag"));
  assert.ok(fields.some((f) => f.path.join(".") === "samplingParamsByThinkingLevel.high.seed"));
  assert.ok(
    !api
      .modelFieldIndex("openai-completions", true, { nonChat: true })
      .some((f) => f.path[0] === "reasoning"),
  );
  assert.ok(
    !api.modelFieldIndex("anthropic-messages", true).some((f) => f.path[0] === "samplingParams"),
  );
});
test("status store is connection scoped, immutable, and clears on aborted connections", () => {
  const a = { signal: new AbortController().signal };
  const ctl = new AbortController();
  const b = { signal: ctl.signal };
  api.setModelStatus(a, { hasDraft: true });
  assert.deepEqual(api.readModelStatus(b), { hasDraft: false, hasPending: false });
  api.setModelStatus(b, { hasPending: true });
  assert.equal(api.readModelStatus(a).hasPending, false);
  assert.equal(Object.isFrozen(api.readModelStatus(a)), true);
  ctl.abort();
  assert.equal(api.readModelStatus(b).hasPending, false);
});
test(
  "open conversation menu takes pointer priority over a resident surface and returns it on close",
  { timeout: 45000 },
  async () => {
    await withShellModelBrowser(async ({ cdp, evaluate, wait }) => {
      await evaluate('window.shellProbe.select("reading")');
      await wait('!!document.querySelector(".shell-top-bar .conversation-reference")');
      await evaluate(`(() => {
      const root = document.createElement("div");
      root.className="plugin-surface-root";
      document.querySelector(".workspace").append(root);
      const pill = document.createElement("button");
      pill.style.cssText="position:fixed;width:100px;height:44px";
      root.append(pill);
      pill.onclick = () => {pill.dataset.clicked="true"};
    })()`);
      for (const width of [1280, 390]) {
        await cdp("Emulation.setDeviceMetricsOverride", {
          width,
          height: 480,
          deviceScaleFactor: 1,
          mobile: false,
        });
        await evaluate(`window.shellProbe.setMobile(${width <= 760})`);
        await evaluate('document.querySelector(".conversation-reference summary").click()');
        const point = await evaluate(`(() => {
        const menu=document.querySelector(".conversation-reference[open] .reference-content");
        const action=menu.querySelector("button:last-child");
        const pill=document.querySelector(".plugin-surface-root button");
        delete pill.dataset.clicked;
        const r=action.getBoundingClientRect();
        const x=r.left+r.width/2,y=r.top+r.height/2;
        pill.style.left=(x-50)+"px"; pill.style.top=(y-22)+"px";
        return {x,y};
      })()`);
        const click = async () => {
          for (const type of ["mousePressed", "mouseReleased"])
            await cdp("Input.dispatchMouseEvent", {
              type,
              ...point,
              button: "left",
              clickCount: 1,
            });
        };
        await click();
        const clicked = () =>
          evaluate('document.querySelector(".plugin-surface-root button").dataset.clicked');
        assert.equal(
          await clicked(),
          undefined,
          "the resident surface intercepted the menu action at " + width,
        );
        await wait('!document.querySelector(".conversation-reference[open]")');
        await click();
        assert.equal(await clicked(), "true", "surface reachable again at " + width);
        assert.equal(
          await evaluate(`(() => {
        const menu=document.querySelector(".conversation-reference");
        menu.open=true;
        const panel=menu.querySelector(".reference-content");
        const extra=document.createElement("div");
        extra.style.height="680px";panel.prepend(extra);
        panel.scrollTop=panel.scrollHeight;
        const r=panel.querySelector("button:last-child").getBoundingClientRect();
        const visible = r.bottom<=innerHeight && r.top>=0;
        extra.remove();menu.open=false;return visible;
      })()`),
          true,
          "long menus can scroll to the final action at " + width,
        );
      }
    });
  },
);
test(
  "provider classification needs a current account record, survives failure and isolates equal-ID connections",
  { timeout: 45000 },
  async () => {
    await withShellModelBrowser(async ({ evaluate, wait }) => {
      const tree = 'document.querySelector(".provider-navigation")?.innerText';
      const header = 'document.querySelector(".mc-page .mc-meta")?.innerText';
      const overview = 'document.querySelector(".provider-overview")?.innerText';
      await wait(`${header}?.includes("自定义 1")`);
      await evaluate('window.shellProbe.accountResult("delayed",true)');
      await wait('!!window.resumeAccounts && !!document.querySelector(".provider-overview")');
      await wait('!!document.querySelector(".provider-navigation button")');
      const unresolved = async () => {
        assert.match(await evaluate(tree), /类型待核对/);
        assert.match(await evaluate(tree), /custom/);
        assert.doesNotMatch(await evaluate(tree), /自定义|0 个模型/);
        assert.doesNotMatch(await evaluate(header), /自定义 1|内置 0/);
        assert.doesNotMatch(await evaluate(overview), /添加模型/);
        assert.match(await evaluate(overview), /model-one/);
      };
      await unresolved();
      await evaluate('window.shellProbe.accountResult("error",true)');
      await wait('document.body.innerText.includes("未能读取提供商账户")');
      await evaluate("window.resumeAccounts()");
      await unresolved();
      const refresh = async (mode) =>
        evaluate(
          `(()=>{window.shellProbe.accountResult("${mode}");document.querySelector(".mc-header-actions button").click()})()`,
        );
      await refresh("builtin");
      await wait(`${header}?.includes("内置 1")`);
      assert.match(await evaluate(tree), /Pi 内置/);
      await refresh("error");
      await wait('document.body.innerText.includes("未能读取提供商账户")');
      assert.match(await evaluate(tree), /上次.*内置/);
      assert.doesNotMatch(await evaluate(overview), /添加模型/);
      await refresh("omitted");
      await wait(
        `!${tree}?.includes("上次") && !document.body.innerText.includes("未能读取提供商账户")`,
      );
      await unresolved();
      await evaluate('window.shellProbe.accountResult("unsupported",true)');
      await wait(
        'document.body.innerText.includes("未提供账户") && !!document.querySelector(".provider-overview")',
      );
      await unresolved();
    });
  },
);
test(
  "real editor and shell: drafts, field jump, unknown receipt recovery, discovery merge and responsive portals",
  { timeout: 60000 },
  async () => {
    await withShellModelBrowser(async ({ cdp, evaluate, wait }) => {
      const click = async (label) => {
        await wait(
          `Array.from(document.querySelectorAll('button')).some(b => (b.getAttribute('aria-label') === ${JSON.stringify(label)} || b.textContent.trim() === ${JSON.stringify(label)}) && b.getClientRects().length && !b.disabled)`,
        );
        await evaluate(
          `Array.from(document.querySelectorAll('button')).find(b => (b.getAttribute('aria-label') === ${JSON.stringify(label)} || b.textContent.trim() === ${JSON.stringify(label)}) && b.getClientRects().length && !b.disabled).click()`,
        );
      };
      await cdp("Emulation.setDeviceMetricsOverride", {
        width: 1280,
        height: 900,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await wait(
        '!!document.querySelector(".provider-overview") && document.querySelector(".mc-meta").textContent.includes("自定义 1")',
      );
      assert.match(
        await evaluate(
          'document.querySelector(".mc-page > .feature-heading .mc-meta").textContent',
        ),
        /自定义 1 · 内置 0/,
      );
      assert.equal(await evaluate('!!document.querySelector(".mc-save-dock")'), false);
      const heights = await evaluate(
        `[...document.querySelectorAll('.mc-model-toolbar .astryx-text-input, .mc-model-toolbar button')].map(e=>e.getBoundingClientRect().height)`,
      );
      assert.deepEqual(heights, [44, 44, 44]);
      // Desktop sidebar collapse must shrink the workspace grid track to 48px even with .divider-sidebar mounted
      await click("收起侧栏");
      await wait('document.querySelector(".workspace").dataset.sidebarCollapsed === "true"');
      const collapsedMetrics = await evaluate(
        `({ cols: getComputedStyle(document.querySelector('.workspace')).gridTemplateColumns, sidebar: Math.round(document.querySelector('.sidebar').getBoundingClientRect().width) })`,
      );
      assert.ok(collapsedMetrics.cols.startsWith("48px "), JSON.stringify(collapsedMetrics));
      assert.equal(collapsedMetrics.sidebar, 48, JSON.stringify(collapsedMetrics));
      await click("展开侧栏");
      await wait('document.querySelector(".workspace").dataset.sidebarCollapsed === "false"');
      // Provider configuration mode must not overflow horizontally at medium widths with 300px sidebar
      await click("提供商配置");
      await wait('!!document.querySelector(".mc-inspector")');
      // Compare actual style across different roles. Hover must not obscure the current choice.
      const category = ".mc-category-rail [aria-selected=true]";
      const provider = ".provider-navigation [aria-pressed=true]";
      const highlight = (selector) =>
        evaluate(`(async()=>{
        const el = document.querySelector('${selector}');
        await Promise.all(el.getAnimations().map(a=>a.finished.catch(()=>{})));
        const s=getComputedStyle(el);
        return [s.backgroundColor,s.borderInlineStartColor,s.borderInlineStartWidth];
      })()`);
      const selected = await highlight(category);
      assert.notDeepEqual(selected, await highlight(".mc-category-rail [aria-selected=false]"));
      const point = await evaluate(
        `(()=>{const {x,y,width,height}=document.querySelector('${category}').getBoundingClientRect();return {x:x+width/2,y:y+height/2}})()`,
      );
      await cdp("Input.dispatchMouseEvent", { type: "mouseMoved", ...point });
      await wait(`document.querySelector('${category}').matches(':hover')`);
      assert.deepEqual(await highlight(category), selected);
      assert.deepEqual(await highlight(provider), selected);
      await cdp("Input.dispatchMouseEvent", { type: "mouseMoved", x: 0, y: 0 });
      for (const width of [1280, 1120, 1060, 1040, 960, 900, 861, 820, 760, 420, 375, 320]) {
        await cdp("Emulation.setDeviceMetricsOverride", {
          width,
          height: 900,
          deviceScaleFactor: 1,
          mobile: false,
        });
        await evaluate(`window.shellProbe.setMobile(${width <= 760})`);
        await evaluate(
          "new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))",
        );
        const layout = await evaluate(
          `({ viewport: innerWidth, scroll: document.documentElement.scrollWidth, body: Math.round(document.querySelector('.mc-category-body').getBoundingClientRect().width) })`,
        );
        assert.ok(layout.scroll <= width, `provider config overflow: ${JSON.stringify(layout)}`);
        assert.ok(layout.body >= 260, `provider config body too narrow: ${JSON.stringify(layout)}`);
      }
      await cdp("Emulation.setDeviceMetricsOverride", {
        width: 1280,
        height: 900,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await evaluate("window.shellProbe.setMobile(false)");
      await click("模型目录");
      await wait('!!document.querySelector(".provider-overview")');
      // Inherited catalog thinkingLevelMap with local reasoning: false must show inspector conflict banner
      await click("catalog-think");
      await wait('document.querySelector(".mc-shell").dataset.inspectingModel === "true"');
      await click("Thinking");
      await wait(
        'document.querySelector(\'[aria-label="Thinking"] .mc-warning[role="alert"]\')?.textContent.includes("Thinking 映射当前不生效")',
      );
      await click("返回 custom");
      await wait('!!document.querySelector(".provider-overview")');
      await click("model-one");
      await wait('document.querySelector(".mc-shell").dataset.inspectingModel === "true"');
      assert.equal(
        await evaluate('document.querySelector(".connection-nav").getClientRects().length'),
        0,
      );
      for (const width of [1280, 1040, 900, 820, 760, 420, 375, 320]) {
        await cdp("Emulation.setDeviceMetricsOverride", {
          width,
          height: 900,
          deviceScaleFactor: 1,
          mobile: false,
        });
        await evaluate(`window.shellProbe.setMobile(${width <= 760})`);
        await evaluate(
          "new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))",
        );
        const layout = await evaluate(
          `({ viewport: innerWidth, scroll: document.documentElement.scrollWidth, inspector: document.querySelector('.mc-inspector').getBoundingClientRect().width })`,
        );
        assert.ok(layout.scroll <= width, JSON.stringify(layout));
      }
      await cdp("Emulation.setDeviceMetricsOverride", {
        width: 1280,
        height: 900,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await evaluate("window.shellProbe.setMobile(false)");
      const field = (path) =>
        `Array.from(document.querySelectorAll('[data-field-id]')).find(e => e.dataset.fieldId === ${JSON.stringify(JSON.stringify(path))})`;
      await evaluate(
        `(()=>{const input=${field(["name"])}.querySelector('input');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'Edited');input.dispatchEvent(new Event('input',{bubbles:true}));})()`,
      );
      await wait('!!document.querySelector(".mc-save-dock")');
      await click("设置");
      await wait(
        'document.querySelector(".rail-content .rail-status")?.textContent.trim() === "草稿"',
      );
      await click("请求参数");
      assert.equal(
        await evaluate(`${field(["samplingParams", "seed"])}.querySelector('input').value`),
        "-3",
      );
      assert.equal(
        await evaluate(
          `${field(["samplingParams", "custom_flag"])}.querySelector('.mc-field-value code').textContent`,
        ),
        "false",
      );
      await evaluate(
        `(()=>{const input=${field(["samplingParams", "seed"])}.querySelector('input');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'-4');input.dispatchEvent(new Event('input',{bubbles:true}));})()`,
      );
      await click("成本");
      assert.equal(
        await evaluate(
          `${field(["cost", "input"])}.querySelector('.mc-field-value code').textContent`,
        ),
        "0",
      );
      // IME composition must NOT trigger '/' shortcut or Enter jump
      await evaluate(
        `document.body.focus();window.dispatchEvent(new KeyboardEvent('keydown',{key:'/',isComposing:true,bubbles:true}));`,
      );
      assert.equal(await evaluate('!!document.querySelector("dialog[open]")'), false);
      await evaluate(
        `document.body.focus();window.dispatchEvent(new KeyboardEvent('keydown',{key:'/',bubbles:true}));`,
      );
      await wait('!!document.querySelector("dialog[open]")');
      await evaluate(
        `document.querySelector('dialog input').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',isComposing:true,bubbles:true}));`,
      );
      assert.equal(await evaluate('!!document.querySelector("dialog[open]")'), true);
      await cdp("Input.dispatchKeyEvent", {
        type: "keyDown",
        key: "Escape",
        code: "Escape",
        windowsVirtualKeyCode: 27,
        nativeVirtualKeyCode: 27,
      });
      await cdp("Input.dispatchKeyEvent", {
        type: "keyUp",
        key: "Escape",
        code: "Escape",
        windowsVirtualKeyCode: 27,
        nativeVirtualKeyCode: 27,
      });
      await wait('!document.querySelector("dialog[open]")');
      await click("搜字段 /");
      await wait('!!document.querySelector("dialog[open]")');
      await cdp("Emulation.setDeviceMetricsOverride", {
        width: 320,
        height: 450,
        deviceScaleFactor: 1,
        mobile: false,
      });
      const surface = await evaluate(`(() => {
        const dialog = document.querySelector('dialog[open]');
        const input = dialog.querySelector('input');
        const field = input.closest('.astryx-text-input');
        const list = dialog.querySelector('[role=listbox]');
        const option = document.getElementById(input.getAttribute('aria-activedescendant'));
        const accent = getComputedStyle(option).borderInlineStartColor;
        return {
          ring: getComputedStyle(input).borderWidth,
          focus: input === document.activeElement && list.contains(option),
          field: field?.offsetHeight,
          bounded: dialog.scrollWidth <= dialog.clientWidth && dialog.scrollHeight <= dialog.clientHeight && list.scrollWidth <= list.clientWidth,
          border: getComputedStyle(dialog).borderWidth,
          selected: getComputedStyle(option).borderInlineStartWidth === '3px' &&
            getComputedStyle(option).backgroundColor !== 'rgba(0, 0, 0, 0)' &&
            accent === getComputedStyle(option).color,
        };
      })()`);
      assert.deepEqual(surface, {
        ring: "0px",
        focus: true,
        field: 44,
        bounded: true,
        border: "0px",
        selected: true,
      });
      await cdp("Emulation.setEmulatedMedia", {
        features: [{ name: "forced-colors", value: "active" }],
      });
      await wait("matchMedia('(forced-colors: active)').matches");
      assert.equal(
        await evaluate("getComputedStyle(document.querySelector('dialog[open]')).outlineStyle"),
        "solid",
      );
      await cdp("Emulation.setEmulatedMedia", { features: [] });
      await cdp("Input.insertText", { text: "absent-field-404" });
      await wait(
        'document.querySelector("dialog footer [role=status]")?.textContent === "0 个字段"',
      );
      await click("清空搜索");
      await wait(
        'document.querySelector("dialog input") === document.activeElement && !document.activeElement.value',
      );
      await cdp("Emulation.setDeviceMetricsOverride", {
        width: 1280,
        height: 900,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await evaluate(
        `(()=>{const input=document.querySelector('dialog input');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'samplingParamsByThinkingLevel.high.seed');input.dispatchEvent(new Event('input',{bubbles:true}));})()`,
      );
      await wait('document.querySelectorAll("dialog [role=option]").length === 1');
      await cdp("Input.dispatchKeyEvent", {
        type: "keyDown",
        key: "Enter",
        code: "Enter",
        windowsVirtualKeyCode: 13,
      });
      await wait('!document.querySelector("dialog[open]")');
      assert.equal(
        await evaluate(
          `${field(["samplingParamsByThinkingLevel", "high", "seed"])}.closest('details').open`,
        ),
        true,
      );
      const alert = 'dialog[open][role="alertdialog"]';
      await click("放弃修改");
      await wait(`!!document.querySelector('${alert}')`);
      await wait(`document.activeElement?.textContent.trim()==='继续编辑'`);
      // The page must leave Astryx's ghost and destructive variants distinct.
      await evaluate("document.activeElement.blur()");
      const fills = await evaluate(
        `[...document.querySelectorAll('${alert} button')].map(el=>getComputedStyle(el).backgroundColor)`,
      );
      assert.equal(fills.length, 2);
      assert.notEqual(fills[0], fills[1]);
      await cdp("Input.dispatchKeyEvent", {
        type: "keyDown",
        key: "Escape",
        code: "Escape",
        windowsVirtualKeyCode: 27,
      });
      await wait('!document.querySelector("dialog[open]")');
      await click("返回 custom");
      await wait(`!!document.querySelector('${alert}')`);
      await click("继续编辑");
      await wait('!document.querySelector("dialog[open]")');
      assert.equal(await evaluate(`${field(["name"])}.querySelector('input').value`), "Edited");
      await evaluate("window.shellProbe.failNextWrite()");
      await click("校验并保存");
      await wait('document.body.textContent.includes("写入已锁定")');
      await wait(
        'document.querySelector(".rail-content .rail-status")?.textContent.trim() === "待核对"',
      );
      assert.equal(
        await evaluate(
          'window.shellProbe.calls.filter(c=>c.op === "model-connections.write").length',
        ),
        1,
      );
      await wait(
        '!document.body.textContent.includes("写入已锁定") && !document.querySelector(".mc-save-dock")',
      );
      await wait('document.body.textContent.includes("主机尚未确认加载此版本")');
      await click("重新加载已保存设置");
      await wait('!document.body.textContent.includes("主机尚未确认加载此版本")');
      assert.equal(
        await evaluate("window.shellProbe.documentValue.providers.custom.models[0].name"),
        "Edited",
      );
      assert.equal(
        await evaluate(
          "window.shellProbe.documentValue.providers.custom.models[0].samplingParams.seed",
        ),
        -4,
      );
      await click("返回 custom");
      await click("获取提供商模型列表");
      await click("全选新模型");
      await click("批量合并已选（2 个）");
      await wait("window.shellProbe.documentValue.providers.custom.models.length === 3");
      assert.deepEqual(
        await evaluate(
          'window.shellProbe.calls.filter(c=>c.op.startsWith("model-connections.")).map(c=>c.op)',
        ),
        [
          "model-connections.read",
          "model-connections.validate",
          "model-connections.write",
          "model-connections.lookup",
          "model-connections.read",
          "model-connections.reload",
          "model-connections.read",
          "model-connections.validate",
          "model-connections.write",
          "model-connections.read",
        ],
      );
      await click("新建提供商");
      await wait(`!!${field(["name"])}?.querySelector('input')`);
      await evaluate(
        `(()=>{const input=${field(["name"])}.querySelector('input');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'Unsaved');input.dispatchEvent(new Event('input',{bubbles:true}));})()`,
      );
      await click("放弃修改");
      await click("确认放弃");
      await wait('!!document.querySelector(".provider-overview")');
      assert.equal(
        await evaluate(
          'document.querySelector(".provider-navigation [aria-pressed=true]")?.getAttribute("aria-label")',
        ),
        "custom",
      );
      await evaluate('window.shellProbe.select("reading")');
      await wait('document.querySelector(".shell-top-bar").dataset.reading === "true"');
      assert.equal(
        await evaluate('document.querySelector(".shell-top-title").innerText'),
        "真实远程主机上的长对话标题",
      );
      for (const width of [1280, 1039, 820, 760, 421, 420, 375, 320, 298]) {
        await cdp("Emulation.setDeviceMetricsOverride", {
          width,
          height: 900,
          deviceScaleFactor: 1,
          mobile: false,
        });
        await evaluate(`window.shellProbe.setMobile(${width <= 760})`);
        await evaluate(
          "new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))",
        );
        const layout = await evaluate(
          `(() => {
            const bar = document.querySelector('.shell-top-bar');
            const actions = bar.querySelector('.conversation-top-actions');
            const rects = [...actions.querySelectorAll(':scope > button, :scope > details > summary')]
              .filter(b => b.getClientRects().length).map(b => b.getBoundingClientRect());
            return {
              viewport: innerWidth, scroll: document.documentElement.scrollWidth,
              count: rects.length, rows: new Set(rects.map(r => Math.round(r.top))).size,
              minSize: Math.min(...rects.map(r => Math.min(r.width, r.height))),
              height: bar.getBoundingClientRect().height, border: getComputedStyle(bar).borderBottomWidth,
              node: bar.querySelector('.shell-host-pill').textContent,
              reachable: rects.every(r => actions.contains(document.elementFromPoint(r.left + r.width/2, r.top + r.height/2)))
            };
          })()`,
        );
        assert.equal(layout.count, width <= 420 ? 6 : 8, JSON.stringify(layout));
        assert.ok(layout.reachable, JSON.stringify(layout));
        assert.equal(layout.rows, 1, JSON.stringify(layout));
        assert.ok(layout.scroll <= width, JSON.stringify(layout));
        assert.ok(layout.minSize >= 44, JSON.stringify(layout));
        assert.equal(layout.border, "0px");
        assert.ok(layout.height < 120, JSON.stringify(layout));
        assert.ok(!layout.node.includes("本机"));
      }
      await evaluate('document.querySelector(".conversation-reference summary").click()');
      await click("刷新对话记录");
      await wait('document.querySelector("[data-refresh]").dataset.refresh === "1"');
      await evaluate('document.querySelector(".conversation-reference summary").click()');
      await click("用量与调用");
      await wait('document.querySelector("[data-count]").dataset.count === "1"');
      await evaluate('window.shellProbe.select("models")');
      await wait('document.querySelector(".shell-top-bar").dataset.reading === "false"');
      assert.equal(
        await evaluate(
          '[...document.querySelectorAll(".shell-top-actions button")].filter(b=>b.getClientRects().length).length',
        ),
        0,
      );
      await evaluate('window.shellProbe.select("reading")');
      await wait('document.querySelector(".shell-top-bar").dataset.reading === "true"');
      assert.equal(
        await evaluate('document.querySelector("[data-count]").dataset.count'),
        "1",
        "backgrounding a conversation preserves toolbar child state, including notebook drafts",
      );
    });
  },
);
