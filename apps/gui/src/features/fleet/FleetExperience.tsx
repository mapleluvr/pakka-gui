import { useCallback, useEffect, useState } from "react";
import type { PocketClientResult } from "@pakka/client/pocket";
import { UiIcon } from "../../sdk/icons.js";
import { useFleet, type FleetNodeView } from "./FleetContext.js";
import { endpointKindLabel, nodeHealthTone, useFleetUi } from "./FleetUiContext.js";
import { endpointKind } from "./roster.js";
import { consumeClipboardPairInput, SecretPairUriInput } from "./secret-pair-input.js";
import { executeShareDelivery } from "./share-delivery.js";
import { LocalHostModal } from "./LocalHostModal.js";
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
  if (node.status === "auth-expired") {
    return { tone: "err", text: "令牌已过期 · 需重配对" };
  }
  if (node.status === "connecting" || node.status === "reconnecting") {
    return { tone: "info", text: "正在选路握手…" };
  }
  if (node.status !== "connected") {
    return { tone: "warn", text: node.lastError ? "暂不可达" : "待连接" };
  }
  const degraded =
    node.modpack?.negotiation.extensions.filter(
      (ext: { verdict: string }) => ext.verdict === "degraded-ui-unsupported",
    ).length ?? 0;
  const rtt = node.rttMs != null ? `${Math.max(1, Math.round(node.rttMs))}ms` : "在线";
  if (degraded > 0) {
    return { tone: "warn", text: `${rtt} · ${degraded} 项扩展降级` };
  }
  return { tone: "ok", text: `${rtt} · 模组已对齐` };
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
      setFeedback(error instanceof Error ? error.message : "候选端点验签未通过。");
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
      {feedback && (
        <p className="fleet-pill" data-tone="info" role="status">
          {feedback}
        </p>
      )}
      {fleet.nodes.length === 0 ? (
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
                    {selected ? "当前聚焦主机" : "切换到此主机"}
                  </button>
                  <button
                    type="button"
                    className="fleet-btn"
                    onClick={() => {
                      void fleet.selectNode(node.nodeId).then(() => {
                        fleetUi.openOverlay("modpack");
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
                  onClick={() => void fleet.removeNode(node.nodeId)}
                >
                  移除绑定
                </button>
              </div>
            </article>
          );
        })
      )}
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

  const handleSecretError = useCallback((msg: string) => {
    setError(msg);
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
      setError(reason instanceof Error ? reason.message : "读取剪贴板配对链接未成功。");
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
      setError(
        reason instanceof Error
          ? reason.message
          : "验签或换取设备会话令牌未成功，请确认主机在线且配对码未过期。",
      );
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
        <p className="fleet-pill" data-tone="err" role="alert">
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
      label={`节点「${label}」公钥指纹不匹配`}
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
              确认我重装了该机器（清除旧锁）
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
        连接端点 <code className="fleet-mono">{alert.endpoint}</code> 返回的 Ed25519
        身份签名与首次配对锁定的公钥指纹不一致（{alert.message}
        ）。为防止中间人或错配端口窃取凭据，客户端已拒绝发送任何令牌。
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

function ModpackModal({ onClose }: { onClose: () => void }) {
  const fleet = useFleet();
  const fleetUi = useFleetUi();
  const node =
    fleet.nodes.find((item) => item.nodeId === fleet.activeNodeId) ?? fleet.nodes[0] ?? null;
  const report = node?.modpack ?? null;
  const verdicts = new Map((report?.negotiation.extensions ?? []).map((item) => [item.id, item]));
  const degradedCount =
    report?.negotiation.extensions.filter(
      (item: { verdict: string }) => item.verdict === "degraded-ui-unsupported",
    ).length ?? 0;

  return (
    <ModalShell
      label={node ? `Modpack 模组对齐 — ${node.alias || node.displayName}` : "Modpack 模组对齐检视"}
      subtitle="查看当前主机的扩展、兼容状态与需要处理的问题。"
      onClose={onClose}
      footer={
        <>
          <span>
            {report
              ? `SHA-256 缓存命中 ${report.cacheHits} 次 · 新拉取 ${report.cacheMisses} 次`
              : "连接主机后自动检查模组兼容性"}
          </span>
          <button type="button" className="fleet-btn" onClick={onClose}>
            返回工作区
          </button>
        </>
      }
    >
      {!node ? (
        <div className="flow">
          <p className="muted">连接一台主机后，即可查看它的扩展版本与兼容状态。</p>
          <button type="button" className="fleet-btn" onClick={() => fleetUi.openOverlay("roster")}>
            选择或配对主机
          </button>
        </div>
      ) : (
        <>
          <div className="fleet-mod-summary">
            <div>
              <strong>节点 ID：</strong>
              <span className="fleet-mono">{node.nodeId}</span>
            </div>
            <div>
              <strong>当前路径：</strong>
              <span className="fleet-mono">
                {node.activeEndpoint ?? "离线"}
                {node.rttMs != null ? ` (${Math.max(1, Math.round(node.rttMs))}ms)` : ""}
              </span>
            </div>
            <span className="fleet-pill" data-tone={degradedCount > 0 ? "warn" : "ok"}>
              {degradedCount > 0 ? `${degradedCount} 项 UI 降级，核心对话正常` : "全部扩展已对齐"}
            </span>
          </div>

          {!report ? (
            <p style={{ color: "var(--app-muted)", fontSize: "0.85rem" }}>
              {node.status === "connected"
                ? "正在同步模组清单…"
                : "节点当前未连接，重连后自动核对扩展清单。"}
            </p>
          ) : report.manifest.extensions.length === 0 ? (
            <p style={{ color: "var(--app-muted)", fontSize: "0.85rem" }}>
              该节点未安装额外领域扩展，核心对话与模型管理正常可用。
            </p>
          ) : (
            report.manifest.extensions.map((ext) => {
              const decision = verdicts.get(ext.id);
              const verdict = decision?.verdict ?? "server-only";
              const ui = ext.facets.webui;
              const totalKb = ui
                ? Math.max(
                    1,
                    Math.round(ui.assets.reduce((sum, asset) => sum + asset.bytes, 0) / 1024),
                  )
                : 0;
              let pillTone: "ok" | "info" | "warn" = "info";
              let pillText = "纯服务端运行";
              if (verdict === "compatible") {
                pillTone = "ok";
                pillText = `已同步挂载 · uiApi ${ui?.uiApi ?? 2}`;
              } else if (verdict === "degraded-ui-unsupported") {
                pillTone = "warn";
                pillText = "UI 不兼容已降级";
              } else if (verdict === "disabled") {
                pillTone = "info";
                pillText = "已在节点停用";
              } else if (verdict === "not-ready") {
                pillTone = "info";
                pillText = `节点状态：${ext.state}`;
              }

              return (
                <article key={ext.id} className="fleet-mod-row">
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div className="fleet-mod-head">
                      <strong>{ext.metadata?.description ? ext.id : ext.id}</strong>
                      <span className="fleet-mono" style={{ color: "var(--app-muted)" }}>
                        {ext.id}@{ext.version}
                      </span>
                      <span className="fleet-pill" data-tone={pillTone}>
                        {pillText}
                      </span>
                    </div>
                    {ext.metadata?.description && (
                      <p style={{ fontSize: "0.8rem", color: "var(--app-muted)" }}>
                        {ext.metadata.description}
                      </p>
                    )}
                    {verdict === "degraded-ui-unsupported" && decision && (
                      <p
                        style={{
                          fontSize: "0.78rem",
                          color: "var(--color-text-warning, #945c0c)",
                          marginTop: 4,
                        }}
                      >
                        隔离原因：扩展要求{" "}
                        {"required" in decision.reason
                          ? String(decision.reason.required)
                          : decision.reason.code}
                        ，已局部隔离该界面，不影响核心对话与服务端工具。
                      </p>
                    )}
                    <div className="fleet-mono" style={{ color: "var(--app-muted)", marginTop: 5 }}>
                      {ui
                        ? `Bundle SHA-256: ${ui.bundleSha256.slice(0, 20)}… · ${ui.assets.length} 个资源 (${totalKb} KB)`
                        : "无前端资源 · 仅服务端 / Agent 装配"}
                    </div>
                  </div>
                  <span className="fleet-pill" data-tone={pillTone}>
                    {verdict === "compatible"
                      ? "已挂载"
                      : verdict === "degraded-ui-unsupported"
                        ? "已隔离"
                        : "零前端负载"}
                  </span>
                </article>
              );
            })
          )}
        </>
      )}
    </ModalShell>
  );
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
  const [conversations, setConversations] = useState<NavRows>([]);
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

  useEffect(() => {
    if (!targetNodeId && fleet.nodes[0]) {
      setTargetNodeId(fleet.nodes[0].nodeId);
    }
  }, [fleet.nodes, targetNodeId]);

  useEffect(() => {
    const conn = fleet.activeConnection;
    if (!conn || (targetNodeId && conn.nodeId && conn.nodeId !== targetNodeId)) {
      setConversations([]);
      setSelectedConvKey("");
      return;
    }
    const ctrl = new AbortController();
    const signal = AbortSignal.any([ctrl.signal, conn.signal]);
    void conn.workbench
      .request({ op: "list" }, { signal })
      .then((res) => {
        if (signal.aborted || res.kind !== "list") return;
        const active = (res.navigation ?? []).filter((row) => !row.archived);
        setConversations(active);
        if (active[0]) {
          setSelectedConvKey(`${active[0].ref.sessionId}::${active[0].ref.conversationId}`);
        }
      })
      .catch(() => {
        if (!signal.aborted) setConversations([]);
      });
    return () => ctrl.abort();
  }, [fleet.activeConnection, targetNodeId]);

  async function handleSelectTargetNode(nodeId: string) {
    if (deliverBusy) return;
    setTargetNodeId(nodeId);
    setDeliverStatus(null);
    if (nodeId && nodeId !== fleet.getSnapshot().activeNodeId) {
      await fleet.selectNode(nodeId);
    }
  }

  async function handleDeliverToDraft() {
    const text = shareText.trim();
    if (!text || deliverBusy) return;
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
    } catch (reason) {
      setDeliverStatus(reason instanceof Error ? reason.message : "投递未完成，请重试。");
    } finally {
      setDeliverBusy(false);
    }
  }

  return (
    <ModalShell
      label={tab === "inbox" ? "跨主机全局关注收件箱" : "系统分享与快速投递"}
      subtitle="汇总多台 Pakka 主机的状态提醒、审批事件与移动端系统分享内容"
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
      <div className="fleet-tabs" role="tablist" style={{ margin: "-16px -18px 4px" }}>
        <button
          type="button"
          role="tab"
          className="fleet-tab"
          aria-selected={tab === "inbox"}
          onClick={() => setTab("inbox")}
        >
          关注收件箱{fleet.totalUnread > 0 ? ` (${fleet.totalUnread})` : ""}
        </button>
        <button
          type="button"
          role="tab"
          className="fleet-tab"
          aria-selected={tab === "share"}
          onClick={() => setTab("share")}
        >
          快速投递{fleet.shareItems.length > 0 ? ` (${fleet.shareItems.length})` : ""}
        </button>
      </div>

      {tab === "inbox" ? (
        fleet.inboxItems.length === 0 ? (
          <p style={{ color: "var(--app-muted)", fontSize: "0.86rem" }}>
            {fleet.nodes.length
              ? "暂无待处理提醒。主机的连接状态可在“主机与连接”中查看。"
              : "尚未配对主机。连接后，这里会汇总各主机的待处理提醒。"}
          </p>
        ) : (
          fleet.inboxItems.map((item) => {
            const node = fleet.nodes.find((n) => n.nodeId === item.target.nodeId);
            const nodeName = node ? node.alias || node.displayName : item.target.nodeId;
            return (
              <article
                key={`${item.target.nodeId}-${item.id}`}
                className="fleet-triage-card"
                data-unread={!item.read}
              >
                <div className="fleet-node-top">
                  <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                    <span
                      className="fleet-pill"
                      data-tone={
                        item.kind === "auth-expired" || item.kind === "run-error"
                          ? "err"
                          : item.kind === "approval-needed"
                            ? "warn"
                            : "info"
                      }
                    >
                      {nodeName}
                    </span>
                    <strong>{item.title}</strong>
                  </div>
                  {!item.read && (
                    <span className="fleet-pill" data-tone="info">
                      未读
                    </span>
                  )}
                </div>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                  <button
                    type="button"
                    className="fleet-btn fleet-btn-primary"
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
          })
        )
      ) : (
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
              onChange={(event) => setShareText(event.target.value)}
            />
          </label>

          {fleet.nodes.length > 0 && (
            <label style={{ display: "grid", gap: 6, fontSize: "0.82rem" }}>
              <span>目标 Pakka 主机</span>
              <select
                className="fleet-input"
                disabled={deliverBusy}
                value={targetNodeId}
                onChange={(event) => void handleSelectTargetNode(event.target.value)}
              >
                {fleet.nodes.map((node) => (
                  <option key={node.nodeId} value={node.nodeId}>
                    {node.alias || node.displayName} (
                    {node.rttMs != null ? `${Math.max(1, Math.round(node.rttMs))}ms` : node.status})
                  </option>
                ))}
              </select>
            </label>
          )}

          {conversations.length > 0 && (
            <label style={{ display: "grid", gap: 6, fontSize: "0.82rem" }}>
              <span>目标对话</span>
              <select
                className="fleet-input"
                disabled={deliverBusy}
                value={selectedConvKey}
                onChange={(event) => setSelectedConvKey(event.target.value)}
              >
                {conversations.map((row) => {
                  const key = `${row.ref.sessionId}::${row.ref.conversationId}`;
                  return (
                    <option key={key} value={key}>
                      {row.name} · Session {row.ref.sessionId.slice(0, 8)}
                    </option>
                  );
                })}
              </select>
            </label>
          )}

          {fleet.nodes.length > 0 && !conversations.length && (
            <p className="muted">
              当前没有可选对话。请确认目标主机已连接，并在“Session 与对话”中创建或打开对话。
            </p>
          )}

          {deliverStatus && (
            <p className="fleet-pill" data-tone="warn" role="alert">
              {deliverStatus}
            </p>
          )}

          <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
            <button
              type="button"
              className="fleet-btn fleet-btn-primary"
              disabled={!shareText.trim() || deliverBusy || !fleet.nodes.length}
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

export function FleetExperienceOverlays() {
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
      {!fleet.tofuAlert && !showPair && fleetUi.overlay === "local" && (
        <LocalHostModal onClose={fleetUi.closeOverlay} />
      )}
      {!fleet.tofuAlert && !showPair && fleetUi.overlay === "modpack" && (
        <ModpackModal onClose={fleetUi.closeOverlay} />
      )}
      {!fleet.tofuAlert &&
        !showPair &&
        (fleetUi.overlay === "inbox" || fleetUi.overlay === "share") && (
          <InboxAndShareModal initialTab={fleetUi.overlay} onClose={fleetUi.closeOverlay} />
        )}
    </>
  );
}

export function MobileCompanionBar({ activeView }: { activeView: string | null }) {
  const fleet = useFleet();
  const fleetUi = useFleetUi();

  if (fleet.nodes.length === 0 && fleet.shareItems.length === 0 && fleet.hostKind === "browser") {
    return null;
  }

  return (
    <nav className="mobile-companion-bar" aria-label="移动端快捷导航">
      <button
        type="button"
        className="mobile-companion-tab"
        aria-current={fleetUi.overlay === "inbox"}
        onClick={() => fleetUi.openOverlay("inbox")}
      >
        <UiIcon name="thought" width={19} height={19} />
        <span>巡检</span>
        {fleet.totalUnread > 0 && (
          <span className="mobile-companion-badge">{fleet.totalUnread}</span>
        )}
      </button>
      <button
        type="button"
        className="mobile-companion-tab"
        aria-current={fleetUi.overlay === "roster"}
        onClick={() => fleetUi.openOverlay("roster")}
      >
        <UiIcon name="grid" width={19} height={19} />
        <span>节点</span>
      </button>
      <button
        type="button"
        className="mobile-companion-tab"
        aria-current={!!activeView && !fleetUi.overlay}
        onClick={() => {
          fleetUi.closeOverlay();
          location.hash = "#/plugins/conversations/workspace";
        }}
      >
        <UiIcon name="chat" width={19} height={19} />
        <span>对话</span>
      </button>
      <button
        type="button"
        className="mobile-companion-tab"
        aria-current={fleetUi.overlay === "share"}
        onClick={() => fleetUi.openOverlay("share")}
      >
        <UiIcon name="link" width={19} height={19} />
        <span>投递</span>
        {fleet.shareItems.length > 0 && (
          <span className="mobile-companion-badge">{fleet.shareItems.length}</span>
        )}
      </button>
    </nav>
  );
}
