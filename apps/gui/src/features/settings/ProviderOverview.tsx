import { useEffect, useRef, useState } from "react";
import type { ModelCatalogItem, ProviderAccount } from "@pakka/protocol/webui";
import { protocolLabel } from "./ProtocolField.js";
import { record, type Json } from "./modelFields.js";
import type { Target } from "./connectionDraft.js";
import type { PakkaConnection } from "../../integrations/pakka/connection.js";
import { ProviderAuthentication } from "./ProviderAuthentication.js";
import { accountRequest } from "./providerAccounts.js";
const number = (v: unknown) =>
  typeof v === "number" ? v.toLocaleString("en-US") : undefined;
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
  const [base, set] = useState<{ contextWindow?: number; maxTokens?: number }>(
    {},
  );
  useEffect(() => {
    const ctl = new AbortController();
    if (builtin && model && !definition)
      void accountRequest(
        c,
        { op: "defaults", provider: id, model },
        ctl.signal,
      ).then(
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
        {definition
          ? labels(128000, 16384)
          : labels(base.contextWindow, base.maxTokens)}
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
  rows,
  catalogReady,
  config,
  managedRows,
  c,
  select,
  changed,
  updated,
  locked,
}: {
  provider: string;
  account?: ProviderAccount;
  rows: readonly ModelCatalogItem[];
  catalogReady?: boolean;
  config: Record<string, Json>;
  managedRows: ReadonlySet<number>;
  c: PakkaConnection;
  select: (layer: Target["layer"], model?: string) => void;
  changed: () => void;
  updated: () => void;
  locked: boolean;
}) {
  const builtin = account?.builtin ?? false,
    defs = Array.isArray(config.models) ? config.models : [],
    overrides = record(config.modelOverrides),
    [filter, search] = useState(""),
    [busy, setBusy] = useState(false),
    [msg, setMsg] = useState(""),
    [failed, setFailed] = useState(false),
    [discovered, setDiscovered] = useState<readonly string[]>([]),
    [limit, setLimit] = useState(40),
    active = useRef<AbortController | null>(null),
    refreshing = useRef(false);
  useEffect(() => {
    active.current = new AbortController();
    return () => active.current?.abort();
  }, []);
  async function discover() {
    if (!active.current || refreshing.current) return;
    refreshing.current = true;
    const signal = AbortSignal.any([active.current.signal, c.signal]);
    setBusy(true);
    setMsg("");
    try {
      const result = await c.services.request({ op: "provider-models.list", provider }, { signal });
      if (signal.aborted) return;
      setDiscovered(result.ids);
      setLimit(40);
      setMsg(result.ids.length ? `提供商返回了 ${result.ids.length} 个模型。` : "提供商返回了空列表。");
    } catch {
      if (!signal.aborted) setMsg("未能获取列表，请检查提供商的模型列表接口、连接地址和凭据。");
    } finally {
      refreshing.current = false;
      if (!signal.aborted) setBusy(false);
    }
  }
  async function refresh() {
    if (refreshing.current || !active.current) return;
    refreshing.current = true;
    const signal = AbortSignal.any([active.current.signal, c.signal]);
    setBusy(true);
    setMsg("");
    try {
      const r = await c.services.request(
        { op: "model-catalog.refresh", provider, allowNetwork: true },
        { signal },
      );
      if (signal.aborted) return;
      if (r.status !== "ready") throw Error();
      setFailed(false);
      setMsg("已重新读取此提供商的模型目录。");
      updated();
    } catch {
      if (!signal.aborted) {
        setFailed(true);
        setMsg("目录更新未确认，保留上次读取的列表和本机设置。");
      }
    } finally {
      refreshing.current = false;
      if (!signal.aborted) setBusy(false);
    }
  }
  type Row = {
    id: string;
    layer: Target["layer"];
    values: Record<string, Json>;
    item?: ModelCatalogItem;
    badge?: string;
    managed?: boolean;
    disabled?: boolean;
  };
  const byId = new Map(
    rows.filter((m) => m.type === "chat").map((m) => [m.id, m]),
  );
  const list: Row[] = [],
    existing = new Set<string>();
  for (const [index, value] of defs.entries()) {
    const v = record(value),
      id = v.id;
    if (typeof id !== "string") {
      list.push({
        id: "未识别模型条目",
        layer: "definition",
        values: {},
        disabled: true,
      });
      continue;
    }
    existing.add(id);
    list.push({
      id,
      layer: "definition",
      values: v,
      item: byId.get(id),
      managed: managedRows.has(index),
      badge: Object.hasOwn(overrides, id) ? "本地定义" : undefined,
    });
  }
  for (const [id, value] of Object.entries(overrides)) {
    existing.add(id);
    list.push({
      id,
      layer: "override",
      values: record(value),
      item: byId.get(id),
      badge: Object.keys(record(value)).length ? "目录覆盖" : undefined,
    });
  }
  if (builtin)
    for (const m of rows) {
      if (m.type === "chat" && existing.has(m.id)) continue;
      list.push({
        id: m.id,
        layer: "new-override",
        values: {},
        item: m,
        disabled: m.type !== "chat",
        badge: m.type !== "chat" ? m.type : undefined,
      });
    }
  const listed = new Set(list.map(row => row.id));
  for (const id of discovered) {
    if (!listed.has(id)) list.push({ id, layer: "new-definition", values: {}, badge: builtin ? "提供商已列出" : "可添加", disabled: builtin });
  }
  const hasDiscovery = c.serviceFeatures.includes("provider-models.list");
  const filtered = list.filter((r) =>
    `${r.id} ${r.item?.name ?? ""}`
      .toLowerCase()
      .includes(filter.trim().toLowerCase()),
  );
  return (
    <article className="surface flow provider-overview">
      <header className="directory-heading">
        <div>
          <p className="eyebrow">
            {builtin ? "Pi 内置提供商" : "自定义提供商"}
          </p>
          <h2>{String(config.name || account?.name || provider)}</h2>
          <small className="muted">
            {builtin
              ? provider
              : protocolLabel(String(config.api ?? "")).replace(
                  / \([^()]+\)$/u,
                  "",
                )}
          </small>
        </div>
        {!builtin && (
          <button
            type="button"
            disabled={locked}
            onClick={() => select("connection")}
          >
            连接设置
          </button>
        )}
      </header>
      {builtin && account?.source === "connection_review" && (
        <p role="status">
          此内置提供商的连接目标需要核对，已暂停本机使用。请在高级连接设置中恢复
          Pi 原生连接，或为代理新建独立提供商。
        </p>
      )}
      {builtin && account && (
        <ProviderAuthentication
          c={c}
          p={account}
          changed={changed}
          refresh={refresh}
        />
      )}
      <section className="flow compact provider-models">
        <div className="directory-heading">
          <h3>
            模型 <small>{list.length}</small>
          </h3>
          <div className="actions">
          <button type="button" disabled={locked || busy || !hasDiscovery} onClick={() => void discover()}>
            获取提供商模型列表
          </button>
          <button
            type="button"
            disabled={locked || busy}
            onClick={() =>
              builtin ? void refresh() : select("new-definition")
            }
          >
            {builtin
              ? busy
                ? "正在更新…"
                : failed
                  ? "重试刷新"
                  : "刷新列表"
              : "添加模型"}
          </button>
          </div>
        </div>
        {!hasDiscovery && <small>此节点需更新 Pakka 后才能获取提供商模型列表。</small>}
        {msg && <small role="status">{msg}</small>}
        {!msg && builtin && catalogReady === false && (
          <small>目录读取未确认，可重试刷新。</small>
        )}
        {list.length > 10 && (
          <label className="field">
            查找模型
            <input
              type="search"
              value={filter}
              onChange={(e) => {
                search(e.target.value);
                setLimit(40);
              }}
            />
          </label>
        )}
        <div className="directory-rows">
          {filtered.slice(0, limit).map((r, i) => {
            const meta =
                r.layer === "definition"
                  ? r.values
                  : { ...r.item?.parameters, ...r.values },
              n = Object.keys(r.values).filter((k) => k !== "id").length,
              capacity = [
                number(meta.contextWindow) &&
                  `上下文 ${number(meta.contextWindow)}`,
                number(meta.maxTokens) && `输出 ${number(meta.maxTokens)}`,
              ]
                .filter(Boolean)
                .join(" · "),
              image = Array.isArray(r.values.input)
                ? r.values.input.includes("image")
                : r.layer !== "definition" && r.item?.input.includes("image");
            return (
              <button
                type="button"
                className="directory-row"
                key={`${r.layer}:${r.id}:${i}`}
                disabled={locked || r.disabled}
                onClick={() => select(r.layer, r.id)}
              >
                <span className="row-copy">
                  <strong>{r.id}</strong>
                  {capacity && <small>{capacity}</small>}
                </span>
                <span className="row-marks">
                  {r.badge && <span>{r.badge}</span>}
                  {meta.reasoning === true && <span>Thinking</span>}
                  {image && <span>图像输入</span>}
                  {r.layer === "override" && n > 0 && (
                    <span>已调整 {n} 项</span>
                  )}
                  {r.layer === "definition" && !n && (
                    <span>{r.managed ? "含宿主设置" : "仅 ID"}</span>
                  )}
                </span>
                <svg
                  width="16"
                  height="16"
                  viewBox="0 0 24 24"
                  aria-hidden="true"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.6"
                >
                  <path d="m9 5 7 7-7 7" />
                </svg>
              </button>
            );
          })}
        </div>
        {!filtered.length && (
          <p className="muted">
            {catalogReady === undefined && builtin
              ? "正在读取目录…"
              : "没有匹配的模型。"}
          </p>
        )}
        {filtered.length > limit && (
          <button type="button" onClick={() => setLimit((n) => n + 40)}>
            显示更多模型
          </button>
        )}
        {!builtin && (
          <small className="muted">
            仅显示本地填写的参数。打开模型可查看运行默认值。
          </small>
        )}
      </section>
      {builtin && (
        <details>
          <summary>高级连接设置</summary>
          <p>
            编辑它们可能产生意外影响。连接地址与协议会影响使用此提供商的对话。订阅登录使用
            Pi 信任的连接；代理请使用独立的自定义提供商 ID。
          </p>
          <div className="actions">
            <button
              type="button"
              disabled={locked}
              onClick={() => select("connection")}
            >
              编辑连接设置
            </button>
            <button
              type="button"
              disabled={locked}
              onClick={() => select("new-provider")}
            >
              新建自定义提供商
            </button>
          </div>
        </details>
      )}
    </article>
  );
}
