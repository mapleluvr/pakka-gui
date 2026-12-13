import { Fragment, useEffect, useId, useRef, useState } from "react";
import { UiIcon } from "../../sdk/icons.js";
import { RailDialog } from "../../app/rail/Controls.js";
import { searchModelFields, type FieldIndexEntry } from "./modelConnectionsRedesign.js";
// Prefer path segments and camel-case words to arbitrary breaks in narrow windows.
function breakable(text: string) {
  return text.split(/(?<=[._])|(?<=[a-z0-9])(?=[A-Z])/u).map((word, i) => (
    <Fragment key={i}>
      {i > 0 && <wbr />}
      {word}
    </Fragment>
  ));
}

export function ModelFieldJumpModal({
  fields,
  close,
  choose,
}: {
  fields: FieldIndexEntry[];
  close(): void;
  choose(field: FieldIndexEntry): void;
}) {
  const [query, setQuery] = useState(""),
    [index, setIndex] = useState(0);
  const id = useId(),
    input = useRef<HTMLInputElement>(null),
    list = useRef<HTMLDivElement>(null);
  const matches = searchModelFields(fields, query),
    selected = Math.min(index, Math.max(0, matches.length - 1));
  useEffect(() => {
    const before = document.activeElement;
    input.current?.focus();
    return () => {
      if (before instanceof HTMLElement && before.isConnected)
        before.focus({ preventScroll: true });
    };
  }, []);
  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [selected, query]);
  return (
    <RailDialog label="跨分类搜字段" close={close}>
      <div
        className="mc-field-jump"
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || e.key === "Process") return;
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            setIndex(
              (selected + (e.key === "ArrowDown" ? 1 : -1) + matches.length) %
                Math.max(1, matches.length),
            );
          }
          if (e.key === "Enter" && matches[selected]) {
            e.preventDefault();
            choose(matches[selected]);
          }
        }}
      >
        <div className="mc-jump-search">
          <UiIcon name="search" />
          <input
            ref={input}
            aria-label="搜索字段、JSON 路径或分类"
            placeholder="字段名、路径或分类"
            autoComplete="off"
            spellCheck={false}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setIndex(0);
            }}
            role="combobox"
            aria-autocomplete="list"
            aria-expanded="true"
            aria-controls={id}
            aria-activedescendant={matches[selected] ? `${id}-${selected}` : undefined}
          />
        </div>
        <div ref={list} id={id} role="listbox" aria-label="匹配字段" className="mc-jump-results">
          {matches.map((f, i) => (
            <button
              type="button"
              role="option"
              id={`${id}-${i}`}
              aria-selected={i === selected}
              key={f.id}
              tabIndex={-1}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => choose(f)}
            >
              <span>{breakable(f.label)}</span>
              <small>{f.categoryLabel === f.label ? null : f.categoryLabel}</small>
              <code>{breakable(f.path.join("."))}</code>
            </button>
          ))}
        </div>
        {!matches.length && (
          <p className="mc-jump-empty">没有匹配的字段，试试分类或路径的一部分。</p>
        )}
        <div className="mc-jump-footer">
          <span role="status">{matches.length} 个字段</span>
          <span>方向键选择 · Enter 跳转</span>
        </div>
      </div>
    </RailDialog>
  );
}
