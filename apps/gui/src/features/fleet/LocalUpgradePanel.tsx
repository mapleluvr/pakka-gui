import { useEffect, useState } from "react";
import { Button } from "@astryxdesign/core/Button";
import type { LocalProfileSnapshot, UpgradeOffer } from "@pakka/gui-tauri-bridge";
import { useFleet } from "./FleetContext.js";
import { describeLocalError } from "./connection-feedback.js";
import "../settings/host-version.css";

const phases: Record<string, { title: string; detail: string }> = {
  unknown: { title: "更新结果尚未确认", detail: "保留原操作。请查询结果，避免重复更新。" },
  installed: {
    title: "候选已安装",
    detail: "升级尚未完成。下一步为冷备份与离线检查，请继续核对原操作。",
  },
  "backed-up": { title: "冷备份已完成", detail: "原升级仍需确认检查和入口切换结果。" },
  activated: {
    title: "更新已通过检查",
    detail: "新入口已选定。启动原实例后，还会核对 Session 与实际运行发行。",
  },
  "failed-held": {
    title: "检查未通过，已保持停机",
    detail: "请在目标主机核对原升级记录后处理；此处不会清除维护门禁。",
  },
  "rolled-back": { title: "原升级已回退", detail: "数据恢复保持停机，需要独立核对恢复后的工作。" },
};
export function LocalUpgradePanel({
  profile,
  secondary = false,
  beforeApply,
  onPhase,
}: {
  profile: LocalProfileSnapshot;
  secondary?: boolean;
  beforeApply?(): void;
  onPhase?(phase: string): void;
}) {
  const fleet = useFleet();
  const [offer, setOffer] = useState<UpgradeOffer | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [phase, setPhase] = useState("unknown");
  let pending = false;
  try {
    pending = !!fleet.localUpgradeReference(profile.id);
  } catch {
    pending = true;
  }
  const state = phases[phase] ?? phases.unknown!;
  useEffect(() => {
    onPhase?.(
      busy
        ? "processing"
        : pending
          ? phase
          : offer
            ? "confirm"
            : phase === "verified"
              ? "verified"
              : "idle",
    );
  }, [busy, pending, phase, offer, onPhase]);
  useEffect(() => {
    if (!pending) return;
    let active = true;
    let attempts = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function observe() {
      attempts++;
      try {
        const status = await fleet.queryLocalUpgrade(profile.id);
        if (!active) return;
        setPhase(status.phase);
        if (["activated", "failed-held", "rolled-back"].includes(status.phase)) return;
      } catch {
        if (active) setMessage("暂时无法核对原更新。操作身份已保留，可继续查询原结果。");
      }
      if (active && attempts < 6) timer = setTimeout(() => void observe(), 5000);
    }
    void observe();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [profile.id, pending]);
  const disabled = busy || !!fleet.localBusyProfileId;
  async function run(action: () => Promise<void>) {
    setBusy(true);
    setMessage(null);
    try {
      await action();
    } catch (error) {
      setMessage(
        String(error) === "LOCAL_HOST_UNSUPPORTED"
          ? "当前维护程序不支持此更新。请在实例管理的运行环境中选择可信新版 CLI，再预览发行。"
          : describeLocalError(error),
      );
    } finally {
      setBusy(false);
    }
  }
  async function query() {
    const status = await fleet.queryLocalUpgrade(profile.id);
    setPhase(status.phase);
  }
  return (
    <section className="host-upgrade" aria-label="固定发行更新">
      <div>
        <p className="host-upgrade-progress">{pending ? "原更新" : "程序更新"}</p>
        <h3>
          {busy
            ? "正在核对并处理…"
            : pending
              ? state.title
              : offer
                ? "确认本次更新"
                : "选择可信发行"}
        </h3>
      </div>
      <p>
        {pending
          ? state.detail
          : offer
            ? profile.state === "stopped"
              ? "此实例已停止。确认后执行冷备份与离线检查，通过后切换启动入口，原 Session 保持不变。"
              : "确认后将正常停止此实例，执行冷备份与离线检查。检查通过才切换启动入口，原 Session 保持不变。"
            : "选择可信来源的 release.json 与配套归档。预览会核验候选与原 Session，选择本身不会停机。"}
      </p>
      {!pending && !offer && (
        <Button
          label="选择发行并预览…"
          variant={profile.state === "running" && !secondary ? "primary" : "secondary"}
          isDisabled={disabled}
          onClick={() =>
            void run(async () => {
              setOffer(await fleet.previewLocalUpgrade(profile.id));
            })
          }
        />
      )}
      {offer && !pending && (
        <div className="host-upgrade-preview">
          <p className="host-upgrade-progress">候选发行</p>
          <strong>{offer.preview.version}</strong>
          {profile.runningRelease?.id === offer.preview.releaseId && (
            <p>当前已运行此发行。若仍缺少所需能力，请选择包含该能力的其他可信发行。</p>
          )}
          <details>
            <summary>核对候选与原会话身份</summary>
            <p>发行 ID：{offer.preview.releaseId}</p>
            <p>原 Session：{offer.preview.sessionId}</p>
          </details>
          <div className="host-version-actions">
            <Button
              label={profile.state === "stopped" ? "确认更新…" : "停机并更新…"}
              variant="primary"
              isDisabled={disabled || profile.runningRelease?.id === offer.preview.releaseId}
              onClick={() =>
                void run(async () => {
                  beforeApply?.();
                  await fleet.applyLocalUpgrade(profile.id, offer);
                  setOffer(null);
                  setPhase("activated");
                  await fleet.refreshLocalHost({ reuseEnv: true });
                })
              }
            />
            <Button
              label="重新选择"
              variant="ghost"
              isDisabled={disabled}
              onClick={() => setOffer(null)}
            />
          </div>
        </div>
      )}
      {pending && phase !== "activated" && (
        <Button
          label="查询原更新结果"
          variant="primary"
          isDisabled={busy}
          onClick={() => void run(query)}
        />
      )}
      {pending && phase === "activated" && (
        <div className="host-version-actions">
          <Button
            label="启动并核对原实例"
            variant="primary"
            isDisabled={disabled}
            onClick={() =>
              void run(async () => {
                await fleet.startLocalProfile(profile.id);
                await fleet.completeLocalUpgrade(profile.id);
                setOffer(null);
                setPhase("verified");
                setMessage("已确认原 Session 与实际运行发行。可以重新检查所需能力并继续任务。");
              })
            }
          />
          <Button
            label="查询结果"
            variant="ghost"
            isDisabled={busy}
            onClick={() => void run(query)}
          />
        </div>
      )}
      {message && <p role="status">{message}</p>}
    </section>
  );
}
