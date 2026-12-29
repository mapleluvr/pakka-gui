import { useEffect, useRef, useState } from "react";
import { Button } from "@astryxdesign/core/Button";
import { Selector } from "@astryxdesign/core/Selector";
import { TextInput } from "@astryxdesign/core/TextInput";
import { TextArea } from "@astryxdesign/core/TextArea";
import type { AgentRef } from "@pakka/protocol/pocket";
import type { ProfileField, ProfileValues } from "@pakka/protocol/webui";
import type { UiContext } from "@pakka/webui-sdk";
import { requestSignal, type PakkaConnection } from "../../integrations/pakka/connection.js";
import { DirectoryField } from "../../ui/DirectoryField.js";
import { ModelPicker } from "../conversations/ModelPicker.js";
import { exactModel, modelKey } from "../conversations/modelCatalog.js";

export const fieldLabels: Record<ProfileField, string> = {
  model: "模型",
  thinkingLevel: "Thinking",
  cwd: "工作目录",
  instructions: "指令",
  plugins: "插件",
  skills: "Skill",
};
const levels = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export const blankValues: ProfileValues = {
  model: "",
  thinkingLevel: null,
  cwd: null,
  instructions: "",
  plugins: null,
  skills: null,
};
export function formatProfileValue(value: ProfileValues[ProfileField]): string {
  if (value === null) return "跟随主机默认";
  if (typeof value === "string") return value || "未设置";
  return value.length ? value.join("、") : "全部停用";
}

export function useNarrowProfile() {
  const ref = useRef<HTMLElement>(null);
  const [narrow, setNarrow] = useState(() => window.innerWidth <= 820);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    let frame = 0;
    const applyWidth = () => {
      const width = element.getBoundingClientRect().width;
      if (width > 0) setNarrow(width <= 820);
    };
    applyWidth();
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(applyWidth);
    });
    observer.observe(element, { box: "border-box" });
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, []);
  return { ref, narrow };
}

export function ProfileTabs<T extends string>({
  options,
  value,
  select,
}: {
  options: readonly { id: T; label: string }[];
  value: T;
  select(value: T): void;
}) {
  return (
    <div className="profile-segments" role="group" aria-label="配置分区">
      {options.map(({ id, label }) => (
        <Button
          key={id}
          label={label}
          variant="ghost"
          aria-pressed={value === id}
          className="profile-control"
          onClick={() => select(id)}
        />
      ))}
    </div>
  );
}

export function ProfileFields({
  ui,
  connection,
  target,
  values,
  hidden,
  headings,
  locked,
  update,
  detail,
  plugins,
  skills,
}: {
  ui: UiContext;
  connection: PakkaConnection;
  target?: AgentRef;
  values: ProfileValues;
  hidden: "basic" | "capabilities" | "all" | "none";
  headings?: boolean;
  locked: boolean;
  update<Field extends ProfileField>(field: Field, value: ProfileValues[Field]): void;
  detail?(field: ProfileField): React.ReactNode;
  plugins?: readonly { id: string; available: boolean }[];
  skills?: readonly string[];
}) {
  const [modelPicker, setModelPicker] = useState(false);
  const [supported, setSupported] = useState<readonly string[] | null>(null);
  useEffect(() => {
    setSupported(null);
    if (!values.model) return;
    const controller = new AbortController();
    void exactModel(
      connection,
      values.model,
      AbortSignal.any([controller.signal, requestSignal(ui.signal, connection)]),
    )
      .then((item) => {
        if (!controller.signal.aborted) setSupported(item.thinkingLevels);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [values.model, ui.signal, connection]);
  const allowed = supported
    ? levels.filter((level) => supported.includes(level) || level === values.thinkingLevel)
    : levels;
  return (
    <div className="profile-fields">
      <section
        className="profile-field-group"
        hidden={hidden === "all" || hidden === "basic"}
        aria-label="基础配置"
      >
        {headings && <h2>基础配置</h2>}
        <div className="profile-field profile-model">
          <div className="profile-choose-model">
            <TextInput
              controlClassName="profile-control"
              label="模型"
              value={values.model}
              isReadOnly
              placeholder="主机默认模型"
            />
            <Button
              label="选择模型"
              className="profile-control"
              variant="ghost"
              isDisabled={locked}
              onClick={() => setModelPicker(true)}
            />
          </div>
          {detail?.("model")}
        </div>
        <div className="profile-field profile-thinking">
          <Selector
            label="Thinking"
            value={values.thinkingLevel ?? "default"}
            isDisabled={locked}
            presentation="adaptive"
            controlClassName="profile-control"
            options={[
              { value: "default", label: "主机默认" },
              ...allowed.map((level) => ({ value: level, label: level })),
            ]}
            onChange={(raw) =>
              update("thinkingLevel", levels.find((level) => level === raw) ?? null)
            }
          />
          {detail?.("thinkingLevel")}
        </div>
        <div className="profile-field">
          <DirectoryField
            ui={ui}
            connection={connection}
            target={target}
            value={values.cwd ?? ""}
            onChange={(value) => update("cwd", value || null)}
            disabled={locked}
          />
          {detail?.("cwd")}
        </div>
        <div className="profile-field">
          <TextArea
            label="指令"
            value={values.instructions}
            onChange={(value) => update("instructions", value)}
            rows={5}
            maxLength={8192}
            isDisabled={locked}
          />
          {detail?.("instructions")}
        </div>
      </section>
      <section
        className="profile-field-group"
        hidden={hidden === "all" || hidden === "capabilities"}
        aria-label="插件与 Skill"
      >
        {headings && <h2>插件与 Skill</h2>}
        <CapabilityList
          label="插件"
          choices={plugins}
          value={values.plugins}
          locked={locked}
          change={(value) => update("plugins", value)}
        />
        {detail?.("plugins")}
        <CapabilityList
          label="Skill"
          choices={skills?.map((id) => ({ id, available: true }))}
          value={values.skills}
          locked={locked}
          change={(value) => update("skills", value)}
        />
        {detail?.("skills")}
      </section>
      {modelPicker && (
        <ModelPicker
          connection={connection}
          ui={ui}
          disabled={locked}
          currentModel={values.model}
          close={() => setModelPicker(false)}
          choose={async (item) => {
            update("model", modelKey(item));
            setModelPicker(false);
          }}
        />
      )}
    </div>
  );
}

function CapabilityList({
  label,
  choices,
  value,
  locked,
  change,
}: {
  label: string;
  choices?: readonly { id: string; available: boolean }[];
  value: readonly string[] | null;
  locked: boolean;
  change(next: readonly string[] | null): void;
}) {
  const [name, setName] = useState("");
  const settings = new Map(choices?.map((item) => [item.id, item.available]));
  const selected =
    value ?? (choices ?? []).filter(({ available }) => available).map(({ id }) => id);
  const rows = [...new Set([...settings.keys(), ...selected])];
  const id = name.trim();
  const canAdd =
    /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(id) &&
    !["prototype", "constructor", "__proto__"].includes(id) &&
    !selected.includes(id) &&
    selected.length < 64;
  return (
    <div className="profile-capabilities">
      <div className="profile-section-heading">
        <h3>{label}</h3>
        <Button
          label={value === null ? "跟随主机" : "恢复跟随主机"}
          className="profile-control"
          variant="ghost"
          isDisabled={locked || value === null}
          onClick={() => change(null)}
        />
      </div>
      {rows.map((item) => (
        <label key={item} className="profile-check-line">
          <input
            type="checkbox"
            checked={selected.includes(item)}
            disabled={locked || (!selected.includes(item) && selected.length >= 64)}
            onChange={(event) =>
              change(
                event.target.checked ? [...selected, item] : selected.filter((id) => id !== item),
              )
            }
          />
          <span className="profile-mono">{item}</span>
          {choices && settings.get(item) !== true && (
            <span className="profile-mark" data-tone="warning">
              当前不可用
            </span>
          )}
        </label>
      ))}
      <div className="profile-row">
        <TextInput
          controlClassName="profile-control"
          label={`添加 ${label} ID`}
          value={name}
          onChange={(value) => setName(value.slice(0, 128))}
          isDisabled={locked}
        />
        <Button
          label="添加"
          variant="ghost"
          className="profile-control"
          isDisabled={locked || !canAdd}
          onClick={() => {
            change([...selected, id]);
            setName("");
          }}
        />
      </div>
    </div>
  );
}
