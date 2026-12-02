import {
  ContentAddressedBundleStore,
  MemoryBundleStorage,
  WorkspaceStore,
  GlobalAttentionInbox,
  endpointOrigin,
  type AttentionTarget,
  type AttentionEvent,
} from "@pakka/gui-fleet";
import type { GuiNativeHost, PairPreview, Ping, SharedCaptureItem } from "@pakka/gui-tauri-bridge";
import { connectPakka, type PakkaConnection } from "../../integrations/pakka/connection.js";
import type { NodeModpackReport } from "../../integrations/pakka/modpack.js";
import {
  endpointKind,
  readRoster,
  saveRoster,
  type RosterStorage,
  type RosterNode,
} from "./roster.js";

type Status =
  | "connected"
  | "connecting"
  | "reconnecting"
  | "offline"
  | "tofu-mismatch"
  | "auth-expired"
  | "unpaired";
export interface FleetNodeView extends RosterNode {
  status: Status;
  activeEndpoint: string | null;
  endpointKind: ReturnType<typeof endpointKind> | null;
  rttMs: number | null;
  ping: Ping | null;
  modpack: NodeModpackReport | null;
  unreadCount: number;
  lastError: string | null;
}
export interface TofuAlert {
  nodeId: string;
  endpoint: string;
  oldFingerprint: string;
  message: string;
}
type Runtime = { kind: "tauri" | "browser"; host: GuiNativeHost };
function view(row: RosterNode): FleetNodeView {
  return {
    ...row,
    status: "offline",
    activeEndpoint: null,
    endpointKind: null,
    rttMs: null,
    ping: null,
    modpack: null,
    unreadCount: 0,
    lastError: null,
  };
}
function code(error: unknown) {
  if (!(error instanceof Error)) return String(error);
  return "code" in error ? String(error.code) : error.message;
}
function failureStatus(error: string): Status {
  if (["FINGERPRINT_MISMATCH", "INVALID_PING"].includes(error)) return "tofu-mismatch";
  if (["UNAUTHORIZED", "UNAUTHENTICATED", "HTTP_401"].includes(error)) return "auth-expired";
  return "offline";
}

export class FleetStore {
  readonly hostKind: Runtime["kind"];
  readonly bundles = new ContentAddressedBundleStore(new MemoryBundleStorage());
  readonly workspaces = new WorkspaceStore();
  readonly inbox = new GlobalAttentionInbox();
  private readonly rows = new Map<string, FleetNodeView>();
  private readonly connections = new Map<string, PakkaConnection>();
  private readonly lives = new Map<string, AbortController>();
  private readonly listeners = new Set<() => void>();
  private readonly host: GuiNativeHost;
  private active: string | null = null;
  private alert: TofuAlert | null = null;
  private pair: PairPreview | null = null;
  private shares: SharedCaptureItem[] = [];
  private captureVersion = 0;
  private selectionVersion = 0;
  private drainVersion = 0;
  private pairing = false;
  private current: ReturnType<FleetStore["state"]>;
  constructor(
    runtime: Runtime,
    private readonly storage?: RosterStorage,
    private readonly connect = connectPakka,
  ) {
    this.hostKind = runtime.kind;
    this.host = runtime.host;
    for (const row of readRoster(storage)) this.rows.set(row.nodeId, view(row));
    this.current = this.state();
  }
  private state() {
    const nodes = Array.from(this.rows.values(), (r) => ({
      ...r,
      unreadCount: this.inbox.unreadCount(r.nodeId),
    }));
    const node = nodes.find((n) => n.nodeId === this.active);
    const inboxItems = this.inbox.items();
    return {
      hostKind: this.hostKind,
      nodes,
      activeNodeId: this.active,
      activeConnection: (this.active && this.connections.get(this.active)) || null,
      connecting: node?.status === "connecting" || node?.status === "reconnecting",
      connectionError: node?.lastError ?? null,
      tofuAlert: this.alert,
      pendingPair: this.pair,
      shareItems: this.shares,
      inboxItems,
      totalUnread: inboxItems.filter((i) => !i.read).length,
      workspaces: this.workspaces,
      bundles: this.bundles,
    };
  }
  snapshot = () => this.current;
  selectionEpoch = () => this.selectionVersion;
  subscribe = (cb: () => void) => {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  };
  private emit() {
    this.current = this.state();
    for (const cb of this.listeners) cb();
  }
  private save() {
    saveRoster(this.storage, this.rows.values());
  }
  private stop(id: string) {
    this.lives.get(id)?.abort();
    this.lives.delete(id);
    this.connections.delete(id);
  }
  selectNode = async (id: string) => {
    if (!this.rows.has(id)) throw Error("节点未登记。");
    ++this.selectionVersion;
    if (this.active && this.active !== id) {
      this.stop(this.active);
      const previous = this.rows.get(this.active);
      if (previous && ["connecting", "reconnecting"].includes(previous.status))
        previous.status = "offline";
    }
    this.active = id;
    return this.probeNode(id);
  };
  probeNode = async (id: string) => {
    const row = this.rows.get(id);
    if (!row) throw Error("节点未登记。");
    this.stop(id);
    const life = new AbortController();
    this.lives.set(id, life);
    row.status = row.ping ? "reconnecting" : "connecting";
    row.lastError = null;
    row.modpack = null;
    this.emit();
    let endpoint = row.lastEndpoint ?? row.endpoints[0]!;
    const fail = (reason: string) => {
      if (life.signal.aborted) return;
      this.stop(id);
      row.status = failureStatus(reason);
      row.lastError = reason;
      row.activeEndpoint = null;
      row.endpointKind = null;
      if (row.status === "tofu-mismatch") {
        this.alert = {
          nodeId: id,
          endpoint,
          oldFingerprint: row.pinnedFingerprint,
          message: reason,
        };
        void this.host.revoke(id).catch(() => {});
      }
      if (row.status === "auth-expired")
        this.inbox.publish({
          id: "auth-expired",
          kind: "auth-expired",
          title: "设备登录已失效",
          target: { nodeId: id },
        });
      this.emit();
    };
    try {
      let last: unknown = Error("节点不可达。");
      // A candidate is usable only after its signed ping and read-only handshake succeed.
      for (const ep of new Set([endpoint, ...row.endpoints])) {
        endpoint = ep;
        const start = performance.now();
        let ping: Ping, rttMs: number, connection: PakkaConnection;
        try {
          [ping] = await this.host.ping(ep, id);
          life.signal.throwIfAborted();
          if (ping.nodeId !== id || ping.fingerprint !== row.pinnedFingerprint)
            throw Error("FINGERPRINT_MISMATCH");
          rttMs = performance.now() - start;
          connection = await this.connect(
            ep,
            life.signal,
            (msg) => fail(msg ?? "UNAUTHENTICATED"),
            {
              nodeId: id,
              nodeName: row.alias || ping.displayName,
              activeEndpoint: ep,
              host: this.host,
              protocol: ping.protocol,
              bundles: this.bundles,
              onModpackUpdate: (report) => {
                if (!life.signal.aborted) {
                  row.modpack = report;
                  this.emit();
                }
              },
            },
          );
          life.signal.throwIfAborted();
        } catch (error) {
          life.signal.throwIfAborted();
          if (failureStatus(code(error)) === "tofu-mismatch") throw error;
          last = error;
          continue;
        }
        if (row.ping && row.ping.bootId !== ping.bootId)
          this.inbox.publish({
            id: ping.bootId,
            kind: "node-restarted",
            title: "节点已重新启动",
            target: { nodeId: id },
          });
        Object.assign(row, {
          ping,
          lastEndpoint: ep,
          activeEndpoint: ep,
          endpointKind: endpointKind(ep),
          rttMs,
          lastProtocol: ping.protocol,
          lastSummary: ping.summary,
          displayName: ping.displayName,
        });
        this.save();
        this.connections.set(id, connection);
        row.status = "connected";
        this.emit();
        return true;
      }
      throw last;
    } catch (error) {
      fail(code(error));
    }
    return false;
  };
  probeAll = async () => {
    await Promise.all([...this.rows.keys()].map(this.probeNode));
  };
  parsePairUri = async (uri: string) => {
    const version = ++this.captureVersion;
    const preview = await this.host.parsePairUri(uri);
    if (version === this.captureVersion) {
      this.pair = preview;
      this.emit();
    }
    return preview;
  };
  confirmPair = async (id: string, endpoint: string) => {
    const preview = this.pair,
      ep = endpointOrigin(endpoint);
    if (this.pairing || !preview || preview.id !== id || !preview.endpoints.includes(ep))
      throw Error("配对预览已失效。");
    const selection = this.selectionVersion,
      capture = this.captureVersion;
    this.pairing = true;
    try {
      await this.host.exchange(id, ep);
      this.rows.set(
        preview.nodeId,
        view({
          nodeId: preview.nodeId,
          displayName: preview.name ?? preview.nodeId,
          alias: this.rows.get(preview.nodeId)?.alias ?? "",
          endpoints: preview.endpoints,
          pinnedFingerprint: preview.fingerprint,
          lastEndpoint: ep,
          lastProtocol: null,
          lastSummary: null,
          addedAt: this.rows.get(preview.nodeId)?.addedAt ?? Date.now(),
        }),
      );
      this.save();
      if (this.pair?.id === id) {
        if (this.captureVersion === capture) ++this.captureVersion;
        this.pair = null;
      }
      if (selection === this.selectionVersion) await this.selectNode(preview.nodeId);
      else await this.probeNode(preview.nodeId);
    } finally {
      this.pairing = false;
    }
  };
  addManualEndpoint = async (id: string, endpoint: string) => {
    const row = this.rows.get(id),
      ep = endpointOrigin(endpoint);
    if (!row) throw Error("节点未登记。");
    await this.host.approveEndpoint(id, ep);
    row.endpoints = [...new Set([...row.endpoints, ep])];
    this.save();
    this.emit();
  };
  revokeNode = async (id: string) => {
    this.stop(id);
    const row = this.rows.get(id);
    if (row) {
      row.status = "unpaired";
      row.activeEndpoint = null;
      row.endpointKind = null;
      row.modpack = null;
    }
    this.emit();
    await this.host.revoke(id);
  };
  removeNode = async (id: string) => {
    ++this.selectionVersion;
    await this.revokeNode(id);
    this.rows.delete(id);
    if (this.active === id) this.active = null;
    for (const item of this.inbox.items(id)) this.inbox.dismiss(item.target, item.id);
    this.save();
    this.emit();
  };
  approveTofuRotation = async (id: string, old: string) => {
    if (this.rows.get(id)?.pinnedFingerprint !== old) throw Error("FINGERPRINT_MISMATCH");
    await this.host.approveRotation(id, old);
    await this.removeNode(id);
    this.dismissTofuAlert();
  };
  dismissTofuAlert = () => {
    this.alert = null;
    this.emit();
  };
  clearPendingPair = async () => {
    const p = this.pair;
    ++this.captureVersion;
    this.pair = null;
    this.emit();
    if (p) await this.host.shareAck(p.id);
  };
  drain = async () => {
    const version = this.captureVersion,
      drain = ++this.drainVersion,
      items = await this.host.shareDrain();
    let preview: PairPreview | null = null;
    const shares: SharedCaptureItem[] = [];
    for (const item of items) {
      if (item.targetHint && !item.text && !item.url && !item.files?.length) {
        try {
          const p = await this.host.previewCapture(item.id);
          preview ??= p;
          continue;
        } catch {
          /* Ordinary share. */
        }
      }
      shares.push(item);
    }
    if (version === this.captureVersion && drain === this.drainVersion) {
      const changed =
        (!this.pair && !!preview) ||
        this.shares.length !== shares.length ||
        this.shares.some((s, i) => s.id !== shares[i]?.id);
      if (changed) {
        this.pair ??= preview;
        this.shares = shares;
        this.emit();
      }
    }
  };
  ackShareItem = async (id: string) => {
    await this.host.shareAck(id);
    await this.drain();
  };
  publishInboxEvent = (event: AttentionEvent) => {
    this.inbox.publish(event);
    this.emit();
  };
  markInboxRead = (target: AttentionTarget | string, id: string) => {
    this.inbox.markRead(target, id);
    this.emit();
  };
  dismissInboxItem = (target: AttentionTarget | string, id: string) => {
    this.inbox.dismiss(target, id);
    this.emit();
  };
  dispose = () => {
    ++this.captureVersion;
    for (const id of this.lives.keys()) this.stop(id);
    this.listeners.clear();
  };
}
