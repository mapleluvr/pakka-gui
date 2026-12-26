import { decodeNodeId, endpointOrigin, type GuiNodePingResponse } from "./protocol.js";
import { TofuVerifier, type PingFreshness, type TrustVerdict } from "./tofu.js";
import { FleetError, readJson, safeRequest, type FleetSubtleCrypto } from "./transport.js";

export interface RegisteredNode {
  readonly nodeId: string;
  readonly alias: string;
  readonly pinnedFingerprint?: string;
  readonly endpoints: readonly string[];
}
export interface ProbeOptions extends PingFreshness {
  fetch?: typeof fetch;
  subtle?: FleetSubtleCrypto;
  timeoutMs?: number;
  concurrency?: number;
}
export interface ProbeFailure {
  readonly endpoint: string;
  readonly code: string;
}
export interface VerifiedRoute {
  readonly endpoint: string;
  readonly latencyMs: number;
  readonly ping: GuiNodePingResponse;
  readonly trust: TrustVerdict;
  readonly failures: readonly ProbeFailure[];
}
export class ProbeError extends FleetError {
  readonly failures: readonly ProbeFailure[];
  constructor(failures: readonly ProbeFailure[]) {
    super(failures.find((x) => x.code === "fingerprint-mismatch")?.code ?? "no-verified-endpoint");
    this.failures = failures;
  }
}
export class EndpointRegistry {
  readonly #nodes = new Map<string, RegisteredNode>();
  readonly #pending = new Map<string, Promise<VerifiedRoute>>();
  readonly #probeGeneration = new Map<string, number>();
  readonly #committed = new Map<string, Pick<GuiNodePingResponse, "serverId" | "timestamp">>();
  readonly #trust: TofuVerifier;
  readonly #fetch: typeof fetch;
  readonly #timeout: number;
  readonly #concurrency: number;
  constructor(options: ProbeOptions = {}) {
    this.#trust = new TofuVerifier(options.subtle, options);
    this.#fetch = options.fetch ?? globalThis.fetch;
    this.#timeout = options.timeoutMs ?? 2000;
    this.#concurrency = options.concurrency ?? 4;
    if (
      !Number.isSafeInteger(this.#timeout) ||
      this.#timeout <= 0 ||
      !Number.isSafeInteger(this.#concurrency) ||
      this.#concurrency <= 0
    )
      throw new RangeError("Invalid probe limits");
  }
  register(node: RegisteredNode) {
    decodeNodeId(node.nodeId);
    const endpoints = [...new Set(node.endpoints.map(endpointOrigin))];
    if (!endpoints.length || endpoints.length > 64) throw new FleetError("invalid-endpoint-count");
    if (node.pinnedFingerprint !== undefined)
      this.#trust.expectFingerprint(node.nodeId, node.pinnedFingerprint);
    this.#nodes.set(node.nodeId, { nodeId: node.nodeId, alias: node.alias, endpoints });
  }
  get(nodeId: string): RegisteredNode {
    const row = this.#nodes.get(nodeId);
    if (!row) throw new FleetError("unregistered-node");
    return {
      ...row,
      endpoints: [...row.endpoints],
      pinnedFingerprint: this.#trust.fingerprint(nodeId),
    };
  }
  list() {
    return [...this.#nodes.keys()].map((id) => this.get(id));
  }
  assertCurrentRoute(nodeId: string, { ping, endpoint }: VerifiedRoute) {
    if (
      ping.nodeId !== nodeId ||
      !this.#nodes.get(nodeId)?.endpoints.includes(endpoint) ||
      this.#trust.fingerprint(nodeId) !== ping.fingerprint ||
      this.#trust.currentBoot(nodeId) !== ping.bootId ||
      this.#committed.get(nodeId)?.serverId !== ping.serverId
    )
      throw new FleetError("stale-route");
  }
  assertExchangeRoute(route: VerifiedRoute) {
    this.assertCurrentRoute(route.ping.nodeId, route);
    this.#trust.assertFresh(route.ping.timestamp);
  }
  approveFingerprintRotation(nodeId: string, fingerprint: string) {
    this.#trust.approveFingerprintRotation(nodeId, fingerprint);
  }
  probe(nodeId: string, skipEndpoint?: string): Promise<VerifiedRoute> {
    const key = JSON.stringify([nodeId, skipEndpoint]);
    const existing = this.#pending.get(key);
    if (existing) return existing;
    const job = this.#probe(nodeId, skipEndpoint).finally(() => this.#pending.delete(key));
    this.#pending.set(key, job);
    return job;
  }
  async #probe(nodeId: string, skipEndpoint?: string): Promise<VerifiedRoute> {
    const row = this.#nodes.get(nodeId);
    if (!row) throw new FleetError("unregistered-node");
    const generation = (this.#probeGeneration.get(nodeId) ?? 0) + 1;
    this.#probeGeneration.set(nodeId, generation);
    const successes: {
        index: number;
        endpoint: string;
        latencyMs: number;
        verified: Awaited<ReturnType<TofuVerifier["inspect"]>>;
      }[] = [],
      failures: ProbeFailure[] = [];
    let cursor = 0;
    const worker = async () => {
      while (cursor < row.endpoints.length) {
        const index = cursor++,
          endpoint = row.endpoints[index]!;
        if (endpoint === skipEndpoint) continue;
        const start = performance.now();
        const signal = AbortSignal.timeout(this.#timeout);
        try {
          const response = await this.#fetch(`${endpoint}/pakka-webui/ping`, {
            ...safeRequest,
            signal,
          });
          const json = await readJson(response, 16 * 1024);
          const latencyMs = performance.now() - start;
          const verified = await this.#trust.inspect(nodeId, json);
          successes.push({ index, endpoint, latencyMs, verified });
        } catch (error) {
          const fallback = signal.aborted ? "timeout" : "probe-failed";
          failures.push({ endpoint, code: error instanceof FleetError ? error.code : fallback });
        }
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(row.endpoints.length, this.#concurrency) }, worker),
    );
    if (row !== this.#nodes.get(nodeId)) throw new FleetError("registration-changed");
    if (generation !== this.#probeGeneration.get(nodeId)) throw new FleetError("probe-superseded");
    const previous = this.#committed.get(nodeId);
    for (const candidate of successes.sort(
      (a, b) => a.latencyMs - b.latencyMs || a.index - b.index,
    )) {
      try {
        const { ping } = candidate.verified;
        if (previous && ping.timestamp < previous.timestamp) throw new FleetError("stale-ping");
        // commit() rechecks the live TOFU pin and retired boots before publishing the identity.
        const trust = candidate.verified.commit();
        this.#committed.set(nodeId, { serverId: ping.serverId, timestamp: ping.timestamp });
        return {
          endpoint: candidate.endpoint,
          latencyMs: candidate.latencyMs,
          ping,
          trust,
          failures,
        };
      } catch (error) {
        if (!(error instanceof FleetError)) throw error;
        failures.push({ endpoint: candidate.endpoint, code: error.code });
      }
    }
    throw new ProbeError(failures);
  }
}
