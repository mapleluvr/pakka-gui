import { useEffect, useLayoutEffect, useRef, useState, type Ref } from "react";
import { Selector } from "@astryxdesign/core/Selector";
import type { ProviderFlow, ProviderAccount } from "@pakka/protocol/webui";
import type { PakkaConnection } from "../../integrations/pakka/connection.js";
import { accountLabel, accountRequest } from "./providerAccounts.js";
import { openAICallback, ProviderLoginLink } from "./ProviderLoginLink.js";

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
function callbackProblem(value: string, expected: string, flow: ProviderFlow) {
  const codex = flow.provider === "openai-codex";
  const hint = codex
    ? "请粘贴这次授权的完整回调地址或授权码。"
    : "请粘贴这次授权后浏览器最后跳转的完整地址，包含问号后的内容。";
  // Codex also accepts a standalone code. The ChatGPT method needs the full URL.
  if (codex && value.trim() && !value.includes("://")) return;
  try {
    const actual = new URL(value);
    const target = new URL(expected);
    if (
      actual.origin !== target.origin ||
      actual.pathname !== target.pathname ||
      actual.username ||
      actual.password
    )
      return hint;
    const notice = flow.events.find((event) => event.type === "auth_url");
    const state = notice && new URL(notice.url).searchParams.get("state");
    const returnedState = actual.searchParams.get("state");
    if (state && returnedState && returnedState !== state)
      return "这个地址属于另一次登录。请从这里重新打开登录页面，完成授权后再复制地址。";
    if (
      !returnedState ||
      !actual.searchParams.get("code")?.trim() ||
      (!codex && !actual.searchParams.get("client_id")?.trim())
    )
      return hint;
  } catch {
    return hint;
  }
}

function loginResult(flow: ProviderFlow, cancelRequested: boolean) {
  if (flow.phase === "complete") return "登录完成。";
  if (flow.phase === "cancelled") return "已取消。";
  // Cancellation can race with a credential write. Only the host confirms the outcome.
  if (cancelRequested && flow.type === "oauth")
    return "已停止等待登录。若刚在浏览器完成了授权，请先核对上方的账户状态。";
  return "登录结果未确认。请点「重新读取配置」核对账户状态，仍未连接时再重试。";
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
    [confirm, setConfirm] = useState<"api_key" | "oauth" | "remove" | null>(null),
    [msg, setMsg] = useState(""),
    [callbackError, setCallbackError] = useState(""),
    [busy, setBusy] = useState(false),
    [retry, setRetry] = useState(0);
  const life = useRef<AbortController | null>(null),
    flowId = useRef(""),
    auto = useRef(""),
    cancelRequested = useRef(""),
    lock = useRef(false),
    input = useRef<HTMLInputElement | null>(null),
    finish = useRef({ changed, refresh });
  finish.current = { changed, refresh };
  const account = useRef<HTMLElement>(null);
  const revealResult = useRef(false);
  const recovery = useRef<HTMLDetailsElement>(null);
  useLayoutEffect(() => {
    if (flow || !revealResult.current) return;
    revealResult.current = false;
    account.current?.scrollIntoView({ block: "nearest" });
  }, [flow?.id]);
  useEffect(() => {
    if (callbackError) recovery.current?.scrollIntoView({ block: "nearest" });
  }, [callbackError]);
  useEffect(() => {
    const ctl = new AbortController();
    life.current = ctl;
    return () => {
      ctl.abort();
      const id = flowId.current;
      flowId.current = "";
      auto.current = "";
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
        const r = await accountRequest(c, { op: "auth.state", id: flow!.id }, ctl.signal);
        if (ctl.signal.aborted || r.kind !== "auth") return;
        const f = r.flow;
        if (f.provider !== p.id || f.type !== flow!.type) throw Error("登录对象已变化");
        if (["complete", "unconfirmed", "cancelled"].includes(f.phase)) {
          // Collapsing a long prompt can leave only the model list on screen.
          // Keep the account in view if the user is still looking at it.
          const bounds = account.current?.getBoundingClientRect();
          revealResult.current = !!bounds && bounds.bottom > 0 && bounds.top < innerHeight;
          flowId.current = "";
          auto.current = "";
          setFlow(null);
          setMsg(loginResult(f, cancelRequested.current === f.id));
          cancelRequested.current = "";
          finish.current.changed();
          if (f.phase === "complete") await finish.current.refresh();
          return;
        }
        setFlow(f);
        timer = setTimeout(() => void poll(), 650);
      } catch {
        if (!ctl.signal.aborted) setMsg("未能核对这次登录。可重查原登录进度，不会再次提交。");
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
    const r = await accountRequest(c, { op: "auth.prepare", provider: p.id, type }, signal);
    if (signal.aborted || r.kind !== "auth") return;
    flowId.current = r.flow.id;
    auto.current = type === "oauth" ? r.flow.id : "";
    setCallbackError("");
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
  const openAI = p.id === "openai" || p.id === "openai-codex";
  const codex = p.id === "openai-codex";
  const callback =
    flow?.type === "oauth" &&
    prompt?.type === "manual_code" &&
    prompt.placeholder === openAICallback(p.id)
      ? prompt.placeholder
      : undefined;
  const submit = flow && prompt && (
    <button
      type="button"
      disabled={busy}
      onClick={() =>
        void act(async (s) => {
          if (!input.current) return;
          const value = input.current.value;
          const problem = callback && callbackProblem(value, callback, flow);
          if (problem) {
            setCallbackError(problem);
            input.current.focus();
            return;
          }
          setCallbackError("");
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
      {callback ? (codex ? "提交授权信息" : "提交回调地址") : "提交到这次登录"}
    </button>
  );
  const field =
    prompt &&
    (prompt.type === "select" ? (
      <PromptChoice
        key={prompt.id}
        label={
          codex && prompt.message === "Select OpenAI Codex login method:"
            ? "选择 Codex 登录方式"
            : prompt.message
        }
        options={
          codex
            ? prompt.options.map((o) => ({
                ...o,
                label:
                  o.id === "browser"
                    ? "浏览器登录（默认）"
                    : o.id === "device_code"
                      ? "使用设备代码登录"
                      : o.label,
              }))
            : prompt.options
        }
        inputRef={input}
      />
    ) : (
      <label className="field" key={prompt.id}>
        {callback ? (codex ? "完整回调地址或授权码" : "浏览器最后跳转的完整地址") : prompt.message}
        <input
          autoComplete="off"
          spellCheck={false}
          type={flow?.type === "api_key" || prompt.type !== "text" ? "password" : "text"}
          ref={input}
          placeholder={prompt.placeholder}
          aria-invalid={!!callbackError || undefined}
          onChange={() => setCallbackError("")}
        />
      </label>
    ));
  return (
    <section ref={account} className="provider-account flow compact" aria-label="账户与连接">
      <div className="directory-heading">
        <h3>账户与连接</h3>
        <span>{accountLabel(p)}</span>
      </div>
      {p.id === "openai" ? (
        <small>
          {p.source === "stored" && p.stored === "oauth"
            ? "ChatGPT 登录可能无法列出在线模型。查找新模型请先刷新 Pi 目录。"
            : "用于 OpenAI API。"}
          切换登录方式会替换原凭据。
        </small>
      ) : p.id === "openai-codex" ? (
        <small>使用 ChatGPT Plus / Pro 订阅，凭据与 OpenAI API 独立。</small>
      ) : null}
      {!flow && !confirm && (
        <div className="actions">
          {p.methods.map((m) => (
            <button
              type="button"
              disabled={busy}
              key={m.type}
              onClick={() => (p.stored ? setConfirm(m.type) : void act((s) => start(m.type, s)))}
            >
              {promptLabel(m.type, m.name)}
            </button>
          ))}
          {p.stored && (
            <button type="button" disabled={busy} onClick={() => setConfirm("remove")}>
              移除本机凭据
            </button>
          )}
        </div>
      )}
      {confirm && (
        <div className="flow compact">
          <p>
            {confirm === "remove"
              ? "移除这份本机凭据？其他共用 Pi 配置的应用也会受到影响；环境或主机凭据仍可能生效。"
              : "继续登录会替换此提供商的本机凭据，影响共用 Pi 配置的应用。"}
          </p>
          <div className="actions">
            <button type="button" disabled={busy} onClick={() => setConfirm(null)}>
              取消
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void act(async (s) => {
                  if (confirm !== "remove") return start(confirm, s);
                  setConfirm(null);
                  await accountRequest(c, { op: "auth.logout", provider: p.id }, s);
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
          <strong>{flow.phase === "prepared" ? "正在准备登录…" : `等待 ${p.name} 登录`}</strong>
          {flow.events.map((e, i) => (
            <div key={i}>
              {e.type === "auth_url" ? (
                <>
                  {openAI &&
                  (e.instructions ===
                    "Complete sign-in in your browser. If the callback does not complete, paste the final redirect URL here." ||
                    e.instructions ===
                      "A browser window should open. Complete login to finish.") ? (
                    <p>请在浏览器中完成授权，成功后这里会自动更新。</p>
                  ) : (
                    e.instructions && <p>{e.instructions}</p>
                  )}
                  <ProviderLoginLink
                    key={e.url}
                    c={c}
                    flow={flow}
                    eventIndex={i}
                    auto={auto}
                    url={e.url}
                    label="打开登录页面"
                  />
                </>
              ) : e.type === "device_code" ? (
                <>
                  <p>
                    设备代码：<code>{e.userCode}</code>
                  </p>
                  <ProviderLoginLink
                    key={e.verificationUri}
                    c={c}
                    flow={flow}
                    eventIndex={i}
                    url={e.verificationUri}
                    label="打开设备验证页面"
                  />
                </>
              ) : (
                <>
                  {openAI && e.message === "Exchanging authorization code for tokens..."
                    ? "正在确认授权…"
                    : e.message}
                  {e.type === "info" &&
                    e.links?.map((k, j) => (
                      <ProviderLoginLink
                        key={k.url}
                        c={c}
                        flow={flow}
                        eventIndex={i}
                        linkIndex={j}
                        url={k.url}
                        label={k.label ?? "打开链接"}
                      />
                    ))}
                </>
              )}
            </div>
          ))}
          {callback ? (
            <details
              className="provider-callback"
              key={prompt?.id}
              ref={recovery}
              onToggle={(event) => {
                if (event.currentTarget.open)
                  event.currentTarget.scrollIntoView({ block: "nearest" });
              }}
            >
              <summary>已授权，但这里还在等待？</summary>
              <div className="callback-form">
                <small>仅在浏览器授权后使用。地址含一次性授权信息，请勿分享。</small>
                {field}
                {callbackError && <small role="alert">{callbackError}</small>}
                {submit}
              </div>
            </details>
          ) : (
            field
          )}
          <div className="actions">
            {!callback && submit}
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void act(async (s) => {
                  auto.current = "";
                  cancelRequested.current = flow.id;
                  await accountRequest(c, { op: "auth.cancel", id: flow.id }, s);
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
