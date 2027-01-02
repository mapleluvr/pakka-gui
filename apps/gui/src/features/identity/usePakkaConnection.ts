import { useCallback, useEffect, useRef, useState } from "react";
import { startEvent } from "../../integrations/pakka/diagnostics.js";
import { PocketRemoteError } from "@pakka/client/pocket";
import {
  connectPakka,
  describeFailure,
  exchangeCredential,
  type PakkaConnection,
} from "../../integrations/pakka/connection.js";
import type { LoginCredential } from "./IdentityControls.js";

export function usePakkaConnection(enabled = true) {
  const [connection, setConnection] = useState<PakkaConnection | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retaining, retain] = useState(false);
  const [replacement, replace] = useState(0);
  const controller = useRef<AbortController | null>(null);
  const current = useRef<PakkaConnection | null>(null);
  const admitting = useRef(false);
  const mounted = useRef(true);
  const login = useCallback(
    async (credential?: LoginCredential, exchanged?: () => void): Promise<boolean> => {
      if (!enabled || admitting.current) return false;
      admitting.current = true;
      if (credential) retain(false);
      else if (current.current) retain(true);
      setBusy(true);
      setError(null);
      controller.current?.abort();
      current.current = null;
      setConnection(null);
      const lifetime = new AbortController();
      controller.current = lifetime;
      let acknowledged = false;
      const event = startEvent(
        lifetime.signal,
        undefined,
        "login",
        credential ? "manual" : "other",
      );
      try {
        if (credential) {
          await exchangeCredential(location.origin, credential, lifetime.signal);
          if (!mounted.current || lifetime.signal.aborted) return false;
          acknowledged = true;
          event.mark("returned");
          exchanged?.();
        }
        const next = await connectPakka(location.origin, lifetime.signal, (message, restart) => {
          if (!mounted.current || controller.current !== lifetime) return;
          retain(!!restart);
          lifetime.abort();
          if (restart) replace((v) => v + 1);
          current.current = null;
          setConnection(null);
          setError(message ?? "登录已失效，请重新登录 Pakka。");
        });
        if (!mounted.current || lifetime.signal.aborted) return false;
        retain(false);
        event.mark("ok");
        current.current = next;
        setConnection(next);
        return true;
      } catch (reason) {
        event.mark(lifetime.signal.aborted ? "discarded" : "failed", reason);
        if (mounted.current && !lifetime.signal.aborted) {
          if (acknowledged) {
            setError(
              "已收到凭据交换的成功响应，连接身份尚未核实。请直接重新连接。" +
                describeFailure(reason, "read"),
            );
          } else if (
            reason instanceof PocketRemoteError &&
            !credential &&
            ["UNAUTHORIZED", "UNAUTHENTICATED", "FORBIDDEN", "HTTP_401", "HTTP_403"].includes(
              reason.code,
            )
          ) {
            retain(false);
            setError(null);
          } else if (
            reason instanceof PocketRemoteError &&
            !credential &&
            reason.code === "UNKNOWN"
          )
            setError(describeFailure(reason, "read"));
          else setError(describeFailure(reason));
        }
        return false;
      } finally {
        admitting.current = false;
        if (mounted.current) setBusy(false);
      }
    },
    [enabled],
  );
  const logout = useCallback(async () => {
    if (admitting.current || !current.current) return;
    admitting.current = true;
    setBusy(true);
    setError(null);
    retain(false);
    const previous = current.current;
    current.current = null;
    setConnection(null);
    controller.current?.abort();
    const request = new AbortController();
    controller.current = request;
    try {
      await previous.workbench.request({ op: "session.logout" }, { signal: request.signal });
    } catch (reason) {
      if (mounted.current) setError(`界面已断开，服务端退出尚未确认。${describeFailure(reason)}`);
    } finally {
      admitting.current = false;
      if (mounted.current) setBusy(false);
    }
  }, []);
  useEffect(() => {
    mounted.current = true;
    if (enabled) void login();
    else {
      retain(false);
      current.current = null;
      setConnection(null);
      setError(null);
    }
    return () => {
      mounted.current = false;
      controller.current?.abort();
    };
  }, [enabled, login]);
  useEffect(() => {
    if (!enabled || !replacement) return;
    void login();
  }, [enabled, replacement, login]);
  useEffect(() => {
    if (!enabled || !retaining || busy) return;
    const retry = () => {
      if (!document.hidden) void login();
    };
    window.addEventListener("online", retry);
    document.addEventListener("visibilitychange", retry);
    return () => {
      window.removeEventListener("online", retry);
      document.removeEventListener("visibilitychange", retry);
    };
  }, [enabled, retaining, busy, login]);
  return { connection, busy, error, login, logout, retaining };
}

export function takeLoginCredential(): LoginCredential | undefined {
  if (!/^#(?:session|invite)=/.test(location.hash)) return;
  const input = new URLSearchParams(location.hash.slice(1));
  // Remove credentials from the address before rendering or issuing a request.
  history.replaceState(null, "", location.pathname + location.search + "#/");
  const session = input.get("session"),
    invite = input.get("invite");
  if (session && !invite) return { kind: "session", token: session };
  if (invite && !session) return { kind: "invite", token: invite };
  return;
}
