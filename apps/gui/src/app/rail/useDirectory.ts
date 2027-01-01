import { readDirectory } from "../../integrations/pakka/directory.js";
import { useEffect, useState } from "react";
import type { PakkaConnection } from "../../integrations/pakka/connection.js";
import type { Directory } from "./catalog.js";
const empty: Directory = { rows: [], sessions: [] };
export function useDirectory(connection: PakkaConnection | null, active: boolean) {
  const [value, set] = useState<Directory>(empty),
    [error, setError] = useState(""),
    [loading, busy] = useState(false),
    [revision, refresh] = useState(0);
  useEffect(() => {
    if (!connection || !active) return;
    const update = () => {
      if (!document.hidden) refresh((x) => x + 1);
    };
    const changed = (e: Event) => {
      if ((e as CustomEvent).detail === connection.person.id) update();
    };
    window.addEventListener("focus", update);
    document.addEventListener("visibilitychange", update);
    window.addEventListener("pakka-workspace-changed", changed);
    return () => {
      window.removeEventListener("focus", update);
      document.removeEventListener("visibilitychange", update);
      window.removeEventListener("pakka-workspace-changed", changed);
    };
  }, [connection, active]);
  useEffect(() => {
    if (!connection || !active) return;
    const controller = new AbortController(),
      signal = AbortSignal.any([connection.signal, controller.signal]);
    if (connection.detached) {
      busy(false);
      setError("连接已断开 · 显示上次目录");
      return;
    }
    busy(true);
    void readDirectory(connection, signal, {
      list: (list) => {
        if (list !== undefined) set((old) => ({ ...old, rows: list?.navigation ?? [] }));
      },
      personal: (data) => {
        if (data !== undefined) set((old) => ({ ...old, personal: data?.view }));
      },
      sessions: (data) => {
        if (data !== undefined) set((old) => ({ ...old, sessions: data?.sessions ?? [] }));
      },
    }).then((message) => {
      if (signal.aborted) return;
      setError(message);
      busy(false);
    });
    return () => controller.abort();
  }, [connection, active, revision]);
  return { data: value, error, loading, refresh: () => refresh((x) => x + 1) };
}
