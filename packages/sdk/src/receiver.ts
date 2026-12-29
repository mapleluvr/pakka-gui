/** One review, owned by the receiving application. Never give the review to a provider. */
export type ReceiptMode = "snapshot" | "reference";
export type ReceiptSnapshot = Readonly<{
  phase: "ready" | "working" | "unconfirmed" | "accepted" | "closed";
  mode: ReceiptMode;
  receiptId?: string;
}>;

export interface ReceiptReview {
  getSnapshot(): ReceiptSnapshot;
  subscribe(listener: () => void): () => void;
  choose(mode: ReceiptMode): void;
  confirm(): Promise<void>;
}

/**
 * Share a single decision across presentations without exposing the editor or the
 * transport. Bind submit to one preview. Permissions, persistence and independent
 * receipt lookup belong to the receiver; an interrupted effect must not be retried here.
 */
export function createReceiptReview({
  signal,
  submit,
}: {
  signal: AbortSignal;
  submit(mode: ReceiptMode): Promise<string>;
}): ReceiptReview {
  const listeners = new Set<() => void>();
  let snapshot: ReceiptSnapshot = Object.freeze({
    phase: signal.aborted ? "closed" : "ready",
    mode: "snapshot",
  });
  function publish(next: ReceiptSnapshot) {
    snapshot = Object.freeze(next);
    for (const notify of [...listeners]) {
      try {
        notify();
      } catch {
        /* One view cannot interrupt the receiving operation. */
      }
    }
  }
  if (!signal.aborted)
    signal.addEventListener(
      "abort",
      () => {
        publish({ phase: "closed", mode: snapshot.mode });
        listeners.clear();
      },
      { once: true },
    );
  return Object.freeze({
    getSnapshot: () => snapshot,
    subscribe(notify: () => void) {
      if (!signal.aborted) listeners.add(notify);
      return () => {
        listeners.delete(notify);
      };
    },
    choose(mode: ReceiptMode) {
      if (
        snapshot.phase === "ready" &&
        (mode === "snapshot" || mode === "reference") &&
        mode !== snapshot.mode
      )
        publish({ phase: "ready", mode });
    },
    async confirm() {
      if (snapshot.phase !== "ready") return;
      const { mode } = snapshot;
      publish({ phase: "working", mode });
      if (signal.aborted) return;
      try {
        const receiptId = await submit(mode);
        if (!signal.aborted) publish({ phase: "accepted", mode, receiptId });
      } catch {
        if (!signal.aborted) publish({ phase: "unconfirmed", mode });
      }
    },
  });
}
