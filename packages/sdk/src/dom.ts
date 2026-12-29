import { createElement, useLayoutEffect, useRef } from "react";
import type { UiViewProps } from "./contracts.js";

export interface DomViewProps<Bindings> extends UiViewProps<Bindings> {
  /** Ends on React unmount or instance disposal, whichever happens first. */
  readonly signal: AbortSignal;
}

export type DomViewMount<Bindings> = (
  root: HTMLDivElement,
  props: DomViewProps<Bindings>,
) => void | (() => void);

/**
 * Bundle this adapter with your UI, leaving React external. Each mount gets
 * an empty, disposable root. Register listeners and reads with signal and
 * return synchronous cleanup for subscriptions that do not accept a signal.
 * Closing the view does not revoke an operation accepted by the service.
 */
export function defineDomView<Bindings = undefined>(mount: DomViewMount<Bindings>) {
  return function DomView({ ui, bindings, input }: UiViewProps<Bindings>) {
    const container = useRef<HTMLDivElement>(null);
    useLayoutEffect(() => {
      const parent = container.current;
      if (!parent || ui.signal.aborted) return;
      const root = parent.ownerDocument.createElement("div");
      const lifetime = new AbortController();
      const signal = AbortSignal.any([ui.signal, lifetime.signal]);
      let cleanup: (() => void) | void;
      function release() {
        if (lifetime.signal.aborted) return;
        lifetime.abort();
        try {
          cleanup?.();
        } finally {
          root.remove();
        }
      }
      parent.append(root);
      const unregister = ui.onDispose(release);
      try {
        cleanup = mount(root, { ui, bindings, input, signal });
        // A mount can synchronously close its own instance before returning.
        if (lifetime.signal.aborted) cleanup?.();
      } catch (error) {
        unregister();
        release();
        throw error;
      }
      return () => {
        unregister();
        try {
          release();
        } catch {
          // React teardown must not take down siblings when an editor fails.
          if (!ui.signal.aborted)
            ui.notice({ tone: "warning", message: "界面已移除，部分清理未能确认。" });
        }
      };
    }, [ui, bindings, input]);
    return createElement("div", { ref: container });
  };
}
