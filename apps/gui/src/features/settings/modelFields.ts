import type { ExtensionJson } from "@pakka/protocol/extensions";
import type {
  ModelConfigurationEdit,
  ModelConfigurationPath,
  ModelConfigurationView,
} from "@pakka/protocol/webui";
import { decodeJson } from "@pakka/protocol/extension-rpc";

export type Path = ModelConfigurationPath;
export type Json = ExtensionJson;
export function record(value: unknown): Record<string, Json> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, Json>)
    : Object.create(null);
}
export function valueAt(
  document: Json | undefined,
  path: Path,
): Json | undefined {
  let value = document;
  for (const key of path) {
    if (!value || typeof value !== "object" || !Object.hasOwn(value, key))
      return undefined;
    value = (value as Record<string, Json>)[key];
  }
  return value;
}
export function jsonValue(text: string): Json {
  let value: Json;
  try {
    value = decodeJson(JSON.parse(text));
  } catch {
    throw Error("请输入有效的单个 JSON 值。");
  }
  // JSON.parse silently keeps the last repeated property. Inspect keys in the already validated source.
  const objects: Set<string>[] = [];
  for (const match of text.matchAll(/"(?:\\.|[^"\\])*"\s*:?|[{}]/gs)) {
    const token = match[0];
    if (token === "{") objects.push(new Set());
    else if (token === "}") objects.pop();
    else if (token.endsWith(":")) {
      const key = JSON.parse(token.slice(0, -1)) as string;
      if (objects.at(-1)?.has(key)) throw Error("JSON 对象中有重复的键。");
      objects.at(-1)?.add(key);
    }
  }
  return value;
}
export const starts = (path: Path, prefix: Path) =>
  prefix.length <= path.length && prefix.every((v, i) => path[i] === v);
export const overlaps = (a: Path, b: Path) => starts(a, b) || starts(b, a);
export const managed = (view: ModelConfigurationView, path: Path) =>
  view.protectedPaths.some((p) => overlaps(p, path));
export function sensitiveUrl(text: string) {
  try {
    const url = new URL(text);
    return (
      !!url.username ||
      !!url.password ||
      [...url.searchParams.keys()].some((k) =>
        /key|auth|password|secret|token|signature/i.test(k),
      )
    );
  } catch {
    return false;
  }
}
export function privateKey(path: Path) {
  const key = path.at(-1);
  // Dictionary identities are not configuration field names.
  return (
    typeof key === "string" &&
    !(
      path.length === 2 ||
      (path.length === 4 && path[2] === "modelOverrides")
    ) &&
    /^(?:api[-_]?key|x-api-key|oauth|headers|authorization|cookie)$|(?:password|credentials?|secrets?|token)$/i.test(
      key,
    )
  );
}
export function publicEdit(
  view: ModelConfigurationView,
  edit: ModelConfigurationEdit,
) {
  const { path } = edit;
  if (
    path.length < 3 &&
    (path.length !== 2 ||
      "remove" in edit ||
      valueAt(view.document, path) !== undefined)
  )
    throw Error("请选择具体对象中的字段。");
  if (
    path[0] !== "providers" ||
    path.some(
      (k) =>
        typeof k === "string" &&
        (!k.trim() || ["constructor", "prototype", "__proto__"].includes(k)),
    )
  )
    throw Error("字段路径无效。");
  for (let n = 2; n < path.length; n++) {
    const parent = valueAt(view.document, path.slice(0, n));
    if (
      parent !== undefined &&
      (parent === null ||
        typeof parent !== "object" ||
        Array.isArray(parent) !== (typeof path[n] === "number"))
    )
      throw Error("路径与现有字段类型不符。");
  }
  if (managed(view, path)) throw Error("此字段或其子项由宿主管理。");
  publicValue(path, "value" in edit ? edit.value : undefined);
}

/** Validate an editable value before the new object has its final identity. */
export function publicValue(path: Path, value: Json | undefined) {
  function inspect(p: Path, v: Json | undefined) {
    if (privateKey(p) || (typeof v === "string" && sensitiveUrl(v)))
      throw Error("凭据、认证 URL 和请求头由宿主管理，不能在此提交。");
    if (p.at(-1) === "baseUrl" && v !== undefined) {
      try {
        if (
          typeof v !== "string" ||
          !["http:", "https:"].includes(new URL(v).protocol)
        )
          throw Error();
      } catch {
        throw Error("请输入不含认证信息的完整 HTTP(S) 端点。");
      }
    }
    if (v && typeof v === "object")
      for (const [k, c] of Object.entries(v))
        inspect([...p, Array.isArray(v) ? Number(k) : k], c);
  }
  for (let i = 1; i < path.length; i++) inspect(path.slice(0, i), undefined);
  inspect(path, value);
}

export type NativeValueType = "text" | "number" | "boolean" | "null" | "json";
export interface FieldChange {
  path: Path;
  value?: Json;
  children?: FieldChange[];
}
export interface FieldInput {
  path: Path;
  text?: string;
  nativeType?: NativeValueType;
  error?: string;
  removal?: "local";
  // Local removal can be undone back to an already edited (or newly added) value.
  beforeRemoval?: { change?: FieldChange; input?: FieldInput };
}
export type FieldControl = FieldInput & { value?: Json; changed?: boolean };
export interface FieldDraft {
  changes: FieldChange[];
  inputs?: FieldInput[];
}
const samePath = (a: Path, b: Path) => a.length === b.length && starts(a, b);
function changeAt(changes: FieldChange[], path: Path): FieldChange | undefined {
  const entry = changes.find((c) => starts(path, c.path));
  return (
    entry &&
    (samePath(entry.path, path) ? entry : changeAt(entry.children ?? [], path))
  );
}
function replaceField(
  changes: FieldChange[],
  change: FieldChange,
  original: Json | undefined,
): FieldChange[] {
  const parent = changes.find(
    (c) => c.path.length < change.path.length && starts(change.path, c.path),
  );
  if (parent) {
    if (
      parent.value !== undefined &&
      (parent.value === null ||
        typeof parent.value !== "object" ||
        Array.isArray(parent.value))
    )
      throw Error("请先撤下父项修改。");
    const children = replaceField(
      parent.children ?? [],
      change,
      valueAt(parent.value, change.path.slice(parent.path.length)),
    );
    return changes.map((c) => (c === parent ? { ...parent, children } : c));
  }
  if (
    changes.some(
      (c) => !samePath(c.path, change.path) && overlaps(c.path, change.path),
    )
  )
    throw Error("此路径与待保存修改的父项或子项冲突，请先撤下原修改。");
  const next = changes.filter((c) => !samePath(c.path, change.path));
  if (JSON.stringify(original) !== JSON.stringify(change.value))
    next.push(change);
  return next;
}
export function fieldValue(change: FieldChange): Json | undefined {
  if (!change.children?.length) return change.value;
  return applyFields(
    change.value,
    change.children.map((c) => ({
      path: c.path.slice(change.path.length),
      value: fieldValue(c),
    })),
  );
}
export function fieldControls(draft: FieldDraft): FieldControl[] {
  const controls = new Map<string, FieldControl>();
  const add = (c: FieldChange) => {
    controls.set(JSON.stringify(c.path), {
      path: c.path,
      value: fieldValue(c),
      changed: true,
    });
    c.children?.forEach(add);
  };
  draft.changes.forEach(add);
  for (const input of draft.inputs ?? []) {
    const key = JSON.stringify(input.path);
    controls.set(key, { ...controls.get(key), ...input });
  }
  return [...controls.values()];
}
export function editField(
  draft: FieldDraft,
  control: FieldControl,
  original: Json | undefined,
): FieldDraft {
  const { value, ...input } = control;
  const changes = input.error
    ? draft.changes
    : replaceField(draft.changes, { path: input.path, value }, original);
  const inputs = (draft.inputs ?? []).filter(
    (i) => !overlaps(i.path, input.path),
  );
  if (input.removal)
    input.beforeRemoval = {
      change: changeAt(draft.changes, input.path),
      input: draft.inputs?.find((i) => samePath(i.path, input.path)),
    };
  if (
    input.text !== undefined ||
    input.error ||
    input.nativeType ||
    input.removal
  )
    inputs.push(input);
  return { changes, inputs };
}
export function discardField(
  draft: FieldDraft,
  path: Path,
  original: Json | undefined,
): FieldDraft {
  const before = draft.inputs?.find((i) =>
    samePath(i.path, path),
  )?.beforeRemoval;
  const discard = (cs: FieldChange[]): FieldChange[] =>
    cs
      .filter((c) => !samePath(c.path, path))
      .map((c) => (c.children ? { ...c, children: discard(c.children) } : c));
  let changes = discard(draft.changes);
  if (before?.change) changes = replaceField(changes, before.change, original);
  const inputs = (draft.inputs ?? []).filter((i) => !starts(i.path, path));
  if (before?.input) inputs.push(before.input);
  return { changes, inputs };
}
export function applyFields(
  base: Json | undefined,
  changes: FieldChange[],
): Record<string, Json> {
  const root = structuredClone(record(base));
  for (const change of changes) {
    let node = root;
    for (const key of change.path.slice(0, -1)) {
      if (!Object.hasOwn(node, key)) node[key] = Object.create(null);
      node = node[key] as Record<string, Json>;
    }
    const last = change.path.at(-1)!;
    const value = fieldValue(change);
    if (value === undefined) delete node[last];
    else node[last] = structuredClone(value);
  }
  return root;
}
