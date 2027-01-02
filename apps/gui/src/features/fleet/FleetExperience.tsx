import { useCallback, useEffect, useState } from "react";
import { Selector } from "@astryxdesign/core/Selector";
import type { PocketClientResult } from "@pakka/client/pocket";
import { UiIcon } from "../../sdk/icons.js";
import { connectionMessage, pairMessage } from "./connection-feedback.js";
import { useFleet, type FleetNodeView } from "./FleetContext.js";
import { endpointKindLabel, nodeHealthTone, useFleetUi } from "./FleetUiContext.js";
import { describeModpack, describeParticipation } from "./modpack-status.js";
import type { PakkaConnection } from "../../integrations/pakka/connection.js";
import { endpointKind } from "./roster.js";
import { consumeClipboardPairInput, SecretPairUriInput } from "./secret-pair-input.js";
import { executeShareDelivery, ShareDeliveryError } from "./share-delivery.js";
import { LocalDiagnostics } from "./LocalDiagnostics.js";
import { LocalHostModal } from "./LocalHostModal.js";
import { RemoteHostModal } from "./RemoteHostModal.js";
import { ModalShell } from "./ModalShell.js";
import "./fleet-experience.css";

export { ModalShell } from "./ModalShell.js";

type Listing = Extract<PocketClientResult, { kind: "list" }>;
type NavRows = NonNullable<Listing["navigation"]>;

function nodeStatusBadge(node: FleetNodeView): {
  tone: "ok" | "warn" | "err" | "info";
  text: string;
} {
  if (node.status === "tofu-mismatch") {
    return { tone: "err", text: "公钥指纹变更 · 已拦截" };
  }
  if (node.status === "unpaired") return { tone: "warn", text: "未绑定" };
  if (node.status === "auth-expired") {
    return { tone: "err", text: "令牌已过期 · 需重配对" };
  }
  if (node.status === "connecting" || node.status === "reconnecting") {
    return { tone: "info", text: "正在选路握手…" };
  }
  if (node.status !== "connected") {
    return { tone: "warn", text: node.lastError ? "暂不可达" : "待连接" };
  }
  const mods = describeModpack(node.modpack);
  const rtt = node.rttMs == null ? "在线" : `${Math.max(1, Math.round(node.rttMs))}ms`;
  return { tone: mods.tone, text: `${rtt} · ${mods.text}` };
}

function RosterModal({ onClose }: { onClose: () => void }) {
  const fleet = useFleet();
  const fleetUi = useFleetUi();
  const [addingForNode, setAddingForNode] = useState<string | null>(null);
  const [endpointDraft, setEndpointDraft] = useState("");
  const [actionBusy, setActionBusy] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  async function handleAddEndpoint(nodeId: string) {
    const trimmed = endpointDraft.trim();
    if (!trimmed || actionBusy) return;
    setActionBusy(true);
    setFeedback(null);
    try {
      await fleet.addManualEndpoint(nodeId, trimmed);
      setEndpointDraft("");
      setAddingForNode(null);
      setFeedback("已验签并批准新的候选连接端点。");
    } catch (error) {
      setFeedback(connectionMessage(error));
    } finally {
      setActionBusy(false);
    }
  }

  return (
    <ModalShell
      label="主机与连接"
      subtitle="选择工作主机，查看连接状态或管理已批准的地址。"
      onClose={onClose}
      footer={
        <>
          <span>仅在已批准的地址之间自动切换</span>
          <div style={{ display: "flex", gap: 8 }}>
            {fleet.nodes.length > 0 && (
              <button type="button" className="fleet-btn" onClick={() => void fleet.probeAll()}>
                全部测速刷新
              </button>
            )}
            {fleet.localSupported && (
              <button
                type="button"
                className="fleet-btn"
                onClick={() => fleetUi.openOverlay("local")}
              >
                本机实例托管
              </button>
            )}
            <button
              type="button"
              className="fleet-btn fleet-btn-primary"
              onClick={() => fleetUi.openOverlay("pair")}
            >
              + 配对主机
            </button>
          </div>
        </>
      }
    >
      {fleet.rosterIssue && (
        <div className="fleet-node-card">
          <p className="fleet-local-blocker" role="status">
            {fleet.rosterIssue}
          </p>
          <div>
            <button className="fleet-btn" type="button" onClick={() => void fleet.retryRoster()}>
              核对并保存本机登记
            </button>
          </div>
        </div>
      )}
      {feedback && (
        <p className="fleet-pill" data-tone="info" role="status">
          {feedback}
        </p>
      )}
      {fleet.nodes.length === 0 ? (
        fleet.rosterIssue ? null : (
          <div className="fleet-node-card">
            <p style={{ color: "var(--app-muted)", fontSize: "0.86rem" }}>
              尚未绑定远端或本机节点。在任意运行 Pakka Runtime 的主机执行{" "}
              <code className="fleet-mono">pakka pair</code>，然后粘贴生成的配对链接。
            </p>
            <div>
              <button
                type="button"
                className="fleet-btn fleet-btn-primary"
                onClick={() => fleetUi.openOverlay("pair")}
              >
                立即配对第一台主机
              </button>
            </div>
          </div>
        )
      ) : (
        fleet.nodes.map((node) => {
          const badge = nodeStatusBadge(node);
          const selected = node.nodeId === fleet.activeNodeId;
          return (
            <article key={node.nodeId} className="fleet-node-card" data-selected={selected}>
              <div className="fleet-node-top">
                <div className="fleet-node-title">
                  <span className="fleet-dot" data-tone={nodeHealthTone(node)} />
                  <span>{node.alias || node.displayName}</span>
                  {selected && <span className="fleet-pill">当前主机</span>}
                  {node.unreadCount > 0 && (
                    <span className="fleet-pill" data-tone="err">
                      {node.unreadCount} 未读
                    </span>
                  )}
                </div>
                <span className="fleet-pill" data-tone={badge.tone}>
                  {badge.text}
                </span>
              </div>
              <div className="fleet-mono" style={{ color: "var(--app-muted)" }}>
                {node.nodeId} · {node.pinnedFingerprint.slice(0, 32)}…
              </div>
              {fleet.management && (
                <button
                  type="button"
                  className="fleet-btn"
                  onClick={() => fleetUi.openOverlay("management", node.nodeId)}
                >
                  版本与运行
                </button>
              )}
              <div className="fleet-route-list">
                {node.endpoints.map((ep) => {
                  const elected = node.activeEndpoint === ep;
                  const kind = endpointKindLabel(endpointKind(ep));
                  return (
                    <span key={ep} className="fleet-route-chip" data-elected={elected}>
                      {kind} · {ep.replace(/^https?:\/\//, "")}
                      {elected && node.rttMs != null
                        ? ` (${Math.max(1, Math.round(node.rttMs))}ms)`
                        : ""}
                    </span>
                  );
                })}
              </div>
              {node.lastError && (
                <p className="fleet-local-blocker" role="status">
                  {node.lastError}
                </p>
              )}
              {addingForNode === node.nodeId && (
                <div className="fleet-inline-form">
                  <input
                    className="fleet-input"
                    type="url"
                    placeholder="http://10.144.x.x:8854"
                    aria-label="新增候选连接端点"
                    value={endpointDraft}
                    onChange={(event) => setEndpointDraft(event.target.value)}
                  />
                  <button
                    type="button"
                    className="fleet-btn fleet-btn-primary"
                    disabled={actionBusy || !endpointDraft.trim()}
                    onClick={() => void handleAddEndpoint(node.nodeId)}
                  >
                    验签并批准
                  </button>
                  <button
                    type="button"
                    className="fleet-btn"
                    onClick={() => {
                      setAddingForNode(null);
                      setEndpointDraft("");
                    }}
                  >
                    取消
                  </button>
                </div>
              )}
              <div className="fleet-node-actions">
                <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                  <button
                    type="button"
                    className={selected ? "fleet-btn" : "fleet-btn fleet-btn-primary"}
                    onClick={() => {
                      void fleet.selectNode(node.nodeId);
                      onClose();
                    }}
                  >
                    {selected ? (node.lastError ? "重新连接" : "重新检测") : "切换到此主机"}
                  </button>
                  <button
                    type="button"
                    className="fleet-btn"
                    onClick={() => {
                      void fleet.selectNode(node.nodeId).then((connected) => {
                        if (connected) fleetUi.openOverlay("modpack");
                      });
                    }}
                  >
                    Modpack 检视
                  </button>
                  <button
                    type="button"
                    className="fleet-btn"
                    onClick={() => {
                      setAddingForNode(node.nodeId);
                      setEndpointDraft("");
                    }}
                  >
                    + 候选地址
                  </button>
                </div>
                <button
                  type="button"
                  className="fleet-btn fleet-btn-danger"
                  onClick={() =>
                    void fleet
                      .removeNode(node.nodeId)
                      .catch(() => setFeedback("未能确认本机凭据清理，已保留登记。"))
                  }
                >
                  移除绑定
                </button>
              </div>
            </article>
          );
        })
      )}
      <LocalDiagnostics />
    </ModalShell>
  );
}

function PairModal({ onClose }: { onClose: () => void }) {
  const fleet = useFleet();
  const [chosenEndpoint, setChosenEndpoint] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const preview = fleet.pendingPair;

  useEffect(() => {
    if (preview && preview.endpoints.length > 0) {
      if (!chosenEndpoint || !preview.endpoints.includes(chosenEndpoint)) {
        setChosenEndpoint(preview.endpoints[0]!);
      }
    }
  }, [preview, chosenEndpoint]);

  const handleSecretParsed = useCallback((parsed: { readonly endpoints: readonly string[] }) => {
    setError(null);
    if (parsed.endpoints[0]) {
      setChosenEndpoint(parsed.endpoints[0]);
    }
  }, []);

  const handleSecretError = useCallback(() => {
    setError("配对链接不可用。请确认粘贴的是完整的 pakka://pair 链接，必要时重新生成。");
  }, []);

  async function handleReadClipboard() {
    if (busy) return;
    setError(null);
    try {
      const res = await consumeClipboardPairInput(fleet.parsePairUri);
      if (res.matched && res.preview.endpoints[0]) {
        setChosenEndpoint(res.preview.endpoints[0]);
      }
    } catch (reason) {
      setError("无法读取配对链接。请检查剪贴板权限或手动粘贴完整链接。");
    }
  }

  async function handleConfirm() {
    if (!preview || !chosenEndpoint || busy) return;
    setBusy(true);
    setError(null);
    try {
      await fleet.confirmPair(preview.id, chosenEndpoint);
      onClose();
    } catch (reason) {
      setError(pairMessage(reason));
    } finally {
      setBusy(false);
    }
  }

  function handleCancel() {
    void fleet.clearPendingPair();
    onClose();
  }

  return (
    <ModalShell
      label="配对主机"
      subtitle="在目标主机运行 pakka pair，将生成的一次性配对链接粘贴到这里。"
      onClose={handleCancel}
      footer={
        <>
          <span>连接前请核对主机名称与指纹</span>
          <div style={{ display: "flex", gap: 8 }}>
            <button type="button" className="fleet-btn" onClick={handleCancel}>
              取消
            </button>
            <button
              type="button"
              className="fleet-btn fleet-btn-primary"
              disabled={!preview || !chosenEndpoint || busy}
              onClick={() => void handleConfirm()}
            >
              {busy ? "正在连接…" : "确认并连接"}
            </button>
          </div>
        </>
      }
    >
      <div style={{ display: "grid", gap: 6, fontSize: "0.82rem" }}>
        <div
          style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}
        >
          <span>配对链接</span>
          <button
            type="button"
            className="fleet-btn"
            disabled={busy}
            onClick={() => void handleReadClipboard()}
          >
            粘贴链接
          </button>
        </div>
        <SecretPairUriInput
          disabled={busy}
          capturedNodeLabel={preview ? preview.name || preview.nodeId : null}
          parsePairUri={fleet.parsePairUri}
          onParsed={handleSecretParsed}
          onError={handleSecretError}
        />
      </div>

      {preview && (
        <div className="fleet-pair-preview">
          <UiIcon name="link" width={32} height={32} />
          <div style={{ display: "grid", gap: 5, minWidth: 0 }}>
            <strong>{preview.name || preview.nodeId}</strong>
            <span className="fleet-mono" style={{ color: "var(--app-muted)" }}>
              节点：{preview.nodeId}
            </span>
            <span className="fleet-mono" style={{ color: "var(--app-muted)" }}>
              指纹：{preview.fingerprint}
            </span>
            <span className="fleet-pill" data-tone="ok" style={{ width: "fit-content" }}>
              Ed25519 指纹待锁定
            </span>
          </div>
        </div>
      )}

      {preview && preview.endpoints.length > 0 && (
        <fieldset
          style={{
            border: 0,
            margin: 0,
            padding: 0,
            display: "grid",
            gap: 6,
          }}
        >
          <legend style={{ fontSize: "0.8rem", color: "var(--app-muted)", marginBottom: 4 }}>
            选择本次握手与令牌绑定的连接端点（其余候选可在花名册按需验签启用）
          </legend>
          {preview.endpoints.map((ep) => (
            <label key={ep} className="fleet-endpoint-option">
              <input
                type="radio"
                name="pair-endpoint"
                checked={chosenEndpoint === ep}
                onChange={() => setChosenEndpoint(ep)}
              />
              <span className="fleet-pill">{endpointKindLabel(endpointKind(ep))}</span>
              <span className="fleet-mono">{ep}</span>
            </label>
          ))}
        </fieldset>
      )}

      {error && (
        <p className="fleet-local-blocker" role="alert">
          {error}
        </p>
      )}
    </ModalShell>
  );
}

function TofuAlertModal() {
  const fleet = useFleet();
  const alert = fleet.tofuAlert;
  const [busy, setBusy] = useState(false);
  if (!alert) return null;
  const node = fleet.nodes.find((n) => n.nodeId === alert.nodeId);
  const label = node ? node.alias || node.displayName : alert.nodeId;

  return (
    <ModalShell
      label={`主机「${label}」身份核验失败`}
      alert
      footer={
        <>
          <span>已自动阻断一切 Bearer 会话令牌与配对码投递</span>
          <div style={{ display: "flex", gap: 8 }}>
            <button type="button" className="fleet-btn" onClick={() => fleet.dismissTofuAlert()}>
              保持阻断
            </button>
            <button
              type="button"
              className="fleet-btn fleet-btn-danger"
              disabled={busy}
              onClick={() => {
                setBusy(true);
                void fleet
                  .approveTofuRotation(alert.nodeId, alert.oldFingerprint)
                  .finally(() => setBusy(false));
              }}
            >
              已核实更换身份，移除旧配对
            </button>
          </div>
        </>
      }
    >
      <div>
        <span className="fleet-pill" data-tone="err">
          TOFU 安全拦截 · 请求已阻断
        </span>
      </div>
      <p style={{ fontSize: "0.86rem", color: "var(--app-muted)", lineHeight: 1.6 }}>
        连接地址 <code className="fleet-mono">{alert.endpoint}</code> 未通过身份核验。{alert.message}
      </p>
      <div
        className="fleet-node-card fleet-mono"
        style={{ color: "var(--color-text-error, #b42318)" }}
      >
        原锁定指纹：{alert.oldFingerprint}
      </div>
    </ModalShell>
  );
}

function ModpackModal({
  connection,
  onClose,
}: {
  connection: PakkaConnection | null;
  onClose: () => void;
}) {
  const fleet = useFleet();
  const fleetUi = useFleetUi();
  const node = fleet.nodes.find((item) => item.nodeId === fleet.activeNodeId) ?? null;
  const report = node?.modpack ?? null;
  const verdicts = new Map((report?.negotiation.extensions ?? []).map((item) => [item.id, item]));
  const mods = describeModpack(report);
  const direct = !node && connection && !connection.nodeId && !connection.signal.aborted;
  const participation = describeParticipation(connection, node?.nodeId ?? null);

  return (
    <ModalShell
      label="Modpack 模组对齐"
      compact
      onClose={onClose}
      footer={
        <>
          <span>
            {report
              ? `SHA-256 缓存命中 ${report.cacheHits} 次 · 新拉取 ${report.cacheMisses} 次`
              : direct
                ? "浏览器从当前站点直接加载界面"
                : "清单未取得时，无法判断扩展兼容性"}
          </span>
          <button type="button" className="fleet-btn" onClick={onClose}>
            返回工作区
          </button>
        </>
      }
    >
      {direct ? (
        <div className="fleet-mod-summary">
          <strong>当前站点</strong>
          <p>{participation}</p>
          <p>在工作台查看已加载的入口。配对主机后还可查看各界面版本与缓存。</p>
        </div>
      ) : node == null ? (
        <div className="flow">
          <p className="muted">连接一台主机后，即可查看它的扩展版本与兼容状态。</p>
          <button type="button" className="fleet-btn" onClick={() => fleetUi.openOverlay("roster")}>
            选择或配对主机
          </button>
        </div>
      ) : (
        <>
          <div className="fleet-mod-summary">
            <div className="fleet-mod-head">
              <strong>{node.alias || node.displayName}</strong>
              <span className="fleet-pill" data-tone={mods.tone}>
                {mods.text}
              </span>
            </div>
            <div className="fleet-mod-host">
              <span className="fleet-mono">{node.nodeId}</span>
              <span className="fleet-mono">
                {node.activeEndpoint ?? "未取得当前路径"}
                {node.rttMs == null ? "" : ` · ${Math.max(1, Math.round(node.rttMs))} ms`}
              </span>
            </div>
            <p>{participation}</p>
            <p>下方是本机界面加载状态。服务端工具需单独核对。</p>
          </div>

          {report == null && (
            <p style={{ color: "var(--app-muted)", fontSize: "0.85rem" }}>
              {node.status === "connected"
                ? "连接已建立。请稍后查看清单，仍未取得时请检查连接。"
                : "节点当前未连接，重连后自动核对扩展清单。"}
            </p>
          )}
          {report && report.errors.length > 0 && (
            <p className="muted" role="status">
              清单或界面异常：{[...new Set(report.errors.map((error) => error.id))].join("、")}
              。请核对扩展版本及可用入口。
              {fleet.hostKind === "browser" &&
                " 若当前站点限制界面加载，请从原站点直接登录或使用独立客户端。"}
            </p>
          )}
          {report &&
            report.manifest.extensions.length > 0 &&
            report.manifest.extensions.map((ext) => {
              const decision = verdicts.get(ext.id);
              const badge = mods.rows.get(ext.id);
              const ui = ext.facets.webui;
              const totalKb = ui
                ? Math.max(
                    1,
                    Math.round(ui.assets.reduce((sum, asset) => sum + asset.bytes, 0) / 1024),
                  )
                : 0;
              return (
                <article key={ext.id} className="fleet-mod-row">
                  <div className="fleet-mod-head">
                    <strong>{ext.id}</strong>
                    <span className="fleet-pill" data-tone={badge?.tone ?? "info"}>
                      {badge?.text ?? "兼容性待核对"}
                    </span>
                  </div>
                  {ext.metadata?.description && <p>{ext.metadata.description}</p>}
                  {decision?.verdict === "degraded-ui-unsupported" && (
                    <p className="fleet-mod-warning">
                      隔离原因：扩展要求 {decision.reason.required}，已局部隔离该界面。
                    </p>
                  )}
                  {ui ? (
                    <details>
                      <summary>
                        <span className="fleet-mono">
                          {ext.version}　uiApi {ui.uiApi}
                        </span>
                        <span>
                          资源详情 <UiIcon name="chevronDown" width={14} height={14} />
                        </span>
                      </summary>
                      <p className="fleet-mono">
                        {ui.assets.length} 个资源 · {totalKb} KB
                        <br />
                        Bundle SHA-256: {ui.bundleSha256}
                      </p>
                    </details>
                  ) : (
                    <p>
                      <span className="fleet-mono">{ext.version}</span> · 清单未提供界面资源
                    </p>
                  )}
                </article>
              );
            })}
        </>
      )}
    </ModalShell>
  );
}

const attentionLabels = {
  "auth-expired": "登录已过期",
  "run-error": "运行异常",
  "approval-needed": "待审批",
  "plugin-report": "插件报告",
  "node-restarted": "节点已重启",
};

function conversationKey({ ref }: NavRows[number]) {
  return `${ref.sessionId}::${ref.conversationId}`;
}

function InboxAndShareModal({
  initialTab,
  onClose,
}: {
  initialTab: "inbox" | "share";
  onClose: () => void;
}) {
  const fleet = useFleet();
  const fleetUi = useFleetUi();
  const [tab, setTab] = useState<"inbox" | "share">(initialTab);
  const [shareText, setShareText] = useState("");
  const [activeShareId, setActiveShareId] = useState<string | null>(null);
  const [targetNodeId, setTargetNodeId] = useState(
    () => fleet.activeNodeId ?? fleet.nodes[0]?.nodeId ?? "",
  );
  const [listing, setListing] = useState<{
    connection: NonNullable<typeof fleet.activeConnection>;
    rows: NavRows | null;
  } | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [selectedConvKey, setSelectedConvKey] = useState("");
  const [deliverBusy, setDeliverBusy] = useState(false);
  const [deliverStatus, setDeliverStatus] = useState<string | null>(null);

  useEffect(() => {
    setTab(initialTab);
  }, [initialTab]);

  useEffect(() => {
    const first = fleet.shareItems[0];
    if (first && activeShareId !== first.id) {
      setActiveShareId(first.id);
      const parts = [first.title, first.url, first.text].filter(Boolean).join("\n");
      setShareText(parts);
    }
  }, [fleet.shareItems, activeShareId]);

  const target = fleet.nodes.find((node) => node.nodeId === targetNodeId);
  const connection =
    target && fleet.activeNodeId === targetNodeId &&
    fleet.activeConnection?.nodeId === targetNodeId && !fleet.activeConnection.signal.aborted
      ? fleet.activeConnection
      : null;
  // A replacement connection may represent a different person on the same host.
  // Invalidate synchronously, before passive effect cleanup or a late response.
  const current = connection && listing?.connection === connection ? listing : null;
  const conversations = current?.rows ?? [];
  const selected = conversations.some((row) => conversationKey(row) === selectedConvKey);

  useEffect(() => {
    setListing(null);
    setSelectedConvKey("");
    if (!connection) return;
    const ctrl = new AbortController();
    const signal = AbortSignal.any([ctrl.signal, connection.signal]);
    void connection.workbench
      .request({ op: "list" }, { signal })
      .then((res) => {
        if (signal.aborted) return;
        const rows = res.kind === "list" ? res.navigation?.filter((row) => !row.archived) : null;
        setListing({ connection, rows: rows ?? null });
        if (rows?.[0]) setSelectedConvKey(conversationKey(rows[0]));
      })
      .catch(() => {
        if (!signal.aborted) setListing({ connection, rows: null });
      });
    return () => ctrl.abort();
  }, [connection, refresh]);

  async function handleSelectTargetNode(nodeId: string) {
    if (deliverBusy || !nodeId) return;
    setDeliverStatus(null);
    setListing(null);
    setSelectedConvKey("");
    setTargetNodeId(nodeId);
    try {
      await fleet.selectNode(nodeId);
    } catch {
      // The picker derives availability from the live roster, including a removed host.
      if (fleet.getSnapshot().activeNodeId === nodeId) {
        setDeliverStatus("未能切换主机，请核对连接状态。");
      }
    }
  }

  async function handleDeliverToDraft() {
    const text = shareText.trim();
    if (!text || deliverBusy || !selected || !connection) return;
    const live = fleet.getSnapshot();
    if (live.activeNodeId !== targetNodeId || live.activeConnection !== connection || connection.signal.aborted) {
      setDeliverStatus("主机连接已变化，请重新核对目标对话。");
      return;
    }
    setDeliverBusy(true);
    setDeliverStatus(null);
    try {
      const outcome = await executeShareDelivery(
        {
          workspaces: fleet.workspaces,
          getSnapshot: fleet.getSnapshot,
          selectionEpoch: fleet.selectionEpoch,
          selectNode: fleet.selectNode,
          ackShareItem: fleet.ackShareItem,
          jumpToNodeConversation: fleetUi.jumpToNodeConversation,
        },
        {
          text,
          targetNodeId,
          selectedConvKey,
          activeShareId,
        },
      );
      if (outcome.acknowledged) {
        setActiveShareId(null);
      }
      if (!outcome.navigated)
        setDeliverStatus("已写入目标对话的草稿。请在原主机打开该对话查看，避免重复投递。");
    } catch (reason) {
      setDeliverStatus(reason instanceof ShareDeliveryError
        ? reason.message : "请先核对目标对话草稿，再决定是否投递。");
    } finally {
      setDeliverBusy(false);
    }
  }

  return (
    <ModalShell
      label={tab === "inbox" ? "跨主机全局关注收件箱" : "系统分享与快速投递"}
      compact
      navigation={
        <nav className="fleet-tabs" aria-label="关注与投递">
          <button
            type="button"
            className="fleet-tab"
            aria-pressed={tab === "inbox"}
            onClick={() => setTab("inbox")}
          >
            关注收件箱{fleet.totalUnread > 0 ? ` (${fleet.totalUnread})` : ""}
          </button>
          <button
            type="button"
            className="fleet-tab"
            aria-pressed={tab === "share"}
            onClick={() => setTab("share")}
          >
            快速投递{fleet.shareItems.length > 0 ? ` (${fleet.shareItems.length})` : ""}
          </button>
        </nav>
      }
      onClose={onClose}
      footer={
        <>
          <span>
            未读提醒 {fleet.totalUnread} 条 · 待投递分享 {fleet.shareItems.length} 条
          </span>
          <button type="button" className="fleet-btn" onClick={onClose}>
            关闭
          </button>
        </>
      }
    >
      {tab === "inbox" && fleet.inboxItems.length === 0 && (
        <p style={{ color: "var(--app-muted)", fontSize: "0.86rem" }}>
          {fleet.nodes.length
            ? "暂无待处理提醒。主机的连接状态可在“主机与连接”中查看。"
            : "尚未配对主机。连接后，这里会汇总各主机的待处理提醒。"}
        </p>
      )}
      {tab === "inbox" &&
        fleet.inboxItems.length > 0 &&
        fleet.inboxItems.map((item) => {
          const node = fleet.nodes.find((n) => n.nodeId === item.target.nodeId);
          const nodeName = node ? node.alias || node.displayName : item.target.nodeId;
          return (
            <article
              key={`${item.target.nodeId}-${item.id}`}
              className="fleet-triage-card"
              data-unread={!item.read}
            >
              <div className="fleet-triage-info">
                <div>
                  {nodeName} · {attentionLabels[item.kind]}
                  {node && node.status !== "connected" && ` · ${nodeStatusBadge(node).text}`}
                  {!item.read && <span>未读</span>}
                </div>
                <strong>{item.title}</strong>
              </div>
              <div className="fleet-triage-actions">
                <button
                  type="button"
                  className="fleet-btn"
                  onClick={() => {
                    fleet.markInboxRead(item.target, item.id);
                    void fleetUi.jumpToNodeConversation({
                      nodeId: item.target.nodeId,
                      sessionId: item.target.sessionId,
                      conversationId: item.target.conversationId,
                    });
                  }}
                >
                  直达该节点处理
                </button>
                {!item.read && (
                  <button
                    type="button"
                    className="fleet-btn"
                    onClick={() => fleet.markInboxRead(item.target, item.id)}
                  >
                    标为已读
                  </button>
                )}
                <button
                  type="button"
                  className="fleet-btn"
                  onClick={() => fleet.dismissInboxItem(item.target, item.id)}
                >
                  忽略
                </button>
              </div>
            </article>
          );
        })}
      {tab === "share" && (
        <div className="fleet-triage-card">
          {!fleet.nodes.length && (
            <div className="flow">
              <p className="muted">先选择或配对一台主机，再选择要接收内容的对话。</p>
              <button
                type="button"
                className="fleet-btn"
                onClick={() => fleetUi.openOverlay("roster")}
              >
                选择或配对主机
              </button>
            </div>
          )}
          <label style={{ display: "grid", gap: 6, fontSize: "0.82rem" }}>
            <span>
              {activeShareId
                ? "已捕获系统分享内容（核对后填入目标对话草稿）"
                : "输入或粘贴要跨主机投递的链接与笔记"}
            </span>
            <textarea
              className="fleet-input"
              rows={3}
              disabled={deliverBusy || !fleet.nodes.length}
              placeholder="粘贴网页链接、代码片段或巡检备注…"
              value={shareText}
              onChange={(event) => {
                setShareText(event.target.value);
                setDeliverStatus(null);
              }}
            />
          </label>

          {fleet.nodes.length > 0 && (
            <>
              <p className="muted">选择目标主机也会切换工作主机。投递只填入草稿，不发送。</p>
              <Selector
                label="目标 Pakka 主机"
                presentation="adaptive"
                controlClassName="touch-control"
                placeholder="请选择主机"
                isDisabled={deliverBusy}
                value={target?.nodeId ?? ""}
                onChange={(id) => void handleSelectTargetNode(id)}
                options={fleet.nodes.map((node) => ({
                  value: node.nodeId,
                  label: `${node.alias || node.displayName} · ${nodeStatusBadge(node).text}`,
                }))}
              />
              {conversations.length ? (
                <Selector
                  label="目标对话"
                  presentation="adaptive"
                  controlClassName="fleet-conversation touch-control"
                  isDisabled={deliverBusy}
                  value={selectedConvKey}
                  onChange={(key) => {
                    setSelectedConvKey(key);
                    setDeliverStatus(null);
                  }}
                  options={conversations.map((row) => ({
                    value: conversationKey(row),
                    label: `${row.name} · Session ${row.ref.sessionId.slice(0, 8)} / ${row.ref.conversationId}`,
                  }))}
                />
              ) : (
                <div role="status" className="flow compact">
                  {!target ? "请选择目标主机。" : !connection ? (
                    target.status === "connecting" || target.status === "reconnecting" ?
                      "正在连接目标主机…" : (
                        <button type="button" className="fleet-btn" disabled={deliverBusy}
                          onClick={() => void handleSelectTargetNode(targetNodeId)}>
                          连接目标主机
                        </button>
                      )
                  ) : !current ? "正在读取目标对话…" : (
                    <>
                      <span>{current.rows
                        ? "当前没有可选对话。请在「Session 与对话」中创建或打开对话。"
                        : "未能读取目标对话。可重新读取或切换主机，正文仍保留。"}</span>
                      <button type="button" className="fleet-btn" disabled={deliverBusy}
                        onClick={() => setRefresh((n) => n + 1)}>
                        重新读取对话
                      </button>
                    </>
                  )}
                </div>
              )}
            </>
          )}

          {deliverStatus && (
            <p className="fleet-local-blocker" role="alert">
              {deliverStatus}
            </p>
          )}

          <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
            <button
              type="button"
              className="fleet-btn fleet-btn-primary"
              disabled={!shareText.trim() || deliverBusy || !selected}
              onClick={() => void handleDeliverToDraft()}
            >
              {deliverBusy ? "正在打开目标对话…" : "填入目标对话草稿并打开"}
            </button>
          </div>
        </div>
      )}
    </ModalShell>
  );
}

export function FleetExperienceOverlays({ connection }: { connection: PakkaConnection | null }) {
  const fleet = useFleet();
  const fleetUi = useFleetUi();

  const showPair = fleetUi.overlay === "pair" || !!fleet.pendingPair;

  return (
    <>
      <TofuAlertModal />
      {!fleet.tofuAlert && showPair && <PairModal onClose={fleetUi.closeOverlay} />}
      {!fleet.tofuAlert && !showPair && fleetUi.overlay === "roster" && (
        <RosterModal onClose={fleetUi.closeOverlay} />
      )}
      {!fleet.tofuAlert &&
        !showPair &&
        fleetUi.overlay === "management" &&
        fleetUi.managementNodeId && (
          <RemoteHostModal
            key={fleetUi.managementNodeId}
            nodeId={fleetUi.managementNodeId}
            onClose={fleetUi.closeOverlay}
          />
        )}
      {!fleet.tofuAlert && !showPair && fleetUi.overlay === "local" && (
        <LocalHostModal onClose={fleetUi.closeOverlay} focusProfileId={fleetUi.localProfileId} />
      )}
      {!fleet.tofuAlert && !showPair && fleetUi.overlay === "modpack" && (
        <ModpackModal connection={connection} onClose={fleetUi.closeOverlay} />
      )}
      {!fleet.tofuAlert &&
        !showPair &&
        (fleetUi.overlay === "inbox" || fleetUi.overlay === "share") && (
          <InboxAndShareModal initialTab={fleetUi.overlay} onClose={fleetUi.closeOverlay} />
        )}
    </>
  );
}

export { MobileCompanionBar } from "./MobileCompanionBar.js";
