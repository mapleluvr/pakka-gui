import { joinPages, type Page } from "./record-pages.js";

// A reading range has a bounded preview payload. Original bodies, drafts and
// control state have separate owners. The live transport page is not a limit.
function rangeBudget() {
  // This optional coarse hint is local only. Screen width is not a memory signal.
  const memory =
    typeof navigator === "undefined"
      ? undefined
      : (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
  return memory && memory <= 2
    ? { maximum: 256, allowance: 1024 * 1024 }
    : { maximum: 768, allowance: 4 * 1024 * 1024 };
}
const sizes = new WeakMap<object, number>();
const encoder = new TextEncoder();
function cost(entry: Page["entries"][number]) {
  let size = sizes.get(entry);
  if (size === undefined) {
    size = encoder.encode(JSON.stringify(entry)).length + 1;
    sizes.set(entry, size);
  }
  return size;
}
export function segment(
  entries: Page["entries"],
  older?: string,
  times?: Page["times"],
  newer?: string,
): Page {
  const clocks = new Map<string, number | null>();
  if (times?.size)
    for (const e of entries) if (times.has(e.id)) clocks.set(e.id, times.get(e.id) ?? null);
  return {
    entries,
    older,
    newer,
    times: clocks,
    gaps: entries.filter((e) => e.kind === "pakka.preview-truncated").length,
  };
}
export function fitRange(page: Page, toward: "newer" | "older", forward: boolean) {
  const { entries } = page;
  const { maximum, allowance } = rangeBudget();
  const head = toward === "older";
  let bytes = 0,
    count = 0;
  while (count < entries.length && count < maximum) {
    bytes += cost(entries[head ? count : entries.length - 1 - count]!);
    if (bytes > allowance && count) break;
    count++;
  }
  if (count === entries.length) return page;
  const kept = head ? entries.slice(0, count) : entries.slice(-count);
  return segment(
    kept,
    head ? page.older : kept[0]?.id,
    page.times,
    head ? (forward ? kept.at(-1)?.id : undefined) : page.newer,
  );
}
export type Ranges = { tail: Page; context?: Page };

// Only reuse the retained end if the entire overlap lines up. An opaque
// cursor, a timestamp or a matching ID in the middle cannot prove adjacency.
export function throughTail(page: Page, tail: Page): Page | undefined {
  const edge = page.entries.at(-1)?.id;
  const end = tail.entries.findIndex((e) => e.id === edge);
  if (end < 0) return;
  const cut = page.entries.length - (end + 1);
  for (let i = Math.max(0, cut); i < page.entries.length; i++)
    if (page.entries[i]!.id !== tail.entries[i - cut]!.id) return;
  if (cut <= 0) return tail;
  return joinPages(segment(page.entries.slice(0, cut), page.older, page.times), tail);
}

/** Prefer the newest range as soon as it also covers the reader. When it
 * would evict that line, cross the seam in bounded steps from the cache. */
export function advanceRange(
  state: Ranges,
  joined: Page,
  anchor: string,
  visible: string | undefined,
  windows: boolean,
): Ranges {
  const tail = fitRange(joined, "newer", windows);
  if (tail === joined || tail.entries.some((e) => e.id === visible)) return { tail };
  const edge = joined.entries.findIndex((e) => e.id === anchor);
  if (edge < 0) throw Error("历史边界已变化");
  const end = edge + 1 + 32;
  if (end >= joined.entries.length) return { tail };
  const context = segment(
    joined.entries.slice(0, end),
    joined.older,
    joined.times,
    joined.entries[end - 1]?.id,
  );
  return { ...state, context: fitRange(context, "newer", windows) };
}

// Keep a separate coordinate when a new baseline may no longer cover the
// reader's position. The old range can still be read during reconciliation.
type Place = { binding: string; entry: string; anchor: { key: string; offset: number } };
export type ReadingReturn = { capture?: () => Place | undefined; place?: Place };

/** Integrate a replacement hot page. A shared ID alone isn't proof that two
 * ranges touch: every overlapping position up to the old end must agree.
 * A non-overlapping page can still be read independently using exact cursors. */
export function observeTail(state: Ranges, hot: Page, reading: boolean, forward: boolean): Ranges {
  const old = state.tail;
  const first = hot.entries[0];
  if (!old.entries.length || !first || !hot.older) return { ...state, tail: hot };
  const cut = old.entries.findIndex((e) => e.id === first.id);
  const overlaps =
    cut >= 0 &&
    old.entries.length - cut <= hot.entries.length &&
    old.entries.slice(cut).every((e, i) => e.id === hot.entries[i]?.id);
  const expanded = cut < 0 ? hot.entries.findIndex((e) => e.id === old.entries[0]!.id) : -1;
  const extendsBefore =
    expanded >= 0 && old.entries.every((e, i) => e.id === hot.entries[expanded + i]?.id);
  const union =
    overlaps && cut > 0
      ? joinPages(segment(old.entries.slice(0, cut), old.older, old.times), hot)
      : hot;
  const tail = fitRange(union, "newer", forward);
  if (!state.context && reading && ((!overlaps && !extendsBefore) || tail !== union)) {
    return { tail, context: { ...old, newer: forward ? old.entries.at(-1)?.id : undefined } };
  }
  return { ...state, tail };
}

/** A live-only frame still carries a detached, revalidated transport DTO. */
export function sameRecords(left: Page["entries"], right: Page["entries"]) {
  return (
    left === right ||
    (left.length === right.length &&
      left.every(
        (v, i) =>
          v === right[i] ||
          (v.id === right[i]?.id && JSON.stringify(v) === JSON.stringify(right[i])),
      ))
  );
}
