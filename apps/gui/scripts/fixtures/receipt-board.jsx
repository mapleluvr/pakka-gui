// Trusted receiver harness: no Composer, no React store or extension, no submit transport.
// The fixture supplies a fixed material service. Use production edit, authorization,
// reservation, local commit and lookup operations in a second independently mounted view.
import { WorkspaceStore } from "@pakka/gui-fleet";
import { createReceiptReview } from "@pakka/gui-sdk/receiver";
import { draftBuffer } from "../../src/features/fleet/drafts.js";
import { createJournal } from "../../src/features/materials/journal.js";
import {
  previewExchange,
  confirmExchange,
  checkExchange,
} from "../../src/features/materials/exchange.js";

const target = {
  sessionId: "test-session",
  conversationId: "board",
  incarnation: "one",
  profile: "default",
  key: "actor",
};
const identity = { node: "local", actor: "me", target };
const crop = document.createElement("canvas");
crop.width = 280;
crop.height = 84;
const tile = crop.getContext("2d");
tile.fillStyle = "#f0e5ce";
tile.fillRect(0, 0, 280, 84);
tile.fillStyle = "#513c2c";
tile.fillRect(58, 31, 84, 22);
const blob = await new Promise((done) => crop.toBlob(done));
const bytes = new Uint8Array(await blob.arrayBuffer());
const sha256 = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), (b) =>
  b.toString(16).padStart(2, "0"),
).join("");
const selection = {
  resource: "margin",
  revision: "r1",
  region: { x: 20, y: 40, width: 280, height: 84 },
  mediaType: "image/png",
  note: "保留留白",
  bytes,
};
const counts = { publishes: 0, checks: 0, reads: 0 };
const host = {
  actor: "me",
  server: "fixture",
  verify: async () => {},
  client: {
    head: async () => "expected",
    publish: async ({ target, mode, source, mediaType, note }) => {
      counts.publishes++;
      return {
        id: "resource-copy",
        actorId: "me",
        serverId: "fixture",
        target,
        source,
        mediaType,
        note,
        mode,
        expiresAt: Date.now() + 60000,
        byteLength: bytes.length,
        sha256,
      };
    },
    read: async () => {
      counts.reads++;
      return bytes.slice();
    },
    check: async (handle) => handle,
  },
};
const mount = async (reopened = false) => {
  const controller = new AbortController(),
    { signal } = controller;
  const store = new WorkspaceStore();
  const buffer = draftBuffer(store, { ...target, nodeId: "local", personId: "me" });
  if (!reopened) buffer.save("keep my draft");
  const journal = createJournal({
    identity,
    storage: localStorage,
    locks: navigator.locks,
    buffer,
    live: () => !signal.aborted,
  });
  signal.addEventListener("abort", () => journal.dispose(), { once: true });
  const port = { host, target, journal, signal };
  const root = document.getElementById("root");
  const board = document.createElement("canvas");
  board.width = 560;
  board.height = 290;
  board.setAttribute("aria-label", "接收板");
  const actions = document.createElement("div");
  actions.style.display = "flex";
  actions.style.gap = "8px";
  root.replaceChildren(board, actions);
  const pen = board.getContext("2d");
  let status = "starting";
  const current = () => journal.getSnapshot().history[0]?.id;
  window.board = {
    status: () => status,
    id: current,
    items: () => journal.getSnapshot().items.length,
    text: buffer.text,
    counts: () => ({ ...counts }),
  };
  function paint(state) {
    status = state;
    pen.fillStyle = "#14322f";
    pen.fillRect(0, 0, 560, 290);
    pen.font = "bold 24px sans-serif";
    pen.fillStyle = "#ebf4ec";
    pen.fillText("接收板   /   局部留白", 28, 50);
    pen.font = "16px sans-serif";
    pen.fillStyle = "#b8d5cb";
    const info = {
      ready: "本机试验对象 · 设计局部 280 × 84 · 副本",
      accepted: "已接收 · 尚未发送",
      empty: "已移除",
      reopened: "已重新挂载 · 待核对",
      removed: "收过，当前已移除",
    };
    pen.fillText(info[state] ?? state, 28, 92);
    if (state === "ready" || state === "accepted") pen.drawImage(crop, 28, 122);
    else {
      pen.setLineDash([5, 4]);
      pen.strokeStyle = "#97bdb3";
      pen.strokeRect(28, 122, 280, 84);
    }
    pen.font = "15px monospace";
    pen.fillText(current() ?? "尚未写入", 28, 253);
  }
  function action(id, label, click) {
    const control = document.createElement("button");
    control.textContent = label;
    control.dataset.step = id;
    control.style.cssText =
      "padding:8px 16px;min-height:44px;font-size:16px;border:1px solid #91a7a0;border-radius:10px";
    actions.replaceChildren(control);
    control.addEventListener("click", click, { once: true, signal });
  }
  if (reopened) {
    paint("reopened");
    action("inspect", "查原交接", async () => {
      counts.checks++;
      const receipt = await checkExchange(port, current());
      if (receipt.state === "accepted" && !receipt.present) paint("removed");
    });
    return;
  }
  const preview = await previewExchange(port, {
    selection,
    current: () => !signal.aborted,
    extension: "fixture",
    generation: "one",
  });
  const review = createReceiptReview({ signal, submit: (mode) => confirmExchange(preview, mode) });
  paint("ready");
  action("receive", "确认加入副本", async () => {
    await review.confirm();
    if (review.getSnapshot().phase !== "accepted") throw Error("not accepted");
    paint("accepted");
    action("remove", "移除", async () => {
      await journal.remove(current());
      paint("empty");
      action("reopen", "重新打开", () => {
        controller.abort();
        void mount(true);
      });
    });
  });
};
await mount();
