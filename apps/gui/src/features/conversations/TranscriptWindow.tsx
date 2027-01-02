import {
  useLayoutEffect,
  useEffectEvent,
  useCallback,
  useContext,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { defaultRangeExtractor, useVirtualizer } from "@tanstack/react-virtual";
import type { TranscriptRow } from "./transcript.js";
import { AnswerStream } from "./figures/stream.js";
import { BodySettled, useLastSync } from "./ReadingState.js";
import { ReadingIcon } from "./ReadingIcons.js";
import { createPortal } from "react-dom";

export type Anchor = {
  key: string;
  offset: number;
  member?: string;
  inner?: number;
  content?: number;
};
function rowIndex(target: Anchor, rows: readonly TranscriptRow[], keys: readonly string[]) {
  if (target.member) {
    const group = rows.findIndex(
      (row) => row.kind === "activity" && row.items.some((item) => item.key === target.member),
    );
    if (group >= 0) return group;
  }
  return keys.indexOf(target.key);
}
function members(row: HTMLElement) {
  return Array.from(row.querySelectorAll<HTMLElement>("[data-activity-key]"));
}
// Date separators and timestamps belong to the current page. They can
// move to an earlier row when more of the same day arrives. Preserve the
// content inset even at scrollTop=0, where this is a negative offset.
function content(row: HTMLElement) {
  return row.querySelector<HTMLElement>(
    ".history-entry > :is(.activity-strip, .message, .reply-issue)",
  );
}
/** TanStack owns the reader geometry; visible rows and the focused row retain DOM. */
export function TranscriptWindow({
  rows,
  render,
  scroll,
  controls,
  followRevision,
  searchOpen,
  move,
  capture,
  back,
  latest,
  opportunity,
  locateKey,
  onViewport,
  approach,
}: {
  approach(direction: "older" | "newer"): void;
  onViewport(pinned: boolean, nearTail: boolean, id?: string): void;
  locateKey?: string | null;
  opportunity?: string;
  searchOpen: boolean;
  move?: Anchor;
  capture: RefObject<(() => Anchor | undefined) | null>;
  back?(): void;
  latest?(): void;
  controls?: HTMLElement | null;
  followRevision: number;
  rows: readonly TranscriptRow[];
  render(row: TranscriptRow): ReactNode;
  scroll: RefObject<HTMLElement | null>;
}) {
  const disconnected = useLastSync() !== null;
  const node = useRef<HTMLElement>(null);
  const [margin, setMargin] = useState(0);
  const [visible, setVisible] = useState(true);
  const [atEnd, setAtEnd] = useState(true);
  const pending = useRef<Anchor & { handoff?: boolean }>(null);
  const [reserve, setReserve] = useState(0);
  // Keep the initial end aligned across changes of row identity until the
  // reader takes over. Explicit follow and a paused reader are separate.
  const { active, stored } = useContext(AnswerStream);
  const livePoint = useRef<{ source: string; first: number; offset: number; at: number } | null>(
    null,
  );
  const arriving = useRef(!locateKey && !move ? rows.at(-1)?.key : undefined);
  // An idle tail can gain a time-limited action after the initial rows
  // arrive. Reveal that action once without turning on continuous following.
  const idleTail = useRef(true);
  const seenOpportunity = useRef<string | undefined>(undefined);
  const [focused, setFocused] = useState<string | null>(null);
  const [following, setFollowing] = useState(false);
  const [restoration, setRestoration] = useState<Anchor | null>(null);
  const anchor = useRef<Anchor | null>(null);
  const offset = useRef(0);
  const shown = useRef(true);
  const restore = useRef(false);
  const keys = useMemo(() => rows.map((row) => row.key), [rows]);
  const virtual = useVirtualizer<HTMLElement, HTMLDivElement>({
    count: rows.length,
    getScrollElement: () => scroll.current,
    getItemKey: (index) => keys[index] ?? index,
    estimateSize: () => 180,
    initialOffset: () => offset.current,
    scrollMargin: margin,
    scrollPaddingStart: -(restoration?.offset ?? 0),
    overscan: 3,
    gap: 20,
    enabled: visible,
    // Use the same subpixel heights for the virtual spacer and the real flow.
    measureElement: (row, entry) =>
      entry?.borderBoxSize[0]?.blockSize ?? row.getBoundingClientRect().height,
    onChange: (instance) => {
      if (restore.current || !node.current?.getClientRects().length) return;
      offset.current = instance.scrollOffset ?? 0;
      const item = instance.getVirtualItemForOffset(offset.current);
      anchor.current =
        item && offset.current >= item.start
          ? { key: String(item.key), offset: offset.current - item.start }
          : null;
    },
    rangeExtractor: (range) => {
      const indexes = defaultRangeExtractor(range),
        pinned = focused ? keys.indexOf(focused) : -1;
      if (pinned >= 0 && !indexes.includes(pinned)) indexes.push(pinned);
      return indexes.sort((a, b) => a - b);
    },
  });
  useImperativeHandle(
    capture,
    () => () => {
      const viewport = scroll.current;
      if (!viewport) return;
      const top = viewport.getBoundingClientRect().top;
      for (const row of node.current?.querySelectorAll<HTMLElement>("[data-transcript-key]") ??
        []) {
        const rect = row.getBoundingClientRect();
        if (rect.bottom <= top || !row.dataset.transcriptKey) continue;
        const point: Anchor = { key: row.dataset.transcriptKey, offset: top - rect.top };
        const body = content(row);
        if (body) point.content = top - body.getBoundingClientRect().top;
        const group = rows[Number(row.dataset.index)];
        if (group?.kind === "activity") {
          // The presentation key names the first member. Prepending can
          // change that key and move an open card within the new group.
          const member = members(row).find((el) => el.getBoundingClientRect().bottom > top);
          point.member = member?.dataset.activityKey ?? group.items[0]?.key;
          if (member) point.inner = top - member.getBoundingClientRect().top;
        }
        return point;
      }
    },
    [scroll, rows],
  );
  useLayoutEffect(() => {
    if (!locateKey && !move) {
      pending.current = null;
      return;
    }
    arriving.current = undefined;
    setFollowing(false);
    pending.current = move ?? (locateKey ? { key: locateKey, offset: 0 } : null);
    const timeout = setTimeout(() => {
      pending.current = null;
    }, 13000);
    return () => clearTimeout(timeout);
  }, [locateKey, move]);
  // The temporary live row has no durable identity. Carry its intra-row
  // anchor over a virtualizer remeasurement only on the server's exact handoff.
  useLayoutEffect(() => {
    const viewport = scroll.current;
    if (!visible || !viewport || following || searchOpen || locateKey || move) {
      livePoint.current = null;
      return;
    }
    const point = livePoint.current;
    const handoff = point && stored.find((s) => s.id === point.source);
    if (point && handoff) {
      const row = rows.find(
        (r) =>
          r.kind === "message" &&
          r.entryId === handoff.entryId &&
          r.messageIndex === handoff.messageIndex &&
          (r.firstPart ?? 0) === point.first,
      );
      if (row && performance.now() - point.at < 12000) {
        livePoint.current = null;
        pending.current = { key: row.key, offset: point.offset, handoff: true };
      }
    }
    if (!active) return;
    function remember() {
      if (!active || !viewport) return;
      const top = viewport.getBoundingClientRect().top;
      for (const element of node.current?.querySelectorAll<HTMLElement>(
        ".transcript-row[data-index]",
      ) ?? []) {
        const row = rows[Number(element.dataset.index)];
        if (!row?.isLive || row.kind !== "message") continue;
        const bounds = element.getBoundingClientRect();
        if (bounds.top <= top && bounds.bottom > top) {
          livePoint.current = {
            source: active.id,
            first: row.firstPart ?? 0,
            offset: top - bounds.top,
            at: performance.now(),
          };
          return;
        }
        livePoint.current = null;
      }
    }
    remember();
    viewport.addEventListener("scroll", remember, { passive: true });
    return () => viewport.removeEventListener("scroll", remember);
  }, [active, stored, rows, scroll, visible, following, searchOpen, locateKey, move]);
  useLayoutEffect(() => {
    const target = pending.current;
    const viewport = scroll.current;
    if (!target?.handoff && reserve) setReserve(0);
    if (!target || !viewport || !visible) return;
    const index = rowIndex(target, rows, keys);
    if (index < 0) return;
    const row = node.current?.querySelector<HTMLElement>('[data-index="' + index + '"]');
    if (!row) {
      // scrollToIndex owns an asynchronous correction loop that would erase
      // our intra-row offset once recycled rows receive their final heights.
      const estimate = virtual.getOffsetForIndex(index, "start");
      if (estimate) viewport.scrollTop = estimate[0];
      return;
    }
    // The old offset may be thousands of pixels beyond a cold preview.
    // Expose that row first so its own observer can complete the read.
    const member =
      target.inner !== undefined &&
      members(row).find((el) => el.dataset.activityKey === target.member);
    const body = target.content !== undefined && content(row);
    const rect = (member || body || row).getBoundingClientRect();
    const local = member ? target.inner! : body ? target.content! : target.offset;
    const inside = local >= rect.height ? 0 : local;
    const offset = rect.top - viewport.getBoundingClientRect().top + inside;
    // Finishing a turn releases the busy strip. At the bottom the scroll
    // range can shrink by exactly that height; reserve only the missing room.
    if (target.handoff && inside === target.offset && node.current) {
      const missing =
        viewport.scrollTop +
        offset +
        viewport.clientHeight -
        (node.current.getBoundingClientRect().bottom -
          viewport.getBoundingClientRect().top +
          viewport.scrollTop -
          reserve);
      const next = Math.min(viewport.clientHeight, Math.max(0, Math.ceil(missing)));
      if (Math.abs(next - reserve) > 1) setReserve(next);
    }
    if (Math.abs(offset) > 0.75) viewport.scrollTop += offset;
    // Keep this anchor during measurement of the partially visible row
    // above it. Scroll compensation is transferred to the virtualizer when
    // the reader takes over, or the deadline expires.
  });
  // Growth inside the visible message keeps its current reading point. Rows
  // entirely above the viewport still compensate for their revised heights.
  virtual.shouldAdjustScrollPositionOnItemSizeChange = (item, delta, instance) => {
    const viewport = instance.scrollElement;
    // A leading control and a newly measured overscan row can change in one
    // layout. Add to the current DOM offset; the last scroll event is stale.
    if (viewport && !pending.current && item.end <= viewport.scrollTop) viewport.scrollTop += delta;
    return false;
  };
  // TanStack compensates for rows above the reader. Notices and the older-page
  // control sit outside that list. Keep the same origin when their height changes.
  const measured = useRef<{ start: number; first?: string } | null>(null);
  // A hydrated body may change by thousands of pixels without changing the
  // mounted indexes. Reconcile synchronously on commit, then on later resizes.
  const settleBody = useCallback(() => {
    const viewport = scroll.current;
    if (
      viewport &&
      visible &&
      (following || arriving.current) &&
      idleTail.current &&
      !pending.current &&
      !searchOpen &&
      viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight > 1
    )
      viewport.scrollTop = viewport.scrollHeight;
  }, [visible, following, searchOpen, scroll]);
  const measureOrigin = useEffectEvent((element: HTMLElement, viewport: HTMLElement) => {
    const start =
      element.getBoundingClientRect().top -
      viewport.getBoundingClientRect().top +
      viewport.scrollTop;
    const prior = measured.current;
    measured.current = { start, first: keys[0] };
    if (
      prior &&
      prior.first &&
      prior.first === keys[0] &&
      Math.abs(start - prior.start) > 0.75 &&
      viewport.scrollTop > prior.start &&
      !restore.current &&
      !pending.current &&
      !searchOpen &&
      !arriving.current &&
      !following
    ) {
      viewport.scrollTop += start - prior.start;
    }
    setMargin(start);
  });
  useLayoutEffect(() => {
    const element = node.current,
      viewport = scroll.current;
    if (!element || !viewport) return;
    const update = () => {
      const next = element.getClientRects().length > 0;
      if (next && !shown.current) {
        restore.current = true;
        setRestoration(anchor.current);
      }
      shown.current = next;
      setVisible(next);
      if (next) measureOrigin(element, viewport);
      else measured.current = null;
    };
    const observer = new ResizeObserver(update);
    observer.observe(element);
    observer.observe(viewport);
    if (element.parentElement) observer.observe(element.parentElement);
    window.addEventListener("resize", update);
    update();
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", update);
    };
  }, [scroll]);
  useLayoutEffect(() => {
    const element = node.current,
      viewport = scroll.current;
    if (element?.getClientRects().length && viewport) measureOrigin(element, viewport);
  });
  useLayoutEffect(() => {
    if (!visible || !restore.current) return;
    restore.current = false;
    const index = restoration ? keys.indexOf(restoration.key) : -1;
    if (index >= 0) virtual.scrollToIndex(index, { align: "start" });
    else virtual.scrollToOffset(offset.current);
  }, [visible, restoration, keys, virtual]);
  const total = virtual.getTotalSize(),
    viewportHeight = virtual.scrollRect?.height ?? 0;
  useLayoutEffect(() => {
    if (followRevision > 0) {
      idleTail.current = true;
      setFollowing(true);
    }
  }, [followRevision]);
  useLayoutEffect(() => {
    if (searchOpen) {
      idleTail.current = false;
      arriving.current = undefined;
      pending.current = null;
      setFollowing(false);
    }
  }, [searchOpen]);
  useLayoutEffect(() => {
    const viewport = scroll.current;
    if (!viewport) return;
    function changed() {
      if (viewport)
        setAtEnd(viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight < 8);
    }
    changed();
    viewport.addEventListener("scroll", changed, { passive: true });
    return () => viewport.removeEventListener("scroll", changed);
  }, [scroll, total, viewportHeight, margin, rows]);
  useLayoutEffect(() => {
    const viewport = scroll.current;
    if (!visible || !viewport || !rows.length) return;
    const tail = rows.at(-1)!;
    const freeEnd =
      idleTail.current &&
      !searchOpen &&
      !latest &&
      !back &&
      !move &&
      !locateKey &&
      !pending.current;
    // A tool can replace a live message with a new key. Carry the initial
    // landing across that transition and expose Pause once work is live.
    const startFollowing =
      freeEnd &&
      !following &&
      atEnd &&
      tail.kind === "activity" &&
      tail.phase === "Running" &&
      tail.items.some((i) => i.kind === "tool");
    if (startFollowing) setFollowing(true);
    if (arriving.current !== tail.key)
      arriving.current = arriving.current && freeEnd && atEnd && !following ? tail.key : undefined;
    const arrival = JSON.stringify([opportunity, tail.key]);
    if (
      opportunity &&
      tail.kind === "activity" &&
      tail.items.some((i) => i.kind === "recovery" && i.generation.generationId === opportunity) &&
      arrival !== seenOpportunity.current
    ) {
      seenOpportunity.current = arrival;
      if (freeEnd && viewport.scrollHeight - viewport.scrollTop <= viewport.clientHeight * 2)
        arriving.current = tail.key;
    }
    if (following || startFollowing || arriving.current) viewport.scrollTop = viewport.scrollHeight;
  }, [
    following,
    visible,
    rows,
    total,
    viewportHeight,
    margin,
    scroll,
    opportunity,
    searchOpen,
    latest,
    back,
    move,
    locateKey,
  ]);
  const progress = useEffectEvent((direction: "older" | "newer") => {
    const viewport = scroll.current;
    if (!viewport) return;
    const distance =
      direction === "older"
        ? viewport.scrollTop
        : viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop;
    if (direction === "newer" && !latest) {
      if (distance > 1 || searchOpen || back || locateKey) return;
      idleTail.current = true;
      setFollowing(true);
    } else {
      if (distance > Math.min(480, viewport.clientHeight / 2)) return;
      approach(direction);
    }
    return true;
  });
  useLayoutEffect(() => {
    const viewport = scroll.current;
    if (!viewport) return;
    let intent: { start: number; sign: number; expires: number } | undefined;
    let finger: { x: number; y: number } | undefined;
    const pause = () => {
      intent = undefined;
      idleTail.current = false;
      setReserve(0);
      arriving.current = undefined;
      pending.current = null;
      setFollowing(false);
    };
    // Only reader gestures may change follow intent or request a page.
    // A passive wheel can arrive after compositor scrolling, or at a hard
    // edge (no scroll event). A gesture in an inner tool scroller is local.
    const gesture = (event: Event, sign: number) => {
      intent = undefined;
      if (event.defaultPrevented) return;
      for (const element of event.composedPath()) {
        if (element === viewport) break;
        if (
          element instanceof HTMLElement &&
          element.scrollHeight > element.clientHeight &&
          /^(auto|scroll)$/.test(getComputedStyle(element).overflowY)
        )
          return;
      }
      pause();
      if (!progress(sign < 0 ? "older" : "newer"))
        intent = { start: viewport.scrollTop, sign, expires: performance.now() + 1200 };
    };
    const wheel = (e: WheelEvent) => {
      if (
        e.ctrlKey ||
        e.metaKey ||
        e.shiftKey ||
        !e.deltaY ||
        Math.abs(e.deltaX) > Math.abs(e.deltaY)
      )
        return;
      gesture(e, Math.sign(e.deltaY));
    };
    const touch = (e: TouchEvent) => {
      const prior = finger;
      const point = e.touches.length === 1 ? e.touches[0] : undefined;
      finger = point && { x: point.clientX, y: point.clientY };
      if (e.type !== "touchmove" || !prior || !finger) return;
      const delta = prior.y - finger.y;
      if (delta && Math.abs(delta) >= Math.abs(prior.x - finger.x)) gesture(e, Math.sign(delta));
    };
    const changed = () => {
      if (!intent || performance.now() > intent.expires) return;
      const sign = Math.sign(viewport.scrollTop - intent.start);
      if (sign && (!intent.sign || sign === intent.sign) && progress(sign < 0 ? "older" : "newer"))
        intent = undefined;
    };
    const pointer = (event: PointerEvent) => {
      if (
        event.target instanceof Element &&
        (event.target === viewport || event.target.closest(".transcript-row,.history-older"))
      ) {
        pause();
        if (event.target === viewport && event.pointerType === "mouse")
          intent = { start: viewport.scrollTop, sign: 0, expires: performance.now() + 1200 };
      }
    };
    const editable = (event: FocusEvent) => {
      if (
        event.target instanceof Element &&
        !event.target.hasAttribute("data-reading-handoff") &&
        event.target.matches("input, textarea, [contenteditable=true]")
      )
        pause();
    };
    const keyboard = (event: KeyboardEvent) => {
      if (
        event.target instanceof Element &&
        event.target.matches("input, textarea, [contenteditable=true]")
      )
        return;
      if (["ArrowUp", "PageUp", "Home"].includes(event.key)) gesture(event, -1);
      else if (["ArrowDown", "PageDown", "End"].includes(event.key)) gesture(event, 1);
      else if (event.target instanceof Element && event.target.closest(".transcript-row")) pause();
    };
    viewport.addEventListener("wheel", wheel, { passive: true });
    viewport.addEventListener("touchstart", touch, { passive: true });
    viewport.addEventListener("touchmove", touch, { passive: true });
    viewport.addEventListener("scroll", changed, { passive: true });
    viewport.addEventListener("pointerdown", pointer, { passive: true });
    viewport.addEventListener("focusin", editable);
    viewport.addEventListener("keydown", keyboard);
    return () => {
      viewport.removeEventListener("wheel", wheel);
      viewport.removeEventListener("touchstart", touch);
      viewport.removeEventListener("touchmove", touch);
      viewport.removeEventListener("scroll", changed);
      viewport.removeEventListener("pointerdown", pointer);
      viewport.removeEventListener("focusin", editable);
      viewport.removeEventListener("keydown", keyboard);
    };
  }, [scroll]);
  function focus() {
    const row = document.activeElement?.closest<HTMLElement>("[data-transcript-key]");
    setFocused(row && node.current?.contains(row) ? (row.dataset.transcriptKey ?? null) : null);
  }
  // Use the viewport proper, not the last mounted index: a pinned input
  // can stay mounted far outside the virtual range.
  useLayoutEffect(() => {
    const viewport = scroll.current;
    if (!viewport || !visible) {
      onViewport(true, false);
      return;
    }
    const at = virtual.range?.startIndex ?? 0;
    const pinned = !following && !arriving.current && (!idleTail.current || !!move || searchOpen);
    const near =
      following ||
      !!arriving.current ||
      !rows.length ||
      (virtual.range?.endIndex ?? 0) + 4 >= rows.length;
    onViewport(pinned, near, rows[at]?.entryId);
  });
  const mounted = virtual.getVirtualItems();
  const last = mounted.at(-1);
  const lastRow = rows.at(-1);
  const canFollow =
    !disconnected &&
    (lastRow?.isLive || (lastRow?.kind === "activity" && lastRow.phase === "Running"));
  const navigation =
    rows.length > 0 || latest ? (
      <div className="transcript-tail-controls">
        {back && (
          <button className="reader-action return-reading" type="button" onClick={back}>
            返回原处
          </button>
        )}
        {(following || latest || !atEnd || canFollow) && (
          <button
            className="reader-action"
            type="button"
            onClick={() => {
              pending.current = null;
              idleTail.current = !following;
              arriving.current = undefined;
              if (!following) latest?.();
              setFollowing((value) => !value);
            }}
          >
            <ReadingIcon name={following ? "pause" : "latest"} />
            {following
              ? "暂停跟随"
              : disconnected
                ? "回到末尾"
                : atEnd && !latest
                  ? "跟随新回复"
                  : "回到最新"}
          </button>
        )}
      </div>
    ) : null;
  return (
    <>
      <BodySettled.Provider value={settleBody}>
        <section
          className="transcript-window virtual-space"
          ref={node}
          aria-label="消息历史"
          style={{
            paddingBlockStart: Math.max(0, (mounted[0]?.start ?? margin) - margin),
            paddingBlockEnd: Math.max(0, total - ((last?.end ?? margin) - margin)) + reserve,
          }}
          onFocusCapture={focus}
          onBlurCapture={() => queueMicrotask(focus)}
        >
          {/* Only unmounted ranges use estimates. Adjacent rows share normal flow
            even before the next ResizeObserver callback, including a newly
            expanded tool immediately followed by a Steering message. */}
          {mounted.map((item, i) => {
            const previous = mounted[i - 1];
            const row = rows[item.index];
            return (
              row && (
                <div
                  className="transcript-row"
                  key={item.key}
                  ref={virtual.measureElement}
                  data-index={item.index}
                  data-transcript-key={row.key}
                  style={{
                    marginBlockStart: previous ? Math.max(0, item.start - previous.end) : 0,
                  }}
                >
                  {render(row)}
                </div>
              )
            );
          })}
        </section>
      </BodySettled.Provider>
      {controls ? createPortal(navigation, controls) : navigation}
    </>
  );
}
