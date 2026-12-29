import { useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { Dialog } from "@astryxdesign/core/Dialog";
import { Button } from "@astryxdesign/core/Button";
import { UiIcon } from "@pakka/webui-sdk/icons";
import type { ModAdmission } from "@pakka/client/extensions";
import type { CheckState, ConversationChecks } from "./admission.js";

function summary({ phase, report, published }: CheckState) {
  if (!report) {
    switch (phase) {
      case "checking":
        return ["正在校对…", "只读取当前状态，不会重新提交。"] as const;
      case "forbidden":
        return ["没有校对权限", "已隐藏本次结果。请核对当前主机、身份和对话授权。"] as const;
      case "legacy":
        return ["仅本机兼容性检查", "这台主机未提供联机校对。请在主机上核对模组版本。"] as const;
      default:
        return [
          "未取得校对结果",
          "请检查连接后重新校对。原操作仍按原请求查询，不会重发。",
        ] as const;
    }
  }
  const denied = report.actions.filter((a) => !a.allowed);
  const requirements = report.session.requirements;
  if (report.session.writer !== "owned")
    return [
      "写入归属待核对",
      "请管理员检查原 Session 的持有者。仍可查询有权访问的原回执。",
    ] as const;
  if (denied.some((a) => a.reason === "protocol" && !published.includes(a.extension)))
    return [
      `${denied.length} 项操作受限`,
      "本机尚未加载所需界面。请在首页打开「Modpack 模组对齐」检查加载状态。已通过的读取仍可使用。",
    ] as const;
  if (denied.length)
    return [
      `${denied.length} 项操作受限`,
      denied.some((a) => a.reason === "protocol")
        ? "请在这台设备启用匹配的界面，再重新校对。"
        : "请核对下方限制；需要更换服务实现时请联系主机管理员。",
    ] as const;
  if (requirements.some((r) => !r.read || !r.write || (r.pending && !r.resume)))
    return ["原工作接续受限", "请管理员核对下列存储要求。其他已获准的操作可继续。"] as const;
  if (!report.actions.length)
    return ["没有待校对的操作", "当前主机未列出适用操作。可核对原 Session 的存储要求。"] as const;
  return ["适用操作均已通过", "只代表本次校对；执行时主机会再次核对权限。"] as const;
}

function reason(action: ModAdmission["actions"][number]) {
  if (action.allowed) return action.selected === null ? "通过" : `通过 · 已选 v${action.selected}`;
  switch (action.reason) {
    case "protocol":
      return action.requires
        ? `需 ${action.requires.key} @${action.requires.versions.join(" / ")}`
        : "需匹配的协议";
    case "read":
      return "缺少旧记录的读取支持";
    case "write":
      return "旧记录不可写";
    case "pending":
      return "未结工作不能续行";
    default:
      return "服务或当前版本不可用";
  }
}

export function ModChecks({
  checks,
  menuTarget,
}: {
  checks: ConversationChecks;
  menuTarget: HTMLElement;
}) {
  const state = useSyncExternalStore(checks.subscribe, checks.getSnapshot);
  const [open, setOpen] = useState(false);
  const [title, help] = summary(state);
  const { report, phase } = state;
  return (
    <>
      {/* The menu closes before opening; keep Dialog outside its hidden details subtree. */}
      {createPortal(
        <button
          type="button"
          className="plugin-menu-entry mod-check-entry"
          onClick={(e) => {
            const menu = e.currentTarget.closest("details");
            menu?.removeAttribute("open");
            menu?.querySelector("summary")?.focus({ preventScroll: true });
            setOpen(true);
          }}
        >
          <UiIcon name="link" />
          <span>
            模组校对<small>{title}</small>
          </span>
        </button>,
        menuTarget,
      )}
      <Dialog
        className="gui-modal"
        isOpen={open}
        onOpenChange={setOpen}
        aria-label="本对话模组校对"
        width="min(520px, calc(100vw - 24px))"
        maxHeight="min(680px, calc(100dvh - 24px))"
      >
        <div className="plugin-entry-picker mod-checks">
          <header className="pane-heading">
            <h2>本对话模组校对</h2>
            <button
              type="button"
              className="icon-button"
              aria-label="关闭校对"
              onClick={() => setOpen(false)}
            >
              <UiIcon name="close" />
            </button>
          </header>
          <div className="plugin-entry-results" tabIndex={0} role="region" aria-label="校对结果">
            <div className="mod-check-impact" role="status">
              <strong>{title}</strong>
              <p>{help}</p>
            </div>
            {!report && phase !== "forbidden" && state.published.length > 0 && (
              <p>本机已加载 {state.published.length} 个对话界面，具体操作仍待校对。</p>
            )}
            {report && (
              <>
                {!!report.actions.length && (
                  <>
                    <h3>当前操作</h3>
                    {report.actions.map((row) => (
                      <p key={row.extension + ":" + row.action}>
                        <bdi>
                          {row.extension} · {row.action} @{row.version}
                        </bdi>{" "}
                        · {reason(row)}
                      </p>
                    ))}
                  </>
                )}
                <h3>原 Session</h3>
                <p>{report.session.writer === "owned" ? "当前主机持有写入权" : "写入归属未确认"}</p>
                {report.session.requirements.length ? (
                  report.session.requirements.map((r) => (
                    <p key={JSON.stringify([r.extension, r.key, r.version])}>
                      <bdi>
                        {r.extension} · {r.key} @{r.version}
                      </bdi>{" "}
                      · {r.read ? "可读" : "不可读"} · {r.write ? "可写" : "不可写"} ·{" "}
                      {r.pending ? (r.resume ? "可续行" : "不能续行") : "没有未结工作"}
                    </p>
                  ))
                ) : (
                  <p>还没有记录模组存储要求。</p>
                )}
                <h3>本对话界面</h3>
                <p>
                  {state.published.length
                    ? `已加载：${state.published.join("、")}`
                    : "未确认加载界面。"}
                </p>
                {state.invalidOffers.length > 0 && (
                  <p>协议声明无效：{state.invalidOffers.join("、")}。请更新对应界面。</p>
                )}
                <details>
                  <summary>校对依据</summary>
                  <p>
                    Session <bdi>{report.target.sessionId}</bdi>
                  </p>
                  <p>
                    Conversation <bdi>{report.target.conversationId}</bdi>
                  </p>
                  <p>
                    修订 <bdi>{report.revision}</bdi>
                  </p>
                </details>
              </>
            )}
          </div>
          {phase !== "legacy" && (
            <div className="mod-check-actions">
              <Button
                label="重新校对"
                isDisabled={phase === "checking"}
                onClick={() => void checks.refresh()}
              />
            </div>
          )}
        </div>
      </Dialog>
    </>
  );
}
