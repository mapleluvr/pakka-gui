import type { LocalProfileSnapshot } from "@pakka/gui-tauri-bridge";

export function extractErrorCode(error: unknown): string {
  if (error instanceof Error && "code" in error && typeof error.code === "string")
    return error.code;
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
  if (raw === "LOCAL_PROFILE_REVIEW_REQUIRED")
    return "原 Session 或子 Session 需要核对权限或未完成的工作。请用可信新版 CLI 执行 upgrade --preflight，处理后重新预览。";
  if (raw === "LOCAL_UPGRADE_BEFORE_STOP")
    return "未能重新核对原 Session，已在停机前取消本次更新。请重新预览发行。";
  if (raw === "LOCAL_NODE_NOT_FOUND") {
    return "未检测到本机 Node.js，请确认系统已安装 Node.js 或在「运行环境路径」中指定可执行文件。";
  }
  if (raw === "LOCAL_CLI_NOT_FOUND") {
    return "未找到可用的 Pakka CLI 入口（active-release.json 或全局 @pakka/cli），请在「运行环境路径」中配置 main.js。";
  }
  if (raw === "LOCAL_RELEASE_INVALID") {
    return "无法验证选定的发行文件。请恢复原发行缺失的文件，或在此实例的「程序更新」中预览可信发行。";
  }
  if (raw === "LOCAL_NEEDS_INITIAL_CWD") {
    return "首次初始化该本机目录，请先选择初始工作区文件夹（cwd）。";
  }
  if (raw === "LOCAL_MAINTENANCE_BLOCKED") {
    return "暂时不能启动。请在对应实例下查看阻塞原因，处理后点「刷新状态」。";
  }
  if (raw === "LOCAL_STOP_UNSUPPORTED") {
    return "该运行实例为外部启动的早期版本，当前已接管连接；如需停机请在原启动终端关闭，或升级该实例后由 GUI 优雅停机。";
  }
  if (raw === "LOCAL_SPAWN_FAILED") {
    return "启动进程提前退出或无法创建。点「运行日志」查看最近一次启动；若没有新记录，请在「运行环境路径」核对 Node.js 和 CLI。";
  }
  if (raw === "LOCAL_STATE_CHANGED") {
    return "本机实例运行状态或目标目录在确认期间发生变化，请刷新后重新确认操作。";
  }
  if (raw === "FINGERPRINT_MISMATCH") {
    return "主机身份与配对时不同，已阻止连接。请向主机管理员核对指纹，再决定是否重新配对。";
  }
  const writer = /^LOCAL_WRITER_(ACTIVE|EXITED|LEGACY)_([1-9]\d{0,9})$/.exec(raw);
  if (writer) {
    const pid = writer[2];
    if (writer[1] === "ACTIVE")
      return `原会话记录的进程号 ${pid} 仍在用，可能已被其他程序复用。点「刷新状态」：运行中就「连接并接管」；已停止则等该程序正常退出，再点「启动并连接」核对占用。请勿按进程号结束程序。`;
    if (writer[1] === "EXITED")
      return `原进程 ${pid} 已退出，写入占用仍保留。再次点「启动并连接」可重新核对并确认释放。`;
    return `原进程 ${pid} 已退出，写入占用仍保留。旧版主机需在终端运行 pakka recover writer 核对后再处理。`;
  }
  const messages: Record<string, string> = {
    LOCAL_WRITER_UNKNOWN:
      "无法核实原写入进程是否退出。请用启动实例的系统账户运行 pakka recover writer 做只读核对，暂勿释放。",
    LOCAL_RELEASE_UNCONFIRMED:
      "释放占用的结果尚未确认。请在原 PAKKA_HOME 运行 pakka recover writer 查回当前占用，勿重复释放。",
    LOCAL_START_UNCONFIRMED:
      "启动进程已退出。请查看「运行日志」的最近一次启动，核对原数据目录和上次可用的配置。请保留占用记录。",
    LOCAL_PORT_IN_USE:
      "监听端口已被占用。点「刷新状态」查看是否可连接原实例；若是其他程序占用，请正常停止该程序或调整主机监听端口。",
    LOCAL_PORT_UNSAFE: "浏览器禁止访问指定端口。请修改宿主配置中的 transport.port 后重试。",
    LOCAL_STORAGE_MISSING:
      "找不到原 Session 数据库。请先检查磁盘是否挂载、数据目录是否移动；文件确已丢失时从原备份恢复。",
    LOCAL_STORAGE_UNVERIFIED:
      "原 Session 的定位或存储记录无法核对。请检查数据目录和原配置，保留现有文件，勿新建替代库。",
    LOCAL_CONFIG_INVALID:
      "宿主配置不可用。请查看「运行日志」中最近一次启动的原因，核对上方工作区或配置文件的格式和权限。",
    LOCAL_CONFIG_MISSING:
      "找不到上方配置文件。请恢复原文件；若已移动，在终端用 pakka --config <原文件的新位置> 指定。",
    LOCAL_WORKSPACE_MISMATCH:
      "工作目录或执行环境与原会话不一致。请恢复原工作区路径和执行配置后重试。",
    LOCAL_PROFILE_MISMATCH:
      "原会话未批准当前运行配置。请先恢复上次可用的模型、目录和发行配置；需要变更时先备份，再核对离线迁移。",
    LOCAL_ACCESS_DENIED:
      "系统拒绝访问目录或私密文件。请改用创建实例的系统账户，核对数据目录读写权限。",
    LOCAL_DISK_FULL: "磁盘空间不足。请在数据所在磁盘腾出空间，保留原 Session 文件。",
    LOCAL_PUBLICATION_UNCONFIRMED:
      "未能保存启动或登录记录。请核对数据目录的写入权限，再刷新原实例状态。",
    LOCAL_HANDSHAKE_FAILED: "主机已启动，但工作台尚未连上。请重新连接已有实例，无须再次启动。",
    LOCAL_HOST_UNSUPPORTED: "当前客户端未提供本机进程管理通道，请在目标主机使用 Pakka CLI。",
    INVALID_INPUT: "操作参数未通过校验，请检查目标与输入。",
    INVALID_PING: "无法验证目标节点的握手，请核对连接地址与节点身份。",
    ENDPOINT_NOT_APPROVED:
      "该端点尚未获准接收登录凭据，请在「主机与连接」核对地址，使用含此地址的新链接配对。",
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

export function connectionMessage(
  error: unknown,
  endpoint?: string,
  localSupported = true,
): string {
  const raw = extractErrorCode(error);
  const local =
    localSupported &&
    endpoint &&
    /^https?:\/\/(127(?:\.\d+){3}|localhost|\[::1\])(:\d+)?$/.test(endpoint);
  if (["UNAUTHENTICATED", "UNAUTHORIZED", "HTTP_401"].includes(raw))
    return local
      ? "本机登录已失效。在「本机实例托管」连接已有实例，重新授权。"
      : "登录已失效。请通过「配对主机」获取新授权。";
  if (
    ["INVALID_PING", "FINGERPRINT_MISMATCH", "ENDPOINT_NOT_APPROVED", "VAULT_UNAVAILABLE"].includes(
      raw,
    )
  )
    return describeLocalError(raw)!;
  if (raw === "VERSION_MISMATCH" || raw === "前端与 Pakka 服务版本不兼容，请使用配对的版本。")
    return "客户端与主机版本不兼容。请核对主机和客户端的发行版本，更新到兼容版本后重新连接。";
  if (
    raw === "Pakka 已重新启动，请重新连接以核对当前身份。" ||
    raw === "登录身份已变化，请重新连接。"
  )
    return raw;
  if (raw === "Pakka 身份握手未得到确认。")
    return "身份握手未完成。请在「主机与连接」核对目标地址与主机版本，再重新连接。";
  if (raw === "HTTP_403" || raw === "FORBIDDEN")
    return "主机拒绝访问。请向管理员核对当前设备的访问授权。";
  if (raw === "HTTP_429") return "主机请求过多。请稍后重新连接。";
  if (raw === "HTTP_404") return "此地址找不到 Pakka 服务。请在「主机与连接」核对地址和主机版本。";
  if (/^HTTP_5\d\d$/.test(raw))
    return `主机暂时无法提供服务（${raw.slice(5)}）。请稍后重新连接，仍失败时检查主机运行日志。`;
  return local
    ? "本机 Pakka 暂时连不上。打开「本机实例托管」，已停止就点「启动并连接」，运行中就点「连接并接管」。"
    : "未能连接主机。请在「主机与连接」核对地址和网络，确认主机正在运行后重新连接。";
}

export function pairMessage(error: unknown): string {
  const raw = extractErrorCode(error);
  if (
    ["INVALID_PING", "FINGERPRINT_MISMATCH", "ENDPOINT_NOT_APPROVED", "VAULT_UNAVAILABLE"].includes(
      raw,
    )
  )
    return describeLocalError(raw)!;
  if (raw === "PAIR_HANDSHAKE_FAILED")
    return "已配对，但工作台还没连上。请关闭此窗口，在「主机与连接」查看原因并重新连接，无需再提交配对链接。";
  if (raw === "TRANSPORT_OUTCOME_UNKNOWN")
    return "未收到配对结果。请先在「主机与连接」核对是否已登记；如需重新配对，请生成新链接。";
  return "配对未完成。请确认目标地址可达，在目标主机重新运行 pakka pair，粘贴完整的新链接。";
}

// Group display only. The native host diagnoses a launch from its own file offset.
export function splitLaunchLog(log: string) {
  const markers = log.matchAll(/^=== Pakka GUI · 本次启动 [0-9]+-([0-9]+) ===\r?$/gm);
  let latest: RegExpExecArray | undefined;
  for (const marker of markers) latest = marker;
  if (!latest) return { history: log, attempt: null, startedAt: null };
  const startedAt = new Date(Number(latest[1]));
  return {
    history: log.slice(0, latest.index),
    attempt: log.slice(latest.index + latest[0].length).replace(/^\n/, ""),
    startedAt: Number.isFinite(startedAt.valueOf()) ? startedAt : null,
  };
}

export function blockerHint(profile: LocalProfileSnapshot): string | null {
  if (profile.releaseValid === false) return describeLocalError("LOCAL_RELEASE_INVALID");
  switch (profile.state) {
    case "blocked_maintenance":
      return "维护尚未完成。如有「原更新」，请点「查询原更新结果」；若正在备份或恢复，请在原终端核对进度。完成后刷新状态。";
    case "blocked_recovery_hold":
      return "恢复后需核对未完成的工作。回到原恢复操作，检查任务、排队输入及待处理记录后再解除停机。";
    case "blocked_unconfirmed_startup":
      return "上次启动中断。先核对原进程已退出、原数据库存在且无写入占用，再在相同 PAKKA_HOME 运行 pakka --recover，随后刷新并连接。";
    case "blocked_unconfirmed_shutdown":
      return "原实例未确认停止。请核对原终端退出情况，运行 pakka recover writer 检查占用；保留控制记录。";
    case "invalid_home":
      return "无法读取此实例的目录或配置。请确认磁盘已挂载、目录仍在原位置，检查 launch.json 与配置文件。";
    default:
      return null;
  }
}
