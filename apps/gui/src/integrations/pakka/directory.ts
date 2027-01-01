import type { PocketClientResult } from "@pakka/client/pocket";
import type { PakkaConnection } from "./connection.js";

type Column<K extends PocketClientResult["kind"]> =
  | Extract<PocketClientResult, { kind: K }>
  | null
  | undefined;
export function deniedColumn(error: unknown) {
  const code = (error as { code?: string } | null)?.code;
  return (
    !!code &&
    ["UNAUTHORIZED", "UNAUTHENTICATED", "FORBIDDEN", "HTTP_401", "HTTP_403"].includes(code)
  );
}
// undefined = no update, null = withdraw this column. A successful empty
// list is authoritative for this directory, never for an open conversation.
export async function readDirectory(
  connection: PakkaConnection,
  signal: AbortSignal,
  update: {
    list: (value: Column<"list">) => void;
    personal: (value: Column<"navigation">) => void;
    sessions: (value: Column<"sessions">) => void;
  },
) {
  const { request } = connection.workbench;
  const missing: string[] = [];
  async function read<K extends "list" | "navigation" | "sessions">(
    op: "list" | "navigation.read" | "session.list",
    kind: K,
    name: string,
    set: (v: Column<K>) => void,
  ) {
    try {
      const result = await request({ op }, { signal });
      if (signal.aborted) return;
      if (result.kind !== kind) throw Error("目录未核实");
      set(result as Column<K>);
    } catch (reason) {
      if (signal.aborted) return;
      const denied = deniedColumn(reason);
      set(denied ? null : undefined);
      missing.push(name + (denied ? "已受限" : "尚未同步"));
    }
  }
  await Promise.all([
    read("list", "list", "对话", update.list),
    read("navigation.read", "navigation", "个人文件夹", update.personal),
    read("session.list", "sessions", "Session", update.sessions),
  ]);
  return missing.join(" · ");
}
