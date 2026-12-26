import { Button } from "@astryxdesign/core/Button";
import { TextInput } from "@astryxdesign/core/TextInput";
import { Collapsible } from "@astryxdesign/core/Collapsible";
import { Selector } from "@astryxdesign/core/Selector";
import type { UiContext } from "@pakka/webui-sdk";
import type { PocketClientResult } from "@pakka/client/pocket";
import type {
  PocketNavigation,
  PocketPersonalNavigation,
} from "@pakka/protocol/pocket";
import type { PakkaConnection } from "../../integrations/pakka/connection.js";
import type { useWorkspaceChange } from "../../integrations/pakka/useWorkspaceChange.js";
import { workspaceFeedback } from "./workspace-feedback.js";
import { DirectoryField } from "../../ui/DirectoryField.js";
import { WorkspaceDialog } from "./WorkspaceDialog.js";
export type Editor =
  | { kind: "session"; name: string; cwd: string }
  | {
      kind: "conversation";
      name: string;
      sessionId: string;
      profile: string;
      cwd: string;
    }
  | {
      kind: "metadata";
      row: PocketNavigation;
      name: string;
      archived: boolean;
      action: "rename" | "archive";
    }
  | { kind: "move"; row: PocketNavigation; folderId: string }
  | { kind: "folder"; id?: string; name: string }
  | { kind: "folder-delete"; id: string; name: string };

export function WorkspaceEditor({
  ui,
  bindings,
  editor,
  setEditor,
  sessions,
  navigation,
  change,
  error,
  save,
}: {
  ui: UiContext;
  bindings: PakkaConnection;
  editor: Editor | null;
  setEditor(value: Editor | null): void;
  sessions: Extract<PocketClientResult, { kind: "sessions" }> | null;
  navigation: PocketPersonalNavigation | null;
  change: ReturnType<typeof useWorkspaceChange>;
  error: string | null;
  save(): Promise<void>;
}) {
  if (!editor) return null;
  const blocked = change.busy || !!change.pending;
  const defaults = sessions?.defaults;
  const valid =
    (editor.kind === "move"
      ? !!editor.row.resourceId && !!navigation
      : editor.kind === "folder-delete" ||
        (!!editor.name.trim() &&
          editor.name.trim().length <=
            (editor.kind === "folder" ? 64 : 120))) &&
    (editor.kind !== "session" || !!editor.cwd.trim()) &&
    (editor.kind !== "conversation" ||
      (!!editor.sessionId && !!editor.profile));
  const title =
    editor.kind === "metadata"
      ? editor.action === "rename"
        ? "重命名对话"
        : editor.archived
          ? "归档对话"
          : "取消归档"
      : {
          session: "新建 Session",
          conversation: "新建对话",
          move: "移动到文件夹",
          folder:
            editor.kind === "folder" && editor.id
              ? "重命名文件夹"
              : "新建文件夹",
          "folder-delete": "删除文件夹",
        }[editor.kind];
  const submit =
    editor.kind === "conversation"
      ? "创建并打开"
      : editor.kind === "session"
        ? "创建 Session"
        : editor.kind === "move"
          ? "确认移动"
          : editor.kind === "folder-delete"
            ? "删除文件夹"
            : editor.kind === "metadata" && editor.action === "archive"
              ? title
              : "保存";
  return (
    <WorkspaceDialog
      title={title}
      close={() => setEditor(null)}
      footer={
        <>
          <Button
            label="取消"
            variant="ghost"
            onClick={() => setEditor(null)}
          />
          <Button
            label={change.busy ? "正在提交…" : submit}
            type="submit"
            form={`workspace-edit-${ui.instanceId}`}
            isDisabled={blocked || !valid}
          />
        </>
      }
    >
      <form
        id={`workspace-edit-${ui.instanceId}`}
        className="flow workspace-directory-form"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        {(change.error ?? error) && (
          <p role="alert" className="error-text">
            {change.error ?? error}
          </p>
        )}
        {!change.busy && change.pending && (
          <p role="status">
            {change.pending === "unreadable"
              ? "本地保存记录不可读，请保留记录，不要重复保存。"
              : `还不能确认是否${workspaceFeedback(change.pending).confirmed}。关闭窗口后，可在目录${workspaceFeedback(change.pending).lookup}。`}
          </p>
        )}
        {editor.kind === "folder-delete" ? (
          <p>删除“{editor.name}”后，其中的对话回到未分类；原对话与历史保留。</p>
        ) : editor.kind === "move" ? (
          <>
            <p>{editor.row.name}</p>
            <Selector
              label="个人文件夹"
              value={editor.folderId}
              options={[
                { value: "", label: "未分类" },
                ...(navigation?.folders ?? []).map((row) => ({
                  value: row.id,
                  label: row.name,
                })),
              ]}
              onChange={(folderId) => setEditor({ ...editor, folderId })}
              isDisabled={blocked}
              presentation="adaptive"
              controlClassName="touch-control"
            />
            <p className="muted">
              仅更新个人分类，所属 Session 和已打开页面的工作分组保持原样。
            </p>
          </>
        ) : editor.kind === "metadata" && editor.action === "archive" ? (
          <p>
            {editor.archived
              ? `归档“${editor.name}”后，可在“已归档”筛选中找回；原对话与历史保留。`
              : `“${editor.name}”将回到未归档列表。`}
          </p>
        ) : (
          <TextInput
            label="名称"
            value={editor.name}
            onChange={(name) => setEditor({ ...editor, name })}
            isDisabled={blocked}
            autoComplete="off"
            controlClassName="touch-control"
          />
        )}
        {editor.kind === "conversation" && (
          <>
            <Selector
              label="所属 Session"
              value={editor.sessionId}
              options={(sessions?.sessions ?? [])
                .filter((row) => row.status === "ready")
                .map((row) => ({
                  value: row.id,
                  label:
                    row.name +
                    ((sessions?.sessions.filter((s) => s.name === row.name)
                      .length ?? 0) > 1
                      ? ` · ${row.id.slice(0, 8)}`
                      : ""),
                }))}
              onChange={(sessionId) => setEditor({ ...editor, sessionId })}
              isDisabled={blocked}
              presentation="adaptive"
              controlClassName="touch-control"
            />
            <Collapsible
              className="workspace-directory-advanced"
              trigger="工作目录与 Agent preset"
              defaultIsOpen={false}
            >
              <div className="flow">
                <DirectoryField
                  ui={ui}
                  connection={bindings}
                  value={editor.cwd}
                  onChange={(cwd) => setEditor({ ...editor, cwd })}
                  disabled={blocked}
                />
                <p className="muted">目录留空时继承所选 Session。</p>
                <Selector
                  label="Agent preset"
                  value={editor.profile}
                  options={[
                    ...(defaults?.presets ?? [defaults?.profile ?? "default"]),
                  ]}
                  onChange={(profile) => setEditor({ ...editor, profile })}
                  isDisabled={blocked}
                  presentation="adaptive"
                  controlClassName="touch-control"
                />
                <p className="muted">
                  模型与 Thinking 使用个人缺省或服务默认，创建后可在对话中修改。
                </p>
              </div>
            </Collapsible>
          </>
        )}
        {editor.kind === "session" && (
          <DirectoryField
            ui={ui}
            connection={bindings}
            value={editor.cwd}
            onChange={(cwd) => setEditor({ ...editor, cwd })}
            disabled={blocked}
          />
        )}
      </form>
    </WorkspaceDialog>
  );
}
