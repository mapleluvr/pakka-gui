import type { ReactNode } from "react";
import { Dialog } from "@astryxdesign/core/Dialog";
import {
  Layout,
  LayoutContent,
  LayoutFooter,
  LayoutHeader,
} from "@astryxdesign/core/Layout";
import { IconButton } from "@astryxdesign/core/IconButton";
import { UiIcon } from "../../sdk/icons.js";

/** Shared framing for the directory's bounded, independently scrollable forms. */
export function WorkspaceDialog({
  title,
  close,
  children,
  footer,
}: {
  title: string;
  close(): void;
  children: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <Dialog
      isOpen
      onOpenChange={(open) => {
        if (!open) close();
      }}
      aria-label={title}
      purpose="form"
      width="min(600px, calc(100vw - 24px))"
      maxHeight="min(720px, calc(100dvh - 64px))"
      className="gui-modal workspace-directory-dialog"
      padding={0}
    >
      <Layout
        className="workspace-directory-dialog-layout"
        padding={4}
        header={
          <LayoutHeader>
            <header className="workspace-directory-dialog-heading">
              <h2>{title}</h2>
              <IconButton
                label="关闭窗口"
                icon={<UiIcon name="close" />}
                variant="ghost"
                className="workspace-directory-icon"
                onClick={close}
              />
            </header>
          </LayoutHeader>
        }
        content={
          <LayoutContent
            label={title}
            className="workspace-directory-dialog-body"
          >
            {children}
          </LayoutContent>
        }
        footer={
          footer && (
            <LayoutFooter>
              <div className="actions">{footer}</div>
            </LayoutFooter>
          )
        }
      />
    </Dialog>
  );
}
