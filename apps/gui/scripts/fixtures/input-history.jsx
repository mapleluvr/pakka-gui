import { useSyncExternalStore } from "react";
import { UiContextProvider } from "@pakka/webui-sdk/react";
import { createRoot } from "react-dom/client";
import { Theme } from "@astryxdesign/core/theme";
import { neutralTheme } from "@astryxdesign/theme-neutral/built";
import { WorkspaceStore } from "@pakka/gui-fleet";
import { PocketRemoteError } from "@pakka/client/pocket";
import { ShellStage } from "../../src/app/ShellTopBar.js";
import { FleetUiProvider } from "../../src/features/fleet/FleetUiContext.js";
import { ConversationView } from "../../src/features/conversations/ConversationView.js";
import { conversationResource } from "../../src/integrations/pakka/resources.js";
import "../../src/app/style.css";
import "../../src/app/workspace.css";
import "../../src/app/palettes.css";
import "../../src/host/surfaces.css";

// Keep the real Shell, reader, input history and Composer. Only the node is simulated.
const root = createRoot(document.getElementById("root"));
const target = {
  sessionId: "s",
  conversationId: "c",
  incarnation: "now",
  profile: "preview",
  key: "demo",
};
const node = { nodeId: "test", alias: "本地演示", status: "connected" };
window.fixtureFleet = {
  nodes: [node],
  activeNodeId: node.nodeId,
  workspaces: new WorkspaceStore(),
  totalUnread: 0,
};
const controller = new AbortController();
const ui = {
  resource: conversationResource(target),
  signal: controller.signal,
  instanceId: "reading",
  getLocation: () => ({ instanceId: "reading" }),
  subscribeLocation: () => () => {},
};
const reading = {
  id: ui.instanceId,
  plugin: "conversations",
  view: "history",
  title: "核对周报",
  placement: "page",
  ui,
};
const items = ["done", "unanswered"].map((status, i) => ({
  receipt: {
    status,
    id: "receipt-" + i,
    requestId: "request-" + i,
    entryId: "user-" + i,
    actorId: "me",
    target: { ...target, incarnation: "then-" + i },
  },
  mode: "prompt",
  preview: "整理本周工作，保留原始数据。",
  truncated: false,
}));
const entries = [
  { id: "user-1", messages: [{ role: "user", content: items[1].preview }] },
  {
    id: "task-1",
    messages: [
      {
        role: "assistant",
        content: [
          { type: "toolCall", id: "read-source", name: "read", arguments: { path: "notes.md" } },
        ],
      },
    ],
  },
  {
    id: "result-1",
    messages: [
      {
        role: "toolResult",
        toolCallId: "read-source",
        toolName: "read",
        content: "周一至周五的统计已记录。",
        contentReference: {
          id: "result-ref",
          source: "entry",
          entryId: "result-1",
          callId: "read-source",
          encoding: "text",
          previewComplete: true,
          byteLength: 33,
        },
      },
    ],
  },
  { id: "user-0", messages: [{ role: "user", content: items[0].preview }] },
  { id: "answer", messages: [{ role: "assistant", content: "第二次整理已完成，周报共五条。" }] },
].map((row) => ({ ...row, conversationId: "c" }));

function result(command, status) {
  const { target, receiptId, cursor } = command;
  const done = receiptId === "receipt-0" || probe.phase?.status === "done";
  const unresolved = !done && status !== "local";
  const workId = "work-" + receiptId,
    revision = "revision-1",
    count = done ? 1 : 12;
  const attempts = Array.from({ length: count }, (_, i) => {
    const stopped = i === count - 1 && !done;
    return {
      position: i + 1,
      attemptId: "attempt-" + (i + 1),
      retryOf: null,
      status: stopped ? (unresolved ? "unknown" : "local-refusal") : "response",
      reason: stopped ? (unresolved ? "transport" : "budget") : null,
      inputTokens: stopped ? null : 714 + i,
      outputTokens: stopped ? null : 52,
      providerInputTokens: null,
    };
  });
  const toolGroups = Array.from({ length: count - 1 }, (_, i) => ({
    position: i + 1,
    entryId: "task-" + (i + 1),
    resultCount: 1,
    complete: true,
  }));
  const inspection = ["unlinked", "unavailable", "stale"].includes(status)
    ? { status }
    : {
        status: "found",
        workId,
        revision,
        entryId: receiptId === "receipt-0" ? "user-0" : (probe.phase?.entryId ?? "user-1"),
        unresolved,
        eligibility: probe.limit
          ? { status: "denied", reason: probe.limit }
          : status === "local"
            ? { status: "continue", reason: "local-refusal" }
            : { status: "denied", reason: done ? "settled" : "unresolved" },
        attemptCount: attempts.length,
        groupCount: toolGroups.length,
        attempts,
        toolGroups,
      };
  return { kind: "primary-work", target, actorId: "me", receiptId, cursor, inspection };
}

const probe = (window.workProbe = {
  entries,
  items,
  parts(kind = "full") {
    const m = entries[2].messages[0];
    entries[1].messages[0].content[0].name = m.toolName = "codemode";
    m.isError = true;
    const parts = [
      "Script failed\nWall time 1.2 seconds\nOutput:\n",
      "中间输出",
      "Script error:\n检查未通过",
    ];
    m.content = parts.slice(0, kind === "title" ? 1 : 3).map((text, i) => ({
      type: "text",
      text,
      contentReference:
        kind === "gap" && i === 1
          ? undefined
          : {
              ...m.contentReference,
              id: "part-" + i,
              path: "content/" + i,
              revision: "v1",
              byteLength: new TextEncoder().encode(text).length,
            },
    }));
    delete m.contentReference;
  },
  calls: [],
  mode: "found",
  deferred: [],
  mount,
  abort: () => controller.abort(),
});
const connection = {
  identity: "demo",
  origin: location.origin,
  signal: controller.signal,
  nodeId: "test",
  serverId: "local",
  person: { id: "me", role: "viewer" },
  peopleSettings: { mode: "personal" },
  subscribePeopleSettings: () => () => {},
  hostBridge: {
    stream: (_id, _path, _feed, signal) =>
      new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true })),
  },
  workbench: {
    async request(c) {
      probe.calls.push(c);
      if (c.op === "hello") return { kind: "hello" };
      if (c.op === "list")
        return { kind: "list", navigation: [{ ref: target, name: reading.title }] };
      throw Error("unexpected workbench command");
    },
  },
  services: {
    async request(c) {
      probe.calls.push(c);
      switch (c.op) {
        case "resource.resolve":
          return { resolution: { status: "loaded", target } };
        case "resource.history":
          return {
            history: {
              status: "loaded",
              snapshot: {
                ref: target,
                entries,
                entriesTruncated: false,
                live: { busy: false, tools: [] },
              },
            },
          };
        case "resource.content": {
          const parts = entries[2].messages[0].content;
          const part =
            Array.isArray(parts) && parts.find((p) => p.contentReference?.id === c.content.id);
          if (!part || c.range.offset !== 0) throw Error("missing result part");
          const bytes = new TextEncoder().encode(part.text);
          const nextOffset = Math.min(bytes.length, c.range.length);
          return {
            kind: "resource-content",
            reference: c.reference,
            chunk: {
              reference: c.content,
              offset: 0,
              nextOffset,
              complete: nextOffset === bytes.length,
              text: new TextDecoder().decode(bytes.slice(0, nextOffset)),
            },
          };
        }
        case "input.history":
          return {
            page: {
              items: probe.phase
                ? items.map((item, i) =>
                    i === 1
                      ? {
                          ...item,
                          receipt: { ...item.receipt, entryId: undefined, ...probe.phase },
                        }
                      : item,
                  )
                : items,
            },
          };
        case "conversation-configuration.read":
          return {
            view: { configuration: { ref: target, current: {}, canConfigure: false }, presets: [] },
          };
        case "generation-retry.read":
          return probe.generation(c);
        case "primary-work.read": {
          if (probe.mode === "stale" && c.cursor) return result(c, "stale");
          if (probe.mode === "hold") {
            const snapshot = result(c, "found");
            return new Promise((resolve) => probe.deferred.push(() => resolve(snapshot)));
          }
          if (probe.mode === "denied")
            throw new PocketRemoteError("FORBIDDEN", "denied", "fixture");
          if (probe.mode === "offline") throw new TypeError("offline");
          const page = result(c, probe.mode === "stale" ? "found" : probe.mode);
          if (probe.mode === "stale" && !c.workId) {
            const p = page.inspection;
            p.attemptCount = 17;
            p.attempts = Array.from({ length: 16 }, (_, i) => ({
              ...p.attempts.at(-1),
              position: i + 2,
              attemptId: "late-" + i,
            }));
            p.nextCursor = {
              workId: p.workId,
              revision: p.revision,
              beforeAttempt: 1,
              beforeGroup: 0,
            };
          }
          if (probe.mode === "mismatch") page.receiptId = "foreign";
          return page;
        }
        default:
          throw Error("unexpected service read: " + c.op);
      }
    },
  },
};

const query = matchMedia("(max-width: 760px)");
function Reader({ bindings }) {
  const mobile = useSyncExternalStore(watch, () => query.matches);
  return (
    <FleetUiProvider>
      <div className="workspace" data-sidebar-collapsed="true">
        <ShellStage
          active={reading}
          lastResource={reading}
          collapsed
          mobile={mobile}
          toggle={() => {}}
          select={() => {}}
        >
          <main className="main">
            <div className="page">
              <UiContextProvider value={ui}>
                <ConversationView ui={ui} bindings={bindings} />
              </UiContextProvider>
            </div>
          </main>
        </ShellStage>
      </div>
    </FleetUiProvider>
  );
}
function watch(notify) {
  query.addEventListener("change", notify);
  return () => query.removeEventListener("change", notify);
}
function mount({ supported = true, theme = "light" } = {}) {
  root.render(
    <Theme theme={neutralTheme} mode={theme}>
      <Reader
        bindings={{
          ...connection,
          serviceFeatures: [
            ...(supported ? ["primary-work.read"] : []),
            ...(probe.generation ? ["generation-retry.read"] : []),
          ],
        }}
      />
    </Theme>,
  );
}
mount();
