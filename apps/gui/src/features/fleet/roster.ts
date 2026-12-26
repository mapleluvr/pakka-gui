import { decodeFingerprint, decodeNodeId, endpointOrigin } from "@pakka/gui-fleet";
import type { Ping } from "@pakka/gui-tauri-bridge";

export interface RosterNode {
  nodeId: string;
  displayName: string;
  alias: string;
  endpoints: readonly string[];
  pinnedFingerprint: string;
  lastEndpoint: string | null;
  lastProtocol: Ping["protocol"] | null;
  lastSummary: Ping["summary"] | null;
  addedAt: number;
}
export type RosterStorage = Pick<Storage, "getItem" | "setItem">;
const storageKey = "pakka.gui.fleet.v1";
function metadata(row: RosterNode): RosterNode {
  const endpoints = [...new Set(row.endpoints.map(endpointOrigin))];
  if (
    !endpoints.length ||
    endpoints.length > 64 ||
    typeof row.alias !== "string" ||
    typeof row.displayName !== "string" ||
    !Number.isSafeInteger(row.addedAt)
  )
    throw Error("无效节点记录");
  const p = row.lastProtocol,
    s = row.lastSummary;
  const uint = (n: number) => {
    if (!Number.isSafeInteger(n) || n < 0) throw Error("无效节点记录");
    return n;
  };
  return {
    nodeId: decodeNodeId(row.nodeId),
    displayName: row.displayName,
    alias: row.alias,
    endpoints,
    pinnedFingerprint: decodeFingerprint(row.pinnedFingerprint),
    lastEndpoint:
      row.lastEndpoint && endpoints.includes(row.lastEndpoint) ? row.lastEndpoint : null,
    lastProtocol: p
      ? {
          pocketMin: uint(p.pocketMin),
          pocketMax: uint(p.pocketMax),
          pocketVersion: uint(p.pocketVersion),
          webuiServiceApi: uint(p.webuiServiceApi),
          extensionRpcApi: uint(p.extensionRpcApi),
          uiApiSupported: p.uiApiSupported.map(uint),
        }
      : null,
    lastSummary: s
      ? { personalMode: s.personalMode === true, extensionCount: uint(s.extensionCount) }
      : null,
    addedAt: row.addedAt,
  };
}
export function readRoster(storage?: RosterStorage): RosterNode[] {
  try {
    const parsed: unknown = JSON.parse(storage?.getItem(storageKey) ?? "[]");
    return Array.isArray(parsed)
      ? parsed.flatMap((row) => {
          try {
            return [metadata(row)];
          } catch {
            return [];
          }
        })
      : [];
  } catch {
    return [];
  }
}
export function saveRoster(storage: RosterStorage | undefined, nodes: Iterable<RosterNode>) {
  storage?.setItem(storageKey, JSON.stringify(Array.from(nodes, metadata)));
}
export function endpointKind(endpoint: string): "local" | "lan" | "easytier" | "wan" {
  const h = new URL(endpoint).hostname;
  if (h === "localhost" || h === "[::1]" || h.startsWith("127.")) return "local";
  if (/^10\.|^100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(h)) return "easytier";
  if (/^192\.168\.|^172\.(?:1[6-9]|2\d|3[01])\.|\.local$|^\[(?:fc|fd|fe80:)/i.test(h)) return "lan";
  return "wan";
}
