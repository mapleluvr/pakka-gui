import { createRoot } from "react-dom/client";
import { StrictMode } from "react";
import { ProviderAuthentication } from "../../src/features/settings/ProviderAuthentication.js";
import "../../src/app/style.css";
import "../../src/features/settings/provider-directory.css";

// Only simulated handoffs. Keep even an unexpected anchor activation inside the fixture.
document.addEventListener(
  "click",
  (e) => {
    if (e.target.closest("a")) e.preventDefault();
  },
  true,
);
const lifetime = new AbortController();
const { signal } = lifetime;
const callback = "http://127.0.0.1:1455/auth/callback";
const url =
  "https://auth.openai.com/api/accounts/authorize?state=example-state&redirect_uri=" +
  encodeURIComponent(callback);
const probe = (window.login = {
  calls: [],
  abort: () => lifetime.abort(),
  hold(which) {
    this[which] = new Promise((resolve) => (this.resume = resolve));
  },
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
        phase: probe.preparePhase ?? "prepared",
        events: [],
      };
    const flow = probe.flow;
    if (command.op === "auth.prepare") {
      await probe.prepare;
      init.signal?.throwIfAborted();
    }
    if (command.op === "auth.state") {
      if (probe.failState) throw Error("fixture disconnected");
      const snapshot = structuredClone(flow);
      await probe.state;
      if (probe.wrong) snapshot.provider = "other";
      return Response.json({
        version: 2,
        serverId: "server",
        requestId,
        result: { kind: "auth", flow: snapshot },
      });
    }
    if (command.op === "auth.start") {
      flow.events = probe.choose ? [] : [probe.event];
      flow.prompt = probe.choose
        ? {
            type: "select",
            message: "选择登录方式",
            id: "mode",
            options: [
              { id: "browser", label: "浏览器" },
              { id: "device", label: "设备代码" },
            ],
          }
        : probe.prompt;
      flow.phase = "waiting";
    }
    if (command.op === "auth.cancel") {
      if (probe.cancelLost) throw Error("fixture cancelled without a receipt");
      flow.phase = probe.afterCancel ?? "cancelled";
    }
    if (command.op === "auth.answer") {
      if (probe.answerLost) throw Error("fixture response lost");
      if (probe.choose && command.promptId === "mode") {
        flow.events = [probe.event];
        flow.prompt = probe.prompt;
      } else if (probe.processing) {
        flow.prompt = undefined;
        flow.phase = "running";
      } else flow.phase = "complete";
    }
    const result = command.op === "auth.answer" ? { kind: "updated" } : { kind: "auth", flow };
    return Response.json({ version: 2, serverId: "server", requestId, result });
  },
};
const p = {
  builtin: true,
  configured: false,
  name: "OpenAI",
  id: "openai",
  methods: [{ type: "oauth", name: "OAuth" }],
};
const root = createRoot(document.getElementById("root"));
const web = { ...c, hostBridge: {} },
  legacy = { ...c, hostBridge: {} };
probe.unmount = () => root.render(null);
probe.render = (native = true, provider = "openai", locked = false, current = true) => {
  root.render(
    <StrictMode>
      <div className="model-settings">
        <ProviderAuthentication
          key={provider + native}
          c={native === "old" ? legacy : native ? c : web}
          current={current}
          locked={locked}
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
