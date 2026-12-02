export interface AttentionTarget {
  readonly nodeId: string;
  readonly sessionId?: string;
  readonly conversationId?: string;
  readonly extensionId?: string;
}
export type AttentionKind =
  | "approval-needed"
  | "plugin-report"
  | "run-error"
  | "node-restarted"
  | "auth-expired";
export interface AttentionEvent {
  readonly id: string;
  readonly kind: AttentionKind;
  readonly title: string;
  readonly target: AttentionTarget;
}
export interface AttentionItem extends AttentionEvent {
  readonly read: boolean;
}
export class GlobalAttentionInbox {
  readonly #items = new Map<string, AttentionItem>();
  publish(event: AttentionEvent) {
    const key = JSON.stringify([event.target.nodeId, event.id]),
      existing = this.#items.get(key);
    this.#items.set(key, { ...structuredClone(event), read: existing?.read ?? false });
  }
  items(nodeId?: string): AttentionItem[] {
    return [...this.#items.values()]
      .reverse()
      .filter((item) => nodeId === undefined || item.target.nodeId === nodeId)
      .map((item) => structuredClone(item));
  }
  unreadCount(nodeId: string) {
    let count = 0;
    for (const item of this.#items.values())
      if (!item.read && item.target.nodeId === nodeId) count++;
    return count;
  }
  markRead(nodeId: string, id: string) {
    const key = JSON.stringify([nodeId, id]),
      item = this.#items.get(key);
    if (item) this.#items.set(key, { ...item, read: true });
  }
  dismiss(nodeId: string, id: string) {
    this.#items.delete(JSON.stringify([nodeId, id]));
  }
}
