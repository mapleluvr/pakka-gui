import type { AgentRef } from "@pakka/client/pocket";
import type {
  MaterialClient,
  MaterialHandle,
  MaterialMode,
  MaterialSource,
} from "@pakka/client/extensions";
import type { UiMaterial } from "@pakka/gui-sdk";
import { targetKey, type Entry, type Journal, type Reservation } from "./journal.js";

interface Host {
  actor: string;
  server: string;
  client?: MaterialClient;
  origin?(source: MaterialSource): AbortSignal | undefined;
  verify(target: AgentRef, signal: AbortSignal): Promise<void>;
}
export interface Destination {
  host: Host;
  target: AgentRef;
  signal: AbortSignal;
  journal: Journal;
}
interface Choice {
  extension: string;
  generation: string;
  selection: UiMaterial;
  current(): boolean;
}
export type Version = Awaited<ReturnType<Journal["capture"]>>;
export type Preview = Awaited<ReturnType<typeof previewExchange>>;

function ensure(valid: unknown): asserts valid {
  if (!valid) throw Error("材料、授权或版本已变化，请重新预览。");
}
function sameSource(a: MaterialSource, b: MaterialSource) {
  return (
    a.extension === b.extension &&
    a.generation === b.generation &&
    a.resource === b.resource &&
    a.revision === b.revision &&
    a.region?.x === b.region?.x &&
    a.region?.y === b.region?.y &&
    a.region?.width === b.region?.width &&
    a.region?.height === b.region?.height
  );
}
async function digest(bytes: Uint8Array) {
  const data = await crypto.subtle.digest("SHA-256", new Uint8Array(bytes));
  return Array.from(new Uint8Array(data), (n) => n.toString(16).padStart(2, "0")).join("");
}
function matchesDestination(port: Destination, h: MaterialHandle) {
  return (
    h.actorId === port.host.actor &&
    h.serverId === port.host.server &&
    targetKey(h.target) === targetKey(port.target)
  );
}
function valid(port: Destination, h: MaterialHandle) {
  return matchesDestination(port, h) && h.expiresAt > Date.now();
}
async function recheck(port: Destination, h: MaterialHandle) {
  const { signal, host, target } = port;
  await host.verify(target, signal);
  signal.throwIfAborted();
  ensure(host.client && valid(port, h));
  const next = await host.client.check(h, { signal });
  signal.throwIfAborted();
  ensure(
    valid(port, next) &&
      next.id === h.id &&
      sameSource(next.source, h.source) &&
      next.mode === h.mode &&
      next.sha256 === h.sha256 &&
      next.mediaType === h.mediaType &&
      next.note === h.note &&
      next.byteLength === h.byteLength &&
      next.expiresAt === h.expiresAt,
  );
}

/** Metadata only. The host consumes this comparison once and never refreshes it behind the user. */
export async function previewExchange(port: Destination, choice: Choice, captured?: Version) {
  const { signal, journal, host, target } = port;
  const { extension, generation, selection } = choice;
  const { resource, revision, region, bytes } = selection;
  const source = { extension, generation, resource, revision, ...(region ? { region } : {}) };
  const version = captured ?? (await journal.capture());
  const live = () => {
    signal.throwIfAborted();
    ensure(choice.current());
    journal.check(version);
  };
  live();
  ensure(host.client);
  await host.verify(target, signal);
  live();
  const [previous, hash] = await Promise.all([
    host.client.head({ target, source }, { signal }),
    digest(bytes),
  ]);
  live();
  ensure(previous);
  const id = crypto.randomUUID();
  return {
    port,
    choice,
    source,
    version,
    previous,
    hash,
    used: false,
    id,
    receipt: () => journal.getSnapshot().history.find((h) => h.id === id),
  };
}
export async function confirmExchange(preview: Preview, mode: MaterialMode) {
  const { port, choice, source, version, previous, hash } = preview;
  const { target, signal, host, journal } = port;
  const { note, mediaType, bytes } = choice.selection;
  const current = () => choice.current() && !signal.aborted;
  ensure(!preview.used && current() && host.client);
  preview.used = true;
  const client = host.client;
  const id = preview.id,
    requestId = crypto.randomUUID();
  journal.check(version);
  await host.verify(target, signal);
  ensure(current());
  let reservation: Reservation | undefined;
  let phase: "interrupted" | "unknown" | "denied" = "interrupted";
  try {
    reservation = await journal.begin(version, id, requestId);
    ensure(current());
    journal.check(reservation);
    phase = "unknown";
    let h: MaterialHandle;
    try {
      h = await client.publish(
        { requestId, target, mode, note, bytes, mediaType, previous, source },
        { signal },
      );
    } catch (error) {
      if ((error as { outcome?: string })?.outcome === "denied") phase = "denied";
      throw error;
    }
    phase = "interrupted";
    ensure(
      current() &&
        valid(port, h) &&
        sameSource(h.source, source) &&
        h.note === note &&
        h.mediaType === mediaType &&
        h.mode === mode &&
        h.byteLength === bytes.byteLength &&
        h.sha256 === hash,
    );
    const received = await client.read(h, { signal });
    ensure(current() && received.length === bytes.length && (await digest(received)) === hash);
    journal.check(reservation);
    await recheck(port, h);
    await journal.accept(reservation, h, received, () => current() && valid(port, h));
    return id;
  } catch (error) {
    if (reservation)
      await journal.settle(id, phase).catch(() => {
        /* Only lookup can resolve a missing reply. */
      });
    throw error;
  }
}

/** Receipt lookup may observe a published material without ever accepting it. */
export async function checkExchange(port: Destination, id: string) {
  const { signal, host, journal, target } = port;
  await host.verify(target, signal);
  signal.throwIfAborted();
  const known = journal.lookup(id);
  ensure(known);
  if (known.state !== "unknown" && known.state !== "pending") return known;
  if (!host.client) return known;
  const h = await host.client.lookup({ target, requestId: known.requestId }, { signal });
  signal.throwIfAborted();
  // Client.lookup binds the request, target and current login. The service can
  // still attest to publication after it has retired the content lease.
  ensure(matchesDestination(port, h));
  const latest = journal.lookup(id);
  ensure(latest && latest.requestId === known.requestId);
  if (latest.state !== "unknown" && latest.state !== "pending") return latest;
  return { ...latest, state: "published" as const };
}
export async function readItem(port: Destination, item: Entry) {
  return inspectItem(port, item);
}

/** One round belongs to exactly one open editor. No rights or bytes survive a new view. */
export function inspectionRound(port: Destination, signal: AbortSignal) {
  let targetCheck: Promise<void> | undefined;
  const host = {
    ...port.host,
    verify: () => (targetCheck ??= port.host.verify(port.target, signal)),
  };
  return (item: Entry, visible?: Uint8Array) =>
    inspectItem({ ...port, host, signal }, item, visible);
}

async function inspectItem(port: Destination, item: Entry, visible?: Uint8Array) {
  const { signal, host, journal, target } = port;
  const h = item.handle;
  const stillHere = () => {
    signal.throwIfAborted();
    ensure(
      h.actorId === host.actor &&
        targetKey(h.target) === targetKey(target) &&
        journal.lookup(item.id)?.present,
    );
  };
  stillHere();
  if (h.mode === "snapshot") {
    ensure(item.copy);
    const bytes = visible ?? Uint8Array.from(atob(item.copy), (v) => v.charCodeAt(0));
    if (!visible) ensure(bytes.length === h.byteLength && (await digest(bytes)) === h.sha256);
    await host.verify(target, signal);
    stillHere();
    return bytes;
  }
  const origin = host.origin?.(h.source);
  ensure(host.client && valid(port, h) && (!host.origin || (origin && !origin.aborted)));
  const readSignal = origin ? AbortSignal.any([signal, origin]) : signal;
  let bytes = visible;
  if (bytes) {
    await recheck({ ...port, signal: readSignal }, h);
  } else {
    // Client.read checks the exact handle before and after its chunks.
    bytes = await host.client.read(h, { signal: readSignal });
    ensure(bytes.length === h.byteLength && (await digest(bytes)) === h.sha256);
    readSignal.throwIfAborted();
    await host.verify(target, readSignal);
  }
  readSignal.throwIfAborted();
  ensure(valid(port, h));
  ensure(!host.origin || origin === host.origin(h.source));
  stillHere();
  return bytes;
}
