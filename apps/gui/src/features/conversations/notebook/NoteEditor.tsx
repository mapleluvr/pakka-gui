import { ContentPreview } from "../TextContent.js";
import { UiIcon } from "@pakka/webui-sdk/icons";
import { useEffect, useState } from "react";
import type { ContentRef, ConversationNote } from "@pakka/protocol/webui";
import { FormErrorSummary, FormField } from "../../../ui/FormField.js";
import {
  ContentRefPreview,
  dirty,
  noteTitle,
  type NoteDraft,
  type NotebookBindings,
} from "./ContentRefPreview.js";

export interface NoteErrors {
  title?: string;
  body?: string;
}

export function validateNoteDraft(draft: Pick<NoteDraft, "title" | "body">): {
  errors: NoteErrors;
  summary?: string;
} {
  const errors: NoteErrors = {};
  const failing: string[] = [];
  if (draft.title.length > 240) {
    errors.title = "笔记标题不能超过 240 个字符。";
    failing.push("笔记标题");
  }
  if (!draft.body.trim()) {
    errors.body = "请填写笔记正文。";
    failing.push("笔记正文");
  } else if (draft.body.length > 32768) {
    errors.body = "笔记正文不能超过 32768 个字符。";
    failing.push("笔记正文");
  }
  if (failing.length > 0) {
    return {
      errors,
      summary: `无法保存笔记，请修正以下字段：${failing.join("、")}。`,
    };
  }
  return { errors };
}

export function NoteEditor({
  draft,
  reading,
  setReading,
  server,
  edit,
  change,
  back,
  pin,
  remove,
  save,
  locked,
  bindings,
  revision,
  open,
}: {
  draft: NoteDraft;
  reading: boolean;
  setReading: (reading: boolean) => void;
  server: ConversationNote | null | undefined;
  edit: boolean;
  change: (d: NoteDraft) => void;
  back: () => void;
  pin: () => void;
  remove: () => void;
  save: () => void;
  locked: boolean;
  bindings: NotebookBindings;
  revision: number;
  open: (r: ContentRef) => void;
}) {
  const [confirm, setConfirm] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<NoteErrors>({});
  const [submitSummary, setSubmitSummary] = useState<string | null>(null);
  useEffect(() => {
    setFieldErrors({});
    setSubmitSummary(null);
  }, [draft.id]);
  const conflict = !!draft.base && server !== undefined && draft.base.version !== server?.version;
  const handleSave = () => {
    const result = validateNoteDraft(draft);
    if (result.summary) {
      setFieldErrors(result.errors);
      setSubmitSummary(result.summary);
      if (reading && result.errors.body) setReading(false);
      return;
    }
    setFieldErrors({});
    setSubmitSummary(null);
    save();
  };
  return (
    <div className="note-editor">
      <nav>
        <button onClick={back}>
          <UiIcon name="chevron" className="note-back" />
          全部笔记
        </button>
        <button onClick={() => setReading(!reading)}>{reading ? "编辑正文" : "预览"}</button>
        {server && edit && (
          <button onClick={pin}>
            <UiIcon name="pin" />
            置顶
          </button>
        )}
      </nav>
      <div className="note-editor-content">
        <FormErrorSummary message={submitSummary} />
        <FormField
          label="笔记标题"
          hint="可选，最多 240 个字符。"
          error={fieldErrors.title}
          className="note-field"
        >
          {(control) => (
            <input
              {...control}
              className="note-title"
              placeholder="标题（可选）"
              maxLength={240}
              readOnly={!edit || locked}
              value={draft.title}
              onChange={(e) => {
                change({ ...draft, title: e.target.value });
                if (fieldErrors.title) {
                  setFieldErrors((prev) => ({ ...prev, title: undefined }));
                }
                if (submitSummary) setSubmitSummary(null);
              }}
            />
          )}
        </FormField>
        {reading ? (
          <ContentPreview text={draft.body} format="markdown" />
        ) : (
          <FormField
            label="笔记正文"
            required
            hint="必填，最多 32768 个字符。"
            error={fieldErrors.body}
            className="note-field"
          >
            {(control) => (
              <textarea
                {...control}
                className="note-body"
                placeholder="写下值得留下的想法…"
                maxLength={32768}
                value={draft.body}
                readOnly={!edit || locked}
                onChange={(e) => {
                  change({ ...draft, body: e.target.value });
                  if (fieldErrors.body) {
                    setFieldErrors((prev) => ({ ...prev, body: undefined }));
                  }
                  if (submitSummary) setSubmitSummary(null);
                }}
              />
            )}
          </FormField>
        )}
        {draft.sources.map((r, i) => (
          <aside className="note-source" key={i}>
            <small>来源 · 可见片段摘录</small>
            <ContentRefPreview source={r} bindings={bindings} open={open} revision={revision} />
          </aside>
        ))}
        {conflict && (
          <section role="status">
            <strong>笔记已变化，本机草稿仍保留</strong>
            <details>
              <summary>原版本 · {draft.base!.version}</summary>
              <b>{draft.base!.title}</b>
              <pre>{draft.base!.body}</pre>
            </details>
            <details open>
              <summary>服务器当前版本</summary>
              <b>{server?.title}</b>
              <pre>{server?.body ?? "原笔记已删除"}</pre>
            </details>
            {server && (
              <button onClick={() => change({ ...draft, base: server })}>以当前版本继续编辑</button>
            )}
          </section>
        )}
      </div>
      <footer>
        <small>
          {dirty(draft) ? "未保存" : "已保存"}
          <span>保存在当前对话</span>
        </small>
        {edit && (
          <>
            <button disabled={locked} onClick={() => (draft.base ? setConfirm(true) : remove())}>
              {draft.base ? "删除" : "丢弃草稿"}
            </button>
            <button
              className="note-primary"
              disabled={locked || conflict || !dirty(draft) || server === undefined}
              onClick={handleSave}
            >
              保存笔记
            </button>
          </>
        )}
      </footer>
      {confirm && (
        <section role="alert">
          <strong>删除「{noteTitle(draft)}」？</strong>
          <p>本对话中这条笔记的置顶入口也将一并移除。</p>
          <button onClick={() => setConfirm(false)}>保留</button>
          <button
            disabled={locked || conflict}
            onClick={() => {
              setConfirm(false);
              remove();
            }}
          >
            确认删除笔记
          </button>
        </section>
      )}
    </div>
  );
}
