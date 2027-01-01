import { createElement, type ReactElement, type ReactNode } from "react";

const geometry: Record<string, string> = {
  svg: "viewBox",
  g: "",
  rect: "x y width height rx ry",
  circle: "cx cy r",
  ellipse: "cx cy rx ry",
  line: "x1 y1 x2 y2",
  polyline: "points",
  polygon: "points",
  path: "d",
  text: "x y text-anchor font-size font-weight",
};
const common = new Set([
  "fill",
  "stroke",
  "stroke-width",
  "stroke-linecap",
  "stroke-linejoin",
  "opacity",
  "fill-opacity",
  "stroke-opacity",
  "transform",
]);
const number = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?$/;
function requireShape(valid: unknown): asserts valid {
  if (!valid) throw Error("超出静态图形范围");
}
function scalar(value: string, min = -10000, max = 10000) {
  const n = Number(value);
  requireShape(number.test(value) && n >= min && n <= max);
  return n;
}
function numbers(value: string) {
  return value
    .trim()
    .split(/[\s,]+/)
    .map((x) => scalar(x));
}
function transform(value: string) {
  const steps = value.trim().split(/(?<=\))[\s,]*/);
  requireShape(steps.length <= 3);
  for (const step of steps) {
    const match = /^(translate|scale|rotate)\(([^()]+)\)$/.exec(step);
    requireShape(match);
    const args = numbers(match[2]!);
    if (match[1] === "rotate") requireShape(args.length === 1 || args.length === 3);
    else
      requireShape(
        args.length <= 2 && (match[1] !== "scale" || args.every((x) => Math.abs(x) <= 4)),
      );
  }
}
function path(value: string) {
  const tokens = value.match(/[a-zA-Z]|[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?|[^\s,]/g);
  requireShape(tokens && tokens[0]?.toUpperCase() === "M" && tokens.length <= 2048);
  const arity: Record<string, number> = {
    M: 2,
    L: 2,
    H: 1,
    V: 1,
    C: 6,
    S: 4,
    Q: 4,
    T: 2,
    A: 7,
    Z: 0,
  };
  let size = 0,
    count = 0,
    segments = 0;
  for (const token of tokens) {
    const name = token.toUpperCase();
    if (Object.hasOwn(arity, name)) {
      requireShape(!size || (count > 0 && count % size === 0));
      size = arity[name]!;
      count = 0;
    } else {
      requireShape(size);
      const n = scalar(token);
      if (size === 7 && (count % 7 === 3 || count % 7 === 4)) requireShape(n === 0 || n === 1);
      if (count++ % size === 0) segments++;
    }
  }
  requireShape(segments <= 512 && (!size || (count > 0 && count % size === 0)));
  return tokens.length;
}

/** Parse an inert XML tree and build new React nodes. No markup, links, style
 * rules, event handlers, DOM identifiers or author nodes reach the document. */
export function geometryOf(svg: string, alt: string): ReactElement | null {
  try {
    requireShape(
      typeof svg === "string" &&
        svg.length <= 16384 &&
        !/<[?!]|&(?!amp;|lt;|gt;|quot;|apos;)/.test(svg),
    );
    const doc = new DOMParser().parseFromString(svg, "application/xml");
    let nodes = 0,
      points = 0;
    function draw(el: Element, depth: number, key: number): ReactElement {
      const tag = el.tagName;
      requireShape(
        depth <= 10 &&
          ++nodes <= 384 &&
          Object.hasOwn(geometry, tag) &&
          (depth === 0) === (tag === "svg"),
      );
      const allowed = geometry[tag]!.split(" ");
      const attributes: Record<string, string | number> = { key };
      for (const attr of el.attributes) {
        const { name, value } = attr;
        if (!depth && name === "xmlns" && value === "http://www.w3.org/2000/svg") continue;
        requireShape(common.has(name) || allowed.includes(name));
        switch (name) {
          case "viewBox": {
            const [, , w, h, ...extra] = numbers(value);
            requireShape(w && h && w >= 1 && h >= 1 && w / h <= 8 && h / w <= 4 && !extra.length);
            break;
          }
          case "fill":
          case "stroke":
            requireShape(/^(?:#[a-fA-F0-9]{6}|currentColor|none)$/.test(value));
            break;
          case "stroke-width":
            scalar(value, 0, 40);
            break;
          case "font-size":
            scalar(value, 1, 120);
            break;
          case "font-weight":
            requireShape(/^(?:normal|bold|[1-9]00)$/.test(value));
            break;
          case "text-anchor":
            requireShape(["start", "middle", "end"].includes(value));
            break;
          case "opacity":
          case "stroke-opacity":
          case "fill-opacity":
            scalar(value, 0, 1);
            break;
          case "stroke-linecap":
            requireShape(["butt", "round", "square"].includes(value));
            break;
          case "stroke-linejoin":
            requireShape(["miter", "round", "bevel"].includes(value));
            break;
          case "transform":
            requireShape(depth > 0 && depth <= 3);
            transform(value);
            break;
          case "points": {
            const n = numbers(value).length;
            requireShape(n >= 4 && n % 2 === 0);
            points += n;
            break;
          }
          case "d":
            points += path(value);
            break;
          default:
            scalar(value, ["width", "height", "r", "rx", "ry"].includes(name) ? 0 : -10000);
        }
        requireShape(points <= 4096);
        attributes[name.replace(/-([a-z])/g, (_, s: string) => s.toUpperCase())] = value;
      }
      if (!depth) {
        requireShape(attributes.viewBox);
        Object.assign(attributes, { role: "img", "aria-label": alt });
      }
      const children: ReactNode[] = [];
      for (const child of el.childNodes) {
        if (child.nodeType === Node.TEXT_NODE) {
          if (tag === "text") {
            requireShape(child.textContent && child.textContent.length <= 256);
            children.push(child.textContent);
          } else requireShape(!child.textContent?.trim());
        } else {
          requireShape(child.nodeType === Node.ELEMENT_NODE && (tag === "svg" || tag === "g"));
          children.push(draw(child as Element, depth + 1, children.length));
        }
      }
      return createElement(tag, attributes, ...children);
    }
    const drawing = draw(doc.documentElement, 0, 0);
    return nodes > 1 ? drawing : null;
  } catch {
    return null;
  }
}
