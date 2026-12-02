import type { WorkspaceKey, WorkspaceStore } from "@pakka/gui-fleet";

export function composerDraft(workspaces: WorkspaceStore, key: WorkspaceKey, blocked: boolean) {
  return blocked ? "" : workspaces.get(key).draft;
}
export function saveComposerDraft(
  workspaces: WorkspaceStore,
  key: WorkspaceKey,
  draft: string,
  blocked: boolean,
) {
  if (blocked) return;
  workspaces.set(key, { ...workspaces.get(key), draft });
}
