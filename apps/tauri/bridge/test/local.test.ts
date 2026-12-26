import test from "node:test";
import assert from "node:assert/strict";
import { createTauriNativeHost, createBrowserFallbackHost } from "../src/index.ts";
test("local supervisor maps all nine commands without credentials", async () => {
  const calls: unknown[] = [];
  const local = createTauriNativeHost({
    async invoke<T>(command: string, args: Record<string, unknown>): Promise<T> {
      calls.push([command, args]);
      return null as T;
    },
  }).local!;
  assert.ok(local);
  const config = { nodePath: null, cliEntryPath: null };
  await local.envInspect();
  await local.envConfigure(config);
  await local.profilesList();
  await local.profileSave({ name: "Local", pakkaHome: "C:/pakka" });
  await local.profileRemove("p");
  await local.startAndPair("p", "C:/work");
  await local.stop("p");
  await local.readLogs("p", 512);
  await local.pickDirectory("目录");
  assert.deepEqual(calls, [
    ["gui_local_env_inspect", {}],
    ["gui_local_env_configure", { config }],
    ["gui_local_profiles_list", {}],
    ["gui_local_profile_save", { input: { name: "Local", pakkaHome: "C:/pakka" } }],
    ["gui_local_profile_remove", { id: "p" }],
    ["gui_local_start_and_pair", { id: "p", initialCwd: "C:/work" }],
    ["gui_local_stop", { id: "p" }],
    ["gui_local_read_logs", { id: "p", maxBytes: 512 }],
    ["gui_local_pick_directory", { title: "目录" }],
  ]);
  assert.equal(createBrowserFallbackHost().local, undefined);
});
