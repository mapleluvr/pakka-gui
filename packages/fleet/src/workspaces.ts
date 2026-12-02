export interface WorkspaceKey {
  readonly nodeId: string;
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
export class WorkspaceStore {
  readonly #rows = new Map<string, WorkspaceState>();
  #key(key: WorkspaceKey) {
    return JSON.stringify([key.nodeId, key.sessionId, key.conversationId]);
  }
  get(key: WorkspaceKey): WorkspaceState {
    const row = this.#rows.get(this.#key(key));
    return row
      ? structuredClone(row)
      : { draft: "", openTabs: [], scrollAnchor: null, pendingReceipts: [] };
  }
  set(key: WorkspaceKey, state: WorkspaceState) {
    this.#rows.set(this.#key(key), {
      draft: state.draft,
      openTabs: [...state.openTabs],
      scrollAnchor: state.scrollAnchor,
      pendingReceipts: state.pendingReceipts.map(({ requestId, outcome }) => ({
        requestId,
        outcome,
      })),
    });
  }
  record(key: WorkspaceKey, receipt: PendingReceipt) {
    const state = this.get(key),
      pendingReceipts = state.pendingReceipts.filter((r) => r.requestId !== receipt.requestId);
    this.set(key, { ...state, pendingReceipts: [...pendingReceipts, receipt] });
  }
  resolveReceipt(key: WorkspaceKey, requestId: string) {
    const state = this.get(key);
    this.set(key, {
      ...state,
      pendingReceipts: state.pendingReceipts.filter((r) => r.requestId !== requestId),
    });
  }
}
