import { Button } from "@astryxdesign/core/Button";
import type { ModelCatalogItem } from "@pakka/protocol/webui";
import type { PersonalModelDefaults } from "../settings/usePersonalModelDefaults.js";
import { modelKey } from "./modelCatalog.js";

export function PickerDefaultAction({
  personal,
  confirm,
  onConfirm,
  onCancel,
}: {
  personal: PersonalModelDefaults;
  confirm: ModelCatalogItem | null;
  onConfirm(): void;
  onCancel(): void;
}) {
  const { defaults, error, pending, busy, message } = personal;
  // The hook reserves the original request before sending. Only a settled,
  // unresolved operation needs the user's attention.
  const update = message && !personal.saved && !pending && !error;
  if (busy || (!pending && !confirm && !error && !update)) return null;
  return (
    <section className="picker-notice" aria-label="我的新对话默认模型">
      {pending ? (
        <>
          <p role="status">
            {pending === "unreadable"
              ? "个人默认原请求不可读，请保留本地记录。"
              : message || `个人默认原请求 ${pending.requestId} 待核对。`}
          </p>
          {pending !== "unreadable" && (
            <Button label="核对原默认请求" onClick={() => void personal.lookup()} />
          )}
        </>
      ) : confirm && defaults ? (
        <>
          <p role="status">
            {modelKey(confirm)} 不支持个人 Thinking「{defaults.thinkingLevel}」。
            新对话将改用模型默认 Thinking。
          </p>
          <div className="actions">
            <Button label="确认改用模型默认并保存" onClick={onConfirm} />
            <Button label="保留原默认" variant="ghost" onClick={onCancel} />
          </div>
        </>
      ) : null}
      {update && <p role="status">{message}</p>}
      {error && (
        <p className="error-text" role="alert">
          {error}
        </p>
      )}
      {!defaults && !pending && (
        <Button label="重新读取个人默认" variant="ghost" onClick={() => void personal.read()} />
      )}
    </section>
  );
}
