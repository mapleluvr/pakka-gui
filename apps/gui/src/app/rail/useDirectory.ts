import { useEffect, useState } from "react";
import type { PakkaConnection } from "../../integrations/pakka/connection.js";
import type { Directory } from "./catalog.js";
const empty: Directory = { rows: [], sessions: [] };
export function useDirectory(
  connection: PakkaConnection | null,
  active: boolean,
) {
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
    const request = connection.workbench.request;
    busy(true);
    setError("");
    void Promise.allSettled([
      request({ op: "list" }, { signal }),
      request({ op: "navigation.read" }, { signal }),
      request({ op: "session.list" }, { signal }),
    ]).then(([a, b, c]) => {
      if (signal.aborted) return;
      const list =
          a.status === "fulfilled" && a.value.kind === "list" ? a.value : null,
        personal =
          b.status === "fulfilled" && b.value.kind === "navigation"
            ? b.value.view
            : undefined,
        sessions =
          c.status === "fulfilled" && c.value.kind === "sessions"
            ? c.value.sessions
            : [];
      set({ rows: list?.navigation ?? [], personal, sessions });
      setError(
        !list ? "对话列表未能读取。" : !personal ? "个人文件夹暂不可用。" : "",
      );
      busy(false);
    });
    return () => controller.abort();
  }, [connection, active, revision]);
  return { data: value, error, loading, refresh: () => refresh((x) => x + 1) };
}
