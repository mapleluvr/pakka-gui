import { createRoot } from "react-dom/client";
import { StrictMode } from "react";
import { ProviderAuthentication } from "../../src/features/settings/ProviderAuthentication.js";
import "../../src/app/style.css";
import "../../src/features/settings/provider-directory.css";

const signal = new AbortController().signal;
const callback = "http://127.0.0.1:1455/auth/callback";
const url =
  "https://auth.openai.com/api/accounts/authorize?state=example-state&redirect_uri=" +
  encodeURIComponent(callback);
const probe = (window.login = {
  calls: [],
  opens: [],
  copies: [],
  refreshed: 0,
  event: {
    type: "auth_url",
    url,
    instructions:
      "Complete sign-in in your browser. If the callback does not complete, paste the final redirect URL here.",
  },
  prompt: {
    type: "manual_code",
    id: "prompt",
    message: "Complete login in your browser, or paste the final redirect URL here:",
    placeholder: callback,
  },
});
Object.defineProperty(navigator, "clipboard", {
  value: {
    async writeText(value) {
      if (probe.denyCopy) throw Error("denied");
      probe.copies.push(value);
    },
  },
});
const c = {
  signal,
  origin: "https://node.invalid",
  serverId: "server",
  nodeId: "node",
  person: { id: "owner" },
  hostBridge: {
    async openProviderLink(...args) {
      probe.opens.push(args);
      if (probe.stale) throw "PROVIDER_LINK_STALE";
      if (probe.fail) throw Error("PROVIDER_BROWSER_UNAVAILABLE");
    },
  },
  async providerAccountFetch(_, init) {
    const { requestId, command } = JSON.parse(init.body);
    probe.calls.push(command);
    if (command.op === "auth.prepare")
      probe.flow = {
        id: crypto.randomUUID(),
        type: command.type,
        provider: command.provider,
        phase: "prepared",
        events: [],
      };
    const flow = probe.flow;
    if (command.op === "auth.start") {
      flow.events = [probe.event];
      flow.prompt = probe.prompt;
      flow.phase = "waiting";
    }
    if (command.op === "auth.cancel") flow.phase = probe.afterCancel ?? "cancelled";
    if (command.op === "auth.answer") flow.phase = "complete";
    const result = command.op === "auth.answer" ? { kind: "updated" } : { kind: "auth", flow };
    return Response.json({ version: 2, serverId: "server", requestId, result });
  },
};
const p = { name: "OpenAI", id: "openai", methods: [{ type: "oauth", name: "OAuth" }] };
const root = createRoot(document.getElementById("root"));
probe.render = (native = true, provider = "openai") => {
  root.render(
    <StrictMode>
      <div className="model-settings">
        <ProviderAuthentication
          key={provider + native}
          c={native ? c : { ...c, hostBridge: {} }}
          p={{ ...p, id: provider }}
          changed={() => {}}
          refresh={async () => {
            probe.refreshed++;
          }}
        />
      </div>
    </StrictMode>,
  );
};
probe.render();
