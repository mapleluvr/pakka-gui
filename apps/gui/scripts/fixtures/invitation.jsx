import { createRoot } from "react-dom/client";
import { Theme } from "@astryxdesign/core/theme";
import { neutralTheme } from "@astryxdesign/theme-neutral/built";
import { InvitationForm } from "../../src/features/identity/InvitationForm.js";
import "../../src/app/style.css";
import "../../src/app/palettes.css";

const person = { id: "reader", role: "admin", resources: "*", active: true };
const signal = new AbortController().signal;
const calls = (window.inviteCalls = []);
const connection = {
  nodeId: "isolated",
  signal,
  person,
  workbench: {
    async request(input) {
      calls.push(input);
      throw Error("Response lost");
    },
  },
  services: {
    async request(input) {
      calls.push(input);
      return { invite: { id: "found", expiresAt: Date.now() + input.original.ttlMs } };
    },
  },
};
createRoot(document.getElementById("root")).render(
  <Theme theme={neutralTheme} mode="light">
    <InvitationForm
      personal
      ui={{ signal }}
      connection={connection}
      people={[person]}
      resources={[]}
      refresh={() => {}}
    />
  </Theme>,
);
