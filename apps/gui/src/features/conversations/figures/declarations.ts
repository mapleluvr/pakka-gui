// A declaration is a closed value. No expressions, dynamic dispatch or ambient lookups.
export type Range = {
  type: "range";
  id: string;
  label: string;
  min: number;
  max: number;
  step: number;
  value: number;
};
type Dependent = {
  id: string;
  group: string;
  label: string;
  input: string;
  scale: number;
  offset: number;
};
export type Vector = Dependent & { type: "vector"; title: string; alt: string };
export type Metric = Dependent & { type: "metric"; digits: number; unit: string };
export type Question = {
  question: string;
  options: string[];
  correct: number;
  explanation: string;
};
export type Quiz = {
  type: "quiz";
  id: string;
  title: string;
  mode: "local" | "manual" | "auto";
  items: Question[];
};
export type Drawing = { type: "svg"; id: string; title: string; alt: string; svg: string };
export type ModFigure = {
  type: "extension";
  id: string;
  name: string;
  version: number;
  props: Record<string, string | number>;
  alt: string;
};
export type Picture = { type: "image"; id: string; title: string; alt: string; ref: string };
export type Declaration = Range | Vector | Metric | Quiz | Drawing | ModFigure | Picture;
type Fields = Record<string, unknown>;
const object = (x: unknown): x is Fields => !!x && typeof x === "object" && !Array.isArray(x);
const label = (x: unknown, size = 128): x is string =>
  typeof x === "string" &&
  x.length <= size &&
  !!x.trim() &&
  !/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(x);
const id = (x: unknown): x is string => typeof x === "string" && /^[a-z][a-z0-9-]{0,31}$/.test(x);
const finite = (x: unknown): x is number =>
  typeof x === "number" && Number.isFinite(x) && Math.abs(x) <= 1e9;
const integer = (x: unknown, lo: number, hi: number): x is number =>
  finite(x) && Number.isInteger(x) && x >= lo && x <= hi;
function keys(x: Fields, names: string) {
  const fields = names.split(" ");
  return Object.keys(x).length === fields.length && fields.every((name) => Object.hasOwn(x, name));
}
function question(x: unknown): x is Question {
  return (
    object(x) &&
    keys(x, "question options correct explanation") &&
    label(x.question, 512) &&
    Array.isArray(x.options) &&
    x.options.length >= 2 &&
    x.options.length <= 8 &&
    x.options.every((v) => label(v, 256)) &&
    new Set(x.options.map((v) => v.trim())).size === x.options.length &&
    integer(x.correct, 0, x.options.length - 1) &&
    label(x.explanation, 768)
  );
}
export function inRange(range: Range, value: unknown): value is number {
  return integer(value, range.min, range.max) && (value - range.min) % range.step === 0;
}
function valid(x: unknown): x is Declaration {
  if (!object(x) || !id(x.id)) return false;
  switch (x.type) {
    case "range":
      return (
        keys(x, "id type label min max step value") &&
        label(x.label) &&
        integer(x.min, -10000, 9999) &&
        integer(x.max, x.min + 1, 10000) &&
        integer(x.step, 1, x.max - x.min) &&
        (x.max - x.min) % x.step === 0 &&
        integer(x.value, x.min, x.max) &&
        (x.value - x.min) % x.step === 0
      );
    case "vector":
    case "metric": {
      const base = "id type group input label scale offset ";
      return (
        id(x.group) &&
        id(x.input) &&
        label(x.label) &&
        finite(x.scale) &&
        finite(x.offset) &&
        (x.type === "vector"
          ? keys(x, base + "title alt") && label(x.title) && label(x.alt, 512)
          : keys(x, base + "digits unit") &&
            integer(x.digits, 0, 4) &&
            (x.unit === "" || label(x.unit, 32)))
      );
    }
    case "image":
      return (
        keys(x, "id type title alt ref") &&
        label(x.title) &&
        label(x.alt, 512) &&
        typeof x.ref === "string" &&
        /^img-[a-f0-9]{28}$/.test(x.ref)
      );
    case "svg":
      return (
        keys(x, "id type title alt svg") &&
        label(x.title) &&
        label(x.alt, 512) &&
        typeof x.svg === "string" &&
        x.svg.length <= 16384
      );
    case "extension":
      return (
        keys(x, "id type name version props alt") &&
        label(x.name) &&
        /^[a-z][a-z0-9-]{0,63}\/[a-z][a-z0-9-]{0,31}$/.test(x.name) &&
        integer(x.version, 1, 65535) &&
        label(x.alt, 512) &&
        object(x.props) &&
        Object.keys(x.props).length <= 16 &&
        Object.entries(x.props).every(
          ([k, v]) =>
            /^[A-Za-z][A-Za-z0-9_]{0,31}$/.test(k) &&
            !Object.hasOwn(Object.prototype, k) &&
            (finite(v) || label(v)),
        )
      );
    case "quiz":
      return (
        keys(x, "id type title mode items") &&
        label(x.title) &&
        (x.mode === "local" || x.mode === "manual" || x.mode === "auto") &&
        Array.isArray(x.items) &&
        x.items.length >= 1 &&
        x.items.length <= 12 &&
        x.items.every(question)
      );
    default:
      return false;
  }
}
export function decode(raw: string): Declaration | string {
  if (!raw.startsWith("<!--pakka-ui:1 ") || !raw.endsWith("-->"))
    return "当前版本无法展示这段内容。";
  const json = raw.slice("<!--pakka-ui:1 ".length, -3);
  if (json.startsWith("{") && json.endsWith("}") && !/--|[<>]/.test(json)) {
    try {
      const x: unknown = JSON.parse(json);
      if (valid(x)) return x;
      if (object(x) && label(x.alt, 512)) return x.alt;
    } catch {
      /* Invalid records have no effect on the surrounding answer. */
    }
  }
  return "此处内容不完整，可核对原文。";
}
export function describe(x: Declaration): string {
  switch (x.type) {
    case "range":
      return x.label + "：" + x.min + " 至 " + x.max + "，初始值 " + x.value;
    case "metric":
      return x.label + "：" + x.scale + " × " + x.input + " + " + x.offset + " " + x.unit;
    case "vector":
      return x.title + "：" + x.alt;
    case "image":
      return x.title + "：" + x.alt + " [" + x.ref + "]";
    case "svg":
      return x.title + "：" + x.alt;
    case "extension":
      return x.alt;
    case "quiz":
      return [
        x.title,
        ...x.items.map((q, i) => i + 1 + ". " + q.question + " " + q.options.join(" / ")),
      ].join("\n");
  }
}
