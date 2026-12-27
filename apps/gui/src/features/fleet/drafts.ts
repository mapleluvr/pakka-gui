import type { WorkspaceKey, WorkspaceStore } from "@pakka/gui-fleet";

type Listener = (shared: boolean) => void;

// A WorkspaceStore lives across view remounts, but not a device/session transfer.
// Keep the request binding with the buffer, without persisting another copy of its text.
function createBuffer(store: WorkspaceStore, key: WorkspaceKey) {
  const listeners = new Set<Listener>();
  let revision = 0;
  let binding: { requestId: string; revision: number; submittedHere: boolean } | undefined;
  let ambiguous = false;

  function publish(shared = false) {
    revision++;
    for (const notify of [...listeners]) notify(shared);
  }
  function save(text: string, shared = false) {
    const current = store.get(key);
    if (text === current.draft) return;
    store.set(key, { ...current, draft: text });
    ambiguous = false;
    publish(shared);
  }
  return {
    version: () => revision,
    subscribe(notify: Listener) {
      listeners.add(notify);
      return () => listeners.delete(notify);
    },
    save,
    submitted(requestId: string) {
      binding = { requestId, revision, submittedHere: true };
    },
    observe(requestId: string) {
      if (binding?.requestId !== requestId) binding = { requestId, revision, submittedHere: false };
    },
    accepted(requestId: string, text: string) {
      if (binding?.requestId !== requestId || binding.revision !== revision) return;
      const submittedHere = binding.submittedHere;
      binding = undefined;
      if (!text || store.get(key).draft !== text) return;
      if (submittedHere) save("");
      else {
        // A restored request with matching text could equally be a later rewrite.
        ambiguous = true;
        publish();
      }
    },
    needsAdoption: () => ambiguous,
    adopt() {
      if (!ambiguous) return;
      ambiguous = false;
      publish();
    },
  };
}

export type DraftBuffer = ReturnType<typeof createBuffer>;
const buffers = new WeakMap<WorkspaceStore, Map<string, DraftBuffer>>();

export function draftBuffer(store: WorkspaceStore, key: WorkspaceKey): DraftBuffer {
  let rows = buffers.get(store);
  if (!rows) buffers.set(store, (rows = new Map()));
  const id = JSON.stringify([key.nodeId, key.personId ?? "", key.sessionId, key.conversationId]);
  let row = rows.get(id);
  if (!row) rows.set(id, (row = createBuffer(store, key)));
  return row;
}

export function composerDraft(workspaces: WorkspaceStore, key: WorkspaceKey): string {
  return workspaces.get(key).draft;
}

export function saveComposerDraft(
  workspaces: WorkspaceStore,
  key: WorkspaceKey,
  draft: string,
): void {
  draftBuffer(workspaces, key).save(draft);
}

/** Commit the append and synchronously update mounted editors before acknowledging the share. */
export function deliverSharedDraft(
  workspaces: WorkspaceStore,
  key: WorkspaceKey,
  sharedText: string,
): string {
  const current = composerDraft(workspaces, key);
  const merged = current ? `${current}\n\n${sharedText}` : sharedText;
  draftBuffer(workspaces, key).save(merged, true);
  return merged;
}
