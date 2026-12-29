export const repository = "mapleluvr/pakka-gui";
export const statusContext = "pakka-gui/pr-gate";

// These paths can change the gate, its evidence, or existing authority contracts.
const manual =
  /^(?:\.github\/|tools\/pr-gate\/|AGENTS\.md$|docs\/(?:state|architecture|development)\/|(?:.*\/)?(?:package(?:-lock)?\.json|Cargo\.(?:toml|lock)|build\.rs)$|apps\/gui\/scripts\/|apps\/tauri\/.*(?:permission|capabilit|vault|state\.rs|local|management|os_interaction|dev_driver)|.*(?:^|\/)(?:test[s]?|scripts)\/)/;

export function assess(pr, files) {
  const reasons = [];
  if (pr.state !== "open" || pr.draft) reasons.push("PR must be open and ready for review");
  if (pr.base?.ref !== "dev" || pr.base.repo?.full_name !== repository)
    reasons.push("Only this repository's dev branch is in scope");
  if (pr.head?.repo?.full_name !== repository || pr.user?.login !== "mapleluvr")
    reasons.push("Pilot is limited to the owner's same-repository PRs");
  if (pr.labels?.some(({ name }) => name === "gate:hold"))
    reasons.push("Maintainer placed gate:hold");
  if (!files.length || files.length >= 3000)
    reasons.push("Complete change list could not be established");
  const sensitive = files.flatMap((f) =>
    [f.filename, f.previous_filename].filter((p) => p && manual.test(p)),
  );
  if (sensitive.length)
    reasons.push("Control, verification or authority changes require manual merge");
  return { automatic: reasons.length === 0, reasons, sensitive: [...new Set(sensitive)] };
}

export function canMerge({ plan, live, files, currentBase, verification, enabled }) {
  return (
    enabled &&
    verification === "success" &&
    live.head.sha === plan.head &&
    live.base.sha === plan.base &&
    currentBase === plan.base &&
    assess(live, files).automatic
  );
}
