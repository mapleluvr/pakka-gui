import test from "node:test";
import assert from "node:assert/strict";
import { createBrowserFallbackHost, createTauriNativeHost } from "../src/index.ts";
test("auto host uses ordered Tauri v2 channels in a WebView", async () => {
  const { createAutoGuiHost } = await import("../src/index.ts");
  assert.equal(createAutoGuiHost().kind, "browser");
  let dispatch!: (msg: object) => void;
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      __TAURI_INTERNALS__: {
        transformCallback(cb: typeof dispatch) {
          dispatch = cb;
          return 73;
        },
        unregisterCallback(id: number) {
          assert.equal(id, 73);
        },
        async invoke(cmd: string, args: { channel: object }) {
          assert.equal(cmd, "gui_native_stream");
          assert.equal(JSON.stringify(args.channel), '"__CHANNEL__:73"');
          dispatch({ index: 1, message: [2] });
          dispatch({ index: 0, message: [1] });
          dispatch({ end: true, index: 2 });
        },
      },
    },
  });
  try {
    const { kind, host } = createAutoGuiHost();
    assert.equal(kind, "tauri");
    const seen: number[] = [];
    await host.stream(
      "node",
      "/events",
      (bytes) => seen.push(...bytes),
      new AbortController().signal,
    );
    assert.deepEqual(seen, [1, 2]);
  } finally {
    Reflect.deleteProperty(globalThis, "window");
  }
});
test("provider login references an active notice and carries no URL or launcher command", async () => {
  const calls: unknown[] = [];
  const host = createTauriNativeHost({
    async invoke<T>(name: string, args: Record<string, unknown>) {
      calls.push({ name, args });
      return undefined as T;
    },
  });
  const identity = { nodeId: "n", personId: "person", serverId: "server" };
  const link = {
    kind: "auth_url" as const,
    flowId: "flow",
    provider: "openai",
    type: "oauth" as const,
    eventIndex: 0,
    digest: Array(32).fill(7),
  };
  await host.openProviderLink!("n", identity, link);
  await assert.rejects(host.openProviderLink!("other", identity, link), /INVALID_INPUT/);
  assert.deepEqual(calls, [
    {
      name: "gui_open_provider_link",
      args: { nodeId: "n", identity: { personId: "person", serverId: "server" }, link },
    },
  ]);
});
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
