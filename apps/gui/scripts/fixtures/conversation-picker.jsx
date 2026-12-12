import { createRoot } from "react-dom/client";
import { Theme } from "@astryxdesign/core/theme";
import { neutralTheme } from "@astryxdesign/theme-neutral/built";
import { ConversationModelPicker } from "../../src/features/conversations/ConversationModelPicker.js";
import "../../src/app/style.css";

const signal = new AbortController().signal;
const ui = { signal };
const calls = [];
const reads = [];
let defaults = { model: null, thinkingLevel: "high", version: 1 };
let receipt;
const connection = {
  signal,
  nodeId: "test",
  person: { id: "tester" },
  services: {
    async request(command) {
      calls.push(command);
      switch (command.op) {
        case "model-catalog.read":
          // A cancelled wire read can still complete after its replacement.
          return new Promise((resolve, reject) => reads.push({ resolve, reject }));
        case "model-defaults.read":
          return { defaults };
        case "model-defaults.write": {
          const { model, thinkingLevel, requestId } = command.change;
          defaults = { model, thinkingLevel, version: defaults.version + 1 };
          receipt = { actorId: "tester", requestId, defaults };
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
  reply(index, ids, total = ids.length) {
    const models = ids.map((id) => ({
      provider: "lab",
      id,
      name: id,
      api: "chat",
      authentication: id === "locked" ? "unconfigured" : "configured",
      thinkingLevels: id === "simple" ? [] : ["high"],
    }));
    reads[index].resolve({
      page: {
        models,
        total,
        nextOffset: total > ids.length ? ids.length : null,
        status: "ready",
        revision: "r1",
      },
    });
  },
};
createRoot(document.getElementById("root")).render(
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
