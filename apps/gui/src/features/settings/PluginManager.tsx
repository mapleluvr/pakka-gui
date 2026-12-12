import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { TextInput } from "@astryxdesign/core/TextInput";
import { Selector } from "@astryxdesign/core/Selector";
import { UiIcon } from "@pakka/webui-sdk/icons";
import { ManagedDialog } from "../../ui/ManagedDialog.js";
import { focusFirstVisible } from "../../ui/useFocusReturn.js";
import type {
  ExtensionFacet,
  ExtensionRegistration,
  ExtensionUiEntry,
} from "@pakka/protocol/extensions";
import type { UiContext } from "@pakka/webui-sdk";
import type { PocketClientResult } from "@pakka/client/pocket";
import type { AgentRef } from "@pakka/protocol/pocket";
import type { ExtensionSettingsBindings } from "./ExtensionSettingsView.js";
import { extensionUiId } from "../../integrations/pakka/extensions.js";
import "./plugins.css";

export interface PluginItem {
  extension: string;
  facet: ExtensionFacet;
  registration?: ExtensionRegistration;
}
const labels = { ready: "已启用", disabled: "已停用", unknown: "待检查" };
const places = {
  conversation: "对话菜单",
  workbench: "工作台",
  settings: "插件配置",
};
type Row = NonNullable<
  Extract<PocketClientResult, { kind: "list" }>["navigation"]
>[number];

export function PluginManager({
  items,
  pending,
  ui,
  bindings,
  controls,
}: {
  items: readonly PluginItem[];
  pending: readonly { extension: string; facet: ExtensionFacet }[];
  ui: UiContext;
  bindings: ExtensionSettingsBindings;
  controls(item: PluginItem): ReactNode;
}) {
  const [selection, setSelection] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("all");
  const [tab, setTab] = useState("overview");
  const [error, setError] = useState("");
  const [choose, setChoose] = useState<ExtensionUiEntry | null>(null);
  const [conversations, setConversations] = useState<readonly Row[]>([]);
  const [searchConversation, setSearchConversation] = useState("");
  const [loading, setLoading] = useState(false);
  const selectionRead = useRef<AbortController | null>(null);
  const lastDirectoryTrigger = useRef<HTMLElement | null>(null);
  const host = useSyncExternalStore(
    bindings.registry.subscribe,
    bindings.registry.getSnapshot,
  );
  useEffect(() => () => selectionRead.current?.abort(), [ui]);
  const ids = [
    ...new Set([
      ...items.map((item) => item.extension),
      ...pending.map((item) => item.extension),
    ]),
  ].sort();
  const group = (id: string) => items.filter((item) => item.extension === id);
  const manifestFor = (members: readonly PluginItem[]) =>
    members.find((item) => item.facet === "webui" && item.registration)
      ?.registration?.manifest ??
    members.find((item) => item.registration)?.registration?.manifest;
  const needsCheck = (id: string) =>
    pending.some((item) => item.extension === id) ||
    group(id).some(
      (item) => item.registration?.phase === "unknown" || !item.registration,
    );
  const shown = ids.filter((id) => {
    const members = group(id),
      manifest = manifestFor(members);
    return (
      `${id} ${manifest?.title ?? ""} ${manifest?.metadata?.description ?? ""}`
        .toLowerCase()
        .includes(query.trim().toLowerCase()) &&
      (filter === "all" ||
        (filter === "attention"
          ? needsCheck(id)
          : members.some((item) => item.registration?.phase === filter)))
    );
  });
  const members = selection ? group(selection) : [];
  const manifest = manifestFor(members);
  const metadata = manifest?.metadata;
  const selectedItems = [...members];
  for (const original of pending.filter((item) => item.extension === selection))
    if (!selectedItems.some((item) => item.facet === original.facet))
      selectedItems.push(original);
  function select(id: string) {
    if (document.activeElement instanceof HTMLElement) {
      lastDirectoryTrigger.current = document.activeElement;
    }
    setSelection(id);
    setTab("overview");
    setError("");
  }
  async function chooseConversation(entry: ExtensionUiEntry) {
    selectionRead.current?.abort();
    const controller = new AbortController();
    selectionRead.current = controller;
    const signal = AbortSignal.any([
      controller.signal,
      ui.signal,
      bindings.connection.signal,
    ]);
    setChoose(entry);
    setError("");
    setLoading(true);
    setConversations([]);
    try {
      const result = await bindings.connection.workbench.request(
        { op: "list" },
        { signal },
      );
      signal.throwIfAborted();
      if (result.kind === "list") setConversations(result.navigation ?? []);
    } catch {
      if (!signal.aborted) setError("对话列表未能读取，请重试。");
    } finally {
      if (!signal.aborted) setLoading(false);
    }
  }
  async function openFor(target: AgentRef) {
    if (!choose || !selection) return;
    setLoading(true);
    setError("");
    try {
      await bindings.extensions.runEntry(
        target,
        selection,
        choose.id,
        AbortSignal.any([
          ui.signal,
          bindings.connection.signal,
          ...(selectionRead.current ? [selectionRead.current.signal] : []),
        ]),
      );
      setChoose(null);
    } catch {
      if (!ui.signal.aborted)
        setError("原对话或插件当前不可用。请核对权限后重试。");
    } finally {
      if (!ui.signal.aborted) setLoading(false);
    }
  }
  async function activate(entry: ExtensionUiEntry) {
    if (entry.scope === "conversation") {
      await chooseConversation(entry);
      return;
    }
    const current = host.entries.find(
      (item) =>
        item.plugin === extensionUiId(selection!) && item.id === entry.id,
    );
    try {
      if (!current) throw new Error("unavailable");
      await current.run();
    } catch {
      if (!ui.signal.aborted) setError("此入口尚未装载，请刷新插件状态。");
    }
  }
  return (
    <div className="plugin-manager" data-detail={!!selection}>
      <section className="plugin-directory" aria-label="插件列表">
        <div className="plugin-directory-filter">
          <TextInput
            label="搜索插件"
            isLabelHidden
            placeholder="搜索插件"
            value={query}
            onChange={setQuery}
            controlClassName="touch-control"
          />
          <Selector
            label="插件状态"
            isLabelHidden
            value={filter}
            onChange={setFilter}
            options={[
              { value: "all", label: "全部状态" },
              { value: "ready", label: "已启用" },
              { value: "disabled", label: "已停用" },
              { value: "attention", label: "待检查" },
            ]}
            presentation="adaptive"
            controlClassName="touch-control"
          />
        </div>
        {!!pending.length && (
          <button
            type="button"
            className="plugin-pending-shortcut"
            onClick={() => {
              setFilter("all");
              setQuery("");
              select(pending[0]!.extension);
              setTab("capabilities");
            }}
          >
            有原控制请求待核对
          </button>
        )}
        <div className="plugin-directory-results">
          {shown.map((id) => {
            const members = group(id),
              manifest = manifestFor(members),
              attention = needsCheck(id);
            return (
              <button
                type="button"
                className="plugin-directory-row"
                key={id}
                aria-pressed={selection === id}
                onClick={() => select(id)}
              >
                <UiIcon name="grid" />
                <span>
                  <strong>{manifest?.title ?? id}</strong>
                  <small>
                    {manifest?.metadata?.description ?? "元信息待完善"}
                  </small>
                  <small>
                    {attention
                      ? "待检查"
                      : members.every(
                            (item) => item.registration?.phase === "disabled",
                          )
                        ? "已停用"
                        : "已启用"}
                  </small>
                </span>
                <UiIcon name="chevron" />
              </button>
            );
          })}
          {!shown.length && <p className="muted">没有匹配的插件。</p>}
        </div>
      </section>
      <section className="plugin-detail" aria-label="插件详情">
        {selection ? (
          <>
            <header className="plugin-detail-heading">
              <button
                type="button"
                className="plugin-back"
                onClick={() => {
                  setSelection(null);
                  requestAnimationFrame(() => {
                    focusFirstVisible([lastDirectoryTrigger.current]);
                  });
                }}
              >
                <UiIcon name="chevron" />
                插件列表
              </button>
              <h2>{manifest?.title ?? selection}</h2>
              <p className="muted">
                {metadata?.description ?? "此插件尚未提供完整元信息。"}
              </p>
            </header>
            <nav className="plugin-detail-tabs" aria-label="插件详情分类">
              {[
                ["overview", "概览"],
                ["capabilities", "能力与状态"],
                ["technical", "技术信息"],
              ].map(([id, label]) => (
                <button
                  type="button"
                  key={id}
                  aria-pressed={tab === id}
                  onClick={() => setTab(id!)}
                >
                  {label}
                </button>
              ))}
            </nav>
            <div className="plugin-detail-content">
              {error && !choose && <p role="alert">{error}</p>}
              {tab === "overview" && (
                <div className="flow">
                  {metadata && (
                    <>
                      <section>
                        <h3>如何使用</h3>
                        <p>{metadata.interaction}</p>
                      </section>
                      <section>
                        <h3>能力与数据用途</h3>
                        <p>{metadata.capabilities}</p>
                      </section>
                      <dl className="plugin-metadata">
                        <dt>发布方</dt>
                        <dd>{metadata.publisher}</dd>
                        <dt>声明来源</dt>
                        <dd>{metadata.source}</dd>
                        <dt>版本</dt>
                        <dd>{manifest?.version}</dd>
                      </dl>
                    </>
                  )}
                  <section>
                    <h3>从哪里使用</h3>
                    {(manifest?.entries ?? []).map((entry) => (
                      <button
                        type="button"
                        key={entry.id}
                        className="plugin-registered-entry"
                        onClick={() => void activate(entry)}
                        disabled={
                          !members.some(
                            (item) =>
                              item.facet === "webui" &&
                              item.registration?.phase === "ready",
                          )
                        }
                      >
                        <UiIcon
                          name={
                            entry.location === "settings" ? "settings" : "grid"
                          }
                        />
                        <span>
                          {entry.title}
                          <small>
                            {places[entry.location]}
                            {entry.scope === "conversation"
                              ? " · 选择对话"
                              : ""}
                          </small>
                        </span>
                        <UiIcon name="chevron" />
                      </button>
                    ))}
                    {!manifest?.entries?.length && (
                      <p className="muted">
                        未登记标准入口。
                        {metadata
                          ? "使用方式见插件说明。"
                          : "可查看已提供的能力。"}
                      </p>
                    )}
                    {!!manifest?.residents?.length && (
                      <p>
                        驻留界面：
                        {manifest.residents
                          .map((resident) => resident.title)
                          .join("、")}
                      </p>
                    )}
                  </section>
                </div>
              )}
              <div hidden={tab !== "capabilities"} className="flow">
                {selectedItems.map((item) => (
                  <div key={`${item.extension}/${item.facet}`}>
                    {controls(item)}
                  </div>
                ))}
              </div>
              {tab === "technical" && (
                <div className="flow">
                  <p className="identifier">ID：{selection}</p>
                  {selectedItems.map((item) => (
                    <section key={item.facet}>
                      <h3>{item.facet}</h3>
                      <p>
                        {item.registration
                          ? labels[item.registration.phase]
                          : "当前未发现"}{" "}
                        · {item.registration?.manifest.version ?? "未知版本"}
                      </p>
                      <p className="identifier">
                        generation：{item.registration?.generation ?? "未知"}
                      </p>
                      {item.facet === "webui" && (
                        <p>
                          UI API{" "}
                          {item.registration?.manifest.facets.webui?.api ??
                            "未知"}{" "}
                          ·{" "}
                          {item.registration?.manifest.facets.webui?.runtime ??
                            "未知 runtime"}
                        </p>
                      )}
                    </section>
                  ))}
                </div>
              )}
            </div>
          </>
        ) : (
          <p className="muted plugin-detail-empty">
            选择插件，查看用途、使用入口与能力状态。
          </p>
        )}
      </section>
      <ManagedDialog
        isOpen={!!choose}
        onOpenChange={(open) => {
          if (!open) {
            selectionRead.current?.abort();
            setChoose(null);
          }
        }}
        width="min(560px, calc(100vw - 24px))"
        maxHeight="calc(100dvh - 32px)"
        aria-label="选择对话使用插件"
      >
        <div className="plugin-target-picker">
          <header className="pane-heading">
            <h2>{choose?.title}</h2>
            <button
              type="button"
              className="icon-button"
              aria-label="关闭对话选择"
              onClick={() => {
                selectionRead.current?.abort();
                setChoose(null);
              }}
            >
              <UiIcon name="close" />
            </button>
          </header>
          <p className="muted">选择功能所属的 Conversation。</p>
          <TextInput
            label="搜索目标对话"
            isLabelHidden
            value={searchConversation}
            onChange={setSearchConversation}
            placeholder="搜索对话或 Session"
            controlClassName="touch-control"
          />
          {error && <p role="alert">{error}</p>}
          {loading && <p role="status">正在读取…</p>}
          <div className="plugin-target-results">
            {conversations
              .filter(
                (row) =>
                  !row.archived &&
                  `${row.name} ${row.ref.sessionId}`
                    .toLowerCase()
                    .includes(searchConversation.toLowerCase()),
              )
              .map((row) => (
                <button
                  key={JSON.stringify(row.ref)}
                  type="button"
                  className="plugin-registered-entry"
                  disabled={loading}
                  onClick={() => void openFor(row.ref)}
                >
                  <UiIcon name="chat" />
                  <span>
                    {row.name}
                    <small>所属 Session：{row.ref.sessionId}</small>
                  </span>
                  <UiIcon name="chevron" />
                </button>
              ))}
          </div>
          {error && choose && (
            <button
              type="button"
              onClick={() => void chooseConversation(choose)}
            >
              重读对话
            </button>
          )}
        </div>
      </ManagedDialog>
    </div>
  );
}
