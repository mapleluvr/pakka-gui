import { createHash, generateKeyPairSync, randomBytes, randomUUID, sign } from "node:crypto";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { once } from "node:events";
import type { TestContext } from "node:test";

export const secret = () => randomBytes(32).toString("base64url");
export const digest = (data: string | Uint8Array) =>
  createHash("sha256").update(data).digest("hex");
export function identity() {
  const key = generateKeyPairSync("ed25519");
  const der = key.publicKey.export({ type: "spki", format: "der" });
  const hash = Buffer.from(digest(der), "hex");
  const state = {
    nodeId: "node_" + hash.subarray(0, 16).toString("base64url"),
    bootId: randomUUID(),
    fingerprint: "ed25519-sha256:" + hash.toString("hex"),
  };
  return Object.assign(state, {
    ping(nodeId = state.nodeId) {
      const timestamp = Date.now();
      return {
        kind: "pakka.node.ping",
        schema: 1,
        nodeId,
        bootId: state.bootId,
        serverId: state.bootId,
        displayName: "测试",
        timestamp,
        publicKey: der.toString("base64"),
        fingerprint: state.fingerprint,
        signature: sign(
          null,
          Buffer.from(`pakka-ping-v1\n${nodeId}\n${state.bootId}\n${timestamp}`),
          key.privateKey,
        ).toString("base64url"),
        protocol: {
          pocketVersion: 3,
          pocketMin: 3,
          pocketMax: 3,
          webuiServiceApi: 1,
          extensionRpcApi: 1,
          uiApiSupported: [1, 2],
        },
        summary: { personalMode: true, extensionCount: 3 },
      };
    },
  });
}
export async function server(
  t: TestContext,
  handle: (req: IncomingMessage, res: ServerResponse) => void,
) {
  const http = createServer(handle);
  http.listen(0, "127.0.0.1");
  await once(http, "listening");
  t.after(
    () =>
      new Promise<void>((resolve) => {
        http.close(() => resolve());
        http.closeAllConnections();
      }),
  );
  const addr = http.address();
  if (!addr || typeof addr === "string") throw Error("unexpected address");
  return `http://127.0.0.1:${addr.port}`;
}
export function asset(path: string, source: string) {
  return {
    path,
    sha256: digest(source),
    bytes: Buffer.byteLength(source),
    contentType: "text/javascript",
  };
}
export function entry(uiApi = 2) {
  const js = asset("dist/entry.js", "export default 1");
  return {
    id: "example",
    version: "1.0",
    generation: "g1",
    enabled: true,
    state: "ready",
    facets: {
      backend: true,
      agent: false,
      client: false,
      webui: {
        uiApi,
        runtime: "react19-astryx0.7.15",
        entryAsset: js.path,
        styleAssets: [],
        bundleSha256: js.sha256,
        assets: [js],
      },
    },
    interfaces: [],
  };
}
export function manifest(extensions: unknown[]) {
  const { nodeId, bootId } = identity();
  return { kind: "pakka.node.modpack", schema: 1, nodeId, bootId, serverId: bootId, extensions };
}
