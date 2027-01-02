import type { PakkaConnection } from "../../integrations/pakka/connection.js";
import { readDenied } from "./answer-read.js";

// The transport and its credentials belong to the node. Only suspend work
// started through this reader. A retired port is never reactivated.
export function readerPort(source: PakkaConnection, paused = false) {
  const lifetime = new AbortController();
  if (paused || source.detached) lifetime.abort();
  const signal = AbortSignal.any([source.signal, lifetime.signal]);
  async function send<T>(
    caller: AbortSignal | undefined,
    run: (signal: AbortSignal) => Promise<T>,
  ) {
    const request = caller ? AbortSignal.any([caller, signal]) : signal;
    request.throwIfAborted();
    try {
      return await run(request);
    } finally {
      // Also discard a reply or a denial delivered after cancellation.
      request.throwIfAborted();
    }
  }
  const port: PakkaConnection = {
    ...source,
    get serviceFeatures() {
      return source.serviceFeatures;
    },
    get peopleSettings() {
      return source.peopleSettings;
    },
    get modpack() {
      return source.modpack;
    },
    catalogueKey: source.catalogueKey ?? source,
    operationSignal: signal,
    workbench: {
      request: (cmd, options) =>
        send(options?.signal, (s) => source.workbench.request(cmd, { ...options, signal: s })),
      reconnect: (options) =>
        send(options?.signal, (s) => source.workbench.reconnect({ ...options, signal: s })),
    },
    services: {
      request: (cmd, options) => {
        // Changing the model itself ends observation of the old incarnation.
        // Require the live port at dispatch. The original node still owns
        // settlement of this write; retiring the reader cancels only reads.
        if (cmd.op === "conversation-configuration.write") {
          signal.throwIfAborted();
          return source.services.request(cmd, options);
        }
        return send(options?.signal, (s) =>
          source.services.request(cmd, { ...options, signal: s }),
        );
      },
    },
  };
  return { source, port, pause: () => lifetime.abort() };
}

export function lostAuthority(reason: unknown) {
  const code =
    (reason as { code?: string } | null)?.code ??
    (reason instanceof Error ? reason.message : reason);
  return (
    readDenied(reason) ||
    (typeof code === "string" &&
      [
        "UNAUTHENTICATED",
        "UNAUTHORIZED",
        "FINGERPRINT_MISMATCH",
        "INVALID_PING",
        "IDENTITY_MISMATCH",
      ].includes(code))
  );
}

// One independent handshake per connection, shared by simultaneous readers.
// A tab can abandon its wait without aborting another tab's request.
const probes = new WeakMap<PakkaConnection, Promise<unknown>>();
export function verifyOwner(connection: PakkaConnection) {
  let read = probes.get(connection);
  if (!read) {
    read = connection.workbench
      .request(
        { op: "hello" },
        { signal: AbortSignal.any([connection.signal, AbortSignal.timeout(10000)]) },
      )
      .finally(() => probes.delete(connection));
    probes.set(connection, read);
  }
  return read;
}
