import { createRoot } from "react-dom/client";
import { Theme } from "@astryxdesign/core/theme";
import { neutralTheme } from "@astryxdesign/theme-neutral/built";
import { registryFor } from "../../src/features/materials/registry.js";
import { WorkspaceStore } from "@pakka/gui-fleet";
import { Composer } from "../../src/features/conversations/Composer.js";
import { deliverSharedDraft } from "../../src/features/fleet/drafts.js";
import "../../src/app/style.css";
import "../../src/features/conversations/conversation.css";
import "../../src/features/conversations/floating-composer.css";
import "../../src/features/conversations/conversation-panels.css";

const root = createRoot(document.getElementById("root"));
const workspaces = new WorkspaceStore();
window.fixtureFleet = { nodes: [], workspaces };
const target = {
  sessionId: "s",
  conversationId: "c",
  profile: "p",
  key: "k",
  incarnation: "one",
};
const key = { ...target, nodeId: "node", personId: "me" };
const slot = JSON.stringify(["pakka-input", "node", "me", "s", "c"]);
const locationRef = { instanceId: "conversation" };
const ui = {
  ...locationRef,
  signal: new AbortController().signal,
  getLocation: () => locationRef,
  subscribeLocation: () => () => {},
  notice: ({ message }) => probe.notices.push(message),
};
let generation = 0;
let session;
const receipt = ({ input, target }, status, actorId = "me") => ({
  id: "r-" + input.requestId,
  requestId: input.requestId,
  actorId,
  target,
  status,
});
const probe = (window.inputProbe = {
  writes: [],
  reads: [],
  checks: [],
  notices: [],
  pending: () => JSON.parse(sessionStorage.getItem(slot)),
  share: (text) => deliverSharedDraft(workspaces, key, text),
  revoke: () => session.abort(),
  legacy() {
    workspaces.set(key, { ...workspaces.get(key), draft: "A" });
    sessionStorage.setItem(
      slot,
      JSON.stringify({
        target,
        text: "A",
        requestId: "old",
        mode: "prompt",
      }),
    );
    mount();
  },
  mount,
});
function mount(conversationId = "c") {
  const ref = { ...target, conversationId };
  session = new AbortController();
  const connection = {
    nodeId: "node",
    fingerprint: probe.fingerprint,
    person: { id: "me", role: "driver" },
    identity: ++generation,
    signal: session.signal,
    serviceFeatures: [],
    workbench: {
      async request(command) {
        if (command.op === "receipt") {
          probe.checks.push(command);
          const sent = probe.writes[0];
          return {
            kind: "receipt",
            receipt: {
              ...receipt(sent, "unanswered"),
              id: probe.wrongReceipt ? "wrong-id" : command.id,
            },
          };
        }
        if (command.op !== "submit") throw Error(command.op);
        probe.writes.push(command);
        if (probe.direct) return { kind: "receipt", receipt: receipt(command, probe.direct) };
        throw new TypeError("Response lost");
      },
    },
    services: {
      async request(command) {
        if (command.op === "conversation-configuration.read")
          return { view: { configuration: { ref, current: {}, canConfigure: true }, presets: [] } };
        if (command.op !== "input.lookup") throw Error(command.op);
        probe.reads.push(command.original);
        return new Promise((resolve) => {
          probe.reply = (status, actor) =>
            resolve({ receipt: receipt(command.original, status, actor) });
        });
      },
    },
  };
  const editor = () => registryFor(connection).getSnapshot().editors[0];
  probe.attach = async (id) => {
    const { journal } = editor();
    const ticket = await journal.begin(await journal.capture(), id, "publish-" + id);
    await journal.accept(
      ticket,
      {
        id,
        source: { resource: "fixture", revision: id },
        actorId: "me",
        target: ref,
        mediaType: "text/plain",
        mode: "snapshot",
      },
      new TextEncoder().encode("public"),
      () => true,
    );
  };
  probe.remove = (id) => editor().journal.remove(id);
  root.render(
    <Theme theme={neutralTheme} mode="dark">
      <div className="workspace" data-generation={generation}>
        <div className="conversation-compose">
          <Composer
            ui={ui}
            connection={connection}
            target={ref}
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
}
mount();
