import { useLayoutEffect, useRef, type RefObject } from "react";

const name = "pakka-arriving";

/** Paint just the incoming end of a paragraph. The whole observed string is
 * already rendered and selectable; animation frames never reparse Markdown. */
export function useLiveInk(region: RefObject<HTMLElement | null>, text?: string) {
  const prior = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    const before = prior.current;
    prior.current = text;
    if (
      !before ||
      !text ||
      text.length <= before.length ||
      text.length - before.length > 96 ||
      !text.startsWith(before) ||
      document.hidden ||
      !CSS.highlights ||
      typeof Highlight === "undefined" ||
      typeof Intl.Segmenter === "undefined" ||
      matchMedia("(prefers-reduced-motion: reduce)").matches
    )
      return;
    const tail = region.current?.querySelector(":scope > .markdown-body > p:last-child")?.lastChild;
    const added = text.slice(before.length);
    // A parser may have replaced delimiters with links, math, or another block.
    // Only a verbatim suffix in a single text node can safely use this range.
    if (!(tail instanceof Text) || !tail.data.endsWith(added)) return;
    const range = new Range();
    const start = tail.length - added.length;
    range.setStart(tail, start);
    range.setEnd(tail, tail.length);
    const ink = CSS.highlights.get(name) ?? new Highlight();
    ink.add(range);
    CSS.highlights.set(name, ink);
    const offsets = Array.from(new Intl.Segmenter().segment(added), (s) => s.index);
    const at = performance.now();
    let frame = requestAnimationFrame(advance);
    function clear() {
      cancelAnimationFrame(frame);
      ink.delete(range);
      if (!ink.size && CSS.highlights.get(name) === ink) CSS.highlights.delete(name);
    }
    function advance(now: number) {
      const f = Math.max(0, now - at) / 80;
      if (
        f >= 1 ||
        !tail?.isConnected ||
        tail !== range.endContainer ||
        range.collapsed ||
        range.endOffset !== start + added.length
      )
        return clear();
      range.setStart(tail, start + offsets[Math.floor(f * offsets.length)]!);
      frame = requestAnimationFrame(advance);
    }
    return clear;
  }, [region, text]);
}
