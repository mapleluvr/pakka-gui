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
interface RosterRead {
  raw: string | null;
  rows: Map<string, RosterNode>;
  issue: "read" | "partial" | null;
}
function read(storage?: RosterStorage): RosterRead {
  const rows = new Map<string, RosterNode>();
  try {
    const raw = storage?.getItem(storageKey) ?? null;
    const parsed: unknown = JSON.parse(raw ?? "[]");
    if (!Array.isArray(parsed)) throw Error();
    const seen = new Set<string>();
    let partial = false;
    for (const value of parsed) {
      try {
        const id = decodeNodeId(value?.nodeId);
        if (seen.has(id)) {
          rows.delete(id);
          partial = true;
          continue;
        }
        seen.add(id);
        const node = metadata(value);
        // Unknown schema or additional fields must survive verbatim.
        if (
          Object.keys(value).some((k) => !Object.hasOwn(node, k)) ||
          Object.entries(node).some(
            ([key, normalized]) => JSON.stringify(value[key]) !== JSON.stringify(normalized),
          )
        )
          partial = true;
        rows.set(id, node);
      } catch {
        partial = true;
      }
    }
    return { raw, rows, issue: partial ? "partial" : null };
  } catch {
    return { raw: null, rows, issue: "read" };
  }
}
type Problem = "partial" | "read" | "changed" | "write" | "memory";
const messages: Record<Problem, string> = {
  partial: "只能读取部分主机登记，已保留原名册。请检查本机存储后再核对。",
  read: "本机名册暂时无法读取，已保留原记录。",
  changed: "另一处已更改主机登记。未覆盖变更，请重新打开核对。",
  write: "本机未能保存主机登记。请检查存储后再保存，无需重新配对。",
  memory: "本机存储不可用，新增登记仅在本次打开期间保留。",
};
type Change = { node: RosterNode | null };
const same = (a?: RosterNode, b?: RosterNode) => JSON.stringify(a) === JSON.stringify(b);

/** Changes are metadata only. Never serialize the live Store or replay a host operation. */
export class RosterJournal {
  private readonly baseline: Map<string, RosterNode>;
  private readonly pending = new Map<string, Change>();
  private problem: Problem | null;
  constructor(private readonly storage?: RosterStorage) {
    const initial = read(storage);
    this.baseline = initial.rows;
    this.problem = storage ? initial.issue : "memory";
  }
  initial() {
    return this.baseline.values();
  }
  get issue() {
    return this.problem
      ? messages[this.problem] +
          (this.pending.size && this.problem !== "memory" ? " 本次更改尚未保存。" : "")
      : null;
  }
  update(id: string, node: RosterNode | null) {
    this.pending.set(id, { node });
    return this.flush();
  }
  async flush(): Promise<readonly RosterNode[]> {
    const storage = this.storage;
    if (!storage) {
      this.problem = "memory";
      return [];
    }
    const commit = () => {
      const latest = read(storage);
      if (latest.issue) {
        this.problem = latest.issue;
        return [];
      }
      const accepted = new Map<string, Change>();
      for (const [id, change] of this.pending) {
        const current = latest.rows.get(id);
        const next = change.node ? metadata(change.node) : undefined;
        if (!same(this.baseline.get(id), current) && !same(current, next)) continue;
        if (next) latest.rows.set(id, next);
        else latest.rows.delete(id);
        accepted.set(id, change);
      }
      if (accepted.size) {
        if ((storage.getItem(storageKey) ?? null) !== latest.raw) {
          this.problem = "changed";
          return [];
        }
        const data = JSON.stringify([...latest.rows.values()]);
        if (data !== latest.raw) storage.setItem(storageKey, data);
        if (storage.getItem(storageKey) !== data) {
          this.problem = "changed";
          return [];
        }
        for (const [id, change] of accepted) {
          if (this.pending.get(id) === change) this.pending.delete(id);
          const saved = latest.rows.get(id);
          if (saved) this.baseline.set(id, saved);
          else this.baseline.delete(id);
        }
      }
      const additions: RosterNode[] = [];
      for (const [id, row] of latest.rows) {
        if (!this.baseline.has(id) && !this.pending.has(id)) {
          this.baseline.set(id, row);
          additions.push(row);
        }
      }
      this.problem =
        this.pending.size || [...this.baseline].some(([id, row]) => !same(row, latest.rows.get(id)))
          ? "changed"
          : null;
      return additions;
    };
    try {
      // Serialize the read/compare/write with other cooperating windows on this origin.
      if (typeof Storage !== "undefined" && storage instanceof Storage) {
        if (!navigator.locks) {
          this.problem = "write";
          return [];
        }
        return await navigator.locks.request(storageKey, { ifAvailable: true }, (lock) => {
          if (lock) return commit();
          this.problem = "write";
          return [];
        });
      }
      return commit();
    } catch {
      this.problem = "write";
      return [];
    }
  }
}

export function endpointKind(endpoint: string): "local" | "lan" | "easytier" | "wan" {
  const h = new URL(endpoint).hostname;
  if (h === "localhost" || h === "[::1]" || h.startsWith("127.")) return "local";
  if (/^10\.|^100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(h)) return "easytier";
  if (/^192\.168\.|^172\.(?:1[6-9]|2\d|3[01])\.|\.local$|^\[(?:fc|fd|fe80:)/i.test(h)) return "lan";
  return "wan";
}
