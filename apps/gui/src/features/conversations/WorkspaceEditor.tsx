import { useEffect, useState } from "react";
import { Button } from "@astryxdesign/core/Button";
import { Selector } from "@astryxdesign/core/Selector";
import type { UiContext } from "@pakka/webui-sdk";
import type { PocketClientResult } from "@pakka/client/pocket";
import type { PocketNavigation, PocketPersonalNavigation } from "@pakka/protocol/pocket";
import type { PakkaConnection } from "../../integrations/pakka/connection.js";
import type { useWorkspaceChange } from "../../integrations/pakka/useWorkspaceChange.js";
import { workspaceFeedback } from "./workspace-feedback.js";
import { DirectoryField } from "../../ui/DirectoryField.js";
import { FormErrorSummary, FormField } from "../../ui/FormField.js";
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

export interface WorkspaceEditorErrors {
  name?: string;
  cwd?: string;
  sessionId?: string;
  profile?: string;
  move?: string;
}

export function validateWorkspaceEditor(
  editor: Editor,
  navigation: PocketPersonalNavigation | null,
): { errors: WorkspaceEditorErrors; summary?: string } {
  const errors: WorkspaceEditorErrors = {};
  const failing: string[] = [];
  if (editor.kind === "move") {
    if (!editor.row.resourceId || !navigation) {
      errors.move = "当前对话或个人目录尚未就绪，暂不能移动。";
      failing.push("个人文件夹");
    }
  } else if (
    editor.kind !== "folder-delete" &&
    !(editor.kind === "metadata" && editor.action === "archive")
  ) {
    const maxLength = editor.kind === "folder" ? 64 : 120;
    const trimmed = editor.name.trim();
    if (!trimmed) {
      errors.name = "请填写名称。";
      failing.push("名称");
    } else if (trimmed.length > maxLength) {
      errors.name = `名称不能超过 ${maxLength} 个字符。`;
      failing.push("名称");
    }
  }
  if (editor.kind === "session" && !editor.cwd.trim()) {
    errors.cwd = "请填写或选择工作目录。";
    failing.push("工作目录（Pakka 主机）");
  }
  if (editor.kind === "conversation") {
    if (!editor.sessionId) {
      errors.sessionId = "请选择所属 Session。";
      failing.push("所属 Session");
    }
    if (!editor.profile) {
      errors.profile = "请选择 Agent preset。";
      failing.push("Agent preset");
    }
  }
  if (failing.length > 0) {
    return {
      errors,
      summary: `无法提交，请修正以下字段：${failing.join("、")}。`,
    };
  }
  return { errors };
}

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
  const [fieldErrors, setFieldErrors] = useState<WorkspaceEditorErrors>({});
  const [submitSummary, setSubmitSummary] = useState<string | null>(null);
  const editorIdentity = editor
    ? editor.kind === "metadata"
      ? `${editor.kind}:${editor.action}`
      : editor.kind
    : null;
  useEffect(() => {
    setFieldErrors({});
    setSubmitSummary(null);
  }, [editorIdentity]);
  if (!editor) return null;
  const blocked = change.busy || !!change.pending;
  const defaults = sessions?.defaults;
  const nameMaxLength = editor.kind === "folder" ? 64 : 120;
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
          folder: editor.kind === "folder" && editor.id ? "重命名文件夹" : "新建文件夹",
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
  const clearFieldError = (field: keyof WorkspaceEditorErrors) => {
    if (fieldErrors[field]) {
      setFieldErrors((prev) => {
        const next = { ...prev };
        delete next[field];
        return next;
      });
    }
    if (submitSummary) setSubmitSummary(null);
  };
  return (
    <WorkspaceDialog
      title={title}
      close={() => setEditor(null)}
      footer={
        <>
          <Button label="取消" variant="ghost" onClick={() => setEditor(null)} />
          <Button
            label={change.busy ? "正在提交…" : submit}
            type="submit"
            form={`workspace-edit-${ui.instanceId}`}
            isDisabled={blocked}
          />
        </>
      }
    >
      <form
        id={`workspace-edit-${ui.instanceId}`}
        className="flow workspace-directory-form"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          const result = validateWorkspaceEditor(editor, navigation);
          if (result.summary) {
            setFieldErrors(result.errors);
            setSubmitSummary(result.summary);
            return;
          }
          setFieldErrors({});
          setSubmitSummary(null);
          void save();
        }}
      >
        <FormErrorSummary message={submitSummary} />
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
              onChange={(folderId) => {
                setEditor({ ...editor, folderId });
                clearFieldError("move");
              }}
              isDisabled={blocked}
              presentation="adaptive"
              controlClassName="touch-control"
            />
            {fieldErrors.move && <small className="error-text">{fieldErrors.move}</small>}
            <p className="muted">仅更新个人分类，所属 Session 和已打开页面的工作分组保持原样。</p>
          </>
        ) : editor.kind === "metadata" && editor.action === "archive" ? (
          <p>
            {editor.archived
              ? `归档“${editor.name}”后，可在“已归档”筛选中找回；原对话与历史保留。`
              : `“${editor.name}”将回到未归档列表。`}
          </p>
        ) : (
          <FormField
            label="名称"
            required
            hint={`必填，最多 ${nameMaxLength} 个字符。`}
            error={fieldErrors.name}
          >
            {(control) => (
              <input
                {...control}
                className="touch-control"
                value={editor.name}
                onChange={(event) => {
                  setEditor({ ...editor, name: event.target.value });
                  clearFieldError("name");
                }}
                disabled={blocked}
                autoComplete="off"
              />
            )}
          </FormField>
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
                    ((sessions?.sessions.filter((s) => s.name === row.name).length ?? 0) > 1
                      ? ` · ${row.id.slice(0, 8)}`
                      : ""),
                }))}
              onChange={(sessionId) => {
                setEditor({ ...editor, sessionId });
                clearFieldError("sessionId");
              }}
              isDisabled={blocked}
              presentation="adaptive"
              controlClassName="touch-control"
            />
            {fieldErrors.sessionId && <small className="error-text">{fieldErrors.sessionId}</small>}
            <details className="workspace-directory-advanced">
              <summary>工作目录与 Agent preset</summary>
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
                  options={[...(defaults?.presets ?? [defaults?.profile ?? "default"])]}
                  onChange={(profile) => {
                    setEditor({ ...editor, profile });
                    clearFieldError("profile");
                  }}
                  isDisabled={blocked}
                  presentation="adaptive"
                  controlClassName="touch-control"
                />
                {fieldErrors.profile && <small className="error-text">{fieldErrors.profile}</small>}
                <p className="muted">
                  模型与 Thinking 使用个人缺省或服务默认，创建后可在对话中修改。
                </p>
              </div>
            </details>
          </>
        )}
        {editor.kind === "session" && (
          <DirectoryField
            ui={ui}
            connection={bindings}
            value={editor.cwd}
            onChange={(cwd) => {
              setEditor({ ...editor, cwd });
              clearFieldError("cwd");
            }}
            disabled={blocked}
            required
            description="必填，请输入或选择 Pakka 主机上的工作目录。"
            error={fieldErrors.cwd}
          />
        )}
      </form>
    </WorkspaceDialog>
  );
}
