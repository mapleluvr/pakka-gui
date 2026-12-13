import { useEffect, useRef, useState, type RefObject } from "react";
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

function isOpenAIAuthorization(provider: string, url: URL) {
  const redirects = url.searchParams.getAll("redirect_uri");
  return (
    url.origin === "https://auth.openai.com" &&
    redirects.length === 1 &&
    redirects[0] === openAICallback(provider) &&
    ((provider === "openai" && url.pathname === "/api/accounts/authorize") ||
      (provider === "openai-codex" && url.pathname === "/oauth/authorize"))
  );
}

type LinkProps = {
  c: PakkaConnection;
  flow: ProviderFlow;
  eventIndex: number;
  linkIndex?: number;
  auto?: RefObject<string>;
  label: string;
  url: string;
};

export function ProviderLoginLink({ c, flow, eventIndex, linkIndex, auto, label, url }: LinkProps) {
  const dest = destination(url);
  const native = c.hostBridge?.openProviderLink;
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
      if (!box.current || c.signal.aborted) return;
      await native(
        c.nodeId,
        { nodeId: c.nodeId, personId: c.person.id, serverId: c.serverId },
        {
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
    if (!box.current?.getClientRects().length) return;
    box.current.scrollIntoView({
      block: window.matchMedia("(max-width: 700px)").matches ? "center" : "nearest",
    });
    if (native && dest && isOpenAIAuthorization(flow.provider, dest)) {
      void open();
    }
  }, [auto, flow.id, url]);

  if (!dest) return <small role="alert">登录地址无效。请取消登录，核对提供商后重试。</small>;

  async function copyLink() {
    if (c.signal.aborted) return;
    try {
      await navigator.clipboard.writeText(url);
      setCopy("copied");
    } catch {
      setCopy("manual");
    }
  }

  return (
    <div className="provider-login-link" ref={box}>
      <div className="actions">
        {native ? (
          <button
            type="button"
            className="primary-action"
            disabled={status === "opening"}
            onClick={() => void open()}
          >
            {status === "opening"
              ? "正在打开…"
              : status === "requested"
                ? "重新打开"
                : status === "stale"
                  ? "重新核对并打开"
                  : label}
          </button>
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
          <button type="button" onClick={() => void copyLink()}>
            {linkIndex === undefined ? "复制登录链接" : "复制链接"}
          </button>
        )}
        <small dir="ltr">{dest.host}</small>
      </div>
      <small role="status">
        {status === "stale"
          ? "未能核对当前登录地址。请重试，或取消后重新登录。"
          : copy === "copied"
            ? "已复制。请粘贴到自己的浏览器地址栏，不要分享。"
            : copy === "manual"
              ? "无法自动复制。请选中下方链接，复制到自己的浏览器。"
              : status === "failed"
                ? "未能打开系统浏览器。请复制登录链接，在浏览器中打开。"
                : status === "requested"
                  ? "已请求系统打开浏览器。没看到页面？可重新打开或复制链接。"
                  : null}
      </small>
      {status !== "stale" && copy === "manual" && (
        <input
          aria-label="手动复制链接"
          readOnly
          value={url}
          autoComplete="off"
          spellCheck={false}
          onFocus={(event) => event.currentTarget.select()}
        />
      )}
    </div>
  );
}
