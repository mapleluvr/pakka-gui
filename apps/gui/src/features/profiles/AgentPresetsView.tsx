import { useEffect, useState } from "react";
import { Button } from "@astryxdesign/core/Button";
import { Dialog } from "@astryxdesign/core/Dialog";
import { Layout, LayoutContent, LayoutFooter, LayoutHeader } from "@astryxdesign/core/Layout";
import { TextArea } from "@astryxdesign/core/TextArea";
import { TextInput } from "@astryxdesign/core/TextInput";
import {
  decodePresetChange,
  decodeProfileValues,
  presetIntent,
  profileOverrides,
  type PresetCatalog,
  type PresetEdit,
  type PresetRow,
  type ProfileField,
  type ProfileValues,
} from "@pakka/protocol/webui";
import type { UiViewProps } from "@pakka/webui-sdk";
import {
  describeFailure,
  requestSignal,
  type PakkaConnection,
} from "../../integrations/pakka/connection.js";
import {
  ProfileFields,
  ProfileTabs,
  blankValues,
  fieldLabels,
  useNarrowProfile,
} from "./ProfileFields.js";
import { PresetFileDialog, nameKey } from "./PresetFileDialog.js";
import {
  profileKey,
  readProfileDraft,
  storeProfileDraft,
  useProfileMutation,
} from "./profileState.js";
import { setPresetStatus } from "./presetStatus.js";
import "./profiles.css";
import { CapabilityNotice } from "../../ui/CapabilityNotice.js";

type Draft = Readonly<{
  id: string;
  revision: number;
  name: string;
  description: string;
  values: ProfileValues;
}>;
function decodeDraft(value: unknown): Draft {
  if (
    !value ||
    typeof value !== "object" ||
    !("id" in value) ||
    typeof value.id !== "string" ||
    !("revision" in value) ||
    typeof value.revision !== "number" ||
    !Number.isSafeInteger(value.revision) ||
    value.revision < 0 ||
    !("name" in value) ||
    typeof value.name !== "string" ||
    !("description" in value) ||
    typeof value.description !== "string" ||
    !("values" in value)
  )
    throw new Error("无效的 Preset 草稿");
  return {
    id: value.id,
    revision: value.revision,
    name: value.name,
    description: value.description,
    values: decodeProfileValues(value.values),
  };
}
const fromRow = ({ id, revision, name, description, values }: PresetRow): Draft => ({
  id,
  revision,
  name,
  description,
  values,
});
const filters = [
  { id: "all", label: "全部" },
  { id: "used", label: "有引用" },
  { id: "forked", label: "来自 Fork" },
] as const;
const sections = [
  { id: "basic", label: "基础配置" },
  { id: "capabilities", label: "插件与 Skill" },
] as const;

export function AgentPresetsView({ ui, bindings: connection }: UiViewProps<PakkaConnection>) {
  const draftKey = profileKey(connection, "catalog-draft");
  const [catalog, setCatalog] = useState<PresetCatalog | null>(null);
  const [draft, setDraft] = useState(() => readProfileDraft(draftKey, decodeDraft));
  const [selection, select] = useState<string | null>(() => draft?.id ?? null);
  const [detail, showDetail] = useState(!!draft);
  const [part, setPart] = useState<(typeof sections)[number]["id"]>("basic");
  const [filter, setFilter] = useState<(typeof filters)[number]["id"]>("all");
  const [search, setSearch] = useState("");
  const [next, setNext] = useState<string | null>(null);
  const [dialog, setDialog] = useState<"import" | "export" | "delete" | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [offline, setOffline] = useState(false);
  const { narrow, ref } = useNarrowProfile();
  const supported = connection.serviceFeatures.includes("agent-presets");
  const operationKey = profileKey(connection, "catalog-operation");
  const mutation = useProfileMutation(
    operationKey,
    ui,
    connection,
    decodePresetChange,
    async (change, signal) =>
      !!(await connection.services.request({ op: "agent-presets.write", change }, { signal })),
    async (original, signal) =>
      (await connection.services.request({ op: "agent-presets.lookup", original }, { signal }))
        .committed,
    (original) => {
      if (
        draft &&
        original.edits.some(
          (edit) =>
            (edit.kind === "create" || edit.kind === "update") &&
            edit.id === draft.id &&
            edit.name === draft.name.trim() &&
            edit.description === draft.description &&
            presetIntent(edit.values) === presetIntent(draft.values),
        )
      )
        store(null);
      setDialog(null);
      setNotice("Preset 目录修改已确认。");
      void refresh();
    },
  );
  const rows = catalog?.presets ?? [];
  const row = rows.find((item) => item.id === selection);
  const selectedDraft = draft?.id === selection ? draft : null;
  const form = selectedDraft ?? (row && fromRow(row));
  const dirty = !!draft;
  const locked = !!mutation.pending || mutation.busy;
  const stale = !!draft?.revision && !!catalog && (!row || draft.revision !== row.revision);
  const name = form?.name.trim() ?? "";
  const duplicate = rows.some(
    (item) => item.id !== selection && nameKey(item.name) === nameKey(name),
  );
  const writable = !!catalog?.canManage && !offline && !locked;
  const filtered = rows.filter(
    (item) =>
      (filter === "all" || (filter === "used" ? item.references > 0 : item.fromFork)) &&
      search
        .trim()
        .toLowerCase()
        .split(/\s+/u)
        .every((term) =>
          [item.name, item.description, item.values.model, item.values.cwd]
            .join(" ")
            .toLowerCase()
            .includes(term),
        ),
  );

  let emptyMessage = "正在读取目录…";
  if (catalog)
    emptyMessage =
      search || filter !== "all" ? "没有匹配的 Preset。" : "此主机尚未创建全局 Preset。";
  let hiddenFields: "none" | "basic" | "capabilities" = "none";
  if (narrow) hiddenFields = part === "basic" ? "capabilities" : "basic";

  async function refresh(signal = requestSignal(ui.signal, connection)) {
    try {
      const { catalog: updated } = await connection.services.request(
        { op: "agent-presets.read" },
        { signal },
      );
      if (signal.aborted) return;
      setCatalog(updated);
      setError("");
      setOffline(false);
      select((selected) => selected ?? updated.presets[0]?.id ?? null);
    } catch (reason) {
      if (!signal.aborted) {
        setError(describeFailure(reason, "read"));
        setOffline(true);
      }
    }
  }
  useEffect(() => {
    if (!supported) return;
    const controller = new AbortController();
    void refresh(AbortSignal.any([controller.signal, requestSignal(ui.signal, connection)]));
    return () => controller.abort();
  }, [ui, connection, supported]);
  useEffect(
    () => setPresetStatus(connection, { hasDraft: dirty, hasPending: !!mutation.pending }),
    [connection, dirty, mutation.pending],
  );
  function store(value: Draft | null) {
    setDraft(value);
    storeProfileDraft(draftKey, value);
  }
  function open(id: string) {
    if (id !== selection && dirty) {
      setNext(id);
      return;
    }
    select(id);
    setPart("basic");
    showDetail(true);
    setNotice("");
  }
  function create(copy?: PresetRow) {
    const id = crypto.randomUUID();
    const base = copy ? `${copy.name.slice(0, 91)} 副本` : "";
    const name = base && rows.some((item) => nameKey(item.name) === nameKey(base)) ? "" : base;
    store({
      id,
      revision: 0,
      name,
      description: copy?.description ?? "",
      values: copy?.values ?? blankValues,
    });
    select(id);
    setPart("basic");
    showDetail(true);
    setNotice("");
  }
  function edit(next: Draft) {
    if (locked) return;
    store(row && presetIntent(next) === presetIntent(fromRow(row)) ? null : next);
  }
  async function apply(edits: readonly PresetEdit[]) {
    if (!writable || !(await mutation.run({ edits, requestId: crypto.randomUUID() }))) return false;
    setNotice("Preset 目录已更新。");
    await refresh();
    return true;
  }
  async function save() {
    if (!form || !name || duplicate || stale) return;
    const fields = { id: form.id, name, description: form.description, values: form.values };
    const saved = await apply([
      form.revision
        ? { kind: "update", expectedRevision: form.revision, ...fields }
        : { kind: "create", ...fields },
    ]);
    if (saved) store(null);
  }
  async function remove() {
    if (!row) return;
    if (await apply([{ kind: "delete", id: row.id, expectedRevision: row.revision }])) {
      select(null);
      showDetail(false);
      setDialog(null);
      await refresh();
    }
  }
  const changed = row && form ? profileOverrides(row.values, form.values) : [];
  return (
    <section ref={ref} className="profile-page" data-narrow={narrow} aria-label="Agent Presets">
      <header className="profile-heading">
        <div>
          <p className="profile-eyebrow">主机设置</p>
          <h1>Agent Presets</h1>
        </div>
        {supported && (!narrow || !detail) && (
          <div className="profile-actions">
            <Button
              label="导入 JSON"
              variant="ghost"
              className="profile-control"
              isDisabled={!writable || dirty}
              onClick={() => setDialog("import")}
            />
            <Button
              label="导出 JSON"
              variant="ghost"
              className="profile-control"
              isDisabled={!rows.length}
              onClick={() => setDialog("export")}
            />
            <Button
              label="新建 Preset"
              className="profile-control"
              isDisabled={!writable || dirty}
              onClick={() => create()}
            />
          </div>
        )}
      </header>
      {!supported && <CapabilityNotice ui={ui} connection={connection} capability="Agent Presets 管理" feature="agent-presets" returnTo={{ plugin: "agent-presets", view: "catalog" }} />}
      {supported && (
        <>
          {narrow && detail && (
            <div className="profile-bar">
              <Button
                label="返回列表"
                variant="ghost"
                className="profile-control"
                onClick={() => showDetail(false)}
              />
              <ProfileTabs<(typeof sections)[number]["id"]>
                options={sections}
                value={part}
                select={setPart}
              />
            </div>
          )}
          {(error || mutation.error || notice) && (
            <div className="profile-feedback" role="status">
              <span>
                {error || mutation.error || notice}
                {offline && dirty ? "，草稿已保留。" : ""}
              </span>
              {error && <Button label="重新读取" variant="ghost" onClick={() => void refresh()} />}
            </div>
          )}
          {next && (
            <div className="profile-banner" data-tone="warning" role="status">
              <span>当前 Preset 有未保存修改。</span>
              <Button
                label="继续编辑"
                variant="ghost"
                className="profile-control"
                onClick={() => {
                  setNext(null);
                  showDetail(true);
                }}
              />
              <Button
                label="放弃草稿并切换"
                variant="ghost"
                className="profile-control"
                isDisabled={locked}
                onClick={() => {
                  store(null);
                  select(next);
                  setNext(null);
                  showDetail(true);
                  setPart("basic");
                }}
              />
            </div>
          )}
          <div className="profile-catalog">
            <aside className="profile-directory" aria-label="Preset 目录" hidden={narrow && detail}>
              <TextInput
                controlClassName="profile-control"
                label="搜索 Preset"
                value={search}
                onChange={setSearch}
                placeholder="名称、模型、简介或目录"
              />
              <ProfileTabs<(typeof filters)[number]["id"]>
                options={filters}
                value={filter}
                select={setFilter}
              />
              <div className="profile-preset-list">
                {draft?.revision === 0 && (
                  <button
                    type="button"
                    className="profile-list-item"
                    aria-current={selection === draft.id}
                    onClick={() => open(draft.id)}
                  >
                    <span>{draft.name || "新 Preset"}</span>
                    <span className="profile-mark" data-tone="info">
                      草稿
                    </span>
                  </button>
                )}
                {filtered.map((item) => (
                  <button
                    type="button"
                    className="profile-list-item"
                    key={item.id}
                    aria-current={selection === item.id}
                    onClick={() => open(item.id)}
                  >
                    <span className="profile-list-name">{item.name}</span>
                    <span className="profile-mono">v{item.revision}</span>
                    <span className="profile-list-model profile-mono">
                      {item.values.model.split("/").at(-1) || "主机默认"}
                    </span>
                    {draft?.id === item.id ? (
                      <span className="profile-mark" data-tone="info">
                        草稿
                      </span>
                    ) : (
                      <span className="profile-mono" title="已加载的引用对话">
                        {item.references} 引用
                      </span>
                    )}
                  </button>
                ))}
                {!filtered.length && !(draft?.revision === 0) && (
                  <p className="muted">{emptyMessage}</p>
                )}
              </div>
            </aside>
            <div className="profile-detail" hidden={narrow && !detail}>
              {form && (
                <>
                  <div className="profile-section-heading">
                    <h2>
                      {row?.name ?? "新建 Preset"}{" "}
                      {row && <span className="profile-mono">v{row.revision}</span>}
                    </h2>
                    {row && (
                      <div className="profile-actions">
                        <Button
                          label="导出 JSON"
                          variant="ghost"
                          className="profile-control"
                          onClick={() => setDialog("export")}
                        />
                        <Button
                          label="复制"
                          variant="ghost"
                          className="profile-control"
                          isDisabled={!writable || dirty}
                          onClick={() => create(row)}
                        />
                        <Button
                          label="删除"
                          variant="ghost"
                          className="profile-control"
                          isDisabled={!writable || dirty}
                          onClick={() => setDialog("delete")}
                        />
                      </div>
                    )}
                  </div>
                  <div className="profile-fields" hidden={narrow && part !== "basic"}>
                    <TextInput
                      controlClassName="profile-control"
                      label="名称"
                      value={form.name}
                      isDisabled={locked}
                      onChange={(name) => edit({ ...form, name: name.slice(0, 96) })}
                    />
                    {duplicate && (
                      <p className="error-text" role="alert">
                        此名称已被使用。
                      </p>
                    )}
                    <TextArea
                      label="简介"
                      value={form.description}
                      rows={2}
                      maxLength={512}
                      isDisabled={locked}
                      onChange={(description) => edit({ ...form, description })}
                    />
                  </div>
                  {stale && (
                    <div className="profile-banner" role="status" data-tone="warning">
                      目录中的版本已更新。请核对并撤销旧草稿后再编辑。
                    </div>
                  )}
                  <ProfileFields
                    key={form.id}
                    ui={ui}
                    connection={connection}
                    values={form.values}
                    locked={locked}
                    hidden={hiddenFields}
                    update={<F extends ProfileField>(field: F, value: ProfileValues[F]) =>
                      edit({ ...form, values: { ...form.values, [field]: value } })
                    }
                    detail={(field) =>
                      changed.includes(field) && (
                        <span className="profile-mark" data-tone="info">
                          {fieldLabels[field]}草稿
                        </span>
                      )
                    }
                  />
                </>
              )}
            </div>
          </div>
          {(dirty || mutation.pending) && (
            <footer className="profile-dock">
              {mutation.pending ? (
                <>
                  <span>
                    {mutation.pending === "unreadable"
                      ? "保存记录暂不可读"
                      : mutation.recovery === "checking"
                        ? "正在确认保存结果…"
                        : "暂时无法确认保存结果"}
                  </span>
                  <Button
                    label="检查保存结果"
                    className="profile-control"
                    isDisabled={mutation.busy || mutation.pending === "unreadable"}
                    onClick={() => void mutation.run()}
                  />
                </>
              ) : (
                <>
                  <span>
                    {offline
                      ? "离线草稿"
                      : `${changed.length ? `${changed.length} 项字段修改` : "尚未保存"}`}
                  </span>
                  <Button
                    label="撤销"
                    variant="ghost"
                    className="profile-control"
                    onClick={() => {
                      if (!draft?.revision) {
                        select(null);
                        showDetail(false);
                      }
                      store(null);
                      setNext(null);
                    }}
                  />
                  <Button
                    label="保存 Preset"
                    className="profile-control"
                    isDisabled={!writable || !name || duplicate || stale}
                    onClick={() => void save()}
                  />
                </>
              )}
            </footer>
          )}
        </>
      )}
      {!mutation.pending && dialog === "delete" && row && (
        <Dialog
          className="gui-modal"
          isOpen
          onOpenChange={(open) => {
            if (!open && !locked) setDialog(null);
          }}
          aria-label="删除 Preset"
          width="min(520px, calc(100vw - 24px))"
        >
          <Layout
            header={
              <LayoutHeader>
                <h2>删除 {row.name}</h2>
              </LayoutHeader>
            }
            content={
              <LayoutContent label="删除影响" className="profile-dialog-content">
                <div className="profile-dialog-flow">
                  <p>已引用的对话保留已保存配置，并转为独立 Fork。</p>
                  {row.references > 0 && (
                    <p className="profile-mark" data-tone="warning">
                      已加载对话中有 {row.references} 条引用
                    </p>
                  )}
                  {mutation.error && <p role="alert">{mutation.error}</p>}
                </div>
              </LayoutContent>
            }
            footer={
              <LayoutFooter>
                <div className="profile-actions">
                  <Button
                    label="取消"
                    variant="ghost"
                    className="profile-control"
                    isDisabled={mutation.busy}
                    onClick={() => setDialog(null)}
                  />
                  <Button
                    label="删除 Preset"
                    className="profile-control"
                    isDisabled={!writable}
                    onClick={() => void remove()}
                  />
                </div>
              </LayoutFooter>
            }
          />
        </Dialog>
      )}
      {!mutation.pending && (dialog === "import" || dialog === "export") && (
        <PresetFileDialog
          operation={dialog}
          presets={rows}
          selected={row}
          importEdits={apply}
          close={() => setDialog(null)}
          ui={ui}
          connection={connection}
          busy={locked}
          error={mutation.error}
        />
      )}
    </section>
  );
}
