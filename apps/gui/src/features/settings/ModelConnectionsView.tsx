import { Selector } from "@astryxdesign/core/Selector";
import { useEffect, useRef, useState } from "react";
import type { UiViewProps } from "@pakka/webui-sdk";
import type { ModelConfigurationView } from "@pakka/protocol/webui";
import type { PakkaConnection } from "../../integrations/pakka/connection.js";
import { useModelConnections } from "./useModelConnections.js";
import { useConnectionCatalog } from "./useConnectionCatalog.js";
import {
  Compatibility,
  ModelParameters,
  TextField,
  type ModelForm,
} from "./ModelParameters.js";
import { ProtocolField, protocolLabel } from "./ProtocolField.js";
import {
  applyFields,
  managed,
  publicEdit,
  publicValue,
  record,
  editField,
  fieldControls,
  discardField,
  valueAt,
} from "./modelFields.js";
import {
  labels,
  locate,
  modelLayer,
  newProvider,
  prepareDraft,
  savedTarget,
  type Draft,
  type Target,
} from "./connectionDraft.js";
import { regularLeaf } from "./nativeRows.js";
import { checkNativeText } from "./nativeFieldValues.js";
import { AdvancedModelFields } from "./AdvancedModelFields.js";
import { ModelReferenceSearch } from "./ModelReferenceSearch.js";
import {
  applyReference,
  undoReference,
  type ReferenceUndo,
} from "./modelReferenceDraft.js";
import { ModelDefaults, ProviderOverview } from "./ProviderOverview.js";
import { useAccounts, accountLabel } from "./providerAccounts.js";
import { ProviderAuthentication } from "./ProviderAuthentication.js";
import { useFocusReturn } from "../../ui/useFocusReturn.js";
import "./model-connections.css";
import "./provider-directory.css";

const retained = new WeakMap<PakkaConnection, Draft>();
const describe = (e: unknown) =>
  e instanceof Error ? e.message : "请检查输入。";
type Control = ReturnType<typeof useModelConnections>;
export function ModelConnectionsView(props: UiViewProps<PakkaConnection>) {
  const state = useModelConnections(props.ui, props.bindings);
  return (
    <section className="flow model-settings">
      <header className="feature-heading">
        <div className="flow compact">
          <p className="eyebrow">实例设置</p>
          <h1>提供商与模型</h1>
        </div>
        <div className="actions">
          <button
            type="button"
            disabled={state.busy}
            onClick={() => void state.refresh(false)}
          >
            重新读取配置
          </button>
          <button
            type="button"
            disabled={state.busy || !!state.pending}
            onClick={() => void state.refresh(true)}
          >
            重载已保存配置
          </button>
        </div>
      </header>
      <p className="muted">
        管理本实例的提供商与模型。在对话里选用模型，在个人设置里选择新对话的默认模型。
      </p>
      {(!state.view || state.pageFeedback) && state.error && (
        <p className="error-text" role="alert">
          {state.error}
        </p>
      )}
      {(!state.view || state.pageFeedback) && state.message && (
        <p role="status">{state.message}</p>
      )}
      {state.pending && (
        <section className="surface flow compact">
          <p>
            {state.pending === "unreadable"
              ? "原请求记录不可读，请保留本地记录。"
              : `原保存 ${state.pending.requestId} 尚待核对；不会重新提交。`}
          </p>
          <button
            type="button"
            disabled={state.busy || state.pending === "unreadable"}
            onClick={() => void state.lookup()}
          >
            查看这次保存结果
          </button>
        </section>
      )}
      {state.view ? (
        <ConnectionEditor {...props} view={state.view} state={state} />
      ) : (
        !state.error && <p role="status">正在读取配置…</p>
      )}
    </section>
  );
}
function ConnectionEditor({
  ui,
  bindings,
  view,
  state,
}: UiViewProps<PakkaConnection> & {
  view: ModelConfigurationView;
  state: Control;
}) {
  const providers = record(view.document.providers),
    first =
      Object.keys(providers)[0] ??
      (bindings.serviceFeatures.includes("provider-accounts") ? "openai" : "");
  const [accountEpoch, tickAccounts] = useState(0),
    [directoryEpoch, tickDirectory] = useState(0);
  const accounts = useAccounts(bindings, state.epoch + accountEpoch);
  const [target, setTarget] = useState<Target>(
    () =>
      retained.get(bindings)?.target ?? {
        layer: first ? "provider" : "new-provider",
        provider: first ?? "",
        model: "",
      },
  );
  const [draft, setDraft] = useState<Draft | null>(
    () => retained.get(bindings) ?? null,
  );
  const [search, setSearch] = useState(""),
    [compatFilter, setCompatFilter] = useState(""),
    [mobileList, setMobileList] = useState(!draft),
    [error, setError] = useState(""),
    [next, setNext] = useState<Target | null>(null),
    [reset, setReset] = useState(0);
  const [referenceUndo, setReferenceUndo] = useState<ReferenceUndo | null>(
    null,
  );
  const [referenceMessage, setReferenceMessage] = useState("");
  const panel = useRef<HTMLHeadingElement>(null),
    nav = useRef<HTMLInputElement>(null),
    draftGuard = useRef<HTMLDivElement>(null);
  const { captureFocus: captureDraftGuardFocus, restoreFocus: restoreDraftGuardFocus } =
    useFocusReturn({
      open: false,
      fallback: panel,
      restoreOnUnmount: false,
    });
  useEffect(() => {
    if (!next) return;
    const target =
      draftGuard.current?.querySelector<HTMLElement>("button:not(:disabled)") ??
      draftGuard.current;
    target?.focus({ preventScroll: true });
  }, [next]);
  // Keep path resolution on the original document until the draft is explicitly discarded.
  const base = draft?.base ?? view,
    changes = draft?.changes ?? [],
    controls = fieldControls(draft ?? { changes }),
    ctx = locate(base, target),
    { layer, provider, model } = target;
  const account = accounts.rows.find((p) => p.id === provider.trim()),
    builtin = account?.builtin ?? false;
  const create = newProvider(layer),
    isModel = modelLayer(layer),
    isOverride = layer === "override" || layer === "new-override";
  const currentDraft: Draft = draft ?? { target, base, changes };
  const readBase =
    layer === "new-definition" || layer === "new-override" || create
      ? undefined
      : ctx.base;
  const data = applyFields(readBase, changes);
  const stale = base.version !== view.version,
    locked = state.busy || !!state.pending,
    missing =
      !create &&
      ((!Object.hasOwn(ctx.providers, provider) &&
        !(
          builtin && ["provider", "connection", "new-override"].includes(layer)
        )) ||
        (layer === "definition" && ctx.matches.length !== 1) ||
        (layer === "override" && ctx.base === undefined));
  const catalog = useConnectionCatalog(
    bindings,
    ui,
    provider.trim(),
    "",
    state.epoch + directoryEpoch,
  );
  const rows =
      catalog?.models.filter((m) => m.provider === provider.trim()) ?? [],
    matches = rows.filter((m) => m.id === model.trim()),
    item = matches.find((m) => m.type === "chat");
  const nonChat =
    isModel &&
    ((matches.length > 0 && !item) ||
      (data.type !== undefined && data.type !== "chat"));
  const apis = rows.filter((m) => m.type === "chat").map((m) => m.api);
  const api = isOverride
    ? (item?.api ?? "")
    : String(
        data.api ?? (isModel ? ctx.config.api : undefined) ?? item?.api ?? "",
      );
  const overrides = record(ctx.config.modelOverrides);
  function retain(value: Draft | null) {
    setDraft(value);
    if (value) retained.set(bindings, value);
    else retained.delete(bindings);
  }
  function open(t: Target) {
    retain(null);
    setTarget(t);
    setMobileList(false);
    setError("");
    setNext(null);
    setCompatFilter("");
    setReferenceUndo(null);
    setReferenceMessage("");
    setReset((n) => n + 1);
    requestAnimationFrame(() => panel.current?.focus());
  }
  function navigate(t: Target) {
    state.clearFeedback();
    if (draft) {
      captureDraftGuardFocus();
      setNext(t);
      setMobileList(false);
    } else open(t);
  }
  function changeTarget(key: "model" | "provider", v: string) {
    state.clearFeedback();
    setReferenceUndo(null);
    setReferenceMessage("");
    const t = { ...target, [key]: v };
    setTarget(t);
    retain({ ...currentDraft, target: t });
    setError("");
  }
  useEffect(() => {
    if (
      draft &&
      state.receipt?.state === "saved" &&
      state.receipt.requestId === draft.requestId &&
      !state.busy
    ) {
      open(savedTarget(draft.target));
    }
  }, [state.busy, state.receipt, draft]);
  useEffect(() => {
    if (!draft) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [!!draft]);
  const compatApi = !isModel && compatFilter ? compatFilter : api;
  const form: ModelForm = {
    regular: (p) => {
      const c = controls.find(
        (c) => JSON.stringify(c.path) === JSON.stringify(p),
      );
      return regularLeaf(
        { provider: !isModel, nonChat, compatApi },
        p,
        valueAt(data, p),
        c,
      );
    },
    value: (p) => valueAt(data, p),
    change: (p) =>
      controls.find((c) => JSON.stringify(c.path) === JSON.stringify(p)),
    protected: (p) => managed(base, [...ctx.path, ...p]),
    set: (p, v, text, problem) => {
      state.clearFeedback();
      try {
        const full = [...ctx.path, ...p];
        if (text !== undefined)
          checkNativeText(
            full,
            v && typeof v === "object" ? "json" : "text",
            text,
          );
        try {
          if (create || layer.startsWith("new-")) {
            if (managed(base, full)) throw Error("此字段或其子项由宿主管理。");
            publicValue(full, v);
          } else {
            publicEdit(
              base,
              v === undefined
                ? { path: full, remove: true }
                : { path: full, value: v },
            );
          }
        } catch (e) {
          if (
            p.at(-1) === "baseUrl" &&
            String(describe(e)).startsWith("请输入")
          )
            problem = describe(e);
          else throw e;
        }
        const fields = editField(
          currentDraft,
          { path: p, value: v, text, error: problem },
          valueAt(readBase, p),
        );
        retain(
          fields.changes.length ||
            fields.inputs?.length ||
            create ||
            layer.startsWith("new-")
            ? { ...currentDraft, ...fields }
            : null,
        );
        setError("");
      } catch (e) {
        setError(describe(e));
      }
    },
  };
  let issue = "",
    editCount = 0;
  if (draft)
    try {
      editCount = prepareDraft(currentDraft, catalog, builtin).length;
    } catch (e) {
      issue = describe(e);
    }
  const save = (validateOnly: boolean) => {
    try {
      if (stale || !draft) return;
      void state.save(
        base.version,
        prepareDraft(draft, catalog, builtin),
        validateOnly,
        (id) => retain({ ...draft, requestId: id }),
      );
    } catch (e) {
      setError(describe(e));
    }
  };
  const collision =
    create && provider.trim() && Object.hasOwn(providers, provider.trim());
  const overrideChoices = rows.filter(
    (m) =>
      m.type === "chat" &&
      !Object.hasOwn(overrides, m.id) &&
      !ctx.models.some((v) => record(v).id === m.id),
  );
  const targetFor = (layer: Target["layer"], id = ""): Target => ({
    provider,
    model: id,
    layer,
  });
  const allIds = [
    ...new Set([...Object.keys(providers), ...accounts.rows.map((p) => p.id)]),
  ];
  const accountsById = new Map(accounts.rows.map((p) => [p.id, p]));
  const visibleProviders = allIds.filter((id) =>
    `${id} ${record(providers[id]).name ?? ""} ${accountsById.get(id)?.name ?? ""}`
      .toLowerCase()
      .includes(search.toLowerCase()),
  );
  const protos = (name: string) =>
    !form.regular(["api"]) ? (
      <small>{name}：见原生参数</small>
    ) : (
      <ProtocolField
        label={name}
        value={String(data.api ?? "")}
        apis={apis}
        disabled={form.protected(["api"])}
        onChange={(v) => form.set(["api"], v || undefined)}
      />
    );
  return (
    <div className="connection-layout" data-list={mobileList}>
      <aside
        className="connection-nav surface flow compact"
        aria-label="提供商列表"
      >
        <h2>提供商</h2>
        {mobileList && draft && (
          <button
            type="button"
            className="resume-mobile"
            onClick={() => {
              setMobileList(false);
              requestAnimationFrame(() => panel.current?.focus());
            }}
          >
            继续编辑草稿 · {provider || "新提供商"}
          </button>
        )}
        <button
          type="button"
          className="primary-action"
          disabled={locked}
          onClick={() =>
            navigate({ layer: "new-provider", provider: "", model: "" })
          }
        >
          新建自定义提供商
        </button>
        {accounts.issue && <small role="alert">{accounts.issue}</small>}
        <label className="field">
          搜索提供商
          <input
            ref={nav}
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </label>
        <div className="connection-list provider-navigation">
          {[false, true].map((native) => {
            const ids = visibleProviders.filter(
              (id) => Boolean(accountsById.get(id)?.builtin) === native,
            );
            return (
              !!ids.length && (
                <section key={String(native)}>
                  <h3>{native ? "Pi 内置" : "自定义"}</h3>
                  {ids.map((id) => {
                    const p = accountsById.get(id);
                    return (
                      <button
                        type="button"
                        key={id}
                        aria-label={id}
                        aria-pressed={!create && provider === id}
                        disabled={locked}
                        onClick={() =>
                          layer === "provider" && provider === id
                            ? setMobileList(false)
                            : navigate({
                                provider: id,
                                model: "",
                                layer: "provider",
                              })
                        }
                      >
                        <strong>
                          {String(record(providers[id]).name ?? p?.name ?? id)}
                        </strong>
                        {p?.builtin && <small>{accountLabel(p)}</small>}
                      </button>
                    );
                  })}
                </section>
              )
            );
          })}
        </div>
        {!visibleProviders.length && (
          <small className="muted">
            {search ? "未找到匹配的提供商。" : "尚未配置提供商。"}
          </small>
        )}
        {view.load !== "ready" && <small>配置尚未加载。</small>}
      </aside>
      <section className="connection-detail flow">
        <button
          type="button"
          className="back-list"
          disabled={locked}
          onClick={() => {
            setMobileList(true);
            requestAnimationFrame(() => nav.current?.focus());
          }}
        >
          返回提供商列表{draft ? "（保留草稿）" : ""}
        </button>
        {layer === "provider" ? (
          <ProviderOverview
            key={provider}
            provider={provider}
            account={account}
            c={bindings}
            config={ctx.config}
            managedRows={
              new Set(
                base.protectedPaths
                  .filter(
                    (path) =>
                      path[0] === "providers" &&
                      path[1] === provider &&
                      path[2] === "models" &&
                      typeof path[3] === "number",
                  )
                  .map((path) => Number(path[3])),
              )
            }
            rows={rows}
            catalogReady={catalog?.ready}
            locked={locked}
            select={(l, id = "") =>
              navigate(
                l === "new-provider"
                  ? { layer: l, provider: "", model: "" }
                  : targetFor(l, id),
              )
            }
            changed={() => tickAccounts((n) => n + 1)}
            updated={() => tickDirectory((n) => n + 1)}
          />
        ) : (
          <>
            <div
              className="connection-savebar"
              role="group"
              aria-label="配置保存"
            >
              <div className="connection-save-status">
                <strong>
                  {isModel ? "模型配置" : "提供商配置"} ·{" "}
                  {isModel
                    ? `${provider} / ${model || "新模型"}`
                    : provider || "新提供商"}
                </strong>
                <small role="status">
                  {state.busy
                    ? "正在处理配置…"
                    : state.pending
                      ? "保存结果待确认，请查看这次保存结果。"
                      : (!state.pageFeedback && state.message) ||
                        (draft
                          ? changes.length ||
                            currentDraft.inputs?.some((i) => i.error) ||
                            layer.startsWith("new-")
                            ? "有未保存的修改"
                            : "没有待保存的配置变化"
                          : create || layer.startsWith("new-")
                            ? "填写后保存"
                            : "没有未保存的修改")}
                </small>
                {((!state.pageFeedback && state.error) || error) && (
                  <small role="alert" className="error-text">
                    {(!state.pageFeedback && state.error) || error}
                  </small>
                )}
                {issue && <small>{issue}</small>}
                {stale && <small>配置版本已变化，请复核当前修改。</small>}
                {missing && <small>此对象已不可编辑，请重新选择。</small>}
              </div>
              <div className="actions">
                {state.pending && (
                  <button
                    type="button"
                    disabled={state.busy || state.pending === "unreadable"}
                    onClick={() => void state.lookup()}
                  >
                    核对保存结果
                  </button>
                )}
                <button
                  type="button"
                  disabled={locked || !draft || !!next}
                  onClick={() =>
                    open(
                      create || layer.startsWith("new-")
                        ? {
                            ...target,
                            provider: create ? "" : provider,
                            model: "",
                          }
                        : target,
                    )
                  }
                >
                  撤销修改
                </button>
                <button
                  type="button"
                  className="primary-action"
                  disabled={locked || !editCount || stale || missing || !!next}
                  onClick={() => save(false)}
                >
                  {layer === "new-provider"
                    ? "创建提供商"
                    : isModel
                      ? "保存模型配置"
                      : "保存提供商配置"}
                </button>
              </div>
            </div>
            <div className="surface flow">
              <header className="connection-editor-heading">
                <div className="connection-editor-identity">
                  <p className="eyebrow">{create ? "实例提供商" : provider}</p>
                  <h2 tabIndex={-1} ref={panel}>
                    {labels[layer]}
                  </h2>
                  {isModel && model && <strong>{model}</strong>}
                </div>
                {isModel &&
                  !nonChat &&
                  bindings.serviceFeatures.includes("model-reference") && (
                    <ModelReferenceSearch
                      key={JSON.stringify(target)}
                      ui={ui}
                      connection={bindings}
                      draft={currentDraft}
                      api={api}
                      disabled={
                        locked ||
                        !!next ||
                        stale ||
                        missing ||
                        (layer === "new-override" && !model)
                      }
                      onApply={(source, fields) => {
                        try {
                          const result = applyReference(
                            currentDraft,
                            source,
                            fields,
                          );
                          retain(result.draft);
                          setReferenceUndo(result.undo);
                          setReferenceMessage(
                            `已应用 ${fields.length} 项，尚未保存 · ${source.provider} / ${source.id}`,
                          );
                          state.clearFeedback();
                          setError("");
                          setReset((n) => n + 1);
                        } catch (reason) {
                          setError(describe(reason));
                        }
                      }}
                    />
                  )}
              </header>
              <p className="muted connection-purpose">
                {layer === "new-provider"
                  ? "连接自定义服务或代理。创建时一并添加首个模型，随后可继续配置模型参数或添加更多模型。"
                  : layer === "provider-override"
                    ? "为目录中的提供商设置连接地址，沿用目录模型的协议与已有认证。"
                    : isModel
                      ? "调整此模型的参数；留空的字段沿用提供商或目录设置。"
                      : "管理此提供商的连接与默认参数，选择下方模型可单独配置。"}{" "}
                保存会先校验配置，再自动重载；模型可用性以实际请求为准。
              </p>
              {create && (
                <small className="muted">
                  API Key 与认证由 Pakka 主机配置；本页编辑连接地址和模型参数。
                </small>
              )}
              {layer === "connection" && builtin && (
                <div className="flow compact">
                  <small>如需连接代理，请为它使用独立 ID 和凭据。</small>
                  <button
                    type="button"
                    disabled={locked || stale || !!next}
                    onClick={() => {
                      const t: Target = {
                        layer: "new-provider",
                        provider: "",
                        model: "",
                      };
                      const changes: Draft["changes"] = [];
                      try {
                        for (const key of ["baseUrl", "api"] as const) {
                          const value = data[key];
                          if (typeof value === "string" && value) {
                            publicValue(["providers", "custom", key], value);
                            changes.push({ path: [key], value });
                          }
                        }
                      } catch (e) {
                        setError(describe(e));
                        return;
                      }
                      open(t);
                      retain({ target: t, base: view, changes });
                    }}
                  >
                    用此连接地址新建自定义提供商
                  </button>
                </div>
              )}
              {referenceMessage && (
                <div className="reference-applied">
                  <span role="status">{referenceMessage}</span>
                  {referenceUndo && (
                    <button
                      type="button"
                      disabled={locked || stale || missing || !!next}
                      onClick={() => {
                        try {
                          const result = undoReference(
                            currentDraft,
                            referenceUndo,
                          );
                          retain(result.draft);
                          setReferenceUndo(null);
                          setReferenceMessage(
                            result.kept
                              ? `已撤销应用，保留 ${result.kept} 项后续手改。`
                              : "已撤销这次应用。",
                          );
                          setReset((n) => n + 1);
                        } catch (reason) {
                          setError(describe(reason));
                        }
                      }}
                    >
                      撤销这次应用
                    </button>
                  )}
                </div>
              )}
              {next && (
                <div
                  className="draft-guard"
                  role="alert"
                  ref={draftGuard}
                  tabIndex={-1}
                >
                  <p>当前对象有未保存草稿。切换前请选择：</p>
                  <div className="actions">
                    <button
                      type="button"
                      onClick={() => {
                        setNext(null);
                        restoreDraftGuardFocus();
                      }}
                    >
                      保留草稿，继续编辑
                    </button>
                    <button type="button" onClick={() => open(next)}>
                      放弃草稿并切换
                    </button>
                  </div>
                </div>
              )}
              {stale && (
                <p role="alert">
                  配置版本已变化。草稿仍是原版本，不能直接保存；请复核后放弃旧草稿并按完整身份重新编辑。
                </p>
              )}
              {missing && (
                <p role="alert">
                  当前文档中目标缺失或身份不唯一，不能按旧位置编辑。
                </p>
              )}
              <fieldset
                className="flow editor-fields"
                disabled={locked || !!next || stale || missing}
                key={`${layer}:${reset}`}
              >
                {create && (
                  <>
                    <h3>连接信息</h3>
                    <label className="field">
                      提供商 ID
                      <input
                        aria-label="提供商 ID"
                        placeholder={
                          layer === "new-provider"
                            ? "例如 my-provider"
                            : "目录中的提供商 ID"
                        }
                        value={provider}
                        onChange={(e) =>
                          changeTarget("provider", e.target.value)
                        }
                      />
                    </label>
                    <small className="muted">
                      {layer === "new-provider"
                        ? "在 Pakka 中标识这个连接；模型会以此 ID 分组。"
                        : "使用目录中原有的完整 ID。"}
                    </small>
                    {layer === "new-provider" && (
                      <TextField
                        form={form}
                        path={["name"]}
                        label="提供商名称（可选）"
                        placeholder="留空时显示提供商 ID"
                      />
                    )}
                    {collision ? (
                      <button
                        onClick={() =>
                          navigate({
                            provider: provider.trim(),
                            model: "",
                            layer: "provider",
                          })
                        }
                      >
                        打开已配置提供商 {provider.trim()}
                      </button>
                    ) : layer === "new-provider" &&
                      (builtin || rows.length > 0) ? (
                      <button
                        onClick={() =>
                          navigate({
                            provider: provider.trim(),
                            model: "",
                            layer: "provider",
                          })
                        }
                      >
                        打开已有的内置提供商
                      </button>
                    ) : (
                      provider.trim() &&
                      catalog &&
                      (!catalog.ready ||
                        (layer === "provider-override" && !rows.length)) && (
                        <small className="muted">
                          {catalog.ready
                            ? "当前目录未找到该提供商。"
                            : "目录暂不可读，请核对提供商 ID。"}
                        </small>
                      )
                    )}
                  </>
                )}
                {layer === "connection" && (
                  <>
                    <button onClick={() => navigate(targetFor("provider"))}>
                      返回模型列表
                    </button>
                    {builtin && (
                      <p>
                        编辑内置连接可能产生意外影响。代理连接请新建独立提供商。
                      </p>
                    )}
                    {!builtin && account && (
                      <ProviderAuthentication
                        c={bindings}
                        p={account}
                        changed={() => tickAccounts((n) => n + 1)}
                        refresh={async () => {
                          tickDirectory((n) => n + 1);
                        }}
                      />
                    )}
                  </>
                )}
                {isModel && (
                  <button onClick={() => navigate(targetFor("provider"))}>
                    返回 {provider} 提供商设置
                  </button>
                )}
                {layer === "new-definition" ? (
                  <label className="field">
                    新增模型 ID
                    <input
                      value={model}
                      onChange={(e) => changeTarget("model", e.target.value)}
                    />
                  </label>
                ) : layer === "new-override" && !model ? (
                  <Selector
                    label="选择目录模型（完整 ID）"
                    value={model}
                    onChange={(value) => changeTarget("model", value)}
                    options={[
                      { value: "", label: "选择 chat 模型" },
                      ...(catalog?.ready
                        ? overrideChoices.map((m) => ({
                            value: m.id,
                            label: `${m.id} (${m.api})`,
                          }))
                        : []),
                    ]}
                    presentation="adaptive"
                    controlClassName="touch-control"
                  />
                ) : null}
                {isModel && catalog && !catalog.ready && (
                  <small className="muted">
                    {layer === "new-override"
                      ? "目录暂不可读，请重新读取配置后再选择模型。"
                      : "目录暂不可读，仍可编辑已保存的公开字段。"}
                  </small>
                )}
                {catalog?.ready &&
                  (layer === "definition" ||
                    layer === "override" ||
                    (layer === "new-override" && model)) &&
                  !matches.length && (
                    <small className="muted">当前目录未找到该模型。</small>
                  )}
                {layer === "new-override" &&
                  catalog?.ready &&
                  !overrideChoices.length && (
                    <small className="muted">
                      此提供商没有可添加覆盖的聊天模型。
                    </small>
                  )}
                {isOverride && item && (
                  <small className="muted">
                    目录模型协议：{protocolLabel(item.api)}
                  </small>
                )}
                {nonChat ? (
                  <p>非 chat 或未知类型，保留原配置，不使用聊天参数表单。</p>
                ) : (
                  <>
                    {!create && (
                      <TextField
                        form={form}
                        path={["name"]}
                        label={isModel ? "模型名称" : "提供商名称"}
                      />
                    )}
                    {!isOverride && (
                      <>
                        {layer !== "provider-override" &&
                          protos(
                            isModel
                              ? "模型级 API"
                              : create
                                ? "聊天协议"
                                : "新增模型的默认协议",
                          )}
                        <TextField
                          form={form}
                          path={["baseUrl"]}
                          label={isModel ? "模型 Base URL" : "Base URL"}
                          placeholder={
                            create ? "https://api.example.com/v1" : undefined
                          }
                        />
                        <small className="muted">
                          使用服务方提供的 API 基础地址；localhost 指 Pakka
                          所在机器。
                        </small>
                      </>
                    )}
                    {layer === "new-provider" && (
                      <section className="flow compact connection-first-model">
                        <h3>首个模型</h3>
                        <label className="field">
                          模型 ID
                          <input
                            aria-label="模型 ID"
                            placeholder="服务方提供的完整模型 ID"
                            value={model}
                            onChange={(e) =>
                              changeTarget("model", e.target.value)
                            }
                          />
                        </label>
                        <small className="muted">
                          与提供商一起保存，使用上方的协议和 Base
                          URL。创建后可查找模型配置、设置 Thinking
                          和上下文长度。
                        </small>
                      </section>
                    )}
                    {(!create || layer === "new-provider") && (
                      <Compatibility
                        form={form}
                        api={compatApi}
                        setFilter={setCompatFilter}
                        provider={!isModel}
                        apis={apis}
                      />
                    )}
                    {isModel && (
                      <>
                        <ModelDefaults
                          key={JSON.stringify(target)}
                          c={bindings}
                          builtin={builtin}
                          id={provider}
                          model={model}
                          item={item}
                          definition={!isOverride}
                        />
                        <ModelParameters form={form} api={api} />
                      </>
                    )}
                  </>
                )}
                {!create && !missing && (
                  <AdvancedModelFields
                    draft={currentDraft}
                    api={compatApi}
                    nonChat={nonChat}
                    path={ctx.path}
                    readBase={readBase}
                    data={data}
                    update={retain}
                    onChange={state.clearFeedback}
                  />
                )}
              </fieldset>
            </div>
            {draft && (
              <details className="surface connection-changes">
                <summary>查看待保存的修改（{changes.length} 项字段）</summary>

                <ul className="change-list">
                  {controls.map((c) => (
                    <li key={JSON.stringify(c.path)}>
                      <code>
                        {c.path
                          .map((part) =>
                            part === "baseUrl" ? "Base URL" : part,
                          )
                          .join(" / ")}{" "}
                        ·{" "}
                        {c.error
                          ? "待修正"
                          : !c.changed && !c.removal
                            ? "编辑输入（配置值未变）"
                            : valueAt(data, c.path) === undefined
                              ? c.removal === "local"
                                ? "移除本层配置"
                                : "恢复继承"
                              : `设置为 ${JSON.stringify(valueAt(data, c.path))}`}
                      </code>
                      <button
                        type="button"
                        disabled={locked}
                        onClick={() => {
                          const left = discardField(
                            draft,
                            c.path,
                            valueAt(readBase, c.path),
                          );
                          retain(
                            left.changes.length ||
                              left.inputs?.length ||
                              create ||
                              layer.startsWith("new-")
                              ? { ...draft, ...left }
                              : null,
                          );
                          setError("");
                        }}
                      >
                        撤下修改
                      </button>
                    </li>
                  ))}
                </ul>
                <div className="actions">
                  <button
                    type="button"
                    disabled={
                      locked || !editCount || stale || missing || !!next
                    }
                    onClick={() => save(true)}
                  >
                    校验配置
                  </button>
                </div>
              </details>
            )}
          </>
        )}
      </section>
    </div>
  );
}
