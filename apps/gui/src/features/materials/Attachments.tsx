import { useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { checkExchange, inspectionRound } from "./exchange.js";
import { Frame, Rendition } from "./MaterialReview.js";
import type { Editor } from "./registry.js";
import type { Entry } from "./journal.js";

type Preview = { bytes?: Uint8Array; error?: boolean };
const interval = 10000;

// Scope a set of decoded bytes to this open panel. Target authorization is
// shared for a single round, while each reference has its own origin and TTL.
function Items({
  editor,
  items,
  remove,
}: {
  editor: Editor;
  items: readonly Entry[];
  remove(id: string): void;
}) {
  const [shown, show] = useState(new Map<Entry, Preview>());
  const retry = useRef<() => void>(() => {});
  useLayoutEffect(() => {
    const life = new AbortController();
    const cache = new Map<Entry, Preview>();
    const retired = new Set<Entry>();
    const expires: number[] = [];
    const deadlines = new Map<Entry, number>();
    let turn: AbortController | undefined;
    let wake: number | undefined;
    function update(item: Entry, next: Preview) {
      const last = cache.get(item);
      if (last && last.bytes === next.bytes && last.error === next.error) return;
      cache.set(item, next);
      show(new Map(cache));
    }
    function clear() {
      turn?.abort();
      window.clearTimeout(wake);
      deadlines.forEach((id) => window.clearTimeout(id));
      deadlines.clear();
      cache.clear();
      show(new Map());
    }
    for (const item of items) {
      const h = item.handle;
      if (h.mode !== "reference") continue;
      const source = editor.host.origin?.(h.source);
      const retire = () => {
        retired.add(item);
        if (!document.hidden) update(item, { error: true });
      };
      if (!source || source.aborted || h.expiresAt <= Date.now()) retire();
      else {
        source.addEventListener("abort", retire, { once: true, signal: life.signal });
        expires.push(window.setTimeout(retire, h.expiresAt - Date.now()));
      }
    }
    function inspect(resuming = false) {
      if (life.signal.aborted || document.hidden) return;
      window.clearTimeout(wake);
      turn?.abort();
      turn = new AbortController();
      const signal = turn.signal;
      const check = inspectionRound(editor, signal);
      for (const item of items) {
        if (retired.has(item)) {
          update(item, { error: true });
          continue;
        }
        const last = cache.get(item);
        if (last?.error && !resuming) continue;
        // A new check supersedes an old response, but it cannot extend the
        // time an unconfirmed image remains visible on a stalled connection.
        if (!deadlines.has(item)) {
          deadlines.set(
            item,
            window.setTimeout(() => {
              deadlines.delete(item);
              if (!document.hidden) update(item, { error: true });
            }, interval),
          );
        }
        const finish = (next: Preview) => {
          if (signal.aborted || document.hidden || retired.has(item) || !deadlines.has(item))
            return;
          window.clearTimeout(deadlines.get(item));
          deadlines.delete(item);
          update(item, next);
        };
        void check(item, last?.bytes).then(
          (bytes) => finish({ bytes }),
          () => finish({ error: true }),
        );
      }
    }
    function resume() {
      turn?.abort();
      window.clearTimeout(wake);
      if (document.hidden) clear();
      else wake = window.setTimeout(() => inspect(true), 0);
    }
    retry.current = resume;
    const timer = window.setInterval(() => inspect(), interval);
    const close = () => {
      clear();
      life.abort();
      window.clearInterval(timer);
      expires.forEach((t) => window.clearTimeout(t));
    };
    window.addEventListener("focus", resume, { signal: life.signal });
    document.addEventListener("visibilitychange", resume, { signal: life.signal });
    if (editor.signal.aborted) close();
    else {
      editor.signal.addEventListener("abort", close, { once: true, signal: life.signal });
      inspect();
    }
    return close;
  }, [editor, items]);
  return items.map((item) => (
    <Item
      key={item.id}
      item={item}
      state={shown.get(item) ?? {}}
      remove={() => remove(item.id)}
      reload={() => retry.current()}
    />
  ));
}

function Item({
  item,
  remove,
  state,
  reload,
}: {
  item: Entry;
  remove(): void;
  state: Preview;
  reload(): void;
}) {
  const { handle: h } = item;
  const snapshot = h.mode === "snapshot";
  return (
    <section className="mat-item">
      <div className="mat-title">
        <strong>
          {snapshot ? "副本" : "引用"} · {h.source.resource}
        </strong>
        <button className="mat-link" onClick={remove}>
          移除
        </button>
      </div>
      {state.bytes ? (
        <div className="mat-preview">
          <Rendition bytes={state.bytes} mediaType={h.mediaType} />
        </div>
      ) : state.error ? (
        <p role="status">
          {snapshot ? "副本暂不能读取。" : "引用已过期或暂无读取权限。"}
          <button className="mat-link" onClick={reload}>
            重新读取
          </button>
        </p>
      ) : (
        <p>核对访问权限…</p>
      )}
      <p>{h.note}</p>
      <small>
        {h.source.extension} ·{" "}
        {h.source.region &&
          `起点 ${h.source.region.x}, ${h.source.region.y} · ${h.source.region.width} × ${h.source.region.height} · `}
        {h.source.revision}
      </small>
    </section>
  );
}

export function Attachments({ editor }: { editor: Editor }) {
  const { journal } = editor;
  const { items, history, conflict, fault } = useSyncExternalStore(
    journal.subscribe,
    journal.getSnapshot,
  );
  const [open, show] = useState(false);
  const [message, say] = useState("");
  const [busy, wait] = useState(false);
  async function run(task: () => Promise<string>) {
    if (busy) return;
    wait(true);
    say("");
    try {
      const text = await task();
      if (!editor.signal.aborted) say(text);
    } catch {
      if (!editor.signal.aborted) say("未能确认结果。请检查当前身份、对话和本机存储。");
    } finally {
      wait(false);
    }
  }
  const pending = history.find((h) => h.state === "pending");
  const unresolved = history.some((h) => h.state === "unknown");
  if (!items.length && !history.length && !fault && !conflict) return null;
  return (
    <div className="draft-materials">
      <button
        className="mat-link"
        type="button"
        onClick={() => {
          say("");
          show(true);
        }}
      >
        {fault
          ? "核对本机草稿"
          : conflict
            ? "另一窗口已更改草稿"
            : pending
              ? "核对未完成交接"
              : items.length
                ? `草稿材料 · ${items.length}`
                : unresolved
                  ? "待核对的交接"
                  : "查原交接"}
      </button>
      {!!items.length && <small>仅留在草稿，移除材料后才能发送</small>}
      {open && (
        <Frame title="草稿材料" close={() => show(false)}>
          {fault ? (
            <p role="alert">
              本机草稿未能读取。可继续编辑文字。
              <button className="mat-link" onClick={journal.refresh}>
                重新核对
              </button>
            </p>
          ) : conflict ? (
            <p role="alert">
              当前文字与另一窗口的草稿不同，尚未覆盖。
              <button
                className="mat-link"
                onClick={() =>
                  void run(async () => {
                    await journal.keepLocal();
                    return "已保留当前文字。";
                  })
                }
              >
                用当前文字更新本机草稿
              </button>
            </p>
          ) : null}
          {!!items.length && (
            <Items
              editor={editor}
              items={items}
              remove={(id) =>
                void run(async () => {
                  await editor.host.verify(editor.target, editor.signal);
                  await journal.remove(id);
                  return "已移除，保留原有文字。";
                })
              }
            />
          )}
          {!items.length && !fault && <p>本草稿没有材料。</p>}
          <div role="status">{message}</div>
          {pending && (
            <p>
              有一项交接尚未确认。结束本机等待后，这项交接不会再加入草稿，主机可能已收到材料。
              <button
                className="mat-link"
                onClick={() =>
                  void run(async () => {
                    await journal.settle(pending.id, "unknown");
                    return "已停止等待。仍可核对原发布。";
                  })
                }
              >
                停止等待
              </button>
            </p>
          )}
          {history.length > 0 && (
            <>
              <h3>交接记录</h3>
              {history.map((h) => (
                <div key={h.id} className="mat-receipt">
                  <button
                    disabled={busy}
                    className="mat-link"
                    onClick={() =>
                      void run(async () => {
                        const r = await checkExchange(editor, h.id);
                        if (r.state === "accepted")
                          return r.present
                            ? "已接收，仍在本草稿。"
                            : "已接收，当前已移除。不会再次加入。";
                        if (r.state === "published")
                          return "主机已收到材料，本机尚无接收回执。不会再次加入。";
                        if (r.state === "denied") return "主机拒绝了这次发布，材料未加入。";
                        if (r.state === "interrupted") return "原交接中断，材料未加入。";
                        return "接收结果尚未确认。";
                      })
                    }
                  >
                    查原交接
                  </button>
                  <details>
                    <summary>编号 {h.id.slice(0, 8)}</summary>
                    <small>
                      交接 {h.id}
                      <br />
                      发布 {h.requestId}
                    </small>
                  </details>
                </div>
              ))}
            </>
          )}
        </Frame>
      )}
    </div>
  );
}
