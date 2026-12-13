import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ModelCatalogItem, ProviderAccount } from "@pakka/protocol/webui";
import {
  describeFailure,
  requestSignal,
  type PakkaConnection,
} from "../../integrations/pakka/connection.js";
import { discoveryFailure } from "../settings/providerCatalog.js";
import {
  credentialLabel,
  pageSize,
  pickerPage,
  readPickerSnapshot,
  sameAuthMethod,
  type PickerSnapshot,
} from "./pickerModels.js";

type Load = {
  connection: PakkaConnection;
  scope: AbortSignal;
  attempt: number;
  signal: AbortSignal;
} & ({ snapshot: PickerSnapshot; error?: never } | { snapshot?: never; error: string });

export function usePickerCatalog(connection: PakkaConnection, scope: AbortSignal) {
  const [attempt, retry] = useState(0);
  const [result, setResult] = useState<Load>();
  const [query, setQuery] = useState("");
  const [position, setPosition] = useState<number | ModelCatalogItem>(0);
  // Keep comparisons within this opening and this exact snapshot. Even a provider with
  // the same ID on a different connection gets a different account object.
  const [reports, setReports] = useState<ReadonlyMap<ProviderAccount, ReadonlySet<string>>>(
    new Map(),
  );
  const [listed, setListed] = useState<ProviderAccount>();
  const [issue, setIssue] = useState("");
  const [checking, setChecking] = useState(false);
  const [stale, setStale] = useState("");
  const pending = useRef<AbortSignal | null>(null);
  const visible =
    result?.connection === connection && result.scope === scope && result.attempt === attempt
      ? result
      : undefined;
  const snapshot = visible?.snapshot;
  // Keep the queried provider pinned when the search changes or the result is empty.
  const ids = listed && reports.get(listed);
  const intersection = useMemo(
    () => ids && snapshot?.models.filter((m) => m.provider === listed?.id && ids.has(m.id)),
    [snapshot, listed, ids],
  );
  const page = useMemo(
    () => snapshot && pickerPage(snapshot, query, position, intersection),
    [snapshot, query, position, intersection],
  );
  const offset = page?.offset ?? 0;
  const loading = !visible || checking;
  const current = loading || stale || visible?.signal.aborted ? null : (page ?? null);
  useLayoutEffect(() => {
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, requestSignal(scope, connection)]);
    const identity = { connection, scope, attempt, signal };
    setPosition(0);
    setListed(undefined);
    setReports(new Map());
    setStale("");
    setChecking(false);
    setIssue("");
    void readPickerSnapshot(connection, signal).then(
      (snapshot) => {
        if (!signal.aborted) setResult({ ...identity, snapshot });
      },
      (reason) => {
        if (!signal.aborted) setResult({ ...identity, error: describeFailure(reason, "read") });
      },
    );
    return () => {
      controller.abort();
      pending.current = null;
    };
  }, [connection, scope, attempt]);

  // A change of login method need not change a v7 catalog revision. Check it again before
  // narrowing the list or handing a labelled choice to either write path.
  async function verify(account: ProviderAccount, anchor: ModelCatalogItem, apply?: () => void) {
    if (!current || !visible || pending.current) return;
    const { signal } = visible;
    pending.current = signal;
    setChecking(true);
    setIssue("");
    async function stillCurrent() {
      const matches = await sameAuthMethod(connection, account, signal);
      signal.throwIfAborted();
      if (!matches) setStale(account.name || account.id);
      return matches;
    }
    let readingList = false;
    try {
      if (!(await stillCurrent()) || signal.aborted) return;
      if (apply) {
        apply();
        return;
      }
      readingList = true;
      const { ids } = await connection.services.request(
        { op: "provider-models.list", provider: account.id },
        { signal },
      );
      readingList = false;
      signal.throwIfAborted();
      if (!(await stillCurrent()) || signal.aborted) return;
      setReports(new Map(reports).set(account, new Set(ids)));
      setListed(account);
      setPosition(anchor);
    } catch (reason) {
      if (signal.aborted) return;
      if (!readingList) setIssue(`未能核对 ${account.name} 登录方式，请稍后再试。`);
      else {
        const next = new Map(reports);
        next.delete(account);
        setReports(next);
        setIssue(discoveryFailure(reason, account));
      }
    } finally {
      if (pending.current === signal) {
        pending.current = null;
        setChecking(false);
      }
    }
  }
  function listingFor(item?: ModelCatalogItem) {
    if (!snapshot || !connection.serviceFeatures.includes("provider-models.list")) return;
    const account = listed ?? (item && snapshot.accounts.get(item.provider));
    if (!account) return;
    const provider = account.id;
    const method = credentialLabel(account);
    if (!method) return;
    // The host can list OpenAI-compatible endpoints. Codex uses its own protocol.
    if (!listed && item?.api !== "openai-responses" && item?.api !== "openai-completions") return;
    const count = snapshot.models.filter((m) => m.provider === provider).length;
    const detail = intersection ? `在线匹配 ${intersection.length}/${count}` : `${count} 个候选`;
    return {
      summary: `${provider} · ${method} · ${detail}`,
      toggle() {
        if (listed) {
          if (item) setPosition(item);
          setListed(undefined);
          setIssue("");
        } else if (item) void verify(account, item);
      },
    };
  }

  let emptyScope: string | undefined;
  if (ids && !intersection?.length)
    emptyScope = ids.size === 0 ? "提供商此次未列出模型" : "在线列表与主机目录没有相同的聊天模型";
  else if (snapshot && !snapshot.models.length) emptyScope = "还没有已连接的聊天模型";

  const provider = query.trim().split("/")[0]?.toLowerCase();
  const missingBuiltin =
    !listed &&
    !emptyScope &&
    query.includes("/") &&
    snapshot?.models.some(
      (m) => m.provider.toLowerCase() === provider && snapshot.accounts.get(m.provider)?.builtin,
    );
  return {
    query,
    missingBuiltin,
    stale: !!stale,
    page,
    offset,
    loading,
    checking,
    error: visible?.error,
    current,
    issue: stale
      ? `${stale} 登录方式已变化，请重新读取目录后选择。`
      : issue ||
        (snapshot?.reload
          ? `${snapshot.reload} 的登录与目录不一致。请在「提供商与模型」点「重新加载主机配置」。`
          : ""),
    label(m: ModelCatalogItem) {
      const account = snapshot?.accounts.get(m.provider);
      const method = credentialLabel(account);
      const report = account && reports.get(account);
      if (!report || !method || stale || listed) return method;
      return `${method} · ${report.has(m.id) ? "已列出" : "未列出"}`;
    },
    listingFor,
    listed: !!listed,
    emptyScope,
    apply(item: ModelCatalogItem, run: () => void) {
      if (!current?.models.includes(item)) return;
      const account = snapshot?.accounts.get(item.provider);
      if (account && credentialLabel(account)) void verify(account, item, run);
      else run();
    },
    filter(value: string) {
      if (visible?.error || stale) retry((x) => x + 1);
      setIssue("");
      setQuery(value);
      setPosition(0);
    },
    previous: offset > 0 ? Math.max(0, offset - pageSize) : null,
    next: page?.nextOffset ?? null,
    turn(to: number | null) {
      if (current && to !== null) setPosition(to);
    },
  };
}
