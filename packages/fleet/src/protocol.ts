import {
  extensionId,
  publicPath,
  type ExtensionInterface,
  type ExtensionMetadata,
} from "@pakka/protocol/extensions";
import type { PocketPerson } from "@pakka/protocol/pocket";

// Decode into fresh records. Extra wire fields (in particular credentials) never ride along.
function invalid(field: string): never {
  throw new TypeError(`Invalid ${field}`);
}
function record(v: unknown): Record<string, unknown> {
  if (!v || typeof v !== "object" || Array.isArray(v)) invalid("record");
  return v as Record<string, unknown>;
}
function string(v: unknown): string {
  return typeof v === "string" ? v : invalid("string");
}
function boolean(v: unknown): boolean {
  return typeof v === "boolean" ? v : invalid("boolean");
}
function uint(v: unknown): number {
  return typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : invalid("integer");
}
function match(v: unknown, re: RegExp, field: string): string {
  const s = string(v);
  return re.test(s) ? s : invalid(field);
}
function one<const T extends readonly string[]>(v: unknown, ...options: T): T[number] {
  return typeof v === "string" && options.includes(v) ? v : invalid("enum");
}
function list<T>(v: unknown, decode: (item: unknown) => T): readonly T[] {
  return Array.isArray(v) ? Array.from(v, decode) : invalid("array");
}
function identity(v: unknown) {
  return match(v, /^[^\s\x00-\x1f\x7f]{1,256}$/u, "identity");
}
export const decodeNodeId = (v: unknown) => match(v, /^node_[A-Za-z0-9_-]{22}$/u, "nodeId");
export const decodeFingerprint = (v: unknown) =>
  match(v, /^ed25519-sha256:[0-9a-f]{64}$/u, "fingerprint");
export const decodeHash = (v: unknown) => match(v, /^[0-9a-f]{64}$/u, "sha256");
export const decodeSessionToken = (v: unknown) => match(v, /^[A-Za-z0-9_-]{43}$/u, "sessionToken");
const decodePairToken = (v: unknown) => match(v, /^[A-Za-z0-9_-]{16,512}$/u, "pairToken");
const bootId = (v: unknown) => match(v, /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/iu, "bootId");
function node(v: Record<string, unknown>) {
  return {
    nodeId: decodeNodeId(v.nodeId),
    bootId: bootId(v.bootId),
    serverId: identity(v.serverId),
  } as const;
}
function header(v: Record<string, unknown>, kind: string) {
  if (v.kind !== kind || v.schema !== 1) invalid("wire schema");
}
export function decodeGuiNodePingResponse(input: unknown) {
  const v = record(input);
  header(v, "pakka.node.ping");
  const p = record(v.protocol),
    s = record(v.summary);
  const pocketMin = uint(p.pocketMin),
    pocketMax = uint(p.pocketMax),
    pocketVersion = uint(p.pocketVersion);
  if (pocketVersion < pocketMin || pocketVersion > pocketMax) invalid("pocket range");
  return {
    kind: "pakka.node.ping",
    schema: 1,
    ...node(v),
    displayName: string(v.displayName),
    fingerprint: decodeFingerprint(v.fingerprint),
    publicKey: match(v.publicKey, /^[A-Za-z0-9+/]{59}=$/u, "Ed25519 SPKI"),
    timestamp: uint(v.timestamp),
    signature: match(v.signature, /^[A-Za-z0-9_-]{86}$/u, "signature"),
    protocol: {
      pocketMin,
      pocketMax,
      pocketVersion,
      webuiServiceApi: uint(p.webuiServiceApi),
      extensionRpcApi: uint(p.extensionRpcApi),
      uiApiSupported: list(p.uiApiSupported, uint),
    },
    summary: { personalMode: boolean(s.personalMode), extensionCount: uint(s.extensionCount) },
  } as const;
}
export type GuiNodePingResponse = ReturnType<typeof decodeGuiNodePingResponse>;
export interface GuiTokenExchangeRequest {
  readonly kind: "pair" | "invite" | "session";
  readonly token: string;
  readonly name?: string;
  readonly deviceName?: string;
}
export function decodeGuiTokenExchangeRequest(input: unknown): GuiTokenExchangeRequest {
  const v = record(input),
    kind = one(v.kind, "pair", "session", "invite");
  return {
    kind,
    token:
      kind === "session"
        ? decodeSessionToken(v.token)
        : kind === "pair"
          ? decodePairToken(v.token)
          : identity(v.token),
    ...(v.name === undefined ? {} : { name: string(v.name) }),
    ...(v.deviceName === undefined ? {} : { deviceName: string(v.deviceName) }),
  };
}
function person(input: unknown): PocketPerson {
  const p = record(input);
  return {
    id: identity(p.id),
    name: string(p.name),
    role: one(p.role, "admin", "driver", "sender", "viewer"),
    active: boolean(p.active),
    resources: p.resources === "*" ? "*" : list(p.resources, identity),
  };
}
export function decodeGuiTokenExchangeResponse(input: unknown) {
  const v = record(input);
  return {
    kind: one(v.kind, "pakka.token.issued"),
    ...node(v),
    sessionToken: decodeSessionToken(v.sessionToken),
    expiresAt: uint(v.expiresAt),
    fingerprint: decodeFingerprint(v.fingerprint),
    person: person(v.person),
  } as const;
}
export type GuiTokenExchangeResponse = ReturnType<typeof decodeGuiTokenExchangeResponse>;
const assetPath = (v: unknown) => (publicPath(v) ? v : invalid("asset path"));
export function decodeGuiModpackAsset(input: unknown) {
  const v = record(input);
  return {
    path: assetPath(v.path),
    sha256: decodeHash(v.sha256),
    bytes: uint(v.bytes),
    contentType: string(v.contentType),
  } as const;
}
export type GuiModpackAsset = ReturnType<typeof decodeGuiModpackAsset>;
function webui(input: unknown, requiresAssets: boolean) {
  const v = record(input);
  const assets = list(v.assets, decodeGuiModpackAsset),
    entryAsset = assetPath(v.entryAsset),
    styleAssets = list(v.styleAssets, assetPath),
    paths = new Set(assets.map((a) => a.path));
  if (
    paths.size !== assets.length ||
    (requiresAssets && ![entryAsset, ...styleAssets].every((p) => paths.has(p)))
  )
    invalid("asset references");
  return {
    uiApi: uint(v.uiApi),
    runtime: string(v.runtime),
    entryAsset,
    styleAssets,
    bundleSha256: decodeHash(v.bundleSha256),
    assets,
  } as const;
}
export type GuiModpackWebUiFacet = ReturnType<typeof webui>;
function metadata(input: unknown): ExtensionMetadata {
  const v = record(input);
  return {
    description: string(v.description),
    publisher: string(v.publisher),
    source: string(v.source),
    interaction: string(v.interaction),
    capabilities: string(v.capabilities),
  };
}
function iface(input: unknown): ExtensionInterface {
  const v = record(input);
  return {
    id: identity(v.id),
    title: string(v.title),
    slot: one(v.slot, "page", "sheet", "panel", "settings", "custom"),
    scope: one(v.scope, "app", "conversation"),
    export: string(v.export),
    navigation: boolean(v.navigation),
  };
}
function entry(input: unknown) {
  const v = record(input),
    facets = record(v.facets),
    enabled = boolean(v.enabled),
    state = one(v.state, "loading", "ready", "unknown", "disabled");
  return {
    id: extensionId(v.id) ? v.id : invalid("extension id"),
    version: identity(v.version),
    generation: identity(v.generation),
    enabled,
    state,
    facets: {
      backend: boolean(facets.backend),
      agent: boolean(facets.agent),
      client: boolean(facets.client),
      webui: facets.webui === null ? null : webui(facets.webui, enabled && state === "ready"),
    },
    ...(v.metadata === undefined ? {} : { metadata: metadata(v.metadata) }),
    interfaces: list(v.interfaces, iface),
  } as const;
}
export type GuiModpackEntry = ReturnType<typeof entry>;
export function decodeGuiModpackManifest(
  input: unknown,
  onInvalidEntry?: (id: string, message: string) => void,
) {
  const v = record(input);
  header(v, "pakka.node.modpack");
  return {
    kind: "pakka.node.modpack",
    schema: 1,
    ...node(v),
    extensions: decodeEntries(v.extensions, onInvalidEntry),
  } as const;
}
function decodeEntries(
  input: unknown,
  onInvalidEntry?: (id: string, message: string) => void,
): readonly GuiModpackEntry[] {
  if (!Array.isArray(input)) invalid("array");
  const entries: GuiModpackEntry[] = [];
  for (const item of input) {
    try {
      entries.push(entry(item));
    } catch (error) {
      if (!onInvalidEntry) throw error;
      const id =
        typeof item === "object" && item !== null && "id" in item && extensionId(item.id)
          ? item.id
          : "?";
      onInvalidEntry(id, error instanceof Error ? error.message : "Invalid extension");
    }
  }
  return entries;
}
export type GuiModpackManifest = ReturnType<typeof decodeGuiModpackManifest>;

export function endpointOrigin(value: string): string {
  if (!/^https?:\/\/[^/?#@\\\s]+\/?$/iu.test(value)) invalid("endpoint origin");
  try {
    return new URL(value).origin;
  } catch {
    return invalid("endpoint origin");
  }
}
export interface PairDescriptor {
  readonly nodeId: string;
  readonly fingerprint: string;
  readonly token: string;
  readonly endpoints: readonly string[];
  readonly name?: string;
}
export function parsePairUri(uri: string): PairDescriptor {
  if (
    !uri.startsWith("pakka://pair?") ||
    uri.length > 16384 ||
    uri.includes("#") ||
    /%(?![a-f\d]{2})/iu.test(uri)
  )
    invalid("pair URI");
  const params = new URLSearchParams(uri.slice("pakka://pair?".length));
  const field = (key: string) => {
    const values = params.getAll(key);
    return values.length === 1 ? values[0]! : invalid("pair fields");
  };
  if (field("v") !== "1") invalid("pair version");
  const endpoints = params.getAll("ep").map(endpointOrigin);
  if (!endpoints.length || endpoints.length > 64) invalid("pair endpoints");
  return {
    nodeId: decodeNodeId(field("node")),
    fingerprint: decodeFingerprint(field("fp")),
    token: decodePairToken(field("token")),
    endpoints,
    ...(params.has("name") ? { name: field("name") } : {}),
  };
}
export function serializePairUri(pair: PairDescriptor): string {
  const params = new URLSearchParams({
    v: "1",
    node: decodeNodeId(pair.nodeId),
    fp: decodeFingerprint(pair.fingerprint),
    token: decodePairToken(pair.token),
  });
  for (const ep of pair.endpoints) params.append("ep", endpointOrigin(ep));
  if (pair.name !== undefined) params.set("name", string(pair.name));
  const uri = `pakka://pair?${params}`;
  parsePairUri(uri);
  return uri;
}
