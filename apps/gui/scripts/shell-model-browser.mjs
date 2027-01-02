import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, readFile, rm } from "node:fs/promises";
import http from "node:http";
import { fetchCompatiblePort, listenTestHttp } from "../../../tools/test-http.ts";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { mathFonts } from "./math-fonts.mjs";

const app = fileURLToPath(new URL("../", import.meta.url));
// Chromium allocates its own ephemeral port, independently of the fixture
// HTTP listener. Only reacquire an unusable blank process before navigation.
export async function openDebugPort(launch) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const browser = await launch();
    let port;
    try {
      port = await browser.port();
    } catch (error) {
      await browser.close();
      throw error;
    }
    if (fetchCompatiblePort(port)) return { port, close: browser.close };
    await browser.close();
  }
  throw new Error("No Fetch-compatible Chromium debug port allocated");
}

async function blankBrowser(chrome, temp) {
  const profile = await mkdtemp(path.join(temp, "shell-browser-"));
  const proc = spawn(
    chrome,
    [
      "--headless=new",
      "--disable-gpu",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-background-networking",
      "--disable-component-update",
      "--disable-sync",
      "--remote-debugging-port=0",
      `--user-data-dir=${profile}`,
      "about:blank",
    ],
    { stdio: "ignore" },
  );
  return {
    async port() {
      for (let i = 0; i < 100 && proc.exitCode === null; i++) {
        try {
          const first = (await readFile(path.join(profile, "DevToolsActivePort"), "utf8"))
            .split("\n")[0]
            .trim();
          if (/^\d+$/.test(first)) return Number(first);
        } catch (error) {
          // Windows may briefly deny reads while Chromium writes this file.
          if (error.code !== "ENOENT" && error.code !== "EBUSY") throw error;
        }
        await new Promise((r) => setTimeout(r, 80));
      }
      throw new Error("Missing Chromium fixture debug port");
    },
    async close() {
      proc.kill();
      await new Promise((resolve) => {
        if (proc.exitCode !== null) resolve();
        else {
          proc.once("exit", resolve);
          setTimeout(resolve, 2000).unref();
        }
      });
      await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    },
  };
}

/** Isolated Chromium profile and ephemeral loopback listener; never connects to a Pakka instance. */
export async function withShellModelBrowser(run, options = {}) {
  const chrome = [
    process.env.CHROME_PATH,
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "/usr/bin/chromium",
  ]
    .filter(Boolean)
    .find(existsSync);
  assert.ok(chrome, "Chromium is required for shell/model interaction regressions");
  const manifest = JSON.parse(
    await readFile(path.join(app, "dist/assets/runtime/asset-manifest.json"), "utf8"),
  );
  const bundle = await build({
    absWorkingDir: app,
    entryPoints: [options.entry ?? "scripts/fixtures/shell-model.jsx"],
    bundle: true,
    write: false,
    outdir: "probe",
    format: "esm",
    jsx: "automatic",
    loader: { ".svg": "dataurl", ".woff2": "file" },
    // esbuild also externalizes every subpath of external packages. Build-time SDK
    // helpers must be bundled even though the package root is a runtime singleton.
    alias: {
      "@pakka/gui-sdk/receiver": fileURLToPath(import.meta.resolve("@pakka/gui-sdk/receiver")),
      ...options.alias,
    },
    external: Object.keys(manifest.imports),
    plugins: [
      mathFonts,
      {
        name: "fixture-fleet",
        setup(build) {
          build.onLoad({ filter: /[/\\]fleet[/\\]FleetContext\.tsx$/ }, () => ({
            contents: `export function useFleet(){return window.fixtureFleet ?? {nodes:[{nodeId:'fixture-node',alias:'远程验证主机',displayName:'Fixture',status:'connected',rttMs:23,modpack:{loadedIds:[],errors:[],negotiation:{extensions:[{id:'sample',verdict:'degraded-ui-unsupported'}]}}}],activeNodeId:'fixture-node',totalUnread:0,getSnapshot(){return {}},selectionEpoch(){return 0},selectNode:async()=>true};}`,
            loader: "js",
          }));
        },
      },
    ],
  });
  const js = bundle.outputFiles.find((f) => f.path.endsWith(".js")).contents;
  const css = bundle.outputFiles.find((f) => f.path.endsWith(".css"))?.contents ?? "";
  const fonts = new Map(
    bundle.outputFiles
      .filter((f) => f.path.endsWith(".woff2"))
      .map((f) => ["/" + path.basename(f.path), f.contents]),
  );
  const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${manifest.styles.map((src) => `<link rel="stylesheet" href="/${src.replace(/^\.\//, "")}">`).join("")}<link rel="stylesheet" href="/fixture.css"><script type="importmap">${JSON.stringify({ imports: manifest.imports })}</script><script type="module" src="/fixture.js"></script></head><body><div id="root"></div></body></html>`;
  const server = http.createServer(async (req, res) => {
    try {
      const url = req.url.split("?")[0];
      if (url === "/") {
        res.setHeader("content-type", "text/html");
        res.end(html);
      } else if (url === "/fixture.js") {
        res.setHeader("content-type", "text/javascript");
        res.end(js);
      } else if (url === "/fixture.css") {
        res.setHeader("content-type", "text/css");
        res.end(css);
      } else if (fonts.has(url)) {
        res.setHeader("content-type", "font/woff2");
        res.end(fonts.get(url));
      } else if (url.startsWith("/assets/runtime/") && !url.includes("..")) {
        res.setHeader("content-type", url.endsWith(".css") ? "text/css" : "text/javascript");
        res.end(await readFile(path.join(app, "dist", url)));
      } else {
        res.statusCode = 404;
        res.end();
      }
    } catch {
      res.statusCode = 500;
      res.end();
    }
  });
  const port = await listenTestHttp(server);
  const temp = path.resolve(
    process.env.PAKKA_GUI_TEST_TEMP ?? path.resolve(app, "../../docs/.temp"),
  );
  await mkdir(temp, { recursive: true });
  let ws, browser;
  try {
    browser = await openDebugPort(() => blankBrowser(chrome, temp));
    const debugPort = browser.port;
    let target;
    for (let i = 0; i < 100 && !target; i++) {
      try {
        const list = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json();
        target = list.find((p) => p.type === "page" && p.url === "about:blank");
      } catch {}
      if (!target) await new Promise((r) => setTimeout(r, 80));
    }
    assert.ok(target, "Chromium fixture target ready");
    ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener("open", resolve, { once: true });
      ws.addEventListener("error", reject, { once: true });
    });
    let id = 0;
    const pending = new Map();
    const errors = [];
    ws.addEventListener("message", (e) => {
      const message = JSON.parse(String(e.data));
      if (message.method === "Runtime.exceptionThrown")
        errors.push(message.params.exceptionDetails);
      if (message.id && pending.has(message.id)) {
        const { resolve, reject } = pending.get(message.id);
        pending.delete(message.id);
        message.error ? reject(Error(message.error.message)) : resolve(message.result);
      }
    });
    const cdp = (method, params = {}) =>
      new Promise((resolve, reject) => {
        pending.set(++id, { resolve, reject });
        ws.send(JSON.stringify({ id, method, params }));
      });
    const evaluate = async (expression) => {
      const r = await cdp("Runtime.evaluate", {
        expression,
        returnByValue: true,
        awaitPromise: true,
      });
      if (r.exceptionDetails) throw Error(JSON.stringify(r.exceptionDetails));
      return r.result?.value;
    };
    const wait = async (expression) => {
      for (let i = 0; i < 150; i++) {
        if (await evaluate(expression)) return;
        await new Promise((r) => setTimeout(r, 40));
      }
      throw Error("Timed out: " + expression + "\n" + JSON.stringify(errors));
    };
    // Attach before navigation: startup and fixture readiness have separate
    // failure modes. Only navigate the new blank tab in this temporary profile.
    await cdp("Runtime.enable");
    await cdp("Page.enable");
    // A visible headless tab can still lack document focus. In that case
    // focus() changes activeElement without sending focusin to the toolbar.
    await cdp("Emulation.setFocusEmulationEnabled", { enabled: true });
    const nav = await cdp("Page.navigate", { url: `http://127.0.0.1:${port}/` });
    assert.ok(!nav.errorText, nav.errorText);
    await wait(options.ready ?? '!!window.shellProbe && !!document.querySelector(".mc-page")');
    // Let mount effects bind their handlers before the first simulated input.
    await evaluate(
      "new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done(true))))",
    );
    await run({ cdp, evaluate, wait });
    assert.deepEqual(errors, [], "no uncaught browser exceptions");
  } finally {
    try {
      ws?.close();
      await browser?.close();
    } finally {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
  }
}
