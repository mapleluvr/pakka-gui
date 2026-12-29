import {
  useLayoutEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { defaultRangeExtractor, useVirtualizer } from "@tanstack/react-virtual";
import type { TranscriptRow } from "./transcript.js";
import { ReadingIcon } from "./ReadingIcons.js";
import { createPortal } from "react-dom";

export type Anchor = { key: string; offset: number };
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
  locateKey,
}: {
  locateKey?: string | null;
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
  const node = useRef<HTMLElement>(null);
  const [margin, setMargin] = useState(0);
  const [visible, setVisible] = useState(true);
  const [atEnd, setAtEnd] = useState(true);
  const pending = useRef<Anchor>(null);
  // Initial arrival belongs only to this saved tail. Let its fonts and
  // archived text settle; later messages never turn it into live follow.
  const arriving = useRef(
    !locateKey && !move && !rows.at(-1)?.isLive ? rows.at(-1)?.key : undefined,
  );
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
    useAnimationFrameWithResizeObserver: true,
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
        if (rect.bottom >= top && row.dataset.transcriptKey)
          return { key: row.dataset.transcriptKey, offset: top - rect.top };
      }
    },
    [scroll],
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
  useLayoutEffect(() => {
    const target = pending.current;
    const viewport = scroll.current;
    if (!target || !viewport || !visible) return;
    const index = keys.indexOf(target.key);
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
    const rect = row.getBoundingClientRect();
    const inside = target.offset >= rect.height ? 0 : target.offset;
    const offset = rect.top - viewport.getBoundingClientRect().top + inside;
    if (Math.abs(offset) > 0.75) viewport.scrollTop += offset;
    // Keep this anchor during measurement of the partially visible row
    // above it. Scroll compensation is transferred to the virtualizer when
    // the reader takes over, or the deadline expires.
  });
  // Growth inside the visible message keeps its current reading point. Rows
  // entirely above the viewport still compensate for their revised heights.
  virtual.shouldAdjustScrollPositionOnItemSizeChange = (item, _delta, instance) =>
    !pending.current && item.end <= (instance.scrollOffset ?? 0);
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
      if (next)
        setMargin(
          element.getBoundingClientRect().top -
            viewport.getBoundingClientRect().top +
            viewport.scrollTop,
        );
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
    if (element?.getClientRects().length && viewport)
      setMargin(
        element.getBoundingClientRect().top -
          viewport.getBoundingClientRect().top +
          viewport.scrollTop,
      );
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
    if (followRevision > 0) setFollowing(true);
  }, [followRevision]);
  useLayoutEffect(() => {
    if (searchOpen) {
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
    if (arriving.current !== rows.at(-1)?.key) arriving.current = undefined;
    if (following || arriving.current) viewport.scrollTop = viewport.scrollHeight;
  }, [following, visible, rows, total, viewportHeight, margin, scroll]);
  useLayoutEffect(() => {
    const viewport = scroll.current;
    if (!viewport) return;
    const pause = () => {
      arriving.current = undefined;
      pending.current = null;
      setFollowing(false);
    };
    const pointer = (event: PointerEvent) => {
      if (
        event.target instanceof Element &&
        (event.target === viewport ||
          event.target.closest(".transcript-row,.history-older,.history-newer"))
      )
        pause();
    };
    const editable = (event: FocusEvent) => {
      if (
        event.target instanceof Element &&
        event.target.matches("input, textarea, [contenteditable=true]")
      )
        pause();
    };
    const keyboard = (event: KeyboardEvent) => {
      if (
        ["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End"].includes(event.key) ||
        (event.target instanceof Element && event.target.closest(".transcript-row"))
      )
        pause();
    };
    viewport.addEventListener("wheel", pause, { passive: true });
    viewport.addEventListener("touchmove", pause, { passive: true });
    viewport.addEventListener("pointerdown", pointer, { passive: true });
    viewport.addEventListener("focusin", editable);
    viewport.addEventListener("keydown", keyboard);
    return () => {
      viewport.removeEventListener("wheel", pause);
      viewport.removeEventListener("touchmove", pause);
      viewport.removeEventListener("pointerdown", pointer);
      viewport.removeEventListener("focusin", editable);
      viewport.removeEventListener("keydown", keyboard);
    };
  }, [scroll]);
  function focus() {
    const row = document.activeElement?.closest<HTMLElement>("[data-transcript-key]");
    setFocused(row && node.current?.contains(row) ? (row.dataset.transcriptKey ?? null) : null);
  }
  const canFollow = rows.at(-1)?.isLive === true;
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
              if (!following) latest?.();
              setFollowing((value) => !value);
            }}
          >
            <ReadingIcon name={following ? "pause" : "latest"} />
            {following ? "暂停跟随" : atEnd && !latest ? "跟随新回复" : "回到最新"}
          </button>
        )}
      </div>
    ) : null;
  return (
    <>
      <section
        className="transcript-window virtual-space"
        ref={node}
        aria-label="消息历史"
        style={{ height: virtual.getTotalSize() }}
        onFocusCapture={focus}
        onBlurCapture={() => queueMicrotask(focus)}
      >
        {virtual.getVirtualItems().map((item) => {
          const row = rows[item.index];
          return (
            row && (
              <div
                className="transcript-row"
                key={item.key}
                ref={virtual.measureElement}
                data-index={item.index}
                data-transcript-key={row.key}
                style={{ transform: `translateY(${item.start - margin}px)` }}
              >
                {render(row)}
              </div>
            )
          );
        })}
      </section>
      {controls ? createPortal(navigation, controls) : navigation}
    </>
  );
}
