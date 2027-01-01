import type {
  PocketDisplay,
  PocketMessage,
  PocketPart,
  PocketSnapshot,
} from "@pakka/protocol/pocket";
import type { ConversationReference, GenerationRetryItem } from "@pakka/protocol/webui";

type Call = Extract<PocketPart, { type: "toolCall" }>;
export type ToolContent = {
  callId: string;
  name: string;
  declaration?: Call;
  result?: PocketMessage;
  resultEntry?: string;
  errorOrder?: number;
  diagnostic?: { label: string; fingerprint?: Fingerprint };
  live?: PocketSnapshot["live"]["tools"][number];
};
type Origin = {
  key: string;
  source: string;
  entryId?: string;
  taskId?: string;
  messageIndex?: number;
  firstPart?: number;
  isLive?: boolean;
};
export type { ReplyIssue } from "./reply-diagnostics.js";
import {
  modelLabel,
  replyIssue,
  similar,
  toolDiagnostic,
  type Fingerprint,
  type ReplyIssue,
} from "./reply-diagnostics.js";
export type IssueItem = Origin & {
  kind: "replyIssue";
  issue: ReplyIssue;
  order: number;
  recovered?: boolean;
};
type IssueRow = IssueItem & { occurrences: IssueItem[] };
type Body = Origin & { interrupted?: boolean } & (
    | { kind: "message"; message: PocketMessage }
    | { kind: "display"; display: PocketDisplay }
  );
type Thought = { index: number; part: Extract<PocketPart, { type: "thinking" }> };
export type Activity = Origin &
  (
    | { kind: "tool"; tool: ToolContent }
    | { kind: "thought"; parts: Thought[] }
    | { kind: "recovery"; generation: GenerationRetryItem }
  );
export type ActivityGroup = Origin & {
  kind: "activity";
  items: ActivityItem[];
  attention?: boolean;
  matchCount?: number;
  label: string;
  phase: "Done" | "Running" | "Failed" | "Stopped" | "Retrying" | "Unknown";
  failures: number;
  total: number;
};
export type ActivityItem = Activity | IssueItem;
export type TranscriptRow = Body | IssueRow | ActivityGroup;

export function readableThought(part: Extract<PocketPart, { type: "thinking" }>) {
  if (part.thinking.trim()) return true;
  const ref = part.contentReference;
  return (
    ref?.source === "entry" && ref.encoding === "text" && !ref.previewComplete && ref.byteLength > 0
  );
}

export function transcriptRows(
  entries: PocketSnapshot["entries"],
  live: PocketSnapshot["live"] | undefined,
  reference: ConversationReference,
  retries: readonly GenerationRetryItem[] = [],
): TranscriptRow[] {
  let liveThinking = false;
  let order = 0;
  const leaves: (Body | ActivityItem)[] = [],
    tools = new Map<string, Extract<Activity, { kind: "tool" }>>();
  function tool(origin: Origin, callId: string, name: string) {
    const key = JSON.stringify([reference.sessionId, origin.source, callId]);
    let row = tools.get(key);
    if (!row) {
      row = { ...origin, key, kind: "tool", tool: { callId, name } };
      tools.set(key, row);
      leaves.push(row);
    } else if (!row.entryId && origin.entryId) row.entryId = origin.entryId;
    return row.tool;
  }
  function message(m: PocketMessage, origin: Origin) {
    if (m.role === "toolResult" && m.toolCallId) {
      const content = tool(origin, m.toolCallId, m.toolName ?? "工具");
      content.result = m;
      content.resultEntry = origin.entryId;
      if (m.isError) {
        content.errorOrder = ++order;
        content.diagnostic = toolDiagnostic(content);
      }
      return;
    }
    if (m.role !== "assistant") {
      if (m.content.length) leaves.push({ ...origin, kind: "message", message: m });
      return;
    }
    const issue = replyIssue(m);
    const finish = () => {
      if (!issue) return;
      if (origin.isLive) liveThinking = false;
      leaves.push({
        ...origin,
        key: `${origin.key}/error`,
        kind: "replyIssue",
        order: ++order,
        issue,
      });
    };
    if (typeof m.content === "string") {
      if (m.content.length || m.contentReference?.byteLength)
        leaves.push({
          ...origin,
          kind: "message",
          message: { ...m, errorMessage: undefined, errorReference: undefined },
        });
      finish();
      return;
    }
    // Preserve even intra-message boundaries between Commentary, activity and final text.
    let run: Thought[] | undefined;
    let parts: PocketPart[] = [],
      first = 0;
    const flush = () => {
      if (parts.length)
        leaves.push({
          ...origin,
          key: `${origin.key}/${first}`,
          firstPart: first,
          kind: "message",
          message: {
            ...m,
            content: parts,
            errorMessage: undefined,
            errorReference: undefined,
          },
        });
      parts = [];
    };
    for (const [index, part] of m.content.entries()) {
      if (part.type === "text" && !part.text.trim() && !part.contentReference) continue;
      if (origin.isLive) liveThinking = part.type === "thinking";
      if (part.type === "thinking" && !readableThought(part)) continue;
      if (part.type !== "thinking") run = undefined;
      if (part.type === "text" || part.type === "image") {
        if (!parts.length) first = index;
        parts.push(part);
        continue;
      }
      flush();
      if (part.type === "toolCall") tool(origin, part.id, part.name).declaration = part;
      else {
        // A provider may emit several summaries for one stretch of thinking.
        // Group only inside this message. Each original keeps its own position.
        if (!run) {
          run = [];
          leaves.push({
            ...origin,
            key: `${origin.key}/thought/${index}`,
            kind: "thought",
            parts: run,
          });
        }
        run.push({ index, part });
      }
    }
    flush();
    finish();
  }
  for (const entry of entries) {
    const origin = {
      source: entry.sourceConversationId ?? entry.conversationId,
      entryId: entry.id,
      taskId: entry.taskId,
    };
    for (const [i, m] of entry.messages.entries()) {
      message(m, { ...origin, messageIndex: i, key: `entry/${entry.id}/${i}` });
    }
    if (entry.display)
      leaves.push({
        ...origin,
        key: `display/${entry.id}`,
        kind: "display",
        display: entry.display,
      });
  }
  const liveOrigin = {
    source: reference.conversationId,
    isLive: true,
    key: `live/${entries.at(-1)?.id ?? "start"}`,
  };
  if (live?.message) message(live.message, liveOrigin);
  for (const t of live?.tools ?? [])
    tool({ ...liveOrigin, taskId: t.taskId }, t.callId, t.name).live = t;
  insertRecoveries(leaves, entries, retries, reference.conversationId);
  return groupActivities(leaves, !!live?.busy, liveThinking, liveOrigin);
}
// Place the host's single generation summary at its own failed attempt. A
// response can have no visible parts at all; in that case use its input, never
// an unrelated neighbouring error or the current draft.
function insertRecoveries(
  leaves: (Body | ActivityItem)[],
  history: PocketSnapshot["entries"],
  retries: readonly GenerationRetryItem[],
  source: string,
) {
  if (!retries.length) return;
  const positions = new Map(history.map((e, n) => [e.id, n]));
  const seen = new Set<string>();
  for (const g of retries) {
    if (seen.has(g.generationId)) continue;
    seen.add(g.generationId);
    // An ordinary first request already has its progress in the live rows.
    // A synthetic recovery here would pin a second “Running” after the input.
    if (
      !g.retries &&
      (g.state === "done" ||
        (g.state === "running" &&
          !g.actions.length &&
          !g.reason &&
          !g.truncated &&
          g.attempts.every((a) => a.trigger === "initial" && a.state === "started" && !a.reason)))
    )
      continue;
    const entries = new Map(g.attempts.filter((a) => a.entryId).map((a) => [a.entryId, a]));
    let anchor = -1,
      input = -1,
      success = -1;
    let anchorEntry: string | undefined;
    for (const [i, leaf] of leaves.entries()) {
      if (leaf.source !== source || !leaf.entryId) continue;
      if (
        leaf.entryId === g.inputEntryId &&
        leaf.kind === "message" &&
        leaf.message.role === "user"
      )
        input = i;
      const a = entries.get(leaf.entryId);
      if (!a) continue;
      if (a.state === "done") {
        if (success < 0) success = i;
        continue;
      }
      if (leaf.kind === "message" && leaf.message.role === "assistant" && a.state !== "started")
        leaf.interrupted = true;
      if (leaf.kind === "replyIssue") leaf.recovered = true;
      anchor = leaf.kind === "replyIssue" ? i : i + 1;
      anchorEntry = leaf.entryId;
    }
    if (anchor < 0 && success >= 0) {
      anchor = success;
      anchorEntry = leaves[success]!.entryId;
    }
    if (anchor < 0) {
      // Even a zero-part assistant entry is a valid location.
      const empty = [...history]
        .reverse()
        .find((e) => (e.sourceConversationId ?? e.conversationId) === source && entries.has(e.id));
      if (empty) {
        anchorEntry = empty.id;
        const pos = positions.get(empty.id)!;
        anchor = leaves.findIndex(
          (l) => l.isLive || (!!l.entryId && positions.get(l.entryId)! > pos),
        );
        if (anchor < 0) anchor = leaves.length;
      }
    }
    if (anchor < 0 && input >= 0) {
      anchor = input + 1;
      while (anchor < leaves.length) {
        const next = leaves[anchor]!;
        if (
          next.source !== source ||
          next.kind === "message" ||
          next.kind === "display" ||
          next.kind === "replyIssue"
        )
          break;
        anchor++;
      }
    }
    if (anchor < 0) continue;
    leaves.splice(anchor, 0, {
      key: "retry/" + g.generationId,
      kind: "recovery",
      generation: g,
      source,
      entryId: anchorEntry ?? g.inputEntryId,
    });
  }
}
// Similarity only affects adjacent presentation. Each occurrence keeps its own
// toolCallId or source entry and its own original-content authorization path.
function fingerprint(item: ActivityItem) {
  if (item.kind === "tool") return item.tool.diagnostic?.fingerprint;
  if (item.kind === "replyIssue" && !item.issue.stopped) return item.issue.fingerprint;
}
export function errorRuns(items: ActivityItem[]) {
  const runs: ActivityItem[][] = [];
  for (const item of items) {
    const previous = runs.at(-1);
    if (previous && similar(fingerprint(previous[0]!), fingerprint(item))) previous.push(item);
    else runs.push([item]);
  }
  return runs;
}
function groupActivities(
  leaves: (Body | ActivityItem)[],
  busy: boolean,
  liveThinking: boolean,
  liveOrigin: Origin,
): TranscriptRow[] {
  const rows: TranscriptRow[] = [];
  for (const leaf of leaves) {
    const tail = rows.at(-1);
    if (leaf.kind === "message" || leaf.kind === "display") {
      rows.push(leaf);
      continue;
    }
    const same = tail?.source === leaf.source;
    const last = tail?.kind === "activity" ? tail.items.at(-1) : undefined;
    const stopped = last?.kind === "replyIssue" && last.issue.stopped && !last.recovered;
    // Internal generation/execution task IDs do not divide a reading segment.
    // Each item retains its task and original-content identity after grouping.
    if (same && tail?.kind === "activity" && !stopped) {
      tail.items.push(leaf);
    } else if (leaf.kind === "replyIssue" && !leaf.recovered) {
      if (same && tail?.kind === "replyIssue" && similar(fingerprint(tail), fingerprint(leaf))) {
        tail.occurrences.push(leaf);
      } else rows.push({ ...leaf, occurrences: [leaf] });
    } else rows.push(activityGroup(leaf, [leaf]));
  }
  const tail = rows.at(-1);
  if (busy && liveThinking && (tail?.kind !== "activity" || tail.source !== liveOrigin.source)) {
    rows.push(activityGroup({ ...liveOrigin, key: `${liveOrigin.key}/thinking` }, []));
  }
  for (const row of rows)
    if (row.kind === "activity")
      summarize(row, busy && row === rows.at(-1) && row.source === liveOrigin.source, liveThinking);
  return rows;
}
function activityGroup(origin: Origin, items: ActivityItem[]): ActivityGroup {
  return {
    ...origin,
    kind: "activity",
    key: `activity/${origin.key}`,
    items,
    label: "",
    phase: "Done",
    failures: 0,
    total: 0,
  };
}
function activeAction(calls: Extract<Activity, { kind: "tool" }>[], liveThinking: boolean) {
  let action: string;
  const running = calls.filter((x) => !x.tool.result && x.tool.live?.status === "running");
  if (running.length)
    action = running
      .map((x) => x.tool.name)
      .filter((x, i, a) => a.indexOf(x) === i)
      .join(" + ");
  else if (liveThinking) action = "thinking";
  else if (calls.some((x) => !x.tool.result && x.tool.live?.status === "pending"))
    action = "waiting for tool";
  else action = "waiting for update";
  return action;
}
function summarize(row: ActivityGroup, active: boolean, liveThinking: boolean) {
  const calls = row.items.filter((x) => x.kind === "tool");
  const thoughts = row.items.filter((x) => x.kind === "thought").length;
  const records = row.items.filter((x) => x.kind === "recovery");
  const retryCount = records.reduce((sum, x) => sum + x.generation.retries, 0);
  const recovery =
    records.find((x) => x.generation.state === "waiting" || x.generation.state === "running")
      ?.generation ?? records.at(-1)?.generation;
  const modelErrors = row.items.filter(
    (x) => x.kind === "replyIssue" && !x.issue.stopped && !x.recovered,
  ).length;
  const toolErrors = calls.filter((x) => x.tool.result?.isError).length;
  const last = row.items.at(-1);
  const terminal = last?.kind === "replyIssue" && !last.recovered ? last.issue : undefined;
  const running =
    recovery?.state === "running" ||
    (active && (!recovery || recovery.state === "done") && !terminal?.stopped);
  row.attention = toolErrors + modelErrors > 0;
  row.failures = toolErrors;
  row.total = row.items.length;
  if (terminal && !running) row.phase = terminal.stopped ? "Stopped" : "Failed";
  else if (recovery?.state === "waiting") row.phase = "Retrying";
  else if (recovery?.state === "unknown") row.phase = "Unknown";
  else if (recovery?.state === "failed" || recovery?.state === "exhausted") row.phase = "Failed";
  else if (recovery?.state === "stopped") row.phase = "Stopped";
  else if (running) row.phase = "Running";
  const counts: string[] = [];
  for (const [n, label] of [
    [thoughts, "thought"],
    [calls.length, "tool call"],
    [retryCount, "retry"],
    [toolErrors, "tool error"],
    [modelErrors, "model error"],
  ] as const)
    if (n)
      counts.push(`${n} ${label === "retry" && n > 1 ? "retries" : label + (n === 1 ? "" : "s")}`);
  if (running && !recovery)
    counts.push(latestError(row.items) ?? activeAction(calls, liveThinking));
  row.label = row.phase + (counts.length ? ` (${counts.join(", ")})` : "");
}
function latestError(items: ActivityItem[]) {
  // Result order (parallel tools may finish in reverse), never declaration order.
  const events = items
    .flatMap((x): { order: number; label: string; fp?: Fingerprint }[] => {
      if (x.kind === "replyIssue" && !x.issue.stopped)
        return [{ order: x.order, label: modelLabel(x.issue), fp: fingerprint(x) }];
      if (x.kind === "tool" && x.tool.diagnostic)
        return [
          {
            order: x.tool.errorOrder!,
            label: x.tool.diagnostic.label,
            fp: fingerprint(x),
          },
        ];
      return [];
    })
    .sort((a, b) => a.order - b.order);
  let first = events[0],
    count = 0;
  for (const event of events) {
    if (!similar(first?.fp, event.fp)) {
      first = event;
      count = 0;
    }
    count++;
  }
  const latest = events.at(-1);
  if (!latest) return;
  return count > 1 ? `${latest.label} ×${count}` : latest.label;
}
function messageText(message: PocketMessage) {
  return [
    message.errorMessage ?? "",
    typeof message.content === "string"
      ? message.content
      : message.content
          .map((part) => {
            switch (part.type) {
              case "text":
                return part.text;
              case "thinking":
                return part.thinking;
              case "image":
                return part.mimeType;
              case "toolCall":
                return JSON.stringify(part.arguments);
              default:
                return "";
            }
          })
          .join("\n"),
  ].join("\n");
}
export function preview(row: Body | ActivityItem): string {
  if (row.kind === "replyIssue") {
    const { title, reason, http, hint, detail } = row.issue;
    return [title, reason, http && `HTTP ${http}`, hint, detail].filter(Boolean).join("\n");
  }
  if (row.kind === "recovery") return row.generation.reason ?? "";
  if (row.kind === "thought") return row.parts.map(({ part }) => part.thinking).join("\n");
  if (row.kind === "display") return row.display.text;
  if (row.kind === "message") return messageText(row.message);
  return [
    row.tool.name,
    row.tool.declaration ? JSON.stringify(row.tool.declaration.arguments) : "",
    row.tool.result ? messageText(row.tool.result) : "",
    row.tool.live?.output ?? "",
  ].join("\n");
}
export function matchRows(rows: TranscriptRow[], query: string): TranscriptRow[] {
  const needle = query.toLocaleLowerCase();
  if (!needle) return rows;
  const matches = (row: Body | ActivityItem) => preview(row).toLocaleLowerCase().includes(needle);
  const out: TranscriptRow[] = [];
  for (const row of rows) {
    if (row.kind === "activity") {
      const items = row.items.filter(matches);
      const matchCount = items.length;
      if (matchCount) out.push({ ...row, items, matchCount });
      else if (
        `${row.label} ${row.attention ? "Needs attention!" : ""}`
          .toLocaleLowerCase()
          .includes(needle)
      )
        out.push({ ...row, matchCount: 1 });
    } else if (row.kind === "replyIssue") {
      const occurrences = row.occurrences.filter(matches);
      if (occurrences.length) out.push({ ...occurrences[0]!, occurrences });
    } else if (matches(row)) out.push(row);
  }
  return out;
}
