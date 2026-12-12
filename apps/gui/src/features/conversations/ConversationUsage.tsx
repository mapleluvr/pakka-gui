import { Selector } from "@astryxdesign/core/Selector";
import { useEffect, useMemo, useRef, useState } from "react";
import type { UiContext } from "@pakka/webui-sdk";
import type { PocketMessage } from "@pakka/protocol/pocket";
import type { ConversationReference } from "@pakka/protocol/webui";
import type { PakkaConnection } from "../../integrations/pakka/connection.js";
import type { EntryRef } from "./notebook/source-actions.js";
import "./conversation-usage.css";

type Call = PocketMessage & {
  id: string;
  call: NonNullable<PocketMessage["call"]>;
};
const format = (n: number | null | undefined) =>
  n == null
    ? "未知"
    : new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 0 }).format(n);
const input = (row: Call) =>
  row.call.usage
    ? row.call.usage.input +
      row.call.usage.cacheRead +
      row.call.usage.cacheWrite
    : null;
const ratio = (row: Call) => {
  const n = input(row);
  return n && row.call.usage ? (row.call.usage.cacheRead / n) * 100 : null;
};
const time = (stamp: number | null) =>
  stamp === null ? "时间未知" : new Date(stamp).toLocaleString();
const status = (row: Call) =>
  row.stopReason === "error"
    ? "失败"
    : row.stopReason === "aborted"
      ? "已停止"
      : row.stopReason === "length"
        ? "达到输出上限"
        : "已完成";
function UsageIcon({ back = false }: { back?: boolean }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width="24"
      height="24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {back ? (
        <path d="m14 5-7 7 7 7M7 12h14" />
      ) : (
        <>
          <path d="M4 4v16h16M7 15l4-5 4 3 5-8" />
          <path d="M16 5h4v4" />
        </>
      )}
    </svg>
  );
}
export { UsageIcon };
function Curve({
  rows,
  kind,
  select,
  zoom,
}: {
  rows: Call[];
  kind: "input" | "cache";
  select: (row: Call) => void;
  zoom: (from: string, to: string) => void;
}) {
  const node = useRef<SVGSVGElement>(null),
    [drag, setDrag] = useState<[number, number] | null>(null);
  const values = rows.map(kind === "input" ? input : ratio),
    max =
      kind === "cache"
        ? 100
        : Math.max(1, ...values.filter((v): v is number => v !== null));
  const x = (i: number) => 52 + (i / Math.max(1, rows.length - 1)) * 812,
    y = (v: number) => 160 - (v / max) * 128;
  let path = "",
    continuous = false;
  values.forEach((v, i) => {
    if (v === null) {
      continuous = false;
      return;
    }
    path += `${continuous ? "L" : "M"}${x(i)} ${y(v)} `;
    continuous = true;
  });
  const at = (clientX: number) => {
    const box = node.current!.getBoundingClientRect();
    return Math.max(
      0,
      Math.min(
        rows.length - 1,
        Math.round(
          ((((clientX - box.left) / box.width) * 900 - 52) / 812) *
            Math.max(1, rows.length - 1),
        ),
      ),
    );
  };
  return (
    <section className="usage-chart">
      <div className="usage-chart-heading">
        <h2>{kind === "input" ? "逐次调用的输入上下文" : "缓存读取比例"}</h2>
        <span>
          {kind === "input" ? "Token / 次请求" : "缓存读取 / 输入合计"}
        </span>
      </div>
      <svg
        ref={node}
        viewBox="0 0 900 195"
        role="img"
        aria-label={
          kind === "input"
            ? "输入上下文曲线，未知值留空"
            : "缓存读取比例曲线，未知值留空"
        }
        onPointerDown={(event) => {
          if (!rows.length) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          const n = at(event.clientX);
          setDrag([n, n]);
        }}
        onPointerMove={(event) => {
          if (drag) setDrag([drag[0], at(event.clientX)]);
        }}
        onPointerUp={(event) => {
          if (!drag) return;
          const end = at(event.clientX);
          if (end === drag[0]) select(rows[end]!);
          else
            zoom(
              rows[Math.min(end, drag[0])]!.id,
              rows[Math.max(end, drag[0])]!.id,
            );
          setDrag(null);
        }}
        onPointerCancel={() => setDrag(null)}
      >
        {[0, 0.5, 1].map((f) => (
          <g key={f}>
            <path className="usage-grid" d={`M52 ${y(max * f)}H864`} />
            <text x="44" y={y(max * f) + 4} textAnchor="end">
              {kind === "cache" ? `${Math.round(max * f)}%` : format(max * f)}
            </text>
          </g>
        ))}
        {drag && (
          <rect
            className="usage-selection"
            x={x(Math.min(...drag))}
            y="25"
            width={Math.max(3, x(Math.max(...drag)) - x(Math.min(...drag)))}
            height="135"
          />
        )}
        <path className={`usage-line ${kind}`} d={path} />
        {rows.length <= 80 &&
          values.map((v, i) =>
            v === null ? (
              <path
                key={rows[i]!.id}
                className="usage-missing"
                d={`M${x(i) - 2} 171h4`}
              />
            ) : (
              <circle
                key={rows[i]!.id}
                className={`usage-point ${kind}`}
                cx={x(i)}
                cy={y(v)}
                r="2.5"
              />
            ),
          )}
        <text x="52" y="190">
          {rows[0] ? time(rows[0].call.timestamp) : "尚无调用"}
        </text>
        <text x="864" y="190" textAnchor="end">
          {rows.length > 1 ? time(rows.at(-1)!.call.timestamp) : ""}
        </text>
      </svg>
      <p className="usage-chart-hint">
        拖选缩小两张图的共同范围，点选查看调用。未报告的用量留空。
      </p>
    </section>
  );
}
export function ConversationUsage({
  ui,
  connection,
  reference,
  title,
  close,
  locate,
}: {
  ui: UiContext;
  connection: PakkaConnection;
  reference: ConversationReference;
  title: string;
  close: () => void;
  locate: (source: EntryRef) => void;
}) {
  const [rows, setRows] = useState<Call[]>([]),
    [older, setOlder] = useState<string | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const [unknownRecords, setUnknownRecords] = useState(0),
    [includeInherited, setIncludeInherited] = useState(false),
    [range, setRange] = useState<[string, string] | null>(null),
    [active, setActive] = useState<string | null>(null),
    [filter, setFilter] = useState("all"),
    [query, setQuery] = useState(""),
    [tableLimit, setTableLimit] = useState(50);
  const controller = useRef<AbortController | null>(null),
    cursor = useRef<string | null>(null),
    pending = useRef(false),
    backButton = useRef<HTMLButtonElement>(null),
    closeRef = useRef(close);
  closeRef.current = close;
  useEffect(() => {
    backButton.current?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.key === "Escape" &&
        !event.defaultPrevented &&
        !event.isComposing
      ) {
        event.preventDefault();
        event.stopPropagation();
        closeRef.current();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
  async function load(reset = false) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError("");
    const c = new AbortController();
    controller.current = c;
    const signal = AbortSignal.any([ui.signal, connection.signal, c.signal]);
    try {
      const response = await connection.services.request(
        {
          op: "resource.history",
          reference,
          options: {
            limit: 64,
            maxBytes: 262144,
            ...(!reset && cursor.current
              ? { beforeEntryId: cursor.current }
              : {}),
          },
        },
        { signal },
      );
      signal.throwIfAborted();
      const history = response.history,
        page = history.status === "loaded" ? history.snapshot : history.page;
      const messages = page.entries.flatMap((entry) =>
        entry.messages.map((message, index) => ({
          ...message,
          id: `${entry.id}/${index}`,
        })),
      );
      const calls = messages.filter(
        (row): row is Call => row.role === "assistant" && !!row.call,
      );
      const unseen = messages.filter(
        (row) => row.role === "assistant" && !row.call,
      ).length;
      setRows((previous) => {
        const ids = new Set(calls.map((row) => row.id));
        return reset
          ? calls
          : [...calls, ...previous.filter((row) => !ids.has(row.id))];
      });
      setUnknownRecords((n) => (reset ? 0 : n) + unseen);
      const next =
        page.entriesTruncated &&
        page.olderBeforeId &&
        page.olderBeforeId !== cursor.current
          ? page.olderBeforeId
          : null;
      cursor.current = next;
      setOlder(next);
      if (reset) {
        setRange(null);
        setActive(null);
      }
    } catch (reason) {
      if (!signal.aborted) {
        setError(reason instanceof Error ? reason.message : "无法读取调用记录");
        setRows([]);
        setUnknownRecords(0);
      }
    } finally {
      if (!signal.aborted) setBusy(false);
      pending.current = false;
    }
  }
  useEffect(() => {
    void load(true);
    return () => controller.current?.abort();
  }, [ui, connection, reference]);
  const own = useMemo(
    () => rows.filter((row) => includeInherited || !row.call.inherited),
    [rows, includeInherited],
  );
  const first = range
      ? Math.max(
          0,
          own.findIndex((row) => row.id === range[0]),
        )
      : 0,
    last = range
      ? Math.max(
          first,
          own.findIndex((row) => row.id === range[1]),
        )
      : own.length - 1;
  const selected = own.slice(first, last + 1),
    known = selected.filter((row) => row.call.usage),
    tokens = known.reduce((n, row) => n + row.call.usage!.totalTokens, 0),
    inputs = known.reduce((n, row) => n + input(row)!, 0),
    cached = known.reduce((n, row) => n + row.call.usage!.cacheRead, 0),
    priced = known.filter((row) => row.call.usage!.cost !== null),
    cost = priced.reduce((n, row) => n + row.call.usage!.cost!, 0);
  const detail = selected.find((row) => row.id === active),
    visible = selected.filter(
      (row) =>
        (filter === "all" ||
          (filter === "error" && row.stopReason === "error") ||
          (filter === "stopped" && row.stopReason === "aborted")) &&
        `${row.id} ${row.call.model} ${row.call.provider}`
          .toLowerCase()
          .includes(query.toLowerCase()),
    );
  const locateCall = (row: Call) => {
    const r =
      row.contentReference ??
      (Array.isArray(row.content)
        ? row.content.find((part) => part.type === "text")?.contentReference
        : undefined);
    if (!r || r.source !== "entry") return;
    locate({
      kind: "message",
      sessionId: reference.sessionId,
      conversationId: reference.conversationId,
      content: r,
    });
  };
  return (
    <section
      className="conversation-usage-page"
      role="dialog"
      aria-modal="true"
      aria-labelledby="usage-heading"
    >
      <header className="usage-heading">
        <button
          ref={backButton}
          className="usage-back"
          onClick={close}
          type="button"
        >
          <UsageIcon back />
          <span>返回对话</span>
        </button>
        <div>
          <p>{title}</p>
          <h1 id="usage-heading">用量与调用</h1>
          <span>Conversation · 已持久保存的模型响应</span>
        </div>
        <button onClick={() => void load(true)} disabled={busy}>
          刷新
        </button>
      </header>
      <div className="usage-page-body">
        <div className="usage-scope">
          <span>
            {older ? "历史尚未读完" : "已读至历史起点"} · 已载入 {own.length}{" "}
            次调用
            {rows.some((row) => row.call.inherited)
              ? ` · ${rows.filter((row) => row.call.inherited).length} 次来自分叉前历史`
              : ""}
          </span>
          <label>
            <input
              type="checkbox"
              checked={includeInherited}
              onChange={(event) => {
                setIncludeInherited(event.target.checked);
                setRange(null);
              }}
            />
            显示继承调用
          </label>
        </div>
        {error && <p role="alert">{error}</p>}
        {unknownRecords > 0 && (
          <p className="usage-note">
            另有 {unknownRecords}{" "}
            条旧助手记录没有调用元数据，无法还原为完整请求明细。
          </p>
        )}
        <div className="usage-metrics">
          <article>
            <span>已知累计 Token</span>
            <strong>{known.length ? format(tokens) : "—"}</strong>
            <small>
              {known.length} / {selected.length} 次有用量报告
            </small>
          </article>
          <article>
            <span>范围内模型调用</span>
            <strong>{format(selected.length)}</strong>
            <small>
              {selected.filter((row) => row.stopReason === "error").length}{" "}
              次失败 ·{" "}
              {selected.filter((row) => row.stopReason === "aborted").length}{" "}
              次停止
            </small>
          </article>
          <article>
            <span>缓存读取占输入</span>
            <strong>
              {inputs ? `${((cached / inputs) * 100).toFixed(1)}%` : "—"}
            </strong>
            <small>按输入 Token 加权</small>
          </article>
          <article>
            <span>已记录估算费用 · USD</span>
            <strong>{priced.length ? `$${cost.toFixed(4)}` : "未知"}</strong>
            <small>
              {priced.length} / {selected.length} 次有费用记录
            </small>
          </article>
        </div>
        <p className="usage-note">
          费用采用响应保存时的估算值。旧记录没有完整价格快照、请求耗时及 Context
          Window；这些字段保留未知。尚未持久完成的请求不计入本页。
        </p>
        {own.length > 0 ? (
          <>
            <div className="usage-range">
              <strong>
                调用范围 {first + 1}–{last + 1}
              </strong>
              <label>
                起点
                <input
                  aria-label="调用范围起点"
                  type="range"
                  min="0"
                  max={Math.max(0, own.length - 1)}
                  value={first}
                  onChange={(event) =>
                    setRange([
                      own[Math.min(Number(event.target.value), last)]!.id,
                      own[last]!.id,
                    ])
                  }
                />
              </label>
              <label>
                终点
                <input
                  aria-label="调用范围终点"
                  type="range"
                  min="0"
                  max={Math.max(0, own.length - 1)}
                  value={last}
                  onChange={(event) =>
                    setRange([
                      own[first]!.id,
                      own[Math.max(first, Number(event.target.value))]!.id,
                    ])
                  }
                />
              </label>
              <button onClick={() => setRange(null)}>全部已载入</button>
            </div>
            <Curve
              rows={selected}
              kind="input"
              select={(row) => setActive(row.id)}
              zoom={(a, b) => setRange([a, b])}
            />
            <Curve
              rows={selected}
              kind="cache"
              select={(row) => setActive(row.id)}
              zoom={(a, b) => setRange([a, b])}
            />
          </>
        ) : (
          <div className="usage-empty">
            {busy ? "正在读取调用记录…" : "当前已载入范围内尚无模型调用"}
          </div>
        )}
        {detail && (
          <section className="usage-detail">
            <div>
              <h2>
                {detail.call.provider}/{detail.call.model}
              </h2>
              <span>
                {time(detail.call.timestamp)} · {status(detail)}
              </span>
            </div>
            <dl>
              <div>
                <dt>输入</dt>
                <dd>{format(detail.call.usage?.input)}</dd>
              </div>
              <div>
                <dt>缓存读取</dt>
                <dd>{format(detail.call.usage?.cacheRead)}</dd>
              </div>
              <div>
                <dt>缓存写入</dt>
                <dd>{format(detail.call.usage?.cacheWrite)}</dd>
              </div>
              <div>
                <dt>输出</dt>
                <dd>{format(detail.call.usage?.output)}</dd>
              </div>
            </dl>
            <button
              className="usage-locate"
              onClick={() => locateCall(detail)}
              disabled={
                !detail.contentReference &&
                !(
                  Array.isArray(detail.content) &&
                  detail.content.some(
                    (part) => part.type === "text" && part.contentReference,
                  )
                )
              }
            >
              <span>定位对应回复</span>
              <svg
                width="20"
                height="20"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
                aria-hidden="true"
              >
                <path d="M5 12h14m-6-6 6 6-6 6" />
              </svg>
            </button>
          </section>
        )}
        <section className="usage-calls">
          <div className="usage-calls-heading">
            <h2>调用明细</h2>
            <input
              aria-label="搜索调用"
              placeholder="模型、提供商或记录编号"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setTableLimit(50);
              }}
            />
            <Selector
              label="调用状态"
              isLabelHidden
              value={filter}
              onChange={(value) => {
                setFilter(value);
                setTableLimit(50);
              }}
              options={[
                { value: "all", label: "全部状态" },
                { value: "error", label: "失败" },
                { value: "stopped", label: "已停止" },
              ]}
              presentation="adaptive"
            />
          </div>
          <div className="usage-table-scroll">
            <table>
              <thead>
                <tr>
                  <th>时间 / 模型</th>
                  <th>输入合计</th>
                  <th>输出</th>
                  <th>缓存比例</th>
                  <th>状态</th>
                </tr>
              </thead>
              <tbody>
                {visible
                  .slice()
                  .reverse()
                  .slice(0, tableLimit)
                  .map((row) => (
                    <tr key={row.id} aria-selected={active === row.id}>
                      <td>
                        <button onClick={() => setActive(row.id)}>
                          <strong>{row.call.model ?? "模型未知"}</strong>
                          <span>
                            {time(row.call.timestamp)}
                            {row.call.inherited ? " · 继承" : ""}
                          </span>
                        </button>
                      </td>
                      <td>{format(input(row))}</td>
                      <td>{format(row.call.usage?.output)}</td>
                      <td>
                        {ratio(row) === null
                          ? "未知"
                          : `${ratio(row)!.toFixed(1)}%`}
                      </td>
                      <td>{status(row)}</td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
          {!visible.length && <p>当前筛选没有调用记录。</p>}
          {visible.length > tableLimit && (
            <button onClick={() => setTableLimit((n) => n + 50)}>
              显示更多已载入记录
            </button>
          )}
        </section>
        <footer className="usage-pagination">
          {busy ? (
            <span role="status">正在读取…</span>
          ) : older ? (
            <button onClick={() => void load()}>读取更早历史</button>
          ) : (
            <span>已到达历史起点</span>
          )}
          <span>读取和筛选不会发送模型请求。</span>
        </footer>
      </div>
    </section>
  );
}
