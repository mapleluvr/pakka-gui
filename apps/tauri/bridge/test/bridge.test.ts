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
  const identity = { personId: "p", serverId: "s" };
  const r = await host.request("node_A", "POST", "/resource", "{}", identity);
  const asset = "/pakka-webui/ext-assets/book/index.js";
  await host.fetchAsset("node_A", asset, identity);
  for (const key of ["Authorization", "cookie"]) {
    await assert.rejects(
      async () => host.fetchAsset("node_A", asset, { ...identity, [key]: "caller" }),
      /INVALID_INPUT/,
    );
    await assert.rejects(
      async () =>
        host.request("node_A", "GET", "/resource", undefined, { ...identity, [key]: "unexpected" }),
      /INVALID_INPUT/,
    );
  }
  assert.deepEqual(calls, [
    [
      "gui_native_request",
      { nodeId: "node_A", method: "POST", path: "/resource", body: "{}", identity },
    ],
    ["gui_native_fetch_asset", { nodeId: "node_A", path: asset, identity }],
  ]);
  assert.equal(r.status, 201);
  assert.deepEqual(r.bytes, new Uint8Array([123, 125]));
});
test("native SSE passes the identity binding with the stream channel", async () => {
  const identity = { personId: "member", serverId: "boot" };
  const channel = {};
  const host = createTauriNativeHost({
    channel: () => channel,
    async invoke<T>(name: string, args: Record<string, unknown>): Promise<T> {
      assert.equal(name, "gui_native_stream");
      assert.deepEqual(args.identity, identity);
      assert.equal(args.nodeId, "node_A");
      assert.equal(args.channel, channel);
      return undefined as T;
    },
  });
  await host.stream("node_A", "/events", () => {}, new AbortController().signal, identity);
});

test("browser authentication is private to a host instance", async () => {
  const host = createBrowserFallbackHost();
  await assert.rejects(host.request("unknown", "GET", "/resource"));
  assert.deepEqual(await host.shareDrain(), []);
});
