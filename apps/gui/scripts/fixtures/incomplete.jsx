import { useState, useEffect, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import { attachPakkaExtensions } from "../../src/integrations/pakka/extensions.js";
import { createUiRegistry } from "../../src/host/registry.js";
import { InstanceView } from "../../src/host/InstanceView.js";
import { NoticeViewport } from "../../src/app/NoticeViewport.js";
import { ConversationPanelHost } from "../../src/features/conversations/ConversationPanel.js";
import { InputActivity } from "../../src/features/conversations/InputActivity.js";
import { PocketRemoteError } from "@pakka/client/pocket";
import "../../src/app/style.css";
import "../../src/app/palettes.css";
import "../../src/host/surfaces.css";
const registry = createUiRegistry({
  resolve: async (reference) => ({ status: "unavailable", reference }),
});
const ac = new AbortController(),
  target = { sessionId: "s", conversationId: "c", profile: "p", incarnation: "now", key: "k" },
  ui = { signal: ac.signal };
const seen = [],
  events = [],
  records = [],
  pages = [];
function Reader({ ui, bindings }) {
  const [draft, set] = useState("");
  useEffect(() => {
    records.push({ ui, bindings });
    events.push("mount");
    return () => events.push("cleanup");
  }, [ui, bindings]);
  return <textarea aria-label="插件备注" value={draft} onChange={(e) => set(e.target.value)} />;
}
window.Reader = Reader;
const manifest = {
  api: 1,
  id: "journal",
  version: "1.0.0",
  title: "核对笔记",
  facets: {
    webui: { api: 2, runtime: "react19-astryx0.7.15", publicDir: "web", entry: "entry.js" },
  },
  metadata: {
    publisher: "Demo",
    source: "local",
    description: "example",
    capabilities: "notes",
    interaction: "read",
  },
  commands: [],
  interfaces: [
    {
      id: "edit",
      title: "备注",
      scope: "app",
      slot: "custom",
      export: "Reader",
      navigation: false,
    },
  ],
};
const connection = {
  signal: ac.signal,
  person: { id: "me" },
  serverId: "boot",
  serviceFeatures: [],
  extensions: {
    assetUrl: () => "data:text/javascript,export const Reader=window.Reader",
    async list() {
      seen.push(probe.mode);
      if (probe.mode === "fault") throw Error("private-native-failure");
      if (probe.mode === "wrong")
        throw new PocketRemoteError("UNKNOWN", "unknown", "req", {
          channel: "extension-rpc",
          stage: "correlate",
          reason: "identity",
          correlation: "mismatch",
          handedOff: true,
          httpStatus: 200,
          cancellation: null,
        });
      if (probe.mode === "denied") throw new PocketRemoteError("FORBIDDEN", "denied", "req");
      return probe.mode === "empty"
        ? []
        : [
            {
              manifest,
              facet: "webui",
              phase: probe.mode === "disabled" ? "disabled" : "ready",
              generation: probe.mode === "replace" ? "2" : "1",
            },
          ];
    },
    async operationByRequest(_, options) {
      options.signal.throwIfAborted();
      seen.push("rpc");
      throw Error("unexpected");
    },
  },
  services: {
    async request({ op, cursor }) {
      pages.push([op, cursor]);
      if (probe.fail) throw new PocketRemoteError(probe.fail, "unknown", "read");
      return {
        page: {
          items: [
            {
              receipt: {
                id: cursor ? "r0" : "r1",
                status: "done",
                requestId: "request",
                actorId: "me",
                target,
              },
              mode: "prompt",
              preview: cursor ? "以前的输入" : "已有输入",
              truncated: false,
            },
          ],
          ...(cursor ? {} : { nextCursor: "r1" }),
        },
      };
    },
  },
};
const ext = attachPakkaExtensions(connection, registry);
const probe = (window.probe = {
  mode: "ok",
  events,
  seen,
  records,
  pages,
  registry,
  ext,
  fail: null,
  open: () => registry.open({ plugin: "extension:journal", view: "edit" }),
  tick(mode) {
    probe.mode = mode;
    window.dispatchEvent(new Event("focus"));
  },
  btn: (text) =>
    [...document.querySelectorAll("button")].find(
      (b) => b.textContent === text || b.title === text,
    ),
});
function App() {
  const s = useSyncExternalStore(registry.subscribe, registry.getSnapshot);
  const [page, setPage] = useState(null),
    [rev, refresh] = useState(0);
  probe.refresh = () => refresh((n) => n + 1);
  return (
    <>
      <ConversationPanelHost style={{ height: 260 }}>
        <header className="shell-top-bar">
          <InputActivity
            ui={ui}
            target={target}
            page={page}
            connection={connection}
            setPage={setPage}
            live
            running={false}
            entries={[]}
            revision={rev}
          />
        </header>
        <textarea aria-label="对话草稿" />
      </ConversationPanelHost>
      {s.instances.map((view) => (
        <InstanceView key={view.id} view={view} registry={registry} active />
      ))}
      <NoticeViewport registry={registry} {...s} />
    </>
  );
}
await ext.refresh();
createRoot(document.getElementById("root")).render(<App />);
