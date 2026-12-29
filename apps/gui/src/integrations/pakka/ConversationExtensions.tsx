import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Button } from "@astryxdesign/core/Button";
import { Dialog } from "@astryxdesign/core/Dialog";
import { TextInput } from "@astryxdesign/core/TextInput";
import { Selector } from "@astryxdesign/core/Selector";
import type { AgentRef } from "@pakka/protocol/pocket";
import type { UiContext } from "@pakka/webui-sdk";
import { UiIcon } from "@pakka/webui-sdk/icons";
import type { attachPakkaExtensions } from "./extensions.js";
import { ModChecks } from "./ModChecks.js";
import "./plugin-entries.css";

type Attachments = ReturnType<typeof attachPakkaExtensions>;
type Entry = ReturnType<Attachments["entries"]>[number];
const entryKey = (entry: Entry) =>
  JSON.stringify([entry.plugin.split(":").at(-1), entry.id]);
function loadPins(key: string): string[] | null {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) ?? "null");
    if (
      Array.isArray(value) &&
      value.length <= 3 &&
      value.every((v) => typeof v === "string")
    )
      return value;
  } catch {
    /* Navigation preference can stay in memory when storage is unavailable. */
  }
  return null;
}

/** Entry registration is independent of page definitions and resident components. */
export function ConversationExtensions({
  ui,
  target,
  extensions,
  preferenceKey,
  menuTarget,
}: {
  ui: UiContext;
  target: AgentRef;
  extensions: Attachments;
  preferenceKey: string;
  menuTarget: HTMLElement;
}) {
  const [entries, setEntries] = useState<readonly Entry[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [source, setSource] = useState("");
  const [pins, setPins] = useState<string[] | null>(() =>
    loadPins(preferenceKey),
  );
  const attached = useRef<Attachments | null>(null);
  const [access, setAccess] = useState<{ key: string; owner: Attachments }>();
  const identity = JSON.stringify(target);
  const root = useRef<HTMLElement>(null);
  useEffect(() => {
    const lifetime = new AbortController();
    const signal = AbortSignal.any([lifetime.signal, ui.signal]);
    let current: Attachments;
    const changed = () => {
      if (!signal.aborted)
        setEntries(
          current
            .entries()
            .filter((entry) => entry.location === "conversation"),
        );
    };
    current = extensions.forConversation({
      target,
      signal,
      instanceId: ui.instanceId,
      changed,
    });
    attached.current = current;
    setAccess({ key: identity, owner: current });
    setEntries([]);
    setError(null);
    void current
      .refresh()
      .then(changed)
      .catch(() => {
        if (!signal.aborted) {
          setEntries([]);
          setError("本对话的插件功能未能读取。");
        }
      });
    return () => {
      lifetime.abort();
      if (attached.current === current) attached.current = null;
      try {
        current.dispose();
      } catch {
        /* Registry retains and reports cleanup failures. */
      }
    };
  }, [extensions, ui, identity]);
  const selected = pins ?? entries.slice(0, 3).map(entryKey);
  function pin(entry: Entry) {
    const key = entryKey(entry);
    const next = selected.includes(key)
      ? selected.filter((value) => value !== key)
      : [...selected, key];
    if (next.length > 3) return;
    setPins(next);
    try {
      localStorage.setItem(preferenceKey, JSON.stringify(next));
    } catch {
      /* Device-only preference. */
    }
  }
  async function run(entry: Entry) {
    setError(null);
    root.current?.closest("details")?.removeAttribute("open");
    setOpen(false);
    try {
      await entry.run();
    } catch {
      if (!ui.signal.aborted) setError("插件功能暂不可用，请重读后再打开。");
    }
  }
  const checks = access?.key === identity ? access.owner.checks : undefined;
  if (!entries.length && !error && !checks) return null;
  const sources = [...new Set(entries.map((entry) => entry.sourceTitle))];
  const shown = entries.filter(
    (entry) =>
      (!source || entry.sourceTitle === source) &&
      `${entry.title} ${entry.sourceTitle}`
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
  );
  return (
    <>
      {createPortal(
        <section
          ref={root}
          className="conversation-plugin-menu"
          aria-label="插件功能"
        >
          <p className="muted">插件功能</p>
          {entries
            .filter((entry) => selected.includes(entryKey(entry)))
            .map((entry) => (
              <button
                key={entryKey(entry)}
                type="button"
                className="plugin-menu-entry"
                onClick={() => void run(entry)}
              >
                <UiIcon name="grid" />
                <span>
                  {entry.title}
                  <small>{entry.sourceTitle}</small>
                </span>
              </button>
            ))}
          {!!entries.length && (
            <button
              type="button"
              className="plugin-menu-entry"
              onClick={() => {
                root.current?.closest("details")?.removeAttribute("open");
                setOpen(true);
              }}
            >
              <UiIcon name="search" />
              <span>
                本对话插件功能<small>查找与整理常用入口</small>
              </span>
            </button>
          )}
          {error && <p role="alert">{error}</p>}
          {error && (
            <Button
              label="重读插件功能"
              variant="ghost"
              onClick={() => {
                void attached.current
                  ?.refresh()
                  .then(() => {
                    if (!ui.signal.aborted) setError(null);
                  })
                  .catch(() => {});
              }}
            />
          )}
        </section>,
        menuTarget,
      )}
      {checks && <ModChecks key={identity} checks={checks} menuTarget={menuTarget} />}
      <Dialog
        className="gui-modal"
        isOpen={open}
        onOpenChange={setOpen}
        width="min(600px, calc(100vw - 24px))"
        maxHeight="min(720px, calc(100dvh - 24px))"
        aria-label="本对话插件功能"
      >
        <div className="plugin-entry-picker">
          <header className="pane-heading">
            <h2>本对话插件功能</h2>
            <button
              type="button"
              className="icon-button"
              aria-label="关闭插件功能"
              onClick={() => setOpen(false)}
            >
              <UiIcon name="close" />
            </button>
          </header>
          <p className="muted">最多固定 3 项到本对话菜单。</p>
          <div className="plugin-entry-filters">
            <TextInput
              label="搜索插件功能"
              isLabelHidden
              placeholder="搜索功能或插件"
              value={query}
              onChange={setQuery}
              controlClassName="touch-control"
            />
            <Selector
              label="筛选插件来源"
              isLabelHidden
              value={source}
              onChange={setSource}
              options={[
                { value: "", label: "全部插件" },
                ...sources.map((name) => ({ value: name, label: name })),
              ]}
              presentation="adaptive"
              controlClassName="touch-control"
            />
          </div>
          <div className="plugin-entry-results">
            {shown.map((entry) => (
              <div className="plugin-entry-row" key={entryKey(entry)}>
                <button
                  type="button"
                  className="plugin-menu-entry"
                  onClick={() => void run(entry)}
                >
                  <UiIcon name="grid" />
                  <span>
                    {entry.title}
                    <small>{entry.sourceTitle}</small>
                  </span>
                  <UiIcon name="chevron" />
                </button>
                <button
                  type="button"
                  className="icon-button"
                  aria-label={`${selected.includes(entryKey(entry)) ? "取消固定" : "固定"}${entry.title}`}
                  aria-pressed={selected.includes(entryKey(entry))}
                  disabled={
                    !selected.includes(entryKey(entry)) && selected.length >= 3
                  }
                  onClick={() => pin(entry)}
                >
                  <UiIcon name="pin" />
                </button>
              </div>
            ))}
            {!shown.length && <p className="muted">没有匹配的插件功能。</p>}
          </div>
        </div>
      </Dialog>
    </>
  );
}
