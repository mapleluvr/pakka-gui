import { PocketRemoteError } from "@pakka/client/pocket";
import type { ProviderAccount } from "@pakka/protocol/webui";
import { describeFailure } from "../../integrations/pakka/connection.js";

/** Discovery is an optional read. Its result cannot authorize a model or replace the host catalog. */
export function discoveryFailure(reason: unknown, account?: ProviderAccount) {
  const code = reason instanceof PocketRemoteError ? reason.code : undefined;
  if (code === "UNAUTHORIZED" || code === "FORBIDDEN" || code === "VERSION_MISMATCH")
    return describeFailure(reason, "read");
  if (account?.source === "connection_review")
    return "请在提供商配置中核对连接目标，恢复内置地址后重新加载主机配置。";
  if (code === "CONFLICT")
    return "主机配置与当前连接不一致。请在「提供商与模型」重新加载主机配置，再查询列表。";
  if (code === "CAPACITY") return "在线列表超出主机读取范围。可继续使用主机目录。";
  if (code === "UNKNOWN")
    return "未取得在线列表。请检查主机与提供商的连接后重试，仍可使用主机目录。";
  if (account?.id === "openai" && account.source === "stored" && account.stored === "oauth")
    return "未取得在线列表。ChatGPT 登录可能无权列出模型，可直接从主机目录选择。";
  if (account?.builtin && !account.configured)
    return "未取得在线列表。请先在「账户与连接」登录，已在 Pi 登录可重新加载主机配置。";
  if (code === "UNSUPPORTED")
    return "未取得在线列表。提供商可能不支持列出模型，或拒绝了查询。请核对连接和访问权限，仍可使用主机目录。";
  return "未取得在线列表。可稍后重试，或从主机目录选择。";
}

export function catalogFilter(provider: string, input: string) {
  const text = input.trim().toLowerCase();
  const prefix = provider.toLowerCase() + "/";
  return text.startsWith(prefix) ? text.slice(prefix.length) : text;
}
