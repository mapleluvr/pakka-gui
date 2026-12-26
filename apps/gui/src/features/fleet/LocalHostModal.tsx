import { useEffect, useRef, useState } from "react";
import type { LocalProfileSnapshot, LocalProfileState } from "@pakka/gui-tauri-bridge";
import { UiIcon } from "../../sdk/icons.js";
import { viewHref } from "../../host/links.js";
import { useFleet } from "./FleetContext.js";
import { ModalShell } from "./ModalShell.js";
import {
  blockerHint,
  describeLocalError,
  extractErrorCode,
  splitLaunchLog,
} from "./connection-feedback.js";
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

export function LocalHostModal({
  onClose,
  focusProfileId,
}: {
  onClose: () => void;
  focusProfileId?: string | null;
}) {
  const fleet = useFleet();
  const [notice, setNotice] = useState<{
    tone: "ok" | "warn" | "err" | "info";
    text: string;
    profile?: LocalProfileSnapshot;
  } | null>(null);
  const issuePanel = useRef<HTMLDivElement>(null);
  const feedback = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (fleet.localIssue) issuePanel.current?.scrollIntoView({ block: "center" });
  }, [fleet.localIssue]);
  useEffect(() => {
    if (notice?.profile) feedback.current?.scrollIntoView({ block: "center" });
  }, [notice]);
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
  const logRequest = useRef(0);
  const logPanel = useRef<HTMLElement>(null);
  const { history, attempt, startedAt } = splitLaunchLog(logText);
  useEffect(() => {
    if (logProfileId && !logLoading) logPanel.current?.scrollIntoView({ block: "nearest" });
  }, [logProfileId, logLoading]);

  useEffect(() => {
    void fleet.refreshLocalHost().catch(() => {});
  }, [fleet.refreshLocalHost]);

  useEffect(() => {
    if (!fleet.localEnv) return;
    setNodeDraft(fleet.localEnv.config.nodePath ?? "");
    setCliDraft(fleet.localEnv.config.cliEntryPath ?? "");
  }, [fleet.localEnv]);

  async function openLogs(profileId: string) {
    const request = ++logRequest.current;
    setLogProfileId(profileId);
    setLogText("");
    setLogLoading(true);
    try {
      const content = await fleet.readLocalLogs(profileId, 65536);
      if (request === logRequest.current) setLogText(content || "（暂无 gui-host.log 日志记录）");
    } catch {
      if (request === logRequest.current)
        setLogText("未能读取本机日志，请检查下方日志路径的访问权限，再点「刷新」。");
    } finally {
      if (request === logRequest.current) setLogLoading(false);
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
    if (profile.id === logProfileId) {
      ++logRequest.current;
      setLogProfileId(null);
      setLogText("");
      setLogLoading(false);
    }
    try {
      const result = await fleet.startLocalProfile(profile.id, explicitCwd?.trim() || undefined);
      setInitProfileId(null);
      setInitCwd("");
      setNotice({
        tone: "ok",
        profile: result.profile,
        text:
          result.action === "attached"
            ? `已接管并连接本机实例「${result.profile.name}」（${result.activeEndpoint}）。`
            : `已在后台启动并自动连接「${result.profile.name}」（关闭 GUI 不会中断后台任务）。`,
      });
    } catch (error) {
      const raw = extractErrorCode(error);
      const msg = describeLocalError(error);
      if (raw === "LOCAL_NEEDS_INITIAL_CWD") setInitProfileId(profile.id);
      if (msg && fleet.getSnapshot().localIssue?.profileId !== profile.id)
        setNotice({ tone: "err", text: msg });
    }
  }

  async function handleStop(profile: LocalProfileSnapshot) {
    setNotice(null);
    try {
      const stopped = await fleet.stopLocalProfile(profile.id);
      setNotice({
        tone: "info",
        profile: stopped,
        text: `本机实例「${profile.name}」已安全停止。`,
      });
    } catch (error) {
      const msg = describeLocalError(error);
      if (msg && fleet.getSnapshot().localIssue?.profileId !== profile.id)
        setNotice({ tone: "warn", text: msg });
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
              onClick={() => void fleet.refreshLocalHost().catch(() => {})}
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

      {notice && !notice.profile && (
        <p className="fleet-pill fleet-local-notice" data-tone={notice.tone} role="status">
          {notice.text}
        </p>
      )}

      {fleet.localReadError && (
        <p role="alert" className="fleet-local-blocker">
          {fleet.localReadError}
          {fleet.localProfiles.length > 0 && "下方是上次读取的状态。"}
        </p>
      )}
      {fleet.localProfiles.length === 0
        ? !fleet.localReadError && (
            <div className="fleet-node-card">
              <p style={{ color: "var(--app-muted)", fontSize: "0.85rem", margin: 0 }}>
                当前列表暂无本机实例目录，点击右下角「+ 登记本机目录」即可添加或创建本机 Pakka
                环境。
              </p>
            </div>
          )
        : [...fleet.localProfiles]
            .sort((a, b) => Number(b.id === focusProfileId) - Number(a.id === focusProfileId))
            .map((profile) => {
              const badge = profileBadge(profile);
              const hint = blockerHint(profile);
              const issue =
                fleet.localIssue?.profileId === profile.id &&
                fleet.localIssue.home === profile.pakkaHome &&
                fleet.localIssue.sessionId === profile.sessionId &&
                fleet.localIssue.state === profile.state
                  ? fleet.localIssue
                  : null;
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
                <article
                  key={profile.id}
                  className="fleet-node-card"
                  data-selected={isConnectedActive}
                >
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
                    {profile.configuredTarget && (
                      <div>工作区 / 配置: {profile.configuredTarget}</div>
                    )}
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

                  {(hint || issue) && (
                    <div
                      ref={issue ? issuePanel : undefined}
                      className="fleet-local-blocker"
                      role="alert"
                    >
                      <UiIcon name="error" width={16} height={16} />
                      <div>
                        <div>{hint ?? issue?.text}</div>
                        {!hint &&
                          issue?.legacyWriter &&
                          !fleet.localProfilesStale &&
                          profile.state === "stopped" &&
                          profile.sessionId &&
                          /^[0-9a-f-]{36}$/.test(profile.sessionId) && (
                            <details>
                              <summary>在终端中核对并释放原占用</summary>
                              <p>
                                仅在同一系统账户和上方数据目录中操作。先核对预览的
                                Session、目录和进程号。若进程仍在、记录已变或无法核实，请停止操作。
                              </p>
                              <p>
                                先运行 <code>pakka recover writer</code>
                                。原记录一致时，先原样保全对应的 pakka-writer.json，再执行：
                              </p>
                              <code>pakka recover writer --confirm {profile.sessionId}</code>
                              <p>看到 released 后，再点「启动并连接」。历史任务结果仍需核对。</p>
                            </details>
                          )}
                        {profile.blockerDetail && (
                          <div className="fleet-local-meta">{profile.blockerDetail}</div>
                        )}
                      </div>
                    </div>
                  )}
                  {notice?.profile &&
                    notice.profile.id === profile.id &&
                    notice.profile.pakkaHome === profile.pakkaHome &&
                    notice.profile.sessionId === profile.sessionId &&
                    notice.profile.state === profile.state &&
                    !fleet.localProfilesStale &&
                    !issue &&
                    !hint && (
                      <p
                        ref={feedback}
                        role="status"
                        className="fleet-pill fleet-local-notice"
                        data-tone={notice.tone}
                      >
                        {notice.text}
                      </p>
                    )}

                  {profile.state === "needs_init" && initProfileId === profile.id && (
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
                  <LocalUpgradePanel profile={profile} secondary />
                </article>
              );
            })}

      {logProfile && (
        <section ref={logPanel} className="fleet-node-card" aria-label="本机运行日志">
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
          {!logLoading &&
            (attempt !== null ? (
              <>
                <strong>
                  最近一次启动{startedAt && " · " + startedAt.toLocaleString()}
                </strong>
                <pre className="fleet-local-log">{attempt.trim() || "尚未收到本次启动输出。"}</pre>
                {history.trim() && (
                  <details key={logProfile.id}>
                    <summary>查看更早的记录</summary>
                    <pre className="fleet-local-log">{history}</pre>
                  </details>
                )}
              </>
            ) : (
              <>
                {history.includes("WebUI 已启动") && (
                  <p>
                    这段日志没有启动分隔线。「已启动」可能是历史记录，请刷新实例状态确认是否正在运行。
                  </p>
                )}
                <pre className="fleet-local-log">{history}</pre>
              </>
            ))}
          <div className="fleet-mono" style={{ color: "var(--app-muted)", fontSize: "0.72rem" }}>
            {logProfile.logPath}
          </div>
        </section>
      )}
    </ModalShell>
  );
}