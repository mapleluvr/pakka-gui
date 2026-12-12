import { useEffect, useRef, type ReactNode } from "react";
import { UiIcon, type UiIconName } from "../../sdk/icons.js";
import {
  useFocusReturn,
  type FocusTarget,
} from "../../ui/useFocusReturn.js";

const icons = {
  library: "folder",
  opened: "panels",
  bench: "grid",
  settings: "settings",
  chat: "chat",
  file: "file",
  more: "more",
  trash: "trash",
  down: "chevronDown",
  search: "search",
  close: "close",
  menu: "menu",
  refresh: "refresh",
} satisfies Record<string, UiIconName>;

export function Glyph({ name }: { name: keyof typeof icons }) {
  return <UiIcon name={icons[name]} />;
}
export function RailDialog({
  label,
  close,
  children,
  drawer = false,
  returnFocusTo,
}: {
  label: string;
  close(): void;
  children: ReactNode;
  drawer?: boolean;
  returnFocusTo?: FocusTarget | readonly FocusTarget[];
}) {
  const node = useRef<HTMLDialogElement>(null);
  const { restoreFocus } = useFocusReturn({
    open: true,
    returnTo: returnFocusTo,
  });
  useEffect(() => {
    const el = node.current!;
    el.showModal();
    return () => {
      el.close();
      restoreFocus();
    };
  }, [restoreFocus]);
  return (
    <dialog
      ref={node}
      className={drawer ? "rail-drawer" : "rail-dialog"}
      aria-label={label}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          const b = e.currentTarget.getBoundingClientRect();
          if (
            e.clientX < b.left ||
            e.clientX > b.right ||
            e.clientY < b.top ||
            e.clientY > b.bottom
          )
            close();
        }
      }}
    >
      {!drawer && (
        <header>
          <h2>{label}</h2>
          <button aria-label="关闭窗口" onClick={close}>
            <Glyph name="close" />
          </button>
        </header>
      )}
      {children}
    </dialog>
  );
}
