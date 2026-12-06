import { UiIcon } from "../../sdk/icons.js";
import { useFleet } from "./FleetContext.js";
import { useFleetUi } from "./FleetUiContext.js";

export function MobileCompanionBar({ activeView }: { activeView: string | null }) {
  const fleet = useFleet();
  const fleetUi = useFleetUi();

  if (fleet.nodes.length === 0 && fleet.shareItems.length === 0 && fleet.hostKind === "browser") {
    return null;
  }

  return (
    <nav className="mobile-companion-bar" aria-label="移动端快捷导航">
      <button
        type="button"
        className="mobile-companion-tab"
        aria-current={fleetUi.overlay === "inbox"}
        onClick={() => fleetUi.openOverlay("inbox")}
      >
        <UiIcon name="thought" width={19} height={19} />
        <span>巡检</span>
        {fleet.totalUnread > 0 && (
          <span className="mobile-companion-badge">{fleet.totalUnread}</span>
        )}
      </button>
      <button
        type="button"
        className="mobile-companion-tab"
        aria-current={fleetUi.overlay === "roster"}
        onClick={() => fleetUi.openOverlay("roster")}
      >
        <UiIcon name="grid" width={19} height={19} />
        <span>节点</span>
      </button>
      <button
        type="button"
        className="mobile-companion-tab"
        aria-current={!!activeView && !fleetUi.overlay}
        onClick={() => {
          fleetUi.closeOverlay();
          location.hash = "#/plugins/conversations/workspace";
        }}
      >
        <UiIcon name="chat" width={19} height={19} />
        <span>对话</span>
      </button>
      <button
        type="button"
        className="mobile-companion-tab"
        aria-current={fleetUi.overlay === "share"}
        onClick={() => fleetUi.openOverlay("share")}
      >
        <UiIcon name="link" width={19} height={19} />
        <span>投递</span>
        {fleet.shareItems.length > 0 && (
          <span className="mobile-companion-badge">{fleet.shareItems.length}</span>
        )}
      </button>
    </nav>
  );
}
