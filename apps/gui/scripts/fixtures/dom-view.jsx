import { createRoot } from "react-dom/client";
import { useSyncExternalStore } from "react";
import { defineDomView } from "@pakka/gui-sdk/dom";
import { createUiRegistry } from "../../src/host/registry.ts";
import { InstanceView } from "../../src/host/InstanceView.tsx";

const registry = createUiRegistry({
  resolve: async () => {
    throw Error("unused");
  },
});
const calls = {};
const live = new Map();
let accepted = 0,
  completed = 0;
let finish;
const Canvas = defineDomView((root, { ui, signal, bindings }) => {
  const target = bindings.target;
  const count = (calls[target] ??= { mount: 0, readEnd: 0, event: 0, release: 0 });
  count.mount++;
  const canvas = document.createElement("canvas");
  root.append(canvas);
  canvas.dataset.target = target;
  canvas.tabIndex = 0;
  canvas.getContext("2d").fillRect(1, 2, 3, 4);
  window.addEventListener("poke", () => count.event++, { signal });
  signal.addEventListener("abort", () => count.readEnd++, { once: true });
  live.set(ui.instanceId, target);
  if (target === "broken") throw Error("synchronous mount");
  if (target === "exit") ui.close();
  canvas.onclick = () => {
    accepted++;
    finish = () => completed++;
  };
  return () => {
    count.release++;
    live.delete(ui.instanceId);
    if (target === "throws") throw Error("release failed");
  };
});

function Host() {
  const state = useSyncExternalStore(registry.subscribe, registry.getSnapshot);
  return (
    <>
      <button id="home">工作区</button>
      {state.instances.map((view) => (
        <InstanceView key={view.id} view={view} registry={registry} active={true} />
      ))}
    </>
  );
}
createRoot(document.getElementById("root")).render(<Host />);

window.domTest = {
  open(target, generation = "1") {
    registry.publish({
      plugin: {
        api: 2,
        runtime: "react19-astryx0.7.15",
        id: target,
        version: "1",
        title: target,
        metadata: {
          description: "d",
          publisher: "p",
          source: "s",
          interaction: "i",
          capabilities: "c",
        },
        views: [{ id: "canvas", title: target, placement: "page", render: Canvas }],
        commands: [],
      },
      generation,
      bindings: { target },
    });
    return registry.open({ plugin: target, view: "canvas" });
  },
  close: registry.close,
  remove: registry.remove,
  poke: () => window.dispatchEvent(new Event("poke")),
  finish: () => finish(),
  state: () => ({
    calls,
    live: [...live.values()],
    accepted,
    completed,
    notices: registry.getSnapshot().notices.map((x) => x.message),
  }),
};
