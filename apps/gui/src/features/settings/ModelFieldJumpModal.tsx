import { useEffect, useId, useRef, useState } from "react";
import { TextInput } from "@astryxdesign/core/TextInput";
import { RailDialog } from "../../app/rail/Controls.js";
import { searchModelFields, type FieldIndexEntry } from "./modelConnectionsRedesign.js";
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
        <TextInput
          ref={input}
          label="搜索字段、JSON 路径或分类"
          value={query}
          onChange={(value) => {
            setQuery(value);
            setIndex(0);
          }}
          role="combobox"
          aria-expanded="true"
          aria-controls={id}
          aria-activedescendant={matches[selected] ? `${id}-${selected}` : undefined}
        />
        <div ref={list} id={id} role="listbox" aria-label="匹配字段" className="mc-jump-results">
          {matches.map((f, i) => (
            <button
              type="button"
              role="option"
              id={`${id}-${i}`}
              aria-selected={i === selected}
              key={f.id}
              onClick={() => choose(f)}
            >
              <span>{f.label}</span>
              <code>{f.path.join(".")}</code>
            </button>
          ))}
        </div>
        {!matches.length && <p>没有匹配的字段。</p>}
      </div>
    </RailDialog>
  );
}
