import { useLayoutEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { useConversationConfiguration } from "../../src/features/conversations/useConversationConfiguration.js";

const signal = new AbortController().signal;
const ui = { signal };
const original = {
  key: "chat",
  sessionId: "session",
  conversationId: "one",
  profile: "default",
  incarnation: "a",
};
const updated = { ...original, incarnation: "b" };
const probe = (window.configProbe = { frames: [], writes: 0, catalogs: [] });
const connection = {
  signal,
  nodeId: "fixture",
  person: { id: "tester" },
  services: {
    async request(command) {
      switch (command.op) {
        case "conversation-configuration.write":
          probe.writes++;
          return { receipt: { original: command.change, ref: updated, actorId: "tester", at: 7 } };
        case "resource.resolve":
          return { resolution: { status: "loaded", target: updated } };
        case "conversation-configuration.read": {
          const ref = command.target;
          const current = { model: "lab/" + ref.incarnation };
          return {
            view: { supportsRequests: true, configuration: { ref, current, canConfigure: true } },
          };
        }
        case "model-catalog.read":
          return new Promise((resolve) => {
            const item = {
              provider: "lab",
              id: command.query.query,
              thinkingLevels: ["off", "high"],
            };
            probe.catalogs.push(() => resolve({ page: { status: "ready", models: [item] } }));
          });
        default:
          throw Error(command.op);
      }
    },
  },
};

function Harness() {
  const [target, setTarget] = useState(original);
  const config = useConversationConfiguration(ui, connection, target, () =>
    setTarget({ ...updated }),
  );
  useLayoutEffect(() => {
    probe.frames.push([config.configuration?.current.model ?? null, config.model?.id ?? null]);
    probe.choose = () => config.configure({ model: "lab/b" });
    probe.external = () => setTarget({ ...updated, incarnation: "c" });
    probe.busy = config.busy;
    probe.error = config.error;
  });
  return null;
}
createRoot(document.getElementById("root")).render(<Harness />);
