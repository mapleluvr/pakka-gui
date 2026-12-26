import type { WorkspaceKey, WorkspaceStore } from "@pakka/gui-fleet";

export type ComposerDraftListener = (draft: string) => void;

const listenersByStore = new WeakMap<WorkspaceStore, Map<string, Set<ComposerDraftListener>>>();

function compositeId(key: WorkspaceKey): string {
  return JSON.stringify([
    key.nodeId,
    key.personId ?? "",
    key.sessionId,
    key.conversationId,
  ]);
}

function listenerSet(
  workspaces: WorkspaceStore,
  id: string,
  create: boolean,
): Set<ComposerDraftListener> | undefined {
  let byKey = listenersByStore.get(workspaces);
  if (!byKey) {
    if (!create) return undefined;
    byKey = new Map();
    listenersByStore.set(workspaces, byKey);
  }
  let set = byKey.get(id);
  if (!set && create) {
    set = new Set();
    byKey.set(id, set);
  }
  return set;
}

export function composerDraft(workspaces: WorkspaceStore, key: WorkspaceKey): string {
  return workspaces.get(key).draft;
}

export function saveComposerDraft(
  workspaces: WorkspaceStore,
  key: WorkspaceKey,
  draft: string,
): void {
  const current = workspaces.get(key);
  if (current.draft === draft) return;
  workspaces.set(key, { ...current, draft });
}

export function subscribeComposerDraft(
  workspaces: WorkspaceStore,
  key: WorkspaceKey,
  listener: ComposerDraftListener,
): () => void {
  const id = compositeId(key);
  const set = listenerSet(workspaces, id, true);
  if (!set) return () => {};
  set.add(listener);
  return () => {
    set.delete(listener);
    if (set.size === 0) {
      listenersByStore.get(workspaces)?.delete(id);
    }
  };
}

/**
 * Atomically appends shared text into WorkspaceStore and notifies any mounted
 * ScopedComposer for the exact 4-part (nodeId, personId, sessionId, conversationId) key
 * BEFORE the caller acknowledges the share item.
 */
export function deliverSharedDraft(
  workspaces: WorkspaceStore,
  key: WorkspaceKey,
  sharedText: string,
): string {
  const current = workspaces.get(key);
  const merged = current.draft ? `${current.draft}\n\n${sharedText}` : sharedText;
  workspaces.set(key, { ...current, draft: merged });
  const set = listenerSet(workspaces, compositeId(key), false);
  if (set) {
    for (const notify of [...set]) {
      notify(merged);
    }
  }
  return merged;
}
