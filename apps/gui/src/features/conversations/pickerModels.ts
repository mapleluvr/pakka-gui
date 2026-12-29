import type { ModelCatalogItem, ModelCatalogPage, ProviderAccount } from "@pakka/protocol/webui";
import type { PakkaConnection } from "../../integrations/pakka/connection.js";
import { accountRequest } from "../settings/providerAccounts.js";
import { modelIdentityKey, modelKey } from "./modelCatalog.js";

export const pageSize = 40;
export type PickerSnapshot = {
  models: readonly ModelCatalogItem[];
  accounts: ReadonlyMap<string, ProviderAccount>;
  revision: string;
  reload?: string;
};

async function accountsFor(c: PakkaConnection, signal: AbortSignal) {
  const result = await accountRequest(c, { op: "providers" }, signal);
  signal.throwIfAborted();
  if (result.kind !== "providers") throw Error("Unexpected account response");
  return new Map(result.providers.map((p) => [p.id, p]));
}

function outOfSync(p: ProviderAccount) {
  // The account endpoint can observe an external Pi login before the running catalog reloads.
  return (
    p.source !== "connection_review" &&
    p.source !== "runtime" &&
    (p.source === "stored" ? !p.stored : !!p.stored)
  );
}

export function credentialLabel(p: ProviderAccount | undefined) {
  if (!p?.configured || outOfSync(p)) return;
  if (p.source === "stored") return p.stored === "oauth" ? "OAuth" : "API Key";
  if (
    (p.source === "environment" && (!p.builtin || p.id === "openai")) ||
    ["models_json_key", "models_json_command", "runtime", "fallback"].includes(p.source ?? "")
  )
    return "API Key";
}

/** The account service reveals the method and source, not the identity of the token. */
export async function sameAuthMethod(
  c: PakkaConnection,
  previous: ProviderAccount,
  signal: AbortSignal,
) {
  const current = (await accountsFor(c, signal)).get(previous.id);
  return (
    !!current?.configured &&
    previous.source === current.source &&
    previous.stored === current.stored
  );
}

/** Version 7 serves the complete management catalog. Derive one bounded-page snapshot per
 * open dialog so filtering, counting and paging all see exactly the same candidates. */
export async function readPickerSnapshot(
  c: PakkaConnection,
  signal: AbortSignal,
): Promise<PickerSnapshot> {
  let accounts: Map<string, ProviderAccount> | undefined;
  if (
    c.person.role === "admin" &&
    c.person.resources === "*" &&
    c.serviceFeatures.includes("provider-accounts")
  ) {
    try {
      accounts = await accountsFor(c, signal);
    } catch {
      // A catalog reader does not need account management rights.
      signal.throwIfAborted();
    }
  }
  const enabled = accounts?.size ? new Set<string>() : undefined;
  let reload: string | undefined;
  for (const account of accounts?.values() ?? []) {
    if (outOfSync(account)) reload ??= account.name || account.id;
    else if (account.configured && account.source !== "connection_review") enabled?.add(account.id);
  }
  // Usually just one or two providers. For many connections, walk the catalog once.
  const providers = enabled?.size && enabled.size <= 8 ? [...enabled] : [undefined];
  const rows = new Map<string, ModelCatalogItem>();
  let revision: string | undefined;
  for (const provider of providers) {
    let offset = 0;
    for (;;) {
      signal.throwIfAborted();
      const { page }: { page: ModelCatalogPage } = await c.services.request(
        {
          op: "model-catalog.read",
          query: {
            type: "chat",
            limit: 100,
            offset,
            ...(provider ? { provider } : {}),
            ...(revision ? { revision } : {}),
          },
        },
        { signal },
      );
      signal.throwIfAborted();
      if (page.status !== "ready" || (revision && page.revision !== revision))
        throw Error("Catalog unavailable");
      revision = page.revision;
      for (const item of page.models) {
        if (item.authentication !== "configured") continue;
        if (enabled && !enabled.has(item.provider)) continue;
        rows.set(modelIdentityKey(item), item);
      }
      if (page.nextOffset === null || enabled?.size === 0) break;
      if (!page.models.length || page.nextOffset !== offset + page.models.length)
        throw Error("Invalid catalog cursor");
      offset = page.nextOffset;
    }
  }
  return {
    revision: revision!,
    models: [...rows.values()],
    accounts: accounts ?? new Map(),
    reload,
  };
}

export function pickerPage(
  snapshot: PickerSnapshot,
  query: string,
  position: number | ModelCatalogItem,
  candidates = snapshot.models,
): ModelCatalogPage & { offset: number } {
  const text = query.trim().toLowerCase();
  const terms = text.split(/\s+/u);
  // A qualified search is anchored: never offer router/openai/x for openai/x.
  const qualified = terms[0]?.includes("/") ? terms[0] : undefined;
  const matches = candidates.filter((m) => {
    if (qualified && !modelKey(m).toLowerCase().startsWith(qualified)) return false;
    if (!text) return true;
    const account = snapshot.accounts.get(m.provider);
    const method = credentialLabel(account);
    const login = method === "OAuth" ? account?.methods.find((x) => x.type === "oauth")?.name : "";
    const haystack = [modelKey(m), m.name, account?.name, method, login].join(" ").toLowerCase();
    return terms.every((t) => haystack.includes(t));
  });
  // An exact identity or provider wins over e.g. a router whose model ID contains "openai/".
  const provider = terms[0]?.split("/")[0];
  const rank = (m: ModelCatalogItem) => {
    if (modelKey(m).toLowerCase() === text) return 0;
    if (m.provider.toLowerCase() === provider) return 1;
    return m.id.toLowerCase() === text ? 2 : 3;
  };
  if (text) matches.sort((a, b) => rank(a) - rank(b));
  // Changing scope can move the same row across page boundaries.
  const offset =
    typeof position === "number"
      ? position
      : Math.floor(Math.max(0, matches.indexOf(position)) / pageSize) * pageSize;
  return {
    offset,
    status: "ready",
    revision: snapshot.revision,
    total: matches.length,
    models: matches.slice(offset, offset + pageSize),
    nextOffset: offset + pageSize < matches.length ? offset + pageSize : null,
  };
}
