import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { until } from "./wire.mjs";

const INTERACTIVE = new Set([
  "button",
  "link",
  "textbox",
  "searchbox",
  "checkbox",
  "radio",
  "tab",
  "combobox",
  "switch",
  "option",
  "menuitem",
  "treeitem",
  "spinbutton",
  "slider",
  "DisclosureTriangle",
]);
const READABLE = new Set([...INTERACTIVE, "heading", "dialog", "status", "alert"]);
const BROWSER_ORIGIN = "http://tauri.localhost";

function axData(nodes) {
  return nodes.flatMap((node) => {
    const role = node.role?.value;
    if (node.ignored || !READABLE.has(role) || !node.backendDOMNodeId) return [];
    const state = Object.fromEntries(
      node.properties.flatMap(({ name, value }) =>
        ["disabled", "checked", "expanded", "selected", "level", "required"].includes(name)
          ? [[name, value.value]]
          : [],
      ),
    );
    return [
      { backend: node.backendDOMNodeId, role, name: (node.name?.value ?? "").slice(0, 300), state },
    ];
  });
}

function fingerprint(entries) {
  return createHash("sha256").update(JSON.stringify(entries)).digest("hex");
}

export function isTauriPage(url) {
  try {
    return new URL(url).origin === BROWSER_ORIGIN;
  } catch {
    return false;
  }
}

export class WebViewProvider {
  static async connect(endpoint) {
    const browser = await chromium.connectOverCDP(endpoint, { timeout: 5000, noDefaults: true });
    try {
      const [context] = browser.contexts();
      const pages = context?.pages().filter((page) => isTauriPage(page.url())) ?? [];
      if (pages.length !== 1) throw new Error("Cannot identify one isolated Pakka Tauri page");
      const [page] = pages;
      await page.waitForFunction(() => Boolean(document.querySelector("main")), undefined, {
        timeout: 5000,
      });
      const cdp = await context.newCDPSession(page);
      const driver = new WebViewProvider(browser, page, cdp);
      await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true });
      await cdp.send("Accessibility.enable");
      await cdp.send("Network.enable");
      await cdp.send("Audits.enable");
      return driver;
    } catch (error) {
      await browser.close().catch(() => {});
      throw error;
    }
  }

  constructor(browser, page, cdp) {
    this.browser = browser;
    this.page = page;
    this.cdp = cdp;
    this.events = [];
    this.inFlight = new Set();
    this.lastNetworkChange = performance.now();
    cdp.on("Network.requestWillBeSent", ({ requestId, request, type }) => {
      if (type === "EventSource" || /\/(gui_native_stream|events)(?:[/?]|$)/.test(request.url))
        return;
      this.inFlight.add(requestId);
      this.lastNetworkChange = performance.now();
    });
    for (const event of ["Network.loadingFinished", "Network.loadingFailed"]) {
      cdp.on(event, ({ requestId }) => {
        if (this.inFlight.delete(requestId)) this.lastNetworkChange = performance.now();
      });
    }
    const record = (kind, text) => {
      if (this.events.length >= 30) this.events.shift();
      this.events.push({
        kind,
        text: text.replace(/pakka:\/\/pair\?\S+/g, "[pairing link]").slice(0, 400),
      });
    };
    page.on("pageerror", (error) => record("pageerror", error.message));
    page.on("console", (message) => {
      if (message.type() === "error") record("console.error", message.text());
    });
    cdp.on("Audits.issueAdded", ({ issue }) => {
      if (issue.code === "ContentSecurityPolicyIssue")
        record("securitypolicyviolation", issue.code);
    });
  }

  async tree() {
    const { nodes } = await this.cdp.send("Accessibility.getFullAXTree");
    const entries = axData(nodes);
    return { entries, fingerprint: fingerprint(entries) };
  }

  locator({ role, name }) {
    if (!INTERACTIVE.has(role) || !name || role === "DisclosureTriangle") {
      throw new Error("This reference needs a named, actionable accessibility role");
    }
    return this.page.getByRole(role, { name, exact: true });
  }

  async prepareClick(entry, stillCurrent, input) {
    const locator = this.locator(entry);
    if ((await locator.count()) !== 1 || (input && !(await locator.isEditable()))) {
      throw new Error("The accessibility target is ambiguous, unavailable or disabled");
    }
    const element = await locator.elementHandle({ timeout: 1000 });
    try {
      if (await element.evaluate((node) => Boolean(node.closest("[inert]")))) {
        throw new Error("The accessibility target is inert");
      }
      if (
        input &&
        entry.role === "combobox" &&
        !(await element.evaluate(
          (node) => node instanceof HTMLInputElement && ["text", "search"].includes(node.type),
        ))
      )
        throw new Error("Reference is not an editable combobox input");
      await element.click({ trial: true, timeout: 3000 });
      await stillCurrent();
    } catch (error) {
      await element.dispose().catch(() => {});
      throw error;
    }
    return async () => {
      try {
        // Reuse the checked element. A replacement with the same label cannot receive the click.
        await element.click({ timeout: 3500 });
        if (input) {
          if (input.replace) await this.page.keyboard.press("Control+a");
          await this.cdp.send("Input.insertText", { text: input.text });
        }
      } finally {
        await element.dispose().catch(() => {});
      }
    };
  }

  async prepareText(entry, stillCurrent, text, replace) {
    if (!["textbox", "searchbox", "spinbutton", "combobox"].includes(entry.role))
      throw new Error("Reference is not a text input");
    return this.prepareClick(entry, stillCurrent, { text, replace });
  }

  async preparePairPaste(entry, text) {
    if (entry.role !== "textbox" || !entry.name.startsWith("配对链接（"))
      throw new Error("Select the closed pairing input");
    const { node } = await this.cdp.send("DOM.describeNode", {
      backendNodeId: entry.backend,
      depth: 0,
      pierce: true,
    });
    const { model } = await this.cdp.send("DOM.getBoxModel", { backendNodeId: entry.backend });
    if (node.nodeName !== "INPUT" || model.width <= 0 || model.height <= 0)
      throw new Error("The pairing input is no longer displayed");
    const point = [
      model.content.filter((_, index) => index % 2 === 0),
      model.content.filter((_, index) => index % 2 === 1),
    ].map((coordinates) => coordinates.reduce((sum, value) => sum + value, 0) / coordinates.length);
    const safe = await this.page.evaluate(([x, y]) => {
      const host = document.querySelector("[data-secret-pair-host]");
      const hit = document.elementFromPoint(x, y);
      return (
        !!host &&
        hit === host &&
        !host.closest("[inert]") &&
        host.checkVisibility({ visibilityProperty: true })
      );
    }, point);
    const next = await this.cdp.send("DOM.getBoxModel", { backendNodeId: entry.backend });
    if (
      !safe ||
      node.attributes?.some(
        (value, i) => i % 2 === 0 && ["disabled", "readonly"].includes(value),
      ) ||
      model.content.some((coordinate, i) => Math.abs(coordinate - next.model.content[i]) > 1)
    ) {
      throw new Error("The pairing input is disabled, moving or obstructed");
    }
    return async () => {
      await this.page.mouse.click(...point);
      const focused = await this.page.evaluate(() =>
        document.activeElement?.matches("[data-secret-pair-host]"),
      );
      if (!focused) throw new Error("The private pairing input did not receive focus");
      await this.page.keyboard.press("Control+a");
      await this.cdp.send("Input.insertText", { text });
    };
  }

  async wait(kind, value, timeout) {
    if (kind === "visible") {
      await this.page
        .getByRole(value.role, { name: value.name, exact: true })
        .waitFor({ state: "visible", timeout });
    } else if (kind === "text") {
      await this.page.waitForFunction((text) => document.body.innerText.includes(text), value, {
        timeout,
      });
    } else if (kind === "network-idle") {
      await until(
        () => this.inFlight.size === 0 && performance.now() - this.lastNetworkChange >= 400,
        kind,
        timeout,
      );
    } else if (kind === "dom-stable") {
      let prior;
      let changedAt = performance.now();
      await until(
        async () => {
          const current = (await this.tree()).fingerprint;
          if (current !== prior) {
            changedAt = performance.now();
            prior = current;
          }
          return performance.now() - changedAt >= 250;
        },
        kind,
        timeout,
      );
    } else {
      throw new Error("Unknown wait condition");
    }
    return { condition: kind };
  }

  async screenshot(path) {
    const { data } = await this.cdp.send("Page.captureScreenshot", {
      format: "png",
      fromSurface: true,
    });
    await writeFile(path, Buffer.from(data, "base64"), { flag: "wx" });
  }

  async layout() {
    return this.page.evaluate(() => {
      const viewport = { width: innerWidth, height: innerHeight, scale: devicePixelRatio };
      const issues = [];
      const report = (kind, node, rect) =>
        issues.push({
          kind,
          name: (node.getAttribute("aria-label") ?? node.innerText ?? "").trim().slice(0, 80),
          rect: [rect.x, rect.y, rect.width, rect.height].map(Math.round),
        });
      const root = document.documentElement;
      if (root.scrollWidth > root.clientWidth + 2)
        report("document-horizontal-overflow", root, root.getBoundingClientRect());
      const dialogs = [...document.querySelectorAll('[role="dialog"], [role="menu"]')].filter(
        (node) => node.checkVisibility({ visibilityProperty: true }),
      );
      for (const dialog of dialogs) {
        const rect = dialog.getBoundingClientRect();
        if (rect.width <= 45 && rect.height <= 45 && dialog.textContent.trim())
          report("collapsed-overlay", dialog, rect);
      }
      const scrollsIntoView = (container, target) => {
        const style = getComputedStyle(container);
        if (!["auto", "scroll"].includes(style.overflowX)) return false;
        const { clientWidth, clientLeft, scrollWidth, scrollLeft } = container;
        const travel = scrollWidth - clientWidth;
        if (travel <= 0 || target.width > clientWidth) return false;
        const left = container.getBoundingClientRect().left + clientLeft;
        if (left < -2 || left + clientWidth > viewport.width + 2) return false;
        const contentLeft = left - scrollLeft - (style.direction === "rtl" ? travel : 0);
        return target.left >= contentLeft - 2 && target.right <= contentLeft + scrollWidth + 2;
      };
      const actions = document.querySelectorAll('button, [role="button"], [role="menuitem"]');
      for (const button of actions) {
        if (!button.checkVisibility({ visibilityProperty: true })) continue;
        const rect = button.getBoundingClientRect();
        let outside = rect.right > viewport.width + 2 || rect.x < -2;
        let verticallyClipped = false;
        for (
          let parent = button.parentElement;
          parent && parent !== document.body;
          parent = parent.parentElement
        ) {
          if (outside && scrollsIntoView(parent, rect)) outside = false;
          if (verticallyClipped || !["hidden", "clip"].includes(getComputedStyle(parent).overflowY))
            continue;
          const boundary = parent.getBoundingClientRect();
          verticallyClipped = rect.bottom > boundary.bottom + 2 || rect.top < boundary.top - 2;
        }
        if (outside) report("horizontal-action-overflow", button, rect);
        if (verticallyClipped) report("non-scrollable-action-clipping", button, rect);
      }
      return { viewport, issues: issues.slice(0, 80) };
    });
  }

  async matrix(directory) {
    await mkdir(directory, { recursive: true });
    const results = [];
    try {
      for (const scale of [1, 1.25, 1.5, 2]) {
        for (const width of [1440, 1080, 390, 320]) {
          await this.cdp.send("Emulation.setDeviceMetricsOverride", {
            width,
            height: 850,
            deviceScaleFactor: scale,
            mobile: false,
          });
          await this.wait("dom-stable", undefined, 3000);
          const path = join(directory, `${width}-${scale}.png`);
          await this.screenshot(path);
          results.push({ path, ...(await this.layout()) });
        }
      }
    } finally {
      await this.cdp.send("Emulation.clearDeviceMetricsOverride");
    }
    return results;
  }
}
