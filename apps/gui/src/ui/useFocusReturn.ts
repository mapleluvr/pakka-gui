import { useCallback, useEffect, useLayoutEffect, useRef, type RefObject } from "react";

export type FocusTarget =
  | HTMLElement
  | null
  | undefined
  | RefObject<HTMLElement | null>
  | (() => HTMLElement | null | undefined);

export interface UseFocusReturnOptions {
  /** Whether the overlay or dialog is currently open. Defaults to `true` for mount/unmount lifecycles. */
  open?: boolean;
  /**
   * Explicit focus-return target(s) tried before the captured `document.activeElement`
   * (for example, a `<details>` `<summary>` or visible responsive trigger list).
   */
  returnTo?: FocusTarget | readonly FocusTarget[];
  /**
   * Fallback focus-return target(s) tried if the captured element is detached or hidden.
   */
  fallback?: FocusTarget | readonly FocusTarget[];
  /** Restore focus if the component unmounts while open. Defaults to `true`. */
  restoreOnUnmount?: boolean;
}

function resolveTarget(target: FocusTarget): HTMLElement | null {
  if (!target) return null;
  if (typeof target === "function") return target() ?? null;
  if ("current" in target) return target.current ?? null;
  return target;
}

function resolveTargets(
  targets: FocusTarget | readonly FocusTarget[] | undefined,
): (HTMLElement | null)[] {
  if (!targets) return [];
  return Array.isArray(targets)
    ? targets.map(resolveTarget)
    : [resolveTarget(targets as FocusTarget)];
}

/**
 * Returns true when `el` is connected, visible, enabled, and eligible to receive keyboard focus.
 */
export function isFocusableElement(el: Element | null | undefined): el is HTMLElement {
  if (!(el instanceof HTMLElement)) return false;
  if (!el.isConnected || el === document.body || el === document.documentElement) {
    return false;
  }
  if (el.getClientRects().length === 0) return false;
  if ("disabled" in el && Boolean((el as HTMLButtonElement).disabled)) {
    return false;
  }
  if (el.closest("[inert], [hidden]")) return false;
  const view = el.ownerDocument.defaultView;
  if (view && view.getComputedStyle(el).visibility === "hidden") return false;
  return true;
}

/**
 * Focuses the first visible, focusable candidate using `preventScroll: true`.
 */
export function focusFirstVisible(
  candidates: readonly (HTMLElement | null | undefined)[],
): boolean {
  for (const candidate of candidates) {
    if (!isFocusableElement(candidate)) continue;
    candidate.focus({ preventScroll: true });
    if (document.activeElement === candidate) return true;
  }
  return false;
}

/**
 * Captures `document.activeElement` on open and restores focus to a visible trigger
 * or explicit fallback target on close/unmount per WCAG 2.2 SC 2.4.3.
 */
export function useFocusReturn({
  open = true,
  returnTo,
  fallback,
  restoreOnUnmount = true,
}: UseFocusReturnOptions = {}) {
  const capturedRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);
  const restoredRef = useRef(false);
  const returnToRef = useRef(returnTo);
  const fallbackRef = useRef(fallback);
  returnToRef.current = returnTo;
  fallbackRef.current = fallback;

  const captureFocus = useCallback(() => {
    const active = document.activeElement;
    capturedRef.current =
      active instanceof HTMLElement &&
      active !== document.body &&
      active !== document.documentElement
        ? active
        : null;
    restoredRef.current = false;
  }, []);

  const restoreFocus = useCallback(() => {
    restoredRef.current = true;
    const candidates = [
      ...resolveTargets(returnToRef.current),
      capturedRef.current,
      ...resolveTargets(fallbackRef.current),
    ];
    if (focusFirstVisible(candidates)) {
      capturedRef.current = null;
      return;
    }
    // Retry on the next animation frame in case inert/visibility or native <dialog>
    // top-layer teardown completes after React's effect cleanup.
    requestAnimationFrame(() => {
      if (!isFocusableElement(document.activeElement)) {
        const retryCandidates = [
          ...resolveTargets(returnToRef.current),
          ...candidates,
          ...resolveTargets(fallbackRef.current),
        ];
        focusFirstVisible(retryCandidates);
      }
      capturedRef.current = null;
    });
  }, []);

  useLayoutEffect(() => {
    if (open && !wasOpenRef.current) {
      captureFocus();
    } else if (!open && wasOpenRef.current && !restoredRef.current) {
      restoreFocus();
    }
    wasOpenRef.current = open;
  }, [open, captureFocus, restoreFocus]);

  useEffect(() => {
    return () => {
      if (restoreOnUnmount && wasOpenRef.current && !restoredRef.current) {
        restoreFocus();
      }
    };
  }, [restoreOnUnmount, restoreFocus]);

  return { captureFocus, restoreFocus };
}
