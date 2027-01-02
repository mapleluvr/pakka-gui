import {
  ContentAddressedBundleStore,
  MemoryBundleStorage,
  ModpackNegotiator,
  decodeGuiModpackManifest,
  type GuiModpackManifest,
  type GuiModpackEntry,
} from "@pakka/gui-fleet";
import { POCKET_VERSION } from "@pakka/protocol/pocket";
import type { AgentRef } from "@pakka/client/pocket";
import type { PakkaConnection } from "./connection.js";

export interface NodeModpackReport {
  manifest: GuiModpackManifest;
  negotiation: ReturnType<ModpackNegotiator["negotiate"]>;
  cacheHits: number;
  cacheMisses: number;
  loadedIds: string[];
  errors: { id: string; message: string }[];
}
export type ModpackNodeSnapshot = NodeModpackReport;
/** Combine the latest live publications, retaining cache counters for the connection lifetime. */
export class ModpackReports {
  private scopes = new Map<symbol, NodeModpackReport>();
  private hits = 0;
  private misses = 0;
  constructor(private readonly notify: (report: NodeModpackReport | null) => void) {}
  update(scope: symbol, report: NodeModpackReport) {
    this.scopes.delete(scope);
    this.scopes.set(scope, report);
    this.hits += report.cacheHits;
    this.misses += report.cacheMisses;
    this.emit();
  }
  release(scope: symbol) {
    if (this.scopes.delete(scope)) this.emit();
  }
  private emit() {
    const reports = [...this.scopes.values()],
      latest = reports.at(-1);
    if (!latest) return this.notify(null);
    const generations = new Map(
      latest.manifest.extensions
        .filter((e) => e.enabled && e.state === "ready")
        .map((e) => [e.id, e.generation]),
    );
    const loaded = new Set<string>(),
      errors = new Map<string, { id: string; message: string }>();
    for (const report of reports) {
      const current = new Set(
        report.manifest.extensions
          .filter((e) => generations.get(e.id) === e.generation)
          .map((e) => e.id),
      );
      for (const id of report.loadedIds) if (current.has(id)) loaded.add(id);
      for (const error of report.errors)
        if (report === latest || current.has(error.id)) errors.set(JSON.stringify(error), error);
    }
    this.notify({
      ...latest,
      cacheHits: this.hits,
      cacheMisses: this.misses,
      loadedIds: [...loaded],
      errors: [...errors.values()],
    });
  }
}

let defaultStore: ContentAddressedBundleStore | undefined;
function bound(connection: PakkaConnection) {
  const { hostBridge, nodeId, person, serverId } = connection;
  if (!hostBridge || !nodeId) throw Error("缺少节点连接。");
  return { host: hostBridge, nodeId, identity: { nodeId, personId: person.id, serverId } };
}
export async function readModpack(connection: PakkaConnection): Promise<NodeModpackReport> {
  const { host, nodeId, identity } = bound(connection);
  const reply = await host.request(nodeId, "GET", "/pakka-webui/modpack", undefined, identity);
  connection.signal.throwIfAborted();
  if (reply.status !== 200)
    throw Object.assign(Error(`读取模组清单失败 (HTTP ${reply.status})`), {
      code: "HTTP_" + reply.status,
    });
  const errors: NodeModpackReport["errors"] = [];
  const manifest = decodeGuiModpackManifest(
    JSON.parse(new TextDecoder().decode(reply.bytes)),
    (id, message) => errors.push({ id, message }),
  );
  const ids = [
    ...manifest.extensions.map((e) => e.id),
    ...errors.map((e) => e.id).filter((id) => id !== "?"),
  ];
  if (
    manifest.nodeId !== nodeId ||
    manifest.serverId !== identity.serverId ||
    new Set(ids).size !== ids.length
  )
    throw Error("模组清单身份不符。");
  const negotiation = new ModpackNegotiator().negotiate(
    manifest,
    connection.protocol ?? {
      pocketVersion: POCKET_VERSION,
      pocketMin: POCKET_VERSION,
      pocketMax: POCKET_VERSION,
      webuiServiceApi: 0,
      extensionRpcApi: 0,
      uiApiSupported: [],
    },
  );
  return { manifest, negotiation, cacheHits: 0, cacheMisses: 0, loadedIds: [], errors };
}
export async function materializeExtension(
  connection: PakkaConnection,
  report: NodeModpackReport,
  entry: GuiModpackEntry,
  target?: AgentRef,
) {
  const { host, nodeId, identity } = bound(connection);
  const facet = entry.facets.webui;
  if (
    !facet ||
    !report.negotiation.extensions.some(
      (row) => row.id === entry.id && row.verdict === "compatible",
    )
  )
    throw Error("插件 ABI 不兼容。");
  let store = connection.bundles;
  if (!store) {
    defaultStore ??= new ContentAddressedBundleStore(new MemoryBundleStorage());
    store = defaultStore;
  }
  let misses = 0,
    objects = 0;
  try {
    return await store.materialize(
      facet,
      async (path) => {
        connection.signal.throwIfAborted();
        const url = new URL(
          connection.extensions.assetUrl(entry.id, "webui", entry.generation, path, target),
        );
        if (url.origin !== connection.origin || !url.pathname.startsWith("/pakka-webui/"))
          throw Error("插件资产源不符。");
        misses++;
        const reply = await host.fetchAsset(nodeId, url.pathname + url.search, identity);
        return new Response(reply.bytes.slice(), { status: reply.status });
      },
      {
        create(bytes, type) {
          objects++;
          return URL.createObjectURL(new Blob([bytes], { type }));
        },
        revoke(url) {
          URL.revokeObjectURL(url);
        },
      },
    );
  } finally {
    report.cacheMisses += misses;
    report.cacheHits += Math.max(0, objects - misses);
  }
}
