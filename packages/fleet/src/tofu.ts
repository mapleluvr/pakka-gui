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
  approvedRotation?: boolean;
}
export class TofuVerifier {
  readonly #pins = new Map<string, Pin>();
  readonly #subtle: FleetSubtleCrypto;
  constructor(subtle: FleetSubtleCrypto = globalThis.crypto.subtle) {
    this.#subtle = subtle;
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
    if (!this.#pins.has(nodeId)) throw new FleetError("unpinned");
    this.#pins.set(nodeId, {
      fingerprint: decodeFingerprint(newFingerprint),
      approvedRotation: true,
    });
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
    const checkBinding = () => {
      const pin = this.#pins.get(nodeId);
      if (pin && pin.fingerprint !== fingerprint) throw new FleetError("fingerprint-mismatch");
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
    const { bootId } = ping;
    return {
      ping,
      commit: (): TrustVerdict => {
        const pin = checkBinding();
        this.#pins.set(nodeId, { ...pin, fingerprint, bootId });
        return !pin?.bootId ? "pinned" : pin.bootId === bootId ? "verified" : "verified-restart";
      },
    };
  }
  async verify(nodeId: string, input: unknown) {
    return (await this.inspect(nodeId, input)).commit();
  }
}
