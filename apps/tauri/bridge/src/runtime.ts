import { Channel, invoke } from "@tauri-apps/api/core";
import { createTauriNativeHost, type GuiNativeHost } from "./index.ts";
import { createBrowserFallbackHost } from "./browser.ts";

export function detectHostRuntime(): "tauri" | "browser" {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window ? "tauri" : "browser";
}
export function createAutoGuiHost(): { kind: "tauri" | "browser"; host: GuiNativeHost } {
  const kind = detectHostRuntime();
  return {
    kind,
    host:
      kind === "tauri"
        ? createTauriNativeHost({ invoke, channel: (receive) => new Channel<number[]>(receive) })
        : createBrowserFallbackHost(),
  };
}
