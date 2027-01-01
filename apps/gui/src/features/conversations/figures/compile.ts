import type { Root } from "mdast";
import {
  decode,
  describe,
  type Declaration,
  type Metric,
  type Range,
  type Vector,
} from "./declarations.js";

type Compare = { type: "compare"; joined: boolean; range: Range; members: (Vector | Metric)[] };
export type Slot = Exclude<Declaration, Vector | Metric> | Compare | string;
const marker = "<!--pakka-ui:";
const encoder = new TextEncoder();

// React Markdown owns parsing, including fences, containers, math and definitions.
// Only a root HTML block can be a record. Keep replacements local to this render.
export function projection(
  source: string,
  final: boolean,
  cache: Map<string, Declaration | string>,
) {
  const slots: Slot[] = [];
  const edits: { start: number; end: number; value: string }[] = [];
  function compile() {
    return (tree: Root) => {
      const seen = new Map<string, Declaration>();
      let bytes = 0,
        count = 0,
        previousEnd = -1;
      const output: Root["children"] = [];
      for (const node of tree.children) {
        const start = node.position?.start.offset,
          end = node.position?.end.offset;
        if (
          node.type === "paragraph" &&
          node.children.length === 1 &&
          node.children[0]?.type === "image" &&
          start !== undefined &&
          end !== undefined
        ) {
          const { url, alt } = node.children[0];
          const ref = /^pakka-image:(img-[0-9a-f]{28})$/.exec(url)?.[1];
          if (
            ref &&
            alt &&
            alt.length <= 512 &&
            slots.length < 128 &&
            (final || end < source.length)
          ) {
            const slot: Slot = { type: "image", id: "inline-" + start, ref, title: "", alt };
            output.push({
              type: "paragraph",
              children: [],
              position: node.position,
              data: { hName: "section", hProperties: { "data-answer-slot": slots.push(slot) - 1 } },
            });
            edits.push({ start, end, value: alt + " [" + ref + "]" });
            continue;
          }
        }
        if (
          node.type !== "html" ||
          start === undefined ||
          end === undefined ||
          node.position?.start.column !== 1 ||
          !node.value.startsWith(marker) ||
          (start !== 0 &&
            !/(?:^|\n)[\t ]*\r?\n$/.test(source.slice(Math.max(0, start - 64), start)))
        ) {
          output.push(node);
          continue;
        }
        const raw = source.slice(start, end);
        const split = raw.search(/[\r\n]/);
        const line = split < 0 ? raw : raw.slice(0, split);
        const tail = split < 0 ? "" : raw.slice(split).trim();
        const edit = { start, end: start + line.length, value: "" };
        edits.push(edit);
        if (!final && end === source.length && split < 0) continue;
        const cost = encoder.encode(line).byteLength;
        bytes += cost;
        let item: Declaration | string;
        if (++count > 128 || bytes > 65536) {
          if (count > 129 || bytes - cost > 65536) continue;
          item = "本段图文较多，余下内容可在原文中查看。";
        } else if (cost > 16384) item = "此项内容过大，可在原文中查看。";
        else {
          item = cache.get(line) ?? decode(line);
          if (cache.size < 128) cache.set(line, item);
        }
        let slot: Slot;
        if (typeof item === "string") slot = edit.value = item;
        else {
          const known = seen.get(item.id);
          if (known) {
            if (JSON.stringify(known) === JSON.stringify(item)) continue;
            slot = edit.value = "同名内容有变，保留先前版本。";
          } else {
            seen.set(item.id, item);
            edit.value = describe(item);
            if (item.type === "metric" || item.type === "vector") {
              const range = seen.get(item.input);
              const prev = slots.at(-1);
              if (range?.type !== "range") slot = edit.value;
              else if (
                prev &&
                typeof prev !== "string" &&
                prev.type === "compare" &&
                prev.range === range &&
                prev.members[0]?.group === item.group &&
                prev.members[0].type === item.type &&
                /^\s*$/.test(source.slice(previousEnd, start))
              ) {
                prev.members.push(item);
                previousEnd = end;
                continue;
              } else
                slot = {
                  type: "compare",
                  joined: prev === range && /^\s*$/.test(source.slice(previousEnd, start)),
                  range,
                  members: [item],
                };
            } else slot = item;
          }
        }
        previousEnd = end;
        output.push({
          type: "paragraph",
          children: [],
          position: node.position,
          data: {
            hName: "section",
            hProperties: { "data-answer-slot": slots.push(slot) - 1 },
          },
        });
        // CommonMark lets an unterminated HTML comment swallow following paragraphs.
        // Recover that tail as inert text; never infer more records from the damage.
        if (tail) output.push({ type: "paragraph", children: [{ type: "text", value: tail }] });
      }
      tree.children = output;
    };
  }
  function readable() {
    let cursor = 0;
    const pieces = [];
    for (const { start, end, value } of edits) {
      pieces.push(source.slice(cursor, start), value);
      cursor = end;
    }
    return pieces.join("") + source.slice(cursor);
  }
  return { slots, compile, readable };
}
