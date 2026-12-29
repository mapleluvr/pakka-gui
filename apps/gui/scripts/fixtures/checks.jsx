import { createRoot } from "react-dom/client";
import { Theme } from "@astryxdesign/core/theme";
import { neutralTheme } from "@astryxdesign/theme-neutral/built";
import { ConversationExtensions } from "../../src/integrations/pakka/ConversationExtensions.tsx";
import "../../src/app/style.css";
import "../../src/app/palettes.css";
import "../../src/app/workspace.css";

const target = {
  key: "test",
  sessionId: "studio",
  conversationId: "sample-02",
  incarnation: "one",
  profile: "default",
};
const listeners = new Set();
function fixture(phase) {
  const checked = ["protocol", "write", "ready", "pending", "no-ui"].includes(phase);
  const action = {
    extension: "diagram",
    action: "mark",
    version: 2,
    generation: "g",
    allowed: phase === "ready",
    reason: phase === "no-ui" ? "protocol" : phase,
    requires: { key: "diagram/mark", versions: [2] },
    selected: phase === "ready" ? 2 : null,
  };
  return {
    phase: checked ? "checked" : phase,
    published: phase === "no-ui" ? [] : ["diagram"],
    invalidOffers: [],
    report: checked
      ? {
          revision: "42",
          target,
          session: {
            sessionId: "studio",
            writer: "owned",
            requirements: [
              {
                extension: "diagram",
                key: "diagram/doc",
                version: 1,
                read: true,
                write: phase !== "write",
                pending: phase === "pending",
                resume: false,
              },
            ],
          },
          actions: [
            {
              extension: "diagram",
              action: "read",
              version: 1,
              allowed: true,
              reason: "ready",
              selected: null,
            },
            action,
          ],
        }
      : undefined,
  };
}
let state = fixture("protocol");
const change = (phase) => {
  state = fixture(phase);
  for (const listener of listeners) listener();
};
const checks = {
  getSnapshot: () => state,
  subscribe: (fn) => {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
  refresh: async () => {
    window.test.count++;
    change("checking");
    await new Promise((r) => setTimeout(r, 220));
    change("ready");
  },
};
const scope = { checks, entries: () => [], refresh: async () => {}, dispose: () => {} };
const menu = document.createElement("details");
menu.innerHTML = "<summary>对话操作</summary><div></div>";
document.body.prepend(menu);
const ui = { signal: new AbortController().signal, instanceId: "test" };
createRoot(document.getElementById("root")).render(
  <Theme theme={neutralTheme} mode="light">
    <ConversationExtensions
      ui={ui}
      extensions={{ forConversation: () => scope }}
      target={target}
      preferenceKey="check"
      menuTarget={menu.querySelector("div")}
    />
  </Theme>,
);
window.test = { change, count: 0 };
