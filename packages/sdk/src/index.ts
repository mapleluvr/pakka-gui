import type { UiPlugin, UiRuntimeRequirement } from "./contracts.js";

export type {
  UiHandoffBinding,
  UiMaterial,
  UiMaterialSource,
  UiRegion,
  UiSelection,
  UiSelectionAction,
  UiSelectionSnapshot,
} from "./handoff.js";

export type {
  UiActionCheck,
  UiAdmission,
  UiAdmissionBinding,
  UiAdmissionSnapshot,
} from "./admission.js";

export type {
  CommandTarget,
  ResourceReference,
  ResourceResolution,
  SurfacePlacement,
  UiCommand,
  UiContext,
  UiNotice,
  UiLocation,
  UiMetadata,
  UiEntry,
  UiResident,
  UiPlugin,
  UiRuntimeRequirement,
  UiValue,
  UiView,
  UiViewProps,
  ViewTarget,
} from "./contracts.js";

function identifier(value: string): boolean {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 128 &&
    !/\s|[\x00-\x1f\x7f]/.test(value)
  );
}

/** Check declarative metadata before importing a separately delivered UI module. Not a code sandbox. */
export function assertUiRuntime(
  requirement: unknown,
): asserts requirement is UiRuntimeRequirement {
  if (
    !requirement ||
    typeof requirement !== "object" ||
    !("api" in requirement) ||
    (requirement.api !== 1 && requirement.api !== 2) ||
    !("runtime" in requirement) ||
    requirement.runtime !== "react19-astryx0.7.15"
  )
    throw new Error("Unsupported UI plugin contract or runtime");
}

/** Declares ordinary React contributions; bindings are supplied separately by the host's caller. */
export function defineUiPlugin<Bindings = undefined>(
  plugin: UiPlugin<Bindings>,
): UiPlugin<Bindings> {
  assertUiRuntime(plugin);
  if (!identifier(plugin.id) || !plugin.version || !plugin.title.trim())
    throw new Error("Invalid UI plugin identity");
  if (plugin.api === 2) {
    if (
      !plugin.metadata ||
      [
        "description",
        "publisher",
        "source",
        "interaction",
        "capabilities",
      ].some((key) => {
        const value =
          plugin.metadata?.[key as keyof NonNullable<typeof plugin.metadata>];
        return (
          typeof value !== "string" || !value.trim() || value.length > 2048
        );
      })
    )
      throw new Error("UI API 2 requires complete plugin metadata");
  } else if (plugin.entries || plugin.residents)
    throw new Error("UI entries and residents require API 2");
  for (const entry of plugin.entries ?? [])
    if (
      !["conversation", "workbench", "settings"].includes(entry.location) ||
      typeof entry.run !== "function"
    )
      throw new Error("Invalid UI entry");
  for (const entries of [
    plugin.views,
    plugin.commands ?? [],
    plugin.entries ?? [],
    plugin.residents ?? [],
  ]) {
    const ids = new Set<string>();
    for (const entry of entries) {
      if (!identifier(entry.id) || !entry.title.trim() || ids.has(entry.id))
        throw new Error("Invalid or duplicate UI contribution identity");
      ids.add(entry.id);
    }
  }
  return Object.freeze({
    ...plugin,
    ...(plugin.metadata
      ? { metadata: Object.freeze({ ...plugin.metadata }) }
      : {}),
    ...(plugin.entries
      ? {
          entries: Object.freeze(
            plugin.entries.map((entry) => Object.freeze({ ...entry })),
          ),
        }
      : {}),
    ...(plugin.residents
      ? {
          residents: Object.freeze(
            plugin.residents.map((resident) => Object.freeze({ ...resident })),
          ),
        }
      : {}),
    views: Object.freeze(
      plugin.views.map((view) => Object.freeze({ ...view })),
    ),
    ...(plugin.commands
      ? {
          commands: Object.freeze(
            plugin.commands.map((command) => Object.freeze({ ...command })),
          ),
        }
      : {}),
  });
}
