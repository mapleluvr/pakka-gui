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
  assert.equal(api.searchModelFields(fields, "上下文")[0].path[0], "contextWindow");
  assert.equal(api.searchModelFields(fields, "cost input")[0].path.join("."), "cost.input");
  assert.ok(api.searchModelFields(fields, "参考").some((f) => f.category === "reference"));
  const provider = api.modelFieldIndex("openai-completions", false);
  assert.ok(api.searchModelFields(provider, "提供商兼容性").some((f) => f.category === "compat"));
  assert.equal(api.searchModelFields(provider, "常规与端点").length, 0);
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
      await wait('!!document.querySelector(".provider-overview")');
      await wait(
        'document.querySelector(".mc-page > .feature-heading .mc-meta").textContent.includes("内置 1")',
      );
      assert.match(
        await evaluate(
          'document.querySelector(".mc-page > .feature-heading .mc-meta").textContent',
        ),
        /自定义 1 · 内置 1/,
      );
      assert.equal(await evaluate('!!document.querySelector(".mc-save-dock")'), false);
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
        width: 298,
        height: 468,
        deviceScaleFactor: 1.25,
        mobile: false,
      });
      await wait('innerWidth === 298 && document.activeElement?.role === "combobox"');
      const inputY = () =>
        evaluate('document.querySelector("dialog input").getBoundingClientRect().top');
      const top = await inputY();
      const collisions =
        await evaluate(`[...document.querySelectorAll('dialog [role=option]')].filter(row => {
        const box = row.getBoundingClientRect();
        const range = document.createRange();
        range.selectNodeContents(row);
        return [...range.getClientRects()].some(r => r.top < box.top - 1 || r.bottom > box.bottom + 1 ||
          r.right > box.right + 1 || r.left < box.left - 1);
      }).map(row=>row.textContent)`);
      assert.deepEqual(
        collisions,
        [],
        "wrapped field names and paths stay within their own hit targets",
      );
      await evaluate(
        `(()=>{const input=document.querySelector('dialog input');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'samplingParamsByThinkingLevel.high.seed');input.dispatchEvent(new Event('input',{bubbles:true}));})()`,
      );
      await wait('document.querySelectorAll("dialog [role=option]").length === 1');
      assert.equal(await inputY(), top, "filtering to one item keeps the input anchored");
      await cdp("Input.insertText", { text: "!" });
      await wait('document.querySelectorAll("dialog [role=option]").length === 0');
      assert.equal(await inputY(), top, "no results keeps the input anchored");
      await cdp("Input.dispatchKeyEvent", {
        type: "keyDown",
        key: "Backspace",
        code: "Backspace",
        windowsVirtualKeyCode: 8,
      });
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
      await wait(
        `document.activeElement === ${field(["samplingParamsByThinkingLevel", "high", "seed"])}`,
      );
      await wait(`(() => {
        const target = document.activeElement.querySelector("input");
        const box = target.getBoundingClientRect();
        return document.elementFromPoint(box.x+box.width/2,box.y+box.height/2) === target;
      })()`);
      await cdp("Emulation.setDeviceMetricsOverride", {
        width: 1280,
        height: 900,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await click("返回 custom");
      await wait('!!document.querySelector(".draft-guard")');
      await click("继续编辑");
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
      await wait('!!document.querySelector(".provider-overview input[type=search]")');
      const filter = async (value) =>
        evaluate(`(() => {
        const el = document.querySelector(".provider-overview input[type=search]");
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(el,${JSON.stringify(value)});
        el.dispatchEvent(new Event("input",{bubbles:true}));
      })()`);
      await click("openai");
      await filter("openai/gpt-6.3-astra");
      const target = '.provider-overview [aria-label="gpt-6.3-astra"]';
      await wait(`!!document.querySelector(${JSON.stringify(target)})`);
      await click("获取提供商模型列表");
      await wait('document.body.innerText.includes("not-an-installed-model")');
      await click("获取提供商模型列表");
      await wait('document.body.innerText.includes("未取得在线列表。ChatGPT")');
      assert.doesNotMatch(
        await evaluate("document.body.innerText"),
        /sensitive provider|not-an-installed-model/,
      );
      await click("获取提供商模型列表");
      await wait('document.body.innerText.includes("重新加载主机配置，再查询列表")');
      await click("刷新 Pi 目录");
      await wait('document.body.innerText.includes("Pi 目录已刷新 · 1 个聊天模型")');
      await filter("openai/missing");
      await wait('document.body.innerText.includes("刷新后仍无匹配")');
      await filter("gpt-6.3-astra");
      await click("gpt-6.3-astra");
      await wait('!!document.querySelector(".mc-inspector")');
      assert.equal(await evaluate('!!document.querySelector(".mc-save-dock")'), false);
      await click("返回 openai");
      await click("custom");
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
