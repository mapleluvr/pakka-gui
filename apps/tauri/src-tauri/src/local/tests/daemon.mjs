import http from "node:http";
import { createPrivateKey, createPublicKey, createHash, randomBytes, sign } from "node:crypto";
import { mkdirSync, writeFileSync, readFileSync, existsSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
const home = process.env.PAKKA_HOME;
const data = join(home, "custom-data");
writeFileSync(join(home, "maintenance-target.json"), JSON.stringify({ version: 1, dataDir: data }));
mkdirSync(join(data, "pair-control"), { recursive: true, mode: 0o700 });
const controlSecret = randomBytes(32).toString("base64url"),
  bootId = "boot-" + randomBytes(8).toString("hex"),
  token = "t".repeat(32),
  bearer = "b".repeat(43);
const privateKey = createPrivateKey({
  key: Buffer.from("302e020100300506032b657004220420" + "07".repeat(32), "hex"),
  format: "der",
  type: "pkcs8",
});
const publicKey = createPublicKey(privateKey);
const der = publicKey.export({ type: "spki", format: "der" }),
  digest = createHash("sha256").update(der).digest();
const nodeId = "node_" + digest.subarray(0, 16).toString("base64url"),
  fingerprint = "ed25519-sha256:" + digest.toString("hex");
let origin,
  controlOrigin,
  pairs = 0,
  ready = false,
  stopping = false,
  pairAttempts = 0;
function ping() {
  const timestamp = Date.now();
  return {
    kind: "pakka.node.ping",
    schema: 1,
    nodeId,
    bootId,
    serverId: bootId,
    displayName: "Mock daemon",
    fingerprint,
    publicKey: der.toString("base64"),
    timestamp,
    signature: sign(
      null,
      Buffer.from(`pakka-ping-v1\n${nodeId}\n${bootId}\n${timestamp}`),
      privateKey,
    ).toString("base64url"),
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
const reply = (res, status, value = {}) =>
  res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(value));
const server = http.createServer(async (req, res) => {
  if (req.url === "/pakka-webui/ping") return reply(res, 200, ping());
  if (req.url === "/pakka-webui/token-exchange") {
    let body = "";
    for await (const chunk of req) body += chunk;
    if (JSON.parse(body).token !== token) return reply(res, 403);
    return reply(res, 200, {
      kind: "pakka.token.issued",
      nodeId,
      fingerprint,
      sessionToken: bearer,
      expiresAt: Date.now() + 3600000,
    });
  }
  if (req.url === "/probe")
    return reply(res, req.headers.authorization === `Bearer ${bearer}` ? 200 : 401, {
      pairs,
      cwd: process.cwd(),
      args: process.argv.slice(2),
      release: process.env.PAKKA_RELEASE_ID,
    });
  reply(res, 404);
});
const control = http.createServer((req, res) => {
  if (
    req.headers["x-pakka-pair-control"] !== controlSecret ||
    req.headers.origin ||
    req.headers.authorization ||
    req.headers.host !== new URL(controlOrigin).host
  )
    return reply(res, 403);
  const legacy = existsSync(join(home, "legacy"))
    ? Number(readFileSync(join(home, "legacy"), "utf8"))
    : 0;
  if (legacy && req.url !== "/pakka-webui/pair-codes") return reply(res, legacy);
  const effectiveOrigin = existsSync(join(home, "use-localhost"))
    ? `http://localhost:${new URL(origin).port}`
    : origin;
  if (
    req.url === "/pakka-webui/local-status" &&
    (!ready || existsSync(join(home, "force-opening")))
  )
    return reply(res, 503, { error: "OPENING" });
  if (req.url === "/pakka-webui/local-status")
    return reply(res, 200, {
      pid: process.pid,
      nodeId,
      bootId,
      fingerprint,
      origin: effectiveOrigin,
      endpoints: [effectiveOrigin],
      sessionId: "original",
      phase: stopping ? "stopping" : "ready",
    });
  if (req.url === "/pakka-webui/pair-codes") {
    if (stopping) return reply(res, 503);
    if (++pairAttempts < 3) return reply(res, 503);
    pairs++;
    return reply(res, 200, {
      uri: `pakka://pair?v=1&node=${nodeId}&fp=${fingerprint}&token=${token}&ep=${encodeURIComponent(effectiveOrigin)}`,
    });
  }
  if (req.url === "/pakka-webui/local-stop") {
    stopping = true;
    reply(res, 200, { kind: "pakka.local.stopping", schema: 1, pid: process.pid, bootId });
    setTimeout(() => {
      server.close();
      server.closeAllConnections();
      setTimeout(() => {
        if (!existsSync(join(home, "fail-shutdown"))) {
          writeFileSync(join(home, "writer-released"), String(process.pid));
          unlinkSync(join(data, "pair-control/active.json"));
        } else {
          writeFileSync(
            join(data, "pair-control/active.json"),
            JSON.stringify({
              port: control.address().port,
              secret: controlSecret,
              phase: "shutdown_unconfirmed",
            }),
            { mode: 0o600 },
          );
        }
        control.close();
        control.closeAllConnections();
      }, 180);
    }, 30);
    return;
  }
  reply(res, 404);
});
// Reserve the Session before either listener, as the launcher does on first boot.
writeFileSync(
  join(data, "launcher-state.json"),
  JSON.stringify({
    version: 1,
    phase: "opening",
    sessionId: "original",
  }),
);
await new Promise((resolve) => setTimeout(resolve, 450));
server.listen(0, "127.0.0.1", () => {
  origin = `http://127.0.0.1:${server.address().port}`;
  control.listen(0, "127.0.0.1", () => {
    controlOrigin = `http://127.0.0.1:${control.address().port}`;
    writeFileSync(
      join(data, "launcher-state.json"),
      JSON.stringify({
        version: 1,
        phase: "opening",
        sessionId: "original",
        port: server.address().port,
      }),
    );
    // Mirror Windows writeExclusive: 0-byte file exists briefly before ACL + JSON flush.
    writeFileSync(join(data, "pair-control/active.json"), "", { mode: 0o600 });
    if (process.platform === "win32") {
      // An elevated Windows process may create files owned by Administrators.
      // Match Runtime writeExclusive: initialize the file itself before publication.
      execFileSync(
        "pwsh",
        [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          [
            "$ErrorActionPreference='Stop'",
            "$me=[System.Security.Principal.WindowsIdentity]::GetCurrent().User",
            "$acl=[System.Security.AccessControl.FileSecurity]::new()",
            "$acl.SetOwner($me)",
            "$acl.SetAccessRuleProtection($true,$false)",
            "foreach($sid in @($me,[System.Security.Principal.SecurityIdentifier]::new('S-1-5-18'))){$acl.AddAccessRule([System.Security.AccessControl.FileSystemAccessRule]::new($sid,'FullControl','Allow'))}",
            "Set-Acl -LiteralPath $env:PAKKA_TEST_CONTROL_FILE -AclObject $acl",
          ].join(";"),
        ],
        {
          env: { ...process.env, PAKKA_TEST_CONTROL_FILE: join(data, "pair-control/active.json") },
          windowsHide: true,
          stdio: "pipe",
        },
      );
    }
    setTimeout(() => {
      writeFileSync(
        join(data, "pair-control/active.json"),
        JSON.stringify({ port: control.address().port, secret: controlSecret }),
        { mode: 0o600 },
      );
    }, 220);
    setTimeout(() => {
      ready = true;
      writeFileSync(
        join(data, "launcher-state.json"),
        JSON.stringify({
          version: 1,
          phase: "ready",
          sessionId: "original",
          port: server.address().port,
        }),
      );
    }, 400);
    console.log("mock-ready");
    writeFileSync(
      join(home, "launch.json"),
      JSON.stringify({ version: 1, config: { kind: "local", cwd: process.cwd() } }),
    );
  });
});
// Bound lifetime for failed tests; supervisor itself never kills a daemon.
setTimeout(() => process.exit(0), 180000).unref();
