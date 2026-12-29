import { useEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "@astryxdesign/core/Button";
import { TextInput } from "@astryxdesign/core/TextInput";
import { Selector } from "@astryxdesign/core/Selector";
import type { ModelForm } from "./ModelParameters.js";
import { ProtocolField, compatFor, LEVELS, usesSampling } from "./ProtocolField.js";
import {
  record,
  valueAt,
  jsonValue,
  type Json,
  type Path,
  type FieldControl,
} from "./modelFields.js";
import {
  categoryFor,
  fieldId,
  modelCategories,
  providerCategories,
  modelFieldIndex,
  type FieldCategory,
} from "./modelConnectionsRedesign.js";
import { ModelIcon } from "./ModelIcon.js";
export const literal = (value: Json | undefined) =>
  value === undefined ? "未设置" : JSON.stringify(value);
export type Inheritance = { value?: Json; source?: string };
export function ModelFieldRow({
  form,
  path,
  label,
  original,
  inheritance,
  undo,
  children,
  providerCompat = false,
  locked = false,
}: {
  form: ModelForm;
  path: Path;
  label: string;
  original: Json | undefined;
  inheritance?: Inheritance;
  undo(path: Path): void;
  children?: ReactNode;
  providerCompat?: boolean;
  locked?: boolean;
}) {
  const change = form.change(path),
    value = form.value(path),
    protectedField = locked || form.protected(path);
  let state: "managed" | "draft" | "explicit" | "inherited" | "unset" = "unset";
  if (protectedField) state = "managed";
  else if (change) state = "draft";
  else if (value !== undefined) state = "explicit";
  else if (inheritance?.source) state = "inherited";
  const badgeLabels: Record<typeof state, string> = {
    managed: "宿主管理",
    draft: "待保存",
    explicit: "显式设定",
    inherited: `继承 · ${inheritance?.source ?? ""}`,
    unset: "未设置",
  };
  return (
    <div
      className="mc-field-row"
      data-provider-compat={providerCompat || undefined}
      data-field-id={fieldId(path)}
      data-value-state={state}
      tabIndex={-1}
    >
      <div className="mc-field-label">
        <strong>{label}</strong>
        <code>{path.join(".")}</code>
      </div>
      <div className="mc-field-value">
        {protectedField ? (
          <span className="mc-badge" data-tone="managed">
            <ModelIcon name="lock" />
            宿主管理
          </span>
        ) : (
          <>
            <span className="mc-badge" data-tone={state}>
              {badgeLabels[state]}
            </span>
            {(!providerCompat || state !== "unset") && (
              <code>{literal(value === undefined ? inheritance?.value : value)}</code>
            )}
            {change && (
              <>
                <span className="mc-inline-diff">
                  <code>{literal(valueAt(original, path))}</code>
                  <ModelIcon name="arrow" />
                  <code>{change.error ? change.text : literal(value)}</code>
                </span>
                <Button
                  className="mc-inline-action"
                  variant="ghost"
                  label={`撤销 ${label}`}
                  onClick={() => undo(path)}
                />
              </>
            )}
          </>
        )}
      </div>
      <div className="mc-field-control">
        {protectedField ? <small>在 Pakka 主机上管理此字段。</small> : children}
        {change?.error && (
          <small role="alert" className="error-text">
            {change.error}
          </small>
        )}
      </div>
    </div>
  );
}
function TextControl({
  form,
  path,
  label,
  numeric = false,
}: {
  form: ModelForm;
  path: Path;
  label: string;
  numeric?: boolean;
}) {
  const change = form.change(path),
    value = form.value(path);
  return (
    <TextInput
      label={label}
      isLabelHidden
      value={change?.text ?? String(value ?? "")}
      placeholder="留空恢复继承"
      onChange={(text) => {
        const trimmed = text.trim();
        if (!trimmed) form.set(path, undefined, text);
        else if (!numeric) form.set(path, trimmed, text);
        else if (Number.isFinite(Number(trimmed)) && Number(trimmed) >= 0)
          form.set(path, Number(trimmed), text);
        else form.set(path, value, text, "请输入非负有限数值。");
      }}
    />
  );
}
function samplingKind(value: Json | undefined): string {
  if (value === undefined) return "number";
  if (value === null) return "null";
  if (typeof value === "object") return "json";
  return typeof value;
}
function parseSampling(kind: string, text: string): Json {
  if (kind === "number") return Number(text);
  if (kind === "boolean") return text === "true";
  if (kind === "null") return null;
  if (kind === "json") return jsonValue(text);
  return text;
}
function samplingText(value: Json | undefined, type: string): string {
  if (value === undefined) return "";
  return type === "json" ? JSON.stringify(value) : String(value);
}
function SamplingControl({ form, path, label }: { form: ModelForm; path: Path; label: string }) {
  const value = form.value(path),
    change = form.change(path);
  const type = samplingKind(value);
  function update(text: string, kind = type) {
    try {
      if (text === "" && kind !== "string") {
        form.set(path, undefined, text);
        return;
      }
      if (kind === "number" && (!text.trim() || !Number.isFinite(Number(text))))
        throw Error("请输入有限数值，可为负数。");
      const next = parseSampling(kind, text);
      if (kind === "json" && (next === null || typeof next !== "object"))
        throw Error("请输入 JSON 对象或数组。");
      form.set(path, next, text);
    } catch (error) {
      form.set(path, value, text, error instanceof Error ? error.message : "请修正参数。");
    }
  }
  return (
    <div className="flow compact">
      <Selector
        label={`${label} 类型`}
        value={type}
        options={["number", "string", "boolean", "null", "json"].map((value) => ({
          value,
          label: value,
        }))}
        onChange={(kind) =>
          update(
            (
              { number: "0", string: "", boolean: "false", null: "null", json: "{}" } as Record<
                string,
                string
              >
            )[kind]!,
            kind,
          )
        }
      />
      {type === "boolean" ? (
        <Selector
          label={`${label} 值`}
          value={String(value)}
          options={[
            { value: "true", label: "true" },
            { value: "false", label: "false" },
          ]}
          onChange={(text) => update(text)}
        />
      ) : (
        type !== "null" && (
          <TextInput
            label={label}
            isLabelHidden
            value={change?.text ?? samplingText(value, type)}
            onChange={(text) => update(text)}
          />
        )
      )}
      <Button
        className="mc-inline-action"
        label="恢复继承"
        variant="ghost"
        onClick={() => form.set(path, undefined)}
      />
    </div>
  );
}
function AddSampling({ form, path }: { form: ModelForm; path: Path }) {
  const [key, setKey] = useState("");
  return (
    <div className="actions">
      <TextInput label="新增请求参数键" value={key} onChange={setKey} />
      <Button
        label="添加参数"
        isDisabled={!key.trim() || form.value([...path, key.trim()]) !== undefined}
        onClick={() => {
          form.set([...path, key.trim()], 0);
          setKey("");
        }}
      />
    </div>
  );
}
export function FieldInspector({
  form,
  api,
  apis,
  model,
  override,
  category,
  setCategory,
  controls,
  original,
  inherit,
  undo,
  conflict,
  native,
  reference,
  auth,
  credentialFields,
  credentialCounts,
  defaults,
  identity,
  nonChat,
  compatFilter,
}: {
  form: ModelForm;
  api: string;
  apis: string[];
  model: boolean;
  override: boolean;
  category: FieldCategory;
  setCategory(c: FieldCategory): void;
  controls: FieldControl[];
  original: Json | undefined;
  inherit(path: Path): Inheritance;
  undo(path: Path): void;
  conflict: boolean;
  native: ReactNode;
  reference: ReactNode;
  auth: ReactNode;
  credentialFields?: ReactNode;
  credentialCounts?: { saved: number; pending: number };
  defaults: ReactNode;
  identity: ReactNode;
  nonChat: boolean;
  compatFilter(v: string): void;
}) {
  const categories = model ? modelCategories : providerCategories,
    rail = useRef<HTMLDivElement>(null);
  const index = modelFieldIndex(api, model, {
      override,
      nonChat,
      data: {
        samplingParams: form.value(["samplingParams"]) ?? {},
        samplingParamsByThinkingLevel: form.value(["samplingParamsByThinkingLevel"]) ?? {},
      },
    }),
    compat = compatFor(api);
  useEffect(() => {
    rail.current
      ?.querySelector('[aria-selected="true"]')
      ?.scrollIntoView({ inline: "nearest", block: "nearest" });
  }, [category]);
  function row(path: Path, label: string, control: ReactNode, locked = false) {
    return (
      <ModelFieldRow
        key={fieldId(path)}
        {...{ form, path, label, original, undo, locked }}
        inheritance={inherit(path)}
        providerCompat={!model && path[0] === "compat"}
      >
        {form.regular(path) ? (
          control
        ) : (
          <Button
            className="mc-inline-action"
            label="在原生参数中编辑"
            variant="ghost"
            onClick={() => setCategory("native")}
          />
        )}
      </ModelFieldRow>
    );
  }
  const text = (path: Path, label: string, numeric = false) =>
    row(
      path,
      label,
      <div className="flow compact">
        <TextControl {...{ form, path, label, numeric }} />
        {form.value(path) !== undefined && (
          <Button
            className="mc-inline-action"
            variant="ghost"
            label="恢复继承"
            onClick={() => form.set(path, undefined)}
          />
        )}
      </div>,
    );
  function choice(
    path: Path,
    label: string,
    options: readonly { label: string; value: string }[],
    convert: (v: string) => Json | undefined,
    selected?: string,
  ) {
    return row(
      path,
      label,
      <fieldset className="mc-segments" aria-label={label}>
        {options.map((option) => (
          <Button
            key={option.value}
            label={option.label}
            variant="ghost"
            aria-pressed={(selected ?? String(form.value(path) ?? "")) === option.value}
            onClick={() => form.set(path, convert(option.value))}
          />
        ))}
      </fieldset>,
    );
  }
  const bool = (path: Path, label: string) =>
    choice(
      path,
      label,
      [
        { value: "", label: "继承" },
        { value: "true", label: "true" },
        { value: "false", label: "false" },
      ],
      (v) => (v === "" ? undefined : v === "true"),
    );
  const input = form.value(["input"]);
  const samplingKeys = [
    ...new Set([
      "temperature",
      "top_p",
      "frequency_penalty",
      "presence_penalty",
      "seed",
      ...Object.keys(record(form.value(["samplingParams"]))),
    ]),
  ];
  const otherCompat = Object.keys(record(form.value(["compat"]))).filter(
    (k) => !Object.hasOwn(compat, k),
  );
  return (
    <div className="mc-inspector">
      <div
        ref={rail}
        className="mc-category-rail"
        role="tablist"
        aria-label={model ? "模型字段分类" : "提供商字段分类"}
      >
        {categories.map((c) => {
          const counts = c.id === "auth" ? credentialCounts : undefined;
          const configured =
            counts?.saved ??
            index.filter((f) => f.category === c.id && form.value(f.path) !== undefined).length;
          const dirty =
            counts?.pending ?? controls.filter((f) => categoryFor(f.path) === c.id).length;
          return (
            <Button
              key={c.id}
              label={c.label}
              className="settings-rail-option"
              role="tab"
              aria-selected={category === c.id}
              variant="ghost"
              onClick={() => setCategory(c.id)}
            >
              <span className="mc-category-tab-inner">
                <span className="mc-category-name">{c.label}</span>
                <span className="mc-category-count">
                  {configured}
                  {dirty > 0 && <b> · {dirty} 草稿</b>}
                  {c.id === "thinking" && conflict && <ModelIcon name="warning" />}
                </span>
              </span>
            </Button>
          );
        })}
      </div>
      <div className="mc-category-body">
        <section
          hidden={category !== "general"}
          role="tabpanel"
          aria-label={model ? "常规与端点" : "常规连接"}
        >
          <h3>{model ? "常规与端点" : "常规连接"}</h3>
          {identity}
          {text(["name"], "显示名称")}
          {!override && (
            <>
              {row(
                ["api"],
                "API 协议",
                <ProtocolField
                  label="API 协议"
                  value={String(form.value(["api"]) ?? "")}
                  apis={apis}
                  onChange={(v) => form.set(["api"], v || undefined)}
                />,
              )}
              {text(["baseUrl"], "Base URL")}
              {model && (
                <>
                  {row(["apiKey"], "API 密钥", null, true)}
                  {row(["headers"], "请求头", null, true)}
                </>
              )}
            </>
          )}
        </section>
        <section
          className="mc-auth-fields"
          hidden={category !== "auth"}
          role="tabpanel"
          aria-label="认证与宿主边界"
        >
          <h3 tabIndex={-1}>认证与宿主边界</h3>
          {credentialFields ?? (
            <>
              {row(["apiKey"], "API 密钥", null, true)}
              {row(["headers"], "请求头", null, true)}
            </>
          )}
          {auth}
        </section>
        {model && (
          <>
            <section hidden={category !== "capability"} role="tabpanel" aria-label="能力与限制">
              <h3>能力与限制</h3>
              {defaults}
              {nonChat ? (
                <p>非 chat 或未知类型，保留原配置，请使用原生参数。</p>
              ) : (
                <>
                  {bool(["reasoning"], "支持 Thinking")}
                  {choice(
                    ["input"],
                    "输入能力",
                    [
                      { value: "", label: "继承" },
                      { value: "text", label: "仅文本" },
                      { value: "image", label: "文本+图片" },
                    ],
                    (v) => {
                      if (v === "image") return ["text", "image"];
                      return v === "text" ? ["text"] : undefined;
                    },
                    (() => {
                      if (!Array.isArray(input)) return "";
                      return input.includes("image") ? "image" : "text";
                    })(),
                  )}
                  {text(["contextWindow"], "上下文窗口", true)}
                  {text(["maxTokens"], "最大输出 token", true)}
                </>
              )}
            </section>
            <section hidden={category !== "thinking"} role="tabpanel" aria-label="Thinking">
              <h3>Thinking</h3>
              {conflict && (
                <p className="mc-warning" role="alert">
                  <ModelIcon name="warning" />
                  Thinking 映射当前不生效，保留配置直到重新开启。
                </p>
              )}
              {bool(["reasoning"], "支持 Thinking")}
              {LEVELS.map((level) => {
                const path = ["thinkingLevelMap", level];
                return row(
                  path,
                  level,
                  <div className="flow compact">
                    <TextInput
                      label={`${level} 请求值`}
                      isLabelHidden
                      value={typeof form.value(path) === "string" ? String(form.value(path)) : ""}
                      placeholder={form.value(path) === null ? "显式禁用 null" : "使用原生规则"}
                      onChange={(v) =>
                        form.set(
                          path,
                          v || undefined,
                          undefined,
                          v && !v.trim() ? "请求值不能全为空白。" : undefined,
                        )
                      }
                    />
                    <Button
                      className="mc-inline-action"
                      label={form.value(path) === null ? "取消禁用，恢复继承" : "显式禁用 null"}
                      aria-pressed={form.value(path) === null}
                      variant="ghost"
                      onClick={() => form.set(path, form.value(path) === null ? undefined : null)}
                    />
                  </div>,
                );
              })}
              {(usesSampling(api) ||
                form.value(["samplingParamsByThinkingLevel"]) !== undefined) && (
                <div data-field-id={fieldId(["samplingParamsByThinkingLevel"])} tabIndex={-1}>
                  <h3>按 Thinking 级别采样</h3>
                  {LEVELS.map((level) => (
                    <details key={level}>
                      <summary>{level}</summary>
                      {[
                        ...new Set([
                          "temperature",
                          "top_p",
                          "frequency_penalty",
                          "presence_penalty",
                          "seed",
                          ...Object.keys(
                            record(form.value(["samplingParamsByThinkingLevel", level])),
                          ),
                        ]),
                      ].map((key) =>
                        row(
                          ["samplingParamsByThinkingLevel", level, key],
                          `${level} ${key}`,
                          <SamplingControl
                            form={form}
                            path={["samplingParamsByThinkingLevel", level, key]}
                            label={`${level} ${key}`}
                          />,
                        ),
                      )}
                      <AddSampling form={form} path={["samplingParamsByThinkingLevel", level]} />
                    </details>
                  ))}
                </div>
              )}
            </section>
            <section hidden={category !== "cost"} role="tabpanel" aria-label="成本">
              <h3>成本</h3>
              <p className="muted">USD / 百万 token。字面量 0 表示零成本，留空表示未设置。</p>
              {[
                ["input", "输入"],
                ["output", "输出"],
                ["cacheRead", "缓存读取"],
                ["cacheWrite", "缓存写入"],
              ].map(([key, label]) => text(["cost", key!], label!, true))}
            </section>
            <section hidden={category !== "sampling"} role="tabpanel" aria-label="请求参数">
              <h3>请求参数</h3>
              {usesSampling(api) || form.value(["samplingParams"]) !== undefined ? (
                <>
                  <p>按模型默认、有效 Thinking 级别、请求级逐键覆盖。</p>
                  {samplingKeys.map((key) =>
                    row(
                      ["samplingParams", key],
                      key,
                      <SamplingControl form={form} path={["samplingParams", key]} label={key} />,
                    ),
                  )}
                  <AddSampling form={form} path={["samplingParams"]} />
                </>
              ) : (
                <p>当前协议不使用这些请求参数。</p>
              )}
              <Button label="在原生参数中编辑其他请求参数" onClick={() => setCategory("native")} />
            </section>
            <section
              hidden={category !== "reference"}
              role="tabpanel"
              aria-label="参考元数据"
              data-field-id={fieldId(["reference"])}
              tabIndex={-1}
            >
              <h3>参考元数据</h3>
              {reference}
            </section>
          </>
        )}
        <section hidden={category !== "compat"} role="tabpanel" aria-label="兼容性">
          <h3>{model ? "兼容性" : "提供商兼容性"}</h3>
          {!model && (
            <ProtocolField
              filterOnly
              label="按协议查看"
              value={api}
              apis={apis}
              onChange={compatFilter}
            />
          )}
          {Object.entries(compat).map(([key, options]) =>
            options === true
              ? bool(["compat", key], key)
              : row(
                  ["compat", key],
                  key,
                  <Selector
                    label={key}
                    value={String(form.value(["compat", key]) ?? "")}
                    options={[
                      { value: "", label: "继承" },
                      ...options.map((value) => ({ value, label: value })),
                    ]}
                    onChange={(v) => form.set(["compat", key], v || undefined)}
                  />,
                ),
          )}
          {!Object.keys(compat).length && <p>此协议暂无常用兼容项。</p>}
          {otherCompat.length > 0 && (
            <p>
              其他已配置项：{otherCompat.join("、")}
              <Button label="查看原生参数" onClick={() => setCategory("native")} />
            </p>
          )}
        </section>
        <section
          hidden={category !== "native"}
          role="tabpanel"
          aria-label="原生参数"
          data-field-id={fieldId(["native"])}
          tabIndex={-1}
        >
          <h3>原生参数与宿主管理字段</h3>
          {native}
        </section>
      </div>
    </div>
  );
}
