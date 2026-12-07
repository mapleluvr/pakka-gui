import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { useProfileMutation } from "../../src/features/profiles/profileState.ts";
import { useConversationInput } from "../../src/features/conversations/useConversationInput.ts";
const ctl = new AbortController();
const locations = new EventTarget();
let location = { instanceId: "test-view" };
const ui = {
  instanceId: "test-view",
  signal: ctl.signal,
  notice: () => {},
  getLocation: () => location,
  subscribeLocation: (listener) => {
    locations.addEventListener("change", listener);
    return () => locations.removeEventListener("change", listener);
  },
};
function focus(active) {
  location = active ? { instanceId: ui.instanceId } : null;
  locations.dispatchEvent(new Event("change"));
}
const ref = {
  sessionId: "session-a",
  conversationId: "conversation-a",
  key: "key",
  incarnation: "boot-a",
  profile: "profile-a",
};
let lookupAvailable = true,
  writeCount = 0,
  lookupCount = 0,
  confirmed = 0;
const receipt = (original) => ({
  id: "receipt-a",
  actorId: "person-a",
  requestId: original.input.requestId,
  target: original.target,
  status: "placed",
});
const connection = {
  nodeId: "node-a",
  person: { id: "person-a" },
  signal: ctl.signal,
  workbench: {
    request: async () => {
      writeCount++;
      throw new TypeError("Lost response");
    },
  },
  services: {
    request: async (command) => {
      lookupCount++;
      return { receipt: lookupAvailable ? receipt(command.original) : null };
    },
  },
};
function App() {
  const [recovery, setRecovery] = useState("");
  const mutation = useProfileMutation(
    "profile-slot",
    ui,
    connection,
    (v) => v,
    async () => {
      writeCount++;
      throw new TypeError("Lost response");
    },
    async () => {
      lookupCount++;
      return lookupAvailable;
    },
    () => {
      confirmed++;
      setRecovery("saved");
    },
  );
  const input = useConversationInput(ui, connection, ref, () => {
    confirmed++;
  });
  window.recoveryProbe = {
    mutation,
    input,
    ref,
    stats: () => ({ writeCount, lookupCount, confirmed }),
    allow: () => {
      lookupAvailable = true;
    },
    deny: () => {
      lookupAvailable = false;
    },
    focus,
    abort: () => ctl.abort(),
    close: () => root.unmount(),
  };
  return (
    <main data-ready="true">
      {recovery}
      <span>{input.pending ? "pending" : "clear"}</span>
    </main>
  );
}
const root = createRoot(document.getElementById("root"));
root.render(<App />);
