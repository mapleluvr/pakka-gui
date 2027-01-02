import type { PocketDiagnostic } from "@pakka/client/pocket";

// Deliberately not a logger: the buffer can hold only local counters, coarse
// relative times and values from these closed vocabularies. Nothing persisted.
const kinds = [
  "handshake",
  "request",
  "inputs",
  "plugins",
  "modpack",
  "admission",
  "stream",
  "roster",
  "login",
  "owner",
  "generation",
] as const;
const sources = [
  "open",
  "manual",
  "timer",
  "focus",
  "recovery",
  "revision",
  "online",
  "visible",
  "other",
] as const;
const results = [
  "ok",
  "returned",
  "discarded",
  "failed",
  "opening",
  "baseline",
  "gap",
  "decode",
  "frame",
  "peer",
  "paused",
  "stopped",
  "denied",
  "resumed",
  "replacement",
  "expired",
  "partial",
  "closed",
  "waiting",
] as const;
export type Trigger = (typeof sources)[number];
type Result = (typeof results)[number];
const allowed = <T extends string>(value: unknown, values: readonly T[]) =>
  values.find((x) => x === value);
const age = () => Math.floor(performance.now());
let local = 0,
  serial = 0,
  discarded = 0,
  epoch = 0;
const indexes = new WeakMap<object, number>();
function index(key: object | undefined) {
  if (!key || typeof key !== "object") return;
  if (!indexes.has(key)) indexes.set(key, ++local);
  return indexes.get(key);
}
function facts(reason: unknown) {
  try {
    const error = reason as { diagnostic?: PocketDiagnostic; code?: unknown; message?: unknown };
    const d = error?.diagnostic;
    const status = d?.httpStatus;
    return {
      code: allowed(error?.code ?? error?.message ?? reason, [
        "FORBIDDEN",
        "UNAUTHORIZED",
        "UNAUTHENTICATED",
        "UNKNOWN",
        "HTTP_401",
        "HTTP_403",
        "FINGERPRINT_MISMATCH",
        "INVALID_PING",
        "TRANSPORT_OUTCOME_UNKNOWN",
        "CONVERSATION_UNAVAILABLE",
        "UNSUPPORTED",
      ]),
      channel: allowed(d?.channel, ["pocket", "webui", "extension-rpc"]),
      stage: allowed(d?.stage, [
        "prepare",
        "transport",
        "body",
        "decode",
        "correlate",
        "service",
        "adopt",
      ]),
      reason: allowed(d?.reason, [
        "cancelled",
        "deadline",
        "binding",
        "transport",
        "body",
        "invalid-response",
        "version",
        "request",
        "identity",
        "result",
        "http",
        "service",
      ]),
      cancellation: allowed(d?.cancellation, ["caller", "deadline"]),
      handedOff: typeof d?.handedOff === "boolean" ? d.handedOff : undefined,
      httpStatus:
        typeof status === "number" && Number.isInteger(status) && status >= 100 && status <= 599
          ? status
          : undefined,
      correlation: allowed(d?.correlation, ["unverified", "mismatch", "matched"]),
    };
  } catch {
    return {};
  }
}
type EventRow = {
  at: number;
  elapsed: number;
  sequence: number;
  binding?: number;
  scope?: number;
  kind?: (typeof kinds)[number];
  source?: Trigger;
  result?: Result;
  frames?: number;
  lastFrame?: number;
} & Partial<ReturnType<typeof facts>>;
const events: EventRow[] = [];
export function startEvent(
  binding: object | undefined,
  scope: object | undefined,
  kind: (typeof kinds)[number],
  source: Trigger = "other",
) {
  const start = age(),
    sequence = ++serial,
    session = epoch;
  const route = {
    binding: index(binding),
    scope: index(scope),
    kind: allowed(kind, kinds),
    source: allowed(source, sources),
  };
  let frames = 0,
    lastFrame: number | undefined;
  function mark(result: Result, error?: unknown) {
    if (session !== epoch) return;
    const at = age();
    if (events.length >= 96) {
      events.shift();
      discarded++;
    }
    events.push(
      Object.freeze({
        at,
        elapsed: at - start,
        sequence,
        ...route,
        result: allowed(result, results),
        frames: frames || undefined,
        lastFrame,
        ...facts(error),
      }),
    );
  }
  return {
    mark,
    fail: (error: unknown) => mark("failed", error),
    frame() {
      lastFrame = age();
      if (++frames === 1) mark("baseline");
    },
  };
}
export function diagnosticSnapshot() {
  return { discarded, events: events.slice() };
}
export function clearDiagnostics() {
  epoch++;
  events.length = 0;
  discarded = 0;
}
