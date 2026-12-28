import { useLayoutEffect, useRef } from "react";

/** A transient toolbar disclosure yields to the next task, including keyboard navigation. */
export function useToolbarPopover() {
  const node = useRef<HTMLDetailsElement>(null);
  // Install before the first paint: focus may move as soon as the toolbar mounts.
  useLayoutEffect(() => {
    function outside(event: Event) {
      const panel = node.current;
      if (panel?.open && !event.composedPath().includes(panel)) panel.open = false;
    }
    function escape(event: KeyboardEvent) {
      const panel = node.current;
      if (event.key !== "Escape" || event.defaultPrevented || !panel?.open) return;
      panel.open = false;
      panel.querySelector("summary")?.focus({ preventScroll: true });
    }
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside, true);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside, true);
      document.removeEventListener("keydown", escape);
    };
  }, []);
  return node;
}
