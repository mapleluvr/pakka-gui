import { useRef } from "react";
import { Button } from "@astryxdesign/core/Button";
import { TextInput } from "@astryxdesign/core/TextInput";
import {
  isModelCredentialValue,
  isModelHeaderName,
  type ModelCredentialChange,
  type ModelCredentialStatus,
} from "@pakka/protocol/webui";
import { fieldId } from "./modelConnectionsRedesign.js";

// Kept only by the active connection editor. Never passed into the public field
// tree, reference/undo snapshots, retained drafts, diagnostics or receipt store.
export interface SecretRow {
  id: string;
  kind: "key" | "existing" | "new";
  name: string;
  value: string | null; // null = explicit removal, "" = incomplete replacement
}

export function prepareCredentials(
  status: ModelCredentialStatus,
  rows: readonly SecretRow[],
): ModelCredentialChange {
  const names = new Set(status.headerNames.map((name) => name.toLowerCase()));
  const headers: NonNullable<ModelCredentialChange["headers"]>[number][] = [];
  let apiKey: ModelCredentialChange["apiKey"];
  for (const row of rows) {
    if (row.kind !== "key") {
      if (!status.headersEditable) throw Error("此连接不允许自定义请求头。");
      if (!isModelHeaderName(row.name)) throw Error("请填写有效的请求头名称，避开保留字段。");
      const normalized = row.name.toLowerCase();
      if (row.kind === "new" && names.has(normalized))
        throw Error("请求头名称重复，请直接替换已有值。");
      if (row.kind === "new") names.add(normalized);
    }
    if (row.value === "") throw Error("请填写新值，或撤销这项修改。");
    if (row.value !== null && !isModelCredentialValue(row.value))
      throw Error("只接受 1–8192 个可打印 ASCII 字符，不能有首尾空格、$ 或以 ! 开头。");
    const change =
      row.value === null
        ? { action: "remove" as const }
        : { action: "set" as const, value: row.value };
    if (row.kind === "key") apiKey = change;
    else headers.push({ name: row.name, edit: change });
  }
  if (
    headers.length > 64 ||
    names.size - headers.filter((h) => h.edit.action === "remove").length > 64
  )
    throw Error("请求头数量与单次修改各不能超过 64 项。");
  return {
    provider: status.provider,
    ...(apiKey ? { apiKey } : {}),
    ...(headers.length ? { headers } : {}),
  };
}

export function credentialLabel(row: SecretRow) {
  return row.kind === "key" ? "API 密钥" : row.name || "新请求头";
}

export function ProviderCredentials({
  host,
  status,
  rows,
  update,
  disabled,
}: {
  host: string;
  status: ModelCredentialStatus;
  rows: SecretRow[];
  update(rows: SecretRow[]): void;
  disabled: boolean;
}) {
  const section = useRef<HTMLElement>(null);
  const key = rows.find((row) => row.kind === "key");
  function edit(row: SecretRow, change?: Partial<SecretRow>) {
    if (disabled) return;
    update(
      change
        ? rows.map((item) => (item === row ? { ...row, ...change } : item))
        : rows.filter((item) => item !== row),
    );
    if (!change) {
      requestAnimationFrame(() => {
        const root = section.current;
        if (!root || document.activeElement !== document.body) return;
        if (row.kind === "new") {
          root.querySelector<HTMLElement>(".mc-add-header")?.focus();
          return;
        }
        const actions = [...root.querySelectorAll<HTMLElement>("[data-credential-actions]")].find(
          (el) => el.dataset.credentialActions === row.name,
        );
        actions
          ?.querySelector<HTMLElement>(row.value === null ? "button:last-child" : "button")
          ?.focus();
      });
    }
  }
  function field(row: SecretRow, label: string) {
    return (
      <div className="settings-action-row mc-credential-entry" key={row.id}>
        {row.kind === "new" && (
          <TextInput
            label="请求头名称"
            value={row.name}
            autoComplete="off"
            hasAutoFocus
            isDisabled={disabled}
            onChange={(name) => edit(row, { name })}
          />
        )}
        {row.value === null ? (
          <span className="mc-warning-text">保存后移除</span>
        ) : (
          <label className="field">
            {label}
            {/* As in ProviderAuthentication, never reflect the value in serialized markup. */}
            <input
              type="password"
              data-api-key={row.kind === "key" || undefined}
              autoComplete="new-password"
              autoCapitalize="none"
              spellCheck={false}
              ref={(input) => {
                // A temporary identity mismatch unmounts the input. Restore its
                // mask only after returning to the same verified draft.
                if (input && input.value !== row.value) input.value = row.value ?? "";
              }}
              disabled={disabled}
              autoFocus={row.kind !== "new"}
              onChange={(event) => edit(row, { value: event.currentTarget.value })}
            />
          </label>
        )}
        <Button
          variant="ghost"
          label={row.kind === "new" ? "取消新增" : "撤销"}
          aria-label={row.kind === "new" ? "取消新增" : "撤销 " + credentialLabel(row)}
          isDisabled={disabled}
          onClick={() => edit(row)}
        />
      </div>
    );
  }
  function actions(name?: string) {
    const start = (value: string | null) => {
      if (!disabled)
        update([
          ...rows,
          {
            id: crypto.randomUUID(),
            kind: name ? "existing" : "key",
            name: name ?? "",
            value,
          },
        ]);
    };
    return (
      <div className="actions" data-credential-actions={name ?? ""}>
        <Button
          label={name ? "替换" : status.apiKey ? "替换密钥" : "设置密钥"}
          aria-label={name ? "替换 " + name : undefined}
          isDisabled={disabled}
          onClick={() => start("")}
        />
        {(name || status.apiKey) && (
          <Button
            variant="ghost"
            label={name ? "移除" : "移除密钥"}
            aria-label={name ? "移除 " + name : undefined}
            isDisabled={disabled}
            onClick={() => start(null)}
          />
        )}
      </div>
    );
  }
  return (
    <section ref={section} className="mc-credentials" aria-label="连接凭据">
      <p className="muted">
        <bdi>{host}</bdi> / <bdi>{status.provider}</bdi> · 点击「校验并保存」后明文写入主机的
        models.json。已有值不回显，账户登录优先于此密钥。
      </p>
      <div className="mc-credential-section" data-field-id={fieldId(["apiKey"])} tabIndex={-1}>
        <div className="mc-credential-line">
          <strong>API 密钥</strong>
          <span className="muted">{status.apiKey ? "已设置" : "未设置"}</span>
          {!key && actions()}
        </div>
        {key && field(key, "新 API 密钥")}
      </div>
      <div className="mc-credential-section" data-field-id={fieldId(["headers"])} tabIndex={-1}>
        <div className="mc-credential-line">
          <strong>请求头</strong>
          <span className="muted">
            {status.headerNames.length
              ? status.headerNames.length + " 项"
              : status.headersEditable
                ? "未设置"
                : "请求头受限"}
          </span>
          {status.headersEditable && (
            <Button
              className="mc-add-header"
              label="添加请求头"
              isDisabled={disabled}
              onClick={() =>
                update([...rows, { id: crypto.randomUUID(), kind: "new", name: "", value: "" }])
              }
            />
          )}
        </div>
        {!status.headersEditable && (
          <small>
            主机限制此连接的请求头编辑，部分名称可能隐藏。如需自定义，请新建独立提供商。
          </small>
        )}
        {status.headerNames.map((name) => {
          const row = rows.find((item) => item.kind === "existing" && item.name === name);
          return (
            <div key={name} className="mc-credential-line">
              <code>{name}</code>
              {row ? field(row, "新的请求头值") : status.headersEditable && actions(name)}
            </div>
          );
        })}
        {rows.filter((row) => row.kind === "new").map((row) => field(row, "请求头值"))}
      </div>
    </section>
  );
}
