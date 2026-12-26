import { createRoot } from "react-dom/client";
import { Theme } from "@astryxdesign/core/theme";
import { neutralTheme } from "@astryxdesign/theme-neutral/built";
import { ConversationProfileView } from "../../src/features/profiles/ConversationProfileView.js";
import "../../src/app/style.css";
import "../../src/app/palettes.css";
import "../../src/ui/directory-field.css";

const signal = new AbortController().signal;
const target = {
  sessionId: "session-a",
  conversationId: "one",
  key: "agent-a",
  incarnation: "binding-1",
  profile: "base",
};
const values = {
  model: "",
  thinkingLevel: null,
  cwd: "/app",
  instructions: "",
  plugins: null,
  skills: null,
};
const source = { id: "base", revision: 3, values };
let saved = { mode: "append", source, desired: values, conflicts: [] };
let change;
const models = [
  {
    provider: "local",
    id: "large",
    name: "Large",
    api: "openai-responses",
    type: "chat",
    authentication: "configured",
    thinkingLevels: ["low", "high"],
  },
];
const state = (window.probe = { calls: [], folders: ["/app/docs"], confirmed: false });
const ui = {
  signal,
  instanceId: "edit",
  resource: { source: "pakka", type: "conversation", id: JSON.stringify(["session-a", "one"]) },
  getLocation: () => ({ instanceId: "edit" }),
  subscribeLocation: () => () => {},
  navigate: async (resource) => {
    state.returned = resource;
  },
};
const bindings = {
  signal,
  nodeId: "test",
  serviceFeatures: ["conversation-profile", "model-catalog"],
  person: { id: "tester", role: "driver" },
  services: {
    async request(command) {
      state.calls.push(command);
      switch (command.op) {
        case "resource.resolve":
          return { resolution: { status: "loaded", target } };
        case "conversation-profile.read":
          return {
            view: {
              target,
              profile: saved,
              latestSource: source,
              effective: saved.desired,
              canConfigure: true,
              issues: [],
              plugins: [{ id: "demo", available: true }],
              skills: ["test"],
            },
          };
        case "model-catalog.read":
          return { page: { models, total: 1, nextOffset: null, status: "ready", revision: "r1" } };
        case "conversation-profile.write":
          change = command.change;
          saved = change.profile;
          throw Error("Response lost");
        case "conversation-profile.lookup":
          return {
            receipt:
              state.confirmed && command.original.requestId === change.requestId
                ? { requestId: change.requestId }
                : null,
          };
        default:
          throw Error(command.op);
      }
    },
  },
  workbench: {
    async request(command) {
      state.calls.push(command);
      if (
        command.target?.sessionId !== target.sessionId ||
        command.target.conversationId !== target.conversationId
      )
        throw Error("wrong target");
      if (command.op === "directory.list") {
        const path = command.path || "/app";
        return {
          kind: "directories",
          view: {
            path,
            roots: ["/app"],
            parent: path === "/app" ? null : "/app",
            directories: path === "/app" ? [...state.folders] : [],
            truncated: false,
          },
        };
      }
      if (command.op !== "directory.create") throw Error(command.op);
      const path = command.input.parent + "/" + command.input.name;
      state.folders.push(path);
      if (state.loseCreate) throw Error("Response lost");
      return { kind: "directory.created", path };
    },
  },
};
createRoot(document.getElementById("root")).render(
  <Theme theme={neutralTheme} mode="dark">
    <div className="workspace" style={{ display: "block" }}>
      <main className="page">
        <ConversationProfileView ui={ui} bindings={bindings} />
      </main>
    </div>
  </Theme>,
);
