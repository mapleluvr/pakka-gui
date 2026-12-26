import { useEffect, useRef, useState } from "react";
import { Dialog } from "@astryxdesign/core/Dialog";
import { Selector } from "@astryxdesign/core/Selector";
import type { UiContext } from "@pakka/webui-sdk";
import type {
  ModelReferenceField,
  ModelReferenceItem,
  ModelReferencePage,
  ModelReferenceQuery,
} from "@pakka/protocol/webui";
import {
  describeFailure,
  requestSignal,
  type PakkaConnection,
} from "../../integrations/pakka/connection.js";
import type { Draft } from "./connectionDraft.js";
import {
  referenceGroups,
  referenceLabels,
  referenceRows,
  removedKeys,
} from "./modelReferenceDraft.js";
import type { Json } from "./modelFields.js";
import "./model-reference.css";

function Value({ value }: { value: Json | undefined }) {
  if (value === undefined) return <span className="muted">未设置</span>;
  if (typeof value === "boolean")
    return <span>{value ? "支持" : "不支持"}</span>;
  if (typeof value === "number") return <span>{value.toLocaleString()}</span>;
  if (Array.isArray(value) && value.every((item) => typeof item !== "object"))
    return <span>{value.join("、")}</span>;
  if (typeof value === "object")
    return <pre>{JSON.stringify(value, null, 2)}</pre>;
  return <span>{value}</span>;
}
const identity = (item: ModelReferenceItem) =>
  JSON.stringify([item.provider, item.id]);
export function ModelReferenceSearch({
  ui,
  connection,
  draft,
  api,
  disabled,
  onApply,
}: {
  ui: UiContext;
  connection: PakkaConnection;
  draft: Draft;
  api: string;
  disabled: boolean;
  onApply(source: ModelReferenceItem, fields: ModelReferenceField[]): void;
}) {
  const [open, setOpen] = useState(false),
    [query, setQuery] = useState(draft.target.model),
    [provider, setProvider] = useState("");
  const [page, setPage] = useState<ModelReferencePage | null>(null),
    [rows, setRows] = useState<ModelReferenceItem[]>([]);
  const [selected, setSelected] = useState<ModelReferenceItem | null>(null),
    [keys, setKeys] = useState<ModelReferenceField[]>([]);
  const [detail, setDetail] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const request = useRef<AbortController | null>(null),
    entry = useRef<HTMLButtonElement>(null),
    search = useRef<HTMLInputElement>(null),
    details = useRef<HTMLDivElement>(null);
  const choices = useRef(new Map<string, ModelReferenceField[]>()),
    snapshot = useRef<ModelReferencePage | null>(null);
  const selection = selected ? referenceRows(draft, selected, api) : [];
  const usable = selection
    .filter((r) => r.changed && !r.blocked && keys.includes(r.key))
    .map((r) => r.key);
  function close() {
    request.current?.abort();
    request.current = null;
    setBusy(false);
    setOpen(false);
    entry.current?.focus();
  }
  useEffect(() => () => request.current?.abort(), [connection]);
  useEffect(() => {
    if (disabled && open) close();
  }, [disabled]);
  function choose(item: ModelReferenceItem) {
    setSelected(item);
    setKeys(
      choices.current.get(identity(item)) ??
        referenceRows(draft, item, api)
          .filter((r) => r.defaultSelected)
          .map((r) => r.key),
    );
    setDetail(true);
    requestAnimationFrame(() => {
      details.current?.focus();
      details.current?.scrollTo(0, 0);
    });
  }
  function update(next: ModelReferenceField[]) {
    setKeys(next);
    if (selected) choices.current.set(identity(selected), next);
  }
  async function load(q: ModelReferenceQuery, suggest = false) {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    const signal = AbortSignal.any([
      requestSignal(ui.signal, connection),
      controller.signal,
    ]);
    setBusy(true);
    setError("");
    try {
      const fetchPage = async (query: ModelReferenceQuery) =>
        (
          await connection.services.request(
            { op: "model-reference.read", query },
            { signal },
          )
        ).page;
      let result = await fetchPage(q);
      if (suggest && !result.total && q.query) {
        const original = q.query;
        const tails = original
          .split("/")
          .map((_, i, a) => a.slice(i).join("/"));
        const candidates = [
          ...tails.slice(1),
          ...tails.map((t) =>
            t.replace(/[-:](minimal|low|medium|high|xhigh|max)$/iu, ""),
          ),
        ].filter((v, i, a) => v !== original && a.indexOf(v) === i);
        for (const candidate of candidates.slice(0, 6)) {
          const trial = await fetchPage({
            ...q,
            query: candidate,
            revision: result.revision,
          });
          if (trial.models.some((m) => m.id === candidate)) {
            result = trial;
            setQuery(candidate);
            break;
          }
        }
      }
      if (signal.aborted || request.current !== controller) return;
      if (snapshot.current?.revision !== result.revision) {
        choices.current.clear();
        setSelected(null);
        setKeys([]);
        setDetail(false);
      }
      snapshot.current = result;
      setPage(result);
      setRows((old) =>
        q.offset ? [...old, ...result.models] : [...result.models],
      );
    } catch (reason) {
      if (!signal.aborted) setError(describeFailure(reason, "read"));
    } finally {
      if (request.current === controller) {
        setBusy(false);
        request.current = null;
      }
    }
  }
  // Search runs on the host's immutable reference snapshot; typing never calls a model provider.
  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(
      () =>
        void load({
          query,
          ...(provider ? { provider } : {}),
          ...(snapshot.current ? { revision: snapshot.current.revision } : {}),
        }),
      250,
    );
    return () => window.clearTimeout(timer);
  }, [query, provider]);
  const launch = () => {
    const q = draft.target.model.trim();
    setQuery(q);
    setProvider("");
    setOpen(true);
    setSelected(null);
    setKeys([]);
    setDetail(false);
    choices.current.clear();
    void load({ query: q }, true);
    requestAnimationFrame(() => search.current?.focus());
  };
  return (
    <>
      <button
        ref={entry}
        className="model-reference-entry"
        type="button"
        disabled={disabled}
        onClick={launch}
      >
        <svg
          width="24"
          height="24"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
          focusable="false"
        >
          <path d="M4 4h7l1 2 1-2h7v15h-7l-1 2-1-2H4zM12 6v15" />
        </svg>
        <span>查找模型配置</span>
      </button>
      <Dialog
        className="gui-modal"
        isOpen={open}
        onOpenChange={(v) => {
          if (!v) close();
        }}
        aria-label="查找模型配置"
        width="min(1080px, calc(100vw - 24px))"
        maxHeight="calc(100dvh - 24px)"
        padding={0}
      >
        <section
          className={`model-reference ${detail ? "reference-show-detail" : ""}`}
        >
          <header className="reference-heading">
            <div>
              <p className="eyebrow">pi.dev · 模型配置参考</p>
              <h2>查找模型配置</h2>
              <p className="reference-target">
                应用到 <strong>{draft.target.provider}</strong> /{" "}
                <strong>{draft.target.model || "新模型（ID 待填写）"}</strong>
              </p>
            </div>
            <button
              type="button"
              className="reference-close"
              aria-label="关闭模型配置参考"
              onClick={close}
            >
              ×
            </button>
          </header>
          <div className="reference-body">
            <aside className="reference-search">
              <label className="field">
                搜索模型
                <input
                  ref={search}
                  type="search"
                  value={query}
                  maxLength={256}
                  placeholder="模型 ID 或名称"
                  onChange={(e) => setQuery(e.target.value)}
                />
              </label>
              <div className="reference-filters">
                <Selector
                  label="参考来源"
                  isLabelHidden
                  variant="secondary"
                  presentation="adaptive"
                  hasSearch
                  searchPlaceholder="搜索来源提供商"
                  emptySearchText="没有匹配的来源"
                  containerClassName="reference-source"
                  controlClassName="reference-source-control"
                  width="100%"
                  value={provider}
                  options={[
                    { value: "", label: "全部来源" },
                    { type: "divider" },
                    ...(page?.providers.map((source) => ({
                      value: source,
                      label: source,
                    })) ?? []),
                  ]}
                  onChange={setProvider}
                />
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    void load({
                      query,
                      ...(provider ? { provider } : {}),
                      refresh: true,
                    })
                  }
                >
                  刷新
                </button>
              </div>
              <div className="reference-list-status" role="status">
                {busy && "正在查找…"}
                {!busy && page && `${page.total} 项参考`}
                {page?.status === "stale" && (
                  <span>刷新失败，当前显示已缓存资料</span>
                )}
              </div>
              {error && (
                <p role="alert" className="error-text">
                  {error}
                  <button
                    type="button"
                    onClick={() =>
                      void load({ query, ...(provider ? { provider } : {}) })
                    }
                  >
                    重新获取
                  </button>
                </p>
              )}
              {page?.status === "unavailable" && (
                <p role="status">
                  暂时无法获取参考目录。可以继续手动配置，或稍后刷新。
                </p>
              )}
              <div
                role="group"
                className="reference-results"
                aria-label="模型搜索结果"
                aria-busy={busy}
              >
                {rows.map((item) => (
                  <button
                    type="button"
                    key={identity(item)}
                    className="reference-result"
                    aria-pressed={
                      selected !== null && identity(item) === identity(selected)
                    }
                    onClick={() => choose(item)}
                  >
                    <strong>{String(item.fields.name)}</strong>
                    <code>{item.id}</code>
                    <span>{item.provider}</span>
                    <small>
                      {Number(item.fields.contextWindow).toLocaleString()}{" "}
                      上下文 · {item.api}
                    </small>
                  </button>
                ))}
                {!busy && page?.status !== "unavailable" && !rows.length && (
                  <p className="muted">
                    没有找到匹配模型。可以缩短搜索词或切换来源。
                  </p>
                )}
                {page?.nextOffset !== null &&
                  page?.nextOffset !== undefined && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        void load({
                          query: page.query,
                          ...(page.provider ? { provider: page.provider } : {}),
                          offset: page.nextOffset ?? 0,
                          revision: page.revision,
                        })
                      }
                    >
                      加载更多
                    </button>
                  )}
              </div>
            </aside>
            <div className="reference-detail" ref={details} tabIndex={-1}>
              <button
                type="button"
                className="reference-back"
                onClick={() => {
                  setDetail(false);
                  requestAnimationFrame(() => search.current?.focus());
                }}
              >
                ‹ 返回搜索结果
              </button>
              {selected ? (
                <>
                  <header>
                    <p className="eyebrow">{selected.provider}</p>
                    <h3>{String(selected.fields.name)}</h3>
                    <code>{selected.id}</code>
                    <p className="muted">
                      {selected.api}
                      {selected.api !== api &&
                        ` · 当前模型使用 ${api || "尚未选择的协议"}`}
                    </p>
                  </header>
                  <p className="reference-explanation">
                    选择要应用的字段。Model ID、端点、协议与凭据沿用当前设置。
                  </p>
                  <div className="reference-quick">
                    <button
                      type="button"
                      onClick={() =>
                        update(
                          selection
                            .filter(
                              (r) =>
                                r.changed && !r.blocked && r.defaultSelected,
                            )
                            .map((r) => r.key),
                        )
                      }
                    >
                      建议选择
                    </button>
                    <button type="button" onClick={() => update([])}>
                      清空选择
                    </button>
                    <span>{usable.length} 项待应用</span>
                  </div>
                  {referenceGroups.map((group, index) => (
                    <details
                      className="reference-group"
                      key={group.label}
                      open={index === 0 || undefined}
                    >
                      <summary>
                        {group.label}
                        <span>
                          {
                            selection.filter(
                              (r) =>
                                (group.keys as readonly string[]).includes(
                                  r.key,
                                ) && usable.includes(r.key),
                            ).length
                          }{" "}
                          项已选
                        </span>
                      </summary>
                      {group.keys.map((key) => {
                        const row = selection.find((r) => r.key === key);
                        if (!row) return null;
                        let hint = "";
                        if (row.blocked) hint = "宿主管理";
                        else if (row.dirty) hint = "本次已修改";
                        else if (!row.changed) hint = "相同";
                        const removed = removedKeys(row.before, row.after);
                        return (
                          <div
                            className={`reference-field ${row.changed ? "" : "reference-unchanged"}`}
                            key={key}
                          >
                            <label>
                              <input
                                type="checkbox"
                                checked={usable.includes(key)}
                                disabled={!row.changed || row.blocked}
                                onChange={(e) =>
                                  update(
                                    e.target.checked
                                      ? [...keys, key]
                                      : keys.filter((k) => k !== key),
                                  )
                                }
                              />
                              <strong>{referenceLabels[key]}</strong>
                              <small>{hint}</small>
                            </label>
                            <div className="reference-values">
                              <div>
                                <small>当前配置</small>
                                <Value value={row.before} />
                              </div>
                              <div>
                                <small>参考配置</small>
                                {row.after === undefined ? (
                                  <span>
                                    来源未设置
                                    {row.before !== undefined && (
                                      <strong> · 勾选将清除此层设置</strong>
                                    )}
                                  </span>
                                ) : (
                                  <Value value={row.after} />
                                )}
                              </div>
                            </div>
                            {row.after === undefined &&
                              row.before !== undefined && (
                                <p className="reference-warning">
                                  清除后恢复提供商或原生规则的继承。
                                </p>
                              )}
                            {removed.length > 0 && row.after !== undefined && (
                              <p className="reference-warning">
                                采用后移除本地子项：{removed.join("、")}
                              </p>
                            )}
                          </div>
                        );
                      })}
                      {index === 1 && (
                        <p className="muted">
                          请求设置以提供商实际接受的值为准，跨来源时请逐项核对。
                        </p>
                      )}
                      {index === 2 && (
                        <p className="muted">
                          价格属于此参考来源；代理计费可能不同。
                        </p>
                      )}
                    </details>
                  ))}
                  {!selection.some((r) => r.changed) && (
                    <p role="status">当前字段与参考一致，无需应用。</p>
                  )}
                </>
              ) : (
                <div className="reference-placeholder">
                  <h3>找到模型，核对配置</h3>
                  <p>从左侧选择一个来源，查看它与当前配置的差异。</p>
                  <p className="muted">
                    同一模型在不同提供商下的能力和请求设置可能不同。
                  </p>
                </div>
              )}
            </div>
          </div>
          <footer className="reference-footer">
            <div>
              <span>应用后仍需在编辑页保存</span>
              {page?.fetchedAt ? (
                <small>
                  参考更新于 {new Date(page.fetchedAt).toLocaleString()}
                </small>
              ) : null}
            </div>
            <button type="button" onClick={close}>
              取消
            </button>
            <button
              type="button"
              className="primary-action"
              disabled={disabled || !selected || !usable.length}
              onClick={() => {
                if (selected) {
                  onApply(selected, usable);
                  close();
                }
              }}
            >
              应用 {usable.length} 项
            </button>
          </footer>
        </section>
      </Dialog>
    </>
  );
}
