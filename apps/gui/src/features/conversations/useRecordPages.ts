import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { PocketSnapshot } from "@pakka/protocol/pocket";
import { useRetries } from "./retry/service.js";
import type { AgentRef } from "@pakka/client/pocket";
import type { ContentBindings } from "./TextContent.js";
import { requestSignal } from "../../integrations/pakka/connection.js";
import { readDenied } from "./answer-read.js";
import { useWithdraw } from "./ReadingState.js";
import {
  hitRow,
  joinPages,
  pageOf,
  readRecord,
  type HistoryHit,
  type Page,
  type Mark,
  type Match,
} from "./record-pages.js";
import { transcriptRows } from "./transcript.js";
import type { Anchor } from "./TranscriptWindow.js";

import {
  advanceRange,
  fitRange,
  observeTail,
  throughTail,
  segment,
  type ReadingReturn,
  type Ranges,
} from "./retained-history.js";

const noTimes = new Map<string, number | null>();
export function useRecordPages(
  bindings: ContentBindings,
  latest: Page["entries"],
  boundary: string | undefined,
  live: PocketSnapshot["live"] | undefined,
  revision: number,
  located: object | null,
  scroll: RefObject<HTMLElement | null>,
  recovery: ReadingReturn,
  retryTarget?: AgentRef,
  connected = false,
) {
  const { ui, conversation, connection } = bindings;
  const withdraw = useWithdraw();
  const windows = connection.serviceFeatures.includes("resource.window");
  const [span, setSpan] = useState<Ranges>(() => ({ tail: segment(latest, boundary) }));
  const reading = useRef(false);
  const [viewId, setViewId] = useState<string>();
  function viewport(pinned: boolean, id?: string) {
    reading.current = pinned;
    if (id !== viewId) setViewId(id);
  }
  const [mark, setMark] = useState<Mark>();
  const [busy, setBusy] = useState<"older" | "newer">();
  const [notice, setNotice] = useState("");
  const [forwardFailed, setForwardFailed] = useState(false);
  const [times, setTimes] = useState<Page["times"]>(noTimes);
  const [move, setMove] = useState<Anchor>();
  const capture = useRef<() => Anchor | undefined>(null);
  const back = useRef<{ page: Page; detached: boolean; anchor?: Anchor }>(null);
  const departure = useRef<Anchor | undefined>(undefined);
  function beginSearch() {
    // On a narrow display the search panel changes the grid, clamping
    // scrollTop at the end. Record the row before that first reflow.
    departure.current = capture.current?.();
  }
  const task = useRef<AbortController>(null);
  const last = latest.at(-1)?.id;
  const previous = useRef({ entries: latest, boundary });
  const current =
    latest === previous.current.entries && boundary === previous.current.boundary
      ? span
      : observeTail(span, segment(latest, boundary, times), reading.current, windows);
  useLayoutEffect(() => {
    previous.current = { entries: latest, boundary };
    if (current !== span) setSpan(current);
  }, [current, span, latest, boundary]);
  const page = useMemo(() => {
    if (current.context) return current.context;
    if (!times.size) return current.tail;
    return { ...current.tail, times: new Map([...current.tail.times, ...times]) };
  }, [current, times]);
  const active = current.context ? undefined : live;
  // The service includes the current generation on every query. Inspect a
  // bounded neighbourhood of the reader plus the tail, not every cached page.
  const ids = useMemo(() => {
    const entries = page.entries;
    const start = viewId ? entries.findIndex((e) => e.id === viewId) : -1;
    const end = Math.max(0, entries.length - 64);
    const base = Math.max(0, Math.floor(start / 32) * 32 - 16);
    const nearby = start >= 0 && start < end ? entries.slice(base, Math.min(base + 64, end)) : [];
    return [...nearby, ...entries.slice(end)]
      .filter(
        (e) => !e.sourceConversationId || e.sourceConversationId === conversation.conversationId,
      )
      .map((e) => e.id);
  }, [page.entries, viewId, conversation]);
  const retry = useRetries(
    bindings,
    retryTarget,
    ids,
    JSON.stringify([active?.busy, active?.message?.stopReason, revision]),
    connected && !current.context && !mark,
  );
  const rows = useMemo(
    () => transcriptRows(page.entries, active, conversation, retry.snapshot.items),
    [page.entries, active, conversation, retry.snapshot.items],
  );
  const ref = useRef({ page, current, viewId });
  useLayoutEffect(() => {
    ref.current = { page, current, viewId };
  }, [page, current, viewId]);
  useEffect(() => {
    if (!windows || !last || !scroll.current?.getClientRects().length) return;
    // Only enrich metadata. Live bytes and permissions still come from the observation.
    const c = new AbortController();
    const timer = setTimeout(() => {
      if (document.hidden || !scroll.current?.getClientRects().length) return;
      void readRecord(
        bindings,
        { op: "resource.window", reference: conversation, limit: 32 },
        c.signal,
      ).then(
        (result) => {
          if (!c.signal.aborted && result.status === "ok" && result.entries.at(-1)?.id === last)
            setTimes(pageOf(result).times);
        },
        (err) => {
          if (!c.signal.aborted && readDenied(err)) withdraw?.();
        },
      );
    }, 400);
    return () => {
      c.abort();
      clearTimeout(timer);
    };
  }, [conversation, connection, ui, last, windows, withdraw, scroll]);

  function stop() {
    task.current?.abort();
    task.current = null;
    setBusy(undefined);
    setNotice("");
    setForwardFailed(false);
  }
  function reset() {
    stop();
    setSpan((s) => ({ tail: s.tail }));
    setMark(undefined);
    setMove(undefined);
    back.current = null;
  }
  useLayoutEffect(() => {
    if (revision || located) reset();
    const viewport = scroll.current;
    if (!viewport) return;
    const visibility = () => {
      if (document.hidden || !viewport.getClientRects().length) stop();
    };
    const resize = new ResizeObserver(visibility);
    resize.observe(viewport);
    document.addEventListener("visibilitychange", visibility);
    return () => {
      task.current?.abort();
      task.current = null;
      resize.disconnect();
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [revision, located, ui, connection, conversation, scroll]);
  const binding =
    retryTarget && JSON.stringify([connection.nodeId, connection.person.id, retryTarget]);
  useLayoutEffect(() => {
    recovery.capture = () => {
      if (!binding || !reading.current) return;
      const anchor = capture.current?.();
      const item = anchor && rows.find((r) => r.key === anchor.key);
      if (anchor && item?.entryId && !item.isLive) return { anchor, entry: item.entryId, binding };
    };
    return () => {
      delete recovery.capture;
    };
  }, [binding, recovery, rows]);
  useLayoutEffect(() => {
    const saved = recovery.place;
    if (!connected || !saved || !binding) return;
    delete recovery.place;
    if (binding !== saved.binding) return;
    if (ref.current.current.tail.entries.some((e) => e.id === saved.entry)) {
      setMove(saved.anchor);
      return;
    }
    const viewport = scroll.current;
    if (
      !windows ||
      !viewport ||
      task.current ||
      document.hidden ||
      !viewport.getClientRects().length
    )
      return;
    const c = new AbortController();
    task.current = c;
    // The same gesture can request the next page. Yield the slot now, even
    // when the transport takes time to acknowledge the cancellation.
    const cancel = () => {
      c.abort();
      release();
    };
    const events = ["wheel", "touchstart", "keydown", "pointerdown"];
    const release = () => {
      for (const name of events) viewport.removeEventListener(name, cancel, true);
      if (task.current === c) task.current = null;
    };
    for (const name of events)
      viewport.addEventListener(name, cancel, { capture: true, passive: true });
    void readRecord(
      bindings,
      {
        op: "resource.window",
        direction: "around",
        anchor: saved.entry,
        limit: 32,
        reference: conversation,
      },
      c.signal,
    )
      .then((result) => {
        if (c.signal.aborted) return;
        if (result.status !== "ok" || !result.entries.some((e) => e.id === saved.entry))
          throw Error("阅读位置不可用");
        const context = pageOf(result);
        if (
          !transcriptRows(context.entries, undefined, conversation).some(
            (r) => r.key === saved.anchor.key,
          )
        )
          throw Error("原行已改变");
        setSpan((s) => ({ ...s, context }));
        setMove(saved.anchor);
      })
      .catch((err) => {
        if (c.signal.aborted) return;
        if (readDenied(err)) withdraw?.();
        else setNotice("已重新连接，暂时无法恢复原阅读位置。");
      })
      .finally(release);
    return cancel;
  }, [connected, binding, recovery, conversation, windows, scroll, withdraw]);
  async function fetchPage(
    direction: "older" | "newer",
    anchor: string,
    signal: AbortSignal,
  ): Promise<Page> {
    if (windows) {
      const result = await readRecord(
        bindings,
        { op: "resource.window", reference: conversation, direction, anchor, limit: 32 },
        signal,
      );
      if (result.status !== "ok") throw Error("原边界已变化");
      return pageOf(result);
    }
    if (direction !== "older") throw Error("当前主机只能补读早页");
    const result = await connection.services.request(
      {
        op: "resource.history",
        reference: conversation,
        options: { beforeEntryId: anchor, limit: 32, maxBytes: 131072 },
      },
      { signal },
    );
    const p = result.history.status === "loaded" ? result.history.snapshot : result.history.page;
    return segment(p.entries, p.entriesTruncated ? p.olderBeforeId : undefined);
  }
  // A page that used to be final can acquire successors while the reader is away.
  const forward = current.context && (page.newer ?? page.entries.at(-1)?.id);
  async function extend(direction: "older" | "newer") {
    if (connection.operationSignal?.aborted) return;
    const earlier = direction === "older";
    const anchor = earlier ? page.older : forward;
    if (!anchor || task.current || !scroll.current?.getClientRects().length) return;
    const c = new AbortController();
    task.current = c;
    const signal = AbortSignal.any([
      requestSignal(ui.signal, connection),
      c.signal,
      AbortSignal.timeout(15000),
    ]);
    setBusy(direction);
    setNotice("");
    setForwardFailed(false);
    try {
      // Never fetch a retained successor. If we must cross a gap, recheck
      // against the observation and reading position at *completion*.
      const cached = !earlier && throughTail(page, current.tail);
      const part = cached ? undefined : await fetchPage(direction, anchor, signal);
      signal.throwIfAborted();
      const { page: now, current: view, viewId: visible } = ref.current;
      if (
        current.context !== view.context ||
        (earlier && now.older !== anchor) ||
        (part && !part.entries.length)
      )
        throw Error("历史边界已变化");
      const position = capture.current?.();
      const merged = !part ? now : earlier ? joinPages(part, now) : joinPages(now, part);
      const joined = cached || (!earlier && throughTail(merged, view.tail));
      if (joined) {
        setSpan(advanceRange(view, joined, anchor, visible, windows));
      } else {
        const bounded = fitRange(merged, direction, windows);
        if (view.context || !earlier || bounded !== merged) setSpan({ ...view, context: bounded });
        else setSpan({ tail: bounded });
      }
      if (position) setMove(position);
    } catch (err) {
      if (!c.signal.aborted) {
        if (readDenied(err)) withdraw?.();
        else if (!earlier) setForwardFailed(true);
        else setNotice("暂时无法接上这段历史。请重试或刷新对话记录。");
      }
    } finally {
      if (task.current === c) {
        task.current = null;
        setBusy(undefined);
      }
    }
  }
  function approach(direction: "older" | "newer") {
    if (!document.hidden && !busy && (direction === "older" ? !notice : !forwardFailed))
      void extend(direction);
  }

  function focus(match: Mark, context?: Page) {
    stop();
    if (!back.current)
      back.current = {
        page,
        detached: !!current.context,
        anchor: departure.current ?? capture.current?.(),
      };
    if (context) setSpan((latest) => ({ ...latest, context }));
    setMark(match);
    setMove({ key: match.key, offset: 0 });
  }
  async function locate(hit: HistoryHit & Match, version: string, signal: AbortSignal) {
    let context: Page | undefined;
    if (windows) {
      const result = await readRecord(
        bindings,
        {
          op: "resource.window",
          reference: conversation,
          anchor: hit.entryId,
          direction: "around",
          version,
          limit: 32,
        },
        signal,
      );
      if (result.status === "changed" || result.version !== version)
        return "记录已变化，请重新搜索。";
      if (result.status !== "ok") return "原记录已不可用。";
      context = pageOf(result);
    }
    const row = hitRow(
      context ? transcriptRows(context.entries, undefined, conversation) : rows,
      hit,
    );
    if (!row) return windows ? "未能核实原位置。" : "该主机只支持在已载入的记录中定位。";
    signal.throwIfAborted();
    focus({ ...hit, hit, key: row.key }, context);
  }
  function restore() {
    const saved = back.current;
    if (!saved) return;
    // Keep the reconciled rolling tail even when it advanced under a search window.
    stop();
    const inTail = current.tail.entries.some((e) => e.id === saved.page.entries[0]?.id);
    const keep = saved.detached || !inTail;
    setSpan({
      tail: current.tail,
      context: keep
        ? {
            ...saved.page,
            newer:
              saved.page.newer ??
              (windows && !saved.detached ? saved.page.entries.at(-1)?.id : undefined),
          }
        : undefined,
    });
    setMove(saved.anchor);
    setMark(undefined);
    back.current = null;
  }
  // Retry evidence may join the matched part into a different activity
  // after the history window arrives. Follow its exact source, not the old row.
  const matchKey = mark?.hit ? hitRow(rows, mark.hit)?.key : mark?.key;
  const destination = useMemo(
    () => (move && move.key === mark?.key && matchKey ? { ...move, key: matchKey } : move),
    [move, mark?.key, matchKey],
  );
  return {
    page,
    active,
    rows,
    retry,
    viewport,
    capture,
    mark: mark && matchKey ? { ...mark, key: matchKey } : undefined,
    move: destination,
    focus,
    beginSearch,
    locate,
    restore,
    reset,
    stop,
    busy,
    extend,
    approach,
    forwardFailed,
    notice,
    detached: !!current.context,
  };
}
