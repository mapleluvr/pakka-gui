import { useEffect, useRef, useState, type Ref } from "react";
import { Selector } from "@astryxdesign/core/Selector";
import type { ProviderFlow, ProviderAccount } from "@pakka/protocol/webui";
import type { PakkaConnection } from "../../integrations/pakka/connection.js";
import { useFocusReturn } from "../../ui/useFocusReturn.js";
import { accountLabel, accountRequest } from "./providerAccounts.js";
function PromptChoice({
  label,
  options,
  inputRef,
}: {
  label: string;
  options: readonly { id: string; label: string }[];
  inputRef: Ref<HTMLInputElement>;
}) {
  const [value, setValue] = useState(options[0]?.id ?? "");
  return (
    <>
      <Selector
        label={label}
        value={value}
        onChange={setValue}
        options={options.map((o) => ({ value: o.id, label: o.label }))}
        presentation="adaptive"
        controlClassName="touch-control"
      />
      <input type="hidden" ref={inputRef} value={value} readOnly />
    </>
  );
}
function LoginLink({ url, label }: { url: string; label: string }) {
  try {
    const dest = new URL(url);
    if (dest.protocol !== "https:" || dest.username || dest.password)
      return <small>请在宿主确认登录地址。</small>;
    return (
      <a
        target="_blank"
        rel="noopener noreferrer"
        referrerPolicy="no-referrer"
        href={dest.href}
      >
        {label}{" "}
        <svg
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          aria-hidden="true"
        >
          <path d="M6 18 18 6M7 6h11v11" />
        </svg>
      </a>
    );
  } catch {
    return null;
  }
}
export function ProviderAuthentication({
  c,
  p,
  changed,
  refresh,
}: {
  c: PakkaConnection;
  p: ProviderAccount;
  changed: () => void;
  refresh: () => Promise<void>;
}) {
  const [flow, setFlow] = useState<ProviderFlow | null>(null),
    [confirm, setConfirm] = useState<"api_key" | "oauth" | "remove" | null>(
      null,
    ),
    [msg, setMsg] = useState(""),
    [busy, setBusy] = useState(false),
    [retry, setRetry] = useState(0);
  const life = useRef<AbortController | null>(null),
    flowId = useRef(""),
    lock = useRef(false),
    input = useRef<HTMLInputElement | null>(null),
    finish = useRef({ changed, refresh });
  const headingRef = useRef<HTMLHeadingElement>(null),
    actionsRef = useRef<HTMLDivElement>(null),
    confirmRef = useRef<HTMLDivElement>(null),
    confirmTriggerRef = useRef<"api_key" | "oauth" | "remove" | null>(null);
  finish.current = { changed, refresh };
  const resolveAuthFallback = () => {
    const key = confirmTriggerRef.current;
    return (
      (key
        ? actionsRef.current?.querySelector<HTMLElement>(
            `[data-auth-action="${key}"]`,
          )
        : null) ??
      actionsRef.current?.querySelector<HTMLElement>("button:not(:disabled)") ??
      headingRef.current
    );
  };
  useFocusReturn({
    open: Boolean(confirm),
    returnTo: () => (flow ? null : resolveAuthFallback()),
    fallback: headingRef,
  });
  useFocusReturn({
    open: Boolean(flow),
    fallback: resolveAuthFallback,
  });
  useEffect(() => {
    if (!confirm) return;
    const target =
      confirmRef.current?.querySelector<HTMLElement>("button:not(:disabled)") ??
      confirmRef.current;
    target?.focus({ preventScroll: true });
  }, [confirm]);
  useEffect(() => {
    const ctl = new AbortController();
    life.current = ctl;
    return () => {
      ctl.abort();
      const id = flowId.current;
      flowId.current = "";
      if (id && !c.signal.aborted)
        void accountRequest(c, { op: "auth.cancel", id }).catch(() => {});
    };
  }, [c, p.id]);
  useEffect(() => {
    if (!flow) return;
    const ctl = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const r = await accountRequest(
          c,
          { op: "auth.state", id: flow!.id },
          ctl.signal,
        );
        if (ctl.signal.aborted || r.kind !== "auth") return;
        const f = r.flow;
        setFlow(f);
        if (["complete", "unconfirmed", "cancelled"].includes(f.phase)) {
          flowId.current = "";
          setFlow(null);
          setMsg(
            f.phase === "complete"
              ? "登录完成。"
              : f.phase === "cancelled"
                ? "已取消。"
                : "登录结果未确认，请核对本机凭据。",
          );
          finish.current.changed();
          if (f.phase === "complete") await finish.current.refresh();
          return;
        }
        timer = setTimeout(() => void poll(), 650);
      } catch {
        if (!ctl.signal.aborted)
          setMsg("未能核对这次登录。可重查原登录进度，不会再次提交。");
      }
    }
    void poll();
    return () => {
      ctl.abort();
      clearTimeout(timer);
    };
  }, [c, flow?.id, retry]);
  async function act(fn: (signal: AbortSignal) => Promise<void>) {
    if (lock.current || !life.current) return;
    const signal = life.current.signal;
    lock.current = true;
    setBusy(true);
    setMsg("");
    try {
      await fn(signal);
    } catch {
      if (!signal.aborted) {
        setMsg("操作结果未确认，请重新读取状态后核对。");
        finish.current.changed();
      }
    } finally {
      lock.current = false;
      if (!signal.aborted) setBusy(false);
    }
  }
  async function start(type: "api_key" | "oauth", signal: AbortSignal) {
    setConfirm(null);
    const r = await accountRequest(
      c,
      { op: "auth.prepare", provider: p.id, type },
      signal,
    );
    if (signal.aborted || r.kind !== "auth") return;
    flowId.current = r.flow.id;
    setFlow(r.flow);
    await accountRequest(c, { op: "auth.start", id: r.flow.id }, signal);
  }
  function promptLabel(type: "api_key" | "oauth", name: string) {
    if (type === "api_key") return "使用 API Key";
    if (p.id === "openai") return "使用 ChatGPT 登录";
    if (p.id === "openai-codex") return "使用 ChatGPT Plus / Pro 登录";
    return name;
  }
  const prompt = flow?.prompt;
  return (
    <section className="provider-account flow compact" aria-label="账户与连接">
      <div className="directory-heading">
        <h3 ref={headingRef} tabIndex={-1}>
          账户与连接
        </h3>
        <span>{accountLabel(p)}</span>
      </div>
      {p.id === "openai" ? (
        <small>用于 OpenAI API。此 ID 的两种登录方式共用一份本机凭据。</small>
      ) : p.id === "openai-codex" ? (
        <small>使用 ChatGPT Plus / Pro 订阅，凭据与 OpenAI API 独立。</small>
      ) : null}
      {!flow && !confirm && (
        <div className="actions" ref={actionsRef}>
          {p.methods.map((m) => (
            <button
              type="button"
              data-auth-action={m.type}
              disabled={busy}
              key={m.type}
              onClick={() => {
                confirmTriggerRef.current = m.type;
                if (p.stored) setConfirm(m.type);
                else void act((s) => start(m.type, s));
              }}
            >
              {promptLabel(m.type, m.name)}
            </button>
          ))}
          {p.stored && (
            <button
              type="button"
              data-auth-action="remove"
              disabled={busy}
              onClick={() => {
                confirmTriggerRef.current = "remove";
                setConfirm("remove");
              }}
            >
              移除本机凭据
            </button>
          )}
        </div>
      )}
      {confirm && (
        <div className="flow compact" ref={confirmRef} tabIndex={-1}>
          <p>
            {confirm === "remove"
              ? "移除这份本机凭据？其他共用 Pi 配置的应用也会受到影响；环境或主机凭据仍可能生效。"
              : "继续登录会替换此提供商的本机凭据，影响共用 Pi 配置的应用。"}
          </p>
          <div className="actions">
            <button
              type="button"
              disabled={busy}
              onClick={() => setConfirm(null)}
            >
              取消
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void act(async (s) => {
                  if (confirm !== "remove") return start(confirm, s);
                  setConfirm(null);
                  await accountRequest(
                    c,
                    { op: "auth.logout", provider: p.id },
                    s,
                  );
                  if (!s.aborted) {
                    setMsg("已移除本机凭据。");
                    changed();
                    await refresh();
                  }
                })
              }
            >
              {confirm === "remove" ? "确认移除" : "继续登录"}
            </button>
          </div>
        </div>
      )}
      {flow && (
        <div className="flow compact">
          <strong>等待 {p.name} 登录</strong>
          {flow.events.map((e, i) => (
            <div key={i}>
              {e.type === "auth_url" ? (
                <>
                  <LoginLink url={e.url} label="打开登录页面" />
                  {e.instructions && <p>{e.instructions}</p>}
                </>
              ) : e.type === "device_code" ? (
                <>
                  <LoginLink url={e.verificationUri} label="打开设备验证页面" />
                  <p>
                    设备代码：<code>{e.userCode}</code>
                  </p>
                </>
              ) : (
                <>
                  {e.message}
                  {e.type === "info" &&
                    e.links?.map((k) => (
                      <LoginLink
                        key={k.url}
                        url={k.url}
                        label={k.label ?? "打开链接"}
                      />
                    ))}
                </>
              )}
            </div>
          ))}
          {prompt &&
            (prompt.type === "select" ? (
              <PromptChoice
                key={prompt.id}
                label={prompt.message}
                options={prompt.options}
                inputRef={input}
              />
            ) : (
              <label className="field" key={prompt.id}>
                {prompt.message}
                <input
                  autoComplete="off"
                  spellCheck={false}
                  type={
                    flow.type === "api_key" || prompt.type !== "text"
                      ? "password"
                      : "text"
                  }
                  ref={(v) => {
                    input.current = v;
                  }}
                  placeholder={prompt.placeholder}
                />
              </label>
            ))}
          <div className="actions">
            {prompt && (
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  void act(async (s) => {
                    if (!input.current) return;
                    const value = input.current.value;
                    input.current.value = "";
                    await accountRequest(
                      c,
                      {
                        op: "auth.answer",
                        id: flow.id,
                        promptId: prompt.id,
                        value,
                      },
                      s,
                    );
                    if (!s.aborted) setRetry((n) => n + 1);
                  })
                }
              >
                提交到这次登录
              </button>
            )}
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void act(async (s) => {
                  await accountRequest(
                    c,
                    { op: "auth.cancel", id: flow.id },
                    s,
                  );
                  if (!s.aborted) setRetry((n) => n + 1);
                })
              }
            >
              取消登录
            </button>
            {msg && (
              <button type="button" onClick={() => setRetry((n) => n + 1)}>
                核对这次登录
              </button>
            )}
          </div>
        </div>
      )}
      {msg && <small role="status">{msg}</small>}
    </section>
  );
}
