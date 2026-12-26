import { AlertDialog } from "@astryxdesign/core/AlertDialog";
import { Selector } from "@astryxdesign/core/Selector";
import { useContext, useEffect, useRef, useState } from "react";
import { Collapsible } from "@astryxdesign/core/Collapsible";
import { Button } from "@astryxdesign/core/Button";
import { MoreMenu } from "@astryxdesign/core/MoreMenu";
import { TextInput } from "@astryxdesign/core/TextInput";
import { ShellTopSlotContext } from "../../app/ShellTopBar.js";
import { ModelIcon } from "./ModelIcon.js";
import { FieldInspector, literal, type Inheritance } from "./FieldInspector.js";
import { ModelFieldJumpModal } from "./ModelFieldJumpModal.js";
import {
  buildBatchDiscoveryEdits,
  effectiveThinkingMap,
  fieldId,
  modelFieldIndex,
  hasThinkingConflict,
  type FieldCategory,
  type FieldIndexEntry,
} from "./modelConnectionsRedesign.js";
import { setModelStatus } from "./modelStatusStore.js";
import type { UiViewProps } from "@pakka/webui-sdk";
import type { ModelConfigurationView } from "@pakka/protocol/webui";
import type { PakkaConnection } from "../../integrations/pakka/connection.js";
import { unknownProvider, useModelConnections } from "./useModelConnections.js";
import { useConnectionCatalog } from "./useConnectionCatalog.js";
import type { ModelForm } from "./ModelParameters.js";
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
  type Path,
  type Json,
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
import { applyReference, undoReference, type ReferenceUndo } from "./modelReferenceDraft.js";
import { ModelDefaults, ProviderOverview } from "./ProviderOverview.js";
import { useAccounts, accountLabel, connectionHost } from "./providerAccounts.js";
import { ProviderAuthentication } from "./ProviderAuthentication.js";
import {
  ProviderCredentials,
  prepareCredentials,
  credentialLabel,
  type SecretRow,
} from "./ProviderCredentials.js";
import "./model-connections.css";
import "./provider-directory.css";
import "./settings-patterns.css";
import "./model-redesign.css";

const retained = new WeakMap<PakkaConnection, Draft>();
const describe = (e: unknown) => (e instanceof Error ? e.message : "请检查输入。");
type Control = ReturnType<typeof useModelConnections>;
export function ModelConnectionsView(props: UiViewProps<PakkaConnection>) {
  // Even reconnecting with identical server/person IDs starts a new inventory and editor.
  const [scope, setScope] = useState({ connection: props.bindings, key: 0 });
  if (scope.connection !== props.bindings) {
    setScope({ connection: props.bindings, key: scope.key + 1 });
    return null;
  }
  return <ConnectedModels key={scope.key} {...props} />;
}
function ConnectedModels(props: UiViewProps<PakkaConnection>) {
  const state = useModelConnections(props.ui, props.bindings);
  const [jumpOpen, setJumpOpen] = useState(false);
  const [accountEpoch, tickAccounts] = useState(0);
  const accounts = useAccounts(props.bindings, state.epoch + accountEpoch);
  const configuredIds = Object.keys(record(state.view?.document.providers));
  const confirmed = new Set(accounts.rows.map((p) => p.id));
  const unclassified = configuredIds.filter((id) => !confirmed.has(id)).length;
  const builtinCount = accounts.rows.filter((p) => p.builtin).length;
  const summary = !accounts.current
    ? `配置中 ${configuredIds.length} 项 · 类型待核对`
    : unclassified
      ? `已核对 ${confirmed.size} 项 · 类型待核对 ${unclassified} 项`
      : `自定义 ${confirmed.size - builtinCount} · 内置 ${builtinCount}`;
  const slots = useContext(ShellTopSlotContext);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (
        e.isComposing ||
        e.key === "Process" ||
        e.key !== "/" ||
        document.querySelector("dialog[open]") ||
        e.ctrlKey ||
        e.metaKey ||
        e.altKey ||
        slots.activeUi !== props.ui ||
        props.ui.signal.aborted
      )
        return;
      if (
        e.target instanceof Element &&
        e.target.closest('input,textarea,select,[contenteditable="true"],[role="textbox"]')
      )
        return;
      e.preventDefault();
      setJumpOpen(true);
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [slots.activeUi, props.ui]);
  useEffect(() => {
    if (slots.activeUi !== props.ui) setJumpOpen(false);
  }, [slots.activeUi, props.ui]);
  const actions = [
    { label: "重新读取配置", isDisabled: state.busy, onClick: () => void state.refresh(false) },
    ...(!state.view || state.view.load === "unavailable"
      ? []
      : [
          {
            label: "重新加载主机配置",
            isDisabled: state.busy || Boolean(state.pending),
            onClick: () => void state.refresh(true),
          },
        ]),
  ];
  return (
    <section className="flow model-settings mc-page">
      <header className="feature-heading">
        <div className="flow compact">
          <h1>提供商与模型</h1>
          <p className="mc-meta">
            {state.view
              ? `配置版本 ${state.view.version.slice(0, 12)} · ${summary}`
              : "正在读取配置"}
          </p>
        </div>
        <div className="actions">
          <Button
            className="mc-search-trigger"
            label="搜字段 /"
            variant="ghost"
            isDisabled={!state.view}
            onClick={() => setJumpOpen(true)}
          />
          <div className="mc-header-actions">
            {actions.map((action) => (
              <Button key={action.label} variant="ghost" {...action} />
            ))}
          </div>
          <div className="mc-header-menu">
            <MoreMenu label="配置操作" items={actions} />
          </div>
        </div>
      </header>
      {state.error && (
        <p className="error-text" role="alert">
          {state.error}
        </p>
      )}
      {state.message && <p role="status">{state.message}</p>}
      {state.view?.load === "unavailable" && (
        <section className="mc-warning flow compact" role="status">
          <p>
            <strong>主机尚未确认加载此版本</strong> · 已保存的设置仍在，重新加载无需再保存。
          </p>
          <div>
            <Button
              label="重新加载已保存设置"
              isDisabled={state.busy || Boolean(state.pending)}
              onClick={() => void state.refresh(true)}
            />
          </div>
        </section>
      )}
      {state.pending && (
        <section className="mc-warning flow compact" role="status">
          <p>
            {state.pending === "unreadable"
              ? "原请求记录不可读，请保留本地记录。"
              : state.recovery === "checking"
                ? "正在确认这次保存…"
                : "暂时无法确认这次保存。"}
            连接配置写入已锁定，防止重复提交。
            {state.pending !== "unreadable" && "lookupProof" in state.pending && (
              <> {unknownProvider} 当前卡片仅供查看。</>
            )}
          </p>
          <Button
            label="查看这次保存结果"
            isDisabled={state.busy || state.pending === "unreadable"}
            onClick={() => void state.lookup()}
          />
        </section>
      )}
      {state.view ? (
        <ConnectionEditor
          {...props}
          view={state.view}
          state={state}
          accounts={accounts}
          tickAccounts={tickAccounts}
          jumpOpen={jumpOpen}
          setJumpOpen={setJumpOpen}
        />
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
  accounts,
  tickAccounts,
  jumpOpen,
  setJumpOpen,
}: UiViewProps<PakkaConnection> & {
  view: ModelConfigurationView;
  state: Control;
  accounts: ReturnType<typeof useAccounts>;
  tickAccounts(update: (value: number) => number): void;
  jumpOpen: boolean;
  setJumpOpen(value: boolean): void;
}) {
  const providers = record(view.document.providers),
    first = Object.keys(providers)[0] ?? accounts.rows[0]?.id ?? "";
  const [directoryEpoch, tickDirectory] = useState(0);
  const [target, setTarget] = useState<Target>(
    () =>
      retained.get(bindings)?.target ?? {
        layer: "provider",
        provider: first ?? "",
        model: "",
      },
  );
  const [publicDraft, setDraft] = useState<Draft | null>(() => retained.get(bindings) ?? null);
  const [privateDraft, stage] = useState<{
    base: ModelConfigurationView;
    provider: string;
    route: string;
    rows: SecretRow[];
  } | null>(null);
  const draft: Draft | null =
    publicDraft ?? (privateDraft ? { target, base: privateDraft.base, changes: [] } : null);
  useEffect(() => {
    if (first && target.layer === "provider" && !target.provider && !draft)
      setTarget({ layer: "provider", provider: first, model: "" });
  }, [first, target, draft]);
  const [search, setSearch] = useState(""),
    [compatFilter, setCompatFilter] = useState(""),
    [mobileList, setMobileList] = useState(!draft),
    [error, setError] = useState(""),
    [next, setNext] = useState<{ target: Target; discard: boolean; seed?: Draft } | null>(null),
    [reset, setReset] = useState(0);
  const [referenceUndo, setReferenceUndo] = useState<ReferenceUndo | null>(null);
  const [referenceMessage, setReferenceMessage] = useState("");
  const [category, setCategory] = useState<FieldCategory>("general");
  const previousProvider = useRef(first);
  const editorRoot = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLHeadingElement>(null),
    nav = useRef<HTMLInputElement>(null);
  // Keep path resolution on the original document until the draft is explicitly discarded.
  const base = draft?.base ?? view,
    changes = draft?.changes ?? [],
    controls = fieldControls(draft ?? { changes }),
    ctx = locate(base, target),
    { layer, provider, model } = target;
  const account = accounts.rows.find((p) => p.id === provider.trim()),
    builtin = account?.builtin === true,
    identityKnown = accounts.current && !!account;
  const create = newProvider(layer),
    isModel = modelLayer(layer),
    isOverride = layer === "override" || layer === "new-override";
  const currentDraft: Draft = draft ?? { target, base, changes };
  const readBase =
    layer === "new-definition" || layer === "new-override" || create ? undefined : ctx.base;
  const data = applyFields(readBase, changes);
  const stale = base.version !== view.version,
    locked = state.busy || !!state.pending,
    missing =
      !create &&
      ((!Object.hasOwn(ctx.providers, provider) &&
        !(builtin && ["provider", "connection", "new-override"].includes(layer))) ||
        (layer === "definition" && ctx.matches.length !== 1) ||
        (layer === "override" && ctx.base === undefined));
  const blocked = locked || !!next || stale || missing;
  const providerId = create ? provider.trim() : provider;
  const route = JSON.stringify([data.baseUrl, data.api, data.authHeader]);
  const credentialsReady =
    !isModel &&
    state.credentialRead &&
    !stale &&
    !missing &&
    (layer === "new-provider"
      ? accounts.current && !account && !Object.hasOwn(ctx.providers, providerId)
      : identityKnown);
  const knownStatus = view.credentials?.find((item) => item.provider === providerId);
  const changedTarget =
    privateDraft && (privateDraft.provider !== providerId || privateDraft.route !== route);
  // A missing inventory row means "unknown" for any existing provider.
  const credentialStatus =
    credentialsReady && providerId && !changedTarget
      ? (knownStatus ??
        (layer === "new-provider"
          ? { provider: providerId, apiKey: false, headerNames: [], headersEditable: true }
          : null))
      : null;
  const secrets = privateDraft?.rows ?? [];
  const count = controls.length + secrets.length;
  function updateCredentials(rows: SecretRow[]) {
    if (locked || next) return;
    state.clearFeedback();
    setError("");
    stage(
      rows.length ? { ...(privateDraft ?? { base, provider: providerId, route }), rows } : null,
    );
  }
  useEffect(() => {
    const clear = () => stage(null);
    const signal = AbortSignal.any([bindings.signal, ui.signal]);
    if (!state.credentialRead || signal.aborted) clear();
    signal.addEventListener("abort", clear, { once: true });
    return () => signal.removeEventListener("abort", clear);
  }, [bindings, ui, state.credentialRead]);
  const catalog = useConnectionCatalog(
    bindings,
    ui,
    provider.trim(),
    "",
    state.epoch + directoryEpoch,
  );
  const rows = catalog?.models.filter((m) => m.provider === provider.trim()) ?? [],
    matches = rows.filter((m) => m.id === model.trim()),
    item = matches.find((m) => m.type === "chat");
  const nonChat =
    isModel && ((matches.length > 0 && !item) || (data.type !== undefined && data.type !== "chat"));
  const apis = rows.filter((m) => m.type === "chat").map((m) => m.api);
  const api = isOverride
    ? (item?.api ?? "")
    : String(data.api ?? (isModel ? ctx.config.api : undefined) ?? item?.api ?? "");
  const overrides = record(ctx.config.modelOverrides);
  function retain(value: Draft | null) {
    setDraft(value);
    setModelStatus(bindings, { hasDraft: !!value });
    if (value) retained.set(bindings, value);
    else retained.delete(bindings);
  }
  function open(t: Target, seed?: Draft) {
    if (t.layer === "new-provider" && !create) previousProvider.current = provider;
    stage(null);
    retain(seed ?? null);
    setTarget(t);
    setMobileList(false);
    setError("");
    setNext(null);
    setCompatFilter("");
    setReferenceUndo(null);
    setReferenceMessage("");
    setCategory("general");
    setReset((n) => n + 1);
    requestAnimationFrame(() => panel.current?.focus());
  }
  function navigate(
    t: Target,
    { discard = false, seed }: { discard?: boolean; seed?: Draft } = {},
  ) {
    if (locked || next) return;
    if (draft) {
      setNext({ target: t, discard, seed });
    } else {
      state.clearFeedback();
      open(t, seed);
    }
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
  useEffect(() => {
    setModelStatus(bindings, { hasDraft: !!draft });
  }, [bindings, !!draft]);
  const compatApi = !isModel && compatFilter ? compatFilter : api;
  const form: ModelForm = {
    regular: (p) => {
      const c = controls.find((c) => JSON.stringify(c.path) === JSON.stringify(p));
      return regularLeaf({ provider: !isModel, nonChat, compatApi }, p, valueAt(data, p), c);
    },
    value: (p) => valueAt(data, p),
    change: (p) => controls.find((c) => JSON.stringify(c.path) === JSON.stringify(p)),
    protected: (p) => managed(base, [...ctx.path, ...p]),
    set: (p, v, text, initialProblem) => {
      if (locked || stale || missing || next) return;
      state.clearFeedback();
      try {
        let problem = initialProblem;
        const full = [...ctx.path, ...p];
        if (text !== undefined)
          checkNativeText(full, v && typeof v === "object" ? "json" : "text", text);
        try {
          if (create || layer.startsWith("new-")) {
            if (managed(base, full)) throw Error("此字段或其子项由宿主管理。");
            publicValue(full, v);
          } else {
            publicEdit(
              base,
              v === undefined ? { path: full, remove: true } : { path: full, value: v },
            );
          }
        } catch (e) {
          if (p.at(-1) === "baseUrl" && String(describe(e)).startsWith("请输入"))
            problem = describe(e);
          else throw e;
        }
        const fields = editField(
          currentDraft,
          { path: p, value: v, text, error: problem },
          valueAt(readBase, p),
        );
        retain(
          fields.changes.length || fields.inputs?.length || create || layer.startsWith("new-")
            ? { ...currentDraft, ...fields }
            : null,
        );
        setError("");
      } catch (e) {
        setError(describe(e));
      }
    },
  };
  function prepared(d: Draft) {
    if (
      layer === "new-provider"
        ? !accounts.current
        : ["connection", "new-definition", "new-override", "provider-override"].includes(layer) &&
          !identityKnown
    )
      throw Error("提供商类型待核对。请重新读取配置后再保存，当前草稿已保留。");
    if (layer === "new-definition" && builtin)
      throw Error("此提供商为 Pi 内置，请从目录选择模型。");
    if (privateDraft) {
      if (changedTarget) throw Error("提供商或地址已改变，请恢复原连接或撤下凭据修改。");
      if (!credentialStatus) throw Error("请先核对当前提供商与凭据权限。");
      prepareCredentials(credentialStatus, secrets);
    }
    return prepareDraft(d, catalog, builtin, !!privateDraft);
  }
  let issue = "",
    editCount = 0;
  if (draft)
    try {
      editCount = prepared(currentDraft).length + secrets.length;
    } catch (e) {
      issue = describe(e);
    }
  const save = (validateOnly: boolean) => {
    try {
      if (locked || stale || missing || next || !draft) return;
      const edits = prepared(draft);
      void state.save(
        base.version,
        edits,
        validateOnly,
        (id) => {
          stage(null);
          if (publicDraft) retain({ ...publicDraft, requestId: id });
        },
        privateDraft && credentialStatus
          ? prepareCredentials(credentialStatus, secrets)
          : undefined,
      );
    } catch (e) {
      setError(describe(e));
    }
  };
  const collision = create && provider.trim() && Object.hasOwn(providers, provider.trim());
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
  const allIds = [...new Set([...Object.keys(providers), ...accounts.rows.map((p) => p.id)])];
  const accountsById = new Map(accounts.rows.map((p) => [p.id, p]));
  const visibleProviders = allIds.filter((id) =>
    `${id} ${record(providers[id]).name ?? ""} ${accountsById.get(id)?.name ?? ""}`
      .toLowerCase()
      .includes(search.toLowerCase()),
  );
  function discard(path: Path) {
    if (!draft || locked || next) return;
    const fields = discardField(draft, path, valueAt(readBase, path));
    retain(
      fields.changes.length || fields.inputs?.length || create || layer.startsWith("new-")
        ? { ...draft, ...fields }
        : null,
    );
    setError("");
    state.clearFeedback();
  }
  function undoFromReview(path: Path) {
    discard(path);
    restoreReviewFocus();
  }
  function restoreReviewFocus() {
    requestAnimationFrame(() => {
      const root = editorRoot.current;
      if (!root || document.activeElement !== document.body) return;
      const review = root.querySelector<HTMLElement>(".mc-diff-drawer button[aria-expanded]");
      const add = root.querySelector<HTMLElement>(".native-toolbar button:enabled");
      const tab = root.querySelector<HTMLElement>('.mc-category-rail [aria-selected="true"]');
      (review ?? (add?.getClientRects().length ? add : tab))?.focus();
    });
  }
  function inherit(path: Path): Inheritance {
    if (!isModel) return {};
    if (["api", "baseUrl", "compat"].includes(String(path[0]))) {
      const value = valueAt(ctx.config, path);
      if (value !== undefined) return { value, source: "提供商" };
    }
    if (!isOverride) {
      const defaults: Record<string, Json> = {
        contextWindow: 128000,
        maxTokens: 16384,
        reasoning: false,
        input: ["text"],
      };
      const value = valueAt(defaults, path);
      if (value !== undefined) return { value, source: "Pi 定义默认" };
    }
    // A catalog item includes local overrides. Never relabel an overridden value as an inherited default.
    if (isOverride && valueAt(readBase, path) === undefined) {
      const value = valueAt(item?.parameters as Json | undefined, path);
      if (value !== undefined) return { value, source: "Pi 目录" };
    }
    return [
      "api",
      "reasoning",
      "input",
      "contextWindow",
      "maxTokens",
      "compat",
      "thinkingLevelMap",
    ].includes(String(path[0]))
      ? { source: isOverride ? "Pi 目录" : "协议默认" }
      : {};
  }
  const effective = {
    ...data,
    reasoning: data.reasoning ?? inherit(["reasoning"]).value ?? null,
    thinkingLevelMap: effectiveThinkingMap({
      data,
      readBase,
      catalogParameters: item?.parameters as Record<string, Json> | undefined,
      override: isOverride,
    }),
  };
  const conflict = hasThinkingConflict(effective);
  const fields = modelFieldIndex(compatApi, isModel, { override: isOverride, nonChat, data });
  function jump(field: FieldIndexEntry) {
    if (layer === "provider") open(targetFor("connection"));
    setCategory(field.category);
    setJumpOpen(false);
    requestAnimationFrame(() => {
      const row = editorRoot.current?.querySelector<HTMLElement>(
        `[data-field-id="${CSS.escape(field.id)}"]`,
      );
      if (!row) return;
      for (let ancestor = row.parentElement; ancestor; ancestor = ancestor.parentElement)
        if (ancestor instanceof HTMLDetailsElement) ancestor.open = true;
      row.scrollIntoView({
        block: "center",
        behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
      });
      row.focus({ preventScroll: true });
      row.animate([{ background: "var(--color-info-muted)" }, { background: "transparent" }], {
        duration: 1500,
      });
    });
  }
  function undoApplied() {
    if (!referenceUndo || locked || stale || missing || next) return;
    try {
      const result = undoReference(currentDraft, referenceUndo);
      retain(result.draft);
      setReferenceUndo(null);
      setReferenceMessage(
        result.kept ? `已撤销应用，保留 ${result.kept} 项后续手改。` : "已撤销这次应用。",
      );
      setReset((n) => n + 1);
    } catch (e) {
      setError(describe(e));
    }
  }
  const reference = (
    <>
      <p>从官方目录逐字段预览并应用到草稿，保存前可撤销。</p>
      {bindings.serviceFeatures.includes("model-reference") && !nonChat ? (
        <ModelReferenceSearch
          key={JSON.stringify(target)}
          ui={ui}
          connection={bindings}
          draft={currentDraft}
          api={api}
          disabled={locked || !!next || stale || missing || (layer === "new-override" && !model)}
          onApply={(source, fields) => {
            try {
              const result = applyReference(currentDraft, source, fields);
              retain(result.draft);
              setReferenceUndo(result.undo);
              setReferenceMessage(
                "已应用 " +
                  fields.length +
                  " 项，尚未保存 · " +
                  source.provider +
                  " / " +
                  source.id,
              );
              state.clearFeedback();
              setError("");
              setReset((n) => n + 1);
            } catch (reason) {
              setError(describe(reason));
            }
          }}
        />
      ) : (
        <p>当前节点或模型暂不支持参考元数据查找。</p>
      )}
      {referenceMessage && <p role="status">{referenceMessage}</p>}
      {referenceUndo && (
        <Button
          label="撤销刚套用的参考字段"
          isDisabled={locked || stale || missing || !!next}
          onClick={undoApplied}
        />
      )}
    </>
  );
  const identity = (
    <div className="mc-identity flow compact" data-field-id={fieldId(["id"])} tabIndex={-1}>
      {create ? (
        <TextInput
          label="提供商 ID"
          value={provider}
          onChange={(v) => changeTarget("provider", v)}
        />
      ) : (
        <p>
          {isModel ? "Model ID" : "提供商 ID"} · <code>{isModel ? model : provider}</code>
        </p>
      )}
      {layer === "new-definition" && (
        <TextInput label="新增模型 ID" value={model} onChange={(v) => changeTarget("model", v)} />
      )}
      {layer === "new-override" && !model && (
        <Selector
          label="选择目录模型（完整 ID）"
          value={model}
          onChange={(v) => changeTarget("model", v)}
          options={[
            { value: "", label: "选择 chat 模型" },
            ...(catalog?.ready
              ? overrideChoices.map((m) => ({ value: m.id, label: `${m.id} (${m.api})` }))
              : []),
          ]}
        />
      )}
      {layer === "new-provider" && (
        <>
          <TextInput label="首个模型 ID" value={model} onChange={(v) => changeTarget("model", v)} />
          <small>首个模型与提供商一并保存，使用此提供商的协议与 Base URL。</small>
        </>
      )}
      {collision && (
        <Button
          label={`打开已配置提供商 ${provider.trim()}`}
          onClick={() => navigate({ provider: provider.trim(), model: "", layer: "provider" })}
        />
      )}
    </div>
  );
  function discardTarget(): Target {
    if (layer === "new-provider") {
      const id = allIds.includes(previousProvider.current) ? previousProvider.current : allIds[0];
      return { layer: id ? "provider" : "new-provider", provider: id ?? "", model: "" };
    }
    return creating ? targetFor("provider") : target;
  }
  const creating = create || layer.startsWith("new-");
  const showDock = !!count || creating || !!error;
  const dock = useRef<HTMLElement>(null);
  useEffect(() => {
    const root = editorRoot.current;
    const bar = dock.current;
    if (!root || !bar) return;
    // The error line and the comparison drawer can resize after autofocus.
    const measure = () => {
      const box = bar.getBoundingClientRect();
      root.style.setProperty("--mc-dock-clearance", `${Math.ceil(box.height) + 20}px`);
      const field = document.activeElement;
      if (
        !(field instanceof HTMLElement) ||
        !root.contains(field) ||
        !field.closest(".mc-credentials, .provider-account")
      )
        return;
      if (box.height && field.getBoundingClientRect().bottom > box.top - 8) {
        field.scrollIntoView({ block: "nearest", inline: "nearest" });
      }
    };
    const observer = new ResizeObserver(measure);
    observer.observe(bar);
    root.addEventListener("focusin", measure);
    return () => {
      observer.disconnect();
      root.removeEventListener("focusin", measure);
      root.style.removeProperty("--mc-dock-clearance");
    };
  }, [showDock]);
  return (
    <div
      ref={editorRoot}
      className="mc-shell"
      data-list={mobileList}
      data-inspecting-model={isModel}
    >
      <aside className="connection-nav flow compact" aria-label="提供商列表" hidden={isModel}>
        <div className="directory-heading">
          <h2>提供商</h2>
          <Button
            label="新建"
            aria-label="新建提供商"
            className="mc-new-provider"
            variant="ghost"
            isDisabled={locked}
            onClick={() => navigate({ layer: "new-provider", provider: "", model: "" })}
          />
        </div>
        {mobileList && draft && (
          <Button
            label={`继续编辑草稿 · ${provider || "新提供商"}`}
            onClick={() => setMobileList(false)}
          />
        )}
        <TextInput
          ref={nav}
          type="search"
          label="搜索提供商"
          isLabelHidden
          placeholder="搜索提供商"
          value={search}
          onChange={setSearch}
        />
        {accounts.issue && <small role="status">{accounts.issue}</small>}
        <div className="connection-list provider-navigation">
          {[false, true, undefined].map((native) => {
            const ids = visibleProviders.filter(
              (id) => (accounts.current ? accountsById.get(id)?.builtin : undefined) === native,
            );
            return (
              !!ids.length && (
                <section key={String(native)}>
                  <h3>
                    {native === undefined ? "类型待核对" : native ? "Pi 内置" : "自定义"}{" "}
                    <span>{ids.length}</span>
                  </h3>
                  {ids.map((id) => {
                    const account = accountsById.get(id),
                      config = record(providers[id]);
                    return (
                      <Button
                        key={id}
                        label={id}
                        className="settings-rail-option"
                        variant="ghost"
                        width="fill"
                        aria-pressed={!create && provider === id}
                        isDisabled={locked}
                        onClick={() =>
                          layer === "provider" && provider === id
                            ? setMobileList(false)
                            : navigate({ provider: id, model: "", layer: "provider" })
                        }
                      >
                        <span className="mc-provider-item">
                          <span className="mc-provider-label">
                            <strong>{String(config.name ?? account?.name ?? id)}</strong>
                          </span>
                          <small>
                            {native === undefined
                              ? account
                                ? `上次：${account.builtin ? "Pi 内置" : "自定义"}`
                                : "已保存配置"
                              : account?.builtin
                                ? accountLabel(account)
                                : `${Array.isArray(config.models) ? config.models.length : 0} 个本地定义`}
                          </small>
                        </span>
                      </Button>
                    );
                  })}
                </section>
              )
            );
          })}
        </div>
        {!visibleProviders.length && (
          <p className="muted">
            {!accounts.current
              ? "当前配置中无匹配项。"
              : search
                ? "没有匹配的提供商。"
                : "尚未配置提供商。"}
          </p>
        )}
      </aside>
      <section className="connection-detail flow">
        {!isModel && (
          <Button
            className="back-list"
            label="返回提供商列表"
            icon={<ModelIcon name="back" />}
            onClick={() => {
              setMobileList(true);
              requestAnimationFrame(() => nav.current?.focus());
            }}
          />
        )}
        {layer === "provider" && !provider ? (
          <p className="muted">请选择提供商或新建。</p>
        ) : isModel ? (
          <header className="mc-model-breadcrumb">
            <Button
              className="mc-back-btn"
              label={`返回 ${provider}`}
              icon={<ModelIcon name="back" />}
              variant="ghost"
              isDisabled={locked}
              onClick={() => navigate(targetFor("provider"))}
            />
            <h2 ref={panel} tabIndex={-1}>
              <code>
                {provider} / {model || "新增模型"}
              </code>
            </h2>
            <span className="mc-badge">
              {({ override: "目录覆盖", definition: "本地定义" } as Record<string, string>)[
                layer
              ] ?? "新增模型"}
            </span>
            <div className="mc-inheritance">
              <span>Pi 默认</span>
              <ModelIcon name="arrow" />
              <span>提供商 {provider}</span>
              <ModelIcon name="arrow" />
              <span>本模型</span>
            </div>
          </header>
        ) : (
          <header className="mc-provider-header">
            <div className="mc-provider-title">
              <h2 ref={panel} tabIndex={-1}>
                {create ? "新建提供商" : String(ctx.config.name || account?.name || provider)}
              </h2>
              <span className="mc-meta">
                {create
                  ? "新配置"
                  : !identityKnown
                    ? "提供商类型待核对"
                    : builtin
                      ? "Pi 内置提供商"
                      : "自定义提供商"}
              </span>
              {!create && String(ctx.config.name || account?.name || provider) !== provider && (
                <code>{provider}</code>
              )}
            </div>
            <div role="tablist" aria-label="提供商工作区" className="mc-provider-tabs">
              <Button
                label="模型目录"
                role="tab"
                aria-selected={layer === "provider"}
                isDisabled={locked || create}
                onClick={() => navigate(targetFor("provider"))}
              />
              <Button
                label="提供商配置"
                role="tab"
                aria-selected={layer !== "provider"}
                isDisabled={locked}
                onClick={() => {
                  if (layer === "provider") navigate(targetFor("connection"));
                }}
              />
            </div>
          </header>
        )}
        {!create && provider && !identityKnown && (
          <small role="status">
            仍可查看本地配置与模型目录。核对提供商类型后可使用对应的连接和添加操作。
          </small>
        )}
        {layer === "provider" ? (
          provider && (
            <ProviderOverview
              key={provider}
              provider={provider}
              account={account}
              identityKnown={identityKnown}
              c={bindings}
              config={ctx.config}
              managedRows={
                new Set(
                  base.protectedPaths
                    .filter(
                      (p) =>
                        p[0] === "providers" &&
                        p[1] === provider &&
                        p[2] === "models" &&
                        typeof p[3] === "number",
                    )
                    .map((p) => Number(p[3])),
                )
              }
              rows={rows}
              catalogReady={catalog?.ready}
              locked={locked || !!draft}
              select={(l, id = "") =>
                navigate(
                  l === "new-provider" ? { layer: l, provider: "", model: "" } : targetFor(l, id),
                )
              }
              changed={() => tickAccounts((n) => n + 1)}
              updated={() => tickDirectory((n) => n + 1)}
              merge={(ids) => {
                try {
                  const edits = buildBatchDiscoveryEdits(view, provider, ids, {
                    builtin: identityKnown ? builtin : undefined,
                    hasDraft: !!draft,
                    hasPending: !!state.pending,
                  });
                  if (edits.length) void state.save(view.version, edits, false);
                } catch (e) {
                  setError(describe(e));
                }
              }}
            />
          )
        ) : (
          <>
            <div className="mc-editor-meta">
              <h2 ref={isModel ? undefined : panel} tabIndex={-1}>
                {labels[layer]}
              </h2>
              {!isModel && (
                <div className="actions">
                  <span className="muted">连接地址与默认协议作用于当前主机。</span>
                  {state.credentialRead && category !== "auth" && (
                    <Button
                      variant="ghost"
                      label="API 密钥与请求头"
                      onClick={() => {
                        setCategory("auth");
                        requestAnimationFrame(() => {
                          const section =
                            editorRoot.current?.querySelector<HTMLElement>(".mc-auth-fields > h3");
                          if (document.activeElement === document.body) section?.focus();
                        });
                      }}
                    />
                  )}
                </div>
              )}
            </div>
            {missing && (
              <p className="mc-warning" role="alert">
                当前文档中目标缺失或身份不唯一，不能按旧位置编辑。
              </p>
            )}
            {catalog && !catalog.ready && (
              <p className="muted">目录暂不可读，已保存公开字段仍可查看。</p>
            )}
            {layer === "connection" && identityKnown && builtin && (
              <div className="mc-warning">
                <p>订阅认证使用 Pi 信任的连接。连接代理请新建独立提供商。</p>
                <Button
                  label="用此连接地址新建自定义提供商"
                  isDisabled={locked || stale || !!next}
                  onClick={() => {
                    const target: Target = { layer: "new-provider", provider: "", model: "" };
                    const changes: Draft["changes"] = [];
                    try {
                      for (const key of ["baseUrl", "api"] as const) {
                        const value = data[key];
                        if (typeof value === "string" && value) {
                          publicValue(["providers", "custom", key], value);
                          changes.push({ path: [key], value });
                        }
                      }
                      navigate(target, { seed: { target, base: view, changes } });
                    } catch (e) {
                      setError(describe(e));
                    }
                  }}
                />
              </div>
            )}
            <fieldset
              className="editor-fields"
              disabled={locked || !!next || stale || missing}
              key={`${layer}:${reset}`}
            >
              <FieldInspector
                form={form}
                api={compatApi}
                apis={apis}
                model={isModel}
                override={isOverride}
                category={category}
                setCategory={setCategory}
                controls={controls}
                original={readBase}
                inherit={inherit}
                undo={discard}
                conflict={conflict}
                identity={identity}
                nonChat={nonChat}
                compatFilter={setCompatFilter}
                defaults={
                  <ModelDefaults
                    c={bindings}
                    builtin={identityKnown && builtin}
                    id={provider}
                    model={model}
                    item={item}
                    definition={!isOverride}
                  />
                }
                credentialCounts={
                  credentialStatus
                    ? {
                        saved:
                          Number(credentialStatus.apiKey) +
                          Number(credentialStatus.headerNames.length > 0),
                        pending: secrets.length,
                      }
                    : undefined
                }
                credentialFields={
                  credentialStatus ? (
                    <ProviderCredentials
                      host={connectionHost(bindings)}
                      status={credentialStatus}
                      rows={secrets}
                      disabled={blocked}
                      update={updateCredentials}
                    />
                  ) : undefined
                }
                auth={
                  <>
                    {!isModel && !credentialStatus && (
                      <p className="muted">
                        {changedTarget
                          ? "请核对当前连接，原凭据草稿不会自动用于新目标。"
                          : !state.credentialRead
                            ? "当前主机或权限未开放连接凭据编辑。"
                            : create && !providerId
                              ? "请先在常规连接中填写提供商 ID。"
                              : "请先核对提供商身份和当前配置，再编辑凭据。"}
                      </p>
                    )}
                  </>
                }
                native={
                  missing ? (
                    <p>对象身份不可用。</p>
                  ) : (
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
                  )
                }
                reference={reference}
              />
            </fieldset>
            {/* Outside the disabled editor: an ongoing login can still be checked or cancelled. */}
            {account && !create && !isModel && (
              <div hidden={category !== "auth"} className="mc-account">
                <ProviderAuthentication
                  key={account.id}
                  c={bindings}
                  p={account}
                  current={identityKnown}
                  locked={blocked}
                  changed={() => tickAccounts((n) => n + 1)}
                  refresh={async () => {
                    tickDirectory((n) => n + 1);
                  }}
                />
              </div>
            )}
          </>
        )}
        {showDock && (
          <section ref={dock} className="mc-save-dock" aria-label="配置保存">
            <div className="mc-save-status">
              {privateDraft && (
                <small className="mc-credential-target">
                  配置 · <bdi>{connectionHost(bindings)}</bdi> / <bdi>{privateDraft.provider}</bdi>
                </small>
              )}
              <strong>
                {state.pending ? "保存结果待核对" : creating ? "创建中" : `${count} 项待保存`}
              </strong>
              {privateDraft && (changedTarget || !credentialStatus) && (
                <Button
                  variant="ghost"
                  label="撤下凭据修改"
                  isDisabled={locked || !!next}
                  onClick={() => updateCredentials([])}
                />
              )}
              {error && (
                <p role="alert" className="error-text">
                  {error}
                </p>
              )}
              {issue && <small>{issue}</small>}
              {stale && (
                <p className="mc-warning" role="alert">
                  远端配置版本已变化。请复核并放弃旧草稿后重新编辑。
                  <Button
                    label="重新读取配置"
                    isDisabled={locked}
                    onClick={() => void state.refresh(false)}
                  />
                </p>
              )}
              {referenceUndo && (
                <Button
                  label="撤销刚套用的参考字段"
                  isDisabled={locked || stale || missing || !!next}
                  onClick={undoApplied}
                />
              )}
            </div>
            {!!count && (
              <Collapsible
                className="mc-diff-drawer"
                defaultIsOpen={false}
                trigger={`逐字段对照（${count} 项）`}
              >
                <ul>
                  {secrets.map((row) => (
                    <li key={row.id}>
                      <code>{credentialLabel(row)}</code>
                      <span>
                        {row.value === null
                          ? "移除"
                          : row.kind === "new" || (row.kind === "key" && !credentialStatus?.apiKey)
                            ? "设置新值"
                            : "替换值"}
                      </span>
                      <Button
                        label={`撤销 ${credentialLabel(row)}`}
                        variant="ghost"
                        isDisabled={locked || !!next}
                        onClick={() => {
                          updateCredentials(secrets.filter((r) => r !== row));
                          restoreReviewFocus();
                        }}
                      />
                    </li>
                  ))}
                  {controls.map((c) => (
                    <li
                      key={fieldId(c.path)}
                      data-provider-compat={(!isModel && c.path[0] === "compat") || undefined}
                    >
                      <code>{c.path.join(".")}</code>
                      <span className="mc-inline-diff">
                        <code>{literal(valueAt(readBase, c.path))}</code>
                        <ModelIcon name="arrow" />
                        <code>{c.error ? c.text : literal(valueAt(data, c.path))}</code>
                      </span>
                      <Button
                        label={`撤销 ${c.path.join(".")}`}
                        variant="ghost"
                        isDisabled={locked || !!next}
                        onClick={() => undoFromReview(c.path)}
                      />
                    </li>
                  ))}
                </ul>
              </Collapsible>
            )}
            <div className="actions">
              <Button
                label="仅校验"
                isDisabled={locked || !editCount || stale || missing || !!next}
                onClick={() => save(true)}
              />
              <Button
                label="放弃修改"
                isDisabled={locked || !!next}
                onClick={() => navigate(discardTarget(), { discard: true })}
              />
              <Button
                className="mc-primary-save"
                label="校验并保存"
                variant="primary"
                isDisabled={locked || !editCount || stale || missing || !!next}
                onClick={() => save(false)}
              />
            </div>
          </section>
        )}
      </section>
      {next && (
        <AlertDialog
          className="gui-modal"
          isOpen
          title={next.discard ? "放弃修改？" : "放弃修改并切换？"}
          description={`${[provider, model].filter(Boolean).join(" / ") || "新建提供商"} 的未保存修改将丢失，已保存的配置不受影响。`}
          cancelLabel="继续编辑"
          actionLabel={next.discard ? "确认放弃" : "放弃并切换"}
          onOpenChange={(open) => {
            if (!open) setNext(null);
          }}
          onAction={() => {
            if (locked || bindings.signal.aborted || ui.signal.aborted) return;
            state.clearFeedback();
            open(next.target, next.seed);
          }}
        />
      )}
      {jumpOpen && (
        <ModelFieldJumpModal fields={fields} close={() => setJumpOpen(false)} choose={jump} />
      )}
    </div>
  );
}
