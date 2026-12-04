import type {
  ProviderAccount,
  ProviderCommand,
  ProviderResult,
} from "@pakka/protocol/webui";
import { useEffect, useState } from "react";
import {
  csrf,
  type PakkaConnection,
} from "../../integrations/pakka/connection.js";
export async function accountRequest(
  c: PakkaConnection,
  command: ProviderCommand,
  signal?: AbortSignal,
): Promise<ProviderResult> {
  const requestId = crypto.randomUUID(),
    token = c.providerAccountFetch ? null : csrf();
  if (!c.providerAccountFetch && (!token || new URL(c.origin).origin !== location.origin))
    throw Error("登录已变化，请重新进入设置。");
  const response = await (c.providerAccountFetch ?? fetch)(`${c.origin}/pakka-webui/provider-auth`, {
    method: "POST",
    credentials: c.providerAccountFetch ? "omit" : "same-origin",
    redirect: "error",
    referrerPolicy: "no-referrer",
    cache: "no-store",
    signal: signal ? AbortSignal.any([signal, c.signal]) : c.signal,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { "X-Pakka-CSRF": token } : {}),
      "X-Pakka-Server": c.serverId,
      "X-Pakka-Person": c.person.id,
    },
    body: JSON.stringify({ version: 2, requestId, command }),
  });
  if (!response.ok)
    throw Error(
      response.status === 403
        ? "当前登录不能管理提供商账户。"
        : "未确认操作结果。",
    );
  const value = await response.json();
  if (
    value.version !== 2 ||
    value.serverId !== c.serverId ||
    value.requestId !== requestId
  )
    throw Error("提供商操作身份未确认。");
  const r: ProviderResult = value.result;
  const expected =
    (
      {
        providers: "providers",
        defaults: "defaults",
        "auth.answer": "updated",
        "auth.logout": "updated",
      } as Record<string, string>
    )[command.op] ?? "auth";
  if (
    r?.kind !== expected ||
    (r.kind === "providers" && !Array.isArray(r.providers)) ||
    (r.kind === "auth" &&
      ("id" in command
        ? r.flow.id !== command.id
        : !("provider" in command) ||
          r.flow.provider !== command.provider ||
          !("type" in command) ||
          r.flow.type !== command.type))
  )
    throw Error("提供商操作结果不匹配。");
  return r;
}
export function useAccounts(c: PakkaConnection, epoch: number) {
  const [rows, set] = useState<readonly ProviderAccount[]>([]),
    [issue, error] = useState("");
  useEffect(() => {
    if (!c.serviceFeatures.includes("provider-accounts")) return;
    const ctl = new AbortController();
    accountRequest(c, { op: "providers" }, ctl.signal).then(
      (r) => {
        if (!ctl.signal.aborted && r.kind === "providers") {
          set(r.providers);
          error("");
        }
      },
      () => {
        if (!ctl.signal.aborted) error("未能读取提供商账户，请重新读取配置。");
      },
    );
    return () => ctl.abort();
  }, [c, epoch]);
  return { rows, issue };
}
export function accountLabel(p: ProviderAccount) {
  if (p.source === "connection_review") return "连接设置需核对";
  if (p.source === "stored")
    return `${({ oauth: "OAuth 登录", api_key: "本机 API Key" } as Record<string, string>)[p.stored ?? ""] ?? "本机凭据"}${p.configured ? "" : " · 当前不可用"}`;
  if (!p.configured) return "未连接";
  return (
    (
      {
        environment: "环境凭据",
        runtime: "运行时凭据",
        models_json_key: "配置文件凭据",
        models_json_command: "主机命令凭据",
        fallback: "主机凭据",
      } as Record<string, string>
    )[p.source ?? ""] ?? "已配置凭据"
  );
}
