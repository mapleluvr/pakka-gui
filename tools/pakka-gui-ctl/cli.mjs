#!/usr/bin/env node
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { closeSync, openSync } from "node:fs";
import { mkdtemp, readFile, realpath, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DriverSession } from "./session.mjs";
import { delivered, readFrame, refused, sendFrame, unknown, until } from "./wire.mjs";

const entry = fileURLToPath(import.meta.url);
const cliLease = (root) => join(root, "lease.json");
const observable = new Set([
  "snapshot",
  "wait",
  "screenshot",
  "layout-audit",
  "dialog-pending",
  "runtime-status",
  "logs",
  "reconcile",
]);

async function serve(root, executable) {
  const token = process.env.PAKKA_CTL_LEASE;
  delete process.env.PAKKA_CTL_LEASE;
  if (!/^[0-9a-f]{64}$/.test(token ?? "")) throw new Error("Invalid driver lease");
  const session = new DriverSession(root, executable);
  const gui = await session.launch();
  const server = createServer(async (socket) => {
    let responding = false;
    try {
      const request = await readFrame(socket);
      if (request.token !== token || typeof request.command?.op !== "string") {
        socket.end(`${JSON.stringify(refused("Invalid driver lease"))}\n`);
        return;
      }
      const { command } = request;
      if (!observable.has(command.op)) {
        socket.once("close", () => {
          if (!responding) session.blocked = session.epoch;
        });
      }
      const response = await session.execute(command);
      responding = !socket.destroyed;
      socket.end(`${JSON.stringify(response)}\n`);
      if (command.op === "close" && response.ok) server.close();
    } catch {
      socket.destroy();
    }
  });
  server.maxConnections = 8;
  const stop = async () => {
    server.close();
    await session.close().catch(() => {});
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  try {
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    await writeFile(
      cliLease(root),
      JSON.stringify({ port: server.address().port, token, pid: process.pid, gui }),
      { flag: "wx", mode: 0o600 },
    );
  } catch (error) {
    await stop();
    throw error;
  }
}

async function launch(exe) {
  if (process.platform !== "win32") throw new Error("This provider requires Windows WebView2");
  const executable = await realpath(exe);
  if (!(await readFile(executable)).includes(Buffer.from("pakka-gui-dev-driver:v1"))) {
    throw new Error("Build and select the dedicated debug executable with the dev-driver feature");
  }
  const root = await mkdtemp(join(await realpath(tmpdir()), "pakka-gui-ctl-"));
  await writeFile(join(root, ".pakka-gui-dev-session"), "1\n", { flag: "wx" });
  const token = randomBytes(32).toString("hex");
  const log = openSync(join(root, "owner.log"), "a");
  let child;
  try {
    child = spawn(process.execPath, [entry, "serve", root, executable], {
      detached: true,
      windowsHide: true,
      stdio: ["ignore", log, log],
      env: { ...process.env, PAKKA_CTL_LEASE: token },
    });
  } finally {
    closeSync(log);
  }
  child.on("error", () => {});
  child.unref();
  try {
    const lease = await until(
      async () => {
        if (!child.pid || child.exitCode !== null)
          throw new Error(`Driver launch failed. See ${join(root, "owner.log")}`);
        try {
          const value = JSON.parse(await readFile(cliLease(root), "utf8"));
          return value.pid === child.pid && value.token === token && value;
        } catch (error) {
          if (error.code === "ENOENT" || error instanceof SyntaxError) return null;
          throw error;
        }
      },
      "the isolated lease owner",
      22000,
    );
    return delivered({ session: root, ownerPid: lease.pid, guiPid: lease.gui.pid });
  } catch (error) {
    child.kill();
    return unknown(error.message, [join(root, "owner.log"), join(root, "native.log")]);
  }
}

async function stdinJson() {
  const chunks = [];
  let length = 0;
  for await (const chunk of process.stdin) {
    length += chunk.length;
    if (length > 28 * 1024) throw new Error("Driver request is too large");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

async function send(root, command) {
  const lease = JSON.parse(await readFile(cliLease(await realpath(root)), "utf8"));
  try {
    return await sendFrame(lease, command);
  } catch {
    return observable.has(command.op)
      ? refused("The isolated driver is unavailable")
      : unknown("The command result did not arrive. Check the isolated session before proceeding.");
  }
}

async function main([group, name, ...args]) {
  if (group === "session" && name === "launch") return launch(args[0]);
  if (group === "session" && ["relaunch", "close"].includes(name))
    return send(args[0], { op: name });
  if (group === "send" && name) return send(name, await stdinJson());
  return refused(
    "Usage: cli.mjs session launch <debug-exe> | session relaunch|close <session> | send <session> < command.json",
  );
}

const args = process.argv.slice(2);
if (args[0] === "serve") {
  await serve(args[1], args[2]);
} else {
  let response;
  try {
    response = await main(args);
  } catch (error) {
    response = refused(error.message);
  }
  process.stdout.write(`${JSON.stringify(response)}\n`);
  if (!response.ok) process.exitCode = response.outcome === "unknown" ? 2 : 1;
}
