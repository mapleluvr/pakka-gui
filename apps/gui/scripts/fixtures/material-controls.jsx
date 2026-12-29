import { mountSelectionControls } from "@pakka/gui-sdk/handoff";
const listeners = new Set();
const requests = [];
let snapshot = { ready: false, picking: false, actions: [] };
const selection = {
  subscribe(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
  getSnapshot() {
    return snapshot;
  },
  open(id) {
    requests.push(id ?? "draft");
  },
  replace() {
    throw Error("controls must not own selection");
  },
};
window.slotExample = {
  requests,
  listeners,
  update(s) {
    snapshot = s;
    for (const fn of listeners) fn();
  },
  close: mountSelectionControls(document.getElementById("root"), selection),
};
