import type { WorkspaceKey, WorkspaceStore } from "@pakka/gui-fleet";

export function composerDraft(workspaces: WorkspaceStore, key: WorkspaceKey) {
  return workspaces.get(key).draft;
}
export function saveComposerDraft(workspaces: WorkspaceStore, key: WorkspaceKey, draft: string) {
  workspaces.set(key, { ...workspaces.get(key), draft });
}
