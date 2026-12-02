import {
  MODEL_REFERENCE_FIELDS,
  type ModelReferenceField,
  type ModelReferenceItem,
} from "@pakka/protocol/webui";
import {
  applyFields,
  fieldControls,
  managed,
  overlaps,
  publicEdit,
  record,
  valueAt,
  type FieldChange,
  type FieldInput,
  type Json,
} from "./modelFields.js";
import { locate, type Draft } from "./connectionDraft.js";

export const referenceLabels: Record<ModelReferenceField, string> = {
  name: "模型名称",
  reasoning: "Thinking 能力",
  input: "输入类型",
  contextWindow: "上下文长度",
  maxTokens: "最大输出",
  inputLimits: "输入限制",
  promptCache: "Prompt cache",
  thinkingLevelMap: "Thinking 映射",
  samplingParams: "采样参数",
  samplingParamsByThinkingLevel: "按 Thinking 级别采样",
  compat: "兼容性设置",
  cost: "价格",
};
export const referenceGroups = [
  {
    label: "名称与能力",
    keys: ["name", "reasoning", "input", "contextWindow", "maxTokens"],
  },
  {
    label: "请求设置",
    keys: [
      "thinkingLevelMap",
      "inputLimits",
      "promptCache",
      "samplingParams",
      "samplingParamsByThinkingLevel",
      "compat",
    ],
  },
  { label: "价格", keys: ["cost"] },
] as const;
export function sameJson(a: Json | undefined, b: Json | undefined): boolean {
  if (a === b) return true;
  if (
    !a ||
    !b ||
    typeof a !== "object" ||
    typeof b !== "object" ||
    Array.isArray(a) !== Array.isArray(b)
  )
    return false;
  const ak = Object.keys(a),
    bk = Object.keys(b);
  return (
    ak.length === bk.length &&
    ak.every(
      (k) =>
        Object.hasOwn(b, k) &&
        sameJson(
          (a as Record<string, Json>)[k],
          (b as Record<string, Json>)[k],
        ),
    )
  );
}
export function referenceRows(
  draft: Draft,
  source: ModelReferenceItem,
  api: string,
) {
  const ctx = locate(draft.base, draft.target),
    original = draft.target.layer.startsWith("new-") ? undefined : ctx.base;
  const current = applyFields(original, draft.changes);
  return MODEL_REFERENCE_FIELDS.map((key) => {
    const before = current[key],
      after = source.fields[key],
      invalid = draft.inputs?.some((i) => i.error && overlaps(i.path, [key])),
      dirty = !!invalid || draft.changes.some((c) => overlaps(c.path, [key]));
    const blocked = managed(draft.base, [...ctx.path, key]);
    const changed = !!invalid || !sameJson(before, after);
    const capability = [
      "reasoning",
      "input",
      "contextWindow",
      "maxTokens",
    ].includes(key);
    const defaultSelected =
      changed &&
      after !== undefined &&
      !blocked &&
      !dirty &&
      (key !== "name" || !before) &&
      (capability ||
        (key === "name" && !before) ||
        (source.provider === draft.target.provider && source.api === api));
    return { key, before, after, dirty, blocked, changed, defaultSelected };
  });
}
export interface ReferenceUndo {
  target: Draft["target"];
  version: string;
  fields: {
    key: ModelReferenceField;
    before: FieldChange[];
    inputs: FieldInput[];
    after: Json | undefined;
  }[];
}
export function applyReference(
  draft: Draft,
  source: ModelReferenceItem,
  keys: ModelReferenceField[],
) {
  const ctx = locate(draft.base, draft.target),
    original = draft.target.layer.startsWith("new-") ? undefined : ctx.base;
  let changes = [...draft.changes],
    inputs = [...(draft.inputs ?? [])];
  const undo: ReferenceUndo = {
    target: { ...draft.target },
    version: draft.base.version,
    fields: [],
  };
  for (const key of keys) {
    if (!MODEL_REFERENCE_FIELDS.includes(key)) throw Error("未知参考字段。");
    const after = source.fields[key],
      path = [...ctx.path, key];
    publicEdit(
      draft.base,
      after === undefined ? { path, remove: true } : { path, value: after },
    );
    undo.fields.push({
      key,
      before: structuredClone(changes.filter((c) => overlaps(c.path, [key]))),
      inputs: inputs.filter((i) => overlaps(i.path, [key])),
      after: structuredClone(after),
    });
    inputs = inputs.filter((i) => !overlaps(i.path, [key]));
    changes = changes.filter((c) => !overlaps(c.path, [key]));
    if (!sameJson(valueAt(original, [key]), after))
      changes.push({
        path: [key],
        value: structuredClone(after),
      });
  }
  return { draft: { ...draft, changes, inputs, requestId: undefined }, undo };
}
export function undoReference(draft: Draft, undo: ReferenceUndo) {
  if (
    draft.base.version !== undo.version ||
    JSON.stringify(draft.target) !== JSON.stringify(undo.target)
  )
    throw Error("目标已变化，无法撤销这次应用。");
  const ctx = locate(draft.base, draft.target),
    original = draft.target.layer.startsWith("new-") ? undefined : ctx.base;
  const current = applyFields(original, draft.changes);
  let changes = [...draft.changes],
    inputs = [...(draft.inputs ?? [])],
    kept = 0;
  for (const field of undo.fields) {
    if (
      !sameJson(current[field.key], field.after) ||
      fieldControls({ changes, inputs }).some(
        (c) => overlaps(c.path, [field.key]) && c.error,
      )
    ) {
      kept++;
      continue;
    }
    inputs = inputs
      .filter((i) => !overlaps(i.path, [field.key]))
      .concat(field.inputs);
    changes = changes
      .filter((c) => !overlaps(c.path, [field.key]))
      .concat(structuredClone(field.before));
  }
  return { draft: { ...draft, changes, inputs, requestId: undefined }, kept };
}
export function removedKeys(
  before: Json | undefined,
  after: Json | undefined,
  prefix = "",
): string[] {
  if (!before || typeof before !== "object" || Array.isArray(before)) return [];
  const a = record(after);
  return Object.entries(before).flatMap(([key, v]) =>
    !Object.hasOwn(a, key)
      ? [prefix + key]
      : removedKeys(v, a[key], prefix + key + "."),
  );
}
