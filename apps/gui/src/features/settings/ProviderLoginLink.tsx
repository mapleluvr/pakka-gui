import { useEffect, useRef, useState, type RefObject } from "react";
import { Button } from "@astryxdesign/core/Button";
import { detectHostRuntime } from "@pakka/gui-tauri-bridge";
import type { ProviderFlow } from "@pakka/protocol/webui";
import type { PakkaConnection } from "../../integrations/pakka/connection.js";

function destination(raw: string) {
  try {
    if (!/^https:\/\/[^/?#@]+(?:[/?#]|$)/iu.test(raw) || /[\s\\\p{Cc}]/u.test(raw)) return;
    const url = new URL(raw);
    if (!url.username && !url.password) return url;
  } catch {
    // A malformed provider notice cannot be opened or copied.
  }
}

export function openAICallback(provider: string) {
  if (provider === "openai") return "http://127.0.0.1:1455/auth/callback";
  if (provider === "openai-codex") return "http://localhost:1455/auth/callback";
}

function unique(url: URL, name: string) {
  const values = url.searchParams.getAll(name);
  return values.length === 1 && values[0]!.trim() ? values[0] : undefined;
}

function isOpenAIAuthorization(provider: string, url: URL) {
  const redirects = url.searchParams.getAll("redirect_uri");
  return (
    url.origin === "https://auth.openai.com" &&
    !!unique(url, "state") &&
    !url.hash &&
    redirects.length === 1 &&
    redirects[0] === openAICallback(provider) &&
    ((provider === "openai" && url.pathname === "/api/accounts/authorize") ||
      (provider === "openai-codex" && url.pathname === "/oauth/authorize"))
  );
}

/** A new browser/device challenge replaces the previous destination even when the log keeps both. */
export function currentChallenge(flow: ProviderFlow) {
  for (let i = flow.events.length - 1; i >= 0; i--) {
    const type = flow.events[i]?.type;
    if (type === "auth_url" || type === "device_code") return i;
  }
  return -1;
}

export function callbackProblem(value: string, expected: string, flow: ProviderFlow) {
  const codex = flow.provider === "openai-codex";
  const hint = codex
    ? "请粘贴这次授权的完整回调地址或授权码。"
    : "请粘贴这次授权后浏览器最后跳转的完整地址，包含问号后的内容。";
  const event = flow.events[currentChallenge(flow)];
  const sent = event?.type === "auth_url" && destination(event.url);
  if (!sent || !isOpenAIAuthorization(flow.provider, sent))
    return "无法核对本次授权页面。请核对这次登录。";
  // Only the Codex manual prompt explicitly permits a standalone code.
  if (codex && /^[a-zA-Z0-9_.~-]+$/u.test(value)) return;
  if (!value.startsWith(expected + "?") || /[\s\\#\p{Cc}]/u.test(value)) return hint;
  const result = new URL(value);
  if (result.searchParams.has("error") || !unique(result, "code") || !unique(result, "state"))
    return hint;
  if (unique(result, "state") !== unique(sent, "state"))
    return "这个地址属于另一次登录，请核对浏览器中的授权页面。";
  if (!codex && !unique(result, "client_id")) return hint;
  if (
    sent.searchParams.has("client_id") &&
    (!unique(sent, "client_id") ||
      ((!codex || result.searchParams.has("client_id")) &&
        unique(result, "client_id") !== unique(sent, "client_id")))
  )
    return hint;
}

type LinkProps = {
  c: PakkaConnection;
  flow: ProviderFlow;
  eventIndex: number;
  linkIndex?: number;
  kind: "auth_url" | "device_code" | "info";
  auto?: RefObject<string>;
  label: string;
  url: string;
};

export function ProviderLoginLink({
  c,
  flow,
  eventIndex,
  kind,
  linkIndex,
  auto,
  label,
  url,
}: LinkProps) {
  const dest = destination(url);
  const native = c.hostBridge?.openProviderLink;
  const oldHost = !native && detectHostRuntime() === "tauri";
  const [status, setStatus] = useState<"idle" | "opening" | "requested" | "failed" | "stale">(
    "idle",
  );
  const [copy, setCopy] = useState<"idle" | "copied" | "manual">("idle");
  const box = useRef<HTMLDivElement>(null);
  const opening = useRef(false);

  async function open() {
    if (!native || !dest || !c.nodeId || opening.current || c.signal.aborted) return;
    opening.current = true;
    setStatus("opening");
    setCopy("idle");
    try {
      const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(url));
      if (!box.current?.getClientRects().length || c.signal.aborted) {
        setStatus("idle");
        return;
      }
      await native(
        c.nodeId,
        { nodeId: c.nodeId, personId: c.person.id, serverId: c.serverId },
        {
          kind,
          provider: flow.provider,
          type: flow.type,
          flowId: flow.id,
          eventIndex,
          linkIndex,
          digest: [...new Uint8Array(hash)],
        },
      );
      setStatus("requested");
    } catch (error) {
      const reason = error instanceof Error ? error.message : error;
      setStatus(reason === "PROVIDER_BROWSER_UNAVAILABLE" ? "failed" : "stale");
    } finally {
      opening.current = false;
    }
  }

  useEffect(() => {
    // Only a new explicit sign-in arms one handoff. Polls, changing URLs and retries cannot re-arm it.
    if (!auto || auto.current !== flow.id) return;
    auto.current = "";
    if (!box.current?.getClientRects().length || document.visibilityState === "hidden") return;
    box.current.scrollIntoView({
      block: window.matchMedia("(max-width: 700px)").matches ? "center" : "nearest",
    });
    if (
      native &&
      dest &&
      kind === "auth_url" &&
      flow.type === "oauth" &&
      isOpenAIAuthorization(flow.provider, dest)
    ) {
      void open();
    }
  }, [auto, flow.id, url]);

  if (!dest) return <small role="alert">登录地址无效。请取消登录，核对提供商后重试。</small>;

  async function copyLink() {
    if (c.signal.aborted) return;
    try {
      await navigator.clipboard.writeText(url);
      if (box.current && !c.signal.aborted) setCopy("copied");
    } catch {
      setCopy("manual");
    }
  }

  return (
    <div className="provider-login-link" ref={box}>
      <div className="actions">
        {native ? (
          <Button
            variant="primary"
            isDisabled={status === "opening"}
            onClick={() => void open()}
            label={
              status === "opening"
                ? "正在打开…"
                : status === "requested"
                  ? "重新打开"
                  : status === "stale"
                    ? "重新核对并打开"
                    : label
            }
          />
        ) : oldHost ? (
          <small>当前客户端不支持交接。请核对域名后复制链接到自己的浏览器。</small>
        ) : (
          <a
            href={dest.href}
            target="_blank"
            rel="noopener noreferrer"
            referrerPolicy="no-referrer"
          >
            {label} ↗
          </a>
        )}
        {status !== "stale" && status !== "opening" && (
          <Button
            label={linkIndex === undefined ? "复制登录链接" : "复制链接"}
            onClick={() => void copyLink()}
          />
        )}
        <small dir="ltr">{dest.host}</small>
      </div>
      <small role="status">
        {status === "stale"
          ? "未能核对当前登录地址。请核对这次登录；旧版客户端请先更新。"
          : copy === "copied"
            ? "已复制。请粘贴到自己的浏览器地址栏，不要分享。"
            : copy === "manual"
              ? "无法自动复制。请选中下方链接，复制到自己的浏览器。"
              : status === "failed"
                ? "未能打开系统浏览器。请复制登录链接，在浏览器中打开。"
                : status === "requested"
                  ? "已请求系统打开浏览器。未看到页面时可重新打开或复制链接。"
                  : null}
      </small>
      {status !== "stale" && copy === "manual" && (
        <input
          aria-label="手动复制链接"
          readOnly
          ref={(el) => {
            if (el && el.value !== url) el.value = url;
          }}
          autoComplete="off"
          spellCheck={false}
          onFocus={(event) => event.currentTarget.select()}
        />
      )}
    </div>
  );
}
