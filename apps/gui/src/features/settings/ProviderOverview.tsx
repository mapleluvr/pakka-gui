import { discoveryFailure, catalogFilter } from "./providerCatalog.js";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ModelCatalogItem, ProviderAccount } from "@pakka/protocol/webui";
import { record, type Json } from "./modelFields.js";
import type { Target } from "./connectionDraft.js";
import type { PakkaConnection } from "../../integrations/pakka/connection.js";
import { ProviderAuthentication } from "./ProviderAuthentication.js";
import { accountRequest } from "./providerAccounts.js";
import { Button } from "@astryxdesign/core/Button";
import { TextInput } from "@astryxdesign/core/TextInput";
import { UiIcon } from "../../sdk/icons.js";
import { hasThinkingConflict } from "./modelConnectionsRedesign.js";
const number = (v: unknown) => (typeof v === "number" ? v.toLocaleString("en-US") : undefined);
export function ModelDefaults({
  c,
  builtin,
  id,
  model,
  item,
  definition,
}: {
  c: PakkaConnection;
  builtin: boolean;
  id: string;
  model: string;
  item?: ModelCatalogItem;
  definition: boolean;
}) {
  const [base, set] = useState<{ contextWindow?: number; maxTokens?: number }>({});
  useEffect(() => {
    const ctl = new AbortController();
    if (builtin && model && !definition)
      void accountRequest(c, { op: "defaults", provider: id, model }, ctl.signal).then(
        (r) => {
          if (!ctl.signal.aborted && r.kind === "defaults") set(r);
        },
        () => {},
      );
    return () => ctl.abort();
  }, [c, builtin, id, model, definition]);
  const labels = (a: unknown, b: unknown) =>
    `上下文 ${number(a) ?? "未报告"} · 最大输出 ${number(b) ?? "未报告"}`;
  return (
    <div className="model-defaults">
      <small>
        {definition ? "Pi 模型定义默认" : "Pi 目录默认"}：
        {definition ? labels(128000, 16384) : labels(base.contextWindow, base.maxTokens)}
      </small>
      {item && (
        <small>
          当前生效：
          {labels(item.parameters.contextWindow, item.parameters.maxTokens)}
        </small>
      )}
    </div>
  );
}
export function ProviderOverview({
  provider,
  account,
  identityKnown,
  rows,
  catalogReady,
  config,
  managedRows,
  c,
  select,
  changed,
  updated,
  locked,
  merge,
}: {
  provider: string;
  account?: ProviderAccount;
  identityKnown: boolean;
  rows: readonly ModelCatalogItem[];
  catalogReady?: boolean;
  config: Record<string, Json>;
  managedRows: ReadonlySet<number>;
  c: PakkaConnection;
  select(layer: Target["layer"], model?: string): void;
  changed(): void;
  updated(): void;
  locked: boolean;
  merge(ids: readonly string[]): void;
}) {
  const builtin = identityKnown && account?.builtin === true;
  const custom = identityKnown && account?.builtin === false;
  const defs = Array.isArray(config.models) ? config.models : [],
    overrides = record(config.modelOverrides);
  const [filter, search] = useState(""),
    [source, setSource] = useState("all"),
    [refreshed, setRefreshed] = useState(false),
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState("");
  const [discovered, setDiscovered] = useState<readonly string[] | null>(null),
    [selected, setSelected] = useState<Set<string>>(new Set()),
    [limit, setLimit] = useState(40);
  const active = useRef<AbortController | null>(null),
    refreshing = useRef(false);
  useEffect(() => {
    const ctl = new AbortController();
    active.current = ctl;
    return () => ctl.abort();
  }, [c, provider]);
  // A preview belongs to one account snapshot. A late discovery must never feed another account.
  const discovery = useRef<AbortController | null>(null);
  useLayoutEffect(() => {
    const ctl = new AbortController();
    discovery.current = ctl;
    setMessage("");
    setDiscovered(null);
    setSelected(new Set());
    if (!identityKnown) setRefreshed(false);
    return () => ctl.abort();
  }, [c, provider, account, identityKnown]);
  async function request(discover: boolean) {
    if (refreshing.current || !active.current || (discover && (!identityKnown || locked))) return;
    refreshing.current = true;
    setBusy(true);
    setMessage("");
    const lifetime = active.current.signal;
    const signal = AbortSignal.any([
      lifetime,
      c.signal,
      ...(discover && discovery.current ? [discovery.current.signal] : []),
    ]);
    setDiscovered(null);
    setSelected(new Set());
    if (!discover) setRefreshed(false);
    try {
      if (discover) {
        const result = await c.services.request(
          { op: "provider-models.list", provider },
          { signal },
        );
        signal.throwIfAborted();
        setDiscovered([...new Set(result.ids)]);
        if (!result.ids.length) setMessage("提供商此次未列出模型。主机目录保持不变。");
      } else {
        const r = await c.services.request(
          { op: "model-catalog.refresh", provider, allowNetwork: true },
          { signal },
        );
        signal.throwIfAborted();
        if (r.status !== "ready") throw Error();
        updated();
        setRefreshed(true);
      }
    } catch (reason) {
      if (!signal.aborted)
        setMessage(
          discover
            ? discoveryFailure(reason, account)
            : "目录更新未确认，保留上次读取的目录和本机设置。",
        );
    } finally {
      refreshing.current = false;
      if (!lifetime.aborted) setBusy(false);
    }
  }
  type Row = {
    id: string;
    layer: Target["layer"];
    values: Record<string, Json>;
    item?: ModelCatalogItem;
    managed?: boolean;
    disabled?: boolean;
  };
  const byId = new Map(rows.filter((m) => m.type === "chat").map((m) => [m.id, m]));
  const list: Row[] = defs.map((v, index) => {
    const values = record(v);
    return {
      id: typeof values.id === "string" ? values.id : "未识别模型条目",
      layer: "definition",
      values,
      item: byId.get(String(values.id)),
      managed: managedRows.has(index),
      disabled: typeof values.id !== "string",
    };
  });
  for (const [id, value] of Object.entries(overrides))
    list.push({ id, layer: "override", values: record(value), item: byId.get(id) });
  const local = new Set(list.map((r) => r.id));
  if (!custom)
    for (const item of rows)
      if (!local.has(item.id))
        list.push({
          id: item.id,
          layer: "new-override",
          values: {},
          item,
          disabled: !builtin || item.type !== "chat",
        });
  const known = new Set([...local, ...rows.map((m) => m.id)]);
  const fresh = (discovered ?? []).filter((id) => !known.has(id));
  const selection = [...selected].filter((id) => fresh.includes(id));
  const canMerge =
    custom && !locked && !busy && typeof config.api === "string" && !!config.api.trim();
  const query = catalogFilter(provider, filter);
  const filtered = list.filter(
    (r) =>
      (!builtin ||
        source === "all" ||
        (source === "override" ? r.layer === "override" : r.layer === "new-override")) &&
      [r.id, r.values.name, r.item?.name].join(" ").toLowerCase().includes(query),
  );
  return (
    <article className="flow provider-overview">
      {builtin && account?.source === "connection_review" && (
        <p className="mc-warning" role="status">
          此内置连接目标需要核对。请在提供商配置中恢复 Pi 原生连接，代理请使用独立提供商。
        </p>
      )}
      {account?.builtin && (
        <ProviderAuthentication
          c={c}
          p={account}
          current={identityKnown}
          locked={locked}
          changed={changed}
          refresh={() => request(false)}
        />
      )}
      <div className="mc-model-toolbar settings-action-row">
        <TextInput
          label="查找模型"
          type="search"
          value={filter}
          onChange={(v) => {
            search(v);
            setLimit(40);
          }}
        />
        <Button
          label="获取提供商模型列表"
          isDisabled={
            locked || busy || !identityKnown || !c.serviceFeatures.includes("provider-models.list")
          }
          onClick={() => void request(true)}
        />
        {identityKnown && (
          <Button
            label={builtin ? "刷新 Pi 目录" : "+ 添加模型"}
            isDisabled={locked || busy}
            onClick={() => (builtin ? void request(false) : select("new-definition"))}
          />
        )}
      </div>
      {builtin && (
        <fieldset className="mc-chips" aria-label="模型来源筛选">
          {[
            ["all", "全部"],
            ["override", "有本地覆盖"],
            ["default", "目录默认"],
          ].map(([value, label]) => (
            <Button
              key={value}
              label={label!}
              variant={source === value ? "secondary" : "ghost"}
              aria-pressed={source === value}
              onClick={() => setSource(value!)}
            />
          ))}
        </fieldset>
      )}
      {!c.serviceFeatures.includes("provider-models.list") && (
        <small>此节点需更新 Pakka 后才能获取提供商模型列表。</small>
      )}
      {message ? (
        <p role="status">{message}</p>
      ) : (
        refreshed &&
        builtin &&
        catalogReady &&
        !busy && <p role="status">Pi 目录已刷新 · {byId.size} 个聊天模型</p>
      )}
      {discovered && discovered.length > 0 && (
        <section className="mc-discovery flow compact" aria-label="端点发现预览">
          <div className="directory-heading">
            <h3>端点发现预览</h3>
            <Button label="收起预览" variant="ghost" onClick={() => setDiscovered(null)} />
          </div>
          <p>
            端点返回 {discovered.length} · 已在目录或本地配置 {discovered.length - fresh.length} ·
            新发现 {fresh.length}
          </p>
          {builtin && (
            <p>在线列表仅供核对。请刷新 Pi 目录，主机载入聊天模型定义后才能在对话中选择。</p>
          )}
          {custom && (
            <>
              <div className="actions">
                <Button
                  label="全选新模型"
                  isDisabled={!canMerge}
                  onClick={() => setSelected(new Set(fresh))}
                />
                <Button
                  label={`批量合并已选（${selection.length} 个）`}
                  isDisabled={!canMerge || !selection.length || selection.length > 64}
                  onClick={() => merge(selection)}
                />
              </div>
              {selection.length > 64 && (
                <p role="alert">
                  单次最多 64 项，请先选前 64 项。
                  <Button
                    label="只选前 64 项"
                    onClick={() => setSelected(new Set(selection.slice(0, 64)))}
                  />
                </p>
              )}
              {!config.api && <p>请先在提供商配置中设置默认 API 协议。</p>}
            </>
          )}
          <div className="mc-discovery-list">
            {discovered.map((id) => (
              <div key={id} className="mc-discovery-row">
                {custom && !known.has(id) && (
                  <input
                    type="checkbox"
                    aria-label={`选择 ${id}`}
                    checked={selected.has(id)}
                    disabled={!canMerge}
                    onChange={(e) => {
                      const next = new Set(selected);
                      if (e.target.checked) next.add(id);
                      else next.delete(id);
                      setSelected(next);
                    }}
                  />
                )}
                <code>{id}</code>
                <span className="mc-badge">
                  {known.has(id) ? "已在目录" : custom ? "新发现" : "提供商已列出"}
                </span>
                {custom && !known.has(id) && (
                  <Button
                    label="添加并配置"
                    isDisabled={locked || busy}
                    onClick={() => select("new-definition", id)}
                  />
                )}
              </div>
            ))}
          </div>
        </section>
      )}
      <div className="directory-rows">
        {filtered.slice(0, limit).map((r, i) => {
          const meta = { ...r.item?.parameters, ...r.values },
            conflict = hasThinkingConflict(meta);
          const reasoning = r.values.reasoning ?? r.item?.parameters.reasoning;
          const image = Array.isArray(r.values.input)
            ? r.values.input.includes("image")
            : r.item?.input?.includes("image");
          return (
            <Button
              key={`${r.layer}:${r.id}:${i}`}
              label={r.id}
              className="directory-row"
              variant="ghost"
              width="fill"
              isDisabled={locked || r.disabled}
              onClick={() => select(r.layer, r.id)}
            >
              <span className="mc-directory-row-inner">
                <span className="row-copy">
                  <code>{r.id}</code>
                  {(r.values.name || r.item?.name) && (
                    <span>{String(r.values.name || r.item?.name)}</span>
                  )}
                  <small>
                    上下文 {number(meta.contextWindow) ?? "未报告"} · 最大输出{" "}
                    {number(meta.maxTokens) ?? "未报告"}
                  </small>
                  {conflict && <small className="mc-warning-text">Thinking 映射当前不生效</small>}
                </span>
                <span className="row-marks">
                  <span className="mc-badge" data-tone="explicit">
                    {({ definition: "本地定义", override: "目录覆盖" } as Record<string, string>)[
                      r.layer
                    ] ?? (builtin ? "Pi 目录默认" : "运行目录")}
                  </span>
                  {reasoning !== undefined && (
                    <span className="mc-badge" data-tone={reasoning ? "explicit" : "inherited"}>
                      {reasoning ? "Thinking" : "Thinking: false"}
                    </span>
                  )}
                  {image && (
                    <span className="mc-badge" data-tone="explicit">
                      图像
                    </span>
                  )}
                  {r.layer === "definition" && Object.keys(r.values).length === 1 && (
                    <span>{r.managed ? "含宿主设置" : "仅定义 ID"}</span>
                  )}
                </span>
                <UiIcon name="chevron" strokeWidth="1.65" />
              </span>
            </Button>
          );
        })}
      </div>
      {!filtered.length && (
        <p role="status">
          {!custom && !catalogReady
            ? catalogReady === undefined
              ? "正在读取目录…"
              : "目录暂不可读，本地无匹配项。请重新读取配置。"
            : builtin && source !== "all"
              ? "当前筛选没有匹配的模型，请切换到「全部」。"
              : builtin && query
                ? refreshed
                  ? "刷新后仍无匹配。请核对模型 ID 和主机版本。"
                  : "主机目录中没有匹配的模型。请核对模型 ID，或刷新 Pi 目录。"
                : "没有匹配的模型。"}
        </p>
      )}
      {filtered.length > limit && (
        <Button label="显示更多模型" onClick={() => setLimit((n) => n + 40)} />
      )}
    </article>
  );
}
