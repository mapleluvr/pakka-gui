import type { WorkspaceKey, WorkspaceStore } from "@pakka/gui-fleet";

type Listener = (shared: boolean) => void;

// A WorkspaceStore lives across view remounts, but not a device/session transfer.
// Keep the request binding with the buffer, without persisting another copy of its text.
function createBuffer(store: WorkspaceStore, key: WorkspaceKey) {
  const listeners = new Set<Listener>();
  let revision = 0;
  // Shared delivery updates the rendered buffer but cannot grant consent to resend its prefix.
  let edit = 0;
  let binding: { requestId: string; edit: number; submittedHere: boolean } | undefined;
  const incarnation = crypto.randomUUID();
  let ambiguous = false;

  function publish(shared = false) {
    revision++;
    for (const notify of [...listeners]) notify(shared);
  }
  function save(text: string, shared = false) {
    const current = store.get(key);
    if (text === current.draft) return;
    store.set(key, { ...current, draft: text });
    if (!shared) {
      edit++;
      ambiguous = false;
    }
    publish(shared);
  }
  return {
    version: () => revision,
    incarnation,
    text: () => store.get(key).draft,
    restoreMaterialDraft(text: string, review: boolean) {
      const current = store.get(key);
      if (current.draft !== text) store.set(key, { ...current, draft: text });
      if (binding) binding.submittedHere = false;
      ambiguous = review;
      publish();
    },
    materialChanged() {
      // A late receipt belongs to the original text-only edit, not the combined draft.
      if (binding) binding.submittedHere = false;
      publish();
    },
    subscribe(notify: Listener) {
      listeners.add(notify);
      return () => listeners.delete(notify);
    },
    save,
    submitted(requestId: string) {
      binding = { requestId, edit, submittedHere: true };
    },
    observe(requestId: string) {
      if (binding?.requestId !== requestId) binding = { requestId, edit, submittedHere: false };
    },
    accepted(requestId: string, text: string) {
      if (binding?.requestId !== requestId) return;
      const submitted = binding;
      binding = undefined;
      if (submitted.edit !== edit || !text) return;
      const draft = store.get(key).draft;
      if (submitted.submittedHere && draft === text) save("");
      else if (draft === text || draft.startsWith(text + "\n\n")) {
        // Keep both the received message and any shares until an explicit edit or adoption.
        ambiguous = true;
        publish();
      }
    },
    needsAdoption: () => ambiguous,
    // sessionStorage does not carry an unresolved send to a second window.
    reviewOnRestore: () => ambiguous || !!binding,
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
