import { useState } from "react";
import { PocketRemoteError } from "@pakka/client/pocket";
import { createRoot } from "react-dom/client";
import { Theme } from "@astryxdesign/core/theme";
import { neutralTheme } from "@astryxdesign/theme-neutral/built";
import { IconButton } from "@astryxdesign/core/IconButton";
import { ShellStage, ShellConversationSlots } from "../../src/app/ShellTopBar.js";
// Match the application bundle: the rail reset follows the model settings styles.
import "../../src/features/settings/model-connections.css";
import "../../src/features/settings/model-redesign.css";
import { WorkspaceNavigation } from "../../src/app/WorkspaceNavigation.js";
import { FleetUiProvider } from "../../src/features/fleet/FleetUiContext.js";
import { ModelConnectionsView } from "../../src/features/settings/ModelConnectionsView.js";
import { UiIcon } from "../../src/sdk/icons.js";
import "../../src/app/style.css";
import "../../src/app/workspace.css";
import "../../src/app/palettes.css";
import "../../src/features/conversations/conversation.css";
import "../../src/features/conversations/floating-composer.css";
import "../../src/host/surfaces.css";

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
let credentialMode;
let nextRead;
const authCalls = [];
let demoReplies, browserFlow;
let prepareBarrier;
const credentialRows = [
  { provider: "custom", apiKey: true, headerNames: ["X-Tenant"], headersEditable: true },
];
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
const custom = { id: "custom", name: "Fixture", builtin: false, configured: false, methods: [] };
let accounts = async () => [custom];
async function providerAccountFetch(_url, init) {
  const { requestId, command } = JSON.parse(init.body);
  if (command.op !== "providers") {
    if (
      ![
        "auth.prepare",
        "auth.start",
        "auth.state",
        "auth.answer",
        "auth.logout",
        "auth.cancel",
      ].includes(command.op)
    )
      throw Error("unexpected account command");
    authCalls.push(command.op);
    if (command.op === "auth.prepare") await prepareBarrier;
    if (browserFlow && command.op === "auth.start") browserFlow.phase = "waiting";
    if (browserFlow && command.op === "auth.cancel") browserFlow.phase = "unconfirmed";
    if (browserFlow && command.op === "auth.answer") browserFlow.phase = "complete";
    const flow = browserFlow ?? {
      id: "login",
      provider: "openai",
      type: "api_key",
      phase: command.op === "auth.prepare" ? "prepared" : "waiting",
      events: [],
      prompt: { type: "password", id: "question", message: "账户 API Key" },
    };
    return Response.json({
      version: 2,
      serverId: "fixture-server",
      requestId,
      result:
        command.op === "auth.logout" || command.op === "auth.answer"
          ? { kind: "updated" }
          : { kind: "auth", flow },
    });
  }
  return Response.json({
    version: 2,
    serverId: "fixture-server",
    requestId,
    result: { kind: "providers", providers: await accounts() },
  });
}
const connection = {
  signal,
  nodeId: "fixture-node",
  nodeName: "远程验证主机",
  serverId: "fixture-server",
  sessionId: "fixture-session",
  origin: location.origin,
  person: { id: "fixture-person", name: "Fixture", isAdmin: true },
  serviceFeatures: ["model-connections", "provider-models.list", "provider-accounts"],
  providerAccountFetch,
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
          if (nextRead) {
            const held = nextRead;
            nextRead = undefined;
            return held;
          }
          if (credentialMode === "read-denied")
            throw new PocketRemoteError("FORBIDDEN", "denied", "fixture");
          if (request.credentials && credentialMode === "feature-rejected")
            throw new PocketRemoteError("UNSUPPORTED", "denied", "fixture");
          return {
            configuration: {
              version: `v${version}`,
              document: structuredClone(documentValue),
              protectedPaths: [],
              ...(request.credentials && credentialMode !== "no-status"
                ? {
                    credentials:
                      credentialMode === "partial" ? [] : structuredClone(credentialRows),
                  }
                : {}),
              load,
            },
          };
        case "model-catalog.refresh":
          return { status: "ready" };
        case "model-catalog.read":
          if (demoReplies && request.query.provider === "openai")
            return {
              page: {
                status: "ready",
                revision: "catalog-2",
                models: [
                  {
                    id: "test-chat",
                    name: "Chat model",
                    provider: "openai",
                    type: "chat",
                    api: "openai-responses",
                    input: ["text"],
                    parameters: {},
                  },
                ],
                nextOffset: null,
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
          if (demoReplies) {
            const action = demoReplies.shift();
            if (typeof action === "string")
              throw new PocketRemoteError(action, "fixture-only error detail");
            return { ids: action ?? [] };
          }
          return { ids: ["model-one", "discovered-a", "discovered-a", "discovered-b"] };
        case "model-connections.validate":
          if (request.change.credentials && credentialMode === "refused")
            throw Error(request.change.credentials.apiKey.value);
          return request.change.credentials && credentialMode !== "no-proof"
            ? { valid: true, lookupProof: "a".repeat(64) }
            : { valid: true };
        case "model-connections.write": {
          if (credentialMode === "revoked")
            throw new PocketRemoteError("FORBIDDEN", "denied", request.change.requestId);
          for (const edit of request.change.edits) {
            let parent = documentValue;
            for (const key of edit.path.slice(0, -1)) parent = parent[key] ??= {};
            if (edit.remove) delete parent[edit.path.at(-1)];
            else parent[edit.path.at(-1)] = structuredClone(edit.value);
          }
          const credentials = request.change.credentials;
          if (credentials) {
            let row = credentialRows.find((r) => r.provider === credentials.provider);
            if (!row) {
              row = {
                provider: credentials.provider,
                apiKey: false,
                headerNames: [],
                headersEditable: true,
              };
              credentialRows.push(row);
            }
            if (credentials.apiKey) row.apiKey = credentials.apiKey.action === "set";
            for (const { name, edit } of credentials.headers ?? []) {
              row.headerNames = row.headerNames.filter(
                (n) => n.toLowerCase() !== name.toLowerCase(),
              );
              if (edit.action === "set") row.headerNames.push(name);
            }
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
          return { receipt: credentialMode === "offline" ? null : pendingReceipt };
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
  const [bindings, bind] = useState(connection);
  window.shellProbe = {
    holdOldRead() {
      const v1 = {
        version: "v1",
        document: structuredClone(documentValue),
        protectedPaths: [],
        credentials: structuredClone(credentialRows),
        load: "ready",
      };
      nextRead = new Promise((resolve, reject) => {
        window.finishOldRead = (fail) =>
          fail ? reject(new Error("late transport error")) : resolve({ configuration: v1 });
      });
    },
    authCalls,
    holdLogin() {
      prepareBarrier = new Promise((resolve) => {
        window.continueLogin = resolve;
      });
    },
    loginExample() {
      const redirect = "http://127.0.0.1:1455/auth/callback";
      browserFlow = {
        id: "simulated",
        provider: "openai",
        type: "oauth",
        phase: "prepared",
        prompt: { type: "manual_code", id: "fixture", message: "Redirect", placeholder: redirect },
        events: [
          {
            type: "auth_url",
            url:
              "https://auth.openai.com/api/accounts/authorize?state=fixture&redirect_uri=" +
              encodeURIComponent(redirect),
          },
        ],
      };
      connection.hostBridge = {
        openProviderLink: async () => {
          authCalls.push("simulated.open");
        },
      };
      this.catalogExample();
      this.credentials();
    },
    catalogExample() {
      demoReplies = [["test-chat", "future-chat", "future-chat"], "UNSUPPORTED", "CONFLICT", []];
      this.builtinFirst("oauth");
    },
    builtinFirst(stored = false) {
      documentValue.providers = { openai: {}, ...documentValue.providers };
      accounts = async () => [
        {
          id: "openai",
          name: "OpenAI",
          builtin: true,
          configured: true,
          ...(stored
            ? { source: "stored", stored: stored === "oauth" ? "oauth" : "api_key" }
            : { source: "models_json_key" }),
          methods: browserFlow
            ? [{ type: "oauth", name: "ChatGPT" }]
            : [{ type: "api_key", name: "API Key" }],
        },
        custom,
      ];
      credentialRows.push({
        provider: "openai",
        apiKey: true,
        headerNames: [],
        headersEditable: false,
      });
    },
    credentials(mode = "global") {
      credentialMode = mode;
      credentialRows[0].headersEditable = mode !== "trusted";
      if (mode === "trusted") credentialRows[0].headerNames = [];
      bind({
        ...connection,
        person: {
          ...connection.person,
          active: true,
          role: mode === "member" ? "sender" : "admin",
          resources: mode === "scoped" ? [] : "*",
        },
        signal: new AbortController().signal,
        serviceFeatures:
          mode === "legacy"
            ? connection.serviceFeatures
            : [...connection.serviceFeatures, "model-connections.credentials"],
      });
    },
    accountResult(mode, reconnect = false) {
      accounts = async () => {
        if (mode === "delayed")
          return new Promise((resolve) => {
            window.resumeAccounts = () => resolve([{ ...custom, builtin: true }]);
          });
        if (mode === "error") throw Error("unavailable");
        if (mode === "omitted") return [];
        return [{ ...custom, builtin: mode === "builtin" }];
      };
      if (reconnect)
        bind({
          ...connection,
          signal: new AbortController().signal,
          serviceFeatures:
            mode === "unsupported" ? ["model-connections"] : connection.serviceFeatures,
        });
    },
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
                <ModelConnectionsView ui={ui} bindings={bindings} />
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
