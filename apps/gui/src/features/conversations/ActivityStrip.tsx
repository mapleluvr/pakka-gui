import type { AgentRef } from "@pakka/client/pocket";
import { RetryControls, RetryTrace } from "./retry/RetryControls.js";
import type { RetryView } from "./retry/service.js";
import { sourceActions, type SourceAction } from "./notebook/source-actions.js";
import { useState, type ReactNode } from "react";
import { Button } from "@astryxdesign/core/Button";
import { MoreMenu } from "@astryxdesign/core/MoreMenu";
import { errorRuns, type ActivityGroup, type ActivityItem, type IssueItem } from "./transcript.js";
import { ErrorRun } from "./ErrorRun.js";
import { ReplyIssueCard } from "./ReplyIssueCard.js";
import { Thinking, ToolCard } from "./ToolCard.js";
import { toolProgress } from "./tool-presentation.js";
import type { ContentBindings } from "./TextContent.js";
import { UiIcon } from "@pakka/webui-sdk/icons";
import { useDisclosure, useLastSync } from "./ReadingState.js";

export function ActivityStrip({
  group,
  reveal,
  retryTarget,
  retry,
  onFork,
  onSource,
  filtering,
  ...bindings
}: ContentBindings & {
  group: ActivityGroup;
  reveal?: string;
  retryTarget?: AgentRef;
  retry: RetryView;
  onSource?: SourceAction;
  onFork?(entryId: string): void;
  filtering: boolean;
}) {
  const [open, setOpen] = useDisclosure(group.key, group.items);
  const [limit, setLimit] = useState(() =>
    Math.max(16, group.items.findIndex((i) => i.key === reveal) + 1),
  );
  function menu(entryId?: string, sourceItems: ReturnType<typeof sourceActions> = []) {
    if ((!entryId || !onFork) && !sourceItems.length) return;
    return (
      <MoreMenu
        label="消息操作"
        icon={<UiIcon name="more" />}
        alignment="end"
        items={[
          ...sourceItems,
          ...(onFork && entryId
            ? [
                {
                  label: "从这里分叉",
                  onClick: () => onFork(entryId),
                },
              ]
            : []),
        ]}
      />
    );
  }
  // Keep diagnostics with the exact attempt, including while a retry is in
  // flight. Unmatched failures and tool errors keep their own cards.
  const traces = group.items.filter((row) => row.kind === "recovery");
  // Surface only the last failure of an unfinished generation. Earlier
  // attempts and recovered failures remain in their per-attempt disclosures.
  const failures = new Set<IssueItem>();
  for (const row of traces) {
    const generation = row.generation;
    if (!["unknown", "failed", "exhausted"].includes(generation.state)) continue;
    const last = generation.attempts.at(-1);
    if (!last?.entryId || last.state === "done" || last.state === "started") continue;
    const issue = group.items.find(
      (item): item is IssueItem =>
        item.kind === "replyIssue" && item.recovered === true && item.entryId === last.entryId,
    );
    if (issue) failures.add(issue);
  }
  const recovered = new Map<string, IssueItem[]>();
  const folded = new Set(failures);
  if (open)
    for (const row of traces) {
      const sources = new Set(
        row.generation.attempts.filter((a) => a.state === "failed").map((a) => a.entryId),
      );
      const issues = group.items.filter(
        (i): i is IssueItem =>
          i.kind === "replyIssue" &&
          !!i.entryId &&
          !!i.recovered &&
          !failures.has(i) &&
          sources.has(i.entryId),
      );
      for (const issue of issues) folded.add(issue);
      recovered.set(row.key, issues);
    }
  function render(item: ActivityItem): ReactNode {
    if (item.kind === "recovery") {
      const records = traces.map((t) => (
        <RetryTrace
          key={t.key}
          item={t.generation}
          diagnostics={recovered.get(t.key)}
          render={render}
        />
      ));
      return traces.length === 1 ? (
        records
      ) : (
        <details className="retry-batch">
          <summary>
            <UiIcon name="chevron" className="activity-chevron" />
            重试记录 · {traces.length} 组
          </summary>
          {records}
        </details>
      );
    }
    if (item.kind === "replyIssue")
      return (
        <ReplyIssueCard
          issue={item.issue}
          summarized={group.phase === "Failed" && failures.has(item)}
          identity={item.key}
          actions={menu(item.entryId)}
          {...bindings}
        />
      );
    return item.kind === "tool" ? (
      <ToolCard
        tool={item.tool}
        assembling={!!item.isLive && !item.tool.live && !item.tool.result}
        identity={item.key}
        source={item.source}
        actions={menu(
          item.entryId,
          sourceActions(item.tool.result, bindings.conversation, onSource),
        )}
        {...bindings}
      />
    ) : (
      <Thinking parts={item.parts} identity={item.key} actions={menu(item.entryId)} {...bindings} />
    );
  }
  const runs = open
    ? errorRuns(
        group.items.filter((i) =>
          i.kind === "recovery" ? i === traces[0] : i.kind !== "replyIssue" || !folded.has(i),
        ),
      )
    : [];
  let progress: string | undefined;
  if (!open && group.phase === "Running") {
    for (let i = group.items.length - 1; i >= 0; i--) {
      const item = group.items[i]!;
      if (item.kind !== "tool" || (!item.isLive && !item.tool.live)) continue;
      const line = toolProgress(item.tool);
      if (line) {
        progress = item.tool.live ? line : "参数 · " + line;
        break;
      }
    }
  }
  const last = useLastSync();
  const stale = last !== null && (group.phase === "Running" || group.phase === "Retrying");
  const label = stale
    ? "上次状态：" +
      group.label +
      (last
        ? " · " + new Date(last).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
        : " · 同步时间未知")
    : group.label;
  const phaseIcon = {
    Running: "spinner",
    Retrying: "spinner",
    Unknown: "error",
    Done: "check",
    Failed: "error",
    Stopped: "stop",
  } as const;
  const mark = !stale && <UiIcon name={phaseIcon[group.phase]} className="activity-mark" />;
  if (!group.items.length)
    return (
      <div className="activity-strip activity-indicator" data-running data-phase={group.phase}>
        {mark}
        {label}
      </div>
    );
  return (
    <>
      <details
        className="activity-strip"
        data-phase={group.phase}
        data-running={(!stale && group.phase === "Running") || undefined}
        open={open}
        onToggle={(e) => setOpen(e.currentTarget.open)}
      >
        <summary>
          <UiIcon name="chevron" className="activity-chevron" />
          {mark}
          <span>
            {label}
            {progress && <bdi className="tool-progress">{progress}</bdi>}
            {group.attention && <strong className="activity-attention">Needs attention!</strong>}
            {filtering && <small> · 匹配 {group.matchCount ?? group.items.length} 项</small>}
          </span>
        </summary>
        {open && (
          <div className="activity-tree">
            {runs.slice(0, limit).map((items) => (
              <ErrorRun key={items[0]!.key} items={items} render={render} />
            ))}
            {runs.length > limit && (
              <Button
                variant="ghost"
                label={`显示更多活动（剩余 ${runs.length - limit} 项）`}
                onClick={() => setLimit((n) => n + 16)}
              />
            )}
          </div>
        )}
      </details>
      {Array.from(failures, (i) => (
        <div key={i.key}>{render(i)}</div>
      ))}
      {last === null &&
        retryTarget &&
        group.items.map(
          (i) =>
            i.kind === "recovery" && (
              <RetryControls
                key={i.key}
                {...bindings}
                target={retryTarget}
                view={retry}
                item={i.generation}
              />
            ),
        )}
    </>
  );
}
