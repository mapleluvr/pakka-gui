import { useEffect, useState, type MouseEvent } from "react";
import { describeModpack } from "../features/fleet/modpack-status.js";
import { Button } from "@astryxdesign/core/Button";
import type { PocketClientResult } from "@pakka/client/pocket";
import type { RegistrySnapshot } from "../host/registry.js";
import type { PakkaConnection } from "../integrations/pakka/connection.js";
import { conversationResource } from "../integrations/pakka/resources.js";
import { viewHref } from "../host/links.js";
import { BrandMark } from "../ui/BrandMark.js";
import { useFleet } from "../features/fleet/FleetContext.js";
import {
  endpointKindLabel,
  nodeHealthTone,
  useFleetUi,
} from "../features/fleet/FleetUiContext.js";
import { LocalDiagnostics } from "../features/fleet/LocalDiagnostics.js";
import { endpointKind } from "../features/fleet/roster.js";
import "./home.css";

type Listing = Extract<PocketClientResult, { kind: "list" }>;
type LinkClick = (event: MouseEvent<HTMLAnchorElement>) => void;

function ArrowIcon() {
  return (
    <svg
      aria-hidden="true"
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
    >
      <path
        d="M5 12h14m-6-6 6 6-6 6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function PlusIcon() {
  return (
    <svg
      aria-hidden="true"
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
    >
      <path d="M12 5v14M5 12h14" strokeLinecap="round" />
    </svg>
  );
}

function HomeConversations({
  connection,
  nodeLabel,
  linkClick,
}: {
  connection: PakkaConnection;
  nodeLabel: string | null;
  linkClick: LinkClick;
}) {
  const [listing, setListing] = useState<Listing | null>(null);
  const [failed, setFailed] = useState(false);
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, connection.signal]);
    setListing(null);
    setFailed(false);
    void connection.workbench
      .request({ op: "list" }, { signal })
      .then((result) => {
        if (signal.aborted) return;
        if (result.kind !== "list")
          throw new Error("Conversation list unavailable");
        setListing(result);
      })
      .catch(() => {
        if (!signal.aborted) setFailed(true);
      });
    return () => controller.abort();
  }, [connection, refresh]);
  const rows = (listing?.navigation ?? [])
    .filter((row) => !row.archived)
    .sort((a, b) => a.name.localeCompare(b.name))
    .slice(0, 4);
  return (
    <section
      className="home-conversations"
      aria-labelledby="home-conversations-title"
    >
      <div className="home-section-heading">
        <h2 id="home-conversations-title">继续工作</h2>
        <a
          href={viewHref({ plugin: "conversations", view: "workspace" })}
          onClick={linkClick}
        >
          全部对话 <ArrowIcon />
        </a>
      </div>
      {failed && (
        <div className="home-empty" role="status">
          <p>暂时无法读取对话列表。</p>
          <Button
            label="重新读取"
            variant="ghost"
            onClick={() => setRefresh((value) => value + 1)}
          />
        </div>
      )}
      {!failed && !listing && (
        <p className="home-empty" role="status">
          正在读取对话…
        </p>
      )}
      {listing && rows.length === 0 && (
        <p className="home-empty">前往工作台，打开或创建一个对话。</p>
      )}
      {listing && rows.length > 0 && (
        <ul className="home-conversation-list">
          {rows.map((row) => (
            <li key={JSON.stringify(row.ref)}>
              <a
                href={viewHref({
                  plugin: "conversations",
                  view: "history",
                  resource: conversationResource(row.ref),
                })}
                onClick={linkClick}
              >
                <span className="home-conversation-icon" aria-hidden="true">
                  <svg
                    aria-hidden="true"
                    width="22"
                    height="22"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.5"
                  >
                    <path
                      d="M5 4.5h14a1.5 1.5 0 0 1 1.5 1.5v10a1.5 1.5 0 0 1-1.5 1.5h-8L5 21v-3.5H4A1.5 1.5 0 0 1 2.5 16V6A1.5 1.5 0 0 1 4 4.5Z"
                      strokeLinejoin="round"
                    />
                    <path d="M7 9h10M7 13h6" strokeLinecap="round" />
                  </svg>
                </span>
                <span className="home-conversation-meta">
                  <span className="home-conversation-name">{row.name}</span>
                  <span className="home-conversation-sub">
                    {nodeLabel ? `${nodeLabel} · ` : ""}Session{" "}
                    {row.ref.sessionId.slice(0, 8)}
                  </span>
                </span>
                <ArrowIcon />
              </a>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function HomeView({
  connection,
  busy,
  unavailable,
  navigation,
  linkClick,
  openLogin,
}: {
  connection: PakkaConnection | null;
  busy: boolean;
  unavailable: string | null;
  navigation: RegistrySnapshot["navigation"];
  linkClick: LinkClick;
  openLogin(): void;
}) {
  const fleet = useFleet();
  const fleetUi = useFleetUi();

  const activeNode =
    fleet.nodes.find((item) => item.nodeId === fleet.activeNodeId) ??
    fleet.nodes[0] ??
    null;
  const connectedCount = fleet.nodes.filter(
    (item) => item.status === "connected",
  ).length;
  const hasModelSettings =
    !!connection &&
    navigation.some(
      (item) => item.plugin === "model-settings" && item.view === "connections",
    );
  const hasPeopleSettings =
    !!connection &&
    navigation.some(
      (item) => item.plugin === "people-settings" && item.view === "people",
    );

  const loginLabel = busy ? "正在连接…" : "登录 Pakka";
  const runningLocal =
    fleet.localProfiles.find((item) => item.state === "running") ?? null;
  const primaryLocal = runningLocal ?? fleet.localProfiles[0] ?? null;
  const localCountRunning = fleet.localProfiles.filter(
    (item) => item.state === "running",
  ).length;
  const localStarting = Boolean(fleet.localBusyProfileId);
  const inspectLocal = fleet.localSupported && activeNode?.status === "offline" &&
    !!activeNode.lastError && activeNode.endpoints.every(ep => endpointKind(ep) === "local");

  async function handlePrimaryLocalAction() {
    if (!primaryLocal) {
      fleetUi.openOverlay("local");
      return;
    }
    if (
      primaryLocal.state === "needs_init" ||
      primaryLocal.state.startsWith("blocked_") ||
      primaryLocal.state === "invalid_home" ||
      primaryLocal.releaseValid === false
    ) {
      fleetUi.openOverlay("local");
      return;
    }
    try {
      await fleet.startLocalProfile(primaryLocal.id);
    } catch {
      fleetUi.openOverlay("local");
    }
  }

  function renderPrimaryAction() {
    if (connection)
      return (
        <a
          className="home-primary"
          href={viewHref({ plugin: "conversations", view: "workspace" })}
          onClick={linkClick}
        >
          管理 Session 与对话 <ArrowIcon />
        </a>
      );
    if (inspectLocal)
      return (
        <button className="home-primary" type="button" onClick={() => fleetUi.openOverlay("local")}>
          本机实例托管 <ArrowIcon />
        </button>
      );
    if (fleet.nodes.length > 0 && activeNode)
      return (
        <button
          className="home-primary"
          type="button"
          disabled={busy}
          onClick={() => void fleet.selectNode(activeNode.nodeId)}
        >
          {busy ? "正在连接主机…" : "重新连接当前主机"} <ArrowIcon />
        </button>
      );
    if (fleet.localSupported) {
      let label = "在本机启动 Pakka";
      if (runningLocal) label = "连接本机 Pakka";
      if (localStarting) label = "正在启动并连接本机…";
      return (
        <button
          className="home-primary"
          type="button"
          disabled={busy || localStarting}
          onClick={() => void handlePrimaryLocalAction()}
        >
          {label} <ArrowIcon />
        </button>
      );
    }
    if (fleet.hostKind === "tauri")
      return (
        <button className="home-primary" type="button" onClick={() => fleetUi.openOverlay("pair")}>
          {fleet.rosterIssue ? "配对主机" : "配对第一台主机"} <ArrowIcon />
        </button>
      );
    return (
      <button
        className="home-primary"
        type="button"
        disabled={busy}
        onClick={openLogin}
      >
        {loginLabel} <ArrowIcon />
      </button>
    );
  }
  let loginHint = "连接你的工作空间，开始一个对话。";
  if (fleet.nodes.length === 0 && fleet.hostKind === "tauri")
    loginHint =
      "在运行 Pakka 的主机执行 pakka pair，将配对链接粘贴到这里即可连接。";
  if (fleet.nodes.length === 0 && fleet.localSupported)
    loginHint = "可在本机启动 Pakka，也可通过配对链接连接另一台主机。";

  return (
    <section className="home" aria-label="Pakka GUI 首页">
      <header className="home-hero">
        <BrandMark />
        <h1>
          Where all
          <br />
          <em>miracles begin.</em>
        </h1>

        {fleet.rosterIssue && (
          <p className="home-unavailable" role="status">
            {fleet.rosterIssue}{" "}
            <button
              className="fleet-btn"
              type="button"
              onClick={() => fleetUi.openOverlay("roster")}
            >
              主机与连接
            </button>
          </p>
        )}
        {fleet.nodes.length > 0 && activeNode && (
          <div className="home-fleet-subtitle" role="status">
            <span className="fleet-dot" data-tone={nodeHealthTone(activeNode)} />
            <span>
              已连接 {connectedCount} / {fleet.nodes.length} 台 Pakka 主机
            </span>
            <span aria-hidden="true">·</span>
            <span>
              当前聚焦 {activeNode.alias || activeNode.displayName}
              {activeNode.rttMs == null ? "" : `（${Math.max(1, Math.round(activeNode.rttMs))}ms）`}
            </span>
          </div>
        )}

        {!connection && !busy && activeNode?.lastError && (
          <p className="home-unavailable" role="status">
            {activeNode.lastError}
          </p>
        )}
        {unavailable && (
          <p className="home-unavailable" role="status">
            {unavailable}
          </p>
        )}

        <div className="home-cta-row">
          {renderPrimaryAction()}

          {inspectLocal && (
            <button
              className="home-secondary"
              type="button"
              onClick={() => void fleet.selectNode(activeNode.nodeId)}
            >
              重新连接当前主机
            </button>
          )}
          {fleet.localSupported && !inspectLocal && (
            <button
              className="home-secondary"
              type="button"
              onClick={() => fleetUi.openOverlay("local")}
            >
              <span>
                {localCountRunning > 0 ? `本机实例（${localCountRunning} 运行中）` : "本机实例托管"}
              </span>
            </button>
          )}

          <button
            className="home-secondary"
            type="button"
            onClick={() => fleetUi.openOverlay("pair")}
          >
            <PlusIcon />
            <span>配对主机</span>
          </button>
        </div>
      </header>

      {fleet.nodes.length > 0 && (
        <section className="home-fleet-section" aria-labelledby="home-fleet-title">
          <div className="home-section-heading">
            <h2 id="home-fleet-title">已配对主机（Fleet）</h2>
            <button
              type="button"
              className="home-link-btn"
              onClick={() => fleetUi.openOverlay("roster")}
            >
              切换与路径详情 <ArrowIcon />
            </button>
          </div>
          <div className="home-fleet-grid">
            {fleet.nodes.map((node) => {
              const tone = nodeHealthTone(node);
              const route = node.activeEndpoint ?? node.endpoints[0] ?? "";
              const routeLabel = route ? endpointKindLabel(endpointKind(route)) : "待选路";
              const mods = describeModpack(node.modpack);
              let latency = node.status === "tofu-mismatch" ? "已拦截" : "离线";
              if (node.rttMs != null) latency = `${Math.max(1, Math.round(node.rttMs))}ms`;
              let pillTone: "ok" | "warn" | "err" | "info" = "info";
              let pillLabel = node.lastError ? "连接失败" : "待连接";
              if (node.status === "connected") {
                pillTone = mods.tone;
                pillLabel = mods.text;
              } else if (tone === "degraded") {
                pillTone = "warn";
                pillLabel = "连接中";
              } else if (tone === "blocked") {
                pillTone = "err";
                pillLabel = "告警";
              }

              return (
                <button
                  key={node.nodeId}
                  type="button"
                  className="home-node-tile"
                  data-active={node.nodeId === fleet.activeNodeId}
                  onClick={() => void fleet.selectNode(node.nodeId)}
                >
                  <span className="home-node-tile-main">
                    <span className="home-node-tile-title">
                      <span className="fleet-dot" data-tone={tone} />
                      <span className="home-node-tile-name">{node.alias || node.displayName}</span>
                      {node.unreadCount > 0 && (
                        <span className="fleet-pill" data-tone="err">
                          {node.unreadCount}
                        </span>
                      )}
                    </span>
                    <span className="home-node-tile-meta">
                      {routeLabel} · {latency}
                      {node.modpack
                        ? ` · ${node.modpack.manifest.extensions.length} 条清单记录`
                        : node.lastSummary &&
                          ` · 上次摘要 ${node.lastSummary.extensionCount} 项扩展`}
                    </span>
                  </span>
                  <span className="fleet-pill" data-tone={pillTone}>
                    {pillLabel}
                  </span>
                </button>
              );
            })}
          </div>
        </section>
      )}

      {connection ? (
        <HomeConversations
          key={connection.identity}
          connection={connection}
          nodeLabel={
            activeNode ? activeNode.alias || activeNode.displayName : (connection.nodeName ?? null)
          }
          linkClick={linkClick}
        />
      ) : (
        <p className="home-login-hint">{loginHint}</p>
      )}

      <nav className="home-shortcuts" aria-label="首页快捷入口">
        <button
          type="button"
          className="home-shortcut-btn"
          onClick={() => fleetUi.openOverlay("inbox")}
        >
          <span>
            <strong>
              跨主机关注收件箱
              {fleet.totalUnread > 0 ? `（${fleet.totalUnread}）` : ""}
            </strong>
            <span>集中处理各节点状态提醒与移动端分享投递</span>
          </span>
          <ArrowIcon />
        </button>

        <button
          type="button"
          className="home-shortcut-btn"
          onClick={() => fleetUi.openOverlay("modpack")}
        >
          <span>
            <strong>Modpack 模组对齐</strong>
            <span>检查各主机扩展版本、降级状态与 SHA-256 缓存</span>
          </span>
          <ArrowIcon />
        </button>

        {fleet.localSupported ? (
          <button
            type="button"
            className="home-shortcut-btn"
            onClick={() => fleetUi.openOverlay("local")}
          >
            <span>
              <strong>
                本机 Pakka 实例
                {localCountRunning > 0 ? `（${localCountRunning} 运行中）` : ""}
              </strong>
              <span>管理多 PAKKA_HOME 目录、后台独立拉起与优雅停机</span>
            </span>
            <ArrowIcon />
          </button>
        ) : (
          <button
            type="button"
            className="home-shortcut-btn"
            onClick={() => fleetUi.openOverlay("pair")}
          >
            <span>
              <strong>设备与主机配对</strong>
              <span>通过配对链接连接另一台 Pakka 主机</span>
            </span>
            <ArrowIcon />
          </button>
        )}

        {hasModelSettings && (
          <a href={viewHref({ plugin: "model-settings", view: "connections" })} onClick={linkClick}>
            <span>
              <strong>提供商与模型</strong>
              <span>选择当前主机的模型与连接配置</span>
            </span>
            <ArrowIcon />
          </a>
        )}
        {!hasModelSettings && hasPeopleSettings && (
          <a href={viewHref({ plugin: "people-settings", view: "people" })} onClick={linkClick}>
            <span>
              <strong>设备与访问</strong>
              <span>管理当前主机的授权设备与协作成员</span>
            </span>
            <ArrowIcon />
          </a>
        )}
        {!hasModelSettings && !hasPeopleSettings && (
          <button
            type="button"
            className="home-shortcut-btn"
            onClick={() => fleetUi.openOverlay("roster")}
          >
            <span>
              <strong>节点路径与测速</strong>
              <span>管理本机、LAN 与 EasyTier P2P 候选连接端点</span>
            </span>
            <ArrowIcon />
          </button>
        )}
      </nav>
      {!fleet.nodes.length && <LocalDiagnostics />}
    </section>
  );
}
