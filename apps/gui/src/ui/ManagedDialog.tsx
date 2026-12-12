import { Dialog, type DialogProps } from "@astryxdesign/core/Dialog";
import { useFocusReturn, type FocusTarget } from "./useFocusReturn.js";

export interface ManagedDialogProps extends DialogProps {
  /**
   * Explicit focus-return target(s) tried before the captured `document.activeElement`.
   * Useful when the invoking control is hidden before the dialog opens (e.g. inside a collapsed `<details>`).
   */
  returnFocusTo?: FocusTarget | readonly FocusTarget[];
  /**
   * Fallback focus-return target(s) used if the invoking element is detached or hidden on close.
   */
  fallbackFocusTo?: FocusTarget | readonly FocusTarget[];
}

/**
 * Shared modal wrapper around `@astryxdesign/core/Dialog` that guarantees focus capture
 * on open and focus return on close or conditional unmount.
 */
export function ManagedDialog({
  isOpen,
  returnFocusTo,
  fallbackFocusTo,
  ...props
}: ManagedDialogProps) {
  useFocusReturn({
    open: isOpen,
    returnTo: returnFocusTo,
    fallback: fallbackFocusTo,
  });

  return <Dialog isOpen={isOpen} {...props} />;
}
