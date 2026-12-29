import { createRoot } from "react-dom/client";
import { Theme } from "@astryxdesign/core/theme";
import { neutralTheme } from "@astryxdesign/theme-neutral/built";
import { Attachments } from "../../src/features/materials/Attachments.js";
const target = {
  key: "guest",
  profile: "p",
  incarnation: "r",
  sessionId: "mine",
  conversationId: "22",
};
const data = new TextEncoder().encode("原文");
const sha256 = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", data)), (n) =>
  n.toString(16).padStart(2, "0"),
).join("");
const controller = new AbortController();
const a = new AbortController(),
  b = new AbortController();
const make = (id, mode) => ({
  id,
  handle: {
    id,
    actorId: "me",
    serverId: "boot",
    source: { extension: id, generation: "g1", revision: "r", resource: id },
    mediaType: "text/plain",
    note: "草稿",
    target,
    mode,
    byteLength: data.length,
    sha256,
    expiresAt: Date.now() + 60000,
  },
  ...(mode === "snapshot" ? { copy: btoa(String.fromCharCode(...data)) } : {}),
});
const current = {
  items: [make("copy", "snapshot"), make("a", "reference"), make("b", "reference")],
  history: [],
};
const journal = {
  getSnapshot: () => current,
  subscribe: () => () => {},
  lookup: (id) => ({ present: current.items.some((i) => i.id === id) }),
};
const calls = [];
let barred = false,
  hold = false,
  changed = false,
  failed = false,
  hidden = false;
const delayed = [];
const client = {
  async check(h) {
    calls.push("check:" + h.id);
    if (hold) await new Promise((ok, no) => delayed.push({ ok, no }));
    if (failed) throw Error("refused");
    return changed && h.id === "b" ? { ...h, source: { ...h.source, revision: "other" } } : h;
  },
  async read(h) {
    calls.push("read:" + h.id);
    return data.slice();
  },
};
const host = {
  actor: "me",
  server: "boot",
  client,
  origin: (s) => (s.extension === "a" ? a.signal : b.signal),
  verify: async () => {
    calls.push("target");
    if (barred) throw Error("no longer authorized");
  },
};
const editor = { target, host, signal: controller.signal, journal };
// Advance the oldest outstanding freshness deadline without waiting ten real seconds.
const deadlines = new Map(),
  later = window.setTimeout,
  cancel = window.clearTimeout;
window.setTimeout = (f, ms, ...args) => {
  if (ms !== 10000) return later(f, ms, ...args);
  const id = Symbol();
  deadlines.set(id, f);
  return id;
};
window.clearTimeout = (id) => {
  if (!deadlines.delete(id)) cancel(id);
};
const intervals = new Set(),
  start = window.setInterval,
  stop = window.clearInterval;
window.setInterval = (f, ms, ...rest) => {
  if (ms !== 10000) return start(f, ms, ...rest);
  intervals.add(f);
  return f;
};
window.clearInterval = (id) => {
  if (!intervals.delete(id)) stop(id);
};
Object.defineProperty(document, "hidden", {
  configurable: true,
  get() {
    return hidden;
  },
});
window.panel = {
  calls,
  clear() {
    calls.length = 0;
  },
  tick() {
    for (const f of intervals) f();
  },
  live: () => intervals.size,
  timer: () => deadlines.keys().next().value,
  rememberLimit() {
    this.limit = this.timer();
  },
  hitLimit() {
    const timeout = deadlines.get(this.limit);
    if (!timeout) return false;
    deadlines.delete(this.limit);
    timeout();
    return true;
  },
  focus() {
    window.dispatchEvent(new Event("focus"));
  },
  hide(value) {
    hidden = value;
    document.dispatchEvent(new Event("visibilitychange"));
  },
  expireA: () => a.abort(),
  hold(value) {
    hold = value;
  },
  count: () => delayed.length,
  finish(ok) {
    for (const x of delayed.splice(0))
      if (ok) x.ok();
      else x.no(Error("late refusal"));
  },
  deny(value) {
    barred = value;
  },
  change(value) {
    changed = value;
  },
  fail(value) {
    failed = value;
  },
  countVisible: () => document.querySelectorAll(".mat-item .mat-preview").length,
  seen: () =>
    Array.from(document.querySelectorAll(".mat-item"), (el) => !!el.querySelector(".mat-preview")),
  remember() {
    this.nodes = [...document.querySelectorAll(".mat-preview *")];
  },
  intact() {
    return this.nodes.length > 0 && this.nodes.every((n) => n.isConnected);
  },
  end() {
    controller.abort();
  },
};
createRoot(document.getElementById("root")).render(
  <Theme theme={neutralTheme} mode="light">
    <Attachments editor={editor} />
  </Theme>,
);
