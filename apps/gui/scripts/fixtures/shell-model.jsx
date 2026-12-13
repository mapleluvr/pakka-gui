import { useState } from "react";
import { PocketRemoteError } from "@pakka/client/pocket";
import { createRoot } from "react-dom/client";
import { Theme } from "@astryxdesign/core/theme";
import { neutralTheme } from "@astryxdesign/theme-neutral/built";
import { IconButton } from "@astryxdesign/core/IconButton";
import { ShellStage, ShellConversationSlots } from "../../src/app/ShellTopBar.js";
import { WorkspaceNavigation } from "../../src/app/WorkspaceNavigation.js";
import { FleetUiProvider } from "../../src/features/fleet/FleetUiContext.js";
import { ModelConnectionsView } from "../../src/features/settings/ModelConnectionsView.js";
import { UiIcon } from "../../src/sdk/icons.js";
import "../../src/app/style.css";
import "../../src/app/workspace.css";
import "../../src/app/palettes.css";

// Only transport and node inventory are fixtures. The editor, receipts, sidebar and shell run real code.
const signal = new AbortController().signal;
const ui = {
  signal,
  instanceId: "models",
  getLocation: () => ({ instanceId: "models" }),
  subscribeLocation: () => () => {},
};
const readingUi = { signal, resource: { source: "pakka", type: "conversation", id: "fixture" } };
const backgroundUi = { signal };
const calls = [];
let version = 1;
let failWrite = false;
let load = "ready";
let nextLoad = "ready";
let pendingReceipt;
const documentValue = {
  providers: {
    custom: {
      api: "openai-completions",
      baseUrl: "https://example.invalid/v1",
      models: [
        {
          id: "model-one",
          name: "Original",
          reasoning: false,
          thinkingLevelMap: { high: "high" },
          cost: { input: 0 },
          samplingParams: { seed: -3, custom_flag: false },
        },
      ],
      modelOverrides: {
        "catalog-think": { reasoning: false },
      },
    },
  },
};
const connection = {
  signal,
  nodeId: "fixture-node",
  serverId: "fixture-server",
  sessionId: "fixture-session",
  origin: location.origin,
  person: { id: "fixture-person", name: "Fixture", isAdmin: true },
  serviceFeatures: ["model-connections", "provider-models.list", "provider-accounts"],
  providerAccountFetch: async (_, options) => {
    const { requestId } = JSON.parse(options.body);
    return Response.json({
      version: 2,
      serverId: "fixture-server",
      requestId,
      result: {
        kind: "providers",
        providers: [
          { id: "custom", name: "Custom", configured: true, builtin: false, methods: [] },
          {
            id: "openai",
            name: "OpenAI",
            configured: true,
            builtin: true,
            source: "stored",
            stored: "oauth",
            methods: [],
          },
        ],
      },
    });
  },
  workbench: {
    request: async ({ op }) => {
      if (op === "list") return { kind: "list", navigation: [] };
      if (op === "session.list") return { kind: "sessions", sessions: [] };
      return { kind: "navigation", view: { folders: [], assignments: [] } };
    },
  },
  services: {
    request: async (request) => {
      calls.push(structuredClone(request));
      switch (request.op) {
        case "model-connections.read":
          return {
            configuration: {
              version: `v${version}`,
              document: structuredClone(documentValue),
              protectedPaths: [],
              load,
            },
          };
        case "model-catalog.refresh":
          return { status: "ready" };
        case "model-catalog.read":
          if (request.query.provider === "openai")
            return {
              page: {
                status: "ready",
                revision: "catalog2",
                nextOffset: null,
                models: [
                  {
                    id: "gpt-6.3-astra",
                    name: "GPT-6.3 Astra",
                    provider: "openai",
                    type: "chat",
                    api: "openai-responses",
                    input: ["text"],
                    parameters: {},
                  },
                ],
              },
            };
          return {
            page: {
              status: "ready",
              revision: "catalog1",
              models: [
                {
                  id: "catalog-think",
                  name: "Catalog Think",
                  provider: "custom",
                  type: "chat",
                  api: "openai-completions",
                  input: ["text"],
                  parameters: {
                    reasoning: false,
                    contextWindow: 128000,
                    maxTokens: 16384,
                    thinkingLevelMap: { high: "high" },
                  },
                },
              ],
              nextOffset: null,
            },
          };
        case "provider-models.list":
          if (request.provider === "openai") {
            const count = calls.filter(
              (c) => c.op === request.op && c.provider === "openai",
            ).length;
            if (count > 1)
              throw new PocketRemoteError(
                count === 2 ? "UNSUPPORTED" : "CONFLICT",
                "denied",
                "sensitive provider error",
              );
            return { ids: ["not-an-installed-model"] };
          }
          return { ids: ["model-one", "discovered-a", "discovered-a", "discovered-b"] };
        case "model-connections.validate":
          return { valid: true };
        case "model-connections.write": {
          for (const edit of request.change.edits) {
            let parent = documentValue;
            for (const key of edit.path.slice(0, -1)) parent = parent[key] ??= {};
            if (edit.remove) delete parent[edit.path.at(-1)];
            else parent[edit.path.at(-1)] = structuredClone(edit.value);
          }
          version++;
          load = nextLoad;
          nextLoad = "ready";
          pendingReceipt = {
            requestId: request.change.requestId,
            actorId: "fixture-person",
            state: "saved",
            reload: load,
          };
          if (failWrite) {
            failWrite = false;
            throw Error("Fixture: transport lost after commit");
          }
          return { receipt: pendingReceipt };
        }
        case "model-connections.lookup":
          return { receipt: pendingReceipt };
        case "model-connections.reload":
          load = "ready";
          return { load };
        default:
          throw Error(`Unexpected fixture request ${request.op}`);
      }
    },
  },
};
const modelView = {
  id: "models",
  plugin: "model-settings",
  view: "connections",
  title: "提供商与模型",
  placement: "settings",
  sourceTitle: "Pakka",
  ui,
};
const readingView = {
  id: "reading",
  plugin: "conversations",
  view: "history",
  title: "真实远程主机上的长对话标题",
  placement: "page",
  sourceTitle: "Pakka",
  ui: readingUi,
};
const state = {
  instances: [modelView, readingView],
  navigation: [modelView],
  entries: [],
  notices: [],
};
const registry = {
  onClose: () => () => {},
  hasInstance: (id) => state.instances.some((v) => v.id === id),
};
function RetainedTools() {
  const [count, setCount] = useState(0);
  const [refresh, setRefresh] = useState(0);
  function action(handler) {
    return (event) => {
      event.currentTarget.closest("details")?.removeAttribute("open");
      handler((v) => v + 1);
    };
  }
  return (
    <div className="conversation-top-actions" data-count={count} data-refresh={refresh}>
      <IconButton
        className="reader-action usage-desktop-entry"
        label="用量与调用"
        onClick={action(setCount)}
        variant="ghost"
        icon={<UiIcon name="menu" />}
      />
      {["阅读宽度", "搜索对话", "刷新对话记录", "我的输入", "笔记与置顶", "目录与 preset"].map(
        (label) => (
          <IconButton
            key={label}
            label={label}
            variant="ghost"
            onClick={label === "刷新对话记录" ? action(setRefresh) : undefined}
            icon={<UiIcon name="menu" />}
          />
        ),
      )}
      <details className="conversation-reference">
        <summary className="reader-action" aria-label="对话操作">
          <UiIcon name="menu" />
        </summary>
        <div className="reference-content">
          <button className="reader-action usage-mobile-entry" onClick={action(setCount)}>
            用量与调用
          </button>
          <button className="reader-action" onClick={action(setRefresh)}>
            刷新对话记录
          </button>
        </div>
      </details>
    </div>
  );
}
function Fixture() {
  const [active, setActive] = useState("models"),
    [collapsed, setCollapsed] = useState(false),
    [themeMode, setThemeMode] = useState("light");
  const [mobile, setMobile] = useState(matchMedia("(max-width:760px)").matches);
  window.shellProbe = {
    select: setActive,
    setMobile,
    setThemeMode,
    calls,
    documentValue,
    failNextWrite: () => {
      failWrite = true;
      nextLoad = "unavailable";
    },
  };
  return (
    <Theme theme={neutralTheme} mode={themeMode}>
      <FleetUiProvider>
        <div className="workspace" data-sidebar-collapsed={collapsed}>
          <div className="desk-divider divider-sidebar" />
          <WorkspaceNavigation
            state={state}
            registry={registry}
            active={active}
            connection={connection}
            account={() => null}
            mobile={mobile}
            drawer={false}
            dismiss={() => {}}
            expand={() => setCollapsed(false)}
            select={setActive}
            linkClick={(e) => e.preventDefault()}
            restore={async () => null}
          />
          <ShellStage
            active={active === "models" ? modelView : readingView}
            lastResource={readingView}
            mobile={mobile}
            collapsed={collapsed}
            toggle={() => setCollapsed((v) => !v)}
            select={setActive}
          >
            <main className="main">
              <div className="page" hidden={active !== "models"}>
                <ModelConnectionsView ui={ui} bindings={connection} />
              </div>
              <div hidden={active !== "reading"}>
                <ShellConversationSlots
                  ui={readingUi}
                  title={<h1 title={readingView.title}>{readingView.title}</h1>}
                >
                  <RetainedTools />
                </ShellConversationSlots>
                <p>阅读正文</p>
              </div>
              <ShellConversationSlots ui={backgroundUi} title={<h1>后台不能抢占</h1>}>
                <button type="button">后台按钮</button>
              </ShellConversationSlots>
            </main>
          </ShellStage>
        </div>
      </FleetUiProvider>
    </Theme>
  );
}
createRoot(document.getElementById("root")).render(<Fixture />);
