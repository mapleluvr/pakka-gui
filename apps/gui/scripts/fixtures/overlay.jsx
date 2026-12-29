import { createRoot } from "react-dom/client";
import { Theme } from "@astryxdesign/core/theme";
import { neutralTheme } from "@astryxdesign/theme-neutral/built";
import { ReadingWidth, useReadingWidth } from "../../src/features/conversations/ReadingWidth.js";
import { FleetUiProvider, useFleetUi } from "../../src/features/fleet/FleetUiContext.js";
import { FleetExperienceOverlays } from "../../src/features/fleet/FleetExperience.js";
import "../../src/app/style.css";
import "../../src/app/palettes.css";
import "../../src/features/conversations/floating-composer.css";

const nodeId = "isolated";
const target = { nodeId, sessionId: "s", conversationId: "c" };
const modpack = {
  loadedIds: ["loaded"],
  errors: [],
  cacheHits: 1,
  cacheMisses: 1,
  negotiation: { extensions: ["loaded", "other"].map((id) => ({ id, verdict: "compatible" })) },
  manifest: {
    extensions: ["loaded", "other"].map((id) => ({
      id,
      version: "1.0.0",
      facets: { webui: { uiApi: 1, bundleSha256: "f".repeat(64), assets: [{ bytes: 2048 }] } },
    })),
  },
};
window.fixtureFleet = {
  activeNodeId: nodeId,
  nodes: [
    {
      nodeId,
      alias: "本地主机",
      status: "connected",
      modpack,
      pinnedFingerprint: "a".repeat(64),
      endpoints: [],
    },
  ],
  getSnapshot: () => window.fixtureFleet,
  shareItems: [],
  totalUnread: 1,
  inboxItems: [{ id: "1", kind: "approval-needed", read: false, title: "待确认", target }],
  markInboxRead(target, id) {
    window.seen = { target, id };
  },
};
function Fixture() {
  const { openOverlay } = useFleetUi();
  const preference = useReadingWidth();
  return (
    <div
      className="workspace"
      style={{ display: "flex", alignItems: "start", justifyContent: "end" }}
    >
      <button onClick={() => openOverlay("inbox")}>关注</button>
      <button onClick={() => openOverlay("modpack")}>模组</button>
      <button onClick={() => openOverlay("share")}>投递</button>
      <button onClick={() => openOverlay("roster")}>主机</button>
      <ReadingWidth preference={preference} />
      <FleetExperienceOverlays
        connection={{
          nodeId,
          signal: new AbortController().signal,
          serviceFeatures: ["modAdmissionApi:1"],
        }}
      />
    </div>
  );
}
createRoot(document.getElementById("root")).render(
  <Theme theme={neutralTheme} mode="dark">
    <FleetUiProvider>
      <Fixture />
    </FleetUiProvider>
  </Theme>,
);
