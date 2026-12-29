import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, readFile, rm } from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { mathFonts } from "./math-fonts.mjs";

const app = fileURLToPath(new URL("../", import.meta.url));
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
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  const temp = path.resolve(app, "../../docs/.temp");
  await mkdir(temp, { recursive: true });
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
  let ws;
  try {
    let target;
    for (let i = 0; i < 100 && !target; i++) {
      try {
        const [debugPort] = (
          await readFile(path.join(profile, "DevToolsActivePort"), "utf8")
        ).split("\n");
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
    ws?.close();
    proc.kill();
    await new Promise((resolve) => {
      if (proc.exitCode !== null) resolve();
      else {
        proc.once("exit", resolve);
        setTimeout(resolve, 2000).unref();
      }
    });
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}
