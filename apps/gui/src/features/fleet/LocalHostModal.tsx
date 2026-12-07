import { useEffect, useState } from "react";
import type { LocalProfileSnapshot, LocalProfileState } from "@pakka/gui-tauri-bridge";
import { UiIcon } from "../../sdk/icons.js";
import { viewHref } from "../../host/links.js";
import { useFleet } from "./FleetContext.js";
import { ModalShell } from "./ModalShell.js";
import { LocalUpgradePanel } from "./LocalUpgradePanel.js";

function profileBadge(profile: LocalProfileSnapshot): {
  dot: "healthy" | "degraded" | "blocked" | "idle";
  tone: "ok" | "warn" | "err" | "info";
  text: string;
} {
  if (profile.releaseValid === false) {
    return { dot: "blocked", tone: "err", text: "Release 校验失败" };
  }
  const map: Record<
    LocalProfileState,
    {
      dot: "healthy" | "degraded" | "blocked" | "idle";
      tone: "ok" | "warn" | "err" | "info";
      text: string;
    }
  > = {
    running: {
      dot: "healthy",
      tone: "ok",
      text: profile.canGracefulStop
        ? profile.pid
          ? `运行中 · PID ${profile.pid}`
          : "运行中"
        : "运行中 · 外部实例",
    },
    opening: { dot: "degraded", tone: "warn", text: "启动中…" },
    stopping: { dot: "degraded", tone: "warn", text: "正在停止…" },
    stopped: { dot: "idle", tone: "info", text: "已停止" },
    needs_init: { dot: "degraded", tone: "warn", text: "待选工作目录" },
    blocked_maintenance: { dot: "blocked", tone: "err", text: "维护门禁保护" },
    blocked_recovery_hold: { dot: "blocked", tone: "err", text: "恢复待核对" },
    blocked_unconfirmed_startup: { dot: "blocked", tone: "err", text: "上次启动待确认" },
    blocked_unconfirmed_shutdown: { dot: "blocked", tone: "err", text: "上次停机待核对" },
    invalid_home: { dot: "blocked", tone: "err", text: "目录路径无效" },
  };
  return map[profile.state] ?? { dot: "idle", tone: "info", text: profile.state };
}

function extractErrorCode(error: unknown): string {
  if (typeof error === "string") return error;
  if (
    error &&
    typeof error === "object" &&
    "message" in error &&
    typeof error.message === "string"
  ) {
    return error.message;
  }
  return "UNKNOWN";
}

export function describeLocalError(error: unknown): string | null {
  const raw = extractErrorCode(error);
  if (raw === "LOCAL_ACTION_DECLINED") return null;
  if (raw === "LOCAL_NODE_NOT_FOUND") {
    return "未检测到本机 Node.js，请确认系统已安装 Node.js 或在「运行环境路径」中指定可执行文件。";
  }
  if (raw === "LOCAL_CLI_NOT_FOUND") {
    return "未找到可用的 Pakka CLI 入口（active-release.json 或全局 @pakka/cli），请在「运行环境路径」中配置 main.js。";
  }
  if (raw === "LOCAL_RELEASE_INVALID") {
    return "当前目录的 active-release.json 哈希校验未通过，已拒绝启动以保护现场数据。";
  }
  if (raw === "LOCAL_NEEDS_INITIAL_CWD") {
    return "首次初始化该本机目录，请先选择初始工作区文件夹（cwd）。";
  }
  if (raw === "LOCAL_MAINTENANCE_BLOCKED") {
    return "该实例处于维护、恢复待核对或启动未确认门禁状态；GUI 不会清锁或附加 --recover，请在终端核对原 Session。";
  }
  if (raw === "LOCAL_STOP_UNSUPPORTED") {
    return "该运行实例为外部启动的早期版本，当前已接管连接；如需停机请在原启动终端关闭，或升级该实例后由 GUI 优雅停机。";
  }
  if (raw === "LOCAL_SPAWN_FAILED") {
    return "本机 Pakka 启动未完成，请查看下方运行日志排查原因。";
  }
  if (raw === "LOCAL_STATE_CHANGED") {
    return "本机实例运行状态或目标目录在确认期间发生变化，请刷新后重新确认操作。";
  }
  if (raw === "FINGERPRINT_MISMATCH") {
    return "本机节点公钥指纹发生变化，已触发 TOFU 安全拦截。";
  }
  const messages: Record<string, string> = {
    LOCAL_HOST_UNSUPPORTED: "当前客户端未提供本机进程管理通道，请在目标主机使用 Pakka CLI。",
    INVALID_INPUT: "操作参数未通过校验，请检查目标与输入。",
    INVALID_PING: "无法验证目标节点的握手，请核对连接地址与节点身份。",
    ENDPOINT_NOT_APPROVED: "该端点尚未获准接收登录凭据，请先确认目标端点。",
    UNAUTHENTICATED: "当前登录已失效，请重新连接目标节点。",
    VAULT_UNAVAILABLE: "无法访问本机安全凭据库，请检查当前系统用户及文件权限。",
    PAYLOAD_TOO_LARGE: "响应超过客户端可处理的大小，请缩小读取范围。",
    TRANSPORT_OUTCOME_UNKNOWN:
      "连接中断，尚未确认操作结果。请刷新状态并核对原操作，勿重复提交更改。",
    STREAM_CLOSED: "实时连接已关闭，请重新读取当前状态。",
  };
  if (Object.hasOwn(messages, raw)) return messages[raw]!;
  if (/^HTTP_[1-5][0-9]{2}$/.test(raw))
    return `目标服务返回 HTTP ${raw.slice(5)}，请核对连接与原操作状态。`;
  return "操作未能确认，请核对目标主机状态；已提交的更改请按原操作查询。";
}

export function LocalHostModal({ onClose, focusProfileId }: { onClose: () => void; focusProfileId?: string | null }) {
  const fleet = useFleet();
  const [notice, setNotice] = useState<{
    tone: "ok" | "warn" | "err" | "info";
    text: string;
  } | null>(null);
  const [envOpen, setEnvOpen] = useState(false);
  const [nodeDraft, setNodeDraft] = useState("");
  const [cliDraft, setCliDraft] = useState("");
  const [envSaving, setEnvSaving] = useState(false);

  const [addingProfile, setAddingProfile] = useState(false);
  const [newName, setNewName] = useState("");
  const [newHome, setNewHome] = useState("");
  const [profileSaving, setProfileSaving] = useState(false);

  const [initProfileId, setInitProfileId] = useState<string | null>(null);
  const [initCwd, setInitCwd] = useState("");

  const [logProfileId, setLogProfileId] = useState<string | null>(null);
  const [logText, setLogText] = useState<string>("");
  const [logLoading, setLogLoading] = useState(false);

  useEffect(() => {
    void fleet.refreshLocalHost().catch(() => {});
  }, [fleet.refreshLocalHost]);

  useEffect(() => {
    if (!fleet.localEnv) return;
    setNodeDraft(fleet.localEnv.config.nodePath ?? "");
    setCliDraft(fleet.localEnv.config.cliEntryPath ?? "");
  }, [fleet.localEnv]);

  async function openLogs(profileId: string) {
    setLogProfileId(profileId);
    setLogLoading(true);
    try {
      const content = await fleet.readLocalLogs(profileId, 65536);
      setLogText(content || "（暂无 gui-host.log 日志记录）");
    } catch (error) {
      const msg = describeLocalError(error);
      setLogText(msg ?? "日志读取失败。");
    } finally {
      setLogLoading(false);
    }
  }

  async function handleSaveEnv() {
    if (envSaving) return;
    setEnvSaving(true);
    setNotice(null);
    try {
      await fleet.configureLocalEnv({
        nodePath: nodeDraft.trim() || null,
        cliEntryPath: cliDraft.trim() || null,
      });
      setEnvOpen(false);
      setNotice({ tone: "ok", text: "本机运行环境路径配置已更新。" });
    } catch (error) {
      const msg = describeLocalError(error);
      if (msg) setNotice({ tone: "err", text: msg });
    } finally {
      setEnvSaving(false);
    }
  }

  async function handlePickInto(setter: (val: string) => void, title: string) {
    try {
      const picked = await fleet.pickLocalDirectory(title);
      if (picked) setter(picked);
    } catch (error) {
      const msg = describeLocalError(error);
      if (msg) setNotice({ tone: "warn", text: msg });
    }
  }

  async function handleAddProfile() {
    const name = newName.trim() || "本机 Pakka 实例";
    const pakkaHome = newHome.trim();
    if (!pakkaHome || profileSaving) return;
    setProfileSaving(true);
    setNotice(null);
    try {
      const created = await fleet.saveLocalProfile({ name, pakkaHome });
      setNewName("");
      setNewHome("");
      setAddingProfile(false);
      if (created.state === "needs_init") {
        setInitProfileId(created.id);
      }
      setNotice({ tone: "ok", text: `已登记本机目录「${created.name}」。` });
    } catch (error) {
      const msg = describeLocalError(error);
      if (msg) setNotice({ tone: "err", text: msg });
    } finally {
      setProfileSaving(false);
    }
  }

  async function handleStart(profile: LocalProfileSnapshot, explicitCwd?: string) {
    if (profile.state === "needs_init" && !explicitCwd?.trim()) {
      setInitProfileId(profile.id);
      setNotice({ tone: "info", text: "首次初始化该目录，请先选择初始工作区文件夹（cwd）。" });
      return;
    }
    setNotice(null);
    try {
      const result = await fleet.startLocalProfile(profile.id, explicitCwd?.trim() || undefined);
      setInitProfileId(null);
      setInitCwd("");
      setNotice({
        tone: "ok",
        text:
          result.action === "attached"
            ? `已接管并连接本机实例「${result.profile.name}」（${result.activeEndpoint}）。`
            : `已在后台启动并自动连接「${result.profile.name}」（关闭 GUI 不会中断后台任务）。`,
      });
    } catch (error) {
      const raw = extractErrorCode(error);
      const msg = describeLocalError(error);
      if (raw.includes("LOCAL_NEEDS_INITIAL_CWD")) {
        setInitProfileId(profile.id);
      }
      if (raw.includes("LOCAL_SPAWN_FAILED")) {
        void openLogs(profile.id);
      }
      if (msg) setNotice({ tone: "err", text: msg });
    }
  }

  async function handleStop(profile: LocalProfileSnapshot) {
    setNotice(null);
    try {
      await fleet.stopLocalProfile(profile.id);
      setNotice({ tone: "info", text: `本机实例「${profile.name}」已安全停止。` });
    } catch (error) {
      const msg = describeLocalError(error);
      if (msg) setNotice({ tone: "warn", text: msg });
    }
  }

  async function handleRemove(profile: LocalProfileSnapshot) {
    setNotice(null);
    try {
      await fleet.removeLocalProfile(profile.id);
      if (logProfileId === profile.id) setLogProfileId(null);
      setNotice({ tone: "info", text: `已从列表隐藏「${profile.name}」（磁盘原数据完整保留）。` });
    } catch (error) {
      const msg = describeLocalError(error);
      if (msg) setNotice({ tone: "err", text: msg });
    }
  }

  const env = fleet.localEnv;
  const nodeReady = Boolean(env?.resolvedNodePath);
  const logProfile = fleet.localProfiles.find((p) => p.id === logProfileId) ?? null;

  return (
    <ModalShell
      label="本机 Pakka 实例托管"
      subtitle="连接或启动本机 Pakka，管理各个数据目录中的实例。"
      onClose={onClose}
      footer={
        <>
          <span>关闭 Pakka GUI 窗口不会中断本机后台运行中的会话</span>
          <div style={{ display: "flex", gap: 8 }}>
            <button
              type="button"
              className="fleet-btn"
              disabled={fleet.localRefreshing || Boolean(fleet.localBusyProfileId)}
              onClick={() => void fleet.refreshLocalHost()}
            >
              {fleet.localRefreshing ? "探测中…" : "刷新状态"}
            </button>
            <button
              type="button"
              className="fleet-btn fleet-btn-primary"
              onClick={() => setAddingProfile((v) => !v)}
            >
              {addingProfile ? "收起添加表单" : "+ 登记本机目录"}
            </button>
          </div>
        </>
      }
    >
      <div className="fleet-local-env-bar">
        <div className="fleet-local-env-summary">
          <span className="fleet-dot" data-tone={nodeReady ? "healthy" : "blocked"} />
          <span>
            {nodeReady ? `Node.js ${env?.nodeVersion ?? "已就绪"}` : "未检测到本机 Node.js"}
          </span>
          <span aria-hidden="true">·</span>
          <span className="fleet-mono" style={{ color: "var(--app-muted)" }}>
            {env?.resolvedGlobalCliPath
              ? "全局 CLI 已识别（优先采用各目录 active-release）"
              : "按目录 active-release.json 解析入口"}
          </span>
        </div>
        <button type="button" className="fleet-btn" onClick={() => setEnvOpen((v) => !v)}>
          {envOpen ? "收起路径" : "运行环境路径"}
        </button>
      </div>

      {envOpen && (
        <div className="fleet-node-card">
          <div style={{ fontSize: "0.8rem", color: "var(--app-muted)" }}>
            留空则自动探测系统已安装的 Node.js 与 Pakka CLI；各实例若存在经过 SHA-256 校验的{" "}
            <code className="fleet-mono">active-release.json</code> 将优先使用固定发行版。
          </div>
          <label className="fleet-local-field">
            <span>Node.js 可执行文件路径（可选）</span>
            <input
              className="fleet-input fleet-mono"
              placeholder={env?.resolvedNodePath ?? "例如 C:\\Program Files\\nodejs\\node.exe"}
              value={nodeDraft}
              onChange={(e) => setNodeDraft(e.target.value)}
            />
          </label>
          <label className="fleet-local-field">
            <span>回退 @pakka/cli/dist/main.js 路径（可选）</span>
            <input
              className="fleet-input fleet-mono"
              placeholder={env?.resolvedGlobalCliPath ?? "留空使用全局安装或 active-release.json"}
              value={cliDraft}
              onChange={(e) => setCliDraft(e.target.value)}
            />
          </label>
          <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
            {(nodeDraft || cliDraft) && (
              <button
                type="button"
                className="fleet-btn"
                disabled={envSaving}
                onClick={() => {
                  setNodeDraft("");
                  setCliDraft("");
                }}
              >
                清空输入
              </button>
            )}
            <button
              type="button"
              className="fleet-btn fleet-btn-primary"
              disabled={envSaving}
              onClick={() => void handleSaveEnv()}
            >
              {envSaving ? "保存中…" : "保存环境设置"}
            </button>
          </div>
        </div>
      )}

      {addingProfile && (
        <div className="fleet-node-card">
          <strong style={{ fontSize: "0.86rem" }}>登记新的本机 PAKKA_HOME 目录</strong>
          <label className="fleet-local-field">
            <span>实例名称</span>
            <input
              className="fleet-input"
              placeholder="例如：个人主实例 / 实验沙箱"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
            />
          </label>
          <label className="fleet-local-field">
            <span>PAKKA_HOME 数据目录路径</span>
            <div className="fleet-inline-form" style={{ marginTop: 0 }}>
              <input
                className="fleet-input fleet-mono"
                placeholder="选择或输入绝对目录路径…"
                value={newHome}
                onChange={(e) => setNewHome(e.target.value)}
              />
              <button
                type="button"
                className="fleet-btn"
                onClick={() => void handlePickInto(setNewHome, "选择 PAKKA_HOME 数据目录")}
              >
                浏览文件夹…
              </button>
            </div>
          </label>
          <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
            <button type="button" className="fleet-btn" onClick={() => setAddingProfile(false)}>
              取消
            </button>
            <button
              type="button"
              className="fleet-btn fleet-btn-primary"
              disabled={!newHome.trim() || profileSaving}
              onClick={() => void handleAddProfile()}
            >
              {profileSaving ? "正在登记…" : "确认登记"}
            </button>
          </div>
        </div>
      )}

      {notice && (
        <p className="fleet-pill fleet-local-notice" data-tone={notice.tone} role="status">
          {notice.text}
        </p>
      )}

      {fleet.localProfiles.length === 0 ? (
        <div className="fleet-node-card">
          <p style={{ color: "var(--app-muted)", fontSize: "0.85rem", margin: 0 }}>
            当前列表暂无本机实例目录，点击右下角「+ 登记本机目录」即可添加或创建本机 Pakka 环境。
          </p>
        </div>
      ) : (
        [...fleet.localProfiles].sort((a, b) => Number(b.id === focusProfileId) - Number(a.id === focusProfileId)).map((profile) => {
          const badge = profileBadge(profile);
          const busy = fleet.localBusyProfileId === profile.id;
          const isConnectedActive =
            Boolean(profile.nodeId) &&
            fleet.activeNodeId === profile.nodeId &&
            Boolean(fleet.activeConnection);
          const blocked =
            profile.state.startsWith("blocked_") ||
            profile.state === "invalid_home" ||
            profile.releaseValid === false;

          return (
            <article key={profile.id} className="fleet-node-card" data-selected={isConnectedActive}>
              <div className="fleet-node-top">
                <div className="fleet-node-title">
                  <span className="fleet-dot" data-tone={badge.dot} />
                  <span>{profile.name}</span>
                  {profile.builtin && <span className="fleet-pill">系统发现</span>}
                  {isConnectedActive && (
                    <span className="fleet-pill" data-tone="ok">
                      当前聚焦
                    </span>
                  )}
                </div>
                <span className="fleet-pill" data-tone={badge.tone}>
                  {busy ? "正在处理…" : badge.text}
                </span>
              </div>

              <div className="fleet-mono fleet-local-meta">
                <div>PAKKA_HOME: {profile.pakkaHome}</div>
                {profile.configuredTarget && <div>工作区 / 配置: {profile.configuredTarget}</div>}
                <div className="fleet-route-list" style={{ marginTop: 4 }}>
                  {profile.origin && (
                    <span className="fleet-route-chip" data-elected="true">
                      {profile.origin}
                    </span>
                  )}
                  {profile.sessionId && (
                    <span className="fleet-route-chip">
                      Session {profile.sessionId.slice(0, 8)}
                    </span>
                  )}
                  {profile.releaseId && (
                    <span className="fleet-route-chip">
                      Release {profile.releaseId}
                      {profile.releaseValid === false ? " (SHA256 异常)" : ""}
                    </span>
                  )}
                </div>
              </div>

              <LocalUpgradePanel profile={profile} />
              {profile.blockerDetail && (
                <div className="fleet-local-blocker" role="alert">
                  <UiIcon name="error" width={16} height={16} />
                  <span>{profile.blockerDetail}</span>
                </div>
              )}

              {initProfileId === profile.id && (
                <div className="fleet-local-init-box">
                  <div style={{ fontSize: "0.8rem", fontWeight: 550 }}>
                    选择该实例的初始工作区目录（cwd）
                  </div>
                  <div className="fleet-inline-form" style={{ marginTop: 0 }}>
                    <input
                      className="fleet-input fleet-mono"
                      placeholder="选择 Agent 默认工作的项目文件夹…"
                      value={initCwd}
                      onChange={(e) => setInitCwd(e.target.value)}
                    />
                    <button
                      type="button"
                      className="fleet-btn"
                      disabled={busy}
                      onClick={() => void handlePickInto(setInitCwd, "选择初始工作区目录")}
                    >
                      浏览文件夹…
                    </button>
                  </div>
                  <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
                    <button
                      type="button"
                      className="fleet-btn"
                      disabled={busy}
                      onClick={() => setInitProfileId(null)}
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      className="fleet-btn fleet-btn-primary"
                      disabled={busy || !initCwd.trim()}
                      onClick={() => void handleStart(profile, initCwd)}
                    >
                      {busy ? "正在启动并配对…" : "确认启动并连接"}
                    </button>
                  </div>
                </div>
              )}

              <div className="fleet-node-actions">
                <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                  {profile.state === "running" ? (
                    <>
                      {isConnectedActive ? (
                        <a
                          className="fleet-btn fleet-btn-primary"
                          href={viewHref({ plugin: "conversations", view: "workspace" })}
                          onClick={onClose}
                        >
                          进入工作台
                        </a>
                      ) : (
                        <button
                          type="button"
                          className="fleet-btn fleet-btn-primary"
                          disabled={Boolean(fleet.localBusyProfileId)}
                          onClick={() => void handleStart(profile)}
                        >
                          {busy ? "正在配对连接…" : "连接并接管"}
                        </button>
                      )}
                      <button
                        type="button"
                        className="fleet-btn fleet-btn-danger"
                        disabled={Boolean(fleet.localBusyProfileId) || !profile.canGracefulStop}
                        title={
                          profile.canGracefulStop
                            ? "通过私密控制面安全关闭本机实例"
                            : "外部旧版实例不支持远程控制停机，请在原启动终端关闭"
                        }
                        onClick={() => void handleStop(profile)}
                      >
                        {profile.canGracefulStop ? "优雅停止" : "原终端停止"}
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      className="fleet-btn fleet-btn-primary"
                      disabled={
                        Boolean(fleet.localBusyProfileId) ||
                        blocked ||
                        profile.state === "stopping" ||
                        (profile.state !== "opening" && !nodeReady)
                      }
                      onClick={() => void handleStart(profile)}
                    >
                      {busy
                        ? "正在后台启动…"
                        : profile.state === "stopping"
                          ? "等待停止完成…"
                          : profile.state === "opening"
                            ? "等待就绪并连接"
                            : profile.state === "needs_init"
                              ? "选工作目录并启动"
                              : "启动并连接"}
                    </button>
                  )}

                  <button
                    type="button"
                    className="fleet-btn"
                    onClick={() => void openLogs(profile.id)}
                  >
                    运行日志
                  </button>
                </div>

                {!["running", "opening", "stopping"].includes(profile.state) && (
                  <button
                    type="button"
                    className="fleet-btn"
                    disabled={Boolean(fleet.localBusyProfileId)}
                    onClick={() => void handleRemove(profile)}
                  >
                    移除列表项
                  </button>
                )}
              </div>
            </article>
          );
        })
      )}

      {logProfile && (
        <section className="fleet-node-card" aria-label="本机运行日志">
          <div className="fleet-node-top">
            <strong style={{ fontSize: "0.84rem" }}>运行日志 · {logProfile.name}</strong>
            <div style={{ display: "flex", gap: 6 }}>
              <button
                type="button"
                className="fleet-btn"
                disabled={logLoading}
                onClick={() => void openLogs(logProfile.id)}
              >
                {logLoading ? "读取中…" : "刷新"}
              </button>
              <button type="button" className="fleet-btn" onClick={() => setLogProfileId(null)}>
                收起
              </button>
            </div>
          </div>
          <div className="fleet-mono" style={{ color: "var(--app-muted)", fontSize: "0.72rem" }}>
            {logProfile.logPath}
          </div>
          <pre className="fleet-local-log">{logText}</pre>
        </section>
      )}
    </ModalShell>
  );
}
