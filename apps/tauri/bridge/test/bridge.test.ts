import test from "node:test";
import assert from "node:assert/strict";
import { createBrowserFallbackHost, createTauriNativeHost } from "../src/index.ts";
test("native IPC references node and never requests the credential", async () => {
  const calls: unknown[] = [];
  const host = createTauriNativeHost({
    async invoke<T>(name: string, args: Record<string, unknown>): Promise<T> {
      calls.push([name, args]);
      return { status: 201, bytes: [123, 125] } as T;
    },
  });
  const r = await host.request("node_A", "POST", "/resource", "{}");
  assert.deepEqual(calls, [
    ["gui_native_request", { nodeId: "node_A", method: "POST", path: "/resource", body: "{}" }],
  ]);
  assert.equal(r.status, 201);
  assert.deepEqual(r.bytes, new Uint8Array([123, 125]));
});
test("browser authentication is private to a host instance", async () => {
  const host = createBrowserFallbackHost();
  await assert.rejects(host.request("unknown", "GET", "/resource"));
  assert.deepEqual(await host.shareDrain(), []);
});
