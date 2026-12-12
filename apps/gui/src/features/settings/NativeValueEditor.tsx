import { Selector } from "@astryxdesign/core/Selector";
import { FormField } from "../../ui/FormField.js";
import { nativeText, nativeValueType } from "./nativeFieldValues.js";
import { nativeRemoved, nativeSummary, type NativeRow } from "./nativeRows.js";
import type { NativeValueType } from "./modelFields.js";

const focusValue = (node: HTMLButtonElement | null) => node?.focus({ preventScroll: true });

export const initialText: Record<NativeValueType, string> = {
  text: "",
  number: "0",
  boolean: "false",
  null: "null",
  json: "[]",
};
const names = {
  text: "文本",
  number: "数值",
  boolean: "布尔",
  null: "null",
  json: "数组",
  group: "分组",
};
export type CreateType = NativeValueType | "group";
export interface CreationInput {
  name: string;
  type: CreateType;
}
export function NativeCreate({
  entry,
  change,
  add,
}: {
  entry: CreationInput;
  change(input: CreationInput): void;
  add(key: string, type: CreateType): void;
}) {
  const { name: key, type } = entry;
  return (
    <>
      <FormField label="参数键">
        {(control) => (
          <input
            {...control}
            autoFocus
            data-native-input
            value={key}
            onChange={(e) => {
              change({ ...entry, name: e.target.value });
            }}
          />
        )}
      </FormField>
      <Selector
        label="参数类型"
        value={type}
        onChange={(value) => change({ ...entry, type: value as CreateType })}
        options={Object.entries(names).map(([value, label]) => ({
          value,
          label,
        }))}
        presentation="adaptive"
        controlClassName="touch-control"
      />
      <button type="button" disabled={!key.trim()} onClick={() => add(key, type)}>
        创建参数
      </button>
    </>
  );
}
export function NativeValueEditor({
  row,
  input,
  undo,
  remove,
}: {
  row: NativeRow;
  input(t: NativeValueType, text: string): void;
  undo(): void;
  remove(): void;
}) {
  const { path, value, original, change } = row,
    type = change?.nativeType ?? nativeValueType(value),
    text = change?.text ?? nativeText(value),
    removed = nativeRemoved(row);
  const imageLimit = path.length === 3 && path[0] === "inputLimits" && path[1] === "images";
  const description = !imageLimit
    ? null
    : path[2] === "maxPerMessage"
      ? "每条消息的图片上限"
      : path[2] === "maxPerRequest"
        ? "每次请求的图片上限"
        : null;
  return (
    <>
      <h4>{path.at(-1)}</h4>
      {description && <p>{description}</p>}
      {removed ? (
        <p>保存后移除此参数。</p>
      ) : (
        <>
          {type === "boolean" ? (
            <Selector
              ref={focusValue}
              data-native-input
              label="本层值"
              value={text}
              onChange={(value) => input(type, value)}
              options={["false", "true"]}
              presentation="adaptive"
              controlClassName="touch-control"
            />
          ) : type === "null" ? (
            <div className="field">
              <span className="field-label">{names[type]}</span>
              <output>null</output>
            </div>
          ) : (
            <FormField
              label={`${names[type]}（本层值）`}
              hint={description ?? undefined}
              error={change?.error}
            >
              {(control) =>
                type === "json" || type === "text" ? (
                  <textarea
                    {...control}
                    autoFocus
                    data-native-input
                    rows={type === "json" ? 4 : 2}
                    value={text}
                    onChange={(e) => input(type, e.target.value)}
                  />
                ) : (
                  <input
                    {...control}
                    autoFocus
                    data-native-input
                    inputMode="decimal"
                    value={text}
                    onChange={(e) => input(type, e.target.value)}
                  />
                )
              }
            </FormField>
          )}
          <details>
            <summary>更改值类型</summary>
            <Selector
              label="值类型"
              value={type}
              presentation="adaptive"
              controlClassName="touch-control"
              onChange={(value) => {
                const t = value as NativeValueType;
                input(
                  t,
                  original !== undefined && t === nativeValueType(original)
                    ? nativeText(original)
                    : initialText[t],
                );
              }}
              options={Object.entries(names)
                .filter(([t]) => t !== "group")
                .map(([value, label]) => ({ value, label }))}
            />
          </details>
        </>
      )}
      {(removed || type === "boolean" || type === "null") && change?.error && (
        <p className="error-text" role="alert">
          {change.error}
        </p>
      )}
      {change && (
        <div className="native-original">
          <p>
            原值：
            {Array.isArray(original) ? nativeText(original) : nativeSummary(original)}
          </p>
          <button type="button" onClick={undo}>
            撤销此项修改
          </button>
        </div>
      )}
      {value !== undefined && !removed && (
        <button type="button" onClick={remove}>
          移除参数
        </button>
      )}
    </>
  );
}
