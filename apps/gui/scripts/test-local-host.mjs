import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import { listenTestHttp } from "../../../tools/test-http.ts";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { withShellModelBrowser } from "./shell-model-browser.mjs";

const srcDir = fileURLToPath(new URL("../src", import.meta.url));
const distDir = fileURLToPath(new URL("../dist", import.meta.url));

async function loadFleetModule() {
  const bundle = await build({
    stdin: {
      contents: `
        export * from "./features/fleet/fleet-store.ts";
        export * from "./features/settings/hostRecovery.ts";
        export { describeFailure } from "./integrations/pakka/connection.ts";
        export { PocketRemoteError } from "@pakka/client/pocket";
        export * from "./features/fleet/connection-feedback.ts";
        export * from "./integrations/pakka/extensions.ts";
      `,
      resolveDir: srcDir,
      sourcefile: "local-host-test-entry.ts",
      loader: "ts",
    },
    bundle: true,
    loader: { ".css": "empty" },
    write: false,
    format: "esm",
    platform: "browser",
  });
  return import(
    "data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].text).toString("base64")
  );
}

const remoteHost = (run) =>
  withShellModelBrowser(run, {
    entry: "scripts/fixtures/remote-host.jsx",
    ready: 'window.remote?.verdict()?.includes("主机已停止")',
  });
const selectUpdate = `{
  const select = document.querySelector(".host-release-choice select");
  select.selectedIndex = 1;
  select.dispatchEvent(new Event("change", {bubbles:true}));
}`;
const settled = 'remote.button("刷新状态")?.matches(":enabled:not([aria-disabled=true])")';

test("remote upgrade: recover a lost result after reopen; only an explicit new request starts the original Session", () =>
  remoteHost(async ({ evaluate, wait }) => {
    await evaluate(`remote.drop = true; ${selectUpdate}`);
    await evaluate('remote.button("更新到所选发行…").click()');
    await wait(`remote.button("核对原操作") && ${settled}`);
    const original = await evaluate("localStorage.getItem(remote.key)");
    assert.ok(original);
    await evaluate("remote.mount()");
    await wait(`remote.calls.length === 3 && remote.button("核对原操作") && ${settled}`);
    await evaluate('remote.button("核对原操作").click()');
    await wait(`remote.calls.length >= 5 && ${settled}`);
    assert.match(await evaluate("remote.verdict()"), /未切换/);
    assert.match(await evaluate("remote.verdict()"), /预检/);
    assert.equal(await evaluate("localStorage.getItem(remote.key)"), null);
    assert.equal(await evaluate('document.querySelector(".host-release-choice select").value'), "");
    assert.deepEqual(await evaluate("remote.calls.map(c => c.op)"), [
      "status",
      "update",
      "status",
      "lookup",
      "status",
    ]);
    assert.equal(await evaluate("remote.calls[3].requestId"), original);
    await evaluate('remote.button("启动原实例…").click()');
    await wait("remote.calls.length === 6");
    const last = await evaluate("remote.calls.at(-1)");
    assert.equal(last.op, "start");
    assert.notEqual(last.requestId, original);
  }));

test("remote upgrade: refusal survives an unavailable status read without enabling stale actions", () =>
  remoteHost(async ({ evaluate, wait }) => {
    await evaluate(`remote.offline = true; ${selectUpdate}`);
    await evaluate('remote.button("更新到所选发行…").click()');
    await wait(`remote.calls.length >= 2 && ${settled}`);
    assert.match(await evaluate("remote.verdict()"), /未切换/);
    assert.equal(await evaluate('!!remote.button("启动原实例…")'), false);
    assert.ok(
      await evaluate('remote.button("更新到所选发行…").matches(":disabled,[aria-disabled=true]")'),
    );
    await evaluate('remote.button("更新到所选发行…").click()');
    assert.equal(await evaluate("localStorage.getItem(remote.key)"), null);
    await evaluate(
      'remote.offline = false; remote.state = "running"; remote.button("刷新状态").click()',
    );
    await wait(settled);
    assert.match(await evaluate("remote.verdict()"), /正在运行/);
    assert.match(await evaluate("remote.verdict()"), /未切换/);
    assert.ok(
      await evaluate('remote.button("停止此实例…").matches(":enabled:not([aria-disabled=true])")'),
    );
    assert.deepEqual(await evaluate("remote.calls.map(c => c.op)"), [
      "status",
      "update",
      "status",
      "status",
    ]);
  }));

test("remote upgrade: unconfirmed, held, unrelated and out-of-date results never release a different request", () =>
  remoteHost(async ({ evaluate, wait }) => {
    await evaluate(`localStorage.setItem(remote.key, "original"); remote.mount()`);
    await wait(`remote.calls.length >= 2 && remote.button("核对原操作") && ${settled}`);
    for (const result of [
      { phase: "accepted" },
      { phase: "unknown" },
      { phase: "failed-held" },
      { id: "other", phase: "not-activated" },
      { intent: JSON.stringify({ op: "stop" }), phase: "not-activated" },
    ]) {
      await evaluate(
        `remote.receipt = ${JSON.stringify(result)}; remote.button("核对原操作").click()`,
      );
      await wait(settled);
      assert.equal(await evaluate("localStorage.getItem(remote.key)"), "original");
      assert.equal(await evaluate('!!remote.button("启动原实例…")'), false);
      const verdict = await evaluate("remote.verdict()");
      assert.doesNotMatch(verdict, /未切换/);
      if (result.phase === "accepted") assert.match(verdict, /已接纳/);
      if (result.phase === "unknown") assert.match(verdict, /尚未确认/);
      if (result.phase === "failed-held") assert.match(verdict, /维护门禁/);
    }
    await evaluate(
      `localStorage.setItem(remote.key, "newer"); remote.receipt = {phase:"not-activated"}; remote.button("核对原操作").click()`,
    );
    await wait(settled);
    assert.equal(await evaluate("localStorage.getItem(remote.key)"), "newer");
    assert.equal(await evaluate('!!remote.button("启动原实例…")'), false);
    await evaluate('remote.receipt = {phase:"completed"}; remote.button("核对原操作").click()');
    await wait(settled);
    assert.equal(
      await evaluate("remote.calls.filter(c => c.op === 'lookup').at(-1).requestId"),
      "newer",
    );
    assert.equal(await evaluate("localStorage.getItem(remote.key)"), null);
    assert.equal(
      await evaluate("remote.calls.every(c => ['status','lookup'].includes(c.op))"),
      true,
    );
  }));

test("remote upgrade: resolving a legacy ID preserves another target and never starts on its status", () =>
  remoteHost(async ({ evaluate, wait }) => {
    await evaluate(
      `localStorage.setItem(remote.legacy, "old"); localStorage.setItem(remote.otherKey, "other"); remote.pauseStatus = true; remote.mount()`,
    );
    await wait(`remote.calls.length === 2 && remote.button("核对原操作") && ${settled}`);
    await evaluate('remote.statusTarget = "another-session"; remote.button("核对原操作").click()');
    await wait(`remote.calls.length === 4 && ${settled}`);
    // A delayed status from before lookup cannot override the failed fresh read.
    await evaluate(
      "remote.resumeStatus(); new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))",
    );
    assert.match(await evaluate("remote.verdict()"), /未切换/);
    assert.equal(await evaluate('!!remote.button("启动原实例…")'), false);
    assert.equal(await evaluate("localStorage.getItem(remote.legacy)"), null);
    assert.equal(await evaluate("localStorage.getItem(remote.otherKey)"), "other");
    assert.deepEqual(await evaluate("remote.calls.map(c => c.op)"), [
      "status",
      "status",
      "lookup",
      "status",
    ]);
    assert.equal(await evaluate("remote.calls[2].requestId"), "old");
  }));

function createMemoryStorage() {
  const map = new Map();
  return {
    map,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}

function makeMockPing(nodeId, fingerprint, displayName = "Local Pakka") {
  return {
    kind: "pakka.node.ping",
    schema: 1,
    nodeId,
    bootId: "boot_1",
    fingerprint,
    publicKey: "pub",
    signature: "sig",
    timestamp: Date.now(),
    serverId: "srv_local_1",
    displayName,
    protocol: {
      pocketVersion: 1,
      pocketMin: 1,
      pocketMax: 1,
      webuiServiceApi: 1,
      extensionRpcApi: 1,
      uiApiSupported: [1, 2],
    },
    summary: { personalMode: true, extensionCount: 0 },
  };
}

test("capability recovery preserves original task and isolates host, person and Session", async () => {
  const { saveHostRecovery, readHostRecovery, subscribeHostRecovery, clearHostRecovery } = await loadFleetModule();
  const storage = createMemoryStorage();
  const connection = { nodeId: "node-a", person: { id: "person-a" }, sessionId: "session-a" };
  const task = { feature: "conversation-profile", label: "编辑此对话配置", returnTo: { plugin: "conversation-profile", view: "edit", resource: { source: "pakka", type: "conversation", id: "original-ref" } } };
  saveHostRecovery(connection, task, storage);
  assert.deepEqual(readHostRecovery(connection, storage), task);
  for (const changed of [{ ...connection, nodeId: "node-b" }, { ...connection, person: { id: "person-b" } }, { ...connection, sessionId: "session-b" }]) assert.equal(readHostRecovery(changed, storage), null);
  const observations = [];
  const unsubscribe = subscribeHostRecovery(connection, () => observations.push(readHostRecovery(connection, storage)));
  saveHostRecovery({ ...connection, nodeId: "node-b" }, task, storage);
  assert.equal(observations.length, 0);
  saveHostRecovery(connection, { ...task, label: "新的原任务" }, storage);
  clearHostRecovery(connection, storage);
  assert.deepEqual(observations.map(value => value?.label ?? null), ["新的原任务", null]);
  unsubscribe();
  saveHostRecovery(connection, task, storage);
  assert.equal(observations.length, 2);
  assert.throws(() => saveHostRecovery(connection, { ...task, returnTo: { plugin: "", view: "" } }, storage));
});

test("local upgrade retains original receipt across window reopen and refuses replay or another Session", async () => {
  const { FleetStore } = await loadFleetModule();
  const storage = createMemoryStorage();
  let writes = 0;
  let wrongSession = true;
  const offer = {
    token: "native-plan-token",
    preview: {
      releaseId: "a".repeat(64),
      version: "0.1.0",
      sessionId: "11111111-1111-4111-8111-111111111111",
    },
  };
  const host = {
    local: {
      envInspect: async () => ({ supported: true }),
      profilesList: async () => [{ id: "profile", pakkaHome: "D:/isolated", state: "stopped" }],
      upgradePreview: async () => offer,
      upgradeApply: async () => {
        writes++;
        throw Error("TRANSPORT_OUTCOME_UNKNOWN");
      },
      upgradeStatus: async () => ({
        releaseId: offer.preview.releaseId,
        sessionId: wrongSession ? "other" : offer.preview.sessionId,
        phase: "activated",
      }),
    },
  };
  const first = new FleetStore({ kind: "tauri", host }, storage);
  await first.refreshLocalHost();
  const apply = host.local.upgradeApply;
  host.local.upgradeApply = async () => { throw Error("LOCAL_UPGRADE_BEFORE_STOP"); };
  await assert.rejects(first.applyLocalUpgrade("profile", offer), /LOCAL_UPGRADE_BEFORE_STOP/);
  assert.equal(first.localUpgradeReference("profile"), null);
  assert.equal(await first.previewLocalUpgrade("profile"), offer);
  host.local.upgradeApply = apply;
  await assert.rejects(first.applyLocalUpgrade("profile", offer));
  assert.equal(writes, 1);
  const reopened = new FleetStore({ kind: "tauri", host }, storage);
  await reopened.refreshLocalHost();
  assert.equal(reopened.localUpgradeReference("profile").releaseId, offer.preview.releaseId);
  await assert.rejects(reopened.previewLocalUpgrade("profile"));
  await assert.rejects(reopened.applyLocalUpgrade("profile", offer));
  assert.equal(writes, 1);
  await assert.rejects(reopened.queryLocalUpgrade("profile"));
  wrongSession = false;
  assert.equal((await reopened.queryLocalUpgrade("profile")).phase, "activated");
  await assert.rejects(reopened.completeLocalUpgrade("profile"));
  host.local.profilesList = async () => [{ id: "profile", pakkaHome: "D:/isolated", state: "running", sessionId: offer.preview.sessionId, runningRelease: { id: offer.preview.releaseId } }];
  await reopened.completeLocalUpgrade("profile");
  assert.equal(reopened.localUpgradeReference("profile"), null);
  assert.ok(!JSON.stringify([...storage.map.values()]).includes(offer.token));
  first.dispose();
  reopened.dispose();
});

test("startup separates an unreachable host, a late start, and a failed post-pair handshake", async () => {
  const { FleetStore } = await loadFleetModule();
  const { identity } = await import("../../../packages/fleet/test/fixtures.ts");
  const ping = identity().ping();
  const ep = "http://127.0.0.1:7940";
  const profile = {
    id: "a",
    name: "本机",
    state: "stopped",
    pakkaHome: "D:/a",
    sessionId: "session-a",
  };
  let writes = 0,
    reads = 0,
    pings = 0;
  const host = {
    local: {
      envInspect: async () => ({ supported: true }),
      profilesList: async () => {
        reads++;
        return [writes ? { ...profile, state: "running", nodeId: ping.nodeId } : profile];
      },
      startAndPair: async () => {
        if (++writes === 1) throw "TRANSPORT_OUTCOME_UNKNOWN";
        return {
          nodeId: ping.nodeId,
          fingerprint: ping.fingerprint,
          displayName: "本机",
          endpoints: [ep],
          activeEndpoint: ep,
          profile: { ...profile, state: "running", nodeId: ping.nodeId },
        };
      },
    },
    ping: async () => {
      pings++;
      throw "TRANSPORT_OUTCOME_UNKNOWN";
    },
  };
  const store = new FleetStore({ kind: "tauri", host }, createMemoryStorage(), async () => ({}));
  const profilesList = host.local.profilesList;
  host.local.profilesList = async () => {
    throw Error("INVALID_INPUT");
  };
  await assert.rejects(store.refreshLocalHost());
  assert.equal(store.snapshot().localSupported, true);
  assert.match(store.snapshot().localReadError, /刷新状态/);
  host.local.profilesList = profilesList;
  await store.refreshLocalHost();
  await assert.rejects(store.startLocalProfile("a"), /TRANSPORT/);
  assert.equal(writes, 1);
  assert.ok(reads >= 2);
  assert.equal(store.snapshot().localProfiles[0].state, "running");
  assert.match(store.snapshot().localIssue.text, /运行.*连接/);
  await assert.rejects(store.startLocalProfile("a"), /LOCAL_HANDSHAKE_FAILED/);
  assert.equal(writes, 2);
  assert.equal(store.snapshot().activeConnection, null);
  assert.match(store.snapshot().connectionError, /本机/);
  assert.doesNotMatch(store.snapshot().connectionError, /TRANSPORT|提交/);
  pings = 0;
  host.ping = async () => {
    if (++pings === 1) throw Error("TRANSPORT_OUTCOME_UNKNOWN");
    return [ping, "VerifiedMatch"];
  };
  assert.equal(await store.selectNode(ping.nodeId), true);
  assert.equal(pings, 2);
  assert.equal(writes, 2);
  assert.equal(store.snapshot().localIssue, null);
  host.parsePairUri = async () => ({
    id: "once",
    endpoints: [ep],
    fingerprint: ping.fingerprint,
    nodeId: ping.nodeId,
  });
  host.exchange = async () => {
    writes++;
  };
  host.ping = async () => {
    throw Error("UNAUTHENTICATED");
  };
  await store.parsePairUri("ignored");
  await assert.rejects(store.confirmPair("once", ep), /PAIR_HANDSHAKE_FAILED/);
  assert.equal(store.snapshot().pendingPair, null);
  assert.equal(writes, 3);
  assert.match(store.snapshot().connectionError, /授权/);
  await assert.rejects(store.startLocalProfile("a"), /UNAUTHENTICATED/);
  assert.match(store.snapshot().localIssue.text, /运行.*连接并接管.*授权/);
  host.ping = async () => {
    throw Error("leaked-credential");
  };
  await store.selectNode(ping.nodeId);
  assert.doesNotMatch(store.snapshot().connectionError, /leaked/);
  store.dispose();
});

test("native failure presentation never publishes arbitrary messages or matches embedded codes", async () => {
  const {
    describeLocalError,
    describeFailure,
    pairMessage,
    connectionMessage,
    splitLaunchLog,
    PocketRemoteError,
  } = await loadFleetModule();
  const lost = new PocketRemoteError("FORBIDDEN", "unknown", "unverified");
  assert.match(describeFailure(lost), /核对原操作.*重复/);
  assert.doesNotMatch(describeFailure(lost, "read"), /重复/);
  assert.match(
    describeFailure(new PocketRemoteError("UNSUPPORTED", "denied", "read")),
    /Pakka 版本与运行/,
  );
  const old = "Pakka WebUI\nWebUI 已启动。\n";
  const latest = "=== Pakka GUI · 本次启动 333-123456 ===\nPAKKA_STARTUP_UNCONFIRMED: 未启动";
  assert.equal(splitLaunchLog(old).attempt, null);
  assert.equal(splitLaunchLog(old + latest).attempt, "PAKKA_STARTUP_UNCONFIRMED: 未启动");
  assert.equal(splitLaunchLog(old + latest).startedAt.valueOf(), 123456);
  assert.equal(splitLaunchLog(old + "=== Pakka GUI · 本次启动 12-34 ===\n").attempt, "");
  assert.equal(splitLaunchLog(old + latest + "\n" + latest).history, old + latest + "\n");
  for (const raw of ["TRANSPORT_OUTCOME_UNKNOWN", Error("TRANSPORT_OUTCOME_UNKNOWN")]) {
    assert.match(describeFailure(raw, "read"), /重新读取/);
    assert.doesNotMatch(describeFailure(raw, "read"), /提交/);
    assert.match(describeFailure(raw), /核对.*重复/);
    assert.match(pairMessage(raw), /新链接/);
    assert.match(connectionMessage(raw, "https://private.example"), /地址和网络/);
  }
  assert.match(connectionMessage("HTTP_401"), /授权/);
  assert.match(
    describeFailure(Error("图片原文不完整或超过展开上限，请下载核对。"), "read"),
    /下载/,
  );
  assert.match(
    describeFailure(
      Error("此原 Conversation 当前不可用于通知设置，请先核对读取权限与加载状态。"),
      "read",
    ),
    /读取权限/,
  );
  assert.doesNotMatch(describeFailure(Error("配置值 sk-proj-private-value 无效")), /private-value/);
  const abort = new DOMException("cancelled", "AbortError");
  assert.match(describeFailure(abort), /核对/);
  assert.doesNotMatch(describeFailure(abort, "read"), /核对/);
  assert.match(describeFailure("HTTP_403", "read"), /权限/);
  assert.match(describeFailure(Error("HTTP_429"), "read"), /稍后/);
  assert.doesNotMatch(describeFailure(Error("错误: Bearer private-value")), /private-value/);
  assert.match(connectionMessage("VERSION_MISMATCH"), /版本/);
  assert.match(connectionMessage("登录身份已变化，请重新连接。"), /身份已变化.*重新连接/);
  assert.match(connectionMessage("Pakka 身份握手未得到确认。"), /握手.*核对/);
  assert.match(describeLocalError("LOCAL_RELEASE_INVALID"), /程序更新/);
  assert.match(
    describeFailure(Error("Pakka 服务身份已变化，原请求仍需核对。")),
    /重新连接.*原请求/,
  );
  assert.match(pairMessage("PAIR_HANDSHAKE_FAILED"), /已配对.*重新连接/);
  assert.doesNotMatch(describeFailure(Error("private-key-unknown"), "read"), /private-key/);
  assert.match(connectionMessage("FINGERPRINT_MISMATCH"), /核对指纹/);
  assert.doesNotMatch(
    connectionMessage("TRANSPORT_OUTCOME_UNKNOWN", "http://127.0.0.1:7940", false),
    /本机实例托管/,
  );
  const secret = "Bearer secret-value https://host/?token=secret";
  for (const value of [secret, new Error(secret), `LOCAL_ACTION_DECLINED ${secret}`]) {
    const shown = describeLocalError(value);
    assert.equal(typeof shown, "string");
    assert.ok(!shown.includes("secret"));
  }
  const rustErrors = fs.readFileSync(
    fileURLToPath(new URL("../../tauri/crates/host-core/src/error.rs", import.meta.url)),
    "utf8",
  );
  const codes = [...rustErrors.matchAll(/#\[error\("([^"]+)"\)\]/g)].map((m) => m[1]);
  assert.ok(codes.length > 0);
  const fallback = describeLocalError("UNRECOGNIZED_FUTURE_ERROR");
  for (const code of codes) {
    const wire = code.replace("{0}", "503");
    assert.notEqual(describeLocalError(wire), fallback, `unclassified Rust error: ${wire}`);
  }
  assert.match(describeLocalError("TRANSPORT_OUTCOME_UNKNOWN"), /核对/);
  assert.match(describeLocalError("HTTP_503"), /503/);
  assert.match(describeLocalError("LOCAL_WRITER_LEGACY_39532"), /39532.*pakka recover writer/);
  const busy = describeLocalError("LOCAL_WRITER_ACTIVE_39532");
  assert.match(busy, /39532.*复用/);
  assert.match(busy, /运行中.*连接/);
  assert.match(busy, /停止.*退出.*核对/);
  assert.doesNotMatch(busy, /--confirm/);
  assert.equal(describeLocalError("LOCAL_WRITER_LEGACY_39532 secret"), fallback);
  assert.ok(!describeLocalError("HTTP_503 arbitrary-secret").includes("arbitrary-secret"));
});

test("FleetStore local supervision: start, auto-select, declined stop preserves live connection, graceful stop, and TOFU mismatch", async () => {
  const { FleetStore, attachPakkaExtensions, describeLocalError } = await loadFleetModule();
  assert.equal(describeLocalError(new Error("LOCAL_ACTION_DECLINED")), null);
  assert.match(describeLocalError(new Error("LOCAL_STOP_UNSUPPORTED")) ?? "", /外部启动/);

  const NODE_ID = "node_" + "L".repeat(22);
  const FP = "ed25519-sha256:" + "1".repeat(64);
  let profileState = "needs_init";
  let declineNextStop = true;
  let finishStop;
  let failDiscovery;
  let discoveryCalls = 0;
  let mismatchNextStart = false;
  const startCalls = [];
  const liveLogins = new Set(["other-device"]);
  let localLogin;
  let issued = 0;

  const makeSnap = () => ({
    id: "default",
    name: "默认本机实例",
    pakkaHome: "D:/LocalPakka",
    builtin: true,
    state: profileState,
    configuredTarget: profileState === "needs_init" ? null : "D:/Workspace",
    releaseId: "rel-2026-12",
    releaseValid: true,
    pid: profileState === "running" ? 4242 : null,
    origin: profileState === "running" ? "http://127.0.0.1:18854" : null,
    nodeId: profileState === "running" ? NODE_ID : null,
    fingerprint: profileState === "running" ? FP : null,
    sessionId: "11111111-2222-3333-4444-555555555555",
    canGracefulStop: true,
    blockerDetail: null,
    logPath: "D:/LocalPakka/logs/gui-host.log",
  });

  const host = {
    local: {
      envInspect: async () => ({
        supported: true,
        config: { nodePath: null, cliEntryPath: null },
        resolvedNodePath: process.execPath,
        nodeVersion: process.version,
        resolvedGlobalCliPath: "D:/cli/main.js",
        diagnostic: null,
      }),
      envConfigure: async (config) => ({
        supported: true,
        config,
        resolvedNodePath: config.nodePath ?? process.execPath,
        nodeVersion: process.version,
        resolvedGlobalCliPath: config.cliEntryPath ?? "D:/cli/main.js",
        diagnostic: null,
      }),
      profilesList: async () => [makeSnap()],
      profileSave: async (input) => ({
        ...makeSnap(),
        id: input.id ?? "custom-1",
        name: input.name,
        pakkaHome: input.pakkaHome,
        builtin: false,
      }),
      profileRemove: async () => {},
      startAndPair: async (id, initialCwd) => {
        startCalls.push({ id, initialCwd });
        if (mismatchNextStart) {
          throw new Error("FINGERPRINT_MISMATCH");
        }
        if (profileState === "needs_init" && !initialCwd) {
          throw new Error("LOCAL_NEEDS_INITIAL_CWD");
        }
        if (!localLogin) {
          localLogin = `native-${++issued}`;
          liveLogins.add(localLogin);
        }
        profileState = "running";
        return {
          profile: makeSnap(),
          action: "spawned",
          paired: true,
          nodeId: NODE_ID,
          displayName: "Local Workstation",
          fingerprint: FP,
          activeEndpoint: "http://127.0.0.1:18854",
          endpoints: ["http://127.0.0.1:18854"],
        };
      },
      stop: async () => {
        await new Promise((resolve) => {
          finishStop = resolve;
        });
        if (declineNextStop) {
          throw new Error("LOCAL_ACTION_DECLINED");
        }
        profileState = "stopped";
        return makeSnap();
      },
      readLogs: async () => "Pakka WebUI started cleanly\n",
      pickDirectory: async () => "D:/SelectedWorkspace",
    },
    approveEndpoint: async () => {},
    ping: async () => [makeMockPing(NODE_ID, FP, "Local Workstation"), "VerifiedMatch"],
    parsePairUri: async () => {
      throw new Error("unused");
    },
    previewCapture: async () => {
      throw new Error("unused");
    },
    exchange: async () => {},
    request: async (_nodeId, _method, reqPath) => {
      if (reqPath === "/pakka-webui/modpack") {
        const body = JSON.stringify({
          kind: "pakka.modpack",
          schema: 1,
          nodeId: NODE_ID,
          serverId: "srv_local_1",
          uiRuntime: "react19-astryx0.7.15",
          extensions: [],
        });
        return { status: 200, bytes: new TextEncoder().encode(body) };
      }
      return { status: 200, bytes: new TextEncoder().encode("{}") };
    },
    fetchAsset: async () => ({ status: 404, bytes: new Uint8Array() }),
    stream: async () => {},
    shareDrain: async () => [],
    shareAck: async () => {},
    revoke: async () => {
      localLogin = undefined;
    },
    approveRotation: async () => {},
  };

  const storage = createMemoryStorage();
  let disposedCount = 0;
  const mockConnect = async (_ep, signal, _onFail, { nodeId, nodeName, isStopping }) => {
    signal.addEventListener(
      "abort",
      () => {
        disposedCount += 1;
      },
      { once: true },
    );
    return {
      identity: `${nodeId}:srv_local_1:owner`,
      serverId: "srv_local_1",
      sessionId: "11111111-2222-3333-4444-555555555555",
      nodeId,
      nodeName,
      person: { id: "owner", name: "Owner", role: "owner" },
      signal,
      isStopping,
      extensions: {
        list: async () => {
          discoveryCalls += 1;
          if (discoveryCalls === 1)
            await new Promise((_, reject) => {
              failDiscovery = reject;
            });
          throw new Error("WebUI operation outcome unconfirmed");
        },
      },
      services: { request: async () => ({ kind: "ok" }) },
      workbench: {
        request: async ({ op }) => {
          if (op === "session.logout") {
            assert.equal(signal.aborted, false);
            assert.ok(liveLogins.delete(localLogin));
            return { kind: "updated" };
          }
          return { kind: "list", navigation: [] };
        },
      },
    };
  };

  const store = new FleetStore({ kind: "tauri", host }, storage, mockConnect);
  await store.refreshLocalHost();
  assert.equal(store.snapshot().localSupported, true);
  assert.equal(store.snapshot().localProfiles.length, 1);
  assert.equal(store.snapshot().localProfiles[0].state, "needs_init");
  assert.ok(store.snapshot().localProfilesObservedAt > 0);
  const observed = store.snapshot().localProfilesObservedAt;
  const listProfiles = host.local.profilesList;
  host.local.profilesList = async () => { throw new Error("TRANSPORT_OUTCOME_UNKNOWN"); };
  await assert.rejects(store.refreshLocalHost(), /TRANSPORT_OUTCOME_UNKNOWN/);
  assert.equal(store.snapshot().localProfiles.length, 1, "failed read preserves previous observation");
  assert.equal(store.snapshot().localProfilesObservedAt, observed);
  assert.equal(store.snapshot().localProfilesStale, true);
  assert.match(store.snapshot().localReadError, /刷新状态/);
  host.local.profilesList = listProfiles;
  await store.refreshLocalHost();
  assert.equal(store.snapshot().localProfilesStale, false);
  assert.equal(store.snapshot().localReadError, null);

  await assert.rejects(() => store.startLocalProfile("default"), /LOCAL_NEEDS_INITIAL_CWD/);

  const picked = await store.pickLocalDirectory("选择目录");
  assert.equal(picked, "D:/SelectedWorkspace");

  const started = await store.startLocalProfile("default", picked);
  assert.equal(started.nodeId, NODE_ID);
  assert.deepEqual(startCalls.at(-1), { id: "default", initialCwd: "D:/SelectedWorkspace" });
  assert.equal(store.snapshot().activeNodeId, NODE_ID);
  assert.ok(store.snapshot().activeConnection);

  for (const val of storage.map.values()) {
    assert.ok(!val.includes("Bearer") && !val.includes("secret"));
  }

  const notices = [];
  const window = new EventTarget();
  window.setInterval = () => 1;
  window.clearInterval = () => {};
  Object.assign(globalThis, { window, document: { visibilityState: "visible" } });
  const attached = attachPakkaExtensions(store.snapshot().activeConnection, {
    notice: (notice) => {
      notices.push(notice);
      return String(notices.length);
    },
    dismiss() {},
  });
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  try {
    window.dispatchEvent(new Event("focus"));
    await settle();
    assert.equal(discoveryCalls, 1);
    const declined = store.stopLocalProfile("default");
    window.dispatchEvent(new Event("focus"));
    failDiscovery(new Error("WebUI operation outcome unconfirmed"));
    await settle();
    assert.equal(discoveryCalls, 1, "focus while waiting to stop must not start another discovery");
    assert.deepEqual(
      notices,
      [],
      "an in-flight discovery is not reported as a failure during stop",
    );
    finishStop();
    await assert.rejects(declined, /LOCAL_ACTION_DECLINED/);
    assert.ok(store.snapshot().activeConnection, "live connection preserved when stop is declined");
    assert.equal(disposedCount, 0);
    window.dispatchEvent(new Event("focus"));
    await settle();
    assert.equal(discoveryCalls, 2, "discovery resumes after a cancelled stop");
    assert.match(notices.at(-1)?.message ?? "", /插件发现/);
  } finally {
    attached.dispose();
    delete globalThis.window;
    delete globalThis.document;
  }

  declineNextStop = false;
  const stopping = store.stopLocalProfile("default");
  finishStop();
  const stoppedSnap = await stopping;
  assert.equal(stoppedSnap.state, "stopped");
  assert.equal(store.snapshot().activeConnection, null);
  assert.equal(disposedCount, 1);

  profileState = "running";
  await store.refreshLocalHost();
  await store.startLocalProfile("default");
  await store.logoutNode(NODE_ID);
  assert.deepEqual([...liveLogins], ["other-device"]);
  await store.startLocalProfile("default");
  assert.deepEqual([...liveLogins], ["other-device", "native-2"]);
  mismatchNextStart = true;
  await assert.rejects(() => store.startLocalProfile("default"), /FINGERPRINT_MISMATCH/);
  assert.equal(store.snapshot().tofuAlert?.nodeId, NODE_ID);

  const browserStore = new FleetStore(
    { kind: "browser", host: { ...host, local: undefined } },
    createMemoryStorage(),
    mockConnect,
  );
  await browserStore.refreshLocalHost();
  assert.equal(browserStore.snapshot().localSupported, false);

  store.dispose();
  browserStore.dispose();
});

function findChromium() {
  const candidates = [
    process.env.CHROME_PATH,
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/usr/bin/google-chrome",
  ].filter(Boolean);
  return candidates.find((p) => fs.existsSync(p)) ?? null;
}

test("Real Chromium E2E: production dist renders desktop local launcher, initialCwd picker, gate alerts, and zero mobile overflow", async (t) => {
  const chromePath = findChromium();
  assert.ok(chromePath, "Chromium/Edge binary required for real browser E2E");
  assert.ok(fs.existsSync(path.join(distDir, "index.html")), "dist/index.html must be built");

  const mime = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".svg": "image/svg+xml",
    ".json": "application/json; charset=utf-8",
  };
  const server = http.createServer((req, res) => {
    const cleanUrl = (req.url || "/").split("?")[0];
    const rel = cleanUrl === "/" ? "/index.html" : cleanUrl;
    const full = path.resolve(distDir, "." + rel);
    if (
      !full.startsWith(path.resolve(distDir)) ||
      !fs.existsSync(full) ||
      fs.statSync(full).isDirectory()
    ) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { "Content-Type": mime[path.extname(full)] ?? "application/octet-stream" });
    fs.createReadStream(full).pipe(res);
  });
  const port = await listenTestHttp(server);
  t.after(() => server.close());

  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), "pakka-local-ui-e2e-"));
  const proc = spawn(
    chromePath,
    [
      "--headless=new",
      "--disable-gpu",
      "--no-first-run",
      "--no-default-browser-check",
      "--remote-debugging-port=0",
      `--user-data-dir=${profileDir}`,
      "about:blank",
    ],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
  t.after(() => {
    proc.kill();
    try {
      fs.rmSync(profileDir, { recursive: true, force: true });
    } catch {}
  });

  const wsUrl = await new Promise((resolve, reject) => {
    let stderr = "";
    const timer = setTimeout(
      () => reject(new Error("Timed out waiting for DevTools: " + stderr)),
      15000,
    );
    proc.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
      const m = stderr.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (m) {
        clearTimeout(timer);
        resolve(m[1]);
      }
    });
  });

  const browserWs = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    browserWs.onopen = resolve;
    browserWs.onerror = reject;
  });
  t.after(() => browserWs.close());

  let msgId = 0;
  const pending = new Map();
  browserWs.onmessage = (ev) => {
    const data = JSON.parse(String(ev.data));
    if (data.id && pending.has(data.id)) {
      const { resolve, reject } = pending.get(data.id);
      pending.delete(data.id);
      if (data.error) reject(new Error(data.error.message));
      else resolve(data.result);
    }
  };
  const send = (method, params = {}, sessionId = undefined) =>
    new Promise((resolve, reject) => {
      const id = ++msgId;
      pending.set(id, { resolve, reject });
      browserWs.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });

  const { targetId } = await send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
  await send("Page.enable", {}, sessionId);
  await send("Runtime.enable", {}, sessionId);

  const initScript = `(function installMockTauri() {
    const NODE_ID = "node_" + "D".repeat(22);
    const FP = "ed25519-sha256:" + "d".repeat(64);
    const state = {
      defaultState: "needs_init",
      startedCwd: null,
    };
    window.__E2E_LOCAL__ = state;
    const profiles = () => [
      {
        id: "default",
        name: "默认本机实例",
        pakkaHome: "C:/Users/dev/.pakka",
        builtin: true,
        state: state.defaultState,
        configuredTarget: state.startedCwd,
        releaseId: "2026.12.0",
        releaseValid: true,
        pid: state.defaultState === "running" ? 9090 : null,
        origin: state.defaultState === "running" ? "http://127.0.0.1:18854" : null,
        nodeId: state.defaultState === "running" ? NODE_ID : null,
        fingerprint: state.defaultState === "running" ? FP : null,
        sessionId: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
        canGracefulStop: true,
        blockerDetail: null,
        logPath: "C:/Users/dev/.pakka/logs/gui-host.log",
      },
      {
        id: "held",
        name: "恢复核对实例",
        pakkaHome: "C:/Users/dev/.pakka-restore",
        builtin: false,
        state: "blocked_recovery_hold",
        configuredTarget: "D:/ProjectB",
        releaseId: null,
        releaseValid: null,
        pid: null,
        origin: null,
        nodeId: null,
        fingerprint: null,
        sessionId: "99999999-8888-7777-6666-555555555555",
        canGracefulStop: false,
        blockerDetail:
          "工作区处于恢复待核对状态（Session 99999999-8888-7777-6666-555555555555）；请运行 pakka restore --resume 核对。",
        logPath: "C:/Users/dev/.pakka-restore/logs/gui-host.log",
      },
    ];
    window.__TAURI_INTERNALS__ = {
      transformCallback: () => 1,
      unregisterCallback: () => {},
      invoke: async (cmd, args = {}) => {
        if (cmd === "gui_local_env_inspect") {
          return {
            supported: true,
            config: { nodePath: null, cliEntryPath: null },
            resolvedNodePath: "C:/Program Files/nodejs/node.exe",
            nodeVersion: "v24.11.0",
            resolvedGlobalCliPath: "C:/npm/@pakka/cli/dist/main.js",
            diagnostic: null,
          };
        }
        if (cmd === "gui_local_profiles_list") return profiles();
        if (cmd === "gui_local_pick_directory") return "D:/Projects/demo-workspace";
        if (cmd === "gui_local_read_logs") return "WebUI 已启动。\\n=== Pakka GUI · 本次启动 114-1797070000000 ===\\nPAKKA_WRITER_EXITED: 进程 41532 已退出。";
        if (cmd === "gui_local_start_and_pair") {
          if (state.defaultState === "stopped") throw "LOCAL_WRITER_EXITED_41532";
          state.defaultState = "running";
          state.startedCwd = args.initialCwd ?? null;
          return {
            profile: profiles()[0],
            action: "spawned",
            paired: true,
            nodeId: NODE_ID,
            displayName: "Local Workstation",
            fingerprint: FP,
            activeEndpoint: "http://127.0.0.1:18854",
            endpoints: ["http://127.0.0.1:18854"],
          };
        }
        if (cmd === "gui_local_stop") {
          state.defaultState = "stopped";
          return profiles()[0];
        }
        if (cmd === "gui_share_drain") return [];
        if (cmd === "gui_ping_node") {
          return [
            {
              kind: "pakka.node.ping",
              schema: 1,
              nodeId: NODE_ID,
              bootId: "b1",
              fingerprint: FP,
              publicKey: "pk",
              signature: "sig",
              timestamp: Date.now(),
              serverId: "srv_1",
              displayName: "Local Workstation",
              protocol: {
                pocketVersion: 1,
                pocketMin: 1,
                pocketMax: 1,
                webuiServiceApi: 1,
                extensionRpcApi: 1,
                uiApiSupported: [1, 2],
              },
              summary: { personalMode: true, extensionCount: 0 },
            },
            "VerifiedMatch",
          ];
        }
        if (cmd === "gui_native_request") {
          const enc = (obj) => ({
            status: 200,
            bytes: Array.from(new TextEncoder().encode(JSON.stringify(obj))),
          });
          if (args.path === "/pakka-webui/modpack") {
            return enc({
              kind: "pakka.modpack",
              schema: 1,
              nodeId: NODE_ID,
              serverId: "srv_1",
              uiRuntime: "react19-astryx0.7.15",
              extensions: [],
            });
          }
          return enc({ error: "unmocked_rpc" });
        }
        return null;
      },
    };
  })();`;

  await send("Page.addScriptToEvaluateOnNewDocument", { source: initScript }, sessionId);
  await send(
    "Emulation.setDeviceMetricsOverride",
    { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false },
    sessionId,
  );
  await send("Page.navigate", { url: `http://127.0.0.1:${port}/` }, sessionId);

  const evalJs = async (expression) => {
    const res = await send(
      "Runtime.evaluate",
      { expression, awaitPromise: true, returnByValue: true },
      sessionId,
    );
    if (res.exceptionDetails) {
      throw new Error("Page eval error: " + JSON.stringify(res.exceptionDetails));
    }
    return res.result.value;
  };

  const homeReady = await evalJs(`
    new Promise((resolve, reject) => {
      const deadline = Date.now() + 8000;
      const tick = () => {
        const text = document.body?.innerText || "";
        if (text.includes("在本机启动 Pakka") && text.includes("本机实例托管")) {
          resolve(true);
          return;
        }
        if (Date.now() > deadline) {
          reject(new Error("Home local CTA did not appear: " + text.slice(0, 300)));
          return;
        }
        setTimeout(tick, 50);
      };
      tick();
    })
  `);
  assert.equal(homeReady, true);

  await send(
    "Emulation.setDeviceMetricsOverride",
    { width: 1130, height: 692, deviceScaleFactor: 1, mobile: false },
    sessionId,
  );
  const modalCheck = await evalJs(`
    (async () => {
      const btn = [...document.querySelectorAll("button")].find((b) => b.textContent?.includes("在本机启动 Pakka"));
      const waitFor = async (step, find) => {
        const deadline = performance.now() + 8000;
        while (performance.now() < deadline) {
          const result = find();
          if (result) return result;
          await new Promise(r => setTimeout(r, 50));
        }
        throw new Error("Timed out waiting for " + step);
      };
      btn.click();
      const dialog = await waitFor("LocalHostModal to open", () =>
        document.querySelector("dialog[open][aria-label='本机 Pakka 实例托管']"));
      const enabled = label => [...dialog.querySelectorAll("button:enabled")].find(b => b.textContent?.includes(label));
      const startBtn = await waitFor("initial workspace action", () => enabled("选工作目录并启动"));
      const text = dialog.innerText;
      if (!text.includes("Node.js v24.11.0")) throw new Error("Missing Node version: " + text);
      if (!text.includes("恢复待核对")) throw new Error("Missing recovery hold badge");
      if (!text.includes("99999999-8888-7777-6666-555555555555")) throw new Error("Missing blocked sessionId");

      const rect = startBtn.getBoundingClientRect();
      const startReachable = startBtn.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
      startBtn.click();
      const pickBtn = await waitFor("initial directory picker", () => enabled("浏览文件夹"));
      pickBtn.click();
      const confirmBtn = await waitFor("selected workspace and confirmation", () =>
        dialog.querySelector(".fleet-local-init-box input")?.value === "D:/Projects/demo-workspace" &&
        enabled("确认启动并连接"));
      confirmBtn.click();
      await waitFor("launch result and running profile", () =>
        window.__E2E_LOCAL__.defaultState === "running" &&
        dialog.innerText.includes("运行中 · PID 9090") && enabled("优雅停止"));

      return {
        startReachable,
        startedCwd: window.__E2E_LOCAL__.startedCwd,
        runningBadge: dialog.innerText.includes("运行中 · PID 9090"),
        overflowDesktop: document.documentElement.scrollWidth > window.innerWidth,
      };
    })()
  `);
  assert.equal(modalCheck.startedCwd, "D:/Projects/demo-workspace");
  assert.equal(modalCheck.runningBadge, true);
  assert.equal(modalCheck.overflowDesktop, false);
  assert.equal(modalCheck.startReachable, true, "start is reachable in the initial desktop view");
  await send(
    "Emulation.setDeviceMetricsOverride",
    { width: 390, height: 650, deviceScaleFactor: 1, mobile: true },
    sessionId,
  );
  const feedback = await evalJs(`
    (async () => {
      const dialog = document.querySelector("dialog[open]");
      const waitFor = async find => {
        for (let i = 0; i < 80; i++) {
          const item = find();
          if (item) return item;
          await new Promise(r => setTimeout(r, 50));
        }
        throw Error("Missing local action: " + dialog.innerText.slice(0, 400));
      };
      for (const action of ["优雅停止", "启动并连接"]) {
        const button = await waitFor(() => [...dialog.querySelectorAll("button")].find(b => b.textContent === action && !b.disabled));
        button.scrollIntoView({ block: "center" });
        button.click();
      }
      const alert = await waitFor(() => [...dialog.querySelectorAll('[role="alert"]')].find(a => a.innerText.includes("41532")));
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      const visible = el => {
        const rect = el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
      };
      const button = label => [...dialog.querySelectorAll("button")].find(b => b.textContent === label);
      const result = {
        visible: visible(alert),
        canContinue: visible(button("启动并连接")),
        text: dialog.innerText,
      };
      button("运行日志").click();
      await waitFor(() => dialog.innerText.includes("进程 41532 已退出。"));
      result.log = dialog.innerText;
      button("启动并连接").click();
      await waitFor(() => [...dialog.querySelectorAll('[role="alert"]')].find(a => a.innerText.includes("41532")));
      result.afterRetry = dialog.innerText;
      return result;
    })()
  `);
  assert.match(feedback.text, /启动并连接/);
  assert.equal(feedback.visible, true, "the user sees the next step after declining recovery");
  assert.equal(feedback.canContinue, true);
  assert.doesNotMatch(feedback.text, /初始工作区/);
  assert.match(feedback.log, /最近一次启动/);
  assert.doesNotMatch(feedback.log, /WebUI 已启动|114-1797070000000/);
  assert.doesNotMatch(
    feedback.afterRetry,
    /最近一次启动/,
    "an old log must not describe the new attempt",
  );

  for (const width of [390, 320]) {
    await send(
      "Emulation.setDeviceMetricsOverride",
      { width, height: 844, deviceScaleFactor: 2, mobile: true },
      sessionId,
    );
    const overflow = await evalJs(`
      new Promise((r) => setTimeout(() => {
        r(document.documentElement.scrollWidth > window.innerWidth);
      }, 80))
    `);
    assert.equal(overflow, false, `no horizontal overflow at ${width}px`);
  }
});
