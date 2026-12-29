import { admissionMode } from "../../integrations/pakka/admission.js";
import type { PakkaConnection } from "../../integrations/pakka/connection.js";
import type { NodeModpackReport } from "../../integrations/pakka/modpack.js";

/** A host feature is not a per-conversation decision. Never consult the saved roster here. */
export function describeParticipation(connection: PakkaConnection | null, nodeId: string | null) {
  if (
    !connection ||
    connection.signal.aborted ||
    (connection.nodeId ?? null) !== nodeId ||
    connection.isStopping?.()
  )
    return "当前连接未确认。重新连接后，请在原对话核对可用操作。";
  switch (admissionMode(connection)) {
    case "current":
      return "已连接 · 支持联机校对。打开目标对话，选择「对话操作 → 模组校对」查看可用操作与原 Session 的读写要求。";
    case "legacy":
      return "已连接 · 主机未提供联机校对。请在主机上核对模组版本，已加载的入口可继续查看。";
    default:
      return "已连接 · 联机校对能力待核对。请检查双方的协议版本。";
  }
}

interface Badge {
  tone: "info" | "warn" | "ok";
  text: string;
}

/** Compatibility is negotiated per entry. Publication is observed across live UI scopes. */
export function describeModpack(report: NodeModpackReport | null | undefined) {
  const rows = new Map<string, Badge>();
  if (!report) return { rows, tone: "info" as const, text: "未取得清单" };
  const loaded = new Set(report.loadedIds);
  const errors = new Set(report.errors.map((e) => e.id));
  for (const { id, verdict } of report.negotiation.extensions) {
    let badge: Badge;
    switch (verdict) {
      case "disabled":
        badge = { tone: "info", text: "已停用" };
        break;
      case "server-only":
        badge = { tone: "info", text: "未声明界面" };
        break;
      case "not-ready":
        badge = { tone: "warn", text: "尚未就绪" };
        break;
      case "degraded-ui-unsupported":
        badge = { tone: "warn", text: "不兼容 · 已隔离" };
        break;
      case "compatible":
        if (errors.has(id)) {
          badge = { tone: "warn", text: loaded.has(id) ? "已加载 · 部分异常" : "界面加载异常" };
        } else {
          badge = loaded.has(id)
            ? { tone: "ok", text: "已加载" }
            : { tone: "info", text: "兼容 · 未确认加载" };
        }
    }
    rows.set(id, badge);
  }
  const unmatched = report.errors.filter((e) => !rows.has(e.id));
  const values = [...rows.values()];
  const issues = values.filter((b) => b.tone === "warn").length + unmatched.length;
  const summary: Badge = issues
    ? { tone: "warn", text: `${issues} 项需检查` }
    : !rows.size
      ? { tone: "info", text: "清单为空" }
      : loaded.size
        ? { tone: "ok", text: `${values.filter((b) => b.tone === "ok").length} 个界面已加载` }
        : { tone: "info", text: `已读取 ${rows.size} 项` };
  return { ...summary, rows };
}
