import { useEffect, useRef, useState } from "react";
import { Button } from "@astryxdesign/core/Button";
import type {
  ManagementBinding,
  ManagementStatus,
  ManagementReceipt,
} from "@pakka/gui-tauri-bridge";
import { useFleet } from "./FleetContext.js";
import { ModalShell } from "./ModalShell.js";
import { HostEnrollmentHelp } from "./HostEnrollmentHelp.js";
import { describeLocalError } from "./connection-feedback.js";
import "../settings/host-version.css";
export function RemoteHostModal({ nodeId, onClose }: { nodeId: string; onClose(): void }) {
  const fleet = useFleet();
  const management = fleet.management;
  const [binding, setBinding] = useState<ManagementBinding | null>(null);
  const [status, setStatus] = useState<ManagementStatus | null>(null);
  const [receipt, setReceipt] = useState<ManagementReceipt | null>(null);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState<string | null>(null),
    [release, setRelease] = useState("");
  const keyFor = (targetId: string) => `pakka.host-operation.v2:${nodeId}:${targetId}`;
  const legacyKey = `pakka.host-operation.v1:${nodeId}`;
  const pendingFor = (targetId: string) =>
    localStorage.getItem(keyFor(targetId)) ?? localStorage.getItem(legacyKey);
  const [pending, setPending] = useState<string | null>(null);
  const [initializing, setInitializing] = useState(true);
  const [grantUnavailable, setGrantUnavailable] = useState(false);
  const node = fleet.nodes.find((n) => n.nodeId === nodeId);
  // Lookup may finish before the initial status. Only the newest observation can enable actions.
  const statusRead = useRef(0);
  async function refresh(b = binding) {
    if (!b || !management) return;
    const read = ++statusRead.current;
    setStatus(null);
    try {
      const result = (await management.request(nodeId, b.targetId, {
        op: "status",
        requestId: crypto.randomUUID(),
      })) as ManagementStatus;
      if (read !== statusRead.current) return;
      if (result.targetId !== b.targetId) throw Error("INVALID_INPUT");
      setStatus(result);
    } catch (e) {
      if (read === statusRead.current) throw e;
    }
  }
  // A late lookup must not retire a newer request or an unrelated legacy record.
  function finish(targetId: string, id: string) {
    for (const key of [keyFor(targetId), legacyKey]) {
      if (localStorage.getItem(key) === id) localStorage.removeItem(key);
    }
    const remaining = pendingFor(targetId);
    setPending(remaining);
    if (remaining) setReceipt(null);
  }
  function acceptReceipt(b: ManagementBinding, id: string, result: ManagementReceipt, op?: string) {
    if (result.id !== id) throw Error("INVALID_INPUT");
    if (result.phase === "not-activated") {
      // The management service only issues this terminal result for an update.
      if (
        (op && op !== "update") ||
        (result.intent !== undefined && JSON.parse(result.intent)?.op !== "update")
      )
        throw Error("INVALID_INPUT");
      setRelease("");
    }
    setReceipt(result);
    if (result.phase !== "completed" && result.phase !== "not-activated") return false;
    finish(b.targetId, id);
    return true;
  }
  async function query(b = binding) {
    if (!b || !management || !pending) return;
    const result = (await management.request(nodeId, b.targetId, {
      op: "lookup",
      requestId: pending,
    })) as ManagementReceipt;
    acceptReceipt(b, pending, result);
    // A failed status read cannot undo a confirmed outcome or authorize a start.
    await refresh(b);
  }
  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (e) {
      setError(describeLocalError(e));
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const b = await management?.binding(nodeId);
        if (!alive) return;
        setBinding(b ?? null);
        if (b) {
          setPending(pendingFor(b.targetId));
          setInitializing(false);
          await refresh(b);
        } else setInitializing(false);
      } catch (e) {
        if (alive) setError(describeLocalError(e));
      }
    })();
    return () => {
      alive = false;
      statusRead.current++;
    };
  }, [nodeId]);
  async function connect() {
    const c = fleet.getSnapshot().activeConnection;
    if (!c || c.nodeId !== nodeId || c.signal.aborted || !management)
      throw Error("UNAUTHENTICATED");
    setGrantUnavailable(false);
    let b: ManagementBinding;
    try {
      b = await management.connect(nodeId, c.sessionId, {
        personId: c.person.id,
        serverId: c.serverId,
      });
    } catch (e) {
      if (String(e).includes("HTTP_404")) {
        setGrantUnavailable(true);
        return;
      }
      throw e;
    }
    setPending(pendingFor(b.targetId));
    setReceipt(null);
    setRelease("");
    setBinding(b);
    setInitializing(false);
    await refresh(b);
  }
  async function operate(op: "start" | "stop" | "update") {
    if (!binding || !management || pending || initializing || busy || !status) return;
    const outstanding = pendingFor(binding.targetId);
    if (outstanding) {
      setPending(outstanding);
      setReceipt(null);
      return;
    }
    const requestId = crypto.randomUUID();
    localStorage.setItem(keyFor(binding.targetId), requestId);
    setPending(requestId);
    setReceipt(null);
    statusRead.current++;
    setStatus(null);
    let result: ManagementReceipt;
    try {
      result = (await management.request(nodeId, binding.targetId, {
        op,
        requestId,
        ...(op === "update" ? { releaseId: release } : {}),
      })) as ManagementReceipt;
    } catch (e) {
      if (
        ["LOCAL_ACTION_DECLINED", "HTTP_403", "HTTP_400", "HTTP_409", "INVALID_INPUT"].includes(
          String(e),
        )
      ) {
        finish(binding.targetId, requestId);
      }
      throw e;
    }
    if (acceptReceipt(binding, requestId, result, op)) await refresh(binding);
  }
  const notActivated = receipt?.phase === "not-activated";
  const pendingText =
    receipt?.phase === "failed-held"
      ? "原操作未完成，已保持维护门禁。请在目标主机处理原维护记录。"
      : receipt?.phase === "accepted"
        ? "原操作已接纳，正在处理。"
        : "原操作结果尚未确认。";
  return (
    <ModalShell
      label="主机版本与运行"
      subtitle={node?.alias || node?.displayName || nodeId}
      onClose={onClose}
    >
      <div className="host-version-page host-management-page">
        <div className="host-version-verdict" role="status">
          <div>
            <h2>
              {pending
                ? "先核对原操作"
                : status?.state === "running"
                  ? "主机正在运行"
                  : status?.state === "stopped"
                    ? "主机已停止"
                    : notActivated
                      ? "主机状态待核对"
                      : "尚未核对管理通道"}
            </h2>
            <p>
              {pending
                ? `${pendingText}查询不会再次执行。`
                : notActivated
                  ? "本次更新未切换版本。请在目标主机核对升级预检、原配置和授权。"
                  : "管理通道在 Runtime 停止后仍可使用；权限随这份登录撤销或过期而失效。"}
            </p>
          </div>
        </div>
        {error && (
          <p role="alert" className="host-version-error">
            {error}
          </p>
        )}
        {grantUnavailable && <p role="status">{
          fleet.getSnapshot().activeConnection?.nodeId === nodeId &&
          !fleet.getSnapshot().activeConnection?.signal.aborted &&
          fleet.getSnapshot().activeConnection?.serviceFeatures.includes("host-management.enrollment")
            ? "此 Runtime 支持管理接入，但当前未装配管理通道。请按下方步骤在目标 OS 登记，并重开原 Runtime。"
            : "目标未提供管理接入。当前证据无法区分旧发行缺少能力与尚未登记；请在目标 OS 核对 CLI，再按下方步骤处理。"
        }</p>}
        {!binding ? (
          <>
            <p>
              先连接目标主机，再接入它已由 OS 管理者登记的管理地址。批准时可核对目标和证书身份。
            </p>
            <Button
              label="接入主机管理…"
              variant="primary"
              isDisabled={busy || !management}
              onClick={() => void run(connect)}
            />
          </>
        ) : (
          <>
            {pending ? (
              <Button
                label="核对原操作"
                variant="primary"
                isDisabled={busy}
                onClick={() => void run(() => query())}
              />
            ) : status?.state === "stopped" ? (
              <Button
                label="启动原实例…"
                variant="primary"
                isDisabled={busy}
                onClick={() => void run(() => operate("start"))}
              />
            ) : null}
            <section className="host-version-releases">
              <div>
                <p>当前运行</p>
                <strong>
                  {status?.state === "stopped"
                    ? "未运行"
                    : (status?.runtime?.runningRelease?.version ?? "版本未知")}
                </strong>
              </div>
              <div>
                <p>下次启动</p>
                <strong>
                  {!status ? "尚未核实" : (status.selectedRelease?.version ?? "尚无固定发行")}
                </strong>
              </div>
            </section>
            <label className="host-release-choice">
              目标机批准的发行
              <select
                value={release}
                onChange={(e) => setRelease(e.target.value)}
                disabled={busy || !!pending}
              >
                <option value="">选择发行</option>
                {status?.releases.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.version} · {r.id.slice(0, 12)}
                  </option>
                ))}
              </select>
            </label>
            <p>
              更新需停机、冷备份和离线检查，通过后才切换版本。若维护门禁仍在，请在目标主机处理原维护记录。
            </p>
            <div className="host-version-actions">
              <Button
                label="更新到所选发行…"
                variant={status?.state === "running" && !pending ? "primary" : "secondary"}
                isDisabled={
                  busy ||
                  initializing ||
                  !!pending ||
                  !release ||
                  !status ||
                  status.selectedRelease?.id === release
                }
                onClick={() => void run(() => operate("update"))}
              />
              {status?.state === "running" && (
                <Button
                  label="停止此实例…"
                  variant="secondary"
                  isDisabled={busy || !!pending}
                  onClick={() => void run(() => operate("stop"))}
                />
              )}
              <Button
                label="刷新状态"
                variant="ghost"
                isDisabled={busy}
                onClick={() => void run(() => refresh())}
              />
              <Button
                label="用当前登录重新接入…"
                variant="ghost"
                isDisabled={
                  busy ||
                  fleet.getSnapshot().activeConnection?.nodeId !== nodeId ||
                  !!fleet.getSnapshot().activeConnection?.signal.aborted
                }
                onClick={() => void run(connect)}
              />
              <Button
                label="连接并返回工作"
                variant="ghost"
                isDisabled={busy || status?.state !== "running"}
                onClick={() =>
                  void run(async () => {
                    if (await fleet.selectNode(nodeId)) onClose();
                  })
                }
              />
            </div>
            <details className="host-version-details">
              <summary>管理身份</summary>
              <p>{binding.endpoint}</p>
              <p>原 Session：{binding.targetId}</p>
              <p>证书：{binding.certificateSha256}</p>
            </details>
          </>
        )}
        <HostEnrollmentHelp sessionId={binding?.targetId} />
      </div>
    </ModalShell>
  );
}
