import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { WebViewProvider } from "./webview.mjs";
import { delivered, refused, sendFrame, unknown, until } from "./wire.mjs";

const ATTRIBUTES = ["path", "title", "message", "text", "uri", "keys"];
const SAFE_ENV = new Set([
  "PATH",
  "PATHEXT",
  "SYSTEMROOT",
  "SYSTEMDRIVE",
  "WINDIR",
  "COMSPEC",
  "OS",
  "PROGRAMFILES",
  "PROGRAMFILES(X86)",
  "PROGRAMDATA",
  "USERNAME",
  "USERDOMAIN",
  "SESSIONNAME",
  "PROCESSOR_ARCHITECTURE",
  "NUMBER_OF_PROCESSORS",
]);

const WAIT_KINDS = new Set(["text", "visible", "dialog", "dom-stable", "network-idle"]);

function checkWait(condition) {
  if (!WAIT_KINDS.has(condition?.kind)) throw new Error("Unknown wait condition");
  const { kind, value } = condition;
  if (kind === "text" && (typeof value !== "string" || !value.trim() || value.length > 8192)) {
    throw new Error("An observed text condition is required");
  }
  if (
    kind === "visible" &&
    (typeof value?.role !== "string" || typeof value?.name !== "string" || !value.name)
  ) {
    throw new Error("The visible condition needs a role and a name");
  }
  const timeout = condition.timeout ?? 5000;
  if (!Number.isInteger(timeout) || timeout < 500 || timeout > 10000)
    throw new Error("Wait timeout must be 500–10000 ms");
  return { kind, value, timeout };
}

function parsePort(value) {
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error("Invalid WebView2 debug port");
  return port;
}

export class DriverSession {
  constructor(root, executable, provider = WebViewProvider) {
    this.root = root;
    this.executable = executable;
    this.provider = provider;
    this.epoch = 0;
    this.blocked = null;
    this.snapshot = null;
    this.executing = false;
  }

  async launch() {
    const startup = join(this.root, "native.json");
    const activePort = join(this.root, "webview", "EBWebView", "DevToolsActivePort");
    await Promise.all([rm(startup, { force: true }), rm(activePort, { force: true })]);
    const token = randomBytes(32).toString("hex");
    const env = Object.fromEntries(
      Object.entries(process.env).filter(([key]) => SAFE_ENV.has(key.toUpperCase())),
    );
    const user = join(this.root, "user");
    for (const name of [
      "user/AppData/Local",
      "user/AppData/Roaming",
      "user/tmp",
      "agent",
      "runtime",
    ]) {
      await mkdir(join(this.root, name), { recursive: true });
    }
    const log = createWriteStream(join(this.root, "native.log"), { flags: "a" });
    log.on("error", () => {});
    const child = spawn(this.executable, [], {
      cwd: this.root,
      env: {
        ...env,
        PAKKA_GUI_DEV_DRIVER: this.root,
        PAKKA_GUI_DEV_TOKEN: token,
        WEBVIEW2_USER_DATA_FOLDER: join(this.root, "webview"),
        WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:
          "--remote-debugging-port=0 --disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows",
        HOME: user,
        USERPROFILE: user,
        APPDATA: join(user, "AppData", "Roaming"),
        LOCALAPPDATA: join(user, "AppData", "Local"),
        TEMP: join(user, "tmp"),
        TMP: join(user, "tmp"),
        PAKKA_HOME: join(this.root, "runtime"),
        PI_CODING_AGENT_DIR: join(this.root, "agent"),
        PI_OFFLINE: "1",
      },
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.child = child;
    child.stdin.on("error", () => {});
    child.stdout.pipe(log, { end: false });
    child.stderr.pipe(log, { end: false });
    this.closed = new Promise((resolve) => {
      child.once("error", () => resolve("spawn-failed"));
      child.once("exit", () => resolve("exited"));
    });
    child.once("close", () => log.end());
    try {
      this.native = await until(async () => {
        if (!child.pid || child.exitCode !== null || child.signalCode)
          throw new Error("Native GUI exited during isolated launch");
        try {
          const info = JSON.parse(await readFile(startup, "utf8"));
          return info.pid === child.pid && { port: parsePort(info.port), token };
        } catch (error) {
          if (error.code === "ENOENT" || error instanceof SyntaxError) return null;
          throw error;
        }
      }, "isolated native control");
      const native = await this.nativeCall({ op: "health" });
      if (native.pid !== child.pid || native.mode !== "pakka-gui-dev-driver:v1")
        throw new Error("Native process identity mismatch");
      const endpoint = await until(async () => {
        try {
          const [port, debugPath] = (await readFile(activePort, "utf8")).trim().split(/\r?\n/);
          if (!/^\/devtools\/browser\/[a-f0-9-]+$/.test(debugPath ?? "")) return null;
          const base = `127.0.0.1:${parsePort(port)}`;
          const response = await fetch(`http://${base}/json/version`, {
            signal: AbortSignal.timeout(400),
          });
          if (!response.ok) return null;
          const version = await response.json();
          if (version.webSocketDebuggerUrl !== `ws://${base}${debugPath}`) return null;
          return version.webSocketDebuggerUrl;
        } catch {
          return null;
        }
      }, "owned WebView2 debugging endpoint");
      await this.nativeCall({ op: "resize", width: 920, height: 620 });
      this.webview = await this.provider.connect(endpoint);
      this.snapshot = null;
      return { pid: child.pid, root: this.root };
    } catch (error) {
      await this.close();
      throw error;
    }
  }

  async nativeCall(command) {
    const result = await sendFrame(this.native, command);
    if (!result.ok) {
      const error = new Error(result.error ?? "Native driver declined the command");
      error.declined = true;
      throw error;
    }
    return result.data;
  }

  async close() {
    if (!this.child) return;
    const child = this.child;
    this.child = null;
    const closing = new AbortController();
    try {
      if (this.native) {
        this.nativeCall({ op: "close" }).catch(() => child.stdin.end());
      } else {
        child.stdin.end();
      }
      const exited = await Promise.race([
        this.closed,
        delay(5000, "timeout", { signal: closing.signal }),
      ]);
      if (exited === "timeout") {
        child.kill();
        await Promise.race([this.closed, delay(3000)]);
        throw new Error("Owned GUI needed forced cleanup");
      }
    } finally {
      closing.abort();
      child.stdin.destroy();
      child.stdout.destroy();
      child.stderr.destroy();
      this.webview = null;
      this.native = null;
      this.snapshot = null;
    }
  }

  async takeSnapshot() {
    const tree = await this.webview.tree();
    const epoch = ++this.epoch;
    this.snapshot = { epoch, ...tree };
    return {
      epoch,
      nodes: tree.entries.slice(0, 180).map(({ role, name, state }, index) => ({
        ref: `s${epoch}:e${index + 1}`,
        role,
        name,
        state,
      })),
      truncated: tree.entries.length > 180,
    };
  }

  async resolve(ref) {
    const parts = /^s([1-9]\d*):e([1-9]\d*)$/.exec(ref);
    if (!parts || Number(parts[1]) !== this.snapshot?.epoch)
      throw new Error("Refresh the accessibility snapshot and select a current reference");
    const index = Number(parts[2]) - 1;
    const entry = index < 180 ? this.snapshot.entries[index] : null;
    if (!entry) throw new Error("Unknown accessibility reference");
    if ((await this.webview.tree()).fingerprint !== this.snapshot.fingerprint)
      throw new Error("Page changed since the accessibility snapshot");
    return entry;
  }

  async failureEvidence(lifecycleError) {
    const id = randomUUID();
    const directory = join(this.root, "evidence", id);
    try {
      await mkdir(directory, { recursive: true });
    } catch {
      return [{ collectionError: "Could not create the isolated evidence directory" }];
    }
    const screenshot = join(directory, "failure.png");
    const images = [];
    if (this.webview) {
      try {
        await this.webview.screenshot(screenshot);
        images.push(screenshot);
      } catch {}
    }
    const results = await Promise.allSettled([
      this.webview && this.webview.tree(),
      this.native && this.nativeCall({ op: "pending" }),
      this.readLogs(),
    ]);
    const sequence = results.map((row) => (row.status === "fulfilled" ? row.value : null));
    const details = {
      accessibility: sequence[0]?.entries.slice(0, 80),
      dialog: sequence[1],
      logs: sequence[2],
      lifecycleError,
      events: this.webview?.events,
    };
    const report = join(directory, "failure.json");
    try {
      await writeFile(report, JSON.stringify(details, null, 2), { flag: "wx" });
      images.push(report);
    } catch {
      details.collectionError = "Could not write the isolated evidence report";
    }
    return [...images, details];
  }

  async readLogs() {
    const path = join(this.root, "runtime", "logs", "gui-host.log");
    try {
      const { open } = await import("node:fs/promises");
      const file = await open(path);
      try {
        const { size } = await file.stat();
        const buffer = Buffer.alloc(Math.min(size, 8192));
        const { bytesRead } = await file.read(buffer, 0, buffer.length, size - buffer.length);
        return buffer
          .subarray(0, bytesRead)
          .toString()
          .replace(/pakka:\/\/pair\?\S+/g, "[pairing link]");
      } finally {
        await file.close();
      }
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      return "";
    }
  }

  async action(command, prepare) {
    if (this.blocked !== null)
      return refused(
        "The prior action has an unknown outcome. Observe and reconcile the current state before another write.",
      );
    const verification = command.verify === undefined ? null : checkWait(command.verify);
    let run;
    try {
      run = await prepare();
    } catch (error) {
      return refused(error.message, await this.failureEvidence());
    }
    try {
      const data = await run();
      this.snapshot = null;
      if (verification) {
        const observed = await this.wait(verification);
        return delivered({ action: data ?? null, observed });
      }
      return delivered(data ?? null, "unverified");
    } catch (error) {
      if (error.declined) return refused(error.message, await this.failureEvidence());
      this.blocked = this.epoch;
      return unknown(
        `${command.op} was dispatched and its result could not be verified`,
        await this.failureEvidence(
          command.op === "relaunch" || command.op === "reopen-local" ? error.message : undefined,
        ),
      );
    }
  }

  async wait({ kind, value, timeout }) {
    if (kind === "dialog") {
      return until(
        async () => {
          const dialog = await this.nativeCall({ op: "pending" });
          return dialog?.state === "pending" && dialog;
        },
        "expected native dialog",
        timeout,
      );
    }
    return this.webview.wait(kind, value, timeout);
  }

  reopenLocal(command) {
    if (command.version !== 1) return refused("Unsupported reopen-local operation version");
    return this.action(
      { ...command, verify: { kind: "text", value: "继续工作", timeout: 8000 } },
      async () => {
        const before = await this.nativeCall({ op: "runtime_status" });
        if (before.state !== "running" || !before.pid || !before.sessionId) {
          throw new Error("Start the isolated local Runtime and connect to it first");
        }
        await this.wait({ kind: "text", value: "继续工作", timeout: 5000 });
        return async () => {
          await this.close();
          const gui = await this.launch();
          const after = await this.nativeCall({ op: "runtime_status" });
          if (
            after.state !== "running" ||
            before.pid !== after.pid ||
            before.sessionId !== after.sessionId
          ) {
            throw new Error("The original Runtime Session could not be confirmed after GUI reopen");
          }
          return { gui, runtime: after };
        };
      },
    );
  }

  async execute(command) {
    if (this.executing) return refused("The isolated session already has an operation in progress");
    this.executing = true;
    try {
      return await this.dispatch(command);
    } catch (error) {
      return refused(error.message, await this.failureEvidence());
    } finally {
      this.executing = false;
    }
  }

  async dispatch(command) {
    const { op, ref, text } = command;
    for (const key of ATTRIBUTES) {
      if (key in command && (typeof command[key] !== "string" || command[key].length > 8192))
        throw new Error(`Invalid ${key}`);
    }
    switch (op) {
      case "snapshot":
        return delivered(await this.takeSnapshot());
      case "click":
        return this.action(command, async () => {
          const entry = await this.resolve(ref);
          return this.webview.prepareClick(entry, () => this.resolve(ref));
        });
      case "type":
      case "paste-isolated":
        return this.action(command, async () => {
          if (!text) throw new Error("Text is required");
          const entry = await this.resolve(ref);
          const stillCurrent = () => this.resolve(ref);
          if (op === "type")
            return this.webview.prepareText(entry, stillCurrent, text, command.replace === true);
          const run = await this.webview.preparePairPaste(entry, text);
          await stillCurrent();
          return run;
        });
      case "key":
        return this.action(command, async () => {
          const keys = command.keys;
          if (
            !/^(Escape|Enter|Tab|Shift\+Tab|Arrow(Left|Right|Up|Down)|Home|End|Control\+[af])$/.test(
              keys,
            )
          ) {
            throw new Error("Unsupported key; use paste-isolated for pairing text");
          }
          return () => this.webview.page.keyboard.press(keys);
        });
      case "scroll":
        return this.action(command, async () => {
          const entry = await this.resolve(ref);
          const target = this.webview.locator(entry);
          if ((await target.count()) !== 1) throw new Error("Scroll target must be unique");
          const box = await target.boundingBox();
          if (!box || !Number.isInteger(command.delta) || Math.abs(command.delta) > 3000)
            throw new Error("Invalid scroll target or distance");
          return async () => {
            await this.webview.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
            await this.webview.page.mouse.wheel(0, command.delta);
          };
        });
      case "wait":
        return delivered(await this.wait(checkWait(command)));
      case "screenshot": {
        const path = join(this.root, `capture-${randomUUID()}.png`);
        await this.webview.screenshot(path);
        return delivered(null, "verified", [path]);
      }
      case "layout-audit":
        return delivered(
          command.matrix
            ? await this.webview.matrix(join(this.root, `matrix-${randomUUID()}`))
            : await this.webview.layout(),
        );
      case "dialog-pending":
        return delivered(await this.nativeCall({ op: "pending" }));
      case "dialog-expect":
        return this.action(
          command,
          async () => () => this.nativeCall({ op: "expect", prompt: command.prompt }),
        );
      case "dialog-reply":
        return this.action(
          command,
          async () => () =>
            this.nativeCall({ op: "reply", seq: command.seq, reply: command.reply }),
        );
      case "deeplink":
        return this.action(
          command,
          async () => () => this.nativeCall({ op: "deeplink", uri: command.uri }),
        );
      case "resize":
        return this.action(
          command,
          async () => () =>
            this.nativeCall({ op: "resize", width: command.width, height: command.height }),
        );
      case "reopen-local":
        return this.reopenLocal(command);
      case "runtime-status":
        return delivered(await this.nativeCall({ op: "runtime_status" }));
      case "logs":
        return delivered({ runtime: await this.readLogs(), events: this.webview?.events });
      case "reconcile": {
        if (
          this.blocked === null ||
          this.snapshot?.epoch <= this.blocked ||
          !this.snapshot ||
          command.epoch !== this.snapshot.epoch ||
          !text
        ) {
          return refused(
            "Capture a new snapshot and provide a text condition verifying the current state",
          );
        }
        if ((await this.webview.tree()).fingerprint !== this.snapshot.fingerprint) {
          return refused("Page changed since the reconciliation snapshot");
        }
        await this.wait(checkWait({ kind: "text", value: text, timeout: command.timeout }));
        this.blocked = null;
        return delivered({ epoch: command.epoch });
      }
      case "relaunch":
        return this.action(command, async () => {
          if (!this.child) throw new Error("The isolated GUI is already closed");
          return async () => {
            await this.close();
            return this.launch();
          };
        });
      case "close":
        await this.close();
        return delivered({ closed: true, unresolved: this.blocked !== null });
      default:
        return refused("Unknown driver command");
    }
  }
}
