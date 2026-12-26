import { useEffect, useRef, type ReactNode } from "react";
import { UiIcon } from "../../sdk/icons.js";

export function ModalShell({
  label,
  subtitle,
  compact = false,
  navigation,
  onClose,
  alert = false,
  children,
  footer,
}: {
  label: string;
  subtitle?: string;
  compact?: boolean;
  navigation?: ReactNode;
  onClose?: () => void;
  alert?: boolean;
  children: ReactNode;
  footer?: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (!dialog.open) dialog.showModal();
    return () => {
      if (dialog.open) dialog.close();
    };
  }, []);

  return (
    <dialog
      ref={ref}
      className="fleet-modal"
      data-compact={compact || undefined}
      role={alert ? "alertdialog" : undefined}
      aria-label={label}
      onCancel={(event) => {
        event.preventDefault();
        if (!alert) onClose?.();
      }}
      onClick={(event) => {
        if (alert || !onClose || event.target !== event.currentTarget) return;
        const rect = event.currentTarget.getBoundingClientRect();
        if (
          event.clientX < rect.left ||
          event.clientX > rect.right ||
          event.clientY < rect.top ||
          event.clientY > rect.bottom
        ) {
          onClose();
        }
      }}
    >
      <div className="fleet-modal-inner">
        <header className="fleet-modal-header">
          <div>
            <h2>{label}</h2>
            {subtitle && <p className="fleet-modal-sub">{subtitle}</p>}
          </div>
          {!alert && onClose && (
            <button
              type="button"
              className="fleet-icon-close"
              aria-label="关闭窗口"
              onClick={onClose}
            >
              <UiIcon name="close" width={18} height={18} />
            </button>
          )}
        </header>
        {navigation}
        <div className="fleet-modal-body">{children}</div>
        {footer && <footer className="fleet-modal-footer">{footer}</footer>}
      </div>
    </dialog>
  );
}
