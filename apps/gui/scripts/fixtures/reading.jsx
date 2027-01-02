import { PocketRemoteError } from "@pakka/client/pocket";
import { createRoot } from "react-dom/client";
import { useState } from "react";
import { useWorkspaceBinding } from "../../src/app/useWorkspaceBinding.js";
import { useDirectory } from "../../src/app/rail/useDirectory.js";
import { Theme } from "@astryxdesign/core/theme";
import { neutralTheme } from "@astryxdesign/theme-neutral/built";
import { UiContextProvider } from "@pakka/webui-sdk/react";
import { POCKET_VERSION } from "@pakka/protocol/pocket";
import { ShellStage } from "../../src/app/ShellTopBar.js";
import { FleetUiProvider } from "../../src/features/fleet/FleetUiContext.js";
import { ConversationView } from "../../src/features/conversations/ConversationView.js";
import { WorkspaceEditor } from "../../src/features/conversations/WorkspaceEditor.js";
import "../../src/app/style.css";
import "../../src/app/palettes.css";
import "../../src/features/conversations/conversation-panels.css";
import "../../src/features/conversations/conversation.css";
import "../../src/features/conversations/floating-composer.css";
import "../../src/features/conversations/workspace-directory.css";
import "../../src/features/settings/model-redesign.css";

const ref = {
  sessionId: "demo",
  conversationId: "reading",
  profile: "default",
  key: "a",
  incarnation: "boot",
};
const signal = new AbortController().signal;
window.refused = () => new PocketRemoteError("FORBIDDEN", "denied");
const ui = {
  instanceId: "test",
  signal,
  notice() {},
  resource: { source: "pakka", type: "conversation", id: JSON.stringify(["demo", "reading"]) },
  getLocation: () => ({ instanceId: "test" }),
  subscribeLocation: () => () => {},
};
let cache = { draft: "" };
window.fixtureFleet = {
  nodes: [],
  getSnapshot: () => ({}),
  activeNodeId: "demo",
  workspaces: { get: () => cache, set: (_, next) => (cache = next) },
};
let sequence = 0;
let snapshot = {
  ref,
  entries: [],
  entriesTruncated: false,
  live: { busy: false, tools: [] },
  usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: null },
};
const feeds = new Set();
function publish() {
  const data = JSON.stringify({
    version: POCKET_VERSION,
    serverId: demo.connection.serverId,
    streamId: "stream",
    sequence: ++sequence,
    kind: "conversation",
    snapshot,
  });
  for (const feed of feeds) feed.dispatchEvent(new MessageEvent("pocket", { data }));
}
window.EventSource = class extends EventTarget {
  constructor() {
    super();
    feeds.add(this);
    queueMicrotask(publish);
  }
  close() {
    feeds.delete(this);
  }
};
let receipt;
const demo = (window.demo = {
  writes: 0,
  stops: 0,
  reads: 0,
  lose: false,
  lookups: 0,
  show(entries, content, tools = []) {
    snapshot = {
      ...snapshot,
      entries: entries.map(([role, content], n) => ({
        id: "entry-" + n,
        kind: "message",
        conversationId: ref.conversationId,
        messages: [{ role, content }],
      })),
      live: {
        busy: content !== undefined,
        tools,
        ...(content == null ? {} : { message: { role: "assistant", content } }),
      },
    };
    publish();
  },
  archive(entries, options = {}) {
    snapshot = {
      ...snapshot,
      live: { busy: false, tools: [] },
      entries,
      entriesTruncated: false,
      olderBeforeId: undefined,
      ...options,
    };
    publish();
  },
  gap() {
    for (const feed of [...feeds]) feed.onerror?.(new Event("error"));
  },
});
const bindings = (demo.connection = {
  signal,
  origin: location.origin,
  nodeId: "demo",
  serverId: "demo",
  person: { id: "owner", name: "本地", role: "admin", resources: "*" },
  peopleSettings: { mode: "personal" },
  subscribePeopleSettings: () => () => {},
  serviceFeatures: [],
  workbench: {
    async request(cmd) {
      switch (cmd.op) {
        case "hello":
          return {};
        case "list":
          return { kind: "list", navigation: [{ ref, name: "读懂一条曲线" }] };
        case "creation.directories": {
          const path = cmd.path || "D:\\Projects\\示例工作区";
          return {
            kind: "directories",
            view: {
              path,
              roots: [path],
              parent: null,
              directories: [path + "\\笔记", path + "\\公式示例"],
              truncated: false,
            },
          };
        }
        case "abort":
          demo.stops++;
          return { kind: "updated" };
        case "submit": {
          demo.writes++;
          if (demo.lose) throw Error("模拟中断");
          receipt = {
            id: "r-" + demo.writes,
            actorId: "owner",
            target: snapshot.ref,
            requestId: cmd.input.requestId,
            status: "placed",
            entryId: "entry-" + snapshot.entries.length,
          };
          return { kind: "receipt", receipt };
        }
        default:
          throw Error(cmd.op);
      }
    },
  },
  services: {
    async request(cmd) {
      switch (cmd.op) {
        case "resource.resolve":
          return { resolution: { status: "loaded", target: ref } };
        case "resource.history":
          demo.reads++;
          return { history: { status: "loaded", snapshot } };
        case "input.lookup":
          demo.lookups++;
          return { receipt: null };
        case "input.history":
          return { page: { items: receipt ? [{ receipt }] : [] } };
        case "conversation-configuration.read":
          return {
            view: {
              configuration: { ref, current: { model: "demo/atlas" }, canConfigure: true },
              supportsRequests: true,
              presets: [],
            },
          };
        case "model-defaults.read":
          return { defaults: { model: null, thinkingLevel: null, version: 1 } };
        default:
          throw Error(cmd.op);
      }
    },
  },
});
const active = { ui, plugin: "conversations", view: "history" };
function Demo() {
  const [epoch, reopen] = useState(0);
  const [activeWire, connect] = useState(bindings);
  const [status, link] = useState("connected");
  const { connection: wire } = useWorkspaceBinding(activeWire, false, false, {
    nodeId: "demo",
    status,
  });
  demo.disconnect = (reason = "offline") => {
    link(reason);
    connect(null);
  };
  const [rail, load] = useState(null);
  window.dir = useDirectory(rail, !!rail).data;
  demo.directory = (mode) =>
    load({
      ...bindings,
      workbench: {
        request: async ({ op }) => {
          if (op === "list") {
            if (mode === "partial") throw TypeError("offline");
            return { kind: "list", navigation: mode === "deny" ? [] : [{ name: "原对话" }] };
          }
          if (op === "session.list") {
            if (mode === "deny") throw Object.assign(Error(), { code: "FORBIDDEN" });
            return {
              kind: "sessions",
              sessions: [{ name: mode === "partial" ? "新分组" : "原分组" }],
            };
          }
          return { kind: "navigation", view: { folders: [] } };
        },
      },
    });
  demo.switchWire = (serverId, hold = false, actor = "owner") => {
    const source = demo.connection;
    const next = {
      ...source,
      identity: serverId,
      serverId,
      person: { ...source.person, id: actor },
      workbench: {
        request: (cmd, options) =>
          cmd.op === "hello" && hold
            ? new Promise((resolve) => {
                window.waitingFor = serverId;
                window.releaseWire = () => resolve({});
              })
            : bindings.workbench.request(cmd, options),
      },
    };
    demo.connection = next;
    connect(next);
  };
  demo.reopen = () => reopen((n) => n + 1);
  const [mode, setMode] = useState("light");
  const [editor, setEditor] = useState(null);
  demo.mode = setMode;
  demo.create = () =>
    setEditor({
      kind: "conversation",
      name: "草稿",
      sessionId: "demo",
      profile: "default",
      cwd: "",
    });
  return (
    <Theme theme={neutralTheme} mode={mode}>
      <UiContextProvider value={ui}>
        <FleetUiProvider>
          <div className="workspace" style={{ display: "block" }}>
            <ShellStage active={active} mobile={innerWidth < 720} collapsed toggle={() => {}}>
              <div className="page">
                {wire && <ConversationView key={epoch} ui={ui} bindings={wire} />}
                <WorkspaceEditor
                  ui={ui}
                  bindings={bindings}
                  editor={editor}
                  setEditor={setEditor}
                  change={{}}
                  sessions={{
                    sessions: [{ id: "demo", name: "图形练习", status: "ready" }],
                    defaults: { presets: ["default", "read-only"] },
                  }}
                />
              </div>
            </ShellStage>
          </div>
        </FleetUiProvider>
      </UiContextProvider>
    </Theme>
  );
}
createRoot(document.getElementById("root")).render(<Demo />);
