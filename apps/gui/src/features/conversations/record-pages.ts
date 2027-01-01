import type { PocketSnapshot } from "@pakka/protocol/pocket";
import type {
  HistoryHit,
  HistoryWindowResult as WindowResult,
  WebUiCommand,
} from "@pakka/protocol/webui";
export type { HistoryHit, HistorySearchResult as SearchResult } from "@pakka/protocol/webui";
import type { ContentBindings } from "./TextContent.js";
import { requestSignal } from "../../integrations/pakka/connection.js";
import type { TranscriptRow } from "./transcript.js";

type Command = Extract<WebUiCommand, { op: "resource.search" | "resource.window" }>;
export async function readRecord<C extends Command>(
  bindings: ContentBindings,
  cmd: C,
  caller: AbortSignal,
) {
  const { ui, connection, conversation } = bindings;
  const signal = AbortSignal.any([
    caller,
    requestSignal(ui.signal, connection),
    AbortSignal.timeout(15000),
  ]);
  signal.throwIfAborted();
  if (!connection.serviceFeatures.includes(cmd.op)) throw Error("当前主机未提供该项阅读能力");
  const result = await connection.services.request(cmd, { signal });
  signal.throwIfAborted();
  const ref = result.reference;
  if (
    ref.kind !== conversation.kind ||
    ref.sessionId !== conversation.sessionId ||
    ref.conversationId !== conversation.conversationId ||
    (cmd.op === "resource.search"
      ? result.kind !== "resource-search" || cmd.query !== result.query
      : result.kind !== "resource-window" || result.entries.length !== result.times.length)
  )
    throw Error("记录来源未核实");
  return result;
}

export type Page = {
  entries: PocketSnapshot["entries"];
  times: ReadonlyMap<string, number | null>;
  older?: string;
  newer?: string;
  gaps: number;
};
export function pageOf(result: WindowResult): Page {
  return {
    entries: result.entries,
    times: new Map(result.entries.map((e, i) => [e.id, result.times[i] ?? null])),
    older: result.older ? result.entries[0]?.id : undefined,
    newer: result.newer ? result.entries.at(-1)?.id : undefined,
    gaps: result.gaps,
  };
}
export function joinPages(a: Page, b: Page): Page {
  const entries = [...a.entries, ...b.entries];
  if (new Set(entries.map((e) => e.id)).size !== entries.length) throw Error("历史边界已变化");
  return {
    entries,
    times: new Map([...a.times, ...b.times]),
    older: a.older,
    newer: b.newer,
    gaps: a.gaps + b.gaps,
  };
}
export type Match = {
  snippet: string;
  start: number;
  end: number;
  title: string;
  timestamp?: number | null;
};
export type Mark = Match & { key: string; hit?: HistoryHit };
export function rowTime(row: TranscriptRow, times: Page["times"]) {
  const t = row.entryId ? times.get(row.entryId) : undefined;
  const n =
    t ??
    (row.kind === "message" && !row.message.call?.inherited
      ? row.message.call?.timestamp
      : undefined);
  return n != null && Number.isFinite(new Date(n).getTime()) ? n : null;
}
export function dateLabel(n: number) {
  const t = new Date(n);
  return t.toLocaleDateString("zh-CN", { year: "numeric", month: "long", day: "numeric" });
}
export function timeLabel(n: number) {
  return new Date(n).toLocaleTimeString("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
}
export function hitRow(rows: TranscriptRow[], hit: HistoryHit) {
  // A tool's declaration and result may be stored in different entries, but
  // occur in the same collapsed activity. Never fall back to a neighbouring row.
  return rows.find((row) => {
    if (row.kind === "activity")
      return row.items.some((item) => {
        if (item.kind === "recovery") return false;
        if (item.kind === "tool")
          return (
            (item.entryId === hit.entryId || item.tool.resultEntry === hit.entryId) &&
            (hit.callId !== undefined
              ? item.tool.callId === hit.callId
              : item.tool.resultEntry === hit.entryId)
          );
        return (
          item.entryId === hit.entryId &&
          (item.kind === "thought"
            ? hit.field === "thinking" &&
              (hit.messageIndex === undefined || item.messageIndex === hit.messageIndex) &&
              (hit.partIndex === undefined ||
                item.parts.some(({ index }) => index === hit.partIndex))
            : hit.field === "error" || hit.field === "stopReason")
        );
      });
    if (row.kind === "replyIssue")
      return (
        (hit.field === "error" || hit.field === "stopReason") &&
        row.occurrences.some((o) => o.entryId === hit.entryId)
      );
    if (row.entryId !== hit.entryId) return false;
    if (row.kind === "display") return hit.field === "display";
    if (hit.field !== "text" && hit.field !== "stopReason") return false;
    return (
      (hit.messageIndex === undefined || row.messageIndex === hit.messageIndex) &&
      (hit.partIndex === undefined ||
        row.firstPart === undefined ||
        (hit.partIndex >= row.firstPart &&
          hit.partIndex < row.firstPart + row.message.content.length))
    );
  });
}
