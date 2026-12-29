import { useEffect, useState } from "react";
import { Collapsible, CollapsibleGroup } from "@astryxdesign/core/Collapsible";
import { Button } from "@astryxdesign/core/Button";
import type { UiViewProps } from "@pakka/webui-sdk";
import type { PakkaConnection } from "../../integrations/pakka/connection.js";
import { useFleet } from "../fleet/FleetContext.js";
import { describeLocalError } from "../fleet/connection-feedback.js";
import { useFleetUi } from "../fleet/FleetUiContext.js";
import { LocalUpgradePanel } from "../fleet/LocalUpgradePanel.js";
import { HostEnrollmentSteps } from "../fleet/HostEnrollmentHelp.js";
import { readHostRecovery, clearHostRecovery, subscribeHostRecovery } from "./hostRecovery.js";
import "./host-version.css";

export function HostVersionView({ ui, bindings }: UiViewProps<PakkaConnection>) {
  const fleet = useFleet();
  const fleetUi = useFleetUi();
  const [profileAnchor] = useState(() => ({
    nodeId: bindings.nodeId,
    id: bindings.nodeId
      ? fleet.localProfiles.find((p) => p.nodeId === bindings.nodeId)?.id
      : undefined,
  }));
  const profile = fleet.localProfiles.find(
    (p) =>
      (profileAnchor.nodeId === bindings.nodeId && profileAnchor.id && p.id === profileAnchor.id) ||
      (bindings.nodeId && p.nodeId === bindings.nodeId),
  );
  const [task, setTask] = useState(() => {
    try {
      return readHostRecovery(bindings);
    } catch {
      return null;
    }
  });
  useEffect(() => {
    const read = () => {
      if (ui.signal.aborted || bindings.signal.aborted) return;
      try {
        setTask(readHostRecovery(bindings));
      } catch {
        setError("原任务位置无法读取，请返回原页面重新进入主机管理。");
      }
    };
    const unsubscribe = subscribeHostRecovery(bindings, read);
    read();
    return unsubscribe;
  }, [bindings, ui.signal]);
  const [features, setFeatures] = useState(bindings.serviceFeatures);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [checkedAt, setCheckedAt] = useState<number | null>(null);
  useEffect(() => {
    setFeatures(bindings.serviceFeatures);
    setCheckedAt(null);
  }, [bindings]);
  const alive = () => !ui.signal.aborted && !bindings.signal.aborted;
  const running = profile?.state === "running" && !fleet.localProfilesStale;
  const stopped = profile?.state === "stopped" && !fleet.localProfilesStale;
  const [maintenancePhase, setMaintenancePhase] = useState("idle");
  let reference: ReturnType<typeof fleet.localUpgradeReference> = null;
  let pending = false;
  try {
    reference = profile ? fleet.localUpgradeReference(profile.id) : null;
    pending = !!reference;
  } catch {
    pending = true;
  }
  const ready =
    !!task && !pending && features.includes(task.feature) && alive() && (!profile || running);
  async function act(action: () => Promise<unknown>) {
    setError(null);
    try {
      await action();
    } catch (reason) {
      if (!ui.signal.aborted) setError(describeLocalError(reason));
    }
  }
  async function refresh() {
    setChecking(true);
    setError(null);
    try {
      await fleet.refreshLocalHost({ reuseEnv: true });
      if (!alive()) return;
      const response = await bindings.services.request(
        { op: "capabilities" },
        { signal: AbortSignal.any([ui.signal, bindings.signal]) },
      );
      if (alive()) {
        setFeatures(response.capabilities.features);
        setCheckedAt(Date.now());
      }
    } catch {
      if (alive()) setError("暂时无法核对主机能力。保留当前任务，连接恢复后再检查。");
    } finally {
      if (!ui.signal.aborted) setChecking(false);
    }
  }
  const headline =
    profile && fleet.localProfilesStale
      ? "暂时无法核对主机状态"
      : pending
        ? "有一次更新需要核对"
        : running
          ? "主机正在运行"
          : stopped
            ? "主机已停止"
            : profile
              ? "主机状态需要处理"
              : "管理通道尚未接入";
  const summary =
    profile && fleet.localProfilesStale
      ? "下面保留最后一次观察。请刷新状态，确认管理通道后再操作。"
      : pending
        ? "先确认原更新的进展，再决定下一步。"
        : running
          ? "更新会正常停止此实例；检查通过后再启动并核对原会话。"
          : stopped
            ? "启动后会核验原会话，并重新读取可用能力。"
            : profile
              ? "打开实例管理查看阻断原因，确认后再启动或更新。"
              : "业务连接与系统管理是两个通道。此目标尚未提供可用的启停和更新入口。";
  return (
    <section className="host-version-page">
      <header className="host-version-heading">
        <div>
          <p className="eyebrow">主机设置</p>
          <h1>Pakka 版本与运行</h1>
          <p className="host-version-target">{bindings.nodeName ?? "当前主机"}</p>
        </div>
        <Button
          label={checking ? "正在核对…" : "刷新状态"}
          variant="ghost"
          isDisabled={checking}
          onClick={() => void refresh()}
        />
      </header>
      <div className="host-version-verdict" role="status">
        <span className="host-version-status" data-running={running && !pending} />
        <div>
          <h2>{headline}</h2>
          <p>{summary}</p>
          {fleet.localProfilesObservedAt && (
            <small>
              主机列表观测于 {new Date(fleet.localProfilesObservedAt).toLocaleTimeString()} ·{" "}
            </small>
          )}
          {checkedAt && <small>能力核对于 {new Date(checkedAt).toLocaleTimeString()}</small>}
        </div>
      </div>
      {task && (
        <section className="host-version-task" aria-label="原任务">
          <p className="eyebrow">继续之前的任务</p>
          <h2>{task.label}</h2>
          <p>
            {ready
              ? "本次连接已确认所需能力，可以回到原位置继续。"
              : ((
                  {
                    processing: "正在执行本次维护。完成后核对原 Session 与所需能力。",
                    activated: running
                      ? "原实例已运行，继续核对原 Session 与实际运行发行，再检查任务所需能力。"
                      : "更新已通过检查。启动原实例后再检查任务所需能力。",
                    installed: "候选已安装，仍需核对冷备份、离线检查与入口切换结果。",
                    "backed-up": "冷备份已完成，仍需核对检查与入口切换结果。",
                    "failed-held": "检查未通过，实例保持停机。先处理原维护记录，再继续任务。",
                    "rolled-back": "原升级已回退，恢复后的工作仍需独立核对。",
                    verified: checkedAt
                      ? "重新检查后仍未确认所需能力。请核对其他候选是否包含此能力，不要重复安装同一发行。"
                      : "已核对原实例与运行发行。刷新能力后再决定如何继续任务。",
                    confirm: "候选已核对。确认更新后将保持原 Session 身份。",
                  } as Record<string, string>
                )[maintenancePhase] ??
                (pending
                  ? "原操作需要核对，先查询进展。"
                  : checkedAt
                    ? "重新检查后仍未确认所需能力。请核对候选是否包含此能力，不要重复安装同一发行。"
                    : "本次连接尚未确认所需能力。先核对候选是否包含此能力；更新后重新连接检查。"))}
          </p>
          {ready && (
            <Button
              label="继续原任务"
              variant={!pending ? "primary" : "ghost"}
              isDisabled={checking}
              onClick={() =>
                void (ready
                  ? act(async () => {
                      if (!alive()) return;
                      clearHostRecovery(bindings);
                      await ui.open(task.returnTo);
                    })
                  : refresh())
              }
            />
          )}
        </section>
      )}
      {error && (
        <p className="host-version-error" role="alert">
          {error}
        </p>
      )}
      {profile && (pending || running || stopped) && (
        <LocalUpgradePanel
          key={profile.id}
          profile={profile}
          secondary={ready}
          onPhase={setMaintenancePhase}
          beforeApply={() => fleetUi.openOverlay("local", profile.id)}
        />
      )}
      <section className="host-version-releases" aria-label="运行版本与启动选择">
        <div>
          <p className="eyebrow">当前运行</p>
          <strong>
            {stopped ? "未运行" : (profile?.runningRelease?.version ?? "版本尚未核实")}
          </strong>
          <p>
            {stopped
              ? "此实例当前已停止，启动后再核对运行发行"
              : profile?.runningRelease
                ? "由运行进程的启动入口核验"
                : "旧主机或未提供发行身份时显示未知"}
          </p>
        </div>
        <div>
          <p className="eyebrow">下次启动</p>
          <strong>
            {profile?.releaseId
              ? profile.runningRelease?.id === profile.releaseId
                ? `${profile.runningRelease.version} · 与运行发行相同`
                : reference?.releaseId === profile.releaseId
                  ? `${reference.version} · 已核验候选`
                  : `发行 ${profile.releaseId.slice(0, 12)}…（版本待核实）`
              : "尚无固定发行选择"}
          </strong>
          <p>{profile?.releaseId ? "仅在下次启动时生效" : "启动入口由本机环境设置确定"}</p>
        </div>
      </section>
      {profile && (
        <div className="host-version-actions">
          {stopped && !pending && (
            <Button
              label="启动并连接"
              variant="primary"
              isDisabled={!!fleet.localBusyProfileId}
              onClick={() => void act(() => fleet.startLocalProfile(profile.id))}
            />
          )}
          {running && !pending && (
            <Button
              label="停止此实例…"
              variant="secondary"
              isDisabled={!!fleet.localBusyProfileId}
              onClick={() => {
                fleetUi.openOverlay("local", profile.id);
                void act(() => fleet.stopLocalProfile(profile.id));
              }}
            />
          )}
          <Button
            label="实例与运行环境"
            variant="ghost"
            onClick={() => fleetUi.openOverlay("local", profile.id)}
          />
        </div>
      )}
      {!profile && (
        <section className="host-version-task">
          <h2>在目标主机接入管理</h2>
          <p>
            接入目标机独立管理通道，可在 Runtime 停止后启停、更新并核对原回执。首次接入由目标 OS
            管理者登记。
          </p>
          {bindings.nodeId && fleet.management && (
            <Button
              label="打开主机管理"
              variant="primary"
              onClick={() => fleetUi.openOverlay("management", bindings.nodeId)}
            />
          )}
          <p className="muted">登录失效时，派生维护权限也须失效；其他独立有效登录保持可用。</p>
        </section>
      )}
      <section className="host-version-details" aria-label="诊断与维护">
        <h2>诊断与维护</h2>
        <CollapsibleGroup type="multiple" density="spacious">
          <Collapsible value="identity" trigger="身份与诊断详情">
            <dl>
              <dt>节点</dt>
              <dd>{bindings.nodeId ?? "未取得"}</dd>
              <dt>原 Session</dt>
              <dd>{bindings.sessionId}</dd>
              <dt>运行发行 ID</dt>
              <dd>{profile?.runningRelease?.id ?? "未取得"}</dd>
              <dt>运行入口 SHA-256</dt>
              <dd>{profile?.runningRelease?.entrySha256 ?? "未取得"}</dd>
              <dt>下次启动发行 ID</dt>
              <dd>{profile?.releaseId ?? "未取得"}</dd>
            </dl>
          </Collapsible>
          <Collapsible value="enroll" trigger="在目标主机接入管理">
            <HostEnrollmentSteps sessionId={bindings.sessionId} />
          </Collapsible>
          <Collapsible value="terminal" trigger="在目标主机使用终端维护">
            <p>
              取得可信来源的 release.json 与全部配套归档，独立核对来源及哈希。设置原
              PAKKA_HOME，正常停止目标实例后执行：
            </p>
            <ol>
              <li>
                <code>pakka upgrade --to &lt;release.json&gt;</code> 预览原 Session 与发行。
              </li>
              <li>
                <code>pakka upgrade --to &lt;release.json&gt; --confirm &lt;原 Session&gt;</code>{" "}
                完成冷备份与离线检查并选择入口。
              </li>
              <li>
                <code>pakka --no-open</code> 重开原 Session，再重新连接检查能力。
              </li>
            </ol>
            <p>结果不明时按原发行 ID 查询，不重放业务写入。回退会恢复数据，需独立核对。</p>
          </Collapsible>
        </CollapsibleGroup>
      </section>
    </section>
  );
}
