import { createRoot } from "react-dom/client";
import { Theme } from "@astryxdesign/core/theme";
import { neutralTheme } from "@astryxdesign/theme-neutral/built";
import { RemoteHostModal } from "../../src/features/fleet/RemoteHostModal.js";
import "../../src/app/style.css";
import "../../src/app/palettes.css";
import "../../src/host/surfaces.css";
import "../../src/features/fleet/fleet-experience.css";

// Only the native transport and Fleet snapshot are fixtures. Hooked by withShellModelBrowser.
const nodeId = "local-fixture";
const targetId = "original-session";
const releaseId = "a".repeat(64);
const root = createRoot(document.getElementById("root"));
let instance = 0;
const probe = (window.remote = {
  key: `pakka.host-operation.v2:${nodeId}:${targetId}`,
  otherKey: `pakka.host-operation.v2:${nodeId}:another-session`,
  legacy: `pakka.host-operation.v1:${nodeId}`,
  calls: [],
  state: "stopped",
  receipt: { phase: "not-activated" },
  mount() {
    root.render(
      <Theme theme={neutralTheme} mode="light">
        <RemoteHostModal key={++instance} nodeId={nodeId} onClose={() => root.render(null)} />
      </Theme>,
    );
  },
  button: (label) => [...document.querySelectorAll("button")].find((b) => b.innerText === label),
  verdict: () => document.querySelector(".host-version-verdict")?.innerText,
});
window.fixtureFleet = {
  nodes: [{ nodeId, alias: "工作站" }],
  getSnapshot: () => ({}),
  management: {
    binding: async () => ({
      targetId,
      endpoint: "https://work.example",
      certificateSha256: "fixture",
    }),
    async request(node, target, body) {
      if (target !== targetId || node !== nodeId) throw Error("INVALID_INPUT");
      probe.calls.push(body);
      if (body.op === "status") {
        if (probe.pauseStatus) {
          probe.pauseStatus = false;
          return new Promise((resolve) => {
            probe.resumeStatus = () => resolve({ targetId, state: "stopped", releases: [] });
          });
        }
        if (probe.offline) throw Error("UNAUTHENTICATED");
        return {
          targetId: probe.statusTarget ?? targetId,
          state: probe.state,
          selectedRelease: null,
          releases: [{ id: releaseId, version: "0.2.0" }],
          ...(probe.state === "running" && { runtime: { sessionId: targetId } }),
        };
      }
      if (probe.drop && body.op === "update") throw Error("TRANSPORT");
      if (body.op === "start") return { id: body.requestId, phase: "accepted" };
      return {
        id: body.requestId,
        intent: JSON.stringify({ op: "update", releaseId }),
        ...probe.receipt,
      };
    },
  },
};
probe.mount();
