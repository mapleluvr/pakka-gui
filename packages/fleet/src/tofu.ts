import { decodeGuiNodePingResponse, decodeFingerprint, decodeNodeId } from "./protocol.js";
import { FleetError, sha256Hex, type DigestProvider, type FleetSubtleCrypto } from "./transport.js";

const fromBase64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
export async function spkiFingerprint(
  der: Uint8Array<ArrayBuffer>,
  subtle: DigestProvider = globalThis.crypto.subtle,
) {
  return "ed25519-sha256:" + (await sha256Hex(der, subtle));
}
export type TrustVerdict = "pinned" | "verified" | "verified-restart";
interface Pin {
  fingerprint: string;
  bootId?: string;
  retired?: Map<string, number>;
  approvedRotation?: boolean;
}
export interface PingFreshness {
  now?: () => number;
  maxAgeMs?: number;
}
export class TofuVerifier {
  readonly #pins = new Map<string, Pin>();
  readonly #subtle: FleetSubtleCrypto;
  readonly #now: () => number;
  readonly #maxAgeMs: number;
  constructor(subtle: FleetSubtleCrypto = globalThis.crypto.subtle, freshness: PingFreshness = {}) {
    this.#now = freshness.now ?? Date.now;
    this.#maxAgeMs = freshness.maxAgeMs ?? 300_000;
    if (!Number.isSafeInteger(this.#maxAgeMs) || this.#maxAgeMs < 0)
      throw new RangeError("Invalid ping freshness window");
    this.#subtle = subtle;
  }
  assertFresh(timestamp: number) {
    const skew = Math.abs(this.#now() - timestamp);
    if (!Number.isFinite(skew) || skew > this.#maxAgeMs) throw new FleetError("stale-ping");
  }
  currentBoot(nodeId: string) {
    return this.#pins.get(nodeId)?.bootId;
  }
  fingerprint(nodeId: string) {
    return this.#pins.get(nodeId)?.fingerprint;
  }
  expectFingerprint(nodeId: string, fingerprint: string) {
    decodeNodeId(nodeId);
    decodeFingerprint(fingerprint);
    const pin = this.#pins.get(nodeId);
    if (pin && pin.fingerprint !== fingerprint) throw new FleetError("fingerprint-mismatch");
    if (!pin) this.#pins.set(nodeId, { fingerprint });
  }
  approveFingerprintRotation(nodeId: string, newFingerprint: string) {
    const pin = this.#pins.get(nodeId);
    if (!pin) throw new FleetError("unpinned");
    if (pin.fingerprint === decodeFingerprint(newFingerprint)) return;
    this.#pins.set(nodeId, {
      fingerprint: newFingerprint,
      retired: pin.retired,
      approvedRotation: true,
    });
  }
  #retireCurrentBoot(pin?: Pin) {
    const history = pin?.retired ?? new Map<string, number>();
    if (!pin?.bootId) return history;
    const now = this.#now();
    if (history.size >= 64) {
      for (const [boot, until] of history) if (until < now) history.delete(boot);
      if (history.size >= 64) throw new FleetError("boot-history-full");
    }
    // A ping from the retiring boot could already be one skew window ahead of us.
    history.set(pin.bootId, now + 2 * this.#maxAgeMs);
    return history;
  }
  // Probe workers may authenticate concurrently. Only the selected route advances bootId.
  async inspect(nodeId: string, input: unknown) {
    const ping = decodeGuiNodePingResponse(input);
    if (ping.nodeId !== nodeId) throw new FleetError("node-id-mismatch");
    const der = fromBase64(ping.publicKey),
      fingerprint = await spkiFingerprint(der, this.#subtle);
    if (fingerprint !== ping.fingerprint) throw new FleetError("fingerprint-mismatch");
    const prefix = fingerprint.slice("ed25519-sha256:".length).slice(0, 32).match(/../gu)!;
    const derived =
      "node_" +
      btoa(String.fromCharCode(...prefix.map((b) => parseInt(b, 16))))
        .replaceAll("+", "-")
        .replaceAll("/", "_")
        .replace(/=+$/u, "");
    const { bootId, timestamp } = ping;
    const checkBinding = () => {
      this.assertFresh(timestamp);
      const pin = this.#pins.get(nodeId);
      if (pin && pin.fingerprint !== fingerprint) throw new FleetError("fingerprint-mismatch");
      if (pin?.retired?.has(bootId)) throw new FleetError("retired-boot");
      if (derived !== nodeId && !pin?.approvedRotation) throw new FleetError("node-id-mismatch");
      return pin;
    };
    checkBinding();
    const key = await this.#subtle.importKey("spki", der, "Ed25519", false, ["verify"]);
    const payload = new TextEncoder().encode(
      `pakka-ping-v1\n${nodeId}\n${ping.bootId}\n${ping.timestamp}`,
    );
    if (
      !(await this.#subtle.verify(
        "Ed25519",
        key,
        fromBase64(ping.signature.replaceAll("-", "+").replaceAll("_", "/")),
        payload,
      ))
    )
      throw new FleetError("invalid-signature");
    return {
      ping,
      commit: (): TrustVerdict => {
        const pin = checkBinding();
        if (pin?.bootId === bootId) return "verified";
        const retired = this.#retireCurrentBoot(pin);
        this.#pins.set(nodeId, { ...pin, fingerprint, bootId, retired });
        return pin?.bootId ? "verified-restart" : "pinned";
      },
    };
  }
  async verify(nodeId: string, input: unknown) {
    return (await this.inspect(nodeId, input)).commit();
  }
}
