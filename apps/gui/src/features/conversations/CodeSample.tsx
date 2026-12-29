import { isValidElement, useMemo, useState, type ReactNode } from "react";
import { IconButton } from "@astryxdesign/core/IconButton";
import { UiIcon } from "@pakka/webui-sdk/icons";
import { useUiContext } from "@pakka/webui-sdk/react";

const languages = new Map(
  Object.entries({
    ts: "TypeScript",
    tsx: "TSX",
    typescript: "TypeScript",
    js: "JavaScript",
    javascript: "JavaScript",
    jsx: "JSX",
    json: "JSON",
    py: "Python",
    python: "Python",
    sql: "SQL",
    sh: "Shell",
    shell: "Shell",
    bash: "Bash",
    powershell: "PowerShell",
    ps1: "PowerShell",
    diff: "Diff",
    rust: "Rust",
    rs: "Rust",
    go: "Go",
    cpp: "C++",
    c: "C",
    java: "Java",
    css: "CSS",
  }),
);
const words = new Set(
  "const let var import type class interface extends export async function return if else for of in await throw new null undefined true false static public private void from default try catch while case switch break this def and or not with as yield print use fn struct pub impl match mut func package int bool string number select update where values insert into group order by having join on inner left right limit create table".split(
    " ",
  ),
);

// Display only. No dynamic grammars, generated markup or backtracking across
// lines. Leave large/dense samples as the same selectable source string.
function tint(text: string, kind: string) {
  if (!languages.has(kind) || text.length > 32768) return text;
  const diff = kind === "diff";
  const hash = ["python", "py", "sh", "shell", "bash", "ps1", "powershell"].includes(kind);
  const matcher = diff
    ? /^[+-][^\n]*/gm
    : /(?:\/\/|#|--)|"(?:\\[^\n]|[^"\\\n])*"|'(?:\\[^\n]|[^'\\\n])*'|\x60(?:\\[^\n]|[^\x60\\\n])*\x60|\b[a-zA-Z_$][a-zA-Z0-9_$]*\b|\b\d+(?:\.\d+)?\b/g;
  const runs: ReactNode[] = [];
  let end = 0;
  for (const token of text.matchAll(matcher)) {
    const i = token.index;
    if (i < end) continue;
    let value = token[0];
    let tone;
    if (diff) tone = value[0] === "+" ? "added" : "removed";
    else if (
      (hash && value === "#") ||
      (!hash && value === "//") ||
      (kind === "sql" && value === "--")
    ) {
      const next = text.indexOf("\n", i);
      value = text.slice(i, next < 0 ? undefined : next);
      tone = "comment";
    } else if (/^['"\x60]/.test(value)) tone = "string";
    else if (/^\d/.test(value)) tone = "number";
    else if (words.has(value.toLowerCase())) tone = "keyword";
    else continue;
    if (i > end) runs.push(text.slice(end, i));
    runs.push(
      <span key={i} className={"token-" + tone}>
        {value}
      </span>,
    );
    end = i + value.length;
    if (runs.length > 2500) return text;
  }
  if (end < text.length) runs.push(text.slice(end));
  return runs;
}
export function CodeSample({ children }: { children?: ReactNode }) {
  const element = isValidElement<{ children?: ReactNode; className?: string }>(children)
    ? children
    : null;
  const text = typeof element?.props.children === "string" ? element.props.children : undefined;
  const tag = element?.props.className?.match(/(?:^|\s)language-([^\s]+)/)?.[1]?.slice(0, 40) ?? "";
  const kind = tag.toLowerCase();
  const label = languages.get(kind) ?? (tag || "代码");
  const [wrap, setWrap] = useState(false);
  const colored = useMemo(() => (text === undefined ? null : tint(text, kind)), [text, kind]);
  const body =
    text === undefined ? children : <code className={element?.props.className}>{colored}</code>;
  const ui = useUiContext();
  async function copy() {
    if (text === undefined) return;
    try {
      await navigator.clipboard.writeText(text);
      if (!ui.signal.aborted) ui.notice({ tone: "success", message: "已复制代码" });
    } catch {
      if (!ui.signal.aborted)
        ui.notice({ tone: "error", message: "请在代码块中选择要复制的内容。" });
    }
  }
  return (
    <div className="code-block" data-wrap={wrap || undefined}>
      <div className="code-tools">
        <bdi className="code-language">{label}</bdi>
        <IconButton
          label={wrap ? "取消折行" : "自动折行"}
          tooltip={wrap ? "取消折行" : "自动折行"}
          variant="ghost"
          aria-pressed={wrap}
          onClick={() => setWrap((v) => !v)}
          icon={
            <svg
              viewBox="0 0 24 24"
              width="20"
              height="20"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden
            >
              <path d="M3 6h18M3 11h14a3.5 3.5 0 0 1 0 7h-4m2.5-2.5L13 18l2.5 2.5M3 18h5" />
            </svg>
          }
        />
        {text !== undefined && (
          <IconButton
            label="复制代码"
            tooltip="复制代码"
            icon={<UiIcon name="copy" />}
            variant="ghost"
            onClick={copy}
          />
        )}
      </div>
      <pre tabIndex={0} aria-label={label + " 源码"}>
        {body}
      </pre>
    </div>
  );
}
