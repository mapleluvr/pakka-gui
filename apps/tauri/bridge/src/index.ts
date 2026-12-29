import { checkedIdentity, type IdentityBinding } from "./identity.ts";
export { createAutoGuiHost, detectHostRuntime } from "./runtime.ts";
export type { IdentityBinding } from "./identity.ts";
export { createBrowserFallbackHost } from "./browser.ts";

export interface PairPreview {
  readonly id: string;
  readonly nodeId: string;
  readonly fingerprint: string;
  readonly endpoints: readonly string[];
  readonly name: string | null;
}
export interface Ping {
  readonly kind: "pakka.node.ping";
  readonly schema: 1;
  readonly nodeId: string;
  readonly bootId: string;
  readonly fingerprint: string;
  readonly publicKey: string;
  readonly signature: string;
  readonly timestamp: number;
  readonly serverId: string;
  readonly displayName: string;
  readonly protocol: {
    readonly pocketVersion: number;
    readonly pocketMin: number;
    readonly pocketMax: number;
    readonly webuiServiceApi: number;
    readonly extensionRpcApi: number;
    readonly uiApiSupported: readonly number[];
  };
  readonly summary: { readonly personalMode: boolean; readonly extensionCount: number };
}
export type PinStatus = "FirstPin" | "VerifiedMatch" | "VerifiedReboot";
export interface SharedCaptureItem {
  readonly id: string;
  readonly receivedAt: number;
  readonly files?: readonly string[];
  readonly title: string | null;
  readonly text: string | null;
  readonly url: string | null;
  readonly targetHint: string | null;
}
export interface HostReply {
  readonly status: number;
  readonly bytes: Uint8Array;
}
export interface LocalHostEnvConfig {
  readonly nodePath: string | null;
  readonly cliEntryPath: string | null;
}
export interface LocalHostEnvStatus {
  readonly supported: boolean;
  readonly config: LocalHostEnvConfig;
  readonly resolvedNodePath: string | null;
  readonly nodeVersion: string | null;
  readonly resolvedGlobalCliPath: string | null;
  readonly diagnostic: string | null;
}
export type LocalProfileState =
  | "running"
  | "opening"
  | "stopping"
  | "stopped"
  | "needs_init"
  | "blocked_maintenance"
  | "blocked_recovery_hold"
  | "blocked_unconfirmed_startup"
  | "blocked_unconfirmed_shutdown"
  | "invalid_home";
export interface LocalProfileSnapshot {
  readonly id: string;
  readonly name: string;
  readonly pakkaHome: string;
  readonly builtin: boolean;
  readonly state: LocalProfileState;
  readonly configuredTarget: string | null;
  readonly releaseId: string | null;
  /** Startup entry observation from private local-status; absent on older hosts. */
  readonly runningRelease?: {
    readonly id: string;
    readonly version: string;
    readonly entrySha256: string;
  } | null;
  readonly releaseValid: boolean | null;
  readonly releaseVerification?: "verified" | "cached";
  readonly releaseObservedAtMs?: number;
  readonly pid: number | null;
  readonly origin: string | null;
  readonly nodeId: string | null;
  readonly fingerprint: string | null;
  readonly sessionId: string | null;
  readonly canGracefulStop: boolean;
  readonly blockerDetail: string | null;
  readonly logPath: string;
}
export interface LocalStartResult {
  readonly profile: LocalProfileSnapshot;
  readonly action: "attached" | "spawned";
  readonly paired: boolean;
  readonly nodeId: string;
  readonly displayName: string;
  readonly fingerprint: string;
  readonly activeEndpoint: string;
  readonly endpoints: readonly string[];
}
export interface UpgradePreview {
  readonly releaseId: string;
  readonly version: string;
  readonly sessionId: string;
}
export interface UpgradeOffer {
  readonly token: string;
  readonly preview: UpgradePreview;
}
export interface GuiLocalSupervisor {
  upgradePreview?(id: string): Promise<UpgradeOffer | null>;
  upgradeApply?(token: string): Promise<UpgradePreview>;
  upgradeStatus?(
    id: string,
    releaseId: string,
    sessionId: string,
  ): Promise<{ releaseId: string; sessionId: string; phase: string }>;
  envInspect(): Promise<LocalHostEnvStatus>;
  envConfigure(config: LocalHostEnvConfig): Promise<LocalHostEnvStatus>;
  profilesList(): Promise<LocalProfileSnapshot[]>;
  profileSave(input: {
    id?: string;
    name: string;
    pakkaHome: string;
  }): Promise<LocalProfileSnapshot>;
  profileRemove(id: string): Promise<void>;
  startAndPair(id: string, initialCwd?: string): Promise<LocalStartResult>;
  stop(id: string): Promise<LocalProfileSnapshot>;
  readLogs(id: string, maxBytes?: number): Promise<string>;
  pickDirectory(title?: string): Promise<string | null>;
}
export interface ManagementBinding {
  readonly targetId: string;
  readonly endpoint: string;
  readonly certificateSha256: string;
  readonly loginId: string;
  readonly expiresAt: number;
}
export interface ManagementStatus {
  readonly targetId: string;
  readonly state: "running" | "stopped";
  readonly releases: readonly { id: string; version: string }[];
  readonly selectedRelease: { id: string; version: string } | null;
  readonly runtime?: { sessionId: string; runningRelease?: { id: string; version: string } };
}
export interface ManagementReceipt {
  readonly id: string;
  readonly phase: string;
  readonly intent?: string;
}
export interface GuiHostManagement {
  binding(nodeId: string): Promise<ManagementBinding | null>;
  connect(nodeId: string, sessionId: string, identity: IdentityBinding): Promise<ManagementBinding>;
  request(nodeId: string, sessionId: string, body: Record<string, unknown>): Promise<unknown>;
}
/** Reference an event from the active login. The native host retrieves its destination. */
export interface ProviderLinkRef {
  flowId: string;
  provider: string;
  type: "api_key" | "oauth";
  kind: "auth_url" | "device_code" | "info";
  eventIndex: number;
  linkIndex?: number;
  digest: number[];
}
export interface GuiNativeHost {
  openProviderLink?(
    nodeId: string,
    identity: IdentityBinding,
    link: ProviderLinkRef,
  ): Promise<void>;
  readonly management?: GuiHostManagement;
  readonly local?: GuiLocalSupervisor;
  approveEndpoint(nodeId: string, endpoint: string): Promise<void>;
  /** With a nodeId, success also confirms the endpoint is its active, approved relay route. */
  ping(endpoint: string, nodeId?: string): Promise<[Ping, PinStatus]>;
  parsePairUri(uri: string): Promise<PairPreview>;
  previewCapture(id: string): Promise<PairPreview>;
  exchange(id: string, endpoint: string): Promise<void>;
  request(
    nodeId: string,
    method: string,
    path: string,
    body?: string,
    identity?: IdentityBinding,
  ): Promise<HostReply>;
  fetchAsset(nodeId: string, path: string, identity?: IdentityBinding): Promise<HostReply>;
  stream(
    nodeId: string,
    path: string,
    onBytes: (chunk: Uint8Array) => void,
    signal: AbortSignal,
    identity?: IdentityBinding,
  ): Promise<void>;
  shareDrain(): Promise<SharedCaptureItem[]>;
  shareAck(id: string): Promise<void>;
  revoke(nodeId: string): Promise<void>;
  approveRotation(nodeId: string, oldFingerprint: string): Promise<void>;
}
export interface NativeIpc {
  invoke<T>(command: string, args: Record<string, unknown>): Promise<T>;
  /** Return a Tauri v2 Channel<number[]> with onmessage set to receive. */
  channel?(receive: (chunk: number[]) => void): object;
}
export function createTauriNativeHost(ipc: NativeIpc): GuiNativeHost {
  const call = <T>(command: string, args: Record<string, unknown>) => ipc.invoke<T>(command, args);
  const reply = async (command: string, args: Record<string, unknown>) => {
    const { status, bytes } = await call<{ status: number; bytes: number[] }>(command, args);
    return { status, bytes: Uint8Array.from(bytes) };
  };
  return {
    management: {
      binding: (nodeId) => call("gui_management_binding", { nodeId }),
      connect: (nodeId, sessionId, identity) =>
        call("gui_management_connect", {
          nodeId,
          sessionId,
          identity: checkedIdentity(identity, nodeId),
        }),
      request: (nodeId, sessionId, body) =>
        call("gui_management_request", { nodeId, sessionId, body }),
    },
    local: {
      upgradePreview: (id) => call("gui_local_upgrade_preview", { id }),
      upgradeApply: (token) => call("gui_local_upgrade_apply", { token }),
      upgradeStatus: (id, releaseId, sessionId) =>
        call("gui_local_upgrade_status", { id, releaseId, sessionId }),
      envInspect: () => call("gui_local_env_inspect", {}),
      envConfigure: (config) => call("gui_local_env_configure", { config }),
      profilesList: () => call("gui_local_profiles_list", {}),
      profileSave: (input) => call("gui_local_profile_save", { input }),
      profileRemove: (id) => call("gui_local_profile_remove", { id }),
      startAndPair: (id, initialCwd) => call("gui_local_start_and_pair", { id, initialCwd }),
      stop: (id) => call("gui_local_stop", { id }),
      readLogs: (id, maxBytes) => call("gui_local_read_logs", { id, maxBytes }),
      pickDirectory: (title) => call("gui_local_pick_directory", { title }),
    },
    approveEndpoint: (nodeId, endpoint) => call("gui_approve_endpoint", { nodeId, endpoint }),
    ping: (endpoint, nodeId) => call("gui_ping_node", { endpoint, nodeId }),
    parsePairUri: (uri) => call("gui_pair_uri_parse", { uri }),
    previewCapture: (id) => call("gui_pair_uri_parse", { id }),
    exchange: (id, endpoint) => call("gui_exchange_and_vault_token", { id, endpoint }),
    async openProviderLink(nodeId, identity, link) {
      const bound = checkedIdentity(identity, nodeId);
      if (!bound?.personId || !bound.serverId) throw Error("INVALID_INPUT");
      const { flowId, provider, type, kind, eventIndex, linkIndex, digest } = link;
      return call<void>("gui_open_provider_link", {
        nodeId,
        identity: bound,
        link: {
          flowId,
          provider,
          type,
          kind,
          eventIndex,
          digest,
          ...(linkIndex === undefined ? {} : { linkIndex }),
        },
      });
    },
    async request(nodeId, method, path, body, identity) {
      return reply("gui_native_request", {
        nodeId,
        method,
        path,
        body,
        identity: checkedIdentity(identity, nodeId),
      });
    },
    async fetchAsset(nodeId, path, identity) {
      return reply("gui_native_fetch_asset", {
        nodeId,
        path,
        identity: checkedIdentity(identity, nodeId),
      });
    },
    async stream(nodeId, path, onBytes, signal, identity) {
      signal.throwIfAborted();
      if (!ipc.channel) throw Error("CHANNEL_REQUIRED");
      const streamId = crypto.randomUUID();
      const channel = ipc.channel((bytes) => {
        if (!signal.aborted) onBytes(Uint8Array.from(bytes));
      });
      const cancel = () => {
        void call("gui_stream_cancel", { streamId }).catch(() => {});
      };
      signal.addEventListener("abort", cancel, { once: true });
      try {
        await call("gui_native_stream", {
          nodeId,
          path,
          streamId,
          channel,
          identity: checkedIdentity(identity, nodeId),
        });
      } finally {
        signal.removeEventListener("abort", cancel);
      }
    },
    shareDrain: () => call("gui_share_drain", {}),
    shareAck: (id) => call("gui_share_ack", { id }),
    revoke: (nodeId) => call("gui_vault_revoke", { nodeId }),
    approveRotation: (nodeId, oldFingerprint) =>
      call("gui_tofu_approve_rotation", { nodeId, oldFingerprint }),
  };
}
