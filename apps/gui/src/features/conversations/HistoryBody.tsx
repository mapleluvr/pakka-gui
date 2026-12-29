import { LocatedContent } from "./notebook/LocatedContent.js";
import { sourceActions, type EntryRef, type SourceAction } from "./notebook/source-actions.js";
import { useLayoutEffect, useMemo, useState, type RefObject } from "react";
import { RecordSearch, FocusQuote } from "./RecordSearch.js";
import { useRecordPages } from "./useRecordPages.js";
import { dateLabel, rowTime, timeLabel } from "./record-pages.js";
import { Button } from "@astryxdesign/core/Button";
import "./records.css";
import type { ConversationInputHistory } from "@pakka/protocol/webui";
import { inlineInputStatus, inputStatus, ownEntryStatuses } from "./input-labels.js";
import { MoreMenu } from "@astryxdesign/core/MoreMenu";
import { MoreIcon, ReadingIcon } from "./ReadingIcons.js";

import type { PocketSnapshot } from "@pakka/protocol/pocket";
import { TextContent, type ContentBindings } from "./TextContent.js";
import { ErrorRun } from "./ErrorRun.js";
import { ReplyIssueCard } from "./ReplyIssueCard.js";
import { ActivityStrip } from "./ActivityStrip.js";
import { MessageBody } from "./ToolCard.js";

import { TranscriptWindow } from "./TranscriptWindow.js";

export function HistoryBody({
  onSource,
  located,
  clearLocated,
  entries: recent,
  boundary,
  exitOlder,
  canStart,
  inputs,
  processingLive,
  live,
  onFork,
  scroll,
  controls,
  searchTarget,
  followRevision,
  ...bindings
}: ContentBindings & {
  followRevision: number;
  scroll: RefObject<HTMLElement | null>;
  controls?: HTMLElement | null;
  searchTarget?: HTMLElement | null;
  onSource?: SourceAction;
  located: EntryRef | null;
  clearLocated: () => void;
  entries: PocketSnapshot["entries"];
  boundary?: string;
  exitOlder?(): void;
  canStart: boolean;
  inputs: ConversationInputHistory | null;
  processingLive: boolean;
  live?: PocketSnapshot["live"];
  onFork?(entryId: string): void;
}) {
  const [searchOpen, setSearchOpen] = useState(false);
  const records = useRecordPages(bindings, recent, boundary, live, followRevision, located, scroll);
  const { page, rows, mark } = records;
  const entries = page.entries;
  useLayoutEffect(() => {
    if (followRevision || located) setSearchOpen(false);
  }, [followRevision, located]);
  const dates = useMemo(() => {
    const labels = new Map<string, { date?: string; time: string; timestamp: number }>();
    let day = "";
    const seen = new Set<string>();
    for (const row of rows) {
      if (!row.entryId || seen.has(row.entryId)) continue;
      const timestamp = rowTime(row, page.times);
      if (timestamp == null) continue;
      const date = dateLabel(timestamp);
      labels.set(row.key, {
        timestamp,
        time: timeLabel(timestamp),
        date: date !== day ? date : undefined,
      });
      seen.add(row.entryId);
      day = date;
    }
    return labels;
  }, [rows, page.times]);
  // One live reply may contain several text fragments separated by tools or thought.
  // Derive the active fragment before filtering; an older search hit cannot take over.
  const tail = rows.at(-1);
  const streaming =
    processingLive &&
    !records.detached &&
    tail?.kind === "message" &&
    tail.isLive &&
    tail.message.role === "assistant"
      ? tail.key
      : undefined;
  const statusByEntry = useMemo(
    () => ownEntryStatuses(entries, inputs, bindings.connection.person.id, bindings.conversation),
    [inputs, entries, bindings.connection.person.id, bindings.conversation],
  );

  const destination = useMemo(
    () =>
      located
        ? rows.find((row) =>
            row.kind === "message"
              ? typeof row.message.content === "string"
                ? row.message.contentReference?.id === located.content.id
                : row.message.content.some((p) => p.contentReference?.id === located.content.id)
              : row.kind === "activity" &&
                row.items.some(
                  (item) =>
                    item.kind === "tool" &&
                    item.tool.callId === located.content.callId &&
                    item.tool.result &&
                    (typeof item.tool.result.content === "string"
                      ? item.tool.result.contentReference?.id === located.content.id
                      : item.tool.result.content.some(
                          (p) => p.contentReference?.id === located.content.id,
                        )),
                ),
          )?.key
        : null,
    [located, rows],
  );
  function turn(direction: "older" | "newer") {
    const pending = records.busy === direction;
    return (
      <div className={"history-" + direction}>
        <Button
          variant="ghost"
          label={pending ? "取消读取" : direction === "older" ? "载入更早记录" : "载入后续记录"}
          isDisabled={!!records.busy && !pending}
          onClick={() => (pending ? records.stop() : void records.extend(direction))}
        />
      </div>
    );
  }
  return (
    <div className="transcript">
      {searchTarget && (
        <RecordSearch
          searchTarget={searchTarget}
          records={records}
          bindings={bindings}
          open={searchOpen}
          toggle={setSearchOpen}
        />
      )}
      {page.older && turn("older")}
      {records.notice && <p role="status">{records.notice}</p>}
      {page.gaps > 0 && <p className="record-note">此段有 {page.gaps} 条记录未能完整显示。</p>}
      {!rows.length && canStart && followRevision === 0 && (
        <div className="conversation-start">
          <strong>从一条消息开始</strong>
          <p>在下方输入任务，按 Enter 发送。</p>
        </div>
      )}
      {!rows.length && !canStart && <p className="muted">此页还没有保存的内容。</p>}
      <span className="visually-hidden" role="status">
        {streaming && "助手正在回复"}
      </span>
      <TranscriptWindow
        locateKey={destination}
        searchOpen={searchOpen}
        capture={records.capture}
        move={records.move}
        back={mark ? records.restore : undefined}
        latest={exitOlder ?? (records.detached || mark ? records.reset : undefined)}
        followRevision={followRevision}
        scroll={scroll}
        controls={controls}
        rows={rows}
        render={(row) => {
          const when = dates.get(row.key);
          const clock = when ? (
            <time
              className="record-time"
              dateTime={new Date(when.timestamp).toISOString()}
              title={new Date(when.timestamp).toLocaleString()}
            >
              {when.time}
            </time>
          ) : null;
          const status =
            row.kind === "message" &&
            row.message.role === "user" &&
            row.source === bindings.conversation.conversationId &&
            row.entryId
              ? statusByEntry.get(row.entryId)
              : null;
          const userLabel = status ? "你" : "用户";
          const signal = inlineInputStatus(status, processingLive);
          const forkMenu = (
            entryId?: string,
            sourceItems: ReturnType<typeof sourceActions> = [],
          ) =>
            (onFork && entryId) || sourceItems.length ? (
              <MoreMenu
                label="消息操作"
                icon={<MoreIcon />}
                alignment="end"
                items={[
                  ...sourceItems,
                  ...(onFork && entryId
                    ? [{ label: "从这里分叉", onClick: () => onFork(entryId) }]
                    : []),
                ]}
              />
            ) : undefined;
          const menu = forkMenu(
            row.entryId,
            row.kind === "message"
              ? sourceActions(row.message, bindings.conversation, onSource)
              : [],
          );
          return (
            <section className="history-entry" data-live={row.isLive || undefined}>
              {when?.date && <div className="record-date">{when.date}</div>}
              {mark?.key === row.key && (
                <FocusQuote key={JSON.stringify(mark)} item={mark} bindings={bindings} />
              )}
              {row.kind !== "message" && clock}
              {located && destination === row.key && (
                <LocatedContent
                  key={located.content.id}
                  source={located}
                  bindings={bindings}
                  back={clearLocated}
                />
              )}
              {row.source !== bindings.conversation.conversationId && (
                <p className="muted identifier">来自分叉源 Conversation {row.source}</p>
              )}
              {row.kind === "replyIssue" && (
                <ErrorRun
                  items={row.occurrences}
                  render={(item) =>
                    item.kind === "replyIssue" && (
                      <ReplyIssueCard
                        issue={item.issue}
                        identity={item.key}
                        actions={forkMenu(item.entryId)}
                        {...bindings}
                      />
                    )
                  }
                />
              )}
              {row.kind === "activity" && (
                <ActivityStrip
                  group={row}
                  onSource={onSource}
                  onFork={onFork}
                  filtering={false}
                  {...bindings}
                />
              )}
              {row.kind === "display" && (
                <div className="message display">
                  <TextContent
                    compact
                    extraActions={menu}
                    text={row.display.text}
                    reference={row.display.contentReference}
                    {...bindings}
                  />
                </div>
              )}
              {row.kind === "message" && (
                <div
                  className={`message message-${row.message.role}`}
                  data-streaming={row.key === streaming || undefined}
                >
                  <MessageBody
                    heading={
                      <>
                        {row.message.role === "user" ? userLabel : "助手"}
                        {clock}
                        {signal && (
                          <span className="message-input-status" data-state={signal}>
                            {signal === "processing" ? (
                              <>
                                <ReadingIcon name="processing" />
                                处理中
                              </>
                            ) : (
                              inputStatus[signal]
                            )}
                          </span>
                        )}
                      </>
                    }
                    extraActions={menu}
                    message={row.message}
                    identity={row.key}
                    {...bindings}
                  />
                </div>
              )}
            </section>
          );
        }}
      />
      {page.newer && turn("newer")}
    </div>
  );
}
