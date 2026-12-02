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
function itemKey(target: AttentionTarget | string, id: string) {
  const { nodeId, sessionId, conversationId } =
    typeof target === "string" ? { nodeId: target } : target;
  return JSON.stringify([nodeId, sessionId, conversationId, id]);
}
export class GlobalAttentionInbox {
  readonly #items = new Map<string, AttentionItem>();
  publish(event: AttentionEvent) {
    const key = itemKey(event.target, event.id),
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
  markRead(target: AttentionTarget | string, id: string) {
    const key = itemKey(target, id),
      item = this.#items.get(key);
    if (item) this.#items.set(key, { ...item, read: true });
  }
  dismiss(target: AttentionTarget | string, id: string) {
    this.#items.delete(itemKey(target, id));
  }
}
