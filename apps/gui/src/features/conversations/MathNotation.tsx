import { useLayoutEffect, useRef, type ReactNode } from "react";
import { visit } from "unist-util-visit";
import type { Root } from "mdast";
import type { VFile } from "vfile";
import "katex/dist/katex-swap.min.css";
import "./math.css";

// Keep Markdown's code, escaping and container rules. Never re-scan the rendered
// DOM or substitute into the source used by search, copy and original-content reads.
export function mathNotation() {
  return (tree: Root, file: VFile) => {
    const source = String(file);
    let budget = 16384;
    let left = 96;
    visit(tree, (node, index, parent) => {
      if (!parent || index == null || !node.position) return;
      const fenced = node.type === "code" && node.lang === "math";
      if (!fenced && node.type !== "inlineMath" && node.type !== "math") return;
      const { start, end } = node.position;
      const raw = source.slice(start.offset, end.offset);
      const display = node.type !== "inlineMath" || raw.startsWith("$$");
      // CommonMark permits an open code/math fence at EOF, including during a stream.
      if (fenced) {
        const fence = /^([~\x60]{3,})/.exec(raw)?.[1];
        if (!fence || !raw.trimEnd().endsWith(fence)) return;
      }
      const dollars = /^\$+/.exec(raw)?.[0];
      const closed =
        node.type !== "math" ||
        (dollars
          ? raw.trimEnd().endsWith(dollars) && raw.trimEnd().length > dollars.length
          : raw.trimEnd().endsWith("\\]"));
      const price =
        dollars === "$" &&
        (/^\s|\s$/.test(node.value) || /\d/.test(source[end.offset ?? source.length] ?? ""));
      const size = node.value.length;
      const render = closed && !price && !!size && size <= 4096 && size <= budget && left > 0;
      if (render) {
        budget -= size;
        left--;
      }
      parent.children[index] = {
        type: "text",
        value: raw,
        position: node.position,
        data: {
          hName: "span",
          hProperties: {
            "data-formula": render ? node.value : "",
            "data-block": display ? "yes" : "no",
          },
        },
      };
    });
  };
}

// On live → saved remount, measure the final formula in the same commit.
// A second async pass would briefly give the virtualizer the raw TeX height.
type Renderer = typeof import("katex").render;
let ready: Renderer | undefined;

// KaTeX creates its own nodes and uses CSSOM for measured geometry, including
// fractions. No raw HTML, remote assets or shared macro definitions.
export function MathSpan({ children, ...props }: { children?: ReactNode }) {
  const meta = props as Record<string, unknown>;
  const formula = meta["data-formula"];
  const displayMode = meta["data-block"] === "yes";
  const host = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const box = host.current;
    if (!box || typeof children !== "string") return;
    box.textContent = children;
    if (!formula || typeof formula !== "string") return;
    function paint(render: Renderer, tex: string, target: HTMLElement) {
      const output = document.createElement("span");
      let blocked = false;
      try {
        render(tex, output, {
          displayMode,
          output: "htmlAndMathml",
          throwOnError: true,
          maxSize: 12,
          maxExpand: 400,
          trust: () => {
            blocked = true;
            return false;
          },
          strict: "ignore",
        });
        if (!blocked) target.replaceChildren(...output.childNodes);
      } catch {
        // The exact delimited source is already visible.
      }
    }
    if (ready) {
      paint(ready, formula, box);
      return;
    }
    let current = true;
    void import("katex").then(
      ({ render }) => {
        ready = render;
        if (current) paint(render, formula, box);
      },
      () => {
        /* Keep the source if the local chunk is unavailable. */
      },
    );
    return () => {
      current = false;
    };
  }, [children, displayMode, formula]);
  if (typeof formula !== "string" || typeof children !== "string") return <span>{children}</span>;
  return (
    <span
      ref={host}
      className={displayMode ? "math-block" : "math-inline"}
      tabIndex={displayMode ? 0 : undefined}
    />
  );
}
