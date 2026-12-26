import { createRoot } from "react-dom/client";
import { Theme } from "@astryxdesign/core/theme";
import { neutralTheme } from "@astryxdesign/theme-neutral/built";
import { ConversationModelPicker } from "../../src/features/conversations/ConversationModelPicker.js";
import { Composer } from "../../src/features/conversations/Composer.js";
import "../../src/app/style.css";
import "../../src/features/conversations/conversation.css";
import "../../src/features/conversations/floating-composer.css";

const signal = new AbortController().signal;
const ui = {
  signal,
  instanceId: "inputs",
  getLocation: () => ({ instanceId: "inputs" }),
  subscribeLocation: () => () => {},
};
const calls = [];
const reads = [];
let defaults = { model: null, thinkingLevel: "high", version: 1 };
let receipt;
const connection = {
  signal,
  nodeId: "test",
  person: { id: "tester", role: "driver" },
  serviceFeatures: ["model-catalog"],
  services: {
    async request(command) {
      calls.push(command);
      switch (command.op) {
        case "conversation-configuration.read":
          return {
            view: {
              configuration: {
                ref: command.target,
                current: { model: window.picker.model },
                canConfigure: true,
              },
              supportsRequests: true,
              presets: [],
            },
          };
        case "model-catalog.read":
          // A cancelled wire read can still complete after its replacement.
          return new Promise((resolve, reject) => reads.push({ resolve, reject }));
        case "provider-models.list":
          if (!["openai", "openai-key"].includes(command.provider))
            throw Error("unexpected provider");
          return new Promise((resolve, reject) =>
            window.picker.listRequests.push({ provider: command.provider, resolve, reject }),
          );
        case "model-defaults.read":
          return { defaults };
        case "model-defaults.write": {
          const { model, thinkingLevel, requestId } = command.change;
          defaults = { model, thinkingLevel, version: defaults.version + 1 };
          receipt = { actorId: window.picker.actorId, requestId, defaults };
          return new Promise((resolve, reject) => {
            window.picker.finish = (lost) =>
              lost ? reject(Error("lost response")) : resolve({ receipt });
          });
        }
        case "model-defaults.lookup":
          return { receipt };
        default:
          throw Error(command.op);
      }
    },
  },
};
window.picker = {
  calls,
  reads,
  chosen: [],
  listRequests: [],
  admin(count = 2) {
    this.accounts = [
      {
        id: "openai",
        name: "OpenAI",
        configured: true,
        builtin: true,
        source: "stored",
        stored: "oauth",
        methods: [{ type: "oauth", name: "Sign in with ChatGPT" }],
      },
      {
        id: "openai-codex",
        name: "Codex",
        configured: true,
        builtin: true,
        source: "stored",
        stored: "oauth",
        methods: [],
      },
    ].slice(0, count);
    render({
      ...connection,
      serverId: "demo",
      origin: location.origin,
      person: { id: "owner", role: "admin", resources: "*" },
      serviceFeatures: ["model-catalog", "provider-accounts", "provider-models.list"],
      providerAccountFetch: async (_, options) => {
        const { requestId, command } = JSON.parse(options.body);
        if (command.op !== "providers") throw Error(command.op);
        return Response.json({
          version: 2,
          serverId: "demo",
          requestId,
          result: { kind: "providers", providers: this.accounts },
        });
      },
    });
  },
  reply(index, ids, total = ids.length) {
    const offset = calls.filter((c) => c.op === "model-catalog.read")[index].query.offset ?? 0;
    const models = ids.map((item) => {
      const {
        id,
        provider = "lab",
        authentication = "configured",
      } = typeof item === "string" ? { id: item } : item;
      return {
        provider,
        id,
        name: id,
        type: "chat",
        api: provider === "openai-codex" ? "openai-codex-responses" : "openai-responses",
        authentication,
        thinkingLevels: id === "simple" ? [] : ["high"],
      };
    });
    reads[index].resolve({
      page: {
        models,
        total,
        nextOffset: total > offset + ids.length ? offset + ids.length : null,
        status: "ready",
        revision: "r1",
      },
    });
  },
};
const root = createRoot(document.getElementById("root"));
function render(connection) {
  window.picker.actorId = connection.person.id;
  root.render(
    <Theme theme={neutralTheme} mode="light">
      <ConversationModelPicker
        ui={ui}
        connection={connection}
        currentModel="lab/original"
        disabled={false}
        choose={async (m) => {
          window.picker.chosen.push(m.id);
        }}
        close={() => {}}
      />
    </Theme>,
  );
}
render(connection);

window.picker.compose = (model) => {
  let data = { draft: "未发送的草稿" };
  window.fixtureFleet = {
    nodes: [],
    workspaces: {
      get: () => data,
      set: (_, next) => (data = next),
    },
  };
  window.picker.model = model;
  root.render(
    <Theme theme={neutralTheme} mode="dark">
      <div className="workspace">
        <div className="conversation-compose">
          <Composer
            key={model}
            ui={ui}
            connection={connection}
            target={{ sessionId: "probe", conversationId: "inputs" }}
            changed={() => {}}
            disabled={false}
            running={false}
            settingsTarget={null}
            feedbackTarget={null}
            stopTarget={() => {}}
          />
        </div>
      </div>
    </Theme>,
  );
};
