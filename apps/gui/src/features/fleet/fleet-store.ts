import {
  ContentAddressedBundleStore,
  IndexedDBBundleStorage,
  WorkspaceStore,
  GlobalAttentionInbox,
  endpointOrigin,
  type AttentionTarget,
  type AttentionEvent,
} from "@pakka/gui-fleet";
import type {
  GuiNativeHost,
  LocalHostEnvConfig,
  LocalHostEnvStatus,
  LocalProfileSnapshot,
  LocalStartResult,
  PairPreview,
  Ping,
  SharedCaptureItem,
  UpgradeOffer,
  UpgradePreview,
} from "@pakka/gui-tauri-bridge";
import { connectPakka, type PakkaConnection } from "../../integrations/pakka/connection.js";
import { startEvent } from "../../integrations/pakka/diagnostics.js";
import type { NodeModpackReport } from "../../integrations/pakka/modpack.js";
import { endpointKind, RosterJournal, type RosterStorage, type RosterNode } from "./roster.js";

import {
  connectionMessage,
  describeLocalError,
  extractErrorCode as code,
} from "./connection-feedback.js";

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
function failureStatus(error: string): Status {
  if (["FINGERPRINT_MISMATCH", "INVALID_PING"].includes(error)) return "tofu-mismatch";
  if (["UNAUTHORIZED", "UNAUTHENTICATED", "HTTP_401"].includes(error)) return "auth-expired";
  return "offline";
}

export class FleetStore {
  readonly hostKind: Runtime["kind"];
  readonly bundles = new ContentAddressedBundleStore(new IndexedDBBundleStorage());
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
  private localEnv: LocalHostEnvStatus | null = null;
  private localProfiles: LocalProfileSnapshot[] = [];
  private localProfilesObservedAt: number | null = null;
  private localProfilesStale = true;
  private localBusyProfileId: string | null = null;
  private localIssue: {
    profileId: string;
    home: string;
    sessionId: string | null;
    state: string;
    text: string;
    legacyWriter: boolean;
  } | null = null;
  private localReadError: string | null = null;
  private localStoppingNodeId: string | null = null;
  private localRefreshing = false;
  private localVersion = 0;
  private captureVersion = 0;
  private selectionVersion = 0;
  private drainVersion = 0;
  private pairing = false;
  private loggingOut: string | null = null;
  private current: ReturnType<FleetStore["state"]>;
  private readonly roster: RosterJournal;
  constructor(
    runtime: Runtime,
    private readonly storage?: RosterStorage,
    private readonly connect = connectPakka,
  ) {
    this.hostKind = runtime.kind;
    this.host = runtime.host;
    this.roster = new RosterJournal(storage);
    for (const row of this.roster.initial()) this.rows.set(row.nodeId, view(row));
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
      connecting:
        (this.active !== null && this.active === this.loggingOut) ||
        node?.status === "connecting" ||
        node?.status === "reconnecting",
      connectionError: node?.lastError ?? null,
      tofuAlert: this.alert,
      pendingPair: this.pair,
      rosterIssue: this.roster.issue,
      shareItems: this.shares,
      inboxItems,
      totalUnread: inboxItems.filter((i) => !i.read).length,
      localSupported: Boolean(this.host.local && this.localEnv?.supported === true),
      localEnv: this.localEnv,
      localProfiles: this.localProfiles,
      localProfilesObservedAt: this.localProfilesObservedAt,
      localProfilesStale: this.localProfilesStale,
      localBusyProfileId: this.localBusyProfileId,
      localReadError: this.localReadError,
      localIssue: this.localIssue,
      localRefreshing: this.localRefreshing,
      workspaces: this.workspaces,
      bundles: this.bundles,
    };
  }
  get management() {
    return this.host.management;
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
  private async save(id?: string) {
    const event = startEvent(undefined, this.roster, "roster", id ? "other" : "manual");
    const additions = await (id
      ? this.roster.update(id, this.rows.get(id) ?? null)
      : this.roster.flush());
    event.mark(this.roster.issue ? "partial" : "ok");
    for (const row of additions)
      if (!this.rows.has(row.nodeId)) this.rows.set(row.nodeId, view(row));
  }
  retryRoster = async () => {
    await this.save();
    this.emit();
  };
  private stop(id: string) {
    this.lives.get(id)?.abort();
    this.lives.delete(id);
    this.connections.delete(id);
    const row = this.rows.get(id);
    if (row) {
      row.modpack = null;
      row.activeEndpoint = null;
      row.endpointKind = null;
      row.rttMs = null;
      if (["connected", "connecting", "reconnecting"].includes(row.status)) row.status = "offline";
    }
  }
  selectNode = async (id: string) => {
    if (!this.rows.has(id)) throw Error("节点未登记。");
    ++this.selectionVersion;
    if (this.active && this.active !== id) {
      this.stop(this.active);
    }
    this.active = id;
    return this.probeNode(id);
  };
  probeNode = async (id: string) => {
    const row = this.rows.get(id);
    if (!row) throw Error("节点未登记。");
    if (this.loggingOut === id) return false;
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
      row.lastError = connectionMessage(
        reason,
        endpoint,
        !!this.host.local && this.localEnv?.supported !== false,
      );
      row.rttMs = null;
      row.activeEndpoint = null;
      row.endpointKind = null;
      if (row.status === "tofu-mismatch") {
        this.alert = {
          nodeId: id,
          endpoint,
          oldFingerprint: row.pinnedFingerprint,
          message: row.lastError,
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
          try {
            [ping] = await this.host.ping(ep, id);
          } catch (error) {
            // Only retry a transient signed ping on the sole route. Never replay exchange or writes.
            if (
              row.endpoints.length !== 1 ||
              !["TRANSPORT_OUTCOME_UNKNOWN", "HTTP_503", "NETWORK_ERROR"].includes(code(error))
            )
              throw error;
            await new Promise((resolve) => setTimeout(resolve, 350));
            life.signal.throwIfAborted();
            [ping] = await this.host.ping(ep, id);
          }
          life.signal.throwIfAborted();
          if (ping.nodeId !== id || ping.fingerprint !== row.pinnedFingerprint)
            throw Error("FINGERPRINT_MISMATCH");
          rttMs = performance.now() - start;
          connection = await this.connect(
            ep,
            life.signal,
            (msg, replacement) => {
              if (life.signal.aborted) return;
              if (replacement) {
                void this.probeNode(id);
                return;
              }
              fail(msg ?? "UNAUTHENTICATED");
            },
            {
              nodeId: id,
              nodeName: row.alias || ping.displayName,
              fingerprint: row.pinnedFingerprint,
              activeEndpoint: ep,
              host: this.host,
              isStopping: () => this.localStoppingNodeId === id,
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
          if (failureStatus(code(error)) !== "offline") throw error;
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
        this.connections.set(id, connection);
        if (this.localProfiles.some((p) => p.id === this.localIssue?.profileId && p.nodeId === id))
          this.localIssue = null;
        row.status = "connected";
        this.emit();
        await this.save(id);
        this.emit();
        return !life.signal.aborted;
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
    if (
      this.loggingOut ||
      this.pairing ||
      !preview ||
      preview.id !== id ||
      !preview.endpoints.includes(ep)
    )
      throw Error("配对预览已失效。");
    const selection = this.selectionVersion,
      capture = this.captureVersion;
    this.pairing = true;
    try {
      await this.host.exchange(id, ep);
      // Do not expose the previous identity while the replacement waits for storage.
      this.stop(preview.nodeId);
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
      if (this.pair?.id === id) {
        if (this.captureVersion === capture) ++this.captureVersion;
        this.pair = null;
      }
      this.emit();
      await this.save(preview.nodeId);
      const connected =
        selection === this.selectionVersion
          ? await this.selectNode(preview.nodeId)
          : await this.probeNode(preview.nodeId);
      if (!connected) throw Error("PAIR_HANDSHAKE_FAILED");
    } finally {
      this.pairing = false;
    }
  };
  addManualEndpoint = async (id: string, endpoint: string) => {
    const row = this.rows.get(id),
      ep = endpointOrigin(endpoint);
    if (!row) throw Error("节点未登记。");
    await this.host.approveEndpoint(id, ep);
    if (this.rows.get(id) !== row) return;
    row.endpoints = [...new Set([...row.endpoints, ep])];
    await this.save(id);
    this.emit();
  };
  logoutNode = async (id: string) => {
    const connection = this.connections.get(id);
    const row = this.rows.get(id);
    if (!connection || !row || this.loggingOut || this.localBusyProfileId || this.pairing) return;
    this.loggingOut = id;
    row.lastError = null;
    this.emit();
    try {
      const response = await connection.workbench.request({ op: "session.logout" });
      if (response.kind !== "updated") throw Error("退出未确认");
      try {
        await this.revokeNode(id);
      } catch {
        row.lastError = "主机已确认退出，本机凭据清理尚未确认。请在「主机与连接」核对。";
      }
    } catch {
      row.lastError = "退出尚未确认，请检查连接并核对当前登录授权。";
    } finally {
      this.loggingOut = null;
      this.emit();
    }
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
    await this.save(id);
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
  refreshLocalHost = async (options?: { reuseEnv?: boolean }) => {
    const local = this.host.local;
    if (!local) return;
    const ver = ++this.localVersion;
    this.localRefreshing = true;
    this.emit();
    try {
      const canReuseEnv =
        options?.reuseEnv === true &&
        this.localEnv?.supported === true &&
        Boolean(this.localEnv.resolvedNodePath) &&
        Boolean(this.localEnv.resolvedGlobalCliPath);
      // Keep the desktop recovery entry reachable even when the profile scan fails first.
      const [environment, scan] = await Promise.allSettled([
        canReuseEnv ? this.localEnv! : local.envInspect(),
        local.profilesList(),
      ] as const);
      if (environment.status === "rejected") throw environment.reason;
      const env = environment.value;
      if (ver === this.localVersion) this.localEnv = env;
      if (scan.status === "rejected") throw scan.reason;
      const rawProfiles = scan.value;
      const profiles = env.supported ? rawProfiles : [];
      if (ver === this.localVersion) {
        this.localEnv = env;
        this.localProfiles = profiles;
        this.localProfilesObservedAt = Date.now();
        this.localProfilesStale = false;
        this.localReadError = null;
        const issue = this.localIssue;
        if (
          issue &&
          !profiles.some(
            (p) =>
              p.id === issue.profileId &&
              p.pakkaHome === issue.home &&
              p.sessionId === issue.sessionId &&
              p.state === issue.state,
          )
        )
          this.localIssue = null;
      }
    } catch (error) {
      if (ver === this.localVersion) {
        this.localProfilesStale = true;
        this.localReadError =
          "未能读取最新本机状态。请检查已登记目录的访问权限，再点「刷新状态」。";
      }
      throw error;
    } finally {
      if (ver === this.localVersion) {
        this.localRefreshing = false;
      }
      this.emit();
    }
  };
  private invalidateLocalRead() {
    ++this.localVersion;
    this.localRefreshing = false;
  }
  private async reconcileLocalFailure(
    before: LocalProfileSnapshot | null,
    error: unknown,
    action: "start" | "stop",
  ) {
    const raw = code(error);
    const message = describeLocalError(error);
    if (!before || !message) return;
    await this.refreshLocalHost({ reuseEnv: true }).catch(() => {});
    const current = this.localProfiles.find(
      (p) => p.id === before.id && p.pakkaHome === before.pakkaHome,
    );
    if (!current || (before.sessionId && current.sessionId !== before.sessionId)) return;
    let text = message;
    if (
      [
        "TRANSPORT_OUTCOME_UNKNOWN",
        "LOCAL_STATE_CHANGED",
        "LOCAL_HANDSHAKE_FAILED",
        "UNAUTHENTICATED",
      ].includes(raw)
    ) {
      if (action === "stop")
        text = "未收到完整的停机确认。请查看最新状态和原终端，勿强制结束进程。";
      else if (
        !this.localProfilesStale &&
        current.state === "running" &&
        current.nodeId &&
        (raw === "UNAUTHENTICATED" || this.rows.get(current.nodeId)?.status === "auth-expired")
      )
        text = "主机在运行，原登录已失效。请点「连接并接管」重新授权。";
      else if (!this.localProfilesStale && current.state === "running")
        text = "本机实例正在运行，工作台连接还未确认。请点「连接并接管」，无需重新启动。";
      else if (!this.localProfilesStale && current.state === "opening")
        text = "主机仍在启动。请点「等待就绪并连接」，无需再次启动。";
      else text = "本次启动或连接未获确认。请点「刷新状态」，确认已停止后再查看本次运行日志。";
    }
    this.localIssue = {
      profileId: current.id,
      home: current.pakkaHome,
      sessionId: current.sessionId,
      state: current.state,
      text,
      legacyWriter: /^LOCAL_WRITER_LEGACY_[1-9]\d{0,9}$/.test(raw),
    };
  }
  configureLocalEnv = async (config: LocalHostEnvConfig) => {
    const local = this.host.local;
    if (!local) throw Error("LOCAL_HOST_UNSUPPORTED");
    const env = await local.envConfigure(config);
    const profiles = env.supported ? await local.profilesList() : [];
    this.invalidateLocalRead();
    this.localEnv = env;
    this.localProfiles = profiles;
    this.localProfilesStale = false;
    this.localReadError = null;
    this.localIssue = null;
    this.emit();
    return env;
  };
  saveLocalProfile = async (input: { id?: string; name: string; pakkaHome: string }) => {
    const local = this.host.local;
    if (!local) throw Error("LOCAL_HOST_UNSUPPORTED");
    const snap = await local.profileSave(input);
    this.invalidateLocalRead();
    const idx = this.localProfiles.findIndex((p) => p.id === snap.id);
    if (idx >= 0) {
      const next = [...this.localProfiles];
      next[idx] = snap;
      this.localProfiles = next;
    } else {
      this.localProfiles = [...this.localProfiles, snap];
    }
    this.emit();
    return snap;
  };
  removeLocalProfile = async (id: string) => {
    const local = this.host.local;
    if (!local) throw Error("LOCAL_HOST_UNSUPPORTED");
    await local.profileRemove(id);
    this.invalidateLocalRead();
    this.localProfiles = this.localProfiles.filter((p) => p.id !== id);
    this.emit();
  };
  startLocalProfile = async (id: string, initialCwd?: string): Promise<LocalStartResult> => {
    const local = this.host.local;
    if (!local) throw Error("LOCAL_HOST_UNSUPPORTED");
    if (this.localBusyProfileId) throw Error("另一个本机实例操作正在执行中。");
    if (this.loggingOut) throw Error("正在退出登录，请稍后再进入工作台。");
    const originalUpgrade = this.localUpgradeReference(id);
    const selection = this.selectionVersion;
    const known = this.localProfiles.find((p) => p.id === id) ?? null;
    this.localIssue = null;
    this.localBusyProfileId = id;
    this.emit();
    try {
      const result = await local.startAndPair(id, initialCwd);
      if (originalUpgrade && result.profile.sessionId !== originalUpgrade.sessionId)
        throw Error("LOCAL_STATE_CHANGED");
      this.invalidateLocalRead();
      this.localProfiles = this.localProfiles.some((p) => p.id === result.profile.id)
        ? this.localProfiles.map((p) => (p.id === result.profile.id ? result.profile : p))
        : [...this.localProfiles, result.profile];
      const ep = endpointOrigin(result.activeEndpoint);
      this.stop(result.nodeId);
      const existing = this.rows.get(result.nodeId);
      const mergedEndpoints = [
        ...new Set([ep, ...result.endpoints.map(endpointOrigin), ...(existing?.endpoints ?? [])]),
      ];
      this.rows.set(
        result.nodeId,
        view({
          nodeId: result.nodeId,
          displayName: result.displayName || result.profile.name || result.nodeId,
          alias: existing?.alias ?? (result.profile.builtin ? "" : result.profile.name),
          endpoints: mergedEndpoints,
          pinnedFingerprint: result.fingerprint,
          lastEndpoint: ep,
          lastProtocol: existing?.lastProtocol ?? null,
          lastSummary: existing?.lastSummary ?? null,
          addedAt: existing?.addedAt ?? Date.now(),
        }),
      );
      this.emit();
      await this.save(result.nodeId);
      const connected =
        selection === this.selectionVersion
          ? await this.selectNode(result.nodeId)
          : await this.probeNode(result.nodeId);
      if (!connected) {
        const status = this.rows.get(result.nodeId)?.status;
        throw Error(
          status === "auth-expired"
            ? "UNAUTHENTICATED"
            : status === "tofu-mismatch"
              ? "FINGERPRINT_MISMATCH"
              : "LOCAL_HANDSHAKE_FAILED",
        );
      }
      return result;
    } catch (error) {
      await this.reconcileLocalFailure(known, error, "start");
      const errCode = code(error);
      if (errCode === "FINGERPRINT_MISMATCH" && known?.nodeId) {
        const row = this.rows.get(known.nodeId);
        if (row) {
          this.alert = {
            nodeId: known.nodeId,
            endpoint: known.origin ?? row.lastEndpoint ?? row.endpoints[0] ?? "http://127.0.0.1",
            oldFingerprint: row.pinnedFingerprint,
            message: connectionMessage(errCode),
          };
        }
      }
      throw error;
    } finally {
      this.localBusyProfileId = null;
      this.emit();
    }
  };
  stopLocalProfile = async (id: string): Promise<LocalProfileSnapshot> => {
    const local = this.host.local;
    if (!local) throw Error("LOCAL_HOST_UNSUPPORTED");
    if (this.localBusyProfileId) throw Error("另一个本机实例操作正在执行中。");
    const before = this.localProfiles.find((p) => p.id === id) ?? null;
    this.localBusyProfileId = id;
    this.localIssue = null;
    this.localStoppingNodeId = before?.nodeId ?? null;
    this.emit();
    try {
      const snap = await local.stop(id);
      this.invalidateLocalRead();
      this.localProfiles = this.localProfiles.map((p) => (p.id === snap.id ? snap : p));
      const stoppedNodeId = before?.nodeId ?? snap.nodeId;
      if (stoppedNodeId) {
        this.stop(stoppedNodeId);
        const row = this.rows.get(stoppedNodeId);
        if (row) {
          row.status = "offline";
          row.activeEndpoint = null;
          row.endpointKind = null;
          row.rttMs = null;
          row.modpack = null;
        }
      }
      return snap;
    } catch (error) {
      await this.reconcileLocalFailure(before, error, "stop");
      throw error;
    } finally {
      this.localStoppingNodeId = null;
      this.localBusyProfileId = null;
      this.emit();
    }
  };
  localUpgradeReference = (id: string): UpgradePreview | null => {
    const raw = this.storage?.getItem(`pakka.local-upgrade.${id}`);
    if (!raw || raw === "null") return null;
    const profile = this.localProfiles.find((p) => p.id === id);
    try {
      const ref = JSON.parse(raw);
      if (
        !profile ||
        ref.home !== profile.pakkaHome ||
        !/^[a-f0-9]{64}$/.test(ref.releaseId) ||
        !/^[a-f0-9-]{36}$/i.test(ref.sessionId) ||
        typeof ref.version !== "string" ||
        ref.version.length > 96
      )
        throw Error("LOCAL_STATE_CHANGED");
      return { releaseId: ref.releaseId, sessionId: ref.sessionId, version: ref.version };
    } catch {
      throw Error("LOCAL_STATE_CHANGED");
    }
  };
  previewLocalUpgrade = async (id: string) => {
    if (this.localUpgradeReference(id)) throw Error("TRANSPORT_OUTCOME_UNKNOWN");
    if (!this.host.local?.upgradePreview) throw Error("LOCAL_HOST_UNSUPPORTED");
    return this.host.local.upgradePreview(id);
  };
  applyLocalUpgrade = async (id: string, offer: UpgradeOffer) => {
    if (!this.host.local?.upgradeApply || !this.storage) throw Error("LOCAL_HOST_UNSUPPORTED");
    if (this.localUpgradeReference(id) || this.localBusyProfileId)
      throw Error("TRANSPORT_OUTCOME_UNKNOWN");
    const profile = this.localProfiles.find((p) => p.id === id);
    if (!profile) throw Error("LOCAL_STATE_CHANGED");
    // Persist only the original operation identity, before any native write. Never persist the IPC token.
    this.storage.setItem(
      `pakka.local-upgrade.${id}`,
      JSON.stringify({ home: profile.pakkaHome, ...offer.preview }),
    );
    this.localBusyProfileId = id;
    this.emit();
    try {
      const result = await this.host.local.upgradeApply(offer.token);
      if (
        result.sessionId !== offer.preview.sessionId ||
        result.releaseId !== offer.preview.releaseId
      )
        throw Error("TRANSPORT_OUTCOME_UNKNOWN");
      return result;
    } catch (error) {
      if (["LOCAL_ACTION_DECLINED", "LOCAL_UPGRADE_BEFORE_STOP"].includes(code(error)))
        this.storage.setItem(`pakka.local-upgrade.${id}`, "null");
      throw error;
    } finally {
      this.localBusyProfileId = null;
      this.emit();
    }
  };
  completeLocalUpgrade = async (id: string) => {
    const ref = this.localUpgradeReference(id);
    if (!ref || !this.host.local || !this.storage) throw Error("LOCAL_STATE_CHANGED");
    const receipt = await this.queryLocalUpgrade(id);
    const profiles = await this.host.local.profilesList();
    const profile = profiles.find((p) => p.id === id);
    const current = this.localUpgradeReference(id);
    if (
      receipt.phase !== "activated" ||
      current?.releaseId !== ref.releaseId ||
      current.sessionId !== ref.sessionId ||
      profile?.pakkaHome !== this.localProfiles.find((p) => p.id === id)?.pakkaHome ||
      profile?.state !== "running" ||
      profile.sessionId !== ref.sessionId ||
      profile.runningRelease?.id !== ref.releaseId
    )
      throw Error("LOCAL_STATE_CHANGED");
    this.storage.setItem(`pakka.local-upgrade.${id}`, "null");
    this.invalidateLocalRead();
    this.localProfiles = profiles;
    this.emit();
  };
  queryLocalUpgrade = async (id: string) => {
    const ref = this.localUpgradeReference(id);
    if (!ref || !this.host.local?.upgradeStatus) throw Error("LOCAL_STATE_CHANGED");
    const result = await this.host.local.upgradeStatus(id, ref.releaseId, ref.sessionId);
    if (result.releaseId !== ref.releaseId || result.sessionId !== ref.sessionId)
      throw Error("TRANSPORT_OUTCOME_UNKNOWN");
    return result;
  };
  readLocalLogs = async (id: string, maxBytes?: number) => {
    const local = this.host.local;
    if (!local) throw Error("LOCAL_HOST_UNSUPPORTED");
    return local.readLogs(id, maxBytes);
  };
  pickLocalDirectory = async (title?: string) => {
    const local = this.host.local;
    if (!local) return null;
    return local.pickDirectory(title);
  };
  dispose = () => {
    ++this.captureVersion;
    this.invalidateLocalRead();
    for (const id of this.lives.keys()) this.stop(id);
    this.listeners.clear();
  };
}
