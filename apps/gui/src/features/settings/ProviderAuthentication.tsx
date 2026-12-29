import { useLayoutEffect, useEffect, useRef, useState, type Ref } from "react";
import { Selector } from "@astryxdesign/core/Selector";
import type { ProviderFlow, ProviderAccount } from "@pakka/protocol/webui";
import type { PakkaConnection } from "../../integrations/pakka/connection.js";
import { accountLabel, accountRequest, connectionHost } from "./providerAccounts.js";
import {
  ProviderLoginLink,
  callbackProblem,
  currentChallenge,
  openAICallback,
} from "./ProviderLoginLink.js";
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
function loginResult(flow: ProviderFlow, cancelRequested: boolean) {
  if (flow.phase === "complete") return "登录完成。";
  if (flow.phase === "cancelled") return "已取消。";
  // Cancellation can race with a credential write. Only the host confirms the outcome.
  if (cancelRequested && flow.type === "oauth")
    return "已停止等待登录。若刚在浏览器完成了授权，请先核对上方的账户状态。";
  return "登录结果未确认。请点「重新加载主机配置」核对账户状态，仍未连接时再重试。";
}

type Submission = { promptId: string; challenge: number };
function awaitingAnswer(flow: ProviderFlow, submitted?: Submission) {
  if (!submitted) return false;
  // Some hosts clear the prompt before reporting completion, leaving the old
  // browser notice in their event log. Only a new step can make it actionable.
  return flow.prompt
    ? flow.prompt.id === submitted.promptId
    : currentChallenge(flow) <= submitted.challenge;
}

export function ProviderAuthentication({
  c,
  p,
  current,
  locked,
  changed,
  refresh,
}: {
  c: PakkaConnection;
  p: ProviderAccount;
  current: boolean;
  locked: boolean;
  changed: () => void;
  refresh: () => Promise<void>;
}) {
  const [flow, setFlow] = useState<ProviderFlow | null>(null),
    [confirm, setConfirm] = useState<"api_key" | "oauth" | "remove" | null>(null),
    [msg, setMsg] = useState(""),
    [busy, setBusy] = useState(false),
    [retry, setRetry] = useState(0),
    [uncertain, setUncertain] = useState(false),
    [submitted, setSubmitted] = useState<Submission>(),
    [callbackError, setCallbackError] = useState(""),
    [revoked, setRevoked] = useState(c.signal.aborted);
  const blocked = locked || !current || revoked;
  const interrupted = useRef(0),
    gate = useRef(blocked),
    life = useRef<AbortController | null>(null),
    reading = useRef<AbortController | null>(null),
    flowId = useRef(""),
    auto = useRef(""),
    cancelRequested = useRef(""),
    lock = useRef(false),
    input = useRef<HTMLInputElement | null>(null),
    account = useRef<HTMLElement | null>(null),
    recovery = useRef<HTMLDetailsElement | null>(null),
    finish = useRef({ changed, refresh });
  finish.current = { changed, refresh };
  useLayoutEffect(() => {
    gate.current = blocked;
    if (blocked) {
      interrupted.current++;
      auto.current = "";
      setConfirm(null);
    }
  }, [blocked]);
  useLayoutEffect(() => {
    const ctl = new AbortController();
    life.current = ctl;
    lock.current = false;
    setConfirm(null);
    setFlow(null);
    setBusy(false);
    setMsg("");
    setRevoked(c.signal.aborted);
    const revoke = () => {
      ctl.abort();
      auto.current = "";
      reading.current?.abort();
      setRevoked(true);
    };
    c.signal.addEventListener("abort", revoke, { once: true });
    return () => {
      c.signal.removeEventListener("abort", revoke);
      ctl.abort();
      reading.current?.abort();
      auto.current = "";
      const id = flowId.current;
      flowId.current = "";
      if (id && cancelRequested.current !== id && !c.signal.aborted)
        void accountRequest(c, { op: "auth.cancel", id }).catch(() => {});
    };
  }, [c, p.id]);
  useLayoutEffect(() => {
    if (!flow && msg) account.current?.scrollIntoView({ block: "start" });
  }, [msg, !!flow]);
  useLayoutEffect(() => {
    if (callbackError) recovery.current?.scrollIntoView({ block: "nearest" });
  }, [callbackError]);

  // The host may confirm the result in the cancel response itself. Do not discard it
  // in favour of a later poll, which may already find the flow gone.
  function acceptTerminal(f: ProviderFlow) {
    if (!["complete", "cancelled", "unconfirmed"].includes(f.phase)) return false;
    flowId.current = auto.current = "";
    setFlow(null);
    setMsg(loginResult(f, cancelRequested.current === f.id));
    finish.current.changed();
    if (f.phase === "complete") void finish.current.refresh().catch(() => {});
    return true;
  }
  // Reconcile an uncertain write by reading only the original login.
  useEffect(() => {
    if (!flow || busy || revoked || !flowId.current) return;
    const { id, type } = flow;
    const ctl = new AbortController();
    reading.current = ctl;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const r = await accountRequest(c, { op: "auth.state", id }, ctl.signal);
        if (ctl.signal.aborted || c.signal.aborted || id !== flowId.current) return;
        if (
          r.kind !== "auth" ||
          r.flow.type !== type ||
          r.flow.provider !== p.id ||
          !Array.isArray(r.flow.events)
        )
          throw Error();
        const f = r.flow;
        const stopping = cancelRequested.current === id;
        if (acceptTerminal(f)) return;
        if (!["prepared", "running", "waiting"].includes(f.phase)) throw Error();
        setUncertain(false);
        setFlow(f);
        setMsg(
          stopping
            ? "已请求取消，主机尚未确认结果。"
            : awaitingAnswer(f, submitted)
              ? "已提交一次，等待主机确认。"
              : "",
        );
        timer = setTimeout(() => void poll(), 650);
      } catch {
        if (!ctl.signal.aborted && !c.signal.aborted) {
          auto.current = "";
          setUncertain(true);
          setMsg("未能核对这次登录。可重查原登录进度，不会再次提交。");
        }
      }
    }
    void poll();
    return () => {
      ctl.abort();
      clearTimeout(timer);
    };
  }, [c, p.id, flow?.id, retry, busy, submitted, revoked]);

  async function act(fn: (signal: AbortSignal) => Promise<void>) {
    if (lock.current || !life.current || life.current.signal.aborted || c.signal.aborted) return;
    const signal = life.current.signal;
    reading.current?.abort();
    lock.current = true;
    setBusy(true);
    setMsg("");
    try {
      await fn(signal);
    } catch {
      if (!signal.aborted) {
        auto.current = "";
        setUncertain(true);
        setMsg("操作结果未确认，请重新读取状态后核对。");
        finish.current.changed();
      }
    } finally {
      if (!signal.aborted) {
        lock.current = false;
        setBusy(false);
      }
    }
  }

  async function start(type: "api_key" | "oauth", signal: AbortSignal) {
    setConfirm(null);
    const generation = interrupted.current;
    // Keep preparation bound to the connection. If the view closes, use the
    // returned id only to retire that preparation, never to start the flow.
    const r = await accountRequest(c, { op: "auth.prepare", provider: p.id, type });
    if (
      r.kind !== "auth" ||
      typeof r.flow.id !== "string" ||
      !r.flow.id ||
      r.flow.phase !== "prepared"
    )
      throw Error();
    const id = r.flow.id;
    if (c.signal.aborted) return;
    if (signal.aborted || gate.current || generation !== interrupted.current) {
      await accountRequest(c, { op: "auth.cancel", id });
      return;
    }
    flowId.current = id;
    cancelRequested.current = auto.current = "";
    setCallbackError("");
    setSubmitted(undefined);
    setUncertain(false);
    // Never open from an unconfirmed start response or before the first identity-checked state.
    setFlow({ ...r.flow, phase: "prepared", prompt: undefined, events: [] });
    const started = await accountRequest(c, { op: "auth.start", id }, signal);
    if (signal.aborted || c.signal.aborted) return;
    if (started.kind !== "auth" || started.flow.provider !== p.id || started.flow.type !== type)
      throw Error();
    if (acceptTerminal(started.flow)) return;
    if (type === "oauth" && p.builtin && !gate.current && generation === interrupted.current)
      auto.current = id;
  }
  function promptLabel(type: "api_key" | "oauth", name: string) {
    if (type === "api_key") return "用 API Key 登录账户";
    if (p.id === "openai") return "使用 ChatGPT 登录";
    if (p.id === "openai-codex") return "使用 ChatGPT Plus / Pro 登录";
    return name;
  }
  const challenge = flow ? currentChallenge(flow) : -1;
  const notice = flow?.events[challenge];
  const destination = notice?.type === "auth_url" ? notice.url : undefined;
  useLayoutEffect(() => setCallbackError(""), [flow?.prompt?.id, challenge, destination]);
  if (revoked || (!current && !flow && !busy && !msg)) return null;
  const stopping = !!flow && cancelRequested.current === flow.id;
  const interactive =
    flow &&
    !stopping &&
    !uncertain &&
    !blocked &&
    (flow.phase === "running" || flow.phase === "waiting");
  const prompt = interactive ? flow?.prompt : undefined;
  const codex = p.id === "openai-codex";
  const callback =
    flow?.type === "oauth" && prompt?.type === "manual_code" ? openAICallback(p.id) : undefined;
  const answered = !!flow && awaitingAnswer(flow, submitted);
  const submit = flow && prompt && !answered && (
    <button
      type="button"
      disabled={busy || blocked}
      onClick={() => {
        if (!input.current || gate.current || stopping) return;
        const value = input.current.value;
        const problem =
          callback &&
          (prompt.type !== "manual_code" || callback !== prompt.placeholder
            ? "回调目标不匹配，请核对这次登录。"
            : callbackProblem(value, callback, flow));
        if (problem) {
          setCallbackError(problem);
          input.current.focus();
          return;
        }
        setCallbackError("");
        input.current.value = "";
        void act(async (signal) => {
          setSubmitted({ promptId: prompt.id, challenge });
          // Choosing the method can precede the first browser notice.
          if (prompt.type !== "select" || challenge >= 0) auto.current = "";
          await accountRequest(
            c,
            { op: "auth.answer", id: flow.id, promptId: prompt.id, value },
            signal,
          );
        });
      }}
    >
      {callback ? (codex ? "提交授权信息" : "提交回调地址") : "提交到这次登录"}
    </button>
  );
  const field =
    prompt &&
    !answered &&
    (prompt.type === "select" ? (
      <PromptChoice
        key={prompt.id}
        label={prompt.message}
        options={prompt.options}
        inputRef={input}
      />
    ) : (
      <label className="field" key={prompt.id}>
        {callback ? (codex ? "完整回调地址或授权码" : "完整回调地址") : prompt.message}
        <input
          autoComplete="off"
          spellCheck={false}
          type={flow?.type === "api_key" || prompt.type !== "text" ? "password" : "text"}
          ref={input}
          placeholder={prompt.placeholder}
          aria-invalid={callbackError ? true : undefined}
          onChange={() => setCallbackError("")}
        />
      </label>
    ));
  return (
    <section ref={account} className="provider-account flow compact" aria-label="账户与连接">
      <div className="directory-heading">
        <h3>账户登录</h3>
        <span>{current ? `凭据来源：${accountLabel(p)}` : "账户状态待核对"}</span>
      </div>
      {!flow && msg && <small role="status">{msg}</small>}
      <small>
        <bdi>{connectionHost(c)}</bdi> / <bdi>{p.id}</bdi> · 账户凭据单独保存在主机的 auth.json，
        优先于连接配置密钥。登录和移除账户凭据独立提交，不会修改连接配置。
      </small>
      {locked && <small role="status">请先核对连接配置，再更改账户登录。</small>}
      {p.id === "openai" ? (
        <small>
          {current && p.stored === "oauth" && p.source === "stored"
            ? "ChatGPT 登录可能无法列出在线模型。查找新模型可先刷新 Pi 目录。"
            : "用于 OpenAI API。"}
          切换登录方式会替换账户凭据。
        </small>
      ) : p.id === "openai-codex" ? (
        <small>使用 ChatGPT Plus / Pro 订阅，凭据与 OpenAI API 独立。</small>
      ) : null}
      {current && !flow && !confirm && (
        <div className="actions">
          {p.methods.map((m) => (
            <button
              type="button"
              disabled={busy || blocked}
              key={m.type}
              onClick={() => (p.stored ? setConfirm(m.type) : void act((s) => start(m.type, s)))}
            >
              {promptLabel(m.type, m.name)}
            </button>
          ))}
          {p.stored && (
            <button type="button" disabled={busy || blocked} onClick={() => setConfirm("remove")}>
              移除账户凭据
            </button>
          )}
        </div>
      )}
      {current && confirm && (
        <div className="flow compact">
          <p>
            {confirm === "remove"
              ? "移除这份账户凭据？其他共用 Pi 配置的应用也会受到影响；环境或连接配置凭据仍可能生效。"
              : "继续登录会替换此提供商的账户凭据，影响共用 Pi 配置的应用。"}
          </p>
          <div className="actions">
            <button type="button" disabled={busy} onClick={() => setConfirm(null)}>
              取消
            </button>
            <button
              type="button"
              disabled={busy || blocked}
              onClick={() =>
                void act(async (s) => {
                  if (confirm !== "remove") return start(confirm, s);
                  setConfirm(null);
                  await accountRequest(c, { op: "auth.logout", provider: p.id }, s);
                  if (!s.aborted) {
                    setMsg("已移除账户凭据。");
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
          <strong>
            {flow.phase === "prepared"
              ? "正在核对登录…"
              : stopping
                ? "正在核对取消结果"
                : `等待 ${p.name} 登录`}
          </strong>
          {interactive &&
            !answered &&
            flow.events.map((event, i) => {
              if (
                i < challenge &&
                (event.type === "auth_url" || event.type === "device_code" || event.type === "info")
              )
                return null;
              if (event.type === "auth_url" || event.type === "device_code") {
                const auth = event.type === "auth_url";
                const url = auth ? event.url : event.verificationUri;
                return (
                  <div key={i}>
                    {auth ? (
                      callback ? (
                        <small>请在浏览器完成授权，回到这里查看结果。</small>
                      ) : (
                        event.instructions && <p>{event.instructions}</p>
                      )
                    ) : (
                      <p>
                        设备代码：<code>{event.userCode}</code>
                      </p>
                    )}
                    <ProviderLoginLink
                      key={url}
                      kind={event.type}
                      c={c}
                      flow={flow}
                      eventIndex={i}
                      auto={auto}
                      url={url}
                      label={auth ? "打开登录页面" : "打开设备验证页面"}
                    />
                  </div>
                );
              }
              return (
                <div key={i}>
                  {event.message}
                  {event.type === "info" &&
                    event.links?.map((link, j) => (
                      <ProviderLoginLink
                        key={link.url}
                        c={c}
                        kind="info"
                        flow={flow}
                        eventIndex={i}
                        linkIndex={j}
                        url={link.url}
                        label={link.label ?? "打开链接"}
                      />
                    ))}
                </div>
              );
            })}
          {callback && !answered ? (
            <details
              className="provider-callback"
              ref={recovery}
              key={JSON.stringify([prompt?.id, challenge, destination])}
              onToggle={(e) => {
                if (e.currentTarget.open) e.currentTarget.scrollIntoView({ block: "nearest" });
              }}
            >
              <summary>已授权，但这里还在等待？</summary>
              <div className="callback-form">
                <small>
                  仅在浏览器授权后，粘贴最后跳转的完整地址（含问号后的内容）。授权信息只用于这次登录，请勿分享。
                </small>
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
            {blocked &&
              !uncertain &&
              !stopping &&
              flow.type === "api_key" &&
              flow.prompt &&
              !answered && (
                <button type="button" disabled>
                  提交到这次登录
                </button>
              )}
            {!stopping && (
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  void act(async (signal) => {
                    auto.current = "";
                    cancelRequested.current = flow.id;
                    const r = await accountRequest(c, { op: "auth.cancel", id: flow.id }, signal);
                    if (signal.aborted) return;
                    if (r.kind !== "auth" || r.flow.provider !== p.id || r.flow.type !== flow.type)
                      throw Error();
                    acceptTerminal(r.flow);
                  })
                }
              >
                取消登录
              </button>
            )}
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                reading.current?.abort();
                setRetry((n) => n + 1);
              }}
            >
              核对这次登录
            </button>
          </div>
        </div>
      )}
      {flow && msg && <small role="status">{msg}</small>}
    </section>
  );
}
