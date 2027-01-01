import { createPortal } from "react-dom";
import { useEffect, useState } from "react";
import type { AgentRef } from "@pakka/client/pocket";
import type {
  GenerationRetryScope as Scope,
  GenerationRetrySettings as Settings,
  GenerationRetryPolicy as Policy,
} from "@pakka/protocol/webui";
import { Button } from "@astryxdesign/core/Button";
import { Dialog } from "@astryxdesign/core/Dialog";
import { Layout, LayoutContent, LayoutHeader, LayoutFooter } from "@astryxdesign/core/Layout";
import { Selector } from "@astryxdesign/core/Selector";
import { TextInput } from "@astryxdesign/core/TextInput";
import { requestSignal } from "../../../integrations/pakka/connection.js";
import { sameScope, supported, useRetryWrite, type RetryHost } from "./service.js";
import "./retry.css";

const modes = [
  { value: "off", label: "关闭" },
  { value: "exponential", label: "指数退避" },
  { value: "fixed", label: "固定间隔" },
];
const source = { default: "主机默认", personal: "个人默认", conversation: "本对话设置" };
function describe(p: Policy) {
  if (p.mode === "off") return "关闭自动重试";
  if (p.mode === "fixed")
    return p.fixedAttempts
      ? `每 ${p.fixedSeconds} 秒，最多 ${p.fixedAttempts} 次`
      : "固定间隔 · 0 次（已关闭）";
  return p.exponentialAttempts
    ? `指数退避，最多 ${p.exponentialAttempts} 次`
    : "指数退避 · 0 次（已关闭）";
}
function draftOf(p: Policy) {
  return {
    mode: p.mode,
    exponentialAttempts: String(p.exponentialAttempts),
    fixedSeconds: String(p.fixedSeconds),
    fixedAttempts: String(p.fixedAttempts),
  };
}
function parse(settings: Settings, d: ReturnType<typeof draftOf>): Policy | null {
  const n = (s: string, min: number, max: number) =>
    /^\d+$/.test(s) && Number(s) >= min && Number(s) <= max;
  if (
    !n(d.fixedSeconds, 1, settings.maxFixedSeconds) ||
    !n(d.fixedAttempts, 0, settings.maxAttempts) ||
    !n(d.exponentialAttempts, 0, settings.maxAttempts)
  )
    return null;
  return {
    mode: d.mode,
    fixedSeconds: Number(d.fixedSeconds),
    fixedAttempts: Number(d.fixedAttempts),
    exponentialAttempts: Number(d.exponentialAttempts),
  };
}
function schedule(p: Policy) {
  const count =
    p.mode === "fixed" ? p.fixedAttempts : p.mode === "exponential" ? p.exponentialAttempts : 0;
  if (!count) return "不自动重试。符合条件时仍可手动重试。";
  const waits = Array.from({ length: count }, (_, i) =>
    p.mode === "fixed" ? p.fixedSeconds : Math.min(2 ** (i + 1), 60),
  );
  const cadence =
    p.mode === "fixed"
      ? ""
      : waits.slice(0, 6).join("、") + " 秒" + (count > 6 ? "，之后每次 60 秒" : "") + "。";
  return (
    cadence +
    `含首次最多 ${count + 1} 次请求，计划等待 ${waits.reduce((a, b) => a + b, 0)} 秒。限流时可能更久。`
  );
}
type Props = RetryHost & { target: AgentRef; disabled?: boolean };
function PolicyPane({
  scope,
  footer,
  disabled,
  ...host
}: RetryHost & { scope: Scope; footer: HTMLElement | null; disabled?: boolean }) {
  const { ui, connection } = host;
  const personal = scope.kind === "personal";
  const { pending, busy, status, request } = useRetryWrite(host, scope);
  const [draft, setDraft] = useState<ReturnType<typeof draftOf>>();
  const [page, setPage] = useState<Settings>();
  const [problem, setProblem] = useState(false);
  const [version, refresh] = useState(0);
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState("");
  useEffect(() => {
    const c = new AbortController();
    const signal = AbortSignal.any([
      requestSignal(ui.signal, connection),
      c.signal,
      AbortSignal.timeout(9000),
    ]);
    setLoading(true);
    setProblem(false);
    void connection.services
      .request({ op: "generation-retry.settings", scope }, { signal })
      .then((s) => {
        signal.throwIfAborted();
        if (!sameScope(scope, s.scope)) throw Error("Unrelated retry settings");
        setPage(s);
      })
      .catch(() => {
        if (!c.signal.aborted) setProblem(true);
      })
      .finally(() => {
        if (!c.signal.aborted) setLoading(false);
      });
    return () => c.abort();
  }, [ui, connection, scope, version]);
  const data = draft ?? (page && draftOf(page.policy));
  const next = page && data && parse(page, data);
  const blocked = !!disabled || loading || problem || busy || !!pending || !page?.writable;
  async function submit(lookup: boolean) {
    if (!lookup && (!next || !page || blocked)) return;
    setNotice("");
    const outcome = await request(
      lookup
        ? undefined
        : {
            kind: "policy",
            scope,
            revision: page!.revision,
            policy: next!,
            requestId: crypto.randomUUID(),
          },
    );
    if (outcome) {
      if (outcome === "accepted") {
        setNotice("设置已保存。");
        setDraft(undefined);
      } else setNotice("这次未保存，已保留编辑。请核对最新设置。");
      refresh((x) => x + 1);
    }
  }
  return (
    <div className="flow retry-settings">
      <p className="muted">
        {personal
          ? "这台主机上的个人默认值。仅新建对话时采用。"
          : "只调整后续生成，已排定的重试不变。"}
      </p>
      {problem && (
        <div role="status">
          无法核对有效设置。
          <Button label="重新读取" variant="ghost" onClick={() => refresh((x) => x + 1)} />
        </div>
      )}
      {notice && <div role="status">{notice}</div>}
      {loading && !page && <p role="status">读取设置…</p>}
      {page && data && (
        <>
          <p>
            <strong>
              {problem ? "上次读到" : "当前生效"}：{describe(page.policy)}
            </strong>{" "}
            <span className="muted retry-source">· {source[page.source]}</span>
          </p>
          <Selector
            label="自动重试"
            value={data.mode}
            options={modes}
            onChange={(mode) => {
              const d = { ...data, mode: mode as Policy["mode"] };
              if (data.mode === "fixed" && !next)
                Object.assign(d, {
                  fixedSeconds: String(page.policy.fixedSeconds),
                  fixedAttempts: String(page.policy.fixedAttempts),
                });
              if (data.mode === "exponential" && !next)
                d.exponentialAttempts = String(page.policy.exponentialAttempts);
              setNotice("");
              setDraft(d);
            }}
            isDisabled={blocked}
            presentation="adaptive"
            controlClassName="touch-control"
          />
          <div className="retry-options">
            {data.mode === "fixed" && (
              <TextInput
                label="间隔（秒）"
                inputMode="numeric"
                autoComplete="off"
                value={data.fixedSeconds}
                isDisabled={blocked}
                onChange={(v) => {
                  setDraft({ ...data, fixedSeconds: v });
                  setNotice("");
                }}
                controlClassName="touch-control"
              />
            )}
            {data.mode !== "off" && (
              <TextInput
                label="重试次数"
                inputMode="numeric"
                autoComplete="off"
                value={data.mode === "fixed" ? data.fixedAttempts : data.exponentialAttempts}
                onChange={(v) => {
                  setDraft({
                    ...data,
                    [data.mode === "fixed" ? "fixedAttempts" : "exponentialAttempts"]: v,
                  });
                  setNotice("");
                }}
                isDisabled={blocked}
                controlClassName="touch-control"
              />
            )}
          </div>
          <div className="retry-options">
            {page.maxAttempts >= 20 && page.maxFixedSeconds >= 5 && (
              <Button
                variant="ghost"
                label="5 秒 × 20 次"
                isDisabled={blocked}
                onClick={() => {
                  setDraft({
                    ...data,
                    mode: "fixed",
                    fixedSeconds: "5",
                    fixedAttempts: "20",
                    exponentialAttempts: next
                      ? data.exponentialAttempts
                      : String(page.policy.exponentialAttempts),
                  });
                  setNotice("");
                }}
              />
            )}
            <small className="muted">
              主机上限 {page.maxAttempts} 次 · 固定间隔 1–{page.maxFixedSeconds} 秒
            </small>
          </div>
          {next ? (
            <p>{schedule(next)}</p>
          ) : (
            <p className="error-text" role="alert">
              请填写整数。次数 0–{page.maxAttempts}，固定间隔 1–{page.maxFixedSeconds} 秒。
            </p>
          )}
          {!page.writable && <p>此范围当前只读。</p>}
        </>
      )}
      {status === "blocked" && <div role="status">无法保留原请求，未提交。</div>}
      {pending && !busy && (
        <div role="status">
          {pending === "unreadable"
            ? "原请求不可读，无法再次保存。"
            : "上次保存尚未确认，先核对原请求。"}
        </div>
      )}
      {footer &&
        createPortal(
          <div className="retry-buttons">
            {pending && !busy && pending !== "unreadable" ? (
              <Button label="核对保存结果" onClick={() => void submit(true)} />
            ) : (
              <Button
                label={busy ? "正在核对…" : "保存设置"}
                isDisabled={blocked || !next || !draft}
                onClick={(e) => {
                  if (e.isTrusted) void submit(false);
                }}
              />
            )}
            {draft && !pending && (
              <Button
                label="撤销"
                variant="ghost"
                isDisabled={busy}
                onClick={() => {
                  setDraft(undefined);
                  setNotice("");
                }}
              />
            )}
          </div>,
          footer,
        )}
    </div>
  );
}
function Editor({ target, close, ...host }: Props & { close(): void }) {
  const [scopes] = useState<Scope[]>([{ kind: "conversation", target }, { kind: "personal" }]);
  const [index, setIndex] = useState(0);
  const [footer, setFooter] = useState<HTMLDivElement | null>(null);
  const [visited, setVisited] = useState(false);
  return (
    <Layout
      header={
        <LayoutHeader>
          <h1>生成重试</h1>
        </LayoutHeader>
      }
      content={
        <LayoutContent label="生成重试设置">
          <div className="retry-tabs">
            {["本对话", "新对话默认"].map((label, i) => (
              <Button
                key={label}
                variant={i === index ? "primary" : "ghost"}
                label={label}
                onClick={() => {
                  setIndex(i);
                  setVisited(true);
                }}
              />
            ))}
          </div>
          {scopes.map(
            (scope, i) =>
              (i === 0 || visited) && (
                <div key={i} hidden={i !== index}>
                  <PolicyPane scope={scope} footer={i === index ? footer : null} {...host} />
                </div>
              ),
          )}
        </LayoutContent>
      }
      footer={
        <LayoutFooter>
          <div className="retry-buttons">
            <div ref={setFooter} />
            <Button label="关闭" variant="ghost" onClick={close} />
          </div>
        </LayoutFooter>
      }
    />
  );
}
export function RetrySettings({
  open,
  setOpen,
  ...props
}: Props & { open: boolean; setOpen(value: boolean): void }) {
  if (!supported(props.connection)) return null;
  return (
    <Dialog
      className="gui-modal"
      isOpen={open}
      onOpenChange={setOpen}
      aria-label="生成重试"
      width="min(520px, calc(100vw - 24px))"
      maxHeight="calc(100dvh - 24px)"
    >
      {open && (
        <Editor
          key={JSON.stringify([props.connection.identity, props.target])}
          {...props}
          close={() => setOpen(false)}
        />
      )}
    </Dialog>
  );
}
