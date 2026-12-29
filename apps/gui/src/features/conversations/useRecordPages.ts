import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import type { PocketSnapshot } from "@pakka/protocol/pocket";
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

const pageLimit = 192;
const noTimes = new Map<string, number | null>();
function segment(entries: Page["entries"], older?: string, times: Page["times"] = noTimes): Page {
  return {
    entries,
    older,
    times,
    gaps: entries.filter((e) => e.kind === "pakka.preview-truncated").length,
  };
}
type Span = { before?: Page; edge?: string; context?: Page };
export function useRecordPages(
  bindings: ContentBindings,
  latest: Page["entries"],
  boundary: string | undefined,
  live: PocketSnapshot["live"] | undefined,
  revision: number,
  located: object | null,
  scroll: RefObject<HTMLElement | null>,
) {
  const { ui, conversation, connection } = bindings;
  const withdraw = useWithdraw();
  const windows = connection.serviceFeatures.includes("resource.window");
  const [span, setSpan] = useState<Span>({});
  const [mark, setMark] = useState<Mark>();
  const [busy, setBusy] = useState<"older" | "newer">();
  const [notice, setNotice] = useState("");
  const [times, setTimes] = useState<Page["times"]>(noTimes);
  const [move, setMove] = useState<Anchor>();
  const capture = useRef<() => Anchor | undefined>(null);
  const back = useRef<{ span: Span; anchor?: Anchor }>(null);
  const task = useRef<AbortController>(null);
  const first = latest[0]?.id,
    last = latest.at(-1)?.id;
  // Reconcile a rolling live tail only at a verified common entry. The end of
  // the prior page is never guessed from a truncated or reset snapshot.
  const previous = useRef(latest);
  let current = span;
  if (latest !== previous.current && first !== previous.current[0]?.id) {
    const old = previous.current;
    const cut = old.findIndex((e) => e.id === first);
    if (
      boundary &&
      cut > 0 &&
      old.length &&
      old.slice(cut).every((e, i) => e.id === latest[i]?.id)
    ) {
      const before = segment(old.slice(0, cut), old[0]?.id, times);
      const head =
        span.before && span.edge === old[0]?.id ? joinPages(span.before, before) : before;
      if (head.entries.length + latest.length <= pageLimit)
        current = { ...span, before: head, edge: first };
    }
    if (current === span && span.before) current = { context: span.context };
  }
  useLayoutEffect(() => {
    previous.current = latest;
    if (current !== span) setSpan(current);
  }, [latest, current, span]);
  const page = useMemo(() => {
    if (current.context) return current.context;
    const recent = segment(latest, boundary, times);
    return current.before && current.edge === first ? joinPages(current.before, recent) : recent;
  }, [current, latest, first, boundary, times]);
  const active = current.context ? undefined : live;
  const rows = useMemo(
    () => transcriptRows(page.entries, active, conversation),
    [page.entries, active, conversation],
  );
  const ref = useRef({ page, current, first });
  useLayoutEffect(() => {
    ref.current = { page, current, first };
  }, [page, current, first]);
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
  }
  function reset() {
    stop();
    setSpan({});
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
  async function extend(direction: "older" | "newer") {
    const anchor = page[direction];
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
    try {
      let part: Page;
      if (windows) {
        const result = await readRecord(
          bindings,
          { op: "resource.window", reference: conversation, direction, anchor, limit: 32 },
          signal,
        );
        if (result.status !== "ok") throw Error("原边界已变化");
        part = pageOf(result);
      } else {
        const result = await connection.services.request(
          {
            op: "resource.history",
            reference: conversation,
            options: { beforeEntryId: anchor, limit: 32, maxBytes: 131072 },
          },
          { signal },
        );
        const p =
          result.history.status === "loaded" ? result.history.snapshot : result.history.page;
        part = segment(p.entries, p.entriesTruncated ? p.olderBeforeId : undefined);
      }
      signal.throwIfAborted();
      const { page: now, current: view, first: edge } = ref.current;
      if (!part.entries.length || now[direction] !== anchor || current.context !== view.context)
        throw Error("历史边界已变化");
      const earlier = direction === "older";
      const merged = earlier ? joinPages(part, now) : joinPages(now, part);
      const position = capture.current?.();
      if (merged.entries.length > pageLimit) {
        // Bound retained previews even in a very long conversation. Keep the
        // current edge and the next page; a detached window has a route home.
        const entries = earlier
          ? merged.entries.slice(0, pageLimit)
          : merged.entries.slice(-pageLimit);
        const context = {
          ...segment(entries, earlier ? merged.older : entries[0]?.id),
          times: new Map(entries.map((e) => [e.id, merged.times.get(e.id) ?? null])),
          newer: earlier && windows ? entries.at(-1)?.id : merged.newer,
        };
        setSpan({ context });
      } else if (view.context || !earlier) setSpan({ ...view, context: merged });
      else setSpan({ edge, before: view.before ? joinPages(part, view.before) : part });
      if (position) setMove(position);
    } catch (err) {
      if (!c.signal.aborted) {
        if (readDenied(err)) withdraw?.();
        else setNotice("暂时无法接上这段历史。请重试或刷新对话记录。");
      }
    } finally {
      if (task.current === c) {
        task.current = null;
        setBusy(undefined);
      }
    }
  }
  // Crossing the upper edge with an actual reading gesture loads one page.
  // Programmatic jumps, resizes and short pages leave the explicit button alone.
  const older = useEffectEvent(() => {
    if (!notice && !busy) void extend("older");
  });
  useEffect(() => {
    const viewport = scroll.current;
    if (!viewport || !page.older) return;
    let start = 0,
      until = 0;
    function arm() {
      if (viewport && viewport.scrollTop > 80) {
        start = viewport.scrollTop;
        until = performance.now() + 1200;
      }
    }
    function wheel(e: WheelEvent) {
      if (e.deltaY < 0) arm();
    }
    function key(e: KeyboardEvent) {
      if (["PageUp", "Home", "ArrowUp"].includes(e.key)) arm();
    }
    function changed() {
      if (
        viewport &&
        viewport.scrollTop < 72 &&
        start > viewport.scrollTop &&
        until > performance.now()
      ) {
        until = 0;
        older();
      }
    }
    viewport.addEventListener("wheel", wheel, { passive: true });
    viewport.addEventListener("touchmove", arm, { passive: true });
    viewport.addEventListener("keydown", key);
    viewport.addEventListener("scroll", changed, { passive: true });
    return () => {
      viewport.removeEventListener("wheel", wheel);
      viewport.removeEventListener("touchmove", arm);
      viewport.removeEventListener("keydown", key);
      viewport.removeEventListener("scroll", changed);
    };
  }, [scroll, page.older]);

  function focus(match: Mark, context?: Page) {
    stop();
    if (!back.current) back.current = { span: current, anchor: capture.current?.() };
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
    setSpan({ ...current, context: saved.span.context });
    setMove(saved.anchor);
    setMark(undefined);
    back.current = null;
  }
  return {
    page,
    active,
    rows,
    capture,
    mark,
    move,
    focus,
    locate,
    restore,
    reset,
    stop,
    busy,
    extend,
    notice,
    detached: !!current.context,
  };
}
