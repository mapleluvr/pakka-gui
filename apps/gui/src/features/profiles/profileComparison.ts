import {
  presetIntent,
  profileOverrides,
  rebaseConversationProfile,
  type ConversationProfileState,
  type ConversationProfileView,
} from "@pakka/protocol/webui";

export function profileDraftChanges(
  saved: ConversationProfileState,
  draft: ConversationProfileState,
) {
  return {
    mode: saved.mode !== draft.mode,
    source: saved.source.id !== draft.source.id || saved.source.revision !== draft.source.revision,
    conflicts: presetIntent(saved.conflicts) !== presetIntent(draft.conflicts),
    fields: profileOverrides(saved.desired, draft.desired),
  };
}

/** The Runtime checks the next source before deciding whether to adopt it. */
export function profileCheckSubject(view: ConversationProfileView) {
  if (view.sourceDeleted && view.profile.mode === "append")
    return { ...view.profile, mode: "fork" as const, conflicts: [] };
  return view.latestSource
    ? rebaseConversationProfile(view.profile, view.latestSource)
    : view.profile;
}
