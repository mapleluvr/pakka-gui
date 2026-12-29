import type { MaterialHandle } from "@pakka/client/extensions";
import type { AgentRef } from "@pakka/client/pocket";
import type { DraftBuffer } from "../fleet/drafts.js";

interface Subject {
  node: string;
  actor: string;
  target: AgentRef;
}
export interface Ticket {
  id: string;
  requestId: string;
}
export interface Entry {
  id: string;
  handle: MaterialHandle;
  copy?: string;
}
interface History extends Ticket {
  state: "pending" | "unknown" | "denied" | "accepted" | "interrupted";
}
interface Row {
  stamp: string;
  track?: boolean;
  text?: string;
  review?: boolean;
  items: Entry[];
  history: History[];
}
interface Ports {
  identity: Subject;
  buffer: DraftBuffer;
  storage: Pick<Storage, "getItem" | "setItem">;
  locks: Pick<LockManager, "request"> | undefined;
  live: () => boolean;
}
function requireCurrent(ok: unknown): asserts ok {
  if (!ok) throw Error("原草稿、窗口或权限已变化。请重新核对。");
}
function encode(bytes: Uint8Array) {
  let text = "";
  for (let pos = 0; pos < bytes.length; pos += 8192)
    text += String.fromCharCode(...bytes.subarray(pos, pos + 8192));
  return btoa(text);
}
export function targetKey(t: AgentRef) {
  return JSON.stringify([t.sessionId, t.conversationId, t.key, t.profile, t.incarnation]);
}
interface Capture {
  stamp: string;
  revision: number;
  instance: string;
}
export type Reservation = Ticket & Capture;
const empty = (): Row => ({ stamp: "", items: [], history: [] });

/** One origin-wide writer at a time. Replacement of one storage value commits
 * the local draft, item and receipt together. No await inside the critical section. */
export function createJournal({ identity, buffer, storage, locks, live }: Ports) {
  const key = JSON.stringify([
    "pakka-materials.v1",
    identity.node,
    identity.actor,
    targetKey(identity.target),
  ]);
  const listeners = new Set<() => void>();
  let closed = false,
    internal = false,
    fault = false,
    conflict = false;
  let row = empty(),
    editing: Promise<void> = Promise.resolve();
  const alive = () => !closed && live();
  function read(): Row {
    const raw = storage.getItem(key);
    if (raw === null) return empty();
    const r = JSON.parse(raw) as Row;
    requireCurrent(
      typeof r.stamp === "string" &&
        r.stamp &&
        Array.isArray(r.items) &&
        Array.isArray(r.history) &&
        (r.text === undefined || typeof r.text === "string") &&
        r.history.every(
          (h) =>
            typeof h.requestId === "string" &&
            typeof h.id === "string" &&
            ["accepted", "denied", "unknown", "pending", "interrupted"].includes(h.state),
        ) &&
        r.items.every(
          (i) =>
            i.handle.actorId === identity.actor &&
            targetKey(i.handle.target) === targetKey(identity.target) &&
            r.history.some((h) => h.id === i.id && h.state === "accepted") &&
            (i.handle.mode === "snapshot"
              ? typeof i.copy === "string"
              : i.handle.mode === "reference" && i.copy === undefined),
        ),
    );
    return r;
  }
  function project() {
    return { items: row.items, history: row.history, fault, conflict };
  }
  function plain() {
    return (
      !row.items.length && !row.history.some((r) => r.state === "pending") && row.text === undefined
    );
  }
  function currentRow() {
    const latest = read();
    // A vanished log is not a receipt of removal. Keep an unresolved draft fail closed.
    requireCurrent(!!latest.stamp || !row.stamp || plain());
    return latest;
  }
  let snapshot = project();
  function notify() {
    snapshot = project();
    for (const f of listeners) f();
  }
  function restore(next: Row) {
    row = next;
    if (row.text === undefined) return;
    if (buffer.text() !== row.text && (buffer.version() !== 0 || buffer.text())) {
      conflict = true;
      return;
    }
    internal = true;
    try {
      buffer.restoreMaterialDraft(row.text, !!row.review || buffer.needsAdoption());
    } finally {
      internal = false;
    }
  }
  try {
    restore(read());
  } catch {
    fault = true;
  }
  notify();
  function refresh() {
    requireCurrent(alive());
    try {
      const next = currentRow();
      fault = false;
      if (next.stamp !== row.stamp) {
        conflict = next.text !== undefined && next.text !== buffer.text();
        const changed = next.items.map((i) => i.id).join() !== row.items.map((i) => i.id).join();
        row = next;
        // External acknowledgement is never consent to send the same words again.
        if (!conflict && row.text !== undefined) {
          internal = true;
          try {
            if (row.review && !buffer.needsAdoption()) buffer.restoreMaterialDraft(row.text, true);
            else if (changed) buffer.materialChanged();
          } finally {
            internal = false;
          }
        }
      }
    } catch {
      fault = true;
    }
    notify();
  }
  function capture(): Capture {
    requireCurrent(alive() && !fault && !conflict);
    return { stamp: row.stamp, revision: buffer.version(), instance: buffer.incarnation };
  }
  function check(c: Capture) {
    requireCurrent(
      alive() &&
        !fault &&
        !conflict &&
        buffer.incarnation === c.instance &&
        buffer.version() === c.revision &&
        c.stamp === row.stamp &&
        read().stamp === row.stamp,
    );
  }
  function commit(next: Row) {
    next.stamp = crypto.randomUUID();
    try {
      storage.setItem(key, JSON.stringify(next));
    } catch (error) {
      // Failed initial quota reservation is local to the handoff. An ambiguous write
      // (including a write which succeeded before losing its response) needs lookup.
      fault = true;
      try {
        if (plain() && read().stamp === row.stamp) fault = false;
      } catch {
        /* unreadable */
      }
      notify();
      throw error;
    }
    row = next;
    notify();
  }
  async function exclusive<T>(fn: () => T): Promise<T> {
    requireCurrent(locks);
    return locks.request(key, () => {
      requireCurrent(alive() && !fault);
      if (read().stamp !== row.stamp) {
        refresh();
        throw Error("另一窗口已更改草稿。");
      }
      return fn();
    });
  }
  let consentEnded: string | undefined;
  const unsubscribe = buffer.subscribe(() => {
    if (internal || !alive() || fault || conflict) return;
    // No persistent writes for ordinary input. A preview installs a revision
    // marker so edits in a second window can still invalidate A → B → A.
    if (!row.track) {
      try {
        if (currentRow().stamp === row.stamp) return;
      } catch {
        fault = true;
        notify();
        return;
      }
      refresh();
      if (conflict || fault || !row.track) return;
    }
    if (!locks) {
      if (!plain()) {
        fault = true;
        notify();
      }
      return;
    }
    const version = buffer.version();
    const original = row.stamp;
    if (!row.items.length && row.text !== undefined && row.text !== buffer.text())
      consentEnded = original;
    editing = exclusive(() => {
      if (version !== buffer.version() || conflict || original !== row.stamp) return;
      // Once the last item has gone, retain the accepted wording only until
      // the next edit. A text-only acknowledgement may clear this draft and
      // a new draft may start in the same turn; never inherit consent.
      const keep = row.text !== undefined && consentEnded !== row.stamp;
      commit({
        ...row,
        track: keep || row.text === undefined,
        text: keep ? buffer.text() : undefined,
        review: keep ? buffer.reviewOnRestore() : undefined,
      });
    }).catch(() => {
      if (!alive()) return;
      try {
        if (plain() && read().stamp === row.stamp && !conflict) return;
      } catch {
        /* storage unavailable */
      }
      fault = true;
      notify();
    });
  });
  return {
    key,
    getSnapshot: () => snapshot,
    subscribe(fn: () => void) {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    refresh,
    dispose() {
      closed = true;
      unsubscribe();
      listeners.clear();
    },
    async capture() {
      const observed = buffer.version();
      await editing;
      refresh();
      return exclusive(() => {
        requireCurrent(observed === buffer.version() && !conflict);
        if (!row.stamp || !row.track) commit({ ...row, track: true });
        const c = capture();
        check(c);
        return c;
      });
    },
    check,
    async begin(c: Capture, id: string, requestId: string): Promise<Reservation> {
      return exclusive(() => {
        check(c);
        requireCurrent(
          row.items.length < 6 &&
            id !== requestId &&
            !row.history.some(
              (h) => h.id === id || h.requestId === requestId || h.state === "pending",
            ),
        );
        commit({ ...row, history: [{ id, requestId, state: "pending" }, ...row.history] });
        return { ...capture(), id, requestId };
      });
    },
    accept(c: Reservation, handle: MaterialHandle, bytes: Uint8Array, current: () => boolean) {
      return exclusive(() => {
        check(c);
        const h = row.history.find((r) => r.id === c.id);
        requireCurrent(
          h?.state === "pending" &&
            h.requestId === c.requestId &&
            current() &&
            targetKey(identity.target) === targetKey(handle.target) &&
            handle.actorId === identity.actor,
        );
        const item: Entry = {
          id: c.id,
          handle,
          ...(handle.mode === "snapshot" ? { copy: encode(bytes) } : {}),
        };
        commit({
          ...row,
          items: [...row.items, item],
          text: buffer.text(),
          review: buffer.reviewOnRestore(),
          history: row.history.map((r) => (r === h ? { ...r, state: "accepted" } : r)),
        });
        internal = true;
        try {
          buffer.materialChanged();
        } finally {
          internal = false;
        }
      });
    },
    settle(id: string, state: "denied" | "unknown" | "interrupted") {
      return exclusive(() => {
        if (!row.history.some((h) => h.id === id && h.state === "pending")) return;
        commit({ ...row, history: row.history.map((h) => (h.id === id ? { ...h, state } : h)) });
      });
    },
    async remove(id: string) {
      await editing;
      const stamp = row.stamp;
      return exclusive(() => {
        requireCurrent(stamp === row.stamp && !conflict && row.items.some((i) => i.id === id));
        commit({ ...row, items: row.items.filter((i) => i.id !== id) });
        internal = true;
        try {
          buffer.materialChanged();
        } finally {
          internal = false;
        }
      });
    },
    lookup(id: string) {
      requireCurrent(alive());
      const data = currentRow(),
        r = data.history.find((h) => h.id === id);
      return r ? { ...r, present: data.items.some((i) => i.id === id) } : undefined;
    },
    keepLocal() {
      return exclusive(() => {
        requireCurrent(conflict);
        const kept = row.items.length > 0;
        commit({
          ...row,
          text: kept ? buffer.text() : undefined,
          review: kept ? buffer.reviewOnRestore() || !!row.review : undefined,
        });
        conflict = false;
        notify();
      });
    },
    blocksSend() {
      if (
        !alive() ||
        fault ||
        conflict ||
        row.items.length ||
        row.history.some((h) => h.state === "pending")
      )
        return true;
      try {
        return row.stamp !== read().stamp;
      } catch {
        return true;
      }
    },
  };
}
export type Journal = ReturnType<typeof createJournal>;
