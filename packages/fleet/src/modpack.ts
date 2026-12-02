import { POCKET_VERSION } from "@pakka/protocol/pocket";
import type { GuiModpackManifest, GuiModpackEntry, GuiNodePingResponse } from "./protocol.js";

export interface HostCapabilities {
  readonly supportedUiApis: readonly number[];
  readonly supportedRuntimes: readonly string[];
  readonly pocketMin: number;
  readonly pocketMax: number;
}
export const defaultCapabilities: HostCapabilities = Object.freeze({
  supportedUiApis: Object.freeze([1, 2]),
  supportedRuntimes: Object.freeze(["react19-astryx0.7.15"]),
  pocketMin: POCKET_VERSION,
  pocketMax: POCKET_VERSION,
});
export class ModpackNegotiator {
  readonly #host: HostCapabilities;
  constructor(host: HostCapabilities = defaultCapabilities) {
    if (
      ![host.pocketMin, host.pocketMax].every(Number.isSafeInteger) ||
      host.pocketMin > host.pocketMax
    )
      throw new RangeError("Invalid host pocket range");
    this.#host = structuredClone(host);
  }
  classify(entry: GuiModpackEntry) {
    const ui = entry.facets.webui;
    if (!entry.enabled || entry.state === "disabled")
      return { verdict: "disabled", reason: { code: "extension-disabled" } } as const;
    if (entry.state !== "ready")
      return { verdict: "not-ready", reason: { code: entry.state } } as const;
    if (!ui) return { verdict: "server-only", reason: { code: "no-webui" } } as const;
    if (!this.#host.supportedUiApis.includes(ui.uiApi))
      return {
        verdict: "degraded-ui-unsupported",
        reason: { code: "unsupported-ui-api", required: ui.uiApi },
      } as const;
    if (!this.#host.supportedRuntimes.includes(ui.runtime))
      return {
        verdict: "degraded-ui-unsupported",
        reason: { code: "unsupported-runtime", required: ui.runtime },
      } as const;
    return { verdict: "compatible", reason: { code: "supported" } } as const;
  }
  negotiate(manifest: GuiModpackManifest, protocol: GuiNodePingResponse["protocol"]) {
    const max = Math.min(protocol.pocketMax, this.#host.pocketMax);
    const core =
      max >= Math.max(protocol.pocketMin, this.#host.pocketMin)
        ? { version: max, reason: "supported" as const }
        : { version: null, reason: "unsupported-pocket-range" as const };
    return {
      core,
      extensions: manifest.extensions.map((entry) => ({ id: entry.id, ...this.classify(entry) })),
    };
  }
}
