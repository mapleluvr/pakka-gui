import { useEffect, useState } from "react";
import type { ModelCatalogPage } from "@pakka/protocol/webui";
import {
  describeFailure,
  requestSignal,
  type PakkaConnection,
} from "../../integrations/pakka/connection.js";

const limit = 40;
type Search = { query: string; offset: number; revision?: string };
type Result = {
  connection: PakkaConnection;
  scope: AbortSignal;
  search: Search;
} & ({ page: ModelCatalogPage; error?: never } | { page?: never; error: string });

/** Keep the last page for layout only. A new search (including a retry or A → B → A)
 * must earn its own result before any selection, shortcut or page turn can use it. */
export function usePickerCatalog(connection: PakkaConnection, scope: AbortSignal) {
  const [search, setSearch] = useState<Search>({ query: "", offset: 0 });
  const [result, setResult] = useState<Result>();
  const visible = result?.connection === connection && result.scope === scope ? result : undefined;
  const loading = visible?.search !== search;
  const page = visible?.page;
  const offset = visible?.search.offset ?? 0;

  useEffect(() => {
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, requestSignal(scope, connection)]);
    const identity = { connection, scope, search };
    async function read() {
      try {
        const { page } = await connection.services.request(
          { op: "model-catalog.read", query: { type: "chat", limit, ...search } },
          { signal },
        );
        if (!signal.aborted) setResult({ ...identity, page });
      } catch (reason) {
        if (!signal.aborted) setResult({ ...identity, error: describeFailure(reason, "read") });
      }
    }
    // Coalesce typing only. Opening, clearing and paging go straight to the host.
    const timer = search.query && !search.revision ? setTimeout(read, 90) : undefined;
    if (timer === undefined) void read();
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [connection, scope, search]);

  return {
    query: search.query,
    pageQuery: visible?.search.query,
    page,
    offset,
    loading,
    error: loading ? undefined : visible?.error,
    current: loading || scope.aborted || connection.signal.aborted ? null : (page ?? null),
    filter: (query: string) => setSearch({ query, offset: 0 }),
    previous: offset > 0 ? Math.max(0, offset - limit) : null,
    next: page?.nextOffset ?? null,
    turn(to: number | null) {
      if (page && !loading && to !== null)
        setSearch({ query: search.query, offset: to, revision: page.revision });
    },
  };
}
