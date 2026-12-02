export interface WorkspaceKey {
  readonly nodeId: string;
  readonly personId?: string;
  readonly sessionId: string;
  readonly conversationId: string;
}
export interface PendingReceipt {
  readonly requestId: string;
  readonly outcome: "pending" | "unknown";
}
export interface WorkspaceState {
  readonly draft: string;
  readonly openTabs: readonly string[];
  readonly scrollAnchor: string | null;
  readonly pendingReceipts: readonly PendingReceipt[];
}
type WorkspaceFields = Omit<WorkspaceState, "pendingReceipts">;
export class WorkspaceStore {
  readonly #rows = new Map<string, WorkspaceFields>();
  readonly #receipts = new Map<string, Map<string, PendingReceipt>>();
  #key(key: WorkspaceKey) {
    return JSON.stringify([key.nodeId, key.personId ?? "", key.sessionId, key.conversationId]);
  }
  get(key: WorkspaceKey): WorkspaceState {
    const id = this.#key(key);
    return structuredClone({
      ...(this.#rows.get(id) ?? { draft: "", openTabs: [], scrollAnchor: null }),
      pendingReceipts: Array.from(this.#receipts.get(id)?.values() ?? []),
    });
  }
  set(key: WorkspaceKey, state: WorkspaceFields | WorkspaceState) {
    this.#rows.set(this.#key(key), {
      draft: state.draft,
      openTabs: [...state.openTabs],
      scrollAnchor: state.scrollAnchor,
    });
  }
  record(key: WorkspaceKey, receipt: PendingReceipt) {
    const id = this.#key(key);
    const receipts = this.#receipts.get(id) ?? new Map<string, PendingReceipt>();
    receipts.set(receipt.requestId, { requestId: receipt.requestId, outcome: receipt.outcome });
    this.#receipts.set(id, receipts);
  }
  resolveReceipt(key: WorkspaceKey, requestId: string) {
    const id = this.#key(key);
    const receipts = this.#receipts.get(id);
    receipts?.delete(requestId);
    if (!receipts?.size) this.#receipts.delete(id);
  }
}
